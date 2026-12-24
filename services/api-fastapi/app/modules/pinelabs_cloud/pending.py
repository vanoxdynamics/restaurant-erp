"""
Card/UPI payments left without a result (the till was closed, or lost its connection, while the customer was paying).

`list_unfinished` shows them to the counter. `run_payment_sweep` is the worker's pass: it asks Pine Labs about each one and
records a final answer exactly as the till would, so a paid bill never stays open because nobody looked at it again.
"""

import logging
import uuid
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CurrentUser
from app.core.clock import utcnow
from app.core.config import settings
from app.core.database import AsyncSessionLocal, scope_session
from app.core.enums import PaymentStatus, Role
from app.models import ApparelPayment, ApparelSale, Bill, HardwarePayment, HardwareSale, Payment
from app.models.floor import Branch

logger = logging.getLogger("pinelabs.sweep")

# scope, payment model, sale model, the payment's link to its sale, the number staff know the sale by
KINDS: Tuple[Tuple[str, Any, Any, Any, Any], ...] = (
    ("billing", Payment, Bill, Payment.bill_id, Bill.bill_number),
    ("apparel", ApparelPayment, ApparelSale, ApparelPayment.sale_id, ApparelSale.sale_number),
    ("hardware", HardwarePayment, HardwareSale, HardwarePayment.sale_id, HardwareSale.sale_number),
)
# The till itself polls for 6 minutes; after that nobody is waiting on the bill's lock.
LEAVE_TO_TILL = timedelta(minutes=7)
CHECK_OFTEN_FOR = timedelta(hours=1)  # then only every 15 minutes
GIVE_UP_AFTER = timedelta(days=3)  # staff resolve what is still open from the charge slip
BATCH = 200


async def list_unfinished(db: AsyncSession, branch_id: uuid.UUID) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for scope, payment, sale, link, number in KINDS:
        rows = await db.execute(
            select(payment, number).join(sale, sale.id == link)
            .where(sale.branch_id == branch_id, payment.status == PaymentStatus.PENDING.value)
            .order_by(payment.created_at).limit(BATCH))
        for p, sale_number in rows:
            meta = p.provider_meta or {}
            out.append({
                "id": p.id, "scope": scope, "number": sale_number, "payment_mode": p.payment_mode, "amount": p.amount,
                "billing_ref_no": meta.get("billing_ref_no") or "", "created_at": p.created_at,
                "can_check": bool((meta.get("cloud") or {}).get("reference_id")),
            })
    return sorted(out, key=lambda r: r["created_at"])


def _sweeper(branch: Branch) -> CurrentUser:
    """Who the worker acts as: nobody in particular, limited to this branch."""
    return CurrentUser(id=uuid.UUID(int=0), branch_id=branch.id, role=Role.MANAGER, username="system", full_name="Automatic check",
                       auth_method="system", organization_id=branch.organization_id)


async def run_payment_sweep(now: Optional[datetime] = None) -> Dict[str, int]:
    """One pass. Each payment is its own transaction: one failure never holds up the rest, and running it twice is harmless."""
    from app.modules.pinelabs_cloud import router, service  # the adapters live with the routes; imported late to avoid a cycle

    summary = {"checked": 0, "approved": 0, "declined": 0, "waiting": 0, "errors": 0}
    if not (settings.PINELABS_MERCHANT_ID and settings.PINELABS_SECURITY_TOKEN):
        return summary
    now = now or utcnow()
    adapters = {"billing": router._bill_adapter, "apparel": router._sale_adapter, "hardware": router._hardware_adapter}
    for scope, payment, sale, link, _ in KINDS:
        async with AsyncSessionLocal() as db:
            rows = (await db.execute(
                select(payment.id, payment.created_at, Branch).join(sale, sale.id == link).join(Branch, Branch.id == sale.branch_id)
                .where(payment.status == PaymentStatus.PENDING.value, payment.provider == "pinelabs",
                       payment.provider_meta["cloud"]["reference_id"].astext.isnot(None),
                       payment.created_at < now - LEAVE_TO_TILL, payment.created_at > now - GIVE_UP_AFTER)
                .order_by(payment.created_at).limit(BATCH))).all()
        for payment_id, created_at, branch in rows:
            if now - created_at > CHECK_OFTEN_FOR and now.minute % 15:
                continue
            summary["checked"] += 1
            try:
                async with AsyncSessionLocal() as db:
                    await scope_session(db, branch.organization_id)
                    _, _, state, _ = await service.check(db, adapters[scope](db, _sweeper(branch), payment_id))
                summary[state if state in ("approved", "declined") else "waiting"] += 1
            except Exception:
                summary["errors"] += 1
                logger.exception("Could not check payment %s", payment_id)
    return summary
