"""The UPI payment link and QR for a bill or shop sale, paying the branch's own UPI ID. Pure (no database)."""

from decimal import Decimal
from typing import Any, Dict, Optional
from urllib.parse import quote, urlencode

import segno

from app.core.errors import ValidationFailed
from app.models.floor import Branch


def upi_request(branch: Branch, number: str, balance: Decimal, amount: Optional[Decimal] = None) -> Dict[str, Any]:
    if not branch.upi_vpa:
        raise ValidationFailed("UPI is not set up for this branch. The owner can add the UPI ID in the admin app, under Settings.",
                               code="upi_not_configured")
    if amount is None:
        amount = balance
    if amount > balance:
        raise ValidationFailed("Payment exceeds the balance due", code="overpayment", details={"balance_due": str(balance)})
    payee = branch.upi_payee_name or branch.name
    url = "upi://pay?" + urlencode({"pa": branch.upi_vpa, "pn": payee, "am": f"{amount:.2f}", "cu": "INR", "tr": number,
                                    "tn": f"Bill {number}"}, quote_via=quote)
    rows = ["".join("1" if dark else "0" for dark in row) for row in segno.make(url, error="m", micro=False).matrix]
    return {"amount": amount, "payee": payee, "upi_intent_url": url, "qr_payload": url, "qr_rows": rows}
