"""
Worldline "post only" retail integration: after a card terminal transaction, Worldline's server posts the result to us.

Their request carries no signature or login, so the URL we give them holds a secret (WORLDLINE_PUSH_TOKEN), optionally
narrowed to their addresses (WORLDLINE_ALLOWED_IPS). WORLDLINE_TERMINALS says which branch each terminal belongs to.
A report is recorded for staff to see; it never marks a bill paid, because nothing in it reliably names one.
"""

import hmac
import ipaddress
import logging
import re
import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CurrentUser, require_roles, resolve_branch_id
from app.core.config import settings
from app.core.database import get_db
from app.core.enums import Role
from app.core.errors import NotFound, ValidationFailed
from app.models.floor import Branch
from app.models.worldline import WorldlineTransaction
from app.modules.billing.service import mask_card_number
from app.schemas.worldline import WorldlineAck, WorldlinePush, WorldlineTransactionRead

logger = logging.getLogger("worldline")

router = APIRouter(tags=["Worldline"])

viewers = require_roles(Role.OWNER, Role.MANAGER, Role.CASHIER)


class _HideToken(logging.Filter):
    """The secret is part of the path, which uvicorn's access log would otherwise write out."""

    _SECRET = re.compile(r"(/integrations/worldline/)[^/?\s]+")

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(self._SECRET.sub(r"\1***", a) if isinstance(a, str) else a for a in record.args)
        return True


logging.getLogger("uvicorn.access").addFilter(_HideToken())


def _from_allowed_address(request: Request) -> bool:
    if not settings.WORLDLINE_ALLOWED_IPS:
        return True
    try:
        address = ipaddress.ip_address(request.client.host) if request.client else None
    except ValueError:
        return False
    return address is not None and any(
        address in ipaddress.ip_network(cidr, strict=False) for cidr in settings.WORLDLINE_ALLOWED_IPS)


def require_worldline(token: str, request: Request) -> None:
    """404 for every refusal, so the address does not advertise that it exists."""
    secret = settings.WORLDLINE_PUSH_TOKEN
    if not secret or not hmac.compare_digest(token.encode(), secret.encode()) or not _from_allowed_address(request):
        raise NotFound("Resource not found")


@router.post("/integrations/worldline/{token}/retailresponse", response_model=WorldlineAck,
             dependencies=[Depends(require_worldline)])
async def receive_transaction(payload: WorldlinePush, db: AsyncSession = Depends(get_db)):
    """Record a terminal transaction and acknowledge it. A repeat of the same report is acknowledged and not stored again."""
    branch_id = settings.WORLDLINE_TERMINALS.get(payload.tid.upper())
    if branch_id is None or await db.get(Branch, branch_id) is None:
        logger.warning("Worldline report refused, terminal %r has no branch: rrn=%r amount=%s status=%r",
                       payload.tid, payload.rrn, payload.amount, payload.status)
        raise ValidationFailed("This terminal is not set up here", code="unknown_terminal")
    values = payload.model_dump()
    values["masked_card_number"] = mask_card_number(payload.masked_card_number)
    await db.execute(
        insert(WorldlineTransaction).values(id=uuid.uuid4(), branch_id=branch_id, **values)
        .on_conflict_do_nothing(index_elements=["tid", "rrn", "txn_type", "status", "txn_date", "amount"]))
    await db.commit()
    return WorldlineAck(tid=payload.tid, urn=payload.urn)


@router.get("/billing/worldline-transactions", response_model=List[WorldlineTransactionRead])
async def list_transactions(
    branch_id: Optional[uuid.UUID] = None,
    limit: int = Query(default=50, ge=1, le=200),
    user: CurrentUser = Depends(viewers),
    db: AsyncSession = Depends(get_db),
):
    """What the branch's Worldline terminals reported, newest first."""
    stmt = (select(WorldlineTransaction)
            .where(WorldlineTransaction.branch_id == resolve_branch_id(user, branch_id))
            .order_by(WorldlineTransaction.created_at.desc(), WorldlineTransaction.id)
            .limit(limit))
    return (await db.scalars(stmt)).all()
