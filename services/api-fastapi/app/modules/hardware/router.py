"""HTTP routes of the hardware shop module (`/hardware`). Thin: every rule lives in the service files of this package."""

import uuid
from datetime import date
from enum import StrEnum
from decimal import Decimal
from typing import List, Optional

import redis.asyncio as aioredis
from fastapi import APIRouter, BackgroundTasks, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CurrentUser, get_current_user, require_category, require_roles
from app.core.database import get_db
from app.core.enums import BillStatus, BusinessCategory, HardwareEstimateStatus, HardwareMovementKind, Role
from app.core.errors import ValidationFailed
from app.core.idempotency import IdempotencyGuard, idempotent
from app.core.pagination import PageParams, page_params
from app.core.redis import get_redis
from app.modules.hardware import accounts, catalog, estimates, importer, reports, returns, sales, stock
from app.modules.kots.slip import COLUMNS
from app.modules.retailkit import receipt as receipts
from app.schemas.billing import PrintRowRead, UPIQRRead
from app.schemas.common import Page
from app.schemas.hardware import (
    HardwareAccountAdjust,
    HardwareAccountRead,
    HardwareAccountReceiptCreate,
    HardwareAccountUpsert,
    HardwareChargeToAccount,
    HardwareDayReport,
    HardwareEstimateConvert,
    HardwareEstimateCreate,
    HardwareEstimateRead,
    HardwareLedgerRead,
    HardwareOpeningBalance,
    HardwareOutstanding,
    HardwarePaymentCreate,
    HardwarePaymentRead,
    HardwarePaymentResult,
    HardwarePaymentReverse,
    HardwareProductSales,
    HardwareReceiptRead,
    HardwareReceiptResult,
    HardwareReturnCreate,
    HardwareReturnRead,
    HardwareSaleCreate,
    HardwareSaleCustomerSet,
    HardwareSaleRead,
    HardwareSplitPayment,
    HardwareStatement,
    HardwareTerminalComplete,
    HardwareTerminalStart,
    HardwareVoid,
    HardwareCategoryCreate,
    HardwareCategoryRead,
    HardwareCategoryUpdate,
    HardwareImportRequest,
    HardwareImportResult,
    HardwareSettingsRead,
    HardwareSettingsUpdate,
    HardwareProductCreate,
    HardwareLookupRead,
    HardwareMovementRead,
    HardwareProductRead,
    HardwareProductUpdate,
    HardwarePurchaseCreate,
    HardwarePurchaseRead,
    HardwareStockAdjust,
    HardwareStockRead,
    HardwareStockSettings,
    HardwareUnitsReplace,
)

router = APIRouter(
    prefix="/hardware",
    tags=["Hardware shops"],
    dependencies=[Depends(require_category(BusinessCategory.HARDWARE))],
)

managers = require_roles(Role.OWNER, Role.MANAGER)
cashiers = require_roles(Role.OWNER, Role.MANAGER, Role.CASHIER)


# --- settings ----------------------------------------------------------------------------------------------------------------


@router.get("/settings", response_model=HardwareSettingsRead)
async def read_settings(user: CurrentUser = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The shop's tax, rounding and estimate settings (made with the defaults on first read)."""
    return await catalog.read_settings(db, user)


@router.put("/settings", response_model=HardwareSettingsRead)
async def update_settings(payload: HardwareSettingsUpdate, user: CurrentUser = Depends(managers),
                          db: AsyncSession = Depends(get_db)):
    """Change the settings. `state_code` is the shop's GST state, used when a branch has no GSTIN."""
    return await catalog.update_settings(db, user, payload)


# --- categories --------------------------------------------------------------------------------------------------------------


@router.get("/categories", response_model=List[HardwareCategoryRead])
async def list_categories(include_inactive: bool = False, user: CurrentUser = Depends(get_current_user),
                          db: AsyncSession = Depends(get_db)):
    return await catalog.list_categories(db, user, include_inactive)


@router.post("/categories", response_model=HardwareCategoryRead, status_code=status.HTTP_201_CREATED)
async def create_category(payload: HardwareCategoryCreate, user: CurrentUser = Depends(managers),
                          db: AsyncSession = Depends(get_db)):
    return await catalog.create_category(db, user, payload)


@router.patch("/categories/{category_id}", response_model=HardwareCategoryRead)
async def update_category(category_id: uuid.UUID, payload: HardwareCategoryUpdate, user: CurrentUser = Depends(managers),
                          db: AsyncSession = Depends(get_db)):
    return await catalog.update_category(db, user, category_id, payload)


# --- products and units ------------------------------------------------------------------------------------------------------


@router.get("/products", response_model=Page[HardwareProductRead])
async def list_products(
    search: Optional[str] = Query(default=None, max_length=100), category_id: Optional[uuid.UUID] = None,
    include_inactive: bool = False, branch_id: Optional[uuid.UUID] = None, params: PageParams = Depends(page_params),
    user: CurrentUser = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    """Products with their units and the price of each, for the admin app. Given `branch_id`, each shows `on_hand` there."""
    items, total = await catalog.list_products(db, user, params, search=search, category_id=category_id,
                                               include_inactive=include_inactive, branch_id=branch_id)
    return Page(items=items, total=total, limit=params.limit, offset=params.offset)


@router.post("/products", response_model=HardwareProductRead, status_code=status.HTTP_201_CREATED)
async def create_product(payload: HardwareProductCreate, user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db)):
    """
    A product with its base unit, prices per base unit (up to 4 decimals) and any alternate units (unit, factor, and
    optionally its own prices and barcode). `tax_rate` defaults to the settings; `allow_fraction` to the unit's kind.
    """
    return await catalog.create_product(db, user, payload)


@router.get("/products/lookup", response_model=HardwareLookupRead)
async def lookup_product(
    code: str = Query(min_length=1, max_length=64, description="What the scanner read: a barcode or SKU"),
    branch_id: Optional[uuid.UUID] = None,
    user: CurrentUser = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    """The active product with this code and the unit it sells (a box barcode sells a box). 404 `barcode_not_found`."""
    return await catalog.lookup(db, user, code, branch_id)


@router.get("/products/{product_id}", response_model=HardwareProductRead)
async def get_product(product_id: uuid.UUID, branch_id: Optional[uuid.UUID] = None,
                      user: CurrentUser = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    return await catalog.get_product(db, user, product_id, branch_id)


@router.patch("/products/{product_id}", response_model=HardwareProductRead)
async def update_product(product_id: uuid.UUID, payload: HardwareProductUpdate, user: CurrentUser = Depends(managers),
                         db: AsyncSession = Depends(get_db)):
    """Change a product. Products are never deleted (sales point at them): set `is_active: false`."""
    return await catalog.update_product(db, user, product_id, payload)


@router.put("/products/{product_id}/units", response_model=HardwareProductRead)
async def replace_units(product_id: uuid.UUID, payload: HardwareUnitsReplace, user: CurrentUser = Depends(managers),
                        db: AsyncSession = Depends(get_db)):
    """Replace the product's alternate units: listed units are added or updated, the others removed."""
    return await catalog.replace_units(db, user, product_id, payload)


# --- the counter -------------------------------------------------------------------------------------------------------------


@router.get("/catalog/search", response_model=List[HardwareProductRead])
async def search_catalog(
    q: Optional[str] = Query(default=None, max_length=100), category_id: Optional[uuid.UUID] = None,
    limit: int = Query(default=30, ge=1, le=catalog.SEARCH_LIMIT), branch_id: Optional[uuid.UUID] = None,
    user: CurrentUser = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    """
    Active products where every word of `q` is in the name, brand, size or SKU, or `q` is an exact barcode. `on_hand` (base
    units) is filled when `branch_id` is given.
    """
    return await catalog.search(db, user, q, category_id, limit, branch_id)


# --- import ------------------------------------------------------------------------------------------------------------------


@router.post("/import", response_model=HardwareImportResult)
async def import_catalogue(payload: HardwareImportRequest, user: CurrentUser = Depends(managers),
                           db: AsyncSession = Depends(get_db)):
    """
    CSV with one row per product (columns: name, category, brand, size, price, wholesale_price, min_price, mrp, gst_rate, hsn,
    unit, allow_fraction, barcode, sku, alt_unit, alt_factor, alt_price, alt_barcode, opening_stock). Good rows are saved together; bad rows
    are reported by line. `dry_run` saves nothing.
    """
    return await importer.import_catalogue(db, user, payload.csv, payload.dry_run, payload.branch_id)


# --- stock -------------------------------------------------------------------------------------------------------------------


@router.get("/stock", response_model=List[HardwareStockRead])
async def list_stock(
    branch_id: Optional[uuid.UUID] = None, search: Optional[str] = Query(default=None, max_length=100), low_only: bool = False,
    category_id: Optional[uuid.UUID] = None, product_id: Optional[uuid.UUID] = None,
    user: CurrentUser = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    """
    Base units on hand of every active product in the branch (never stocked reads as 0). `low_only` keeps products at or below
    their low-stock level or with nothing left. Anyone may read it; cost and value go to owners and managers only.
    """
    return await stock.list_stock(db, user, branch_id, search=search, low_only=low_only, category_id=category_id,
                                  product_id=product_id)


@router.put("/stock/{product_id}", response_model=HardwareStockRead)
async def update_stock_settings(product_id: uuid.UUID, payload: HardwareStockSettings, user: CurrentUser = Depends(managers),
                                db: AsyncSession = Depends(get_db)):
    """A product's low-stock level and cost price (per base unit) in a branch."""
    return await stock.update_settings(db, user, product_id, payload)


@router.post("/purchases", response_model=HardwarePurchaseRead, status_code=status.HTTP_201_CREATED)
async def receive_purchase(
    payload: HardwarePurchaseCreate, user: CurrentUser = Depends(managers),
    guard: IdempotencyGuard = Depends(idempotent("hardware_purchases")), db: AsyncSession = Depends(get_db),
):
    """
    A delivery. A line may be in any unit of its product with the cost of one of that unit (2 coils at 3,000.00 adds 180 m);
    stock gains base units and the cost per base unit is worked out. Requires X-Idempotency-Key so a retry cannot receive it twice.
    """
    cached = await guard.begin(payload)
    if cached:
        return cached.as_response()
    try:
        purchase = await stock.receive_purchase(db, user, payload)
    except Exception:
        await guard.release()
        raise
    return await guard.complete(status.HTTP_201_CREATED, HardwarePurchaseRead.model_validate(purchase))


@router.get("/purchases", response_model=Page[HardwarePurchaseRead])
async def list_purchases(branch_id: Optional[uuid.UUID] = None, params: PageParams = Depends(page_params),
                         user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db)):
    items, total = await stock.list_purchases(db, user, params, branch_id)
    return Page(items=items, total=total, limit=params.limit, offset=params.offset)


@router.get("/purchases/{purchase_id}", response_model=HardwarePurchaseRead)
async def get_purchase(purchase_id: uuid.UUID, user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db)):
    return await stock.get_purchase(db, user, purchase_id)


@router.post("/adjustments", response_model=HardwareStockRead)
async def adjust_stock(
    payload: HardwareStockAdjust, user: CurrentUser = Depends(managers),
    guard: IdempotencyGuard = Depends(idempotent("hardware_adjustments")), db: AsyncSession = Depends(get_db),
):
    """Add or remove base units (`delta`) or record a physical count (`counted`), with a reason. Requires X-Idempotency-Key."""
    cached = await guard.begin(payload)
    if cached:
        return cached.as_response()
    try:
        row = await stock.adjust(db, user, payload)
    except Exception:
        await guard.release()
        raise
    return await guard.complete(status.HTTP_200_OK, HardwareStockRead.model_validate(row))


@router.get("/movements", response_model=Page[HardwareMovementRead])
async def list_movements(
    branch_id: Optional[uuid.UUID] = None, product_id: Optional[uuid.UUID] = None, kind: Optional[HardwareMovementKind] = None,
    params: PageParams = Depends(page_params), user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db),
):
    """The stock ledger, newest first."""
    items, total = await stock.list_movements(db, user, params, branch_id, product_id, kind)
    return Page(items=items, total=total, limit=params.limit, offset=params.offset)


# --- printed documents -------------------------------------------------------------------------------------------------------


class ReceiptFormat(StrEnum):
    ROWS = "rows"
    TEXT = "text"
    HTML = "html"
    A4 = "a4"


_HTML_HEADERS = {"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'",
                 "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"}


def _printed(receipt, format: ReceiptFormat, paper_mm: int):
    if paper_mm not in COLUMNS:
        raise ValidationFailed("Paper width must be 58 or 80 mm", code="invalid_width")
    if format == ReceiptFormat.TEXT:
        return Response(receipts.render_text(receipt, paper_mm), media_type="text/plain; charset=utf-8",
                        headers={"Cache-Control": "no-store"})
    if format == ReceiptFormat.HTML:
        return Response(receipts.render_html(receipt, paper_mm), media_type="text/html; charset=utf-8", headers=_HTML_HEADERS)
    return HardwareReceiptRead(
        number=receipt.number, paper_mm=paper_mm, logo_data_url=receipt.logo_data_url,
        rows=[PrintRowRead(style=st, align=al, text=tx) for st, al, tx in receipts.rows(receipt, paper_mm)],
        text=receipts.render_text(receipt, paper_mm))


def _html(page: str) -> Response:
    return Response(page, media_type="text/html; charset=utf-8", headers=_HTML_HEADERS)


# --- sales and payments ------------------------------------------------------------------------------------------------------


def _result(payment, sale, change=None) -> HardwarePaymentResult:
    result = HardwarePaymentResult(payment=HardwarePaymentRead.model_validate(payment), sale=HardwareSaleRead.model_validate(sale))
    if change is not None:
        result.change_due = change
    return result


@router.post("/sales", response_model=HardwareSaleRead, status_code=status.HTTP_201_CREATED)
async def create_sale(
    payload: HardwareSaleCreate, background: BackgroundTasks, user: CurrentUser = Depends(cashiers),
    guard: IdempotencyGuard = Depends(idempotent("hardware_sales")), db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
):
    """
    Make the invoice and take its goods out of stock (base units). Lines name a product, a unit and a decimal quantity; a price
    below the floor (after the line discount) or a high discount needs `approver_pin`. Requires X-Idempotency-Key.
    """
    cached = await guard.begin(payload)
    if cached:
        return cached.as_response()
    try:
        sale = await sales.create_sale(db, user, payload, redis_client=redis_client, background=background)
    except Exception:
        await guard.release()
        raise
    return await guard.complete(status.HTTP_201_CREATED, HardwareSaleRead.model_validate(sale))


@router.get("/sales", response_model=Page[HardwareSaleRead])
async def list_sales(
    branch_id: Optional[uuid.UUID] = None, on_date: Optional[date] = None, status: Optional[BillStatus] = None,
    customer_id: Optional[uuid.UUID] = None, search: Optional[str] = Query(None, max_length=50),
    phone: Optional[str] = Query(None, max_length=20), params: PageParams = Depends(page_params),
    user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db),
):
    items, total = await sales.list_sales(db, user, params, branch_id, on_date=on_date, status=status,
                                          customer_id=customer_id, search=search, phone=phone)
    return Page(items=items, total=total, limit=params.limit, offset=params.offset)


@router.get("/sales/{sale_id}", response_model=HardwareSaleRead)
async def get_sale(sale_id: uuid.UUID, user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db)):
    return await sales.get_sale(db, user, sale_id)


@router.get("/sales/{sale_id}/upi-qr", response_model=UPIQRRead)
async def upi_qr(
    sale_id: uuid.UUID, amount: Optional[Decimal] = Query(default=None, gt=0, max_digits=10, decimal_places=2),
    user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db),
):
    """A UPI payment link and its QR for the balance due, or `amount` of it. Nothing is recorded as paid."""
    return await sales.tenders.upi_request(db, user, sale_id, amount)


@router.post("/sales/{sale_id}/payments", response_model=HardwarePaymentResult)
async def record_payment(
    sale_id: uuid.UUID, payload: HardwarePaymentCreate, user: CurrentUser = Depends(cashiers),
    guard: IdempotencyGuard = Depends(idempotent("hardware_payments")), db: AsyncSession = Depends(get_db),
):
    """One tender (cash may exceed the balance and gives change; cheque and bank transfer need a reference)."""
    cached = await guard.begin({"sale_id": str(sale_id), **payload.model_dump(mode="json")})
    if cached:
        return cached.as_response()
    try:
        payment, sale, change = await sales.tenders.record(
            db, user, sale_id, mode=payload.payment_mode.value, amount=payload.amount, reference_id=payload.reference_id,
            idempotency_key=guard.key)
    except Exception:
        await guard.release()
        raise
    return await guard.complete(status.HTTP_200_OK, _result(payment, sale, change))


@router.post("/sales/{sale_id}/payments/split", response_model=HardwareSaleRead)
async def split_payment(
    sale_id: uuid.UUID, payload: HardwareSplitPayment, user: CurrentUser = Depends(cashiers),
    guard: IdempotencyGuard = Depends(idempotent("hardware_payments")), db: AsyncSession = Depends(get_db),
):
    """Settle the whole balance across several tenders at once. Requires X-Idempotency-Key."""
    cached = await guard.begin({"sale_id": str(sale_id), **payload.model_dump(mode="json")})
    if cached:
        return cached.as_response()
    try:
        sale = await sales.tenders.split(
            db, user, sale_id, [(p.payment_mode.value, p.amount, p.reference_id) for p in payload.payments])
    except Exception:
        await guard.release()
        raise
    return await guard.complete(status.HTTP_200_OK, HardwareSaleRead.model_validate(sale))


@router.post("/sales/{sale_id}/payments/terminal", response_model=HardwarePaymentResult, status_code=status.HTTP_201_CREATED)
async def start_terminal_payment(
    sale_id: uuid.UUID, payload: HardwareTerminalStart, user: CurrentUser = Depends(cashiers),
    guard: IdempotencyGuard = Depends(idempotent("hardware_terminal_payments")), db: AsyncSession = Depends(get_db),
):
    """Start a card/UPI payment on the terminal; it is saved as pending. Requires X-Idempotency-Key."""
    cached = await guard.begin({"sale_id": str(sale_id), **payload.model_dump(mode="json")})
    if cached:
        return cached.as_response()
    try:
        payment, sale = await sales.tenders.start_terminal(
            db, user, sale_id, mode=payload.payment_mode.value, amount=payload.amount, provider=payload.provider,
            idempotency_key=guard.key)
    except Exception:
        await guard.release()
        raise
    return await guard.complete(status.HTTP_201_CREATED, _result(payment, sale))


@router.post("/payments/{payment_id}/terminal/complete", response_model=HardwarePaymentResult)
async def complete_terminal_payment(
    payment_id: uuid.UUID, payload: HardwareTerminalComplete, user: CurrentUser = Depends(cashiers),
    db: AsyncSession = Depends(get_db),
):
    payment, sale = await sales.tenders.complete_terminal(
        db, user, payment_id, outcome=payload.outcome, approval_code=payload.approval_code, details=payload.details,
        source=payload.source, message=payload.message)
    return _result(payment, sale)


@router.post("/payments/{payment_id}/reverse", response_model=HardwarePaymentResult)
async def reverse_terminal_payment(
    payment_id: uuid.UUID, payload: HardwarePaymentReverse, user: CurrentUser = Depends(cashiers),
    db: AsyncSession = Depends(get_db), redis_client: aioredis.Redis = Depends(get_redis),
):
    payment, sale = await sales.tenders.reverse_terminal(
        db, user, payment_id, reason=payload.reason, details=payload.details, approver_pin=payload.approver_pin,
        check_only=payload.check_only, redis_client=redis_client)
    return _result(payment, sale)


@router.post("/sales/{sale_id}/charge-to-account", response_model=HardwareSaleRead)
async def charge_to_account(
    sale_id: uuid.UUID, payload: HardwareChargeToAccount, user: CurrentUser = Depends(cashiers),
    guard: IdempotencyGuard = Depends(idempotent("hardware_charges")), db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
):
    """Put the balance due (or `amount` of it) on the customer's account. Over the credit limit needs a manager's PIN."""
    cached = await guard.begin({"sale_id": str(sale_id), **payload.model_dump(mode="json")})
    if cached:
        return cached.as_response()
    try:
        sale = await sales.charge_to_account(db, user, sale_id, payload, redis_client=redis_client)
    except Exception:
        await guard.release()
        raise
    return await guard.complete(status.HTTP_200_OK, HardwareSaleRead.model_validate(sale))


@router.put("/sales/{sale_id}/customer", response_model=HardwareSaleRead)
async def set_sale_customer(sale_id: uuid.UUID, payload: HardwareSaleCustomerSet, user: CurrentUser = Depends(cashiers),
                            db: AsyncSession = Depends(get_db)):
    return await sales.set_customer(db, user, sale_id, payload.customer_id)


@router.post("/sales/{sale_id}/void", response_model=HardwareSaleRead)
async def void_sale(
    sale_id: uuid.UUID, payload: HardwareVoid, background: BackgroundTasks, user: CurrentUser = Depends(cashiers),
    db: AsyncSession = Depends(get_db), redis_client: aioredis.Redis = Depends(get_redis),
):
    """Void an unpaid sale (nothing paid, nothing on account); its goods go back into stock."""
    return await sales.void_sale(db, user, sale_id, payload, redis_client=redis_client, background=background)


@router.get("/sales/{sale_id}/receipt", response_model=HardwareReceiptRead,
            responses={200: {"content": {"text/plain": {}, "text/html": {}}}})
async def get_receipt(
    sale_id: uuid.UUID, format: ReceiptFormat = ReceiptFormat.ROWS, paper_mm: int = Query(80, description="58 or 80"),
    user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db),
):
    """The thermal bill (rows, text or HTML), or `format=a4` for the A4 tax invoice for business buyers."""
    if format == ReceiptFormat.A4:
        return _html(await sales.a4_invoice(db, user, sale_id))
    return _printed(await sales.build_receipt(db, user, sale_id), format, paper_mm)


# --- estimates ---------------------------------------------------------------------------------------------------------------


@router.post("/estimates", response_model=HardwareEstimateRead, status_code=status.HTTP_201_CREATED)
async def create_estimate(
    payload: HardwareEstimateCreate, user: CurrentUser = Depends(cashiers),
    guard: IdempotencyGuard = Depends(idempotent("hardware_estimates")), db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
):
    """A quotation with the same price and tax rules as a sale. Moves no stock. Requires X-Idempotency-Key."""
    cached = await guard.begin(payload)
    if cached:
        return cached.as_response()
    try:
        found = await estimates.create_estimate(db, user, payload, redis_client=redis_client)
    except Exception:
        await guard.release()
        raise
    return await guard.complete(status.HTTP_201_CREATED, HardwareEstimateRead.model_validate(found))


@router.get("/estimates", response_model=Page[HardwareEstimateRead])
async def list_estimates(
    branch_id: Optional[uuid.UUID] = None, status: Optional[HardwareEstimateStatus] = None,
    search: Optional[str] = Query(None, max_length=100), on_date: Optional[date] = None,
    params: PageParams = Depends(page_params), user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db),
):
    items, total = await estimates.list_estimates(db, user, params, branch_id, status=status, search=search, on_date=on_date)
    return Page(items=items, total=total, limit=params.limit, offset=params.offset)


@router.get("/estimates/{estimate_id}", response_model=HardwareEstimateRead)
async def get_estimate(estimate_id: uuid.UUID, user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db)):
    return await estimates.get_estimate(db, user, estimate_id)


@router.patch("/estimates/{estimate_id}", response_model=HardwareEstimateRead)
async def update_estimate(estimate_id: uuid.UUID, payload: HardwareEstimateCreate, user: CurrentUser = Depends(cashiers),
                          db: AsyncSession = Depends(get_db), redis_client: aioredis.Redis = Depends(get_redis)):
    """Replace the lines and recompute at today's prices, while the estimate is open."""
    return await estimates.update_estimate(db, user, estimate_id, payload, redis_client=redis_client)


@router.post("/estimates/{estimate_id}/convert", response_model=HardwareSaleRead)
async def convert_estimate(estimate_id: uuid.UUID, payload: HardwareEstimateConvert, user: CurrentUser = Depends(cashiers),
                           db: AsyncSession = Depends(get_db)):
    """Make a sale at the estimate's prices. Converting twice returns the same sale."""
    return await estimates.convert_estimate(db, user, estimate_id, payload)


@router.post("/estimates/{estimate_id}/cancel", response_model=HardwareEstimateRead)
async def cancel_estimate(estimate_id: uuid.UUID, user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db)):
    return await estimates.cancel_estimate(db, user, estimate_id)


@router.get("/estimates/{estimate_id}/receipt", response_model=HardwareReceiptRead,
            responses={200: {"content": {"text/plain": {}, "text/html": {}}}})
async def get_estimate_receipt(
    estimate_id: uuid.UUID, format: ReceiptFormat = ReceiptFormat.ROWS, paper_mm: int = Query(80, description="58 or 80"),
    user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db),
):
    if format == ReceiptFormat.A4:
        return _html(await estimates.a4_estimate(db, user, estimate_id))
    return _printed(await estimates.build_receipt(db, user, estimate_id), format, paper_mm)


# --- customer accounts -------------------------------------------------------------------------------------------------------


@router.get("/accounts", response_model=Page[HardwareAccountRead])
async def list_accounts(
    search: Optional[str] = Query(None, max_length=100), owing_only: bool = False, params: PageParams = Depends(page_params),
    user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db),
):
    """Customers with accounts, largest balance first. Managers only."""
    items, total = await accounts.list_accounts(db, user, params, search=search, owing_only=owing_only)
    return Page(items=items, total=total, limit=params.limit, offset=params.offset)


@router.get("/accounts/{customer_id}", response_model=HardwareAccountRead)
async def read_account(customer_id: uuid.UUID, user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db)):
    """One customer's account (`exists: false` with the defaults when they have none; reading creates nothing)."""
    return await accounts.read_account(db, user, customer_id)


@router.put("/accounts/{customer_id}", response_model=HardwareAccountRead)
async def upsert_account(customer_id: uuid.UUID, payload: HardwareAccountUpsert, user: CurrentUser = Depends(managers),
                         db: AsyncSession = Depends(get_db)):
    """Open the account or change its tier, credit limit, state code or active flag."""
    return await accounts.upsert_account(db, user, customer_id, payload)


@router.post("/accounts/{customer_id}/opening-balance", response_model=HardwareAccountRead)
async def opening_balance(customer_id: uuid.UUID, payload: HardwareOpeningBalance, user: CurrentUser = Depends(managers),
                          db: AsyncSession = Depends(get_db)):
    """What the customer owed before the app (once, while the account has no entries)."""
    return await accounts.opening_balance(db, user, customer_id, payload)


@router.post("/accounts/{customer_id}/adjustments", response_model=HardwareAccountRead)
async def adjust_account(customer_id: uuid.UUID, payload: HardwareAccountAdjust, user: CurrentUser = Depends(managers),
                         db: AsyncSession = Depends(get_db)):
    """A manager's correction with a note (positive: the customer owes more)."""
    return await accounts.adjust(db, user, customer_id, payload)


@router.post("/accounts/{customer_id}/receipts", response_model=HardwareReceiptResult)
async def receive_on_account(
    customer_id: uuid.UUID, payload: HardwareAccountReceiptCreate, user: CurrentUser = Depends(cashiers),
    guard: IdempotencyGuard = Depends(idempotent("hardware_account_receipts")), db: AsyncSession = Depends(get_db),
):
    """Money received against the account. Requires X-Idempotency-Key; the same key records it once."""
    cached = await guard.begin({"customer_id": str(customer_id), **payload.model_dump(mode="json")})
    if cached:
        return cached.as_response()
    try:
        body = await accounts.receive(db, user, customer_id, payload, guard.key)
        result = HardwareReceiptResult.model_validate(body)
    except Exception:
        await guard.release()
        raise
    return await guard.complete(status.HTTP_200_OK, result)


@router.get("/accounts/{customer_id}/ledger", response_model=Page[HardwareLedgerRead])
async def account_ledger(customer_id: uuid.UUID, params: PageParams = Depends(page_params), user: CurrentUser = Depends(cashiers),
                         db: AsyncSession = Depends(get_db)):
    items, total = await accounts.ledger(db, user, customer_id, params)
    return Page(items=items, total=total, limit=params.limit, offset=params.offset)


class StatementFormat(StrEnum):
    JSON = "json"
    HTML = "html"


@router.get("/accounts/{customer_id}/statement", response_model=HardwareStatement,
            responses={200: {"content": {"text/html": {}}}})
async def account_statement(
    customer_id: uuid.UUID, date_from: Optional[date] = Query(None, alias="from"), date_to: Optional[date] = Query(None, alias="to"),
    format: StatementFormat = StatementFormat.JSON, user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db),
):
    """Opening balance, entries and closing balance for a period (default: the last 30 days); `format=html` prints."""
    if format == StatementFormat.HTML:
        return _html(await accounts.statement_html(db, user, customer_id, date_from, date_to))
    return await accounts.statement(db, user, customer_id, date_from, date_to)


# --- returns -----------------------------------------------------------------------------------------------------------------


@router.post("/returns", response_model=HardwareReturnRead, status_code=status.HTTP_201_CREATED)
async def create_return(
    payload: HardwareReturnCreate, background: BackgroundTasks, user: CurrentUser = Depends(cashiers),
    guard: IdempotencyGuard = Depends(idempotent("hardware_returns")), db: AsyncSession = Depends(get_db),
):
    """Goods back against a paid sale, in any unit. A sale with anything on account is credited to the account."""
    cached = await guard.begin(payload)
    if cached:
        return cached.as_response()
    try:
        found = await returns.create_return(db, user, payload, background=background)
    except Exception:
        await guard.release()
        raise
    return await guard.complete(status.HTTP_201_CREATED, HardwareReturnRead.model_validate(found))


@router.get("/returns", response_model=Page[HardwareReturnRead])
async def list_returns(
    branch_id: Optional[uuid.UUID] = None, sale_id: Optional[uuid.UUID] = None, on_date: Optional[date] = None,
    params: PageParams = Depends(page_params), user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db),
):
    items, total = await returns.list_returns(db, user, params, branch_id, sale_id=sale_id, on_date=on_date)
    return Page(items=items, total=total, limit=params.limit, offset=params.offset)


@router.get("/returns/{return_id}", response_model=HardwareReturnRead)
async def get_return(return_id: uuid.UUID, user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db)):
    return await returns.get_return(db, user, return_id)


@router.get("/returns/{return_id}/receipt", response_model=HardwareReceiptRead,
            responses={200: {"content": {"text/plain": {}, "text/html": {}}}})
async def get_return_receipt(
    return_id: uuid.UUID, format: ReceiptFormat = ReceiptFormat.ROWS, paper_mm: int = Query(80, description="58 or 80"),
    user: CurrentUser = Depends(cashiers), db: AsyncSession = Depends(get_db),
):
    if format == ReceiptFormat.A4:
        raise ValidationFailed("Credit notes print on thermal paper", code="invalid_format")
    return _printed(await returns.build_receipt(db, user, return_id), format, paper_mm)


# --- reports -----------------------------------------------------------------------------------------------------------------


@router.get("/reports/day", response_model=HardwareDayReport)
async def day_report(branch_id: Optional[uuid.UUID] = None, on_date: Optional[date] = Query(None, alias="date"),
                     user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db)):
    """Sales, tax, payments, account charges and receipts, returns and net cash for one branch and day."""
    return await reports.day_report(db, user, branch_id, on_date)


@router.get("/reports/outstanding", response_model=HardwareOutstanding)
async def outstanding(user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db)):
    """Balances owed, largest first, with days since the last receipt."""
    return await accounts.outstanding(db, user)


@router.get("/reports/sales-by-product", response_model=HardwareProductSales)
async def sales_by_product(
    date_from: date = Query(..., alias="from"), date_to: date = Query(..., alias="to"), branch_id: Optional[uuid.UUID] = None,
    user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db),
):
    """Quantity (base unit, net of returns) and value by product over a date range."""
    return await reports.sales_by_product(db, user, branch_id, date_from, date_to)
