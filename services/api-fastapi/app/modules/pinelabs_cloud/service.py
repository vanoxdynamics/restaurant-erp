"""
Taking a card/UPI payment through Pine Labs' cloud: the payment is first saved as pending by the module that owns the sale
(restaurant bill or shop sale), then sent to the terminal, polled, and completed here once Pine Labs says approved or failed.

The owning module is reached through an `Adapter`, so restaurant bills and shop sales share this code.
"""

from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Dict, Optional, Tuple

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CurrentUser
from app.core.config import settings
from app.core.enums import PaymentStatus
from app.core.errors import InvalidTransition, ValidationFailed
from app.core.events import commit
from app.modules.card_machines import service as machines
from app.modules.pinelabs_cloud import client as pinelabs
from app.modules.pinelabs_cloud import status as readings


async def is_enabled(db: AsyncSession, user: CurrentUser) -> bool:
    """The merchant's credentials are set, and there is a machine to charge on: the server's default or one of the branch's."""
    if not (settings.PINELABS_MERCHANT_ID and settings.PINELABS_SECURITY_TOKEN):
        return False
    if settings.PINELABS_STORE_ID and settings.PINELABS_CLIENT_ID:
        return True
    return user.branch_id is not None and any(m.provider == machines.PINELABS for m in await machines.list_machines(db, user.branch_id))


def _on(cloud: Dict[str, Any]) -> Dict[str, str]:
    """The machine a payment was sent to; payments from before machines were recorded went to the server's default."""
    return {"store_id": cloud.get("store_id") or "", "client_id": cloud.get("client_id") or ""}


@dataclass
class Adapter:
    """`load` returns (payment, sale) locked for update; `complete` records approved/declined and returns the fresh pair."""
    load: Callable[[], Awaitable[Tuple[Any, Any]]]
    complete: Callable[[str, Optional[str], Dict[str, Any], str], Awaitable[Tuple[Any, Any]]]


MAY_BE_ON_TERMINAL = ("The amount may be on the terminal. Look at the terminal: if it is waiting there, cancel it on the terminal. "
                      "Then resolve this payment from the charge slip.")

Result = Tuple[Any, Any, str, str]  # payment, sale, state (pending|approved|declined|unknown), message


def _check_payable(payment: Any) -> None:
    if payment.provider != "pinelabs" or payment.payment_mode not in ("card", "upi"):
        raise InvalidTransition("This payment was not taken on a terminal", code="not_terminal_payment")


def _cloud(payment: Any) -> Dict[str, Any]:
    return dict((payment.provider_meta or {}).get("cloud") or {})


def _settled(payment: Any, sale: Any) -> Optional[Result]:
    """A payment that already has its answer is reported as it is, without asking Pine Labs again."""
    if payment.status == PaymentStatus.SUCCESS.value:
        return payment, sale, "approved", "Approved"
    if payment.status != PaymentStatus.PENDING.value:
        return payment, sale, "declined", (payment.provider_meta or {}).get("message") or "Not paid"
    return None


async def _finish(adapter: Adapter, reading: readings.Reading, payment: Any, sale: Any) -> Result:
    if reading.state == "pending":
        return payment, sale, "pending", reading.message
    payment, sale = await adapter.complete(
        "approved" if reading.state == "approved" else "declined", reading.approval_code or None, reading.details, reading.message)
    return payment, sale, reading.state, reading.message


async def _poll(adapter: Adapter, payment: Any, sale: Any, cloud: Dict[str, Any]) -> Result:
    try:
        data = await pinelabs.get_status(cloud["reference_id"], **_on(cloud))
    except pinelabs.PineLabsNotConfigured as exc:
        raise ValidationFailed(str(exc), code="pinelabs_cloud_not_configured") from exc
    except pinelabs.PineLabsError as exc:
        return payment, sale, "unknown", f"{exc}. The payment is still pending: check again shortly."
    return await _finish(adapter, readings.read_status(data), payment, sale)


async def _remember(db: AsyncSession, adapter: Adapter, payment: Any, cloud: Dict[str, Any]) -> Tuple[Any, Any]:
    """Keep where a payment was sent. A retry goes to the same machine, so an amount can never wait on two machines at once."""
    payment.provider_meta = {**(payment.provider_meta or {}), "cloud": cloud}
    await commit(db)
    return await adapter.load()


async def _forget(db: AsyncSession, payment: Any) -> None:
    payment.provider_meta = {k: v for k, v in (payment.provider_meta or {}).items() if k != "cloud"}
    await commit(db)


async def send(db: AsyncSession, adapter: Adapter, user: CurrentUser) -> Result:
    """Send the pending payment to the signed-in person's terminal. Sending twice is safe: the second call only checks."""
    payment, sale = await adapter.load()
    _check_payable(payment)
    done = _settled(payment, sale)
    if done:
        return done
    cloud = _cloud(payment)
    if not cloud.get("reference_id") and payment.amount < settings.PINELABS_MIN_AMOUNT:
        raise ValidationFailed(f"The terminal takes {settings.PINELABS_MIN_AMOUNT} rupee or more", code="terminal_amount_too_small")
    if cloud.get("reference_id"):
        return await _poll(adapter, payment, sale, cloud)
    on = _on(cloud)
    if not on["client_id"]:
        machine = await machines.pinelabs_machine(db, user, sale.branch_id)
        on = {"store_id": machine.store_id, "client_id": machine.client_id}
        # Written down before the amount leaves this server: if we stop before the answer, the payment still says it may be on
        # a terminal, so it can never be cancelled as "never sent".
        payment, sale = await _remember(db, adapter, payment, on)
        done = _settled(payment, sale)
        if done:
            return done
        cloud = _cloud(payment)  # saving let go of the lock: someone else may have sent it meanwhile
        if cloud.get("reference_id"):
            return await _poll(adapter, payment, sale, cloud)
    try:
        number = (payment.provider_meta or {}).get("billing_ref_no") or str(payment.id)[:10]
        data = await pinelabs.upload_transaction(number, payment.amount,
                                                 payment_mode=pinelabs.allowed_payment_mode(payment.payment_mode), **on)
    except pinelabs.PineLabsNotConfigured as exc:
        await _forget(db, payment)  # nothing was sent
        raise ValidationFailed(str(exc), code="pinelabs_cloud_not_configured") from exc
    except pinelabs.PineLabsError as exc:
        # We do not know whether Pine Labs received it: leave the payment pending for the cashier to check.
        return payment, sale, "unknown", f"{exc}. {MAY_BE_ON_TERMINAL}"
    reference = readings.upload_reference(data)
    if reference is None:
        message = readings.message_of(data) or "Pine Labs refused the payment"
        if readings.upload_may_be_on_terminal(data):
            return payment, sale, "unknown", f"{message}. {MAY_BE_ON_TERMINAL}"
        payment, sale = await adapter.complete("declined", None, {"ResponseMsg": message[:100]}, message)
        return payment, sale, "declined", message
    payment, sale = await _remember(db, adapter, payment, {"reference_id": reference, **on})
    return payment, sale, "pending", "Sent to the terminal. Ask the customer to pay on it."


async def check(db: AsyncSession, adapter: Adapter) -> Result:
    """Ask Pine Labs how a sent payment went, and record the answer once it is final."""
    payment, sale = await adapter.load()
    _check_payable(payment)
    done = _settled(payment, sale)
    if done:
        return done
    cloud = _cloud(payment)
    if not cloud.get("reference_id"):
        return payment, sale, "unknown", MAY_BE_ON_TERMINAL if cloud.get("client_id") else (
            "This payment was not sent to the terminal. Mark it as not charged to collect again.")
    return await _poll(adapter, payment, sale, cloud)


async def cancel(db: AsyncSession, adapter: Adapter) -> Result:
    """Cancel a sent payment on the terminal. If it was already paid, the answer says so and it is recorded as approved."""
    payment, sale = await adapter.load()
    _check_payable(payment)
    done = _settled(payment, sale)
    if done:
        return done
    cloud = _cloud(payment)
    if cloud.get("client_id") and not cloud.get("reference_id"):
        # It was sent but Pine Labs' answer never came: it may be waiting on the terminal, and without a reference it cannot be
        # cancelled from here. Calling it declined would let the customer be charged twice.
        return payment, sale, "unknown", MAY_BE_ON_TERMINAL
    if not cloud.get("reference_id"):
        payment, sale = await adapter.complete("declined", None, {}, "Cancelled before it was sent to the terminal")
        return payment, sale, "declined", "Cancelled"
    try:
        await pinelabs.cancel_transaction(cloud["reference_id"], payment.amount, **_on(cloud))
    except pinelabs.PineLabsNotConfigured as exc:
        raise ValidationFailed(str(exc), code="pinelabs_cloud_not_configured") from exc
    except pinelabs.PineLabsError as exc:
        return payment, sale, "unknown", f"{exc}. The payment is still pending: check the terminal."
    # Whatever Pine Labs answered to the cancel, its status is the truth (the customer may have paid a moment before).
    payment, sale, state, message = await _poll(adapter, payment, sale, cloud)
    if state == "pending":
        message = "Cancel sent. Check again in a moment; do not collect this amount another way until it shows cancelled."
    return payment, sale, state, message
