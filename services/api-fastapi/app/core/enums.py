"""Domain status vocabularies shared by models (CHECK constraints), schemas and services."""

from enum import StrEnum
from typing import Dict, Set


class OrgStatus(StrEnum):
    TRIAL = "trial"
    ACTIVE = "active"
    PAST_DUE = "past_due"
    SUSPENDED = "suspended"
    CANCELLED = "cancelled"


class PlatformRole(StrEnum):
    SUPER_ADMIN = "super_admin"
    BILLING = "billing"
    SUPPORT = "support"
    READ_ONLY = "read_only"


class AlertSeverity(StrEnum):
    INFO = "info"
    WARNING = "warning"
    CRITICAL = "critical"


class ApprovalStatus(StrEnum):
    PENDING = "pending"
    EXECUTED = "executed"
    REJECTED = "rejected"
    CANCELLED = "cancelled"
    EXPIRED = "expired"
    FAILED = "failed"


class SubscriptionStatus(StrEnum):
    TRIALING = "trialing"
    ACTIVE = "active"
    PAST_DUE = "past_due"
    PAUSED = "paused"
    CANCELLED = "cancelled"
    EXPIRED = "expired"


class InvoiceKind(StrEnum):
    RENEWAL = "renewal"  # next period; paying it extends the subscription
    ACTIVATION = "activation"  # first or restarted paid period (already in effect when issued)
    PLAN_CHANGE = "plan_change"  # prorated amount for a mid-period plan/term change (already in effect)
    MANUAL = "manual"


class InvoiceStatus(StrEnum):
    OPEN = "open"
    PAID = "paid"
    VOID = "void"


class PaymentMethod(StrEnum):
    BANK_TRANSFER = "bank_transfer"
    UPI = "upi"
    CARD_OFFLINE = "card_offline"
    CASH = "cash"
    CHEQUE = "cheque"
    OTHER = "other"


class BillingTerm(StrEnum):
    MONTHLY = "monthly"
    YEARLY = "yearly"


class OrderStatus(StrEnum):
    ACTIVE = "active"
    BILLED = "billed"
    COMPLETED = "completed"
    CANCELLED = "cancelled"


class OrderType(StrEnum):
    DINE_IN = "dine_in"
    TAKEAWAY = "takeaway"
    DELIVERY = "delivery"
    COUNTER_SALE = "counter_sale"  # a quick sale at the counter (cafés, shops): no table, billed straight away


class BusinessCategory(StrEnum):
    """What kind of shop a subscriber is. It presets which workflow steps the apps show (see app.core.business)."""
    RESTAURANT = "restaurant"
    CAFE = "cafe"  # café, QSR, bakery
    GROCERY = "grocery"  # grocery, kirana
    RETAIL = "retail"  # general retail
    APPAREL = "apparel"  # dress, garment and footwear shops: their own module (app.modules.apparel)
    HARDWARE = "hardware"  # hardware and electrical shops: their own module (app.modules.hardware)


class ApparelTaxMode(StrEnum):
    """How a dress shop product's GST rate is chosen."""
    SLAB = "slab"  # by the price of the piece (the module's settings)
    FIXED = "fixed"  # its own rate (belts, bags, accessories)


class ApparelMovementKind(StrEnum):
    """Why a dress shop variant's stock changed. Every change is one row in the module's stock ledger."""
    PURCHASE = "purchase"
    SALE = "sale"
    SALE_VOID = "sale_void"  # a voided sale puts its pieces back
    RETURN = "return"  # goods returned and put back on the shelf
    ADJUSTMENT = "adjustment"
    COUNT = "count"


class ApparelPaymentMode(StrEnum):
    """How a dress shop sale is paid. `credit_note` is store credit from an earlier return."""
    CASH = "cash"
    CARD = "card"
    UPI = "upi"
    CREDIT_NOTE = "credit_note"


class ApparelRefundMode(StrEnum):
    """What the customer gets for returned goods."""
    CASH = "cash"
    STORE_CREDIT = "store_credit"


class StoreCreditStatus(StrEnum):
    OPEN = "open"
    USED = "used"
    CANCELLED = "cancelled"


class HardwareUnit(StrEnum):
    """A unit a hardware shop product is counted, bought or sold in. Stock is always kept in the product's base unit."""
    PCS = "pcs"
    BOX = "box"
    PKT = "pkt"
    DOZEN = "dozen"
    SET = "set"
    PAIR = "pair"
    BAG = "bag"
    BUNDLE = "bundle"
    ROLL = "roll"
    COIL = "coil"
    KG = "kg"
    G = "g"
    M = "m"
    FT = "ft"
    SQFT = "sqft"
    L = "l"
    ML = "ml"


# Units that are measured rather than counted: a product in one of these may be sold in fractions by default.
HARDWARE_MEASURED_UNITS = frozenset({HardwareUnit.KG, HardwareUnit.G, HardwareUnit.M, HardwareUnit.FT, HardwareUnit.SQFT,
                                     HardwareUnit.L, HardwareUnit.ML})


class HardwareMovementKind(StrEnum):
    """Why a hardware product's stock changed. Every change is one row in the module's stock ledger, in the base unit."""
    PURCHASE = "purchase"
    SALE = "sale"
    SALE_VOID = "sale_void"  # a voided sale puts its goods back
    RETURN = "return"  # goods returned and put back on the shelf
    ADJUSTMENT = "adjustment"
    COUNT = "count"


class HardwarePriceTier(StrEnum):
    """Which price list a hardware sale is priced at."""
    RETAIL = "retail"
    WHOLESALE = "wholesale"


class HardwarePaymentMode(StrEnum):
    """How a hardware sale is paid, or money is received against an account. Cheque and bank transfer are keyed in by hand."""
    CASH = "cash"
    CARD = "card"
    UPI = "upi"
    CHEQUE = "cheque"
    BANK_TRANSFER = "bank_transfer"


class HardwareRefundMode(StrEnum):
    """What a hardware customer gets for returned goods. There is no store credit: an account is credited instead."""
    CASH = "cash"
    ACCOUNT = "account"


class HardwareLedgerKind(StrEnum):
    """Why a hardware customer's account balance changed."""
    OPENING = "opening"
    SALE = "sale"  # part of a sale charged to the account
    RECEIPT = "receipt"  # money received
    RETURN = "return"  # goods returned, credited to the account
    ADJUSTMENT = "adjustment"


class HardwareEstimateStatus(StrEnum):
    OPEN = "open"
    CONVERTED = "converted"
    CANCELLED = "cancelled"


class ItemUnit(StrEnum):
    """The unit an item is priced and sold in. Quantities are decimals (3 places), so 0.750 kg is a normal quantity."""
    PIECE = "pcs"
    KG = "kg"
    G = "g"
    LITRE = "l"
    ML = "ml"


class StockMovementKind(StrEnum):
    """Why an item's stock changed. Every change is one row in the stock ledger."""
    PURCHASE = "purchase"  # stock received from a supplier
    SALE = "sale"  # sold on a paid bill
    ADJUSTMENT = "adjustment"  # added or removed by hand (damage, expiry, theft, a correction)
    COUNT = "count"  # a physical count replaced the quantity on record


class OrderItemStatus(StrEnum):
    ORDERED = "ordered"
    FIRED = "fired"
    PREPARING = "preparing"
    READY = "ready"
    SERVED = "served"
    CANCELLED = "cancelled"


class KOTStatus(StrEnum):
    QUEUED = "queued"
    PREPARING = "preparing"
    READY = "ready"
    SERVED = "served"
    VOIDED = "voided"


class Fulfilment(StrEnum):
    """How a kitchen ticket reaches the kitchen: on the kitchen screen, or as a printed slip carried by staff."""
    SCREEN = "screen"
    SLIP = "slip"


class Station(StrEnum):
    KITCHEN = "kitchen"
    GRILL = "grill"
    DESSERT = "dessert"


class TableStatus(StrEnum):
    VACANT = "vacant"
    OCCUPIED = "occupied"
    BILLED = "billed"
    RESERVED = "reserved"


class BillStatus(StrEnum):
    UNPAID = "unpaid"
    PARTIALLY_PAID = "partially_paid"
    PAID = "paid"
    VOIDED = "voided"
    REFUNDED = "refunded"


class PaymentMode(StrEnum):
    CASH = "cash"
    CARD = "card"
    UPI = "upi"


class PaymentStatus(StrEnum):
    PENDING = "pending"  # a card/UPI terminal was asked to charge; the result is not known yet
    SUCCESS = "success"
    FAILED = "failed"
    REVERSED = "reversed"  # a terminal payment voided the same day; no longer counts towards the bill


class Role(StrEnum):
    OWNER = "owner"
    MANAGER = "manager"
    CAPTAIN = "captain"
    WAITER = "waiter"
    CASHIER = "cashier"
    KITCHEN = "kitchen"


class OfflineSaleStatus(StrEnum):
    STORED = "stored"  # an order, bill and payment exist
    REVIEW = "review"  # kept as sent; it could not become a bill


class ShiftStatus(StrEnum):
    OPEN = "open"
    CLOSED = "closed"


class AuditAction(StrEnum):
    KOT_VOID = "kot_void"
    ORDER_CANCEL = "order_cancel"
    ORDER_ITEM_CANCEL = "order_item_cancel"
    BILL_VOID = "bill_void"
    HIGH_DISCOUNT = "high_discount"
    TABLE_TRANSFER = "table_transfer"
    TABLE_MERGE = "table_merge"
    LOGIN_LOCKOUT = "login_lockout"
    CASH_VARIANCE = "cash_variance"
    KOT_REPRINT = "kot_reprint"  # a kitchen slip was printed again
    PAYMENT_REVERSE = "payment_reverse"  # a card/UPI terminal payment was voided
    BILL_REFUND = "bill_refund"  # money was given back on a paid restaurant bill (credit note)
    SALE_RETURN = "sale_return"  # goods came back against a shop sale (credit note)
    PRICE_OVERRIDE = "price_override"  # a shop sale line was priced below what the cashier may give alone
    CREDIT_LIMIT_OVERRIDE = "credit_limit_override"  # a sale was charged to an account beyond its credit limit
    PASSWORD_RESET = "password_reset"  # an owner or manager gave a staff member a temporary password


class VoidRequestStatus(StrEnum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"


class Topic(StrEnum):
    APPROVALS = "approvals"
    ORDERS = "orders"
    KOTS = "kots"
    TABLES = "tables"
    BILLING = "billing"
    CATALOG = "catalog"
    ENTITLEMENTS = "entitlements"  # subscription / module changes; every signed-in user of a branch may listen


ROLE_RANK: Dict[Role, int] = {
    Role.OWNER: 50,
    Role.MANAGER: 40,
    Role.CASHIER: 30,
    Role.CAPTAIN: 20,
    Role.WAITER: 10,
    Role.KITCHEN: 10,
}

MANAGER_ROLES: Set[Role] = {Role.OWNER, Role.MANAGER}

KOT_TRANSITIONS: Dict[KOTStatus, Set[KOTStatus]] = {
    KOTStatus.QUEUED: {KOTStatus.PREPARING, KOTStatus.VOIDED},
    KOTStatus.PREPARING: {KOTStatus.READY, KOTStatus.VOIDED},
    KOTStatus.READY: {KOTStatus.SERVED},
    KOTStatus.SERVED: set(),
    KOTStatus.VOIDED: set(),
}

# A printed slip has no kitchen stages: floor staff take it straight from queued to served.
SLIP_KOT_TRANSITIONS: Dict[KOTStatus, Set[KOTStatus]] = {
    KOTStatus.QUEUED: {KOTStatus.SERVED, KOTStatus.VOIDED},
    KOTStatus.PREPARING: {KOTStatus.SERVED, KOTStatus.VOIDED},
    KOTStatus.READY: {KOTStatus.SERVED, KOTStatus.VOIDED},
    KOTStatus.SERVED: set(),
    KOTStatus.VOIDED: set(),
}

KOT_TO_ORDER_ITEM_STATUS: Dict[KOTStatus, OrderItemStatus] = {
    KOTStatus.PREPARING: OrderItemStatus.PREPARING,
    KOTStatus.READY: OrderItemStatus.READY,
    KOTStatus.SERVED: OrderItemStatus.SERVED,
    KOTStatus.VOIDED: OrderItemStatus.CANCELLED,
}
