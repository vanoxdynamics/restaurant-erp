"""
Card/UPI payments through Pine Labs' cloud, for restaurant bills (/billing) and shop sales (/apparel, /hardware). The payment is started
with the module's usual terminal-payment call (saved as pending); these calls send it to the terminal, check it and cancel it.
"""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CurrentUser, get_current_user, require_category, resolve_branch_id
from app.core.database import get_db
from app.core.enums import BusinessCategory
from app.modules.apparel import sales as apparel_sales
from app.modules.apparel.router import cashiers as apparel_cashiers, _result as apparel_result
from app.modules.billing.router import _result as bill_result, cashier_roles
from app.modules.billing import service as billing_service
from app.modules.pinelabs_cloud import pending, service
from app.modules.hardware import sales as hardware_sales
from app.modules.hardware.router import _result as hardware_result, cashiers as hardware_cashiers
from app.schemas.apparel import ApparelPaymentResult
from app.schemas.billing import PaymentResult, TerminalPaymentComplete
from app.schemas.hardware import HardwarePaymentResult

router = APIRouter(tags=["Pine Labs cloud"], dependencies=[Depends(get_current_user)])

# The shops' calls live here, outside their own routers, so they repeat those routers' business-type guard.
dress_shop_only = [Depends(require_category(BusinessCategory.APPAREL))]
hardware_shop_only = [Depends(require_category(BusinessCategory.HARDWARE))]


class CloudConfigRead(BaseModel):
    enabled: bool


class CloudBillPaymentResult(PaymentResult):
    state: str  # pending | approved | declined | unknown
    message: str


class CloudApparelPaymentResult(ApparelPaymentResult):
    state: str
    message: str


class CloudHardwarePaymentResult(HardwarePaymentResult):
    state: str
    message: str


class UnfinishedPaymentRead(BaseModel):
    """A card/UPI terminal payment whose result is not known: the money may have been taken."""
    id: uuid.UUID
    scope: Literal["billing", "apparel", "hardware"]  # whose endpoints finish it
    number: str  # bill or sale number
    payment_mode: str
    amount: Decimal
    billing_ref_no: str
    can_check: bool  # Pine Labs can be asked; otherwise it is resolved from the charge slip
    created_at: datetime


@router.get("/billing/unfinished-payments", response_model=List[UnfinishedPaymentRead])
async def unfinished_payments(branch_id: Optional[uuid.UUID] = None, user: CurrentUser = Depends(cashier_roles),
                              db: AsyncSession = Depends(get_db)):
    """The branch's card/UPI payments still waiting for a result, oldest first: finish these before closing the day."""
    return await pending.list_unfinished(db, resolve_branch_id(user, branch_id))


@router.get("/billing/terminal-cloud", response_model=CloudConfigRead)
async def cloud_config(user: CurrentUser = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Whether this server can send card/UPI payments to terminals through Pine Labs' cloud."""
    return CloudConfigRead(enabled=await service.is_enabled(db, user))


# --- restaurant bills ---------------------------------------------------------------------------------------------------


def _bill_adapter(db: AsyncSession, user: CurrentUser, payment_id: uuid.UUID, background=None) -> service.Adapter:
    async def load():
        return await billing_service._load_payment_and_bill(db, user, payment_id)

    async def complete(outcome: str, code: Optional[str], details: Dict[str, Any], message: str):
        payload = TerminalPaymentComplete(outcome=outcome, approval_code=code, message=message[:255], source="terminal",
                                          details=details)
        return await billing_service.complete_terminal_payment(db, user, payment_id, payload, background)

    return service.Adapter(load, complete)


def _bill_result(outcome) -> CloudBillPaymentResult:
    payment, bill, state, message = outcome
    base = bill_result(payment, bill)
    return CloudBillPaymentResult(payment=base.payment, bill=base.bill, state=state, message=message)


@router.post("/billing/payments/{payment_id}/cloud/send", response_model=CloudBillPaymentResult)
async def send_bill_payment(payment_id: uuid.UUID, user: CurrentUser = Depends(cashier_roles), db: AsyncSession = Depends(get_db)):
    """Send a pending card/UPI payment to the terminal. Sending again only checks it."""
    return _bill_result(await service.send(db, _bill_adapter(db, user, payment_id), user))


@router.post("/billing/payments/{payment_id}/cloud/check", response_model=CloudBillPaymentResult)
async def check_bill_payment(payment_id: uuid.UUID, user: CurrentUser = Depends(cashier_roles), db: AsyncSession = Depends(get_db)):
    """Ask Pine Labs how the payment went; an approved or failed answer is recorded."""
    return _bill_result(await service.check(db, _bill_adapter(db, user, payment_id)))


@router.post("/billing/payments/{payment_id}/cloud/cancel", response_model=CloudBillPaymentResult)
async def cancel_bill_payment(payment_id: uuid.UUID, user: CurrentUser = Depends(cashier_roles), db: AsyncSession = Depends(get_db)):
    """Cancel the payment on the terminal (if the customer already paid, it is recorded as approved)."""
    return _bill_result(await service.cancel(db, _bill_adapter(db, user, payment_id)))


# --- shop sales ---------------------------------------------------------------------------------------------------------


def _sale_adapter(db: AsyncSession, user: CurrentUser, payment_id: uuid.UUID, tenders: Any = apparel_sales.tenders) -> service.Adapter:
    async def load():
        return await tenders._payment_and_sale(db, user, payment_id)

    async def complete(outcome: str, code: Optional[str], details: Dict[str, Any], message: str):
        return await tenders.complete_terminal(db, user, payment_id, outcome=outcome, approval_code=code, details=details,
                                               source="terminal", message=message[:255])

    return service.Adapter(load, complete)


def _sale_result(outcome) -> CloudApparelPaymentResult:
    payment, sale, state, message = outcome
    base = apparel_result(payment, sale)
    return CloudApparelPaymentResult(payment=base.payment, sale=base.sale, state=state, message=message)


@router.post("/apparel/payments/{payment_id}/cloud/send", response_model=CloudApparelPaymentResult, dependencies=dress_shop_only)
async def send_sale_payment(payment_id: uuid.UUID, user: CurrentUser = Depends(apparel_cashiers), db: AsyncSession = Depends(get_db)):
    return _sale_result(await service.send(db, _sale_adapter(db, user, payment_id), user))


@router.post("/apparel/payments/{payment_id}/cloud/check", response_model=CloudApparelPaymentResult, dependencies=dress_shop_only)
async def check_sale_payment(payment_id: uuid.UUID, user: CurrentUser = Depends(apparel_cashiers), db: AsyncSession = Depends(get_db)):
    return _sale_result(await service.check(db, _sale_adapter(db, user, payment_id)))


@router.post("/apparel/payments/{payment_id}/cloud/cancel", response_model=CloudApparelPaymentResult, dependencies=dress_shop_only)
async def cancel_sale_payment(payment_id: uuid.UUID, user: CurrentUser = Depends(apparel_cashiers), db: AsyncSession = Depends(get_db)):
    return _sale_result(await service.cancel(db, _sale_adapter(db, user, payment_id)))


def _hardware_adapter(db: AsyncSession, user: CurrentUser, payment_id: uuid.UUID) -> service.Adapter:
    return _sale_adapter(db, user, payment_id, hardware_sales.tenders)


def _hardware_result(outcome) -> CloudHardwarePaymentResult:
    payment, sale, state, message = outcome
    base = hardware_result(payment, sale)
    return CloudHardwarePaymentResult(payment=base.payment, sale=base.sale, state=state, message=message)


@router.post("/hardware/payments/{payment_id}/cloud/send", response_model=CloudHardwarePaymentResult, dependencies=hardware_shop_only)
async def send_hardware_payment(payment_id: uuid.UUID, user: CurrentUser = Depends(hardware_cashiers), db: AsyncSession = Depends(get_db)):
    return _hardware_result(await service.send(db, _hardware_adapter(db, user, payment_id), user))


@router.post("/hardware/payments/{payment_id}/cloud/check", response_model=CloudHardwarePaymentResult, dependencies=hardware_shop_only)
async def check_hardware_payment(payment_id: uuid.UUID, user: CurrentUser = Depends(hardware_cashiers), db: AsyncSession = Depends(get_db)):
    return _hardware_result(await service.check(db, _hardware_adapter(db, user, payment_id)))


@router.post("/hardware/payments/{payment_id}/cloud/cancel", response_model=CloudHardwarePaymentResult, dependencies=hardware_shop_only)
async def cancel_hardware_payment(payment_id: uuid.UUID, user: CurrentUser = Depends(hardware_cashiers), db: AsyncSession = Depends(get_db)):
    return _hardware_result(await service.cancel(db, _hardware_adapter(db, user, payment_id)))
