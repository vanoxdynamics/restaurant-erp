"""
Hardware customer accounts (khata): price tier, credit limit, what the customer owes, and a ledger of every change. Plan:
docs/retail-modules/02-hardware.md sections 2, 3.5 and 3.6.

`post` is the only way a balance changes: the account row is locked (`FOR UPDATE`) by the caller and exactly one ledger entry
is written in the same transaction, so the last entry's `balance_after` always equals the balance. Where a request touches a
sale and an account, the sale is locked first, then the account.
"""

import html
import uuid
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CurrentUser, resolve_branch_id
from app.core.clock import business_date, utcnow
from app.core.enums import HardwareLedgerKind, HardwarePriceTier, Topic
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.core.events import commit, queue_event
from app.core.lookups import get_or_404
from app.core.money import ZERO, q
from app.core.pagination import PageParams, paginate
from app.models.customers import Customer
from app.models.floor import Branch
from app.models.hardware import (
    HardwareAccount,
    HardwareAccountReceipt,
    HardwareLedgerEntry,
    HardwareReturn,
    HardwareSale,
)
from app.modules.business.service import bill_name, load_with_logo
from app.modules.retailkit.receipt import money
from app.modules.staff.service import get_open_shift
from app.schemas.hardware import (
    HardwareAccountAdjust,
    HardwareAccountReceiptCreate,
    HardwareAccountUpsert,
    HardwareOpeningBalance,
)

RECEIPT_INDEX = "uq_hardware_account_receipts_customer_idempotency"


async def _customer(db: AsyncSession, user: CurrentUser, customer_id: uuid.UUID) -> Customer:
    customer = await db.scalar(select(Customer).where(Customer.id == customer_id, Customer.organization_id == user.organization_id))
    if customer is None:
        raise NotFound("Customer not found", code="customer_not_found", details={"customer_id": str(customer_id)})
    return customer


async def lock_account(db: AsyncSession, customer_id: uuid.UUID) -> Optional[HardwareAccount]:
    return await db.scalar(select(HardwareAccount).where(HardwareAccount.customer_id == customer_id)
                           .with_for_update().execution_options(populate_existing=True))


async def require_account(db: AsyncSession, user: CurrentUser, customer_id: uuid.UUID) -> HardwareAccount:
    """The customer's account, locked. Refused when they have none or it is switched off."""
    await _customer(db, user, customer_id)
    account = await lock_account(db, customer_id)
    if account is None or not account.is_active:
        raise Conflict("This customer has no active account", code="no_account", details={"customer_id": str(customer_id)})
    return account


def post(
    db: AsyncSession, account: HardwareAccount, kind: HardwareLedgerKind, amount: Decimal, *, user: CurrentUser,
    branch_id: Optional[uuid.UUID], note: Optional[str] = None, **refs: Any,
) -> HardwareLedgerEntry:
    """Change a locked account's balance by `amount` (positive: the customer owes more) and write its ledger entry."""
    amount = q(amount)
    if amount == ZERO:
        raise ValidationFailed("Nothing to post", code="invalid_amount")
    account.balance = q(account.balance + amount)
    entry = HardwareLedgerEntry(
        id=uuid.uuid4(), organization_id=account.organization_id, customer_id=account.customer_id, branch_id=branch_id,
        kind=kind.value, amount=amount, balance_after=account.balance, note=note, created_by_id=user.staff_id, **refs,
    )
    db.add(entry)
    if account.organization_id is not None and branch_id is not None:
        queue_event(db, branch_id, Topic.BILLING, "hardware.account.changed", account.customer_id,
                    {"customer_id": str(account.customer_id), "balance": str(account.balance)})
    return entry


# --- reading -----------------------------------------------------------------------------------------------------------------


async def _last_receipts(db: AsyncSession, customer_ids: List[uuid.UUID]) -> Dict[uuid.UUID, datetime]:
    if not customer_ids:
        return {}
    return dict((await db.execute(
        select(HardwareAccountReceipt.customer_id, func.max(HardwareAccountReceipt.created_at))
        .where(HardwareAccountReceipt.customer_id.in_(customer_ids)).group_by(HardwareAccountReceipt.customer_id))).all())


def _read(account: HardwareAccount, last: Optional[datetime] = None) -> Dict[str, Any]:
    return {"customer_id": account.customer_id, "customer": account.customer, "price_tier": account.price_tier,
            "credit_limit": account.credit_limit, "balance": account.balance, "state_code": account.state_code,
            "is_active": account.is_active, "exists": True, "last_receipt_at": last}


async def read_account(db: AsyncSession, user: CurrentUser, customer_id: uuid.UUID) -> Dict[str, Any]:
    """The account, or the defaults with `exists: false` (reading creates nothing)."""
    customer = await _customer(db, user, customer_id)
    account = await db.scalar(select(HardwareAccount).where(HardwareAccount.customer_id == customer_id)
                              .execution_options(populate_existing=True))
    if account is None:
        return {"customer_id": customer.id, "customer": customer, "price_tier": HardwarePriceTier.RETAIL.value,
                "credit_limit": ZERO, "balance": ZERO, "state_code": None, "is_active": False, "exists": False}
    last = (await _last_receipts(db, [customer_id])).get(customer_id)
    return _read(account, last)


async def list_accounts(
    db: AsyncSession, user: CurrentUser, params: PageParams, *, search: Optional[str], owing_only: bool,
) -> Tuple[List[Dict[str, Any]], int]:
    stmt = (select(HardwareAccount).join(Customer, Customer.id == HardwareAccount.customer_id)
            .where(HardwareAccount.organization_id == user.organization_id)
            .order_by(HardwareAccount.balance.desc(), Customer.name, HardwareAccount.id))
    if owing_only:
        stmt = stmt.where(HardwareAccount.balance > 0)
    if search and search.strip():
        text = search.strip().replace("%", "")
        digits = "".join(ch for ch in text if ch.isdigit())
        conds = [Customer.name.ilike(f"%{text}%")]
        if digits:
            conds.append(Customer.phone.ilike(f"%{digits}%"))
        stmt = stmt.where(or_(*conds))
    rows, total = await paginate(db, stmt, params)
    last = await _last_receipts(db, [a.customer_id for a in rows])
    return [_read(a, last.get(a.customer_id)) for a in rows], total


# --- changing ------------------------------------------------------------------------------------------------------------------


async def upsert_account(db: AsyncSession, user: CurrentUser, customer_id: uuid.UUID, payload: HardwareAccountUpsert) -> Dict[str, Any]:
    await _customer(db, user, customer_id)
    account = await lock_account(db, customer_id)
    if account is None:
        account = HardwareAccount(id=uuid.uuid4(), organization_id=user.organization_id, customer_id=customer_id,
                                  price_tier=HardwarePriceTier.RETAIL.value, credit_limit=ZERO, balance=ZERO, is_active=True)
        db.add(account)
    fields = payload.model_dump(exclude_unset=True)
    for name, value in fields.items():
        if value is None and name != "state_code":
            continue
        setattr(account, name, value.value if hasattr(value, "value") else value)
    try:
        await db.flush()
    except IntegrityError as exc:  # two requests made the account at once: the other one won
        await db.rollback()
        raise Conflict("The account was just created; try again", code="account_exists") from exc
    await commit(db)
    return await read_account(db, user, customer_id)


async def _has_entries(db: AsyncSession, customer_id: uuid.UUID) -> bool:
    return (await db.scalar(select(HardwareLedgerEntry.id).where(HardwareLedgerEntry.customer_id == customer_id).limit(1))) is not None


async def opening_balance(db: AsyncSession, user: CurrentUser, customer_id: uuid.UUID, payload: HardwareOpeningBalance) -> Dict[str, Any]:
    """What the customer owed before the shop started using the app. Once, before any other entry."""
    account = await require_account(db, user, customer_id)
    if await _has_entries(db, customer_id):
        raise Conflict("The account already has entries; use an adjustment", code="opening_balance_exists")
    post(db, account, HardwareLedgerKind.OPENING, payload.amount, user=user, branch_id=user.branch_id,
         note=payload.note or "Opening balance")
    await commit(db)
    return await read_account(db, user, customer_id)


async def adjust(db: AsyncSession, user: CurrentUser, customer_id: uuid.UUID, payload: HardwareAccountAdjust) -> Dict[str, Any]:
    account = await require_account(db, user, customer_id)
    post(db, account, HardwareLedgerKind.ADJUSTMENT, payload.amount, user=user, branch_id=user.branch_id, note=payload.note)
    await commit(db)
    return await read_account(db, user, customer_id)


async def receive(
    db: AsyncSession, user: CurrentUser, customer_id: uuid.UUID, payload: HardwareAccountReceiptCreate,
    idempotency_key: Optional[str],
) -> Dict[str, Any]:
    """Money received against the account (not tied to invoices). The same idempotency key records it once."""
    branch_id = resolve_branch_id(user, payload.branch_id)
    if idempotency_key is not None:
        done = await db.scalar(select(HardwareAccountReceipt).where(HardwareAccountReceipt.customer_id == customer_id,
                                                                    HardwareAccountReceipt.idempotency_key == idempotency_key))
        if done is not None:
            return await _receipt_result(db, user, done)
    account = await require_account(db, user, customer_id)
    shift = await get_open_shift(db, user.id)
    receipt = HardwareAccountReceipt(
        id=uuid.uuid4(), branch_id=branch_id, customer_id=customer_id, amount=q(payload.amount),
        payment_mode=payload.payment_mode.value, reference_id=payload.reference_id, shift_id=shift.id if shift else None,
        idempotency_key=idempotency_key, created_by_id=user.staff_id,
    )
    db.add(receipt)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        if RECEIPT_INDEX in str(exc.orig) and idempotency_key is not None:
            done = await db.scalar(select(HardwareAccountReceipt).where(HardwareAccountReceipt.customer_id == customer_id,
                                                                        HardwareAccountReceipt.idempotency_key == idempotency_key))
            if done is not None:
                return await _receipt_result(db, user, done)
        raise
    post(db, account, HardwareLedgerKind.RECEIPT, -receipt.amount, user=user, branch_id=branch_id, receipt_id=receipt.id,
         note=f"{payload.payment_mode.value.replace('_', ' ')}" + (f" {payload.reference_id}" if payload.reference_id else ""))
    await commit(db)
    return await _receipt_result(db, user, receipt)


async def _receipt_result(db: AsyncSession, user: CurrentUser, receipt: HardwareAccountReceipt) -> Dict[str, Any]:
    entry = await db.scalar(select(HardwareLedgerEntry).where(HardwareLedgerEntry.receipt_id == receipt.id))
    rows = await _entry_rows(db, [entry]) if entry is not None else []
    return {"account": await read_account(db, user, receipt.customer_id), "entry": rows[0] if rows else None}


# --- ledger and statement ------------------------------------------------------------------------------------------------------


async def _entry_rows(db: AsyncSession, entries: List[HardwareLedgerEntry]) -> List[Dict[str, Any]]:
    sale_ids = {e.sale_id for e in entries if e.sale_id}
    return_ids = {e.return_id for e in entries if e.return_id}
    sales = dict((await db.execute(select(HardwareSale.id, HardwareSale.sale_number).where(HardwareSale.id.in_(sale_ids))))
                 .all()) if sale_ids else {}
    returns = dict((await db.execute(select(HardwareReturn.id, HardwareReturn.return_number)
                                     .where(HardwareReturn.id.in_(return_ids)))).all()) if return_ids else {}
    out = []
    for e in entries:
        reference = sales.get(e.sale_id) if e.sale_id else returns.get(e.return_id) if e.return_id else None
        out.append({"id": e.id, "kind": e.kind, "amount": e.amount, "balance_after": e.balance_after, "sale_id": e.sale_id,
                    "receipt_id": e.receipt_id, "return_id": e.return_id, "note": e.note,
                    "reference": reference or (e.note if e.receipt_id else None), "created_at": e.created_at})
    return out


async def ledger(db: AsyncSession, user: CurrentUser, customer_id: uuid.UUID, params: PageParams) -> Tuple[List[Dict[str, Any]], int]:
    await _customer(db, user, customer_id)
    stmt = (select(HardwareLedgerEntry).where(HardwareLedgerEntry.customer_id == customer_id)
            .order_by(HardwareLedgerEntry.created_at.desc(), HardwareLedgerEntry.id))
    rows, total = await paginate(db, stmt, params)
    return await _entry_rows(db, rows), total


async def statement(db: AsyncSession, user: CurrentUser, customer_id: uuid.UUID, date_from: Optional[date],
                    date_to: Optional[date]) -> Dict[str, Any]:
    """Opening balance at the start of `date_from`, every entry in the range, and the closing balance."""
    customer = await _customer(db, user, customer_id)
    tz = "Asia/Kolkata"
    if user.branch_id is not None:
        branch = await db.get(Branch, user.branch_id)
        tz = branch.timezone if branch else tz
    today = business_date(tz)
    date_to = date_to or today
    date_from = date_from or (date_to - timedelta(days=30))
    if date_to < date_from:
        raise ValidationFailed("`to` is before `from`", code="invalid_range")
    start = datetime.combine(date_from, time.min, tzinfo=ZoneInfo(tz))
    end = datetime.combine(date_to + timedelta(days=1), time.min, tzinfo=ZoneInfo(tz))
    before = await db.scalar(select(HardwareLedgerEntry.balance_after).where(
        HardwareLedgerEntry.customer_id == customer_id, HardwareLedgerEntry.created_at < start)
        .order_by(HardwareLedgerEntry.created_at.desc(), HardwareLedgerEntry.id.desc()).limit(1))
    entries = (await db.scalars(select(HardwareLedgerEntry).where(
        HardwareLedgerEntry.customer_id == customer_id, HardwareLedgerEntry.created_at >= start,
        HardwareLedgerEntry.created_at < end).order_by(HardwareLedgerEntry.created_at, HardwareLedgerEntry.id))).all()
    opening = Decimal(before) if before is not None else ZERO
    rows = await _entry_rows(db, list(entries))
    closing = rows[-1]["balance_after"] if rows else opening
    return {"customer": customer, "date_from": date_from, "date_to": date_to, "opening_balance": opening, "entries": rows,
            "closing_balance": closing, "_tz": tz}


KIND_LABEL = {"opening": "Opening balance", "sale": "Invoice", "receipt": "Payment received", "return": "Goods returned",
              "adjustment": "Adjustment"}


async def statement_html(db: AsyncSession, user: CurrentUser, customer_id: uuid.UUID, date_from: Optional[date],
                         date_to: Optional[date]) -> str:
    data = await statement(db, user, customer_id, date_from, date_to)
    org = await load_with_logo(db, user.organization_id)
    esc = html.escape
    tz = ZoneInfo(data["_tz"])
    c = data["customer"]
    rows = []
    for e in data["entries"]:
        debit = money(e["amount"]) if e["amount"] > 0 else ""
        credit = money(-e["amount"]) if e["amount"] < 0 else ""
        rows.append(f"<tr><td>{e['created_at'].astimezone(tz).strftime('%d %b %Y')}</td>"
                    f"<td>{esc(KIND_LABEL.get(e['kind'], e['kind']))}</td><td>{esc(e['reference'] or e['note'] or '')}</td>"
                    f"<td class=n>{debit}</td><td class=n>{credit}</td><td class=n>{money(e['balance_after'])}</td></tr>")
    body = "".join(rows) or "<tr><td colspan=6>No entries in this period.</td></tr>"
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Statement - {esc(c.name)}</title>
<style>
@page {{ size: A4; margin: 14mm; }}
body {{ font: 11pt Arial, Helvetica, sans-serif; color: #000; }}
h1 {{ font-size: 16pt; margin: 0; }} h2 {{ font-size: 12pt; margin: 4mm 0 2mm; }}
table {{ width: 100%; border-collapse: collapse; margin-top: 4mm; }}
th, td {{ border-bottom: 0.3mm solid #ccc; padding: 1.5mm 2mm; text-align: left; vertical-align: top; }}
th {{ background: #f2f2f2; }} .n {{ text-align: right; white-space: nowrap; }}
.sum {{ margin-top: 4mm; font-weight: bold; }}
</style></head><body>
<h1>{esc(bill_name(org))}</h1>
<h2>Account statement</h2>
<div>{esc(c.name)}{(' &middot; ' + esc(c.phone)) if c.phone else ''}{(' &middot; GSTIN ' + esc(c.gstin)) if c.gstin else ''}</div>
<div>{data['date_from'].strftime('%d %b %Y')} to {data['date_to'].strftime('%d %b %Y')}</div>
<div class="sum">Opening balance: {money(data['opening_balance'])}</div>
<table><thead><tr><th>Date</th><th>Entry</th><th>Reference</th><th class=n>Debit</th><th class=n>Credit</th><th class=n>Balance</th></tr></thead>
<tbody>{body}</tbody></table>
<div class="sum">Closing balance: {money(data['closing_balance'])}{' (advance held)' if data['closing_balance'] < 0 else ''}</div>
</body></html>"""


async def outstanding(db: AsyncSession, user: CurrentUser) -> Dict[str, Any]:
    """Balances owed, largest first, with the days since the customer last paid."""
    accounts = (await db.scalars(select(HardwareAccount).where(HardwareAccount.organization_id == user.organization_id,
                                                               HardwareAccount.balance > 0)
                                 .order_by(HardwareAccount.balance.desc()))).all()
    last = await _last_receipts(db, [a.customer_id for a in accounts])
    now = utcnow()
    rows = [{"customer": a.customer, "balance": a.balance, "credit_limit": a.credit_limit,
             "last_receipt_at": last.get(a.customer_id),
             "days_since_receipt": (now - last[a.customer_id]).days if a.customer_id in last else None} for a in accounts]
    return {"total": sum((a.balance for a in accounts), ZERO), "accounts": rows}


async def branch_of(db: AsyncSession, branch_id: uuid.UUID) -> Branch:
    return await get_or_404(db, Branch, branch_id)
