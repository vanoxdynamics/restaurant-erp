"""
Hardware shop sales: one request makes a numbered tax invoice and takes the goods out of stock in their base units; it is then
paid with the shared tender rules (`retailkit.tenders`) and/or charged to the customer's account. Plan:
docs/retail-modules/02-hardware.md sections 3.4, 3.5, 3.7 (void) and 3.9.

A sale is never refused for stock: the shelf is the truth and the count catches up.
"""

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

from fastapi import BackgroundTasks
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.audit import record_audit
from app.core.auth import CurrentUser, require_branch_access, resolve_approver, resolve_branch_id
from app.core.clock import business_date, utcnow
from app.core.enums import AuditAction, BillStatus, HardwareLedgerKind, HardwareMovementKind, PaymentStatus, Topic
from app.core.errors import Conflict, InvalidTransition, ValidationFailed
from app.core.events import commit, queue_event
from app.core.lookups import get_or_404
from app.core.money import ZERO, q
from app.core.numbering import next_document_number
from app.core.pagination import PageParams, paginate
from app.models.customers import Customer
from app.models.floor import Branch
from app.models.hardware import (
    HardwareAccount,
    HardwareAccountReceipt,
    HardwarePayment,
    HardwareReturn,
    HardwareSale,
    HardwareSaleLine,
)
from app.models.staff import StaffUser
from app.modules.business.service import bill_name, load_with_logo, logo_data_url
from app.modules.hardware import accounts, cart
from app.modules.hardware import stock as stocks
from app.modules.hardware.catalog import load_settings
from app.modules.retailkit import receipt as rk
from app.modules.retailkit.tenders import PAYABLE, Tenders
from app.schemas.hardware import HardwareChargeToAccount, HardwareSaleCreate, HardwareVoid
from app.worker.tasks import send_manager_push_alert

ENTITY = "hardware_sale"
SALE_LOADERS = (selectinload(HardwareSale.payments), selectinload(HardwareSale.lines))
CLIENT_SALE_INDEX = "uq_hardware_sales_branch_client_sale"


async def _on_settled(db: AsyncSession, sale: Any) -> None:
    queue_event(db, sale.branch_id, Topic.BILLING, "hardware.sale.settled", sale.id, {"sale_number": sale.sale_number})


class _SaleTenders(Tenders[HardwareSale, HardwarePayment]):
    async def load(self, db: AsyncSession, sale_id: uuid.UUID, *, for_update: bool = False) -> HardwareSale:
        return await load_sale(db, sale_id, for_update=for_update)


tenders = _SaleTenders(HardwareSale, HardwarePayment, entity_type=ENTITY, event_prefix="hardware.sale", on_settled=_on_settled)


async def load_sale(db: AsyncSession, sale_id: uuid.UUID, *, for_update: bool = False) -> HardwareSale:
    return await get_or_404(db, HardwareSale, sale_id, *SALE_LOADERS, for_update=for_update, populate_existing=True)


async def get_sale(db: AsyncSession, user: CurrentUser, sale_id: uuid.UUID) -> HardwareSale:
    sale = await load_sale(db, sale_id)
    require_branch_access(user, sale.branch_id)
    return sale


async def list_sales(
    db: AsyncSession, user: CurrentUser, params: PageParams, branch_id: Optional[uuid.UUID], *, on_date: Optional[date],
    status: Optional[BillStatus], customer_id: Optional[uuid.UUID], search: Optional[str], phone: Optional[str] = None,
) -> Tuple[List[HardwareSale], int]:
    branch_id = resolve_branch_id(user, branch_id)
    stmt = (select(HardwareSale).where(HardwareSale.branch_id == branch_id).options(*SALE_LOADERS)
            .order_by(HardwareSale.created_at.desc(), HardwareSale.id))
    if on_date is not None:
        stmt = stmt.where(HardwareSale.business_date == on_date)
    if status is not None:
        stmt = stmt.where(HardwareSale.status == status.value)
    if customer_id is not None:
        stmt = stmt.where(HardwareSale.customer_id == customer_id)
    if search and search.strip():
        stmt = stmt.where(HardwareSale.sale_number.ilike(f"%{search.strip().replace('%', '')}%"))
    if phone and phone.strip():
        digits = "".join(ch for ch in phone if ch.isdigit())
        if digits:
            stmt = stmt.where(HardwareSale.customer_id.in_(
                select(Customer.id).where(Customer.organization_id == user.organization_id, Customer.phone.ilike(f"%{digits}%"))))
    return await paginate(db, stmt, params)


async def _existing(db: AsyncSession, branch_id: uuid.UUID, client_sale_id: str) -> Optional[HardwareSale]:
    found = await db.scalar(select(HardwareSale.id).where(HardwareSale.branch_id == branch_id,
                                                          HardwareSale.client_sale_id == client_sale_id))
    return await load_sale(db, found) if found is not None else None


async def insert_sale(
    db: AsyncSession, user: CurrentUser, branch: Branch, *, header: Dict[str, Any], lines: List[Dict[str, Any]],
    client_sale_id: Optional[str],
) -> Optional[HardwareSale]:
    """
    Store a sale and its lines and take the goods out of stock (base units), in the caller's transaction. Returns None after a
    rollback when the same `client_sale_id` was stored by a request that raced this one; the caller then returns that sale.
    """
    sale = HardwareSale(id=uuid.uuid4(), branch_id=branch.id, sale_number=await next_document_number(db, branch, "bill"),
                        business_date=business_date(branch.timezone), created_by_id=user.staff_id, paid_amount=ZERO,
                        on_account_amount=ZERO, status=BillStatus.UNPAID.value, client_sale_id=client_sale_id, **header)
    sale.payments = []
    sale.lines = [HardwareSaleLine(branch_id=branch.id, returned_base_quantity=Decimal("0"), **line) for line in lines]
    if sale.grand_total == ZERO:  # given away entirely: nothing to collect
        sale.status = BillStatus.PAID.value
        sale.settled_at = utcnow()
    db.add(sale)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        if client_sale_id is not None and CLIENT_SALE_INDEX in str(exc.orig):
            return None
        raise
    sold: Dict[uuid.UUID, Decimal] = {}
    for line in lines:
        sold[line["product_id"]] = sold.get(line["product_id"], Decimal("0")) + line["base_quantity"]
    levels = await stocks.lock_levels(db, branch.id, sold)
    for product_id, base in sold.items():
        stocks.move(db, levels[product_id], HardwareMovementKind.SALE, -base, user_id=user.staff_id, sale_id=sale.id)
    queue_event(db, branch.id, Topic.BILLING, "hardware.sale.created", sale.id,
                {"sale_number": sale.sale_number, "grand_total": str(sale.grand_total)})
    stocks.announce(db, branch.id, sold)
    return sale


def audit_pricing(db: AsyncSession, user: CurrentUser, branch_id: uuid.UUID, priced: cart.PricedCart, approver_id: Optional[uuid.UUID],
                  *, entity_type: str, entity_id: uuid.UUID, number: str, discount_reason: Optional[str]) -> None:
    for line in priced.below_floor:
        record_audit(db, branch_id=branch_id, action=AuditAction.PRICE_OVERRIDE, actor_id=user.staff_id, approver_id=approver_id,
                     entity_type=entity_type, entity_id=entity_id, amount=line.unit_price,
                     details={"number": number, "product_id": str(line.product.id), "unit": line.unit,
                              "list_price": line.list_price, "floor": line.floor, "price": line.unit_price,
                              "line_discount": line.line_discount})
    if priced.high_discount:
        record_audit(db, branch_id=branch_id, action=AuditAction.HIGH_DISCOUNT, actor_id=user.staff_id, approver_id=approver_id,
                     entity_type=entity_type, entity_id=entity_id, amount=priced.invoice.discount,
                     details={"number": number, "subtotal": priced.invoice.subtotal, "reason": discount_reason})


async def create_sale(
    db: AsyncSession, user: CurrentUser, payload: HardwareSaleCreate, *, redis_client: Any = None,
    background: Optional[BackgroundTasks] = None,
) -> HardwareSale:
    branch_id = resolve_branch_id(user, payload.branch_id)
    if payload.client_sale_id is not None:
        existing = await _existing(db, branch_id, payload.client_sale_id)
        if existing is not None:
            return existing
    branch = await get_or_404(db, Branch, branch_id)
    settings = await load_settings(db, user.organization_id)
    customer, account = await cart.customer_and_account(db, user, payload.customer_id)
    tier = cart.default_tier(account, payload.price_tier)
    priced = await cart.price_cart(db, user, branch=branch, settings=settings, customer=customer, account=account,
                                   lines=payload.lines, bill_discount=payload.bill_discount, tier=tier)
    approver_id = None
    if priced.needs_approval:
        approver_id = await resolve_approver(db, user, branch_id, payload.approver_pin, redis_client)

    header = {**cart.totals(priced), "customer_id": customer.id if customer else None, "price_tier": tier.value,
              "discount_reason": payload.discount_reason, "notes": payload.notes,
              "discount_approved_by_id": approver_id if priced.high_discount else None,
              "buyer_gstin": priced.buyer_gstin, "place_of_supply": priced.place_of_supply, "is_interstate": priced.interstate}
    sale = await insert_sale(db, user, branch, header=header, lines=cart.line_values(priced), client_sale_id=payload.client_sale_id)
    if sale is None:
        existing = await _existing(db, branch_id, payload.client_sale_id or "")
        if existing is not None:
            return existing
        raise Conflict("The sale could not be saved; try again", code="sale_conflict")
    audit_pricing(db, user, branch_id, priced, approver_id, entity_type=ENTITY, entity_id=sale.id, number=sale.sale_number,
                  discount_reason=payload.discount_reason)
    await commit(db)
    if priced.high_discount and background is not None:
        background.add_task(send_manager_push_alert, branch_id, "High discount",
                            f"{sale.sale_number}: ₹{priced.invoice.discount} off by {user.full_name}", {"sale_id": str(sale.id)})
    return await load_sale(db, sale.id)


async def charge_to_account(
    db: AsyncSession, user: CurrentUser, sale_id: uuid.UUID, payload: HardwareChargeToAccount, *, redis_client: Any = None,
) -> HardwareSale:
    """Put part or all of what the sale owes on the customer's account. Over the credit limit needs a manager."""
    sale = await load_sale(db, sale_id, for_update=True)  # the sale first, then the account
    require_branch_access(user, sale.branch_id)
    if sale.status not in PAYABLE:
        raise InvalidTransition(f"Sale is {sale.status}", details={"status": sale.status})
    Tenders.refuse_while_terminal_pending(sale)
    if sale.customer_id is None:
        raise Conflict("Put a customer with an account on the sale first", code="customer_required")
    amount = q(payload.amount) if payload.amount is not None else sale.balance_due
    if amount <= ZERO or amount > sale.balance_due:
        raise ValidationFailed("The amount must be above zero and no more than the balance due", code="invalid_amount",
                               details={"balance_due": str(sale.balance_due)})
    account = await accounts.require_account(db, user, sale.customer_id)
    if account.balance + amount > account.credit_limit:
        approver_id = await resolve_approver(db, user, sale.branch_id, payload.approver_pin, redis_client)
        record_audit(db, branch_id=sale.branch_id, action=AuditAction.CREDIT_LIMIT_OVERRIDE, actor_id=user.staff_id,
                     approver_id=approver_id, entity_type=ENTITY, entity_id=sale.id, amount=amount,
                     details={"sale_number": sale.sale_number, "balance": account.balance, "credit_limit": account.credit_limit})
    accounts.post(db, account, HardwareLedgerKind.SALE, amount, user=user, branch_id=sale.branch_id, sale_id=sale.id,
                  note=sale.sale_number)
    sale.on_account_amount = q(sale.on_account_amount + amount)
    await tenders.settle_if_paid(db, sale)
    await commit(db)
    return await load_sale(db, sale.id)


async def void_sale(
    db: AsyncSession, user: CurrentUser, sale_id: uuid.UUID, payload: HardwareVoid, *, redis_client: Any = None,
    background: Optional[BackgroundTasks] = None,
) -> HardwareSale:
    """Only an unpaid sale with nothing paid and nothing on account can be voided; its goods go back."""
    sale = await load_sale(db, sale_id, for_update=True)
    require_branch_access(user, sale.branch_id)
    if sale.status != BillStatus.UNPAID.value or sale.paid_amount > ZERO or sale.on_account_amount > ZERO:
        raise Conflict("Only unpaid sales can be voided; a paid sale is undone with a return", code="refund_required",
                       details={"status": sale.status})
    Tenders.refuse_while_terminal_pending(sale)
    if len(sale.payments) == 0 and not payload.approver_pin:
        approver_id = user.id if user.is_manager else None
    else:
        approver_id = await resolve_approver(db, user, sale.branch_id, payload.approver_pin, redis_client)
    reason = payload.reason or "Cancelled before payment"
    sale.status = BillStatus.VOIDED.value
    sale.voided_by_id = user.staff_id
    sale.void_reason = reason
    back: Dict[uuid.UUID, Decimal] = {}
    for line in sale.lines:
        back[line.product_id] = back.get(line.product_id, Decimal("0")) + line.base_quantity
    levels = await stocks.lock_levels(db, sale.branch_id, back)
    for product_id, base in back.items():
        stocks.move(db, levels[product_id], HardwareMovementKind.SALE_VOID, base, user_id=user.staff_id, sale_id=sale.id)
    record_audit(db, branch_id=sale.branch_id, action=AuditAction.BILL_VOID, actor_id=user.staff_id, approver_id=approver_id,
                 entity_type=ENTITY, entity_id=sale.id, amount=sale.grand_total,
                 details={"sale_number": sale.sale_number, "reason": reason})
    queue_event(db, sale.branch_id, Topic.BILLING, "hardware.sale.voided", sale.id, {"sale_number": sale.sale_number})
    stocks.announce(db, sale.branch_id, back)
    await commit(db)
    if background is not None:
        background.add_task(send_manager_push_alert, sale.branch_id, "Sale voided",
                            f"{sale.sale_number} voided by {user.full_name}: {reason}", {"sale_id": str(sale.id)})
    return await load_sale(db, sale.id)


async def set_customer(db: AsyncSession, user: CurrentUser, sale_id: uuid.UUID, customer_id: Optional[uuid.UUID]) -> HardwareSale:
    """Change the customer on an invoice. Not once anything is on account, and not on a voided sale (prices stay as billed)."""
    sale = await load_sale(db, sale_id, for_update=True)
    require_branch_access(user, sale.branch_id)
    if sale.status == BillStatus.VOIDED.value:
        raise Conflict("This sale was cancelled", code="sale_voided", details={"status": sale.status})
    if sale.on_account_amount > ZERO:
        raise Conflict("Part of this sale is on the customer's account", code="on_account")
    customer, account = await cart.customer_and_account(db, user, customer_id)
    # The invoice's GST split was fixed when it was billed: a buyer from another state (or no longer from one) changes CGST/SGST
    # to IGST or back, which needs a new invoice.
    branch = await get_or_404(db, Branch, sale.branch_id)
    seller = cart.seller_state(branch, await load_settings(db, user.organization_id))
    buyer = cart.buyer_state(customer, account)
    interstate = seller is not None and buyer is not None and seller != buyer
    if interstate != sale.is_interstate:
        raise Conflict("This customer changes the GST on the invoice (IGST or CGST/SGST). Cancel it and bill again with them.",
                       code="place_of_supply_changed", details={"seller_state": seller, "buyer_state": buyer})
    sale.customer_id = customer.id if customer else None
    sale.buyer_gstin = customer.gstin if customer else None
    sale.place_of_supply = buyer
    await commit(db)
    return await load_sale(db, sale.id)


# --- the printed invoice -----------------------------------------------------------------------------------------------------


def _local(moment: datetime, tz: str) -> datetime:
    return moment.astimezone(ZoneInfo(tz))


def receipt_lines(lines: List[Any]) -> List[rk.RetailLine]:
    out = []
    for line in lines:
        detail = []
        if line.size_spec_snapshot:
            detail.append(line.size_spec_snapshot)
        detail.append(f"{cart.quantity_text(line.quantity, line.unit)} x {rk.money(line.unit_price)}")
        out.append(rk.RetailLine(name=line.name_snapshot, amount=line.line_total, quantity_text=cart.quantity_text(line.quantity, line.unit),
                                 detail="  ".join(detail), hsn=line.hsn_snapshot, tax_rate=line.tax_rate))
    return out


async def build_receipt(db: AsyncSession, user: CurrentUser, sale_id: uuid.UUID) -> rk.RetailReceipt:
    sale = await get_sale(db, user, sale_id)
    branch = await get_or_404(db, Branch, sale.branch_id)
    business = await load_with_logo(db, branch.organization_id)
    customer = await db.get(Customer, sale.customer_id) if sale.customer_id else None
    cashier = await db.get(StaffUser, sale.created_by_id) if sale.created_by_id else None
    footer: List[Tuple[str, str]] = []
    if sale.on_account_amount > ZERO and sale.customer_id is not None:
        footer.append(("On account", rk.money(sale.on_account_amount)))
        account = await db.scalar(select(HardwareAccount).where(HardwareAccount.customer_id == sale.customer_id))
        if account is not None:
            footer.append(("Account balance", rk.money(account.balance)))
    refs = ["VOIDED"] if sale.status == BillStatus.VOIDED.value else []
    if sale.is_interstate and sale.place_of_supply:
        refs.append(f"Place of supply: {sale.place_of_supply}")
    return rk.RetailReceipt(
        title="TAX INVOICE" if branch.gstin else "BILL", number=sale.sale_number, issued_at=_local(sale.created_at, branch.timezone),
        branch_name=branch.name, business_name=bill_name(business), logo_data_url=logo_data_url(business), address=branch.address,
        phone=branch.phone, gstin=branch.gstin, cashier=cashier.full_name if cashier else None,
        customer_name=customer.name if customer else None, customer_phone=customer.phone if customer else None,
        customer_gstin=customer.gstin if customer else None, lines=receipt_lines(sale.lines), subtotal=sale.subtotal,
        discount=sale.discount_amount, discount_reason=sale.discount_reason, taxable_value=sale.taxable_value,
        cgst=sale.tax_cgst, sgst=sale.tax_sgst, igst=sale.tax_igst, round_off=sale.round_off, grand_total=sale.grand_total,
        tax_summary=rk.tax_summary([(line.tax_rate, line.taxable_value, line.cgst + line.sgst + line.igst) for line in sale.lines]),
        payments=[rk.RetailPayment(mode=p.payment_mode, amount=p.amount, reference=p.reference_id)
                  for p in sale.payments if p.status == PaymentStatus.SUCCESS.value],
        balance_due=sale.balance_due if sale.status != BillStatus.VOIDED.value else ZERO,
        reference_lines=refs, footer_lines=footer,
    )


# --- the cash day ------------------------------------------------------------------------------------------------------------


async def cash_source(db: AsyncSession, *, branch_id: uuid.UUID, since: Optional[datetime],
                      shift_id: Optional[uuid.UUID]) -> Decimal:
    """Net cash: cash tenders on sales + cash received against accounts - cash refunds on returns."""
    taken = select(func.coalesce(func.sum(HardwarePayment.amount), 0)).where(
        HardwarePayment.payment_mode == "cash", HardwarePayment.status == PaymentStatus.SUCCESS.value)
    received = select(func.coalesce(func.sum(HardwareAccountReceipt.amount), 0)).where(HardwareAccountReceipt.payment_mode == "cash")
    refunded = select(func.coalesce(func.sum(HardwareReturn.total_amount), 0)).where(HardwareReturn.refund_mode == "cash")
    if shift_id is not None:
        taken = taken.where(HardwarePayment.shift_id == shift_id)
        received = received.where(HardwareAccountReceipt.shift_id == shift_id)
        refunded = refunded.where(HardwareReturn.shift_id == shift_id)
    else:
        taken = taken.where(HardwarePayment.branch_id == branch_id)
        received = received.where(HardwareAccountReceipt.branch_id == branch_id)
        refunded = refunded.where(HardwareReturn.branch_id == branch_id)
        if since is not None:
            taken = taken.where(HardwarePayment.created_at >= since)
            received = received.where(HardwareAccountReceipt.created_at >= since)
            refunded = refunded.where(HardwareReturn.created_at >= since)
    return (Decimal(await db.scalar(taken) or 0) + Decimal(await db.scalar(received) or 0)
            - Decimal(await db.scalar(refunded) or 0))


# --- the A4 tax invoice ------------------------------------------------------------------------------------------------------


async def seller_party(db: AsyncSession, branch: Branch) -> Any:
    from app.modules.hardware import invoice_a4
    settings = await load_settings(db, branch.organization_id)
    business = await load_with_logo(db, branch.organization_id)
    state = cart.seller_state(branch, settings)
    return invoice_a4.Party(name=branch.name, address=branch.address, phone=branch.phone, gstin=branch.gstin,
                            state_code=state), bill_name(business)


async def buyer_party(db: AsyncSession, customer_id: Optional[uuid.UUID]) -> Any:
    from app.modules.hardware import invoice_a4
    if customer_id is None:
        return None
    customer = await db.get(Customer, customer_id)
    if customer is None:
        return None
    account = await db.scalar(select(HardwareAccount).where(HardwareAccount.customer_id == customer.id))
    return invoice_a4.Party(name=customer.name, address=customer.address, phone=customer.phone, gstin=customer.gstin,
                            state_code=cart.buyer_state(customer, account))


async def a4_invoice(db: AsyncSession, user: CurrentUser, sale_id: uuid.UUID) -> str:
    from app.modules.hardware import invoice_a4
    sale = await get_sale(db, user, sale_id)
    branch = await get_or_404(db, Branch, sale.branch_id)
    seller, business_name = await seller_party(db, branch)
    extra = [(f"Paid {p.payment_mode.replace('_', ' ')}", rk.money(p.amount)) for p in sale.payments
             if p.status == PaymentStatus.SUCCESS.value]
    if sale.on_account_amount > ZERO:
        extra.append(("On account", rk.money(sale.on_account_amount)))
    if sale.balance_due > ZERO and sale.status != BillStatus.VOIDED.value:
        extra.append(("Balance due", rk.money(sale.balance_due)))
    title = "TAX INVOICE" if branch.gstin else "BILL OF SUPPLY"
    if sale.status == BillStatus.VOIDED.value:
        title += " (VOIDED)"
    return invoice_a4.render(
        title=title, number=sale.sale_number, issued_at=_local(sale.created_at, branch.timezone), seller=seller,
        buyer=await buyer_party(db, sale.customer_id), lines=sale.lines, subtotal=sale.subtotal, discount=sale.discount_amount,
        taxable_value=sale.taxable_value, cgst=sale.tax_cgst, sgst=sale.tax_sgst, igst=sale.tax_igst, round_off=sale.round_off,
        grand_total=sale.grand_total, interstate=sale.is_interstate, place_of_supply=sale.place_of_supply or seller.state_code,
        extra_rows=extra, notes=sale.notes, business_name=business_name,
    )
