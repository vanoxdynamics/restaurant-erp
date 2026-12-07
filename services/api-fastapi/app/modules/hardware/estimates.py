"""
Hardware estimates (quotations). Plan: docs/retail-modules/02-hardware.md section 3.8.

An estimate runs the same quantity, price and tax rules as a sale and stores the result; it moves no stock and takes its own
number series (EST/...). While open it can be edited (the lines are replaced and recomputed). Converting it makes a sale at the
estimate's stored prices, whatever the products cost today. `valid_until` is printed for the customer, not enforced.
"""

import uuid
from datetime import date, timedelta
from typing import Any, List, Optional, Tuple
from zoneinfo import ZoneInfo

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.auth import CurrentUser, require_branch_access, resolve_approver, resolve_branch_id
from app.core.clock import business_date
from app.core.enums import HardwareEstimateStatus, Topic
from app.core.errors import Conflict
from app.core.events import commit, queue_event
from app.core.lookups import get_or_404
from app.core.numbering import next_document_number
from app.core.pagination import PageParams, paginate
from app.models.customers import Customer
from app.models.floor import Branch
from app.models.hardware import HardwareEstimate, HardwareEstimateLine, HardwareSale
from app.models.staff import StaffUser
from app.modules.business.service import bill_name, load_with_logo, logo_data_url
from app.modules.hardware import cart, sales
from app.modules.hardware.catalog import load_settings
from app.modules.retailkit import receipt as rk
from app.schemas.hardware import HardwareEstimateConvert, HardwareEstimateCreate

ENTITY = "hardware_estimate"
LOADERS = (selectinload(HardwareEstimate.lines),)
LINE_COLUMNS = ("product_id", "name_snapshot", "size_spec_snapshot", "hsn_snapshot", "unit", "unit_factor", "quantity",
                "base_quantity", "unit_price", "line_discount", "discount", "tax_rate", "taxable_value", "cgst", "sgst", "igst",
                "line_total")


async def load_estimate(db: AsyncSession, estimate_id: uuid.UUID, *, for_update: bool = False) -> HardwareEstimate:
    return await get_or_404(db, HardwareEstimate, estimate_id, *LOADERS, for_update=for_update, populate_existing=True)


async def get_estimate(db: AsyncSession, user: CurrentUser, estimate_id: uuid.UUID, *, for_update: bool = False) -> HardwareEstimate:
    found = await load_estimate(db, estimate_id, for_update=for_update)
    require_branch_access(user, found.branch_id)
    return found


async def list_estimates(
    db: AsyncSession, user: CurrentUser, params: PageParams, branch_id: Optional[uuid.UUID], *,
    status: Optional[HardwareEstimateStatus], search: Optional[str], on_date: Optional[date] = None,
) -> Tuple[List[HardwareEstimate], int]:
    branch_id = resolve_branch_id(user, branch_id)
    stmt = (select(HardwareEstimate).where(HardwareEstimate.branch_id == branch_id).options(*LOADERS)
            .order_by(HardwareEstimate.created_at.desc(), HardwareEstimate.id))
    if status is not None:
        stmt = stmt.where(HardwareEstimate.status == status.value)
    if on_date is not None:
        stmt = stmt.where(HardwareEstimate.business_date == on_date)
    if search and search.strip():
        text = search.strip().replace("%", "")
        digits = "".join(ch for ch in text if ch.isdigit())
        conds = [HardwareEstimate.estimate_number.ilike(f"%{text}%"), HardwareEstimate.party_name.ilike(f"%{text}%"),
                 HardwareEstimate.customer_id.in_(select(Customer.id).where(
                     Customer.organization_id == user.organization_id, Customer.name.ilike(f"%{text}%")))]
        if digits:
            conds.append(HardwareEstimate.party_phone.ilike(f"%{digits}%"))
        stmt = stmt.where(or_(*conds))
    return await paginate(db, stmt, params)


async def _priced(db: AsyncSession, user: CurrentUser, branch: Branch, payload: HardwareEstimateCreate, redis_client: Any):
    settings = await load_settings(db, user.organization_id)
    customer, account = await cart.customer_and_account(db, user, payload.customer_id)
    tier = cart.default_tier(account, payload.price_tier)
    priced = await cart.price_cart(db, user, branch=branch, settings=settings, customer=customer, account=account,
                                   lines=payload.lines, bill_discount=payload.bill_discount, tier=tier)
    approver_id = None
    if priced.needs_approval:
        approver_id = await resolve_approver(db, user, branch.id, payload.approver_pin, redis_client)
    return settings, customer, priced, approver_id


def _fill(estimate: HardwareEstimate, payload: HardwareEstimateCreate, customer: Any, priced: cart.PricedCart) -> None:
    for name, value in cart.totals(priced).items():
        setattr(estimate, name, value)
    estimate.customer_id = customer.id if customer else None
    estimate.party_name = payload.party_name
    estimate.party_phone = payload.party_phone
    estimate.price_tier = priced.tier.value
    estimate.discount_reason = payload.discount_reason
    estimate.is_interstate = priced.interstate
    estimate.notes = payload.notes
    estimate.lines = [HardwareEstimateLine(branch_id=estimate.branch_id, **values) for values in cart.line_values(priced)]


async def create_estimate(db: AsyncSession, user: CurrentUser, payload: HardwareEstimateCreate, *, redis_client: Any = None) -> HardwareEstimate:
    branch_id = resolve_branch_id(user, payload.branch_id)
    branch = await get_or_404(db, Branch, branch_id)
    settings, customer, priced, approver_id = await _priced(db, user, branch, payload, redis_client)
    today = business_date(branch.timezone)
    estimate = HardwareEstimate(
        id=uuid.uuid4(), branch_id=branch_id, estimate_number=await next_document_number(db, branch, "estimate"),
        business_date=today, valid_until=today + timedelta(days=payload.valid_days or settings.estimate_valid_days),
        status=HardwareEstimateStatus.OPEN.value, created_by_id=user.staff_id,
    )
    _fill(estimate, payload, customer, priced)
    db.add(estimate)
    await db.flush()
    sales.audit_pricing(db, user, branch_id, priced, approver_id, entity_type=ENTITY, entity_id=estimate.id,
                        number=estimate.estimate_number, discount_reason=payload.discount_reason)
    queue_event(db, branch_id, Topic.BILLING, "hardware.estimate.created", estimate.id, {"number": estimate.estimate_number})
    await commit(db)
    return await load_estimate(db, estimate.id)


def _require_open(estimate: HardwareEstimate) -> None:
    if estimate.status != HardwareEstimateStatus.OPEN.value:
        raise Conflict(f"This estimate is {estimate.status}", code="estimate_not_open", details={"status": estimate.status})


async def update_estimate(db: AsyncSession, user: CurrentUser, estimate_id: uuid.UUID, payload: HardwareEstimateCreate,
                          *, redis_client: Any = None) -> HardwareEstimate:
    """Replace the lines (and customer, discount, notes) and recompute at today's prices, while the estimate is open."""
    estimate = await get_estimate(db, user, estimate_id, for_update=True)
    _require_open(estimate)
    branch = await get_or_404(db, Branch, estimate.branch_id)
    settings, customer, priced, approver_id = await _priced(db, user, branch, payload, redis_client)
    if payload.valid_days is not None:
        estimate.valid_until = business_date(branch.timezone) + timedelta(days=payload.valid_days)
    _fill(estimate, payload, customer, priced)
    await db.flush()
    sales.audit_pricing(db, user, branch.id, priced, approver_id, entity_type=ENTITY, entity_id=estimate.id,
                        number=estimate.estimate_number, discount_reason=payload.discount_reason)
    await commit(db)
    return await load_estimate(db, estimate.id)


async def cancel_estimate(db: AsyncSession, user: CurrentUser, estimate_id: uuid.UUID) -> HardwareEstimate:
    estimate = await get_estimate(db, user, estimate_id, for_update=True)
    if estimate.status == HardwareEstimateStatus.CANCELLED.value:
        return estimate
    _require_open(estimate)
    estimate.status = HardwareEstimateStatus.CANCELLED.value
    await commit(db)
    return await load_estimate(db, estimate.id)


async def convert_estimate(db: AsyncSession, user: CurrentUser, estimate_id: uuid.UUID,
                           payload: HardwareEstimateConvert) -> HardwareSale:
    """
    A sale at the estimate's own prices, in one transaction. Converting twice returns the same sale. The prices were approved
    when the estimate was saved, so no PIN is asked again.
    """
    estimate = await get_estimate(db, user, estimate_id, for_update=True)
    if estimate.status == HardwareEstimateStatus.CONVERTED.value and estimate.converted_sale_id is not None:
        return await sales.load_sale(db, estimate.converted_sale_id)
    _require_open(estimate)
    branch = await get_or_404(db, Branch, estimate.branch_id)
    customer, account = (await cart.customer_and_account(db, user, estimate.customer_id)) if estimate.customer_id else (None, None)
    header = {
        "subtotal": estimate.subtotal, "discount_amount": estimate.discount_amount, "taxable_value": estimate.taxable_value,
        "tax_cgst": estimate.tax_cgst, "tax_sgst": estimate.tax_sgst, "tax_igst": estimate.tax_igst,
        "round_off": estimate.round_off, "grand_total": estimate.grand_total, "customer_id": estimate.customer_id,
        "price_tier": estimate.price_tier, "discount_reason": estimate.discount_reason,
        "notes": estimate.notes or f"From estimate {estimate.estimate_number}",
        "buyer_gstin": customer.gstin if customer else None, "is_interstate": estimate.is_interstate,
        "place_of_supply": cart.buyer_state(customer, account), "estimate_id": estimate.id,
    }
    lines = [{c: getattr(line, c) for c in LINE_COLUMNS} for line in estimate.lines]
    sale = await sales.insert_sale(db, user, branch, header=header, lines=lines, client_sale_id=payload.client_sale_id)
    if sale is None:
        raise Conflict("This sale was already made; reload the estimate", code="sale_conflict")
    estimate.status = HardwareEstimateStatus.CONVERTED.value
    estimate.converted_sale_id = sale.id
    queue_event(db, branch.id, Topic.BILLING, "hardware.estimate.converted", estimate.id,
                {"number": estimate.estimate_number, "sale_id": str(sale.id)})
    await commit(db)
    return await sales.load_sale(db, sale.id)


async def build_receipt(db: AsyncSession, user: CurrentUser, estimate_id: uuid.UUID) -> rk.RetailReceipt:
    estimate = await get_estimate(db, user, estimate_id)
    branch = await get_or_404(db, Branch, estimate.branch_id)
    business = await load_with_logo(db, branch.organization_id)
    customer = await db.get(Customer, estimate.customer_id) if estimate.customer_id else None
    staff = await db.get(StaffUser, estimate.created_by_id) if estimate.created_by_id else None
    refs = [f"Valid until: {estimate.valid_until.strftime('%d %b %Y')}"]
    if estimate.status != HardwareEstimateStatus.OPEN.value:
        refs.append(estimate.status.upper())
    return rk.RetailReceipt(
        title="ESTIMATE", number=estimate.estimate_number, issued_at=estimate.created_at.astimezone(ZoneInfo(branch.timezone)),
        branch_name=branch.name, business_name=bill_name(business), logo_data_url=logo_data_url(business), address=branch.address,
        phone=branch.phone, gstin=branch.gstin, cashier=staff.full_name if staff else None,
        customer_name=customer.name if customer else estimate.party_name,
        customer_phone=customer.phone if customer else estimate.party_phone,
        customer_gstin=customer.gstin if customer else None, lines=sales.receipt_lines(estimate.lines),
        subtotal=estimate.subtotal, discount=estimate.discount_amount, discount_reason=estimate.discount_reason,
        taxable_value=estimate.taxable_value, cgst=estimate.tax_cgst, sgst=estimate.tax_sgst, igst=estimate.tax_igst,
        round_off=estimate.round_off, grand_total=estimate.grand_total,
        tax_summary=rk.tax_summary([(line.tax_rate, line.taxable_value, line.cgst + line.sgst + line.igst) for line in estimate.lines]),
        reference_lines=refs, closing="This is a quotation, not a tax invoice.",
    )


async def a4_estimate(db: AsyncSession, user: CurrentUser, estimate_id: uuid.UUID) -> str:
    from app.modules.hardware import invoice_a4
    estimate = await get_estimate(db, user, estimate_id)
    branch = await get_or_404(db, Branch, estimate.branch_id)
    seller, business_name = await sales.seller_party(db, branch)
    buyer = await sales.buyer_party(db, estimate.customer_id)
    if buyer is None and estimate.party_name:
        buyer = invoice_a4.Party(name=estimate.party_name, phone=estimate.party_phone)
    return invoice_a4.render(
        title="ESTIMATE", number=estimate.estimate_number, issued_at=estimate.created_at.astimezone(ZoneInfo(branch.timezone)),
        seller=seller, buyer=buyer, lines=estimate.lines, subtotal=estimate.subtotal, discount=estimate.discount_amount,
        taxable_value=estimate.taxable_value, cgst=estimate.tax_cgst, sgst=estimate.tax_sgst, igst=estimate.tax_igst,
        round_off=estimate.round_off, grand_total=estimate.grand_total, interstate=estimate.is_interstate,
        place_of_supply=(buyer.state_code if buyer else None) or seller.state_code, notes=estimate.notes,
        valid_until=estimate.valid_until, business_name=business_name,
    )
