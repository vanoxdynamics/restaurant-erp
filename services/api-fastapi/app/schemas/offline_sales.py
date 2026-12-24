import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, List, Literal, Optional

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

from app.core.enums import OfflineSaleStatus, PaymentMode

Money = Annotated[Decimal, Field(ge=0, max_digits=10, decimal_places=2)]


class OfflinePackRead(BaseModel):
    """What a device needs to print a bill and a UPI QR without the server. The catalogue it already has from selling online."""
    business_name: str
    logo_data_url: Optional[str] = None
    branch_name: str
    branch_code: str
    address: Optional[str] = None
    phone: Optional[str] = None
    gstin: Optional[str] = None
    timezone: str
    upi_vpa: Optional[str] = None
    upi_payee_name: Optional[str] = None
    financial_year: str
    # The highest number of this device's series the server has seen this year: a device that lost its own count carries on after it.
    last_number: int


class OfflineSaleModifier(BaseModel):
    id: uuid.UUID
    name: str = Field(min_length=1, max_length=100)
    price: Money


class OfflineSaleLine(BaseModel):
    item_id: uuid.UUID
    variant_id: Optional[uuid.UUID] = None
    name: str = Field(min_length=1, max_length=150)
    variant_name: Optional[str] = Field(default=None, max_length=100)
    modifiers: List[OfflineSaleModifier] = Field(default_factory=list, max_length=30)
    unit: str = Field(default="pcs", max_length=10)
    hsn: Optional[str] = Field(default=None, max_length=8)
    quantity: Decimal = Field(gt=0, max_digits=10, decimal_places=3)
    unit_price: Money
    tax_rate: Decimal = Field(ge=0, le=100, max_digits=5, decimal_places=2)
    line_total: Money


class OfflineSalePayment(BaseModel):
    payment_mode: PaymentMode
    amount: Decimal = Field(gt=0, max_digits=10, decimal_places=2)
    reference_id: Optional[Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)]] = None


class OfflineSaleIn(BaseModel):
    """One sale as the device made and printed it."""
    client_sale_id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,64}$")
    bill_number: str = Field(min_length=1, max_length=50)
    sold_at: AwareDatetime
    cashier_id: Optional[uuid.UUID] = None
    lease: str = Field(max_length=4000)
    lines: List[OfflineSaleLine] = Field(min_length=1, max_length=300)
    subtotal: Money
    cgst: Money
    sgst: Money
    grand_total: Money
    payments: List[OfflineSalePayment] = Field(max_length=10)


class OfflineSalesIn(BaseModel):
    # Each sale is checked by itself: one the server cannot read must not hold back the others.
    sales: List[dict] = Field(min_length=1, max_length=50)


class OfflineSaleResult(BaseModel):
    """`stored` and `review` are both kept for good, so the device may forget the sale; `unreadable` was not kept."""
    client_sale_id: str
    result: Literal["stored", "review", "unreadable"]
    already_had: bool = False
    issues: List[str] = Field(default_factory=list)


class OfflineSaleRead(BaseModel):
    id: uuid.UUID
    branch_id: uuid.UUID
    device_id: uuid.UUID
    client_sale_id: str
    bill_number: str
    sold_at: datetime
    received_at: datetime = Field(validation_alias="created_at")
    grand_total: Decimal
    status: OfflineSaleStatus
    issues: List[str]
    payload: dict
    bill_id: Optional[uuid.UUID] = None
    resolved_at: Optional[datetime] = None
    resolution: Optional[str] = None
    model_config = ConfigDict(from_attributes=True)


class OfflineSaleResolve(BaseModel):
    note: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=500)]
