"""
The kitchen mode of a restaurant or café, set from the platform console: no KOTs (POS only), KOTs printed, or KOTs on the
kitchen display.

The mode is not stored. It follows from the `kitchen_tickets` setting and the `kds` module (app.core.business.kitchen_mode),
and choosing a mode writes exactly those two, in one transaction: each as an override only where it differs from what the
category preset or the plan already gives, so going back to the plan's mode leaves no overrides behind.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, Optional

import redis.asyncio as aioredis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.business import KITCHEN_MODE_NONE, KITCHEN_MODE_SCREEN, KITCHEN_TICKETS, clean_overrides, effective_settings, kitchen_mode
from app.core.clock import business_date
from app.core.enums import Fulfilment, KOTStatus, OrderStatus
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.core.modules import FOOD, ModuleKey
from app.models.floor import Branch
from app.models.kots import KOT
from app.models.orders import Order
from app.models.organization import Organization
from app.models.subscription import OrganizationModule, Plan, PlanModule, PlatformModule, Subscription
from app.modules.platform.audit import RequestMeta, append_audit
from app.modules.platform.deps import PlatformPrincipal
from app.modules.platform.notify import add_subscription_event, commit_and_notify
from app.schemas.platform_orgs import KitchenModeBody

KDS = ModuleKey.KDS.value


def has_kitchen(category: Optional[str]) -> bool:
    """Restaurants and cafés send orders to a kitchen; shops do not, so they have no kitchen mode to choose."""
    return (category or "restaurant") in FOOD


@dataclass(frozen=True)
class _KitchenDisplay:
    on: bool  # what the plan, the business's override and the platform switch give, whatever the business's access
    plan_on: bool
    killed: bool  # switched off for every business from the console's Modules page
    override: Optional[OrganizationModule]


async def _kitchen_display(db: AsyncSession, org: Organization) -> _KitchenDisplay:
    """The kitchen display as configured for this business (the same rules as app.core.entitlements, without the access check)."""
    now = datetime.now(timezone.utc)
    killed = (await db.scalar(select(PlatformModule.enabled).where(PlatformModule.module_key == KDS))) is False
    sub = await db.scalar(select(Subscription).where(Subscription.organization_id == org.id))
    plan_on = False
    if sub is not None:
        plan = await db.get(Plan, sub.plan_id)
        plan_on = plan is not None and plan.is_active and (await db.scalar(
            select(PlanModule.module_key).where(PlanModule.plan_id == plan.id, PlanModule.module_key == KDS))) is not None
    row = await db.get(OrganizationModule, (org.id, KDS))
    live = row is not None and (row.expires_at is None or row.expires_at > now)
    on = (row.enabled if live else plan_on) and not killed and has_kitchen(org.category)
    return _KitchenDisplay(on=on, plan_on=plan_on, killed=killed, override=row)


async def configured_kitchen_mode(db: AsyncSession, org: Organization) -> str:
    """The business's kitchen mode as set up, also while it is suspended or locked (its entitlements are empty then)."""
    tickets = effective_settings(org.category, org.settings)[KITCHEN_TICKETS]
    return kitchen_mode(tickets, (await _kitchen_display(db, org)).on)


async def _close_stale_screen_tickets(db: AsyncSession, org_id: uuid.UUID) -> int:
    """
    Kitchen-screen tickets still open on orders paid on an earlier business day: closed (marked served) when the kitchen
    mode changes. Nobody can finish them any more, and on the kitchen screen they would come back as stale tickets.
    Today's stay open: in a café (paid before it is cooked) they are the kitchen's live queue, back on the screen if it is
    switched on again. Tickets of orders still open stay too: floor staff mark them served, or a manager cancels them.
    """
    rows = (await db.execute(
        select(KOT, Order.business_date, Branch.timezone)
        .join(Branch, KOT.branch_id == Branch.id).join(Order, KOT.order_id == Order.id)
        .where(Branch.organization_id == org_id, KOT.fulfilment == Fulfilment.SCREEN.value,
               KOT.status.in_([KOTStatus.QUEUED.value, KOTStatus.PREPARING.value, KOTStatus.READY.value]),
               Order.status == OrderStatus.COMPLETED.value)
        .options(selectinload(KOT.items)).with_for_update(of=KOT)
    )).all()
    kots = [kot for kot, day, tz in rows if day < business_date(tz)]
    for kot in kots:
        kot.status = KOTStatus.SERVED.value
        for item in kot.items:
            if item.status != KOTStatus.VOIDED.value:
                item.status = KOTStatus.SERVED.value
    return len(kots)


def _override_view(row: Optional[OrganizationModule]) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    return {"enabled": row.enabled, "expires_at": row.expires_at.isoformat() if row.expires_at else None}


async def set_kitchen_mode(db: AsyncSession, redis_client: aioredis.Redis, actor: PlatformPrincipal, org_id: uuid.UUID,
                           body: KitchenModeBody, meta: RequestMeta) -> bool:
    """
    Switch a restaurant or café to a kitchen mode. The server applies it at once (cached entitlements are dropped and
    `entitlements.changed` is queued); the apps pick it up when they next read their entitlements, within a minute.
    Kitchen-screen tickets left open on orders paid on an earlier day are closed. Returns False when the business was already
    in that mode (nothing is written).
    """
    # Not org_service.load_org: org_service reads the configured mode from here for the subscriber page.
    org = await db.scalar(select(Organization).where(Organization.id == org_id).with_for_update())
    if org is None:
        raise NotFound("Organization not found")
    if not has_kitchen(org.category):
        raise ValidationFailed("Only restaurants and cafés send orders to a kitchen", code="no_kitchen_for_business_type",
                               details={"category": org.category})
    display = await _kitchen_display(db, org)
    tickets_before = effective_settings(org.category, org.settings)[KITCHEN_TICKETS]
    mode_before = kitchen_mode(tickets_before, display.on)
    want_display = body.mode == KITCHEN_MODE_SCREEN
    if want_display and display.killed:
        raise Conflict("The kitchen display is switched off for every business on the Modules page; switch it back on first",
                       code="module_disabled_platform_wide", details={"module": KDS})
    if body.mode == mode_before:
        return False

    before = {"kitchen_mode": mode_before, "settings": clean_overrides(org.settings), "kds_override": _override_view(display.override)}

    # 1. KOTs at all: `kitchen_tickets`, stored only where it differs from the category's preset.
    overrides = clean_overrides(org.settings)
    want_tickets = body.mode != KITCHEN_MODE_NONE
    if want_tickets == effective_settings(org.category)[KITCHEN_TICKETS]:  # the preset alone
        overrides.pop(KITCHEN_TICKETS, None)
    else:
        overrides[KITCHEN_TICKETS] = want_tickets
    org.settings = overrides  # a new dict, so the JSON column is written

    # 2. Screen or paper: the kitchen display module. Left alone when it already gives the mode (a trial with an end date keeps
    # its date); otherwise the plan decides if it gives what we want, else an override without an end date.
    row = display.override
    if want_display != display.on:
        if row is not None and display.plan_on == want_display:
            await db.delete(row)
            row = None
        else:
            if row is None:
                row = OrganizationModule(organization_id=org.id, module_key=KDS, enabled=want_display)
                db.add(row)
            row.enabled, row.expires_at, row.reason, row.set_by = want_display, None, body.reason[:255], actor.admin.id
    tickets_closed = await _close_stale_screen_tickets(db, org.id)
    await db.flush()

    after = {"kitchen_mode": body.mode, "settings": overrides, "kds_override": _override_view(row), "tickets_closed": tickets_closed}
    add_subscription_event(db, org.id, "kitchen_mode_changed", actor.admin.id,
                           {"from": mode_before, "to": body.mode, "reason": body.reason})
    await append_audit(db, action="org.kitchen_mode", admin_id=actor.admin.id, target_type="organization", target_id=org.id,
                       before=before, after=after, reason=body.reason, meta=meta)
    await commit_and_notify(db, redis_client, [org.id])
    return True
