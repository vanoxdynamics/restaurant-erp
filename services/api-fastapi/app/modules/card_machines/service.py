"""
Card machines and who uses them. A machine belongs to one branch and can be linked to one staff member:
- Pine Labs: a payment goes to the signed-in person's own machine.
- Worldline: what a machine reports is filed under its branch and its person.
"""

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import List, Optional, Sequence, Set, Tuple

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CurrentUser, require_branch_access
from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.core.errors import Conflict, ValidationFailed
from app.core.enums import PaymentStatus
from app.core.events import commit
from app.core.lookups import get_or_404
from app.models import (AggregatorTransaction, ApparelPayment, ApparelSale, Bill, CardMachine, HardwarePayment, HardwareSale,
                        Payment, StaffUser, WorldlineTransaction)
from app.schemas.card_machines import CardMachineCreate, CardMachineUpdate, CardTransactionRead

logger = logging.getLogger("card_machines")

PINELABS, WORLDLINE = "pinelabs", "worldline"


async def list_machines(db: AsyncSession, branch_id: uuid.UUID) -> Sequence[CardMachine]:
    return (await db.scalars(select(CardMachine).where(CardMachine.branch_id == branch_id)
                             .order_by(CardMachine.name, CardMachine.id))).all()


async def _check_staff(db: AsyncSession, user: CurrentUser, branch_id: uuid.UUID, staff_id: uuid.UUID) -> None:
    staff = await db.get(StaffUser, staff_id)
    if staff is None or staff.organization_id != user.organization_id or not staff.is_active \
            or staff.branch_id not in (None, branch_id):
        raise ValidationFailed("Choose an active staff member of this branch", code="staff_not_in_branch")


async def _save(db: AsyncSession) -> None:
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        if "uq_card_machines_staff" in str(exc.orig):
            raise Conflict("This person already has a machine from this provider. Unlink that one first.",
                           code="staff_has_machine") from exc
        raise Conflict("This machine is already registered", code="machine_taken") from exc
    await commit(db)


async def add_machine(db: AsyncSession, user: CurrentUser, payload: CardMachineCreate) -> CardMachine:
    require_branch_access(user, payload.branch_id)
    if payload.provider == WORLDLINE and settings.WORLDLINE_TERMINALS.get(payload.terminal_id, payload.branch_id) != payload.branch_id:
        raise Conflict("This machine is already registered", code="machine_taken")
    if payload.staff_id:
        await _check_staff(db, user, payload.branch_id, payload.staff_id)
    machine = CardMachine(**{**payload.model_dump(), "store_id": payload.store_id or ""})
    db.add(machine)
    await _save(db)
    logger.info("Card machine %s added to branch %s by %s", machine.id, machine.branch_id, user.id)
    return machine


async def _for_edit(db: AsyncSession, user: CurrentUser, machine_id: uuid.UUID) -> CardMachine:
    machine = await get_or_404(db, CardMachine, machine_id, for_update=True)
    require_branch_access(user, machine.branch_id)
    return machine


async def update_machine(db: AsyncSession, user: CurrentUser, machine_id: uuid.UUID, payload: CardMachineUpdate) -> CardMachine:
    machine = await _for_edit(db, user, machine_id)
    if payload.name:
        machine.name = payload.name
    if "staff_id" in payload.model_fields_set:
        if payload.staff_id:
            await _check_staff(db, user, machine.branch_id, payload.staff_id)
        machine.staff_id = payload.staff_id
    await _save(db)
    logger.info("Card machine %s now linked to %s, by %s", machine_id, machine.staff_id, user.id)
    return machine


async def remove_machine(db: AsyncSession, user: CurrentUser, machine_id: uuid.UUID) -> None:
    await db.delete(await _for_edit(db, user, machine_id))
    await commit(db)
    logger.info("Card machine %s removed by %s", machine_id, user.id)


# --- which machine a payment goes to ------------------------------------------------------------------------------------


@dataclass(frozen=True)
class PineLabsMachine:
    store_id: str
    client_id: str


async def pinelabs_machine(db: AsyncSession, user: CurrentUser, branch_id: uuid.UUID) -> PineLabsMachine:
    """
    The signed-in person's own machine, else the branch's only unlinked one. A branch with no machine registered uses the
    server's default machine, unless that one is registered to another branch.
    """
    machines = [m for m in await list_machines(db, branch_id) if m.provider == PINELABS]
    if machines:
        own = [m for m in machines if m.staff_id == user.id]
        shared = [m for m in machines if m.staff_id is None]
        if own or len(shared) == 1:
            chosen = (own or shared)[0]
            return PineLabsMachine(chosen.store_id, chosen.terminal_id)
        raise ValidationFailed("No card machine is linked to you. Ask the owner to link one in the admin app.",
                               code="card_machine_not_linked")
    default = PineLabsMachine(settings.PINELABS_STORE_ID, settings.PINELABS_CLIENT_ID)
    taken = None
    if default.store_id and default.client_id:
        # This request may only see its own business's rows, so the server-wide question is asked on a session of its own.
        async with AsyncSessionLocal() as everyone:
            taken = await everyone.scalar(select(CardMachine.id).where(
                CardMachine.provider == PINELABS, CardMachine.terminal_id == default.client_id,
                CardMachine.store_id == default.store_id))
        if taken is None:
            return default
    raise ValidationFailed("No card machine is set up for this branch. The owner can add one in the admin app.",
                           code="card_machine_not_linked")


# --- whose machine a Worldline report came from ---------------------------------------------------------------------------


async def worldline_owner(db: AsyncSession, tid: str, mid: str = "") -> Tuple[Optional[uuid.UUID], Optional[uuid.UUID]]:
    """(branch, staff) for a report. The server's own settings decide the branch first, then the machines set up in the app."""
    tid, mid = tid.upper(), mid.upper()
    machine = await db.scalar(select(CardMachine).where(
        CardMachine.provider == WORLDLINE, CardMachine.terminal_id == tid)) if tid else None
    branch_id = settings.WORLDLINE_TERMINALS.get(tid) if tid else None
    if branch_id is None and machine is not None:
        return machine.branch_id, machine.staff_id
    if branch_id is None and mid:
        branch_id = settings.WORLDLINE_MERCHANTS.get(mid)
        if branch_id is None:
            # A merchant id alone names a branch only when every machine that carries it is in that branch.
            same = (await db.scalars(select(CardMachine).where(
                CardMachine.provider == WORLDLINE, CardMachine.merchant_id == mid))).all()
            if len({m.branch_id for m in same}) == 1:
                return same[0].branch_id, same[0].staff_id if len(same) == 1 and not tid else None
    return branch_id, machine.staff_id if machine is not None and machine.branch_id == branch_id else None


SALES = ((Payment, Bill, Payment.bill_id, Bill.bill_number),
         (ApparelPayment, ApparelSale, ApparelPayment.sale_id, ApparelSale.sale_number),
         (HardwarePayment, HardwareSale, HardwarePayment.sale_id, HardwareSale.sale_number))

# --- the list of card/UPI payments ----------------------------------------------------------------------------------------


def _pinelabs_row(payment, number: str, staff_name: Optional[str]) -> CardTransactionRead:
    meta = payment.provider_meta or {}

    def text(key: str) -> str:
        return str(meta.get(key) or "").strip()

    return CardTransactionRead(
        id=payment.id, source=PINELABS, payment_mode=payment.payment_mode, amount=payment.amount, status=payment.status,
        transaction_type=text("TransactionType"), rrn=text("RetrievalReferenceNumber"),
        terminal_id=text("TerminalId") or str((meta.get("cloud") or {}).get("client_id") or ""), merchant_id=text("MerchantId"),
        payer=text("CardNumber"), staff_name=staff_name, bill_number=number, created_at=payment.created_at)


MATCH_WINDOW = timedelta(days=1)


async def _bills_by_reference(db: AsyncSession, branch_id: uuid.UUID, wanted: List[Tuple[Decimal, datetime, Set[str]]],
                              ) -> List[Optional[str]]:
    """
    The bill each Worldline report belongs to: a payment keyed in by hand with the report's RRN, UPI reference or approval code,
    for the same amount, within a day. Only shown to staff; it never pays anything. Two candidates means no answer.
    """
    references = set().union(*(refs for _, _, refs in wanted)) if wanted else set()
    if not references:
        return [None] * len(wanted)
    first, last = min(at for _, at, _ in wanted) - MATCH_WINDOW, max(at for _, at, _ in wanted) + MATCH_WINDOW
    keyed: List[Tuple[str, Decimal, datetime, str]] = []
    for model, sale, key, number in SALES:
        reference = func.upper(func.trim(model.reference_id))
        keyed += [tuple(row) for row in await db.execute(
            select(reference, model.amount, model.created_at, number).join(sale, sale.id == key)
            .where(sale.branch_id == branch_id, model.provider == "manual", model.status == PaymentStatus.SUCCESS.value,
                   model.created_at.between(first, last), reference.in_(references)))]
    out: List[Optional[str]] = []
    for amount, at, refs in wanted:
        found = {bill for ref, paid, when, bill in keyed if ref in refs and paid == amount and abs(when - at) <= MATCH_WINDOW}
        out.append(found.pop() if len(found) == 1 else None)
    return out


def _references(*values: str) -> Set[str]:
    return {v.strip().upper() for v in values if v and len(v.strip()) >= 4}


async def list_transactions(db: AsyncSession, branch_id: uuid.UUID, limit: int, provider: Optional[str] = None) -> List[CardTransactionRead]:
    """The branch's latest card/UPI payments: taken on Pine Labs from a bill, or reported by Worldline. Newest first."""
    items: List[CardTransactionRead] = []
    for model, sale, key, number in SALES if provider != WORLDLINE else ():
        rows = await db.execute(
            select(model, number, StaffUser.full_name).join(sale, sale.id == key)
            .outerjoin(StaffUser, StaffUser.id == model.received_by_id)
            .where(sale.branch_id == branch_id, model.provider == PINELABS)
            .order_by(model.created_at.desc()).limit(limit))
        items += [_pinelabs_row(*row) for row in rows]

    if provider == PINELABS:
        return sorted(items, key=lambda t: t.created_at, reverse=True)[:limit]

    def reports(model):
        return (select(model, StaffUser.full_name).outerjoin(StaffUser, StaffUser.id == model.staff_id)
                .where(model.branch_id == branch_id).order_by(model.created_at.desc()).limit(limit))

    cards = (await db.execute(reports(WorldlineTransaction))).all()
    card_bills = await _bills_by_reference(
        db, branch_id, [(t.amount, t.created_at, _references(t.rrn, t.app_code)) for t, _ in cards])
    for (txn, staff_name), bill_number in zip(cards, card_bills, strict=True):
        items.append(CardTransactionRead(
            id=txn.id, source="worldline_card", payment_mode="card", amount=txn.amount, status=txn.status,
            transaction_type=txn.txn_type, rrn=txn.rrn, terminal_id=txn.tid, merchant_id=txn.mid,
            payer=txn.masked_card_number, staff_name=staff_name, bill_number=bill_number, created_at=txn.created_at))

    upis = (await db.execute(reports(AggregatorTransaction))).all()
    upi_bills = await _bills_by_reference(
        db, branch_id, [(t.txn_amount, t.created_at, _references(t.ref_no, t.primary_id, t.auth_code)) for t, _ in upis])
    for (txn, staff_name), bill_number in zip(upis, upi_bills, strict=True):
        card = txn.transaction_type == "1"
        items.append(CardTransactionRead(
            id=txn.id, source="worldline_upi", payment_mode="card" if card else "upi", amount=txn.txn_amount, status="success",
            transaction_type="BharatQR" if card else "UPI", rrn=txn.ref_no, terminal_id=txn.tid, merchant_id=txn.mid,
            payer=txn.mpan if card else txn.customer_vpa, staff_name=staff_name, bill_number=bill_number, created_at=txn.created_at))
    return sorted(items, key=lambda t: t.created_at, reverse=True)[:limit]
