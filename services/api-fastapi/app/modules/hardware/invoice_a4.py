"""
The A4 tax invoice (and A4 estimate) for business buyers. Plan: docs/retail-modules/02-hardware.md section 6.

One printable HTML page: seller and buyer blocks with GSTINs and place of supply, a line table (description, HSN, quantity,
unit, rate, discount, taxable value, tax rate, tax, total), an HSN-wise tax summary, round-off, grand total and the amount in
words. Pure: the caller loads the rows.
"""

import html
from dataclasses import dataclass
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Dict, List, Optional, Sequence, Tuple

from app.core.money import ZERO
from app.modules.hardware.cart import quantity_text
from app.modules.retailkit.receipt import money

_ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen",
         "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"]
_TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"]


def _below_100(n: int) -> str:
    return _ONES[n] if n < 20 else (_TENS[n // 10] + (" " + _ONES[n % 10] if n % 10 else ""))


def _below_1000(n: int) -> str:
    hundreds, rest = divmod(n, 100)
    parts = []
    if hundreds:
        parts.append(f"{_ONES[hundreds]} Hundred")
    if rest:
        parts.append(_below_100(rest))
    return " ".join(parts)


def _indian_words(n: int) -> str:
    """1,23,45,678 -> One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight."""
    if n == 0:
        return "Zero"
    parts = []
    crore, n = divmod(n, 10_000_000)
    lakh, n = divmod(n, 100_000)
    thousand, n = divmod(n, 1000)
    if crore:
        parts.append(f"{_indian_words(crore)} Crore")
    if lakh:
        parts.append(f"{_below_100(lakh)} Lakh")
    if thousand:
        parts.append(f"{_below_100(thousand)} Thousand")
    if n:
        parts.append(_below_1000(n))
    return " ".join(parts)


def amount_in_words(amount: Decimal) -> str:
    amount = amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    rupees = int(amount)
    paise = int((amount - rupees) * 100)
    text = f"Rupees {_indian_words(rupees)}"
    if paise:
        text += f" and {_below_100(paise)} Paise"
    return text + " Only"


@dataclass(frozen=True)
class Party:
    name: str
    address: Optional[str] = None
    phone: Optional[str] = None
    gstin: Optional[str] = None
    state_code: Optional[str] = None


def _rate(rate: Decimal) -> str:
    text = f"{rate:f}"
    return (text.rstrip("0").rstrip(".") if "." in text else text) + "%"


def hsn_summary(lines: Sequence[Any]) -> List[Dict[str, Any]]:
    """One row per (HSN, rate): taxable value and each tax; the rows add up to the invoice."""
    rows: Dict[Tuple[str, Decimal], Dict[str, Any]] = {}
    for line in lines:
        key = (line.hsn_snapshot or "-", line.tax_rate)
        row = rows.setdefault(key, {"hsn": key[0], "rate": key[1], "taxable": ZERO, "cgst": ZERO, "sgst": ZERO, "igst": ZERO})
        row["taxable"] += line.taxable_value
        row["cgst"] += line.cgst
        row["sgst"] += line.sgst
        row["igst"] += line.igst
    return [rows[k] for k in sorted(rows, key=lambda k: (k[0], k[1]))]


def render(
    *, title: str, number: str, issued_at: datetime, seller: Party, buyer: Optional[Party], lines: Sequence[Any],
    subtotal: Decimal, discount: Decimal, taxable_value: Decimal, cgst: Decimal, sgst: Decimal, igst: Decimal,
    round_off: Decimal, grand_total: Decimal, interstate: bool, place_of_supply: Optional[str],
    extra_rows: Sequence[Tuple[str, str]] = (), notes: Optional[str] = None, valid_until: Optional[date] = None,
    business_name: Optional[str] = None,
) -> str:
    esc = html.escape

    def party(label: str, p: Optional[Party]) -> str:
        if p is None:
            return f"<div class=party><div class=lbl>{label}</div><div>Walk-in customer</div></div>"
        bits = [f"<b>{esc(p.name)}</b>"]
        if p.address:
            bits.append(esc(p.address))
        if p.phone:
            bits.append(f"Ph: {esc(p.phone)}")
        if p.gstin:
            bits.append(f"GSTIN: {esc(p.gstin)}")
        if p.state_code:
            bits.append(f"State code: {esc(p.state_code)}")
        return f"<div class=party><div class=lbl>{label}</div>{'<br>'.join(bits)}</div>"

    tax_head = "<th class=n>IGST</th>" if interstate else "<th class=n>CGST</th><th class=n>SGST</th>"
    body = []
    for i, line in enumerate(lines, 1):
        name = esc(line.name_snapshot) + (f" <span class=muted>{esc(line.size_spec_snapshot)}</span>" if line.size_spec_snapshot else "")
        taxes = f"<td class=n>{money(line.igst)}</td>" if interstate else f"<td class=n>{money(line.cgst)}</td><td class=n>{money(line.sgst)}</td>"
        body.append(f"<tr><td>{i}</td><td>{name}</td><td>{esc(line.hsn_snapshot or '')}</td>"
                    f"<td class=n>{esc(quantity_text(line.quantity, line.unit))}</td><td class=n>{money(line.unit_price)}</td>"
                    f"<td class=n>{money(line.discount) if line.discount else ''}</td><td class=n>{money(line.taxable_value)}</td>"
                    f"<td class=n>{_rate(line.tax_rate)}</td>{taxes}<td class=n>{money(line.line_total)}</td></tr>")
    summary_head = "<th class=n>IGST</th>" if interstate else "<th class=n>CGST</th><th class=n>SGST</th>"
    summary = []
    for row in hsn_summary(lines):
        taxes = f"<td class=n>{money(row['igst'])}</td>" if interstate else f"<td class=n>{money(row['cgst'])}</td><td class=n>{money(row['sgst'])}</td>"
        summary.append(f"<tr><td>{esc(row['hsn'])}</td><td class=n>{_rate(row['rate'])}</td><td class=n>{money(row['taxable'])}</td>{taxes}</tr>")
    totals = [("Subtotal", money(subtotal))]
    if discount > 0:
        totals.append(("Discount", "-" + money(discount)))
    totals.append(("Taxable value", money(taxable_value)))
    if interstate:
        totals.append(("IGST", money(igst)))
    else:
        totals += [("CGST", money(cgst)), ("SGST", money(sgst))]
    if round_off != 0:
        totals.append(("Round off", ("-" if round_off < 0 else "") + money(abs(round_off))))
    total_rows = "".join(f"<tr><td>{esc(k)}</td><td class=n>{v}</td></tr>" for k, v in totals)
    total_rows += f"<tr class=grand><td>Grand total</td><td class=n>{money(grand_total)}</td></tr>"
    total_rows += "".join(f"<tr><td>{esc(k)}</td><td class=n>{esc(v)}</td></tr>" for k, v in extra_rows)
    meta = [f"<div><b>{esc(title)}</b></div>", f"<div>No: {esc(number)}</div>",
            f"<div>Date: {issued_at.strftime('%d %b %Y %H:%M')}</div>"]
    if valid_until is not None:
        meta.append(f"<div>Valid until: {valid_until.strftime('%d %b %Y')}</div>")
    if place_of_supply:
        meta.append(f"<div>Place of supply: {esc(place_of_supply)}</div>")
    cols = 11 if interstate else 12
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>{esc(number)}</title>
<style>
@page {{ size: A4; margin: 12mm; }}
* {{ box-sizing: border-box; }}
body {{ font: 9.5pt Arial, Helvetica, sans-serif; color: #000; margin: 0; }}
.head {{ display: flex; justify-content: space-between; border-bottom: 0.4mm solid #000; padding-bottom: 3mm; }}
.head h1 {{ font-size: 16pt; margin: 0 0 1mm; }}
.meta {{ text-align: right; }}
.parties {{ display: flex; gap: 6mm; margin: 4mm 0; }}
.party {{ flex: 1; border: 0.3mm solid #999; padding: 2mm 3mm; line-height: 1.4; }}
.lbl {{ font-size: 8pt; text-transform: uppercase; color: #444; margin-bottom: 1mm; }}
table {{ width: 100%; border-collapse: collapse; }}
th, td {{ border: 0.3mm solid #999; padding: 1.2mm 1.6mm; vertical-align: top; }}
th {{ background: #eee; font-size: 8.5pt; text-align: left; }}
.n {{ text-align: right; white-space: nowrap; }}
.muted {{ color: #555; }}
.bottom {{ display: flex; gap: 6mm; margin-top: 4mm; align-items: flex-start; }}
.bottom > div {{ flex: 1; }}
.grand td {{ font-weight: bold; font-size: 11pt; }}
.words {{ margin-top: 3mm; font-style: italic; }}
.sign {{ margin-top: 14mm; text-align: right; }}
</style></head><body>
<div class=head>
  <div><h1>{esc(business_name or seller.name)}</h1>{'<br>'.join(esc(x) for x in [seller.address or '', ('Ph: ' + seller.phone) if seller.phone else '', ('GSTIN: ' + seller.gstin) if seller.gstin else ''] if x)}</div>
  <div class=meta>{''.join(meta)}</div>
</div>
<div class=parties>{party('Seller', seller)}{party('Bill to', buyer)}</div>
<table><thead><tr><th>#</th><th>Description</th><th>HSN</th><th class=n>Qty</th><th class=n>Rate</th><th class=n>Disc.</th>
<th class=n>Taxable</th><th class=n>GST</th>{tax_head}<th class=n>Total</th></tr></thead>
<tbody>{''.join(body) or f'<tr><td colspan={cols}>No lines</td></tr>'}</tbody></table>
<div class=bottom>
  <div><table><thead><tr><th>HSN</th><th class=n>Rate</th><th class=n>Taxable</th>{summary_head}</tr></thead>
  <tbody>{''.join(summary)}</tbody></table>
  <div class=words>{esc(amount_in_words(grand_total))}</div>
  {f'<div class=words>{esc(notes)}</div>' if notes else ''}</div>
  <div><table><tbody>{total_rows}</tbody></table>
  <div class=sign>For {esc(business_name or seller.name)}<br><br><br>Authorised signatory</div></div>
</div>
</body></html>"""
