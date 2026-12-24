"""
Sample bills that the till's own GST and bill layout must reproduce exactly (apps/pos-app/src/offline). The server's code makes
them, tests/schemas/test_offline_samples.py checks the file still matches it, and apps/pos-app/tests/offlineBill.test.ts checks
the till against the file.

    python -m scripts.offline_sample_bills      rewrites the file after a deliberate change to billing or the bill layout
"""

import json
import random
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

from app.core.clock import financial_year
from app.core.money import ZERO, q
from app.modules.billing.receipt import Receipt, ReceiptLine, ReceiptPayment, render_html
from app.modules.billing.tax import TaxLine, compute_bill
from app.modules.billing.upi import upi_request

FILE = Path(__file__).resolve().parents[3] / "apps" / "pos-app" / "tests" / "fixtures" / "offline-bills.json"
RATES = ["0", "0.25", "3", "5", "12", "18", "28", "40"]
NAMES = ["Onion", "Tata Salt 1kg", "Basmati Rice (Premium, extra-long grain, aged two years) 5 kg family pack", "दही 500g", "Crème brûlée",
         "Supercalifragilisticexpialidocious-and-then-some-more-letters-to-break", "A&B <Snacks> \"Hot\" 'n' Sweet", "Tab\there\nand there",
         "Straße Tee", "🍫 Chocolate", "x", "Double  spaced   name"]


def _paise(amount: Decimal) -> int:
    return int(amount * 100)


def _lines(rng: random.Random, count: int) -> list:
    lines = []
    for _ in range(count):
        weighed = rng.random() < 0.4
        quantity = Decimal(rng.randint(1, 25000)) / 1000 if weighed else Decimal(rng.randint(1, 60))
        price = Decimal(rng.choice([rng.randint(1, 999), rng.randint(100, 50000), rng.randint(100, 2_000_000)])) / 100
        lines.append((quantity, price, Decimal(rng.choice(RATES)), rng.choice(["kg", "g", "l", "ml"]) if weighed else "pcs", rng.choice(NAMES),
                      rng.choice([None, "0703", "25010020"]), rng.choice([None, None, "Large", "500 g pouch"])))
    return lines


def _bill(lines: list):
    totals = [q(price * quantity) for quantity, price, *_ in lines]
    return totals, compute_bill([TaxLine(total, line[2]) for total, line in zip(totals, lines, strict=True)], ZERO)


def sample_bills() -> dict:
    rng = random.Random(2627)
    taxes = []
    for _ in range(1000):
        lines = _lines(rng, rng.randint(1, 12))
        totals, bill = _bill(lines)
        taxes.append({"lines": [[str(quantity), _paise(price), str(rate), _paise(total)]
                                for (quantity, price, rate, *_), total in zip(lines, totals, strict=True)],
                      "bill": [_paise(bill.subtotal), _paise(bill.cgst), _paise(bill.sgst), _paise(bill.grand_total)]})

    receipts = []
    for n in range(60):
        lines = _lines(rng, rng.randint(1, 8))
        totals, bill = _bill(lines)
        zone = rng.choice(["Asia/Kolkata", "Asia/Kolkata", "Asia/Dubai", "UTC"])
        sold_at = datetime.fromtimestamp(rng.randint(1_767_225_600, 1_830_297_600), tz=timezone.utc)
        business, branch = rng.choice([("Fresh Mart", "Fresh Mart"), ("Sri Lakshmi Venkateswara Kirana & General Stores", "MG Road"), ("A", "a")])
        mode, reference = rng.choice([("cash", None), ("upi", None), ("upi", "412345678901"), ("card", "A1B2C3 \x1b long approval reference 99")])
        shop = {
            "business_name": business, "branch_name": branch, "branch_code": "FM1", "timezone": zone, "financial_year": "2627", "last_number": 0,
            "address": rng.choice([None, "12, 3rd Cross, Indiranagar 2nd Stage, Near Metro Station, Bengaluru - 560038"]),
            "phone": rng.choice([None, "+91 98765 43210"]), "gstin": rng.choice([None, "29ABCDE1234F1Z5"]),
            "logo_data_url": rng.choice([None, "data:image/png;base64,iVBORw0KGgo="]),
        }
        number = f"FM1A/2627/{n + 1:05d}"
        cashier = rng.choice(["Asha", "Mohammed Abdul Rahman Siddiqui Junior the Third of Mysuru"])
        paper = rng.choice([58, 80])
        receipt = Receipt(
            branch_name=branch, branch_code="FM1", address=shop["address"], phone=shop["phone"], gstin=shop["gstin"], bill_number=number,
            order_number=f"FM1-{n + 1:04d}", order_type="counter_sale", table_number=None, guest_count=1,
            billed_at=sold_at.astimezone(ZoneInfo(zone)), cashier=cashier, business_name=business, logo_data_url=shop["logo_data_url"],
            lines=[ReceiptLine(quantity=quantity, name=f"{name} ({variant})" if variant else name, amount=total, unit=unit, unit_price=price, hsn=hsn)
                   for (quantity, price, _, unit, name, hsn, variant), total in zip(lines, totals, strict=True)],
            subtotal=bill.subtotal, discount=ZERO, discount_reason=None, cgst=bill.cgst, sgst=bill.sgst, grand_total=bill.grand_total,
            payments=[ReceiptPayment(mode=mode, amount=bill.grand_total, reference=reference)] if bill.grand_total else [],
        )
        receipts.append({
            "paper": paper, "year": financial_year(receipt.billed_at.date()), "html": render_html(receipt, paper),
            "sale": {
                "bill_number": number, "order_number": receipt.order_number, "sold_at": sold_at.isoformat(), "cashier_name": cashier,
                "pack": {key: value for key, value in shop.items() if value is not None},
                "payment": {"mode": mode, **({"reference": reference} if reference else {})},
                "lines": [{"name": name, "variant_name": variant, "unit": unit, "hsn": hsn, "quantity": float(quantity),
                           "unit_price_paise": _paise(price), "line_total_paise": _paise(total)}
                          for (quantity, price, _, unit, name, hsn, variant), total in zip(lines, totals, strict=True)],
                "subtotal_paise": _paise(bill.subtotal), "cgst_paise": _paise(bill.cgst), "sgst_paise": _paise(bill.sgst),
                "grand_total_paise": _paise(bill.grand_total),
            },
        })

    class Shop:
        def __init__(self, vpa, payee, name):
            self.upi_vpa, self.upi_payee_name, self.name = vpa, payee, name

    upi = []
    for vpa, payee, name, amount in [("freshmart@okaxis", "Fresh Mart", "FM", "1"), ("a.b-c_d@ybl", None, "Asha's (Main) Shop!*", "1234.50"),
                                     ("shop@upi", "दुकान & Sons", "x", "50000.05")]:
        link = upi_request(Shop(vpa, payee, name), "FM1A/2627/00001", Decimal(amount))["upi_intent_url"]
        upi.append({"pack": {"upi_vpa": vpa, "upi_payee_name": payee, "branch_name": name}, "amount_paise": _paise(Decimal(amount)), "link": link})
    return {"taxes": taxes, "receipts": receipts, "upi": upi}


def as_text() -> str:
    data = sample_bills()
    parts = [f'"{key}":[\n' + ",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows) + "\n]"
             for key, rows in data.items()]
    return "{" + ",\n".join(parts) + "}\n"


if __name__ == "__main__":
    FILE.write_text(as_text(), encoding="utf-8", newline="\n")
    print(f"Wrote {FILE}")
