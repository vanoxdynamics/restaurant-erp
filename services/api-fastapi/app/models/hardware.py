"""
The hardware shop module's tables (`hardware_*`). Plan: docs/retail-modules/02-hardware.md.

A *product* is one sellable thing at one size ("PVC Elbow 1/2 inch"); there are no variants. Stock is counted and priced in
the product's *base unit* (metre, piece); *alternate units* (coil = 90 m, box = 100 pcs) are other ways to sell or buy it.
Prices per base unit carry 4 decimals because a base unit can be small (a screw out of a box of 1,000). Every table carries its
own tenant column (organization or branch) for row-level security.
"""

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.enums import (
    BillStatus,
    HardwareEstimateStatus,
    HardwareLedgerKind,
    HardwareMovementKind,
    HardwarePaymentMode,
    HardwarePriceTier,
    HardwareRefundMode,
    HardwareUnit,
)
from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin, enum_check
from app.models.payment_columns import PaymentColumns

if TYPE_CHECKING:
    from app.models.customers import Customer

PRICE = Numeric(12, 4)  # money per base unit
MONEY = Numeric(10, 2)
BIG_MONEY = Numeric(12, 2)  # balances and totals that can grow large
QUANTITY = Numeric(14, 3)  # in the product's base unit


class HardwareSettings(Base, TimestampMixin):
    """One row per organization, made with the defaults on first read."""
    __tablename__ = "hardware_settings"
    __table_args__ = (
        CheckConstraint("default_tax_rate >= 0 AND default_tax_rate <= 40", name="ck_hardware_settings_default_tax_rate"),
        CheckConstraint("estimate_valid_days >= 1 AND estimate_valid_days <= 365", name="ck_hardware_settings_estimate_days"),
        CheckConstraint("state_code IS NULL OR state_code ~ '^[0-9]{2}$'", name="ck_hardware_settings_state_code"),
    )

    organization_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id"), primary_key=True)
    prices_include_tax: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", nullable=False)
    round_to_rupee: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", nullable=False)
    default_tax_rate: Mapped[Decimal] = mapped_column(Numeric(5, 2), default=Decimal("18.00"), server_default="18.00",
                                                      nullable=False)
    estimate_valid_days: Mapped[int] = mapped_column(Integer, default=15, server_default="15", nullable=False)
    # The shop's GST state code, used when a branch has no GSTIN of its own.
    state_code: Mapped[Optional[str]] = mapped_column(String(2), nullable=True)


class HardwareCategory(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "hardware_categories"
    __table_args__ = (Index("uq_hardware_categories_org_name", "organization_id", func.lower(text("name")), unique=True),)

    organization_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", nullable=False)


class HardwareProduct(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """One sellable thing at one size. Soft-deleted only (`is_active`), because sale history points at it."""
    __tablename__ = "hardware_products"
    __table_args__ = (
        Index("uq_hardware_products_org_sku", "organization_id", "sku", unique=True, postgresql_where=text("sku IS NOT NULL")),
        Index("uq_hardware_products_org_barcode", "organization_id", "barcode", unique=True,
              postgresql_where=text("barcode IS NOT NULL")),
        Index("ix_hardware_products_org_name", "organization_id", "name"),
        enum_check("hardware_products", "base_unit", HardwareUnit),
        CheckConstraint("tax_rate >= 0 AND tax_rate <= 40", name="ck_hardware_products_tax_rate"),
        CheckConstraint("hsn_code IS NULL OR hsn_code ~ '^[0-9]{4,8}$'", name="ck_hardware_products_hsn_code"),
        CheckConstraint("price >= 0 AND (wholesale_price IS NULL OR wholesale_price >= 0) "
                        "AND (min_price IS NULL OR min_price >= 0) AND (mrp IS NULL OR mrp >= 0)",
                        name="ck_hardware_products_prices"),
    )

    organization_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id"), nullable=False, index=True)
    category_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("hardware_categories.id"), nullable=False,
                                                   index=True)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    brand: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    size_spec: Mapped[Optional[str]] = mapped_column(String(60), nullable=True)  # "1/2 inch", "2.5 sq mm", "6A"
    sku: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    barcode: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)  # scanning it sells one base unit
    hsn_code: Mapped[Optional[str]] = mapped_column(String(8), nullable=True)
    tax_rate: Mapped[Decimal] = mapped_column(Numeric(5, 2), nullable=False)
    base_unit: Mapped[str] = mapped_column(String(10), nullable=False)
    allow_fraction: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)
    price: Mapped[Decimal] = mapped_column(PRICE, nullable=False)  # retail, per base unit
    wholesale_price: Mapped[Optional[Decimal]] = mapped_column(PRICE, nullable=True)  # null: wholesale buyers pay retail
    min_price: Mapped[Optional[Decimal]] = mapped_column(PRICE, nullable=True)  # selling below it needs a manager
    mrp: Mapped[Optional[Decimal]] = mapped_column(PRICE, nullable=True)  # tax included; a line may not exceed it
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", nullable=False)

    units: Mapped[List["HardwareProductUnit"]] = relationship(
        "HardwareProductUnit", back_populates="product", lazy="raise", cascade="all, delete-orphan",
        order_by="(HardwareProductUnit.factor, HardwareProductUnit.unit)",
    )


class HardwareProductUnit(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """
    Another unit a product is sold or bought in: `factor` base units make one of it. Its prices are per this unit; a null price
    is worked out from the product's base-unit price (docs section 3.2).
    """
    __tablename__ = "hardware_product_units"
    __table_args__ = (
        UniqueConstraint("product_id", "unit", name="uq_hardware_product_units_product_unit"),
        Index("uq_hardware_product_units_org_barcode", "organization_id", "barcode", unique=True,
              postgresql_where=text("barcode IS NOT NULL")),
        enum_check("hardware_product_units", "unit", HardwareUnit),
        CheckConstraint("factor > 0", name="ck_hardware_product_units_factor"),
        CheckConstraint("(price IS NULL OR price >= 0) AND (wholesale_price IS NULL OR wholesale_price >= 0) "
                        "AND (min_price IS NULL OR min_price >= 0)", name="ck_hardware_product_units_prices"),
    )

    organization_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id"), nullable=False, index=True)
    product_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("hardware_products.id", ondelete="CASCADE"), nullable=False, index=True)
    unit: Mapped[str] = mapped_column(String(10), nullable=False)
    factor: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False)
    price: Mapped[Optional[Decimal]] = mapped_column(MONEY, nullable=True)
    wholesale_price: Mapped[Optional[Decimal]] = mapped_column(MONEY, nullable=True)
    min_price: Mapped[Optional[Decimal]] = mapped_column(MONEY, nullable=True)
    barcode: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)  # scanning it sells one of this unit

    product: Mapped[HardwareProduct] = relationship("HardwareProduct", back_populates="units", lazy="raise")


class HardwareStock(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """Base units of a product in a branch. A missing row means none; the quantity may go below zero (the shelf is the truth)."""
    __tablename__ = "hardware_stock"
    __table_args__ = (
        UniqueConstraint("branch_id", "product_id", name="uq_hardware_stock_branch_product"),
        CheckConstraint("low_stock_level IS NULL OR low_stock_level >= 0", name="ck_hardware_stock_low_stock_level"),
        CheckConstraint("cost_price IS NULL OR cost_price >= 0", name="ck_hardware_stock_cost_price"),
    )

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False, index=True)
    product_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("hardware_products.id"), nullable=False, index=True)
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, default=Decimal("0"), server_default="0", nullable=False)
    low_stock_level: Mapped[Optional[Decimal]] = mapped_column(QUANTITY, nullable=True)  # at or below this the product is low
    cost_price: Mapped[Optional[Decimal]] = mapped_column(PRICE, nullable=True)  # per base unit, from the last delivery


class HardwarePurchase(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """Goods received in one delivery. Its lines are the ledger rows that point at it."""
    __tablename__ = "hardware_purchases"
    __table_args__ = (CheckConstraint("total_cost >= 0", name="ck_hardware_purchases_total_cost"),)

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False, index=True)
    supplier_name: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    invoice_number: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    received_on: Mapped[date] = mapped_column(Date, nullable=False)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    total_cost: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=Decimal("0.00"), server_default="0", nullable=False)
    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("staff_users.id"), nullable=True)


class HardwareStockMovement(Base, UUIDPrimaryKeyMixin):
    """
    The stock ledger: one row per change, never edited, always in the base unit. A mistake is corrected by another row.
    A purchase row also remembers what was typed (`entered_*`: 2 coils at 3,000.00) so the delivery reads back as received.
    """
    __tablename__ = "hardware_stock_movements"
    __table_args__ = (
        enum_check("hardware_stock_movements", "kind", HardwareMovementKind),
        CheckConstraint("quantity <> 0", name="ck_hardware_stock_movements_quantity"),
        CheckConstraint("unit_cost IS NULL OR unit_cost >= 0", name="ck_hardware_stock_movements_unit_cost"),
        Index("ix_hardware_stock_movements_branch_product_created", "branch_id", "product_id", "created_at"),
    )

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False)
    product_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("hardware_products.id"), nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)  # base unit, signed: + in, - out
    balance_after: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    unit_cost: Mapped[Optional[Decimal]] = mapped_column(PRICE, nullable=True)  # per base unit
    entered_unit: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    entered_quantity: Mapped[Optional[Decimal]] = mapped_column(QUANTITY, nullable=True)
    entered_unit_cost: Mapped[Optional[Decimal]] = mapped_column(PRICE, nullable=True)  # per entered unit
    reason: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    purchase_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("hardware_purchases.id"), nullable=True, index=True)
    sale_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("hardware_sales.id"), nullable=True, index=True)
    return_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("hardware_returns.id"), nullable=True, index=True)
    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("staff_users.id"), nullable=True)
    # The moment the row is written (not the transaction's start), so the ledger's time order is the order stock changed in.
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=text("clock_timestamp()"), nullable=False)


# --- customer accounts (khata) -----------------------------------------------------------------------------------------------


class HardwareAccount(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """
    A customer's credit record: price tier, credit limit and what they owe. Every change to `balance` writes exactly one
    ledger entry in the same transaction, with this row locked.
    """
    __tablename__ = "hardware_accounts"
    __table_args__ = (
        UniqueConstraint("customer_id", name="uq_hardware_accounts_customer"),
        enum_check("hardware_accounts", "price_tier", HardwarePriceTier),
        CheckConstraint("credit_limit >= 0", name="ck_hardware_accounts_credit_limit"),
        CheckConstraint("state_code IS NULL OR state_code ~ '^[0-9]{2}$'", name="ck_hardware_accounts_state_code"),
    )

    organization_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id"), nullable=False, index=True)
    customer_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("customers.id"), nullable=False)
    price_tier: Mapped[str] = mapped_column(String(10), default=HardwarePriceTier.RETAIL.value, server_default="retail",
                                            nullable=False)
    credit_limit: Mapped[Decimal] = mapped_column(BIG_MONEY, default=Decimal("0.00"), server_default="0", nullable=False)
    balance: Mapped[Decimal] = mapped_column(BIG_MONEY, default=Decimal("0.00"), server_default="0", nullable=False)
    state_code: Mapped[Optional[str]] = mapped_column(String(2), nullable=True)  # place of supply without a GSTIN
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", nullable=False)

    customer: Mapped["Customer"] = relationship("Customer", lazy="selectin", viewonly=True)


class HardwareLedgerEntry(Base, UUIDPrimaryKeyMixin):
    """One change to an account's balance, never edited. `amount` is signed: positive increases what the customer owes."""
    __tablename__ = "hardware_ledger_entries"
    __table_args__ = (
        enum_check("hardware_ledger_entries", "kind", HardwareLedgerKind),
        CheckConstraint("amount <> 0", name="ck_hardware_ledger_entries_amount"),
        Index("ix_hardware_ledger_entries_customer_created", "customer_id", "created_at"),
    )

    organization_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id"), nullable=False, index=True)
    customer_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("customers.id"), nullable=False)
    branch_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=True)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    amount: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    balance_after: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    sale_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("hardware_sales.id"), nullable=True)
    receipt_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("hardware_account_receipts.id"), nullable=True)
    return_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("hardware_returns.id"), nullable=True)
    note: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("staff_users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=text("clock_timestamp()"), nullable=False)


class HardwareAccountReceipt(Base, UUIDPrimaryKeyMixin):
    """Money received against an account, not tied to any sale. Never edited; a mistake is corrected by an adjustment."""
    __tablename__ = "hardware_account_receipts"
    __table_args__ = (
        enum_check("hardware_account_receipts", "payment_mode", HardwarePaymentMode),
        CheckConstraint("amount > 0", name="ck_hardware_account_receipts_amount"),
        Index("uq_hardware_account_receipts_customer_idempotency", "customer_id", "idempotency_key", unique=True,
              postgresql_where=text("idempotency_key IS NOT NULL")),
    )

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False, index=True)
    customer_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("customers.id"), nullable=False, index=True)
    amount: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    payment_mode: Mapped[str] = mapped_column(String(30), nullable=False)
    reference_id: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    shift_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("shifts.id"), nullable=True, index=True)
    idempotency_key: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("staff_users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=text("clock_timestamp()"), nullable=False)


# --- sales ---------------------------------------------------------------------------------------------------------------------


class HardwareSale(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """A hardware invoice, made complete with its number in one request. Its goods leave stock at once."""
    __tablename__ = "hardware_sales"
    __table_args__ = (
        UniqueConstraint("branch_id", "sale_number", name="uq_hardware_sales_branch_number"),
        Index("uq_hardware_sales_branch_client_sale", "branch_id", "client_sale_id", unique=True,
              postgresql_where=text("client_sale_id IS NOT NULL")),
        enum_check("hardware_sales", "status", BillStatus),
        enum_check("hardware_sales", "price_tier", HardwarePriceTier),
        CheckConstraint("grand_total >= 0 AND paid_amount >= 0 AND on_account_amount >= 0", name="ck_hardware_sales_amounts"),
    )

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False, index=True)
    sale_number: Mapped[str] = mapped_column(String(50), nullable=False)
    business_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    customer_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("customers.id"), nullable=True, index=True)
    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("staff_users.id"), nullable=True)
    price_tier: Mapped[str] = mapped_column(String(10), default=HardwarePriceTier.RETAIL.value, nullable=False)
    subtotal: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    discount_amount: Mapped[Decimal] = mapped_column(BIG_MONEY, default=Decimal("0.00"), nullable=False)
    discount_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    discount_approved_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("staff_users.id"), nullable=True)
    taxable_value: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    tax_cgst: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    tax_sgst: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    tax_igst: Mapped[Decimal] = mapped_column(BIG_MONEY, default=Decimal("0.00"), nullable=False)
    round_off: Mapped[Decimal] = mapped_column(MONEY, default=Decimal("0.00"), nullable=False)
    grand_total: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    paid_amount: Mapped[Decimal] = mapped_column(BIG_MONEY, default=Decimal("0.00"), nullable=False)
    on_account_amount: Mapped[Decimal] = mapped_column(BIG_MONEY, default=Decimal("0.00"), server_default="0", nullable=False)
    buyer_gstin: Mapped[Optional[str]] = mapped_column(String(15), nullable=True)
    place_of_supply: Mapped[Optional[str]] = mapped_column(String(2), nullable=True)
    is_interstate: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)
    estimate_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("hardware_estimates.id", use_alter=True, name="fk_hardware_sales_estimate_id"),
        nullable=True)
    status: Mapped[str] = mapped_column(String(30), default=BillStatus.UNPAID.value, nullable=False)
    settled_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    voided_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("staff_users.id"), nullable=True)
    void_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    client_sale_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    lines: Mapped[List["HardwareSaleLine"]] = relationship(
        "HardwareSaleLine", back_populates="sale", cascade="all, delete-orphan", order_by="HardwareSaleLine.created_at",
        lazy="raise")
    payments: Mapped[List["HardwarePayment"]] = relationship(
        "HardwarePayment", back_populates="sale", order_by="HardwarePayment.created_at", lazy="raise")
    customer: Mapped[Optional["Customer"]] = relationship("Customer", lazy="selectin", viewonly=True)

    @property
    def balance_due(self) -> Decimal:
        return max(self.grand_total - self.paid_amount - self.on_account_amount, Decimal("0.00"))


class HardwareSaleLine(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """One product in one unit. `quantity` is in the unit sold; `base_quantity` is what left stock."""
    __tablename__ = "hardware_sale_lines"
    __table_args__ = (
        CheckConstraint("quantity > 0 AND base_quantity > 0", name="ck_hardware_sale_lines_quantity"),
        CheckConstraint("returned_base_quantity >= 0 AND returned_base_quantity <= base_quantity",
                        name="ck_hardware_sale_lines_returned"),
    )

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False, index=True)
    sale_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("hardware_sales.id", ondelete="CASCADE"), nullable=False, index=True)
    product_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("hardware_products.id"), nullable=False, index=True)
    name_snapshot: Mapped[str] = mapped_column(String(150), nullable=False)
    size_spec_snapshot: Mapped[Optional[str]] = mapped_column(String(60), nullable=True)
    hsn_snapshot: Mapped[Optional[str]] = mapped_column(String(8), nullable=True)
    unit: Mapped[str] = mapped_column(String(10), nullable=False)
    unit_factor: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    base_quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(MONEY, nullable=False)  # per unit sold
    line_discount: Mapped[Decimal] = mapped_column(MONEY, default=Decimal("0.00"), nullable=False)
    discount: Mapped[Decimal] = mapped_column(MONEY, default=Decimal("0.00"), nullable=False)  # incl. bill discount share
    tax_rate: Mapped[Decimal] = mapped_column(Numeric(5, 2), nullable=False)
    taxable_value: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    cgst: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    sgst: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    igst: Mapped[Decimal] = mapped_column(MONEY, default=Decimal("0.00"), nullable=False)
    line_total: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    returned_base_quantity: Mapped[Decimal] = mapped_column(QUANTITY, default=Decimal("0"), server_default="0", nullable=False)

    sale: Mapped[HardwareSale] = relationship("HardwareSale", back_populates="lines", lazy="raise")


class HardwarePayment(Base, UUIDPrimaryKeyMixin, TimestampMixin, PaymentColumns):
    """A tender on a sale. Money received against an account is a `HardwareAccountReceipt` instead."""
    __tablename__ = "hardware_payments"
    __table_args__ = (
        enum_check("hardware_payments", "payment_mode", HardwarePaymentMode),
        CheckConstraint("amount > 0", name="ck_hardware_payments_amount"),
        Index("uq_hardware_payments_sale_idempotency", "sale_id", "idempotency_key", unique=True,
              postgresql_where=text("idempotency_key IS NOT NULL")),
    )

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False, index=True)
    sale_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("hardware_sales.id"), nullable=False, index=True)

    sale: Mapped[HardwareSale] = relationship("HardwareSale", back_populates="payments", lazy="raise")


# --- estimates -----------------------------------------------------------------------------------------------------------------


class HardwareEstimate(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """A quotation. It moves no stock and takes no invoice number; converting it makes a sale at its own prices."""
    __tablename__ = "hardware_estimates"
    __table_args__ = (
        UniqueConstraint("branch_id", "estimate_number", name="uq_hardware_estimates_branch_number"),
        enum_check("hardware_estimates", "status", HardwareEstimateStatus),
        enum_check("hardware_estimates", "price_tier", HardwarePriceTier),
    )

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False, index=True)
    estimate_number: Mapped[str] = mapped_column(String(50), nullable=False)
    business_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    valid_until: Mapped[date] = mapped_column(Date, nullable=False)  # printed only, not enforced
    customer_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("customers.id"), nullable=True, index=True)
    party_name: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    party_phone: Mapped[Optional[str]] = mapped_column(String(15), nullable=True)
    price_tier: Mapped[str] = mapped_column(String(10), default=HardwarePriceTier.RETAIL.value, nullable=False)
    subtotal: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    discount_amount: Mapped[Decimal] = mapped_column(BIG_MONEY, default=Decimal("0.00"), nullable=False)
    discount_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    taxable_value: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    tax_cgst: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    tax_sgst: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    tax_igst: Mapped[Decimal] = mapped_column(BIG_MONEY, default=Decimal("0.00"), nullable=False)
    round_off: Mapped[Decimal] = mapped_column(MONEY, default=Decimal("0.00"), nullable=False)
    grand_total: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    is_interstate: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)
    status: Mapped[str] = mapped_column(String(20), default=HardwareEstimateStatus.OPEN.value, nullable=False)
    converted_sale_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("hardware_sales.id"), nullable=True)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("staff_users.id"), nullable=True)

    lines: Mapped[List["HardwareEstimateLine"]] = relationship(
        "HardwareEstimateLine", back_populates="estimate", cascade="all, delete-orphan",
        order_by="HardwareEstimateLine.created_at", lazy="raise")
    customer: Mapped[Optional["Customer"]] = relationship("Customer", lazy="selectin", viewonly=True)


class HardwareEstimateLine(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    __tablename__ = "hardware_estimate_lines"
    __table_args__ = (CheckConstraint("quantity > 0 AND base_quantity > 0", name="ck_hardware_estimate_lines_quantity"),)

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False, index=True)
    estimate_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("hardware_estimates.id", ondelete="CASCADE"), nullable=False, index=True)
    product_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("hardware_products.id"), nullable=False, index=True)
    name_snapshot: Mapped[str] = mapped_column(String(150), nullable=False)
    size_spec_snapshot: Mapped[Optional[str]] = mapped_column(String(60), nullable=True)
    hsn_snapshot: Mapped[Optional[str]] = mapped_column(String(8), nullable=True)
    unit: Mapped[str] = mapped_column(String(10), nullable=False)
    unit_factor: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    base_quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    line_discount: Mapped[Decimal] = mapped_column(MONEY, default=Decimal("0.00"), nullable=False)
    discount: Mapped[Decimal] = mapped_column(MONEY, default=Decimal("0.00"), nullable=False)
    tax_rate: Mapped[Decimal] = mapped_column(Numeric(5, 2), nullable=False)
    taxable_value: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    cgst: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    sgst: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    igst: Mapped[Decimal] = mapped_column(MONEY, default=Decimal("0.00"), nullable=False)
    line_total: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)

    estimate: Mapped[HardwareEstimate] = relationship("HardwareEstimate", back_populates="lines", lazy="raise")


# --- returns -------------------------------------------------------------------------------------------------------------------


class HardwareReturn(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """Goods back against a paid sale: the credit note. Valued from the sale's stored lines, in base units."""
    __tablename__ = "hardware_returns"
    __table_args__ = (
        UniqueConstraint("branch_id", "return_number", name="uq_hardware_returns_branch_number"),
        Index("uq_hardware_returns_branch_client_return", "branch_id", "client_return_id", unique=True,
              postgresql_where=text("client_return_id IS NOT NULL")),
        enum_check("hardware_returns", "refund_mode", HardwareRefundMode),
        CheckConstraint("total_amount >= 0", name="ck_hardware_returns_total"),
    )

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False, index=True)
    return_number: Mapped[str] = mapped_column(String(50), nullable=False)
    sale_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("hardware_sales.id"), nullable=False, index=True)
    business_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    refund_mode: Mapped[str] = mapped_column(String(20), nullable=False)
    total_amount: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    taxable_value: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    tax_cgst: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    tax_sgst: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    tax_igst: Mapped[Decimal] = mapped_column(BIG_MONEY, default=Decimal("0.00"), nullable=False)
    created_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("staff_users.id"), nullable=True)
    shift_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("shifts.id"), nullable=True, index=True)
    client_return_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)

    lines: Mapped[List["HardwareReturnLine"]] = relationship(
        "HardwareReturnLine", back_populates="return_", cascade="all, delete-orphan", order_by="HardwareReturnLine.created_at",
        lazy="raise")


class HardwareReturnLine(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """What came back of one sale line, in any of the product's units, and the base units that makes."""
    __tablename__ = "hardware_return_lines"
    __table_args__ = (CheckConstraint("quantity > 0 AND base_quantity > 0", name="ck_hardware_return_lines_quantity"),)

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False, index=True)
    return_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("hardware_returns.id", ondelete="CASCADE"), nullable=False, index=True)
    sale_line_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("hardware_sale_lines.id"), nullable=False, index=True)
    unit: Mapped[str] = mapped_column(String(10), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    base_quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    amount: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    taxable_value: Mapped[Decimal] = mapped_column(BIG_MONEY, nullable=False)
    cgst: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    sgst: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    igst: Mapped[Decimal] = mapped_column(MONEY, default=Decimal("0.00"), nullable=False)
    restock: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", nullable=False)

    return_: Mapped[HardwareReturn] = relationship("HardwareReturn", back_populates="lines", lazy="raise")
