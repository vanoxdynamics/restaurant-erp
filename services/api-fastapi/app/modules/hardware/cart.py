"""
Pricing a hardware cart: the quantity, price and tax rules shared by sales and estimates. Plan: docs/retail-modules/02-hardware.md
sections 3.1 to 3.3.

`price_cart` loads the products, resolves every line's unit and base quantity, its price at the tier (or the cashier's own
price, checked against the MRP ceiling and the floor), and works out GST for the whole invoice: CGST and SGST inside the state,
IGST when the buyer's state is known and differs from the shop's. It writes nothing; the caller decides what to store and asks
for a manager's PIN when `needs_approval` is true.
"""

import uuid
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Dict, List, Optional, Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CurrentUser
from app.core.enums import HardwarePriceTier
from app.core.errors import ValidationFailed
from app.core.money import ZERO, q
from app.models.customers import Customer
from app.models.floor import Branch
from app.models.hardware import HardwareAccount, HardwareProduct, HardwareProductUnit, HardwareSettings
from app.modules.hardware import catalog, pricing
from app.modules.hardware.stock import products_of
from app.modules.retailkit.tax import InvoiceOut, LineIn, compute_invoice
from app.schemas.hardware import HardwareLineIn

HUNDRED = Decimal(100)
# A hardware shop works on thin margins: past this much off the bill (or off one line) a manager must approve.
DISCOUNT_APPROVAL_PERCENT = Decimal("25")


@dataclass
class PricedLine:
    product: HardwareProduct
    unit: str
    factor: Decimal
    quantity: Decimal
    base_quantity: Decimal
    unit_price: Decimal  # per unit sold, what the invoice charges
    list_price: Decimal  # the tier price per unit sold
    floor: Optional[Decimal]
    line_discount: Decimal
    below_floor: bool

    @property
    def gross(self) -> Decimal:
        return q(self.unit_price * self.quantity)


@dataclass
class PricedCart:
    lines: List[PricedLine]
    invoice: InvoiceOut
    tier: HardwarePriceTier
    interstate: bool
    buyer_gstin: Optional[str]
    place_of_supply: Optional[str]
    high_discount: bool
    below_floor: List[PricedLine] = field(default_factory=list)

    @property
    def needs_approval(self) -> bool:
        return self.high_discount or bool(self.below_floor)


def unit_row(product: HardwareProduct, unit: Optional[str]) -> Optional[HardwareProductUnit]:
    """The alternate-unit row for `unit` (None for the base unit). A unit the product is not sold in is refused."""
    if unit is None or unit == product.base_unit:
        return None
    found = next((u for u in product.units if u.unit == unit), None)
    if found is None:
        raise ValidationFailed("This product is not sold in that unit", code="unit_not_available",
                               details={"product_id": str(product.id), "unit": str(unit)})
    return found


def seller_state(branch: Branch, settings: HardwareSettings) -> Optional[str]:
    if branch.gstin and len(branch.gstin) >= 2:
        return branch.gstin[:2]
    return settings.state_code


def buyer_state(customer: Optional[Customer], account: Optional[HardwareAccount]) -> Optional[str]:
    if customer is not None and customer.gstin and len(customer.gstin) >= 2:
        return customer.gstin[:2]
    return account.state_code if account is not None else None


async def customer_and_account(
    db: AsyncSession, user: CurrentUser, customer_id: Optional[uuid.UUID],
) -> tuple:
    """The customer (active, of this business) and their account if they have one."""
    if customer_id is None:
        return None, None
    customer = await db.scalar(select(Customer).where(Customer.id == customer_id, Customer.organization_id == user.organization_id))
    if customer is None or not customer.is_active:
        raise ValidationFailed("Customer not found", code="customer_not_found", details={"customer_id": str(customer_id)})
    account = await db.scalar(select(HardwareAccount).where(HardwareAccount.customer_id == customer.id))
    return customer, account


def default_tier(account: Optional[HardwareAccount], asked: Optional[HardwarePriceTier]) -> HardwarePriceTier:
    if asked is not None:
        return asked
    if account is not None and account.is_active:
        return HardwarePriceTier(account.price_tier)
    return HardwarePriceTier.RETAIL


async def price_cart(
    db: AsyncSession, user: CurrentUser, *, branch: Branch, settings: HardwareSettings, customer: Optional[Customer],
    account: Optional[HardwareAccount], lines: Sequence[HardwareLineIn], bill_discount: Decimal, tier: HardwarePriceTier,
) -> PricedCart:
    products: Dict[uuid.UUID, HardwareProduct] = await products_of(db, user.organization_id, [line.product_id for line in lines])
    inactive = sorted(str(p.id) for p in products.values() if not p.is_active)
    if inactive:
        raise ValidationFailed("This product is no longer sold", code="product_inactive", details={"product_ids": inactive})

    priced: List[PricedLine] = []
    for line in lines:
        product = products[line.product_id]
        row = unit_row(product, line.unit.value if line.unit else None)
        factor = row.factor if row is not None else pricing.ONE
        unit = row.unit if row is not None else product.base_unit
        base = pricing.base_quantity(line.quantity, factor, allow_fraction=product.allow_fraction)
        lp = pricing.line_price(catalog.prices_of(product), catalog.unit_prices(row) if row is not None else None, tier)
        price = q(line.unit_price) if line.unit_price is not None else lp.price
        if price <= ZERO:
            raise ValidationFailed("A price must be above zero", code="invalid_price", details={"product_id": str(product.id)})
        if lp.ceiling is not None:
            with_tax = price if settings.prices_include_tax else q(price * (HUNDRED + product.tax_rate) / HUNDRED)
            if with_tax > lp.ceiling:
                raise ValidationFailed("The price may not exceed the MRP", code="price_above_mrp",
                                       details={"product_id": str(product.id), "unit": unit, "mrp": str(lp.ceiling)})
        line_discount = q(line.line_discount)
        gross = q(price * line.quantity)
        if line_discount > gross:
            raise ValidationFailed("A line discount must be between 0 and the line amount", code="invalid_discount")
        # The floor is checked on the net price per unit, so a line discount cannot get under it without a PIN.
        net_per_unit = (gross - line_discount) / line.quantity
        below = lp.floor is not None and net_per_unit < lp.floor
        priced.append(PricedLine(product=product, unit=unit, factor=factor, quantity=line.quantity, base_quantity=base,
                                 unit_price=price, list_price=lp.price, floor=lp.floor, line_discount=line_discount,
                                 below_floor=below))

    seller = seller_state(branch, settings)
    buyer = buyer_state(customer, account)
    interstate = seller is not None and buyer is not None and seller != buyer
    invoice = compute_invoice(
        [LineIn(gross=p.gross, line_discount=p.line_discount, tax_rate=p.product.tax_rate) for p in priced], q(bill_discount),
        inclusive=settings.prices_include_tax, interstate=interstate, round_to_rupee=settings.round_to_rupee,
    )
    high_discount = (invoice.subtotal > ZERO and q(bill_discount) / invoice.subtotal * HUNDRED > DISCOUNT_APPROVAL_PERCENT) or any(
        p.gross > ZERO and p.line_discount * HUNDRED > p.gross * DISCOUNT_APPROVAL_PERCENT for p in priced)
    return PricedCart(
        lines=priced, invoice=invoice, tier=tier, interstate=interstate,
        buyer_gstin=customer.gstin if customer is not None else None, place_of_supply=buyer, high_discount=high_discount,
        below_floor=[p for p in priced if p.below_floor],
    )


def line_values(cart: PricedCart) -> List[Dict[str, object]]:
    """Each priced line as the columns a sale line and an estimate line share."""
    out = []
    for p, t in zip(cart.lines, cart.invoice.lines, strict=True):
        out.append({
            "product_id": p.product.id, "name_snapshot": p.product.name, "size_spec_snapshot": p.product.size_spec,
            "hsn_snapshot": p.product.hsn_code, "unit": p.unit, "unit_factor": p.factor, "quantity": p.quantity,
            "base_quantity": p.base_quantity, "unit_price": p.unit_price, "line_discount": p.line_discount,
            "discount": t.discount, "tax_rate": p.product.tax_rate, "taxable_value": t.taxable_value, "cgst": t.cgst,
            "sgst": t.sgst, "igst": t.igst, "line_total": t.total,
        })
    return out


def totals(cart: PricedCart) -> Dict[str, object]:
    """The header totals a sale and an estimate share."""
    inv = cart.invoice
    return {"subtotal": inv.subtotal, "discount_amount": inv.discount, "taxable_value": inv.taxable_value, "tax_cgst": inv.cgst,
            "tax_sgst": inv.sgst, "tax_igst": inv.igst, "round_off": inv.round_off, "grand_total": inv.grand_total}


def quantity_text(quantity: Decimal, unit: str) -> str:
    """2.5 m, 1 coil, 50 pcs."""
    text = f"{quantity.normalize():f}" if quantity == quantity.to_integral_value() else f"{quantity:f}".rstrip("0").rstrip(".")
    return f"{text} {unit}"
