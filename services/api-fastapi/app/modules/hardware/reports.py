"""
Hardware shop reports: the day report and sales by product. Plan: docs/retail-modules/02-hardware.md section 7.

Computed live from the day's rows; nothing is archived. Quantities are in each product's base unit.
"""

import uuid
from datetime import date
from decimal import Decimal
from typing import Any, Dict, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CurrentUser, resolve_branch_id
from app.core.clock import business_date
from app.core.enums import BillStatus, PaymentStatus
from app.core.errors import ValidationFailed
from app.core.lookups import get_or_404
from app.core.money import ZERO
from app.models.floor import Branch
from app.models.hardware import (
    HardwareAccountReceipt,
    HardwareEstimate,
    HardwareLedgerEntry,
    HardwarePayment,
    HardwareProduct,
    HardwareReturn,
    HardwareSale,
    HardwareSaleLine,
)

COUNTED = (BillStatus.PAID.value, BillStatus.PARTIALLY_PAID.value, BillStatus.UNPAID.value)


def _d(value: object) -> Decimal:
    return Decimal(value or 0)  # type: ignore[arg-type]


async def day_report(db: AsyncSession, user: CurrentUser, branch_id: Optional[uuid.UUID], on_date: Optional[date]) -> Dict[str, Any]:
    branch_id = resolve_branch_id(user, branch_id)
    branch = await get_or_404(db, Branch, branch_id)
    day = on_date or business_date(branch.timezone)
    # Every invoice of the day that was not voided: GST is owed on an invoice whether or not it has been paid yet.
    sold = (HardwareSale.branch_id == branch_id, HardwareSale.business_date == day, HardwareSale.status.in_(COUNTED))

    s = (await db.execute(select(
        func.count(), func.coalesce(func.sum(HardwareSale.subtotal), 0), func.coalesce(func.sum(HardwareSale.discount_amount), 0),
        func.coalesce(func.sum(HardwareSale.taxable_value), 0), func.coalesce(func.sum(HardwareSale.tax_cgst), 0),
        func.coalesce(func.sum(HardwareSale.tax_sgst), 0), func.coalesce(func.sum(HardwareSale.tax_igst), 0),
        func.coalesce(func.sum(HardwareSale.round_off), 0), func.coalesce(func.sum(HardwareSale.grand_total), 0),
    ).where(*sold))).one()

    tax_rows = (await db.execute(
        select(HardwareSaleLine.tax_rate, func.sum(HardwareSaleLine.taxable_value),
               func.sum(HardwareSaleLine.cgst + HardwareSaleLine.sgst + HardwareSaleLine.igst))
        .join(HardwareSale, HardwareSale.id == HardwareSaleLine.sale_id).where(*sold)
        .group_by(HardwareSaleLine.tax_rate).order_by(HardwareSaleLine.tax_rate))).all()

    paid_on = func.date(func.timezone(branch.timezone, HardwarePayment.created_at))
    pay_rows = (await db.execute(
        select(HardwarePayment.payment_mode, func.count(), func.sum(HardwarePayment.amount))
        .where(HardwarePayment.branch_id == branch_id, HardwarePayment.status == PaymentStatus.SUCCESS.value, paid_on == day)
        .group_by(HardwarePayment.payment_mode).order_by(HardwarePayment.payment_mode))).all()

    entry_on = func.date(func.timezone(branch.timezone, HardwareLedgerEntry.created_at))
    charged = _d(await db.scalar(select(func.coalesce(func.sum(HardwareLedgerEntry.amount), 0)).where(
        HardwareLedgerEntry.branch_id == branch_id, HardwareLedgerEntry.kind == "sale", entry_on == day)))

    received_on = func.date(func.timezone(branch.timezone, HardwareAccountReceipt.created_at))
    rec_rows = (await db.execute(
        select(HardwareAccountReceipt.payment_mode, func.count(), func.sum(HardwareAccountReceipt.amount))
        .where(HardwareAccountReceipt.branch_id == branch_id, received_on == day)
        .group_by(HardwareAccountReceipt.payment_mode).order_by(HardwareAccountReceipt.payment_mode))).all()

    ret_rows = (await db.execute(
        select(HardwareReturn.refund_mode, func.count(), func.sum(HardwareReturn.total_amount))
        .where(HardwareReturn.branch_id == branch_id, HardwareReturn.business_date == day)
        .group_by(HardwareReturn.refund_mode))).all()
    returned = {mode: (n, _d(total)) for mode, n, total in ret_rows}

    cash_in = next((_d(t) for m, _, t in pay_rows if m == "cash"), ZERO)
    cash_received = next((_d(t) for m, _, t in rec_rows if m == "cash"), ZERO)
    cash_back = returned.get("cash", (0, ZERO))[1]

    # Every quotation made that day, including those since turned into sales; cancelled ones are not counted.
    estimates = await db.scalar(select(func.count()).select_from(HardwareEstimate).where(
        HardwareEstimate.branch_id == branch_id, HardwareEstimate.business_date == day, HardwareEstimate.status != "cancelled")) or 0

    top = (await db.execute(
        select(HardwareSaleLine.name_snapshot, HardwareSaleLine.size_spec_snapshot, HardwareProduct.base_unit,
               func.sum(HardwareSaleLine.base_quantity), func.sum(HardwareSaleLine.line_total))
        .join(HardwareSale, HardwareSale.id == HardwareSaleLine.sale_id)
        .join(HardwareProduct, HardwareProduct.id == HardwareSaleLine.product_id).where(*sold)
        .group_by(HardwareSaleLine.product_id, HardwareSaleLine.name_snapshot, HardwareSaleLine.size_spec_snapshot,
                  HardwareProduct.base_unit)
        .order_by(func.sum(HardwareSaleLine.line_total).desc()).limit(10))).all()

    return {
        "branch_id": branch_id, "date": day,
        "sales": {"count": s[0], "subtotal": _d(s[1]), "discount_amount": _d(s[2]), "taxable_value": _d(s[3]),
                  "tax_cgst": _d(s[4]), "tax_sgst": _d(s[5]), "tax_igst": _d(s[6]), "round_off": _d(s[7]), "grand_total": _d(s[8])},
        "tax_by_rate": [{"rate": _d(r), "taxable_value": _d(t), "tax": _d(x)} for r, t, x in tax_rows],
        "payments": [{"mode": m, "count": n, "amount": _d(a)} for m, n, a in pay_rows],
        "charged_to_account": charged,
        "received_on_accounts": [{"mode": m, "count": n, "amount": _d(a)} for m, n, a in rec_rows],
        "returns": {"count": sum(n for n, _ in returned.values()), "total": sum((t for _, t in returned.values()), ZERO),
                    "cash_total": cash_back, "account_total": returned.get("account", (0, ZERO))[1]},
        "net_cash": cash_in + cash_received - cash_back,
        "estimates_created": int(estimates),
        "top_products": [{"name": n, "size_spec": z, "base_unit": u, "quantity": _d(qty), "value": _d(v)} for n, z, u, qty, v in top],
    }


async def sales_by_product(db: AsyncSession, user: CurrentUser, branch_id: Optional[uuid.UUID], date_from: date,
                           date_to: date) -> Dict[str, Any]:
    if date_to < date_from:
        raise ValidationFailed("`to` is before `from`", code="invalid_range")
    branch_id = resolve_branch_id(user, branch_id)
    rows = (await db.execute(
        select(HardwareSaleLine.name_snapshot, HardwareSaleLine.size_spec_snapshot, HardwareProduct.base_unit,
               func.sum(HardwareSaleLine.base_quantity - HardwareSaleLine.returned_base_quantity),
               # value net of returns, in proportion to the base units that came back
               func.sum(HardwareSaleLine.line_total * (HardwareSaleLine.base_quantity - HardwareSaleLine.returned_base_quantity)
                        / HardwareSaleLine.base_quantity))
        .join(HardwareSale, HardwareSale.id == HardwareSaleLine.sale_id)
        .join(HardwareProduct, HardwareProduct.id == HardwareSaleLine.product_id)
        .where(HardwareSale.branch_id == branch_id, HardwareSale.status.in_(COUNTED),
               HardwareSale.business_date >= date_from, HardwareSale.business_date <= date_to)
        .group_by(HardwareSaleLine.product_id, HardwareSaleLine.name_snapshot, HardwareSaleLine.size_spec_snapshot,
                  HardwareProduct.base_unit)
        .order_by(func.sum(HardwareSaleLine.line_total).desc()))).all()
    products = [{"name": n, "size_spec": z, "base_unit": u, "quantity": _d(qty), "value": _d(v).quantize(Decimal("0.01"))}
                for n, z, u, qty, v in rows]
    return {"branch_id": branch_id, "date_from": date_from, "date_to": date_to,
            "value": sum((p["value"] for p in products), ZERO), "products": products}
