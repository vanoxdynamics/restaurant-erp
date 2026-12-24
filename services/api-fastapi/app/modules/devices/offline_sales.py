"""
Offline sales (docs/pos-devices/05-offline-billing-plan.md, phases 3 and 4): what a device needs to bill on its own, and taking
in the sales it made.

The customer left with a printed bill, so the rules here differ from every other write in the API: nothing about the sale is
refused, the printed amounts stand, and a sale is accepted whatever the subscription or the switches say by now. What cannot be
turned into an order and bill is kept with the reason, for the owner to settle.
"""

import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import List, Optional

import jwt
from pydantic import ValidationError
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CurrentUser, require_branch_access, resolve_branch_id
from app.core.clock import business_date, financial_year, utcnow
from app.core.config import settings
from app.core.enums import (
    BillStatus,
    OfflineSaleStatus,
    OrderItemStatus,
    OrderStatus,
    OrderType,
    PaymentMode,
    PaymentStatus,
    ShiftStatus,
    Topic,
)
from app.core.errors import Conflict, NotFound
from app.core.events import commit, discard_events, queue_event
from app.core.money import ZERO, q
from app.core.numbering import next_document_number
from app.core.security import OFFLINE_LEASE_TYPE
from app.models.billing import Bill, Payment
from app.models.catalog import ItemVariant, MenuItem, ModifierGroup, ModifierItem
from app.models.devices import Device
from app.models.floor import Branch
from app.models.offline_sales import OfflineSale
from app.models.orders import Order, OrderItem, OrderItemModifier
from app.models.staff import Shift, StaffUser
from app.modules.billing.tax import TaxLine, compute_bill
from app.modules.business.service import bill_name, load_with_logo, logo_data_url
from app.modules.inventory.service import deduct_for_order
from app.modules.orders.service import recompute_totals
from app.schemas.offline_sales import OfflineSaleIn, OfflineSaleResult

# How far a device's clock may run from ours before its sale times are pointed out.
CLOCK_TOLERANCE = timedelta(minutes=10)

# Issues that kept a sale from becoming a bill.
NUMBER_TAKEN = "bill_number_taken"          # another bill of the branch already has this number
WRONG_SERIES = "wrong_series"               # the number is not from this device's own series
ITEM_MISSING = "item_missing"               # an item, size or option the business does not have
PAYMENTS_DIFFER = "payments_differ"         # the payments do not add up to the bill
BILLED_ONLINE = "billed_online"             # the same sale was also billed while online
NOT_STORED = "not_stored"                   # the database refused it
# Issues on a stored sale, worth a look.
AMOUNTS_DIFFER = "amounts_differ"           # our own GST working gives another amount; the printed one stands
PRICE_CHANGED = "price_changed"             # sold at a price or GST rate that is no longer the current one
OUTSIDE_PERMISSION = "outside_permission"   # not covered by an offline permission of this device
AFTER_CLOSING = "after_closing"             # cash taken on a day that was already counted when the sale arrived
CLOCK_WRONG = "clock_wrong"                 # sold in the future, by the device's clock
CASHIER_UNKNOWN = "cashier_unknown"


async def offline_pack(db: AsyncSession, device: Device) -> dict:
    branch = await db.get(Branch, device.branch_id)
    org = await load_with_logo(db, branch.organization_id)
    year = financial_year(business_date(branch.timezone))
    return {
        "business_name": bill_name(org), "logo_data_url": logo_data_url(org),
        "branch_name": branch.name, "branch_code": branch.code, "address": branch.address, "phone": branch.phone,
        "gstin": branch.gstin, "timezone": branch.timezone, "upi_vpa": branch.upi_vpa, "upi_payee_name": branch.upi_payee_name,
        "financial_year": year, "last_number": await _last_number(db, device, year),
    }


async def _last_number(db: AsyncSession, device: Device, year: str) -> int:
    if device.series_letter is None:
        return 0
    numbers = await db.scalars(select(OfflineSale.bill_number).where(
        OfflineSale.branch_id == device.branch_id, OfflineSale.bill_number.like(f"%{device.series_letter}/{year}/_____")))
    return max((int(n[-5:]) for n in numbers if n[-5:].isdigit()), default=0)


def _lease_covers(lease: str, device: Device, sold_at: datetime) -> bool:
    """Whether `lease` is one we signed for this device and the sale falls inside it. It may well have run out since."""
    try:
        claims = jwt.decode(lease, settings.SECRET_KEY, algorithms=[settings.ALGORITHM], issuer=settings.JWT_ISSUER,
                            options={"verify_exp": False, "require": ["exp", "sub", "iat"]})
    except jwt.PyJWTError:
        return False
    if (claims.get("typ") != OFFLINE_LEASE_TYPE or claims.get("sub") != device.device_id
            or claims.get("branch_id") != str(device.branch_id)):
        return False
    start = datetime.fromtimestamp(claims["iat"], tz=timezone.utc) - CLOCK_TOLERANCE
    return start <= sold_at <= datetime.fromtimestamp(claims["exp"], tz=timezone.utc) + CLOCK_TOLERANCE


async def _already_kept(db: AsyncSession, branch_id: uuid.UUID, client_sale_id: str) -> Optional[OfflineSale]:
    return await db.scalar(select(OfflineSale).where(OfflineSale.branch_id == branch_id,
                                                     OfflineSale.client_sale_id == client_sale_id))


def _result(kept: OfflineSale, already_had: bool = False) -> OfflineSaleResult:
    return OfflineSaleResult(client_sale_id=kept.client_sale_id, result=kept.status, already_had=already_had, issues=kept.issues)


async def accept_sales(db: AsyncSession, device: Device, raw_sales: List[dict]) -> List[OfflineSaleResult]:
    """Take in a batch, oldest first as sent. Each sale is its own transaction, so a dropped connection keeps what was done."""
    branch = await db.get(Branch, device.branch_id)
    results = []
    for raw in raw_sales:
        try:
            sale = OfflineSaleIn.model_validate(raw)
        except ValidationError:
            results.append(OfflineSaleResult(client_sale_id=str(raw.get("client_sale_id", ""))[:64], result="unreadable"))
            continue
        kept = await _already_kept(db, branch.id, sale.client_sale_id)
        if kept is not None:
            results.append(_result(kept, already_had=True))
            continue
        try:
            results.append(_result(await _keep(db, device, branch, sale)))
        except IntegrityError:
            # The same sale arrived twice at once and the other request won; anything else is a real fault.
            await db.rollback()
            discard_events(db)
            await db.refresh(branch)  # a rollback forgets what was loaded; the rest of the batch still needs both
            await db.refresh(device)
            kept = await _already_kept(db, branch.id, sale.client_sale_id)
            if kept is None:
                raise
            results.append(_result(kept, already_had=True))
    return results


async def _keep(db: AsyncSession, device: Device, branch: Branch, sale: OfflineSaleIn) -> OfflineSale:
    now = utcnow()
    sold_at = min(sale.sold_at, now)
    issues: List[str] = []
    if sale.sold_at > now + CLOCK_TOLERANCE:
        issues.append(CLOCK_WRONG)
    if not _lease_covers(sale.lease, device, sale.sold_at):
        issues.append(OUTSIDE_PERMISSION)

    bill = None
    blocker = await _blocker(db, device, branch, sale)
    if blocker is None:
        try:
            async with db.begin_nested():
                bill = await _store(db, branch, sale, sold_at, issues)
        except IntegrityError:
            discard_events(db)
            blocker = NOT_STORED
    if blocker is not None:
        issues.insert(0, blocker)

    kept = OfflineSale(
        branch_id=branch.id, device_id=device.id, client_sale_id=sale.client_sale_id, bill_number=sale.bill_number,
        sold_at=sale.sold_at, grand_total=sale.grand_total, issues=issues,
        status=(OfflineSaleStatus.STORED if bill is not None else OfflineSaleStatus.REVIEW).value,
        payload=sale.model_dump(mode="json", exclude={"lease"}), bill_id=bill.id if bill is not None else None,
    )
    db.add(kept)
    await db.flush()
    await commit(db)
    return kept


async def _blocker(db: AsyncSession, device: Device, branch: Branch, sale: OfflineSaleIn) -> Optional[str]:
    """Why this sale cannot become a bill, or None."""
    # A number outside the device's own series could be one the branch's online series reaches later.
    if not device.series_letter or not re.fullmatch(rf"[^/]+{device.series_letter}/\d{{4}}/\d{{5}}", sale.bill_number):
        return WRONG_SERIES
    if await db.scalar(select(Bill.id).where(Bill.branch_id == branch.id, Bill.bill_number == sale.bill_number)):
        return NUMBER_TAKEN
    if sum((p.amount for p in sale.payments), ZERO) != sale.grand_total:
        return PAYMENTS_DIFFER

    items = {line.item_id for line in sale.lines}
    known = await db.scalar(select(func.count()).select_from(MenuItem).where(
        MenuItem.id.in_(items), MenuItem.organization_id == branch.organization_id))
    if known != len(items):
        return ITEM_MISSING
    variants = {(line.variant_id, line.item_id) for line in sale.lines if line.variant_id is not None}
    if variants:
        found = (await db.execute(select(ItemVariant.id, ItemVariant.item_id).where(
            ItemVariant.id.in_({v for v, _ in variants})))).all()
        if variants - {(row[0], row[1]) for row in found}:
            return ITEM_MISSING
    modifiers = {m.id for line in sale.lines for m in line.modifiers}
    if modifiers:
        found_modifiers = await db.scalar(
            select(func.count()).select_from(ModifierItem).join(ModifierGroup, ModifierItem.group_id == ModifierGroup.id)
            .where(ModifierItem.id.in_(modifiers), ModifierGroup.organization_id == branch.organization_id))
        if found_modifiers != len(modifiers):
            return ITEM_MISSING

    # The till tried to save this sale online first and never heard back. If that order got no further, this one replaces it.
    online = await db.scalar(select(Order).where(Order.branch_id == branch.id, Order.client_sale_id == sale.client_sale_id)
                             .with_for_update())
    if online is not None:
        if online.status != OrderStatus.ACTIVE.value:
            return BILLED_ONLINE
        online.status = OrderStatus.CANCELLED.value
        online.cancel_reason = f"Completed offline as bill {sale.bill_number}"
        online.client_sale_id = None
        await db.flush()
    return None


async def _store(db: AsyncSession, branch: Branch, sale: OfflineSaleIn, sold_at: datetime, issues: List[str]) -> Bill:
    """The sale as a completed order, a paid bill and its payments, dated when it was made. Adds to `issues`."""
    cashier = None
    if sale.cashier_id is not None:
        cashier = await db.scalar(select(StaffUser).where(StaffUser.id == sale.cashier_id,
                                                          StaffUser.organization_id == branch.organization_id))
    if cashier is None:
        issues.append(CASHIER_UNKNOWN)
    cashier_id = cashier.id if cashier else None
    on_day = business_date(branch.timezone, sold_at)

    ours = compute_bill([TaxLine(line.line_total, line.tax_rate) for line in sale.lines], ZERO)
    lines_right = all(
        q((line.unit_price + sum((m.price for m in line.modifiers), ZERO)) * line.quantity) == line.line_total
        for line in sale.lines)
    if not lines_right or (ours.subtotal, ours.cgst, ours.sgst, ours.grand_total) != (
            sale.subtotal, sale.cgst, sale.sgst, sale.grand_total):
        issues.append(AMOUNTS_DIFFER)
    if await _price_changed(db, sale):
        issues.append(PRICE_CHANGED)
    if any(p.payment_mode == PaymentMode.CASH for p in sale.payments) and await _day_was_counted(db, branch.id, sold_at):
        issues.append(AFTER_CLOSING)

    stations = {row.id: row.station for row in (await db.execute(select(MenuItem.id, MenuItem.station).where(
        MenuItem.id.in_({line.item_id for line in sale.lines})))).all()}
    order = Order(
        branch_id=branch.id, waiter_id=cashier_id, order_number=await next_document_number(db, branch, "order"),
        order_type=OrderType.COUNTER_SALE.value, status=OrderStatus.COMPLETED.value, guest_count=1,
        client_sale_id=sale.client_sale_id, business_date=on_day, created_at=sold_at,
    )
    order.items = []
    for position, line in enumerate(sale.lines):
        item = OrderItem(
            item_id=line.item_id, variant_id=line.variant_id, name_snapshot=line.name, variant_name_snapshot=line.variant_name,
            station_snapshot=stations[line.item_id], unit_price_snapshot=line.unit_price, tax_rate_snapshot=line.tax_rate,
            unit_snapshot=line.unit, hsn_snapshot=line.hsn, quantity=line.quantity, line_total=line.line_total,
            status=OrderItemStatus.ORDERED.value,
            created_at=sold_at + timedelta(microseconds=position),  # a reprint lists the lines in the order they were printed
        )
        item.modifiers = [OrderItemModifier(modifier_item_id=m.id, name_snapshot=m.name, price_snapshot=m.price)
                          for m in line.modifiers]
        order.items.append(item)
    recompute_totals(order)
    db.add(order)
    await db.flush()

    bill = Bill(
        branch_id=branch.id, order_id=order.id, bill_number=sale.bill_number, business_date=on_day,
        subtotal=sale.subtotal, tax_cgst=sale.cgst, tax_sgst=sale.sgst, discount_amount=ZERO, grand_total=sale.grand_total,
        paid_amount=sale.grand_total, status=BillStatus.PAID.value, settled_at=sold_at, created_at=sold_at,
    )
    bill.payments = [
        Payment(payment_mode=p.payment_mode.value, amount=p.amount, reference_id=p.reference_id or None,
                status=PaymentStatus.SUCCESS.value, received_by_id=cashier_id, created_at=sold_at,
                provider_meta={"offline": True})
        for p in sale.payments
    ]
    db.add(bill)
    await db.flush()
    await deduct_for_order(db, order, cashier_id)
    await db.flush()
    queue_event(db, branch.id, Topic.BILLING, "bill.settled", bill.id, {"bill_number": bill.bill_number, "offline": True})
    queue_event(db, branch.id, Topic.ORDERS, "order.completed", order.id, {"offline": True})
    return bill


async def _price_changed(db: AsyncSession, sale: OfflineSaleIn) -> bool:
    items = {row.id: row for row in (await db.execute(select(MenuItem.id, MenuItem.base_price, MenuItem.tax_rate).where(
        MenuItem.id.in_({line.item_id for line in sale.lines})))).all()}
    chosen = {line.variant_id for line in sale.lines if line.variant_id is not None}
    variants = {row.id: row.price for row in (await db.execute(select(ItemVariant.id, ItemVariant.price).where(
        ItemVariant.id.in_(chosen)))).all()} if chosen else {}
    return any(
        line.tax_rate != items[line.item_id].tax_rate
        or line.unit_price != (variants[line.variant_id] if line.variant_id else items[line.item_id].base_price)
        for line in sale.lines)


async def _day_was_counted(db: AsyncSession, branch_id: uuid.UUID, sold_at: datetime) -> bool:
    """Whether the cash day the sale falls in was closed before the sale got here, so its cash is missing from the count."""
    return await db.scalar(select(Shift.id).where(
        Shift.branch_id == branch_id, Shift.status == ShiftStatus.CLOSED.value, Shift.start_time <= sold_at,
        Shift.end_time >= sold_at).limit(1)) is not None


# --- the owner's list ---------------------------------------------------------------------------------------------------------


async def list_sales(db: AsyncSession, user: CurrentUser, branch_id: Optional[uuid.UUID], attention: bool) -> List[OfflineSale]:
    branch_id = resolve_branch_id(user, branch_id)
    stmt = select(OfflineSale).where(OfflineSale.branch_id == branch_id)
    if attention:
        stmt = stmt.where(OfflineSale.resolved_at.is_(None),
                          or_(OfflineSale.status == OfflineSaleStatus.REVIEW.value, func.jsonb_array_length(OfflineSale.issues) > 0))
    return list((await db.scalars(stmt.order_by(OfflineSale.sold_at.desc(), OfflineSale.id).limit(200))).all())


async def resolve_sale(db: AsyncSession, user: CurrentUser, sale_id: uuid.UUID, note: str) -> OfflineSale:
    """Mark a sale as looked at, with what was done about it. The sale itself never changes."""
    sale = await db.scalar(select(OfflineSale).where(OfflineSale.id == sale_id).with_for_update())
    if sale is None:
        raise NotFound("Offline sale not found")
    require_branch_access(user, sale.branch_id)
    if sale.resolved_at is not None:
        raise Conflict("This sale was already dealt with", code="already_resolved")
    sale.resolved_at, sale.resolved_by_id, sale.resolution = utcnow(), user.staff_id, note
    await commit(db)
    return sale
