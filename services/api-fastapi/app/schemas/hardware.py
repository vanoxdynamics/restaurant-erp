"""
Request and response bodies of the hardware shop module (`/hardware`).

Money is a rupee string. Prices per base unit carry up to 4 decimals (a screw out of a box of 1,000 costs 0.045); prices per
alternate unit and every amount on an invoice carry 2.
"""

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.core.enums import (
    BillStatus,
    HardwareEstimateStatus,
    HardwareLedgerKind,
    HardwareMovementKind,
    HardwarePaymentMode,
    HardwarePriceTier,
    HardwareRefundMode,
    HardwareUnit,
    PaymentStatus,
)
from app.schemas.billing import PaymentReverse, PrintRowRead, TerminalPaymentComplete
from app.schemas.common import Money, OptionalHsn, Pin, PositiveMoney, QuantityOut, Reason

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]
CategoryName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Brand = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
SizeSpec = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
Code = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64, pattern=r"^[\x21-\x7e]+$")]
StateCode = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^\d{2}$")]
Rate = Annotated[Decimal, Field(ge=0, le=40, max_digits=5, decimal_places=2)]
BasePrice = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=4)]  # per base unit
Factor = Annotated[Decimal, Field(gt=0, max_digits=12, decimal_places=4)]

MAX_UNITS = 10  # alternate units of one product


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# --- settings ---------------------------------------------------------------------------------------------------------------


class HardwareSettingsRead(ORM):
    prices_include_tax: bool
    round_to_rupee: bool
    default_tax_rate: Decimal
    estimate_valid_days: int
    state_code: Optional[str] = None


class HardwareSettingsUpdate(BaseModel):
    """Fields left out are not changed. `state_code: null` clears it; the other fields cannot be empty."""
    prices_include_tax: Optional[bool] = None
    round_to_rupee: Optional[bool] = None
    default_tax_rate: Optional[Rate] = None
    estimate_valid_days: Optional[int] = Field(default=None, ge=1, le=365)
    state_code: Optional[StateCode] = None


# --- categories -------------------------------------------------------------------------------------------------------------


class HardwareCategoryRead(ORM):
    id: uuid.UUID
    name: str
    sort_order: int
    is_active: bool


class HardwareCategoryCreate(BaseModel):
    name: CategoryName
    sort_order: int = Field(default=0, ge=0, le=10_000)


class HardwareCategoryUpdate(BaseModel):
    name: Optional[CategoryName] = None
    sort_order: Optional[int] = Field(default=None, ge=0, le=10_000)
    is_active: Optional[bool] = None


# --- products and units -----------------------------------------------------------------------------------------------------


class HardwareUnitIn(BaseModel):
    """An alternate unit: `factor` base units make one. Prices are per this unit; left out, they follow the base price."""
    unit: HardwareUnit
    factor: Factor
    price: Optional[Money] = None
    wholesale_price: Optional[Money] = None
    min_price: Optional[Money] = None
    barcode: Optional[Code] = None


def _distinct_units(units: List[HardwareUnitIn]) -> None:
    seen = set()
    for u in units:
        if u.unit in seen:
            raise ValueError(f"unit {u.unit.value} is listed twice")
        seen.add(u.unit)


class HardwareUnitsReplace(BaseModel):
    """The whole list of a product's alternate units: units left out are removed."""
    units: List[HardwareUnitIn] = Field(default_factory=list, max_length=MAX_UNITS)

    @model_validator(mode="after")
    def _distinct(self) -> "HardwareUnitsReplace":
        _distinct_units(self.units)
        return self


class HardwareProductCreate(BaseModel):
    category_id: uuid.UUID
    name: Name
    brand: Optional[Brand] = None
    size_spec: Optional[SizeSpec] = None
    sku: Optional[Code] = None
    barcode: Optional[Code] = None
    hsn_code: OptionalHsn = None
    tax_rate: Optional[Rate] = None  # left out: the settings' default rate
    base_unit: HardwareUnit = HardwareUnit.PCS
    allow_fraction: Optional[bool] = None  # left out: true for measured units (m, kg, l...), false for counted ones
    price: BasePrice
    wholesale_price: Optional[BasePrice] = None
    min_price: Optional[BasePrice] = None
    mrp: Optional[BasePrice] = None
    units: List[HardwareUnitIn] = Field(default_factory=list, max_length=MAX_UNITS)

    @model_validator(mode="after")
    def _units(self) -> "HardwareProductCreate":
        _distinct_units(self.units)
        if any(u.unit == self.base_unit for u in self.units):
            raise ValueError("an alternate unit cannot be the base unit")
        return self


class HardwareProductUpdate(BaseModel):
    """Fields left out are not changed. `null` clears an optional field."""
    category_id: Optional[uuid.UUID] = None
    name: Optional[Name] = None
    brand: Optional[Brand] = None
    size_spec: Optional[SizeSpec] = None
    sku: Optional[Code] = None
    barcode: Optional[Code] = None
    hsn_code: OptionalHsn = None
    tax_rate: Optional[Rate] = None
    base_unit: Optional[HardwareUnit] = None
    allow_fraction: Optional[bool] = None
    price: Optional[BasePrice] = None
    wholesale_price: Optional[BasePrice] = None
    min_price: Optional[BasePrice] = None
    mrp: Optional[BasePrice] = None
    is_active: Optional[bool] = None


class HardwareUnitRead(ORM):
    """An alternate unit as stored (null prices follow the base price; see `options` for what they come to)."""
    id: uuid.UUID
    unit: HardwareUnit
    factor: Decimal
    price: Optional[Decimal] = None
    wholesale_price: Optional[Decimal] = None
    min_price: Optional[Decimal] = None
    barcode: Optional[str] = None


class HardwareUnitOption(BaseModel):
    """One way to sell the product (the base unit first), with every price worked out per this unit."""
    unit: HardwareUnit
    factor: Decimal
    is_base: bool
    barcode: Optional[str] = None
    retail_price: Decimal
    wholesale_price: Decimal
    retail_floor: Optional[Decimal] = None  # below it a cashier needs a manager's PIN
    wholesale_floor: Optional[Decimal] = None
    mrp: Optional[Decimal] = None  # tax included


class HardwareProductRead(ORM):
    id: uuid.UUID
    category_id: uuid.UUID
    category_name: Optional[str] = None
    name: str
    brand: Optional[str] = None
    size_spec: Optional[str] = None
    sku: Optional[str] = None
    barcode: Optional[str] = None
    hsn_code: Optional[str] = None
    tax_rate: Decimal
    base_unit: HardwareUnit
    allow_fraction: bool
    price: Decimal
    wholesale_price: Optional[Decimal] = None
    min_price: Optional[Decimal] = None
    mrp: Optional[Decimal] = None
    is_active: bool
    created_at: datetime
    units: List[HardwareUnitRead]
    options: List[HardwareUnitOption]
    on_hand: Optional[QuantityOut] = None  # base units in the branch asked about; null when no branch was named


class HardwareLookupRead(BaseModel):
    """What a scanned code found: the product, and the unit the code belongs to (a box barcode adds a box)."""
    product: HardwareProductRead
    unit: HardwareUnitOption


# --- import -----------------------------------------------------------------------------------------------------------------


class HardwareImportRequest(BaseModel):
    """
    One row per product. Columns: name, category, brand, size, price, wholesale_price, min_price, mrp, gst_rate, hsn, unit,
    allow_fraction, barcode, sku, alt_unit, alt_factor, alt_price, alt_barcode. Required: name, category, price.
    """
    csv: str = Field(min_length=1, max_length=10_000_000)
    dry_run: bool = False
    branch_id: Optional[uuid.UUID] = None  # where `opening_stock` is counted; the caller's branch when left out


class HardwareImportRowError(BaseModel):
    row: int
    errors: List[str]
    data: Dict[str, Any] = {}


class HardwareImportResult(BaseModel):
    products_created: int
    products_updated: int
    units_created: int
    units_updated: int
    categories_created: int
    errors: List[HardwareImportRowError]
    dry_run: bool


# --- stock (H2) -------------------------------------------------------------------------------------------------------------

Supplier = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]
InvoiceNo = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)]
# A quantity typed by a person: up to 3 decimals, as much as a pallet of screws.
Qty = Annotated[Decimal, Field(gt=0, le=10_000_000, max_digits=11, decimal_places=3)]
QtyDelta = Annotated[Decimal, Field(ge=-10_000_000, le=10_000_000, max_digits=11, decimal_places=3)]
QtyCounted = Annotated[Decimal, Field(ge=0, le=10_000_000, max_digits=11, decimal_places=3)]
CostPerUnit = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=4)]


class HardwareStockRead(BaseModel):
    """A product's stock in a branch, in its base unit. `cost_price` and `stock_value` go to owners and managers only."""
    product_id: uuid.UUID
    product_name: str
    brand: Optional[str] = None
    size_spec: Optional[str] = None
    category_id: uuid.UUID
    category_name: str
    sku: Optional[str] = None
    barcode: Optional[str] = None
    base_unit: HardwareUnit
    allow_fraction: bool
    price: Decimal
    quantity: QuantityOut
    low_stock_level: Optional[QuantityOut] = None
    is_low: bool
    is_out: bool
    cost_price: Optional[Decimal] = None
    stock_value: Optional[Decimal] = None
    units: List[HardwareUnitRead] = []


class HardwareStockSettings(BaseModel):
    """Fields left out are not changed; `null` clears. `cost_price` is per base unit."""
    branch_id: Optional[uuid.UUID] = None
    low_stock_level: Optional[QtyCounted] = None
    cost_price: Optional[CostPerUnit] = None


class HardwarePurchaseLineIn(BaseModel):
    """
    Goods received in `unit` (the base unit when left out, or one of the product's alternate units). `unit_cost` is what one of
    that unit cost; the service works out the cost per base unit.
    """
    product_id: uuid.UUID
    unit: Optional[HardwareUnit] = None
    quantity: Qty
    unit_cost: Optional[CostPerUnit] = None


class HardwarePurchaseCreate(BaseModel):
    branch_id: Optional[uuid.UUID] = None
    supplier_name: Optional[Supplier] = None
    invoice_number: Optional[InvoiceNo] = None
    received_on: Optional[date] = None  # defaults to today at the branch
    notes: Optional[str] = Field(default=None, max_length=500)
    lines: List[HardwarePurchaseLineIn] = Field(min_length=1, max_length=1000)


class HardwarePurchaseLineRead(BaseModel):
    product_id: uuid.UUID
    product_name: str
    size_spec: Optional[str] = None
    unit: HardwareUnit  # what was typed
    quantity: QuantityOut  # as typed, in `unit`
    unit_cost: Optional[Decimal] = None  # per `unit`
    line_cost: Optional[Decimal] = None
    base_unit: HardwareUnit
    base_quantity: QuantityOut  # what stock gained
    base_unit_cost: Optional[Decimal] = None


class HardwarePurchaseRead(BaseModel):
    id: uuid.UUID
    branch_id: uuid.UUID
    supplier_name: Optional[str] = None
    invoice_number: Optional[str] = None
    received_on: date
    notes: Optional[str] = None
    total_cost: Decimal
    created_by: Optional[str] = None
    created_at: datetime
    lines: List[HardwarePurchaseLineRead] = []


class HardwareStockAdjust(BaseModel):
    """`delta` adds or removes base units; `counted` replaces the quantity with a physical count. Exactly one."""
    branch_id: Optional[uuid.UUID] = None
    product_id: uuid.UUID
    delta: Optional[QtyDelta] = None
    counted: Optional[QtyCounted] = None
    reason: Reason

    @model_validator(mode="after")
    def _one_of(self) -> "HardwareStockAdjust":
        if (self.delta is None) == (self.counted is None):
            raise ValueError("send exactly one of delta or counted")
        if self.delta == 0:
            raise ValueError("delta must not be zero")
        return self


class HardwareMovementRead(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    product_name: str
    size_spec: Optional[str] = None
    base_unit: HardwareUnit
    kind: HardwareMovementKind
    quantity: QuantityOut
    balance_after: QuantityOut
    unit_cost: Optional[Decimal] = None
    reason: Optional[str] = None
    purchase_id: Optional[uuid.UUID] = None
    sale_id: Optional[uuid.UUID] = None
    return_id: Optional[uuid.UUID] = None
    created_by: Optional[str] = None
    created_at: datetime


# --- sales (H3) -------------------------------------------------------------------------------------------------------------

LineQty = Annotated[Decimal, Field(gt=0, le=1_000_000, max_digits=10, decimal_places=3)]
PartyName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]
Phone = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=15)]


class HardwareLineIn(BaseModel):
    """One product in one unit (the base unit when left out). `unit_price` is per that unit; left out, the tier price."""
    product_id: uuid.UUID
    unit: Optional[HardwareUnit] = None
    quantity: LineQty
    unit_price: Optional[PositiveMoney] = None
    line_discount: Money = Decimal("0.00")


class _CartIn(BaseModel):
    branch_id: Optional[uuid.UUID] = None
    lines: List[HardwareLineIn] = Field(min_length=1, max_length=300)
    bill_discount: Money = Decimal("0.00")
    discount_reason: Optional[str] = Field(default=None, max_length=500)
    customer_id: Optional[uuid.UUID] = None
    price_tier: Optional[HardwarePriceTier] = None  # left out: the customer's account tier, else retail
    approver_pin: Optional[Pin] = None
    notes: Optional[str] = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def check_discount_reason(self) -> "_CartIn":
        discounted = self.bill_discount > 0 or any(line.line_discount > 0 for line in self.lines)
        if discounted and not (self.discount_reason and self.discount_reason.strip()):
            raise ValueError("discount_reason is required when a discount is applied")
        return self


class HardwareSaleCreate(_CartIn):
    client_sale_id: Optional[str] = Field(default=None, min_length=1, max_length=64)


class HardwareVoid(BaseModel):
    reason: Optional[Reason] = None
    approver_pin: Optional[Pin] = None


class HardwareSaleLineRead(ORM):
    id: uuid.UUID
    product_id: uuid.UUID
    name_snapshot: str
    size_spec_snapshot: Optional[str] = None
    hsn_snapshot: Optional[str] = None
    unit: HardwareUnit
    unit_factor: Decimal
    quantity: QuantityOut
    base_quantity: QuantityOut
    unit_price: Decimal
    line_discount: Decimal
    discount: Decimal
    tax_rate: Decimal
    taxable_value: Decimal
    cgst: Decimal
    sgst: Decimal
    igst: Decimal
    line_total: Decimal
    returned_base_quantity: QuantityOut = Decimal("0")


class HardwarePaymentCreate(BaseModel):
    payment_mode: HardwarePaymentMode
    amount: PositiveMoney
    reference_id: Optional[str] = Field(default=None, max_length=100)

    @model_validator(mode="after")
    def check_reference(self) -> "HardwarePaymentCreate":
        if self.payment_mode != HardwarePaymentMode.CASH and not (self.reference_id and self.reference_id.strip()):
            raise ValueError("reference_id is required for every mode but cash")
        return self


class HardwareSplitPayment(BaseModel):
    payments: List[HardwarePaymentCreate] = Field(min_length=2, max_length=10)


class HardwareTerminalStart(BaseModel):
    payment_mode: Literal[HardwarePaymentMode.CARD, HardwarePaymentMode.UPI]
    amount: PositiveMoney
    provider: Literal["pinelabs"] = "pinelabs"


HardwareTerminalComplete = TerminalPaymentComplete
HardwarePaymentReverse = PaymentReverse


class HardwarePaymentRead(ORM):
    id: uuid.UUID
    sale_id: uuid.UUID
    payment_mode: HardwarePaymentMode
    amount: Decimal
    reference_id: Optional[str] = None
    status: PaymentStatus
    provider: str = "manual"
    provider_meta: Optional[Dict[str, Any]] = None
    created_at: datetime


class HardwareCustomerRead(ORM):
    id: uuid.UUID
    name: str
    phone: Optional[str] = None
    gstin: Optional[str] = None


class HardwareSaleCustomerSet(BaseModel):
    customer_id: Optional[uuid.UUID] = None


class HardwareSaleRead(ORM):
    id: uuid.UUID
    branch_id: uuid.UUID
    sale_number: str
    business_date: date
    customer_id: Optional[uuid.UUID] = None
    customer: Optional[HardwareCustomerRead] = None
    created_by_id: Optional[uuid.UUID] = None
    price_tier: HardwarePriceTier
    subtotal: Decimal
    discount_amount: Decimal
    discount_reason: Optional[str] = None
    taxable_value: Decimal
    tax_cgst: Decimal
    tax_sgst: Decimal
    tax_igst: Decimal
    round_off: Decimal
    grand_total: Decimal
    paid_amount: Decimal
    on_account_amount: Decimal
    balance_due: Decimal
    buyer_gstin: Optional[str] = None
    place_of_supply: Optional[str] = None
    is_interstate: bool
    estimate_id: Optional[uuid.UUID] = None
    status: BillStatus
    settled_at: Optional[datetime] = None
    void_reason: Optional[str] = None
    client_sale_id: Optional[str] = None
    notes: Optional[str] = None
    created_at: datetime
    lines: List[HardwareSaleLineRead] = []
    payments: List[HardwarePaymentRead] = []


class HardwarePaymentResult(BaseModel):
    payment: HardwarePaymentRead
    sale: HardwareSaleRead
    change_due: Decimal = Decimal("0.00")


class HardwareChargeToAccount(BaseModel):
    """Put part (`amount`) or all (left out) of what the sale still owes on the customer's account."""
    amount: Optional[PositiveMoney] = None
    approver_pin: Optional[Pin] = None


class HardwareReceiptRead(BaseModel):
    """A printed document as print rows and text (invoice, estimate, credit note)."""
    number: str
    paper_mm: int
    rows: List[PrintRowRead]
    text: str
    logo_data_url: Optional[str] = None


# --- accounts (H5) ----------------------------------------------------------------------------------------------------------

AccountMoney = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=2)]
SignedMoney = Annotated[Decimal, Field(ge=-9_999_999_999, le=9_999_999_999, max_digits=12, decimal_places=2)]
PositiveAccountMoney = Annotated[Decimal, Field(gt=0, max_digits=12, decimal_places=2)]


class HardwareAccountRead(ORM):
    customer_id: uuid.UUID
    customer: Optional[HardwareCustomerRead] = None
    price_tier: HardwarePriceTier
    credit_limit: Optional[Decimal] = None  # hidden from cashiers on the full list only
    balance: Decimal
    state_code: Optional[str] = None
    is_active: bool
    exists: bool = True  # false: the customer has no account yet (the values are the defaults)
    last_receipt_at: Optional[datetime] = None


class HardwareAccountUpsert(BaseModel):
    """Create the account or change it. Fields left out are not changed (or take the defaults on create)."""
    price_tier: Optional[HardwarePriceTier] = None
    credit_limit: Optional[AccountMoney] = None
    state_code: Optional[StateCode] = None
    is_active: Optional[bool] = None


class HardwareOpeningBalance(BaseModel):
    amount: SignedMoney  # positive: the customer already owes this; negative: an advance the shop holds
    note: Optional[str] = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def _non_zero(self) -> "HardwareOpeningBalance":
        if self.amount == 0:
            raise ValueError("amount must not be zero")
        return self


class HardwareAccountAdjust(BaseModel):
    amount: SignedMoney  # positive raises what the customer owes
    note: Reason

    @model_validator(mode="after")
    def _non_zero(self) -> "HardwareAccountAdjust":
        if self.amount == 0:
            raise ValueError("amount must not be zero")
        return self


class HardwareAccountReceiptCreate(BaseModel):
    branch_id: Optional[uuid.UUID] = None
    amount: PositiveAccountMoney
    payment_mode: HardwarePaymentMode
    reference_id: Optional[str] = Field(default=None, max_length=100)


class HardwareLedgerRead(ORM):
    id: uuid.UUID
    kind: HardwareLedgerKind
    amount: Decimal
    balance_after: Decimal
    sale_id: Optional[uuid.UUID] = None
    receipt_id: Optional[uuid.UUID] = None
    return_id: Optional[uuid.UUID] = None
    note: Optional[str] = None
    reference: Optional[str] = None  # sale or return number, or the receipt's mode and reference
    created_at: datetime


class HardwareReceiptResult(BaseModel):
    """Money received: the account after it, and the ledger entry it wrote."""
    account: HardwareAccountRead
    entry: HardwareLedgerRead


class HardwareStatement(BaseModel):
    customer: HardwareCustomerRead
    date_from: date
    date_to: date
    opening_balance: Decimal
    entries: List[HardwareLedgerRead]
    closing_balance: Decimal


class HardwareOutstandingRow(BaseModel):
    customer: HardwareCustomerRead
    balance: Decimal
    credit_limit: Decimal
    last_receipt_at: Optional[datetime] = None
    days_since_receipt: Optional[int] = None


class HardwareOutstanding(BaseModel):
    total: Decimal
    accounts: List[HardwareOutstandingRow]


# --- estimates (H6) ---------------------------------------------------------------------------------------------------------


class HardwareEstimateCreate(_CartIn):
    party_name: Optional[PartyName] = None
    party_phone: Optional[Phone] = None
    valid_days: Optional[int] = Field(default=None, ge=1, le=365)  # left out: the settings value


class HardwareEstimateConvert(BaseModel):
    client_sale_id: Optional[str] = Field(default=None, min_length=1, max_length=64)


class HardwareEstimateRead(ORM):
    id: uuid.UUID
    branch_id: uuid.UUID
    estimate_number: str
    business_date: date
    valid_until: date
    customer_id: Optional[uuid.UUID] = None
    customer: Optional[HardwareCustomerRead] = None
    party_name: Optional[str] = None
    party_phone: Optional[str] = None
    price_tier: HardwarePriceTier
    subtotal: Decimal
    discount_amount: Decimal
    discount_reason: Optional[str] = None
    taxable_value: Decimal
    tax_cgst: Decimal
    tax_sgst: Decimal
    tax_igst: Decimal
    round_off: Decimal
    grand_total: Decimal
    is_interstate: bool
    status: HardwareEstimateStatus
    converted_sale_id: Optional[uuid.UUID] = None
    notes: Optional[str] = None
    created_at: datetime
    lines: List[HardwareSaleLineRead] = []


# --- returns (H7) -----------------------------------------------------------------------------------------------------------


class HardwareReturnLineIn(BaseModel):
    """`quantity` of `unit` (any of the product's units; the unit sold when left out): 10 m back from a 1-coil line."""
    sale_line_id: uuid.UUID
    unit: Optional[HardwareUnit] = None
    quantity: LineQty
    restock: bool = True


class HardwareReturnCreate(BaseModel):
    sale_id: uuid.UUID
    lines: List[HardwareReturnLineIn] = Field(min_length=1, max_length=300)
    reason: Reason
    refund_mode: HardwareRefundMode  # a sale with anything on account is always credited to the account
    client_return_id: Optional[str] = Field(default=None, min_length=1, max_length=64)


class HardwareReturnLineRead(ORM):
    id: uuid.UUID
    sale_line_id: uuid.UUID
    unit: HardwareUnit
    quantity: QuantityOut
    base_quantity: QuantityOut
    amount: Decimal
    taxable_value: Decimal
    cgst: Decimal
    sgst: Decimal
    igst: Decimal
    restock: bool


class HardwareReturnRead(ORM):
    id: uuid.UUID
    branch_id: uuid.UUID
    return_number: str
    sale_id: uuid.UUID
    business_date: date
    reason: str
    refund_mode: HardwareRefundMode
    total_amount: Decimal
    taxable_value: Decimal
    tax_cgst: Decimal
    tax_sgst: Decimal
    tax_igst: Decimal
    created_at: datetime
    lines: List[HardwareReturnLineRead] = []


# --- reports (H7) -----------------------------------------------------------------------------------------------------------


class HwReportSales(BaseModel):
    count: int
    subtotal: Decimal
    discount_amount: Decimal
    taxable_value: Decimal
    tax_cgst: Decimal
    tax_sgst: Decimal
    tax_igst: Decimal
    round_off: Decimal
    grand_total: Decimal


class HwReportTaxRate(BaseModel):
    rate: Decimal
    taxable_value: Decimal
    tax: Decimal


class HwReportMode(BaseModel):
    mode: str
    count: int
    amount: Decimal


class HwReportReturns(BaseModel):
    count: int
    total: Decimal
    cash_total: Decimal
    account_total: Decimal


class HwReportProduct(BaseModel):
    name: str
    size_spec: Optional[str] = None
    base_unit: Optional[str] = None
    quantity: QuantityOut
    value: Decimal


class HardwareDayReport(BaseModel):
    branch_id: uuid.UUID
    date: date
    sales: HwReportSales
    tax_by_rate: List[HwReportTaxRate]
    payments: List[HwReportMode]
    charged_to_account: Decimal
    received_on_accounts: List[HwReportMode]
    returns: HwReportReturns
    net_cash: Decimal
    estimates_created: int
    top_products: List[HwReportProduct]


class HardwareProductSales(BaseModel):
    branch_id: uuid.UUID
    date_from: date
    date_to: date
    value: Decimal
    products: List[HwReportProduct]
