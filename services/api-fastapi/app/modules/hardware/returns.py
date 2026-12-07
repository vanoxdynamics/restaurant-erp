"""
Hardware returns and credit notes. Plan: docs/retail-modules/02-hardware.md section 3.7.

A return is made against a paid sale. A line names a sale line, a unit (any of the product's units) and a decimal quantity; it
is converted to base units (10 m back from a 1-coil line is `unit = m, quantity = 10`). Values come from the sale line's stored
amounts in proportion to base units, and the return that takes the last base units of a line takes what is left, so a line
refunds exactly its total.

A sale with anything charged to the account is refunded to the account (a `return` ledger entry), whatever was asked; other
sales are refunded in cash or to the account. There is no store credit.
"""

import uuid
from datetime import date
from decimal import Decimal
from typing import Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

from fastapi import BackgroundTasks
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.audit import record_audit
from app.core.auth import CurrentUser, require_branch_access, resolve_branch_id
from app.core.clock import business_date
from app.core.enums import AuditAction, BillStatus, HardwareLedgerKind, HardwareMovementKind, HardwareRefundMode, Topic
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.core.events import commit, queue_event
from app.core.lookups import get_or_404
from app.core.money import ZERO, q
from app.core.numbering import next_document_number
from app.core.pagination import PageParams, paginate
from app.models.customers import Customer
from app.models.floor import Branch
from app.models.hardware import HardwareProduct, HardwareReturn, HardwareReturnLine, HardwareSaleLine
from app.models.staff import StaffUser
from app.modules.business.service import bill_name, load_with_logo, logo_data_url
from app.modules.hardware import accounts, cart, pricing
from app.modules.hardware import stock as stocks
from app.modules.hardware.catalog import PRODUCT_LOADERS
from app.modules.hardware.sales import ENTITY, load_sale
from app.modules.retailkit import receipt as rk
from app.modules.staff.service import get_open_shift
from app.schemas.hardware import HardwareReturnCreate

RETURN_LOADERS = (selectinload(HardwareReturn.lines),)
CLIENT_RETURN_INDEX = "uq_hardware_returns_branch_client_return"
KEYS = ("amount", "taxable", "cgst", "sgst", "igst")


async def load_return(db: AsyncSession, return_id: uuid.UUID) -> HardwareReturn:
    return await get_or_404(db, HardwareReturn, return_id, *RETURN_LOADERS, populate_existing=True)


async def get_return(db: AsyncSession, user: CurrentUser, return_id: uuid.UUID) -> HardwareReturn:
    found = await load_return(db, return_id)
    require_branch_access(user, found.branch_id)
    return found


async def list_returns(
    db: AsyncSession, user: CurrentUser, params: PageParams, branch_id: Optional[uuid.UUID], *, sale_id: Optional[uuid.UUID],
    on_date: Optional[date],
) -> Tuple[List[HardwareReturn], int]:
    branch_id = resolve_branch_id(user, branch_id)
    stmt = (select(HardwareReturn).where(HardwareReturn.branch_id == branch_id).options(*RETURN_LOADERS)
            .order_by(HardwareReturn.created_at.desc(), HardwareReturn.id))
    if sale_id is not None:
        stmt = stmt.where(HardwareReturn.sale_id == sale_id)
    if on_date is not None:
        stmt = stmt.where(HardwareReturn.business_date == on_date)
    return await paginate(db, stmt, params)


async def _existing(db: AsyncSession, branch_id: uuid.UUID, client_return_id: str) -> Optional[HardwareReturn]:
    found = await db.scalar(select(HardwareReturn.id).where(HardwareReturn.branch_id == branch_id,
                                                            HardwareReturn.client_return_id == client_return_id))
    return await load_return(db, found) if found is not None else None


def _share(whole: Decimal, base: Decimal, of: Decimal, left: Decimal, last: bool) -> Decimal:
    return left if last else min(left, q(whole * base / of))


def _factor(product: HardwareProduct, line: HardwareSaleLine, unit: Optional[str]) -> Tuple[str, Decimal]:
    """The unit a return line is typed in and its factor: the unit sold keeps the factor it was sold at."""
    if unit is None or unit == line.unit:
        return line.unit, line.unit_factor
    if unit == product.base_unit:
        return unit, pricing.ONE
    row = cart.unit_row(product, unit)
    return unit, row.factor if row is not None else pricing.ONE


async def create_return(
    db: AsyncSession, user: CurrentUser, payload: HardwareReturnCreate, *, background: Optional[BackgroundTasks] = None,
) -> HardwareReturn:
    sale = await load_sale(db, payload.sale_id, for_update=True)  # the sale first, then the account
    require_branch_access(user, sale.branch_id)
    branch_id = sale.branch_id
    if payload.client_return_id is not None:
        existing = await _existing(db, branch_id, payload.client_return_id)
        if existing is not None:
            return existing
    if sale.status != BillStatus.PAID.value:
        raise Conflict("Only a paid sale can have goods returned against it", code="sale_not_paid", details={"status": sale.status})

    refund_mode = HardwareRefundMode.ACCOUNT if sale.on_account_amount > ZERO else payload.refund_mode
    account = None
    if refund_mode == HardwareRefundMode.ACCOUNT:
        if sale.customer_id is None:
            raise Conflict("A refund to an account needs a customer on the sale", code="customer_required")
        account = await accounts.require_account(db, user, sale.customer_id)

    by_id: Dict[uuid.UUID, HardwareSaleLine] = {line.id: line for line in sale.lines}
    products = {p.id: p for p in (await db.scalars(
        select(HardwareProduct).where(HardwareProduct.id.in_({line.product_id for line in sale.lines}))
        .options(*PRODUCT_LOADERS))).all()}
    asked: Dict[uuid.UUID, Tuple[str, Decimal, Decimal, bool]] = {}
    for item in payload.lines:
        line = by_id.get(item.sale_line_id)
        if line is None:
            raise NotFound("Sale line not found", code="sale_line_not_found", details={"sale_line_id": str(item.sale_line_id)})
        if item.sale_line_id in asked:
            raise ValidationFailed("A line may be listed once", code="duplicate_line", details={"sale_line_id": str(item.sale_line_id)})
        product = products[line.product_id]
        unit, factor = _factor(product, line, item.unit.value if item.unit else None)
        base = pricing.base_quantity(item.quantity, factor, allow_fraction=product.allow_fraction)
        returnable = line.base_quantity - line.returned_base_quantity
        if base > returnable:
            raise Conflict("More than is left to return on this line", code="return_exceeds_sold",
                           details={"sale_line_id": str(line.id), "returnable_base": str(returnable)})
        asked[line.id] = (unit, item.quantity, base, item.restock)

    spent: Dict[uuid.UUID, Dict[str, Decimal]] = {}
    for row in (await db.execute(
        select(HardwareReturnLine.sale_line_id, func.coalesce(func.sum(HardwareReturnLine.amount), 0),
               func.coalesce(func.sum(HardwareReturnLine.taxable_value), 0), func.coalesce(func.sum(HardwareReturnLine.cgst), 0),
               func.coalesce(func.sum(HardwareReturnLine.sgst), 0), func.coalesce(func.sum(HardwareReturnLine.igst), 0))
        .where(HardwareReturnLine.sale_line_id.in_(asked)).group_by(HardwareReturnLine.sale_line_id)
    )).all():
        spent[row[0]] = dict(zip(KEYS, (Decimal(v) for v in row[1:]), strict=True))

    branch = await get_or_404(db, Branch, branch_id)
    shift = await get_open_shift(db, user.id) if refund_mode == HardwareRefundMode.CASH else None
    ret = HardwareReturn(
        id=uuid.uuid4(), branch_id=branch_id, return_number=await next_document_number(db, branch, "credit_note"), sale_id=sale.id,
        business_date=business_date(branch.timezone), reason=payload.reason, refund_mode=refund_mode.value, total_amount=ZERO,
        taxable_value=ZERO, tax_cgst=ZERO, tax_sgst=ZERO, tax_igst=ZERO, created_by_id=user.staff_id,
        shift_id=shift.id if shift else None, client_return_id=payload.client_return_id,
    )
    ret.lines = []
    back: Dict[uuid.UUID, Decimal] = {}
    for line_id, (unit, quantity, base, restock) in asked.items():
        line = by_id[line_id]
        done = spent.get(line_id, dict.fromkeys(KEYS, ZERO))
        last = base == line.base_quantity - line.returned_base_quantity
        whole = {"amount": line.line_total, "taxable": line.taxable_value, "cgst": line.cgst, "sgst": line.sgst, "igst": line.igst}
        values = {k: _share(whole[k], base, line.base_quantity, whole[k] - done[k], last) for k in KEYS}
        ret.lines.append(HardwareReturnLine(
            branch_id=branch_id, sale_line_id=line.id, unit=unit, quantity=quantity, base_quantity=base, amount=values["amount"],
            taxable_value=values["taxable"], cgst=values["cgst"], sgst=values["sgst"], igst=values["igst"], restock=restock))
        ret.total_amount += values["amount"]
        ret.taxable_value += values["taxable"]
        ret.tax_cgst += values["cgst"]
        ret.tax_sgst += values["sgst"]
        ret.tax_igst += values["igst"]
        line.returned_base_quantity += base
        if restock:
            back[line.product_id] = back.get(line.product_id, Decimal("0")) + base
    if ret.total_amount <= ZERO:
        raise ValidationFailed("There is nothing to refund on these lines", code="nothing_to_refund")

    db.add(ret)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        if payload.client_return_id is not None and CLIENT_RETURN_INDEX in str(exc.orig):
            existing = await _existing(db, branch_id, payload.client_return_id)
            if existing is not None:
                return existing
        raise

    if account is not None:
        accounts.post(db, account, HardwareLedgerKind.RETURN, -ret.total_amount, user=user, branch_id=branch_id, return_id=ret.id,
                      sale_id=sale.id, note=f"{ret.return_number} against {sale.sale_number}")
    if back:
        levels = await stocks.lock_levels(db, branch_id, back)
        for product_id, base in back.items():
            stocks.move(db, levels[product_id], HardwareMovementKind.RETURN, base, user_id=user.staff_id, return_id=ret.id,
                        sale_id=sale.id, reason=f"Return {ret.return_number}")
        stocks.announce(db, branch_id, back)
    record_audit(db, branch_id=branch_id, action=AuditAction.SALE_RETURN, actor_id=user.staff_id, approver_id=None,
                 entity_type=ENTITY, entity_id=sale.id, amount=ret.total_amount,
                 details={"sale_number": sale.sale_number, "return_number": ret.return_number, "refund_mode": ret.refund_mode,
                          "reason": payload.reason})
    queue_event(db, branch_id, Topic.BILLING, "hardware.return.created", ret.id,
                {"return_number": ret.return_number, "total_amount": str(ret.total_amount), "refund_mode": ret.refund_mode})
    await commit(db)
    if background is not None:
        from app.worker.tasks import send_manager_push_alert
        background.add_task(send_manager_push_alert, branch_id, "Sale return",
                            f"{ret.return_number}: ₹{ret.total_amount} {ret.refund_mode} ({sale.sale_number})",
                            {"return_id": str(ret.id)})
    return await load_return(db, ret.id)


async def build_receipt(db: AsyncSession, user: CurrentUser, return_id: uuid.UUID) -> rk.RetailReceipt:
    ret = await get_return(db, user, return_id)
    sale = await load_sale(db, ret.sale_id)
    sale_lines = {line.id: line for line in sale.lines}
    branch = await get_or_404(db, Branch, ret.branch_id)
    business = await load_with_logo(db, branch.organization_id)
    customer = await db.get(Customer, sale.customer_id) if sale.customer_id else None
    cashier = await db.get(StaffUser, ret.created_by_id) if ret.created_by_id else None
    lines: List[rk.RetailLine] = []
    for item in ret.lines:
        source = sale_lines[item.sale_line_id]
        lines.append(rk.RetailLine(name=source.name_snapshot, amount=item.amount,
                                   quantity_text=cart.quantity_text(item.quantity, item.unit),
                                   detail=source.size_spec_snapshot, hsn=source.hsn_snapshot, tax_rate=source.tax_rate))
    label = "Refunded in cash" if ret.refund_mode == HardwareRefundMode.CASH.value else "Credited to account"
    return rk.RetailReceipt(
        title="CREDIT NOTE", number=ret.return_number, issued_at=ret.created_at.astimezone(ZoneInfo(branch.timezone)),
        branch_name=branch.name, business_name=bill_name(business), logo_data_url=logo_data_url(business), address=branch.address,
        phone=branch.phone, gstin=branch.gstin, cashier=cashier.full_name if cashier else None,
        customer_name=customer.name if customer else None, customer_phone=customer.phone if customer else None,
        customer_gstin=customer.gstin if customer else None, lines=lines, subtotal=ret.total_amount, discount=ZERO,
        taxable_value=ret.taxable_value, cgst=ret.tax_cgst, sgst=ret.tax_sgst, igst=ret.tax_igst, round_off=ZERO,
        grand_total=ret.total_amount,
        tax_summary=rk.tax_summary([(sale_lines[i.sale_line_id].tax_rate, i.taxable_value, i.cgst + i.sgst + i.igst) for i in ret.lines]),
        reference_lines=[f"Against: {sale.sale_number}", f"Reason: {ret.reason}"],
        footer_lines=[(label, rk.money(ret.total_amount))], closing="Thank you.",
    )
