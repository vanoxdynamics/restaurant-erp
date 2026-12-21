"""Subscriber (organization) lifecycle and subscription management for platform operators."""

import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple

import redis.asyncio as aioredis
from dateutil.relativedelta import relativedelta
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import token_claims
from app.core.business import clean_overrides, effective_settings
from app.core.billing_periods import EFFECTIVE_NEXT_RENEWAL, EFFECTIVE_NOW, ChangePreview, add_term, compute_change
from app.core.config import settings
from app.core.entitlements import ORGANIZATION_REASONS, compute_entitlements, evaluate_access, grace_end, in_access_state
from app.core.enums import BillingTerm, InvoiceKind, InvoiceStatus, OrgStatus, Role, SubscriptionStatus
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.core.modules import MODULES, ModuleKey, core_modules_for, modules_for
from app.core.money import ZERO, q
from app.core.rate_limit import LoginRateLimiter
from app.core.security import (
    compute_pin_lookup, create_access_token, generate_temporary_password, get_password_hash, get_pin_hash,
)
from app.models.floor import Branch
from app.models.invoicing import Invoice
from app.models.organization import Organization
from app.models.staff import StaffUser
from app.models.subscription import OrganizationModule, Plan, PlanModule, PlatformModule, Subscription, SubscriptionEvent
from app.modules.platform import billing_service, kitchen_service
from app.core.enums import AlertSeverity
from app.modules.platform.alerts import raise_alert
from app.modules.platform.audit import RequestMeta, append_audit
from app.modules.platform.deps import PlatformPrincipal
from app.modules.platform.notify import add_subscription_event, commit_and_notify
from app.schemas.platform_orgs import (
    ActivateBody,
    CancelBody,
    ExtendBody,
    ImpersonateBody,
    ImpersonationToken,
    OwnerPasswordReset,
    OwnerPasswordResetBody,
    OpenEndedBody,
    OrganizationCreate,
    OrganizationUpdate,
    SubscriptionChange,
    SubscriptionUpdate,
    TermAdd,
    TermBody,
)


def _now() -> datetime:
    return datetime.now(timezone.utc)


# --- loading ---------------------------------------------------------------------------------------


async def load_org(db: AsyncSession, org_id: uuid.UUID, *, lock: bool = False) -> Organization:
    stmt = select(Organization).where(Organization.id == org_id)
    org = await db.scalar(stmt.with_for_update() if lock else stmt)
    if org is None:
        raise NotFound("Organization not found")
    return org


async def load_subscription(db: AsyncSession, org_id: uuid.UUID, *, lock: bool = False) -> Subscription:
    stmt = select(Subscription).where(Subscription.organization_id == org_id)
    sub = await db.scalar(stmt.with_for_update() if lock else stmt)
    if sub is None:
        raise NotFound("This organization has no subscription")
    return sub


def check_version(sub: Subscription, version: int) -> None:
    if sub.version != version:
        raise Conflict("The subscription changed since you loaded it; reload and retry", code="stale_version",
                       details={"current_version": sub.version})


def plan_price(plan: Plan, term: str) -> Optional[Decimal]:
    return plan.price_monthly if term == BillingTerm.MONTHLY.value else plan.price_yearly


async def _load_plan(db: AsyncSession, plan_id: uuid.UUID, *, must_be_active: bool = True) -> Plan:
    plan = await db.get(Plan, plan_id)
    if plan is None or (must_be_active and not plan.is_active):
        raise NotFound("Plan not found")
    return plan


def _sub_snapshot(sub: Subscription) -> Dict[str, Any]:
    return {
        "plan_id": str(sub.plan_id), "billing_term": sub.billing_term, "status": sub.status,
        "price_amount": str(sub.price_amount), "current_period_end": sub.current_period_end.isoformat() if sub.current_period_end else None,
        "auto_renew": sub.auto_renew, "cancel_at_period_end": sub.cancel_at_period_end,
        "pending_billing_term": sub.pending_billing_term, "version": sub.version,
        "max_branches_override": sub.max_branches_override, "max_staff_override": sub.max_staff_override,
        "trial_ends_at": sub.trial_ends_at.isoformat() if sub.trial_ends_at else None, "grace_days": sub.grace_days,
    }


# --- create ----------------------------------------------------------------------------------------


def onboarding_overrides(category: str, plan_keys: frozenset, choices: Optional[Dict[Any, bool]]) -> Dict[str, bool]:
    """
    Check the add-on modules chosen for a new business and return the overrides to save (only choices that differ from the
    plan). Every choice must be a non-core module of the business's type, and the result must keep dependencies whole.
    """
    available = modules_for(category)
    chosen = {str(getattr(k, "value", k)): bool(v) for k, v in (choices or {}).items()}
    foreign = sorted(k for k in chosen if k not in available)
    if foreign:
        raise ValidationFailed("Those modules are not for this business type", code="module_not_for_business_type",
                               details={"modules": foreign, "category": category})
    core = sorted(k for k in chosen if MODULES[ModuleKey(k)].is_core)
    if core:
        raise ValidationFailed("Core modules are always on and cannot be chosen", code="core_module", details={"modules": core})
    final = set((plan_keys | core_modules_for(category)) & available)
    for k, on in chosen.items():
        (final.add if on else final.discard)(k)
    for k in sorted(final):
        missing = [d.value for d in MODULES[ModuleKey(k)].depends_on if d.value not in final]
        if missing:
            raise ValidationFailed(f"Module {k} requires {', '.join(missing)}", code="module_dependency",
                                   details={"module": k, "requires": missing})
    return {k: on for k, on in chosen.items() if on != (k in plan_keys)}


async def create_organization(db: AsyncSession, redis_client: aioredis.Redis, actor: PlatformPrincipal,
                              payload: OrganizationCreate, meta: RequestMeta) -> Tuple[Organization, Optional[Invoice]]:
    plan = await _load_plan(db, payload.plan_id)
    term = payload.billing_term.value
    price = payload.price_amount if payload.price_amount is not None else plan_price(plan, term)
    if price is None:
        raise ValidationFailed(f"The plan has no {term} price; set price_amount", code="price_required")
    plan_keys = frozenset((await db.scalars(select(PlanModule.module_key).where(PlanModule.plan_id == plan.id))).all())
    module_overrides = onboarding_overrides(payload.category.value, plan_keys, payload.modules)

    now = _now()
    trial = payload.start == "trial"
    trial_ends = now + timedelta(days=payload.trial_days or settings.TRIAL_DAYS) if trial else None
    org = Organization(
        name=payload.name, slug=payload.slug, legal_name=payload.legal_name,
        billing_email=payload.billing_email.lower() if payload.billing_email else None, country=payload.country,
        status=OrgStatus.TRIAL.value if trial else OrgStatus.ACTIVE.value,
        category=payload.category.value, settings=payload.settings.overrides() if payload.settings else {},
    )
    db.add(org)
    try:
        await db.flush()
        sub = Subscription(
            organization_id=org.id, plan_id=plan.id, billing_term=term, price_amount=q(price), currency=plan.currency,
            status=SubscriptionStatus.TRIALING.value if trial else SubscriptionStatus.ACTIVE.value,
            started_at=now, current_period_start=now,
            current_period_end=trial_ends if trial else add_term(now, term), trial_ends_at=trial_ends,
        )
        db.add(sub)
        owner = payload.owner
        branch = Branch(organization_id=org.id, code=owner.branch_code, name=owner.branch_name)
        branch.floors = []
        db.add(branch)
        await db.flush()
        db.add(StaffUser(
            organization_id=org.id, branch_id=branch.id, username=owner.username, full_name=owner.full_name,
            role=Role.OWNER.value, hashed_password=get_password_hash(owner.password.get_secret_value()),
            hashed_pin=get_pin_hash(owner.pin), pin_length=len(owner.pin), pin_lookup=compute_pin_lookup(branch.id, owner.pin),
            must_change_password=owner.require_password_change,
        ))
        db.add_all(OrganizationModule(organization_id=org.id, module_key=k, enabled=on, reason="Chosen at onboarding",
                                      set_by=actor.admin.id) for k, on in module_overrides.items())
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        text = str(exc.orig)
        if "organizations" in text or "slug" in text:
            raise Conflict("That slug is already taken", code="slug_taken") from exc
        if "branches" in text or "code" in text:
            raise Conflict("That branch code is already in use", code="branch_code_taken") from exc
        raise Conflict("That owner username is already taken", code="username_taken") from exc

    invoice = None
    if not trial:  # paid from day one: bill the first period (a trial is invoiced when it is activated)
        invoice = await billing_service.issue_period_invoice(db, sub, InvoiceKind.ACTIVATION, price, actor.admin.id, f"{term.capitalize()} subscription")
    add_subscription_event(db, org.id, "created", actor.admin.id,
                           {"plan": plan.code, "term": term, "price": str(q(price)), "start": payload.start,
                            "invoice": invoice.number if invoice else None})
    await append_audit(db, action="org.create", admin_id=actor.admin.id, target_type="organization", target_id=org.id,
                       after={"name": org.name, "slug": org.slug, "plan": plan.code, "term": term, "start": payload.start,
                              "owner_username": payload.owner.username, "category": org.category,
                              "settings": org.settings, "modules": module_overrides}, meta=meta)
    await commit_and_notify(db, redis_client, [org.id])
    return org, invoice


# --- read ------------------------------------------------------------------------------------------


async def list_organizations(
    db: AsyncSession, *, q_text: Optional[str], status: Optional[str], plan_id: Optional[uuid.UUID],
    term: Optional[str], sub_status: Optional[str], expiring_within_days: Optional[int], limit: int, offset: int,
    category: Optional[str] = None, access_state: Optional[str] = None,
) -> Tuple[List[Dict[str, Any]], int]:
    stmt = (
        select(Organization, Subscription, Plan.code)
        .outerjoin(Subscription, Subscription.organization_id == Organization.id)
        .outerjoin(Plan, Plan.id == Subscription.plan_id)
    )
    if q_text:
        escaped = q_text.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")  # % and _ are literal characters here
        like = f"%{escaped}%"
        stmt = stmt.where(or_(func.lower(Organization.name).like(like, escape="\\"), func.lower(Organization.slug).like(like, escape="\\"),
                              func.lower(Organization.billing_email).like(like, escape="\\")))
    if status:
        stmt = stmt.where(Organization.status == status)
    if category:
        stmt = stmt.where(Organization.category == category)
    if plan_id:
        stmt = stmt.where(Subscription.plan_id == plan_id)
    if term:
        stmt = stmt.where(Subscription.billing_term == term)
    if sub_status:
        stmt = stmt.where(Subscription.status == sub_status)
    if expiring_within_days is not None:
        stmt = stmt.where(and_(Subscription.current_period_end.is_not(None),
                               Subscription.current_period_end <= _now() + timedelta(days=expiring_within_days)))
    now = _now()
    stmt = stmt.order_by(Organization.created_at.desc(), Organization.id)
    if access_state:
        # Asks the access rule itself about every candidate instead of restating it in SQL, so this list can never disagree
        # with what the gate does. It reads all matching businesses: fine for thousands of them.
        matching = [r for r in (await db.execute(stmt)).all() if in_access_state(access_state, evaluate_access(r[0].status, r[1], now), now)]
        total, rows = len(matching), matching[offset:offset + limit]
    else:
        total = await db.scalar(select(func.count()).select_from(stmt.order_by(None).subquery())) or 0
        rows = (await db.execute(stmt.limit(limit).offset(offset))).all()
    states = {o.id: evaluate_access(o.status, s, now) for o, s, _ in rows}
    items = [
        {"id": o.id, "name": o.name, "slug": o.slug, "status": o.status, "category": o.category, "billing_email": o.billing_email,
         "created_at": o.created_at, "plan_code": code, "billing_term": s.billing_term if s else None,
         "subscription_status": s.status if s else None, "current_period_end": s.current_period_end if s else None,
         "access": states[o.id].access, "access_ends_at": states[o.id].access_ends_at, "block_reason": states[o.id].block_reason}
        for o, s, code in rows
    ]
    return items, int(total)


async def module_states(db: AsyncSession, org_id: uuid.UUID, ent=None) -> List[Dict[str, Any]]:
    """Per-module effective state and why: core, plan, override, or switched off (and by whom)."""
    ent = ent or await compute_entitlements(db, org_id)
    available = modules_for(await db.scalar(select(Organization.category).where(Organization.id == org_id)))
    sub = await db.scalar(select(Subscription).where(Subscription.organization_id == org_id))
    plan_keys = set((await db.scalars(select(PlanModule.module_key).where(PlanModule.plan_id == sub.plan_id))).all()) if sub else set()
    overrides = {o.module_key: o for o in (await db.scalars(
        select(OrganizationModule).where(OrganizationModule.organization_id == org_id))).all()}
    killed = set((await db.scalars(select(PlatformModule.module_key).where(PlatformModule.enabled.is_(False)))).all())
    now = _now()
    states = []
    for key, definition in MODULES.items():
        k = key.value
        if k not in available:  # another business type's module: not this business's concern
            continue
        ov = overrides.get(k)
        live_ov = ov if ov and (ov.expires_at is None or ov.expires_at > now) else None
        if definition.is_core:
            source = "core"
        elif k in killed:
            source = "platform_disabled"
        elif live_ov is not None:
            source = "override" if live_ov.enabled else "off"
        elif k in plan_keys:
            source = "plan"
        else:
            source = "off"
        enabled = k in ent.modules
        if not enabled and source in ("plan", "override"):
            source = "dependency_missing"
        states.append({
            "key": k, "name": definition.name, "is_core": definition.is_core, "enabled": enabled, "source": source,
            "override": ({"enabled": ov.enabled, "reason": ov.reason, "expires_at": ov.expires_at.isoformat() if ov.expires_at else None,
                          "active": live_ov is not None} if ov else None),
        })
    return states


async def organization_detail(db: AsyncSession, org_id: uuid.UUID) -> Dict[str, Any]:
    org = await load_org(db, org_id)
    ent = await compute_entitlements(db, org_id)
    sub = await db.scalar(select(Subscription).where(Subscription.organization_id == org_id))
    plan = await db.get(Plan, sub.plan_id) if sub else None
    events = (await db.scalars(
        select(SubscriptionEvent).where(SubscriptionEvent.organization_id == org_id)
        .order_by(SubscriptionEvent.created_at.desc()).limit(20))).all()
    sub_view = when_enabled = None
    if ent.block_reason in ORGANIZATION_REASONS:  # switched off: what switching it back on would give
        state = evaluate_access(OrgStatus.ACTIVE.value, sub, _now())
        when_enabled = {"access": state.access, "access_ends_at": state.access_ends_at, "block_reason": state.block_reason}
    if sub:
        sub_view = {c.name: getattr(sub, c.name) for c in Subscription.__table__.columns if c.name != "organization_id"}
        sub_view.update(plan_code=plan.code if plan else None, effective_status=ent.subscription_status)
    return {
        "id": org.id, "name": org.name, "slug": org.slug, "legal_name": org.legal_name, "billing_email": org.billing_email,
        "country": org.country, "status": org.status, "suspended_at": org.suspended_at, "category": org.category,
        "settings": effective_settings(org.category, org.settings), "settings_overrides": clean_overrides(org.settings),
        "kitchen_mode": await kitchen_service.configured_kitchen_mode(db, org), "has_kitchen": kitchen_service.has_kitchen(org.category),
        "suspension_reason": org.suspension_reason, "created_at": org.created_at, "subscription": sub_view,
        "access": ent.access, "access_ends_at": ent.access_ends_at, "block_reason": ent.block_reason,
        "when_enabled": when_enabled, "default_grace_days": settings.SUBSCRIPTION_GRACE_DAYS,
        "modules": await module_states(db, org_id, ent),
        "branches": await db.scalar(select(func.count()).select_from(Branch).where(Branch.organization_id == org_id)) or 0,
        "active_staff": await db.scalar(select(func.count()).select_from(StaffUser).where(
            StaffUser.organization_id == org_id, StaffUser.is_active.is_(True))) or 0,
        "owners": [{"staff_id": o.id, "username": o.username, "full_name": o.full_name, "is_active": o.is_active}
                   for o in (await db.scalars(select(StaffUser).where(
                       StaffUser.organization_id == org_id, StaffUser.role == Role.OWNER.value)
                       .order_by(StaffUser.created_at))).all()],
        "recent_events": [{"type": e.event_type, "at": e.created_at.isoformat(), "by": str(e.actor_admin_id) if e.actor_admin_id else None,
                           "data": e.data} for e in events],
    }


# --- profile / lifecycle ---------------------------------------------------------------------------------


async def update_organization(db: AsyncSession, redis_client: aioredis.Redis, actor: PlatformPrincipal,
                              org_id: uuid.UUID, payload: OrganizationUpdate, meta: RequestMeta) -> None:
    org = await load_org(db, org_id, lock=True)
    changes = payload.model_dump(mode="json", exclude_unset=True, exclude={"reason", "settings"})
    if payload.settings is not None or "settings" in payload.model_fields_set:
        changes["settings"] = payload.settings.overrides() if payload.settings else {}
    before = {k: getattr(org, k) for k in changes}
    for k, v in changes.items():
        setattr(org, k, v.lower() if k == "billing_email" and v else v)
    await append_audit(db, action="org.update", admin_id=actor.admin.id, target_type="organization", target_id=org.id,
                       before=before, after=changes, reason=payload.reason, meta=meta)
    if "category" in changes or "settings" in changes:
        # The apps change screens with the category: drop cached entitlements and tell connected devices now.
        add_subscription_event(db, org.id, "business_settings_changed", actor.admin.id,
                               {"category": org.category, "settings": org.settings})
        await commit_and_notify(db, redis_client, [org.id])
    else:
        await db.commit()


async def suspend_organization(db: AsyncSession, redis_client: aioredis.Redis, actor: PlatformPrincipal,
                               org_id: uuid.UUID, reason: str, meta: RequestMeta) -> None:
    org = await load_org(db, org_id, lock=True)
    if org.status == OrgStatus.SUSPENDED.value:
        raise Conflict("The organization is already suspended", code="already_suspended")
    if org.status == OrgStatus.CANCELLED.value:
        raise Conflict("The organization is cancelled", code="already_cancelled")
    previous = org.status
    org.status, org.suspended_at, org.suspension_reason = OrgStatus.SUSPENDED.value, _now(), reason
    # Revoke every tenant session at once: tokens carry the user's token_version.
    revoked = await db.execute(update(StaffUser).where(StaffUser.organization_id == org_id)
                               .values(token_version=StaffUser.token_version + 1))
    add_subscription_event(db, org_id, "suspended", actor.admin.id, {"reason": reason, "previous_status": previous})
    await append_audit(db, action="org.suspend", admin_id=actor.admin.id, target_type="organization", target_id=org_id,
                       before={"status": previous}, after={"status": org.status, "sessions_revoked": revoked.rowcount},
                       reason=reason, meta=meta)
    await commit_and_notify(db, redis_client, [org_id], revoked=True)


async def reinstate_organization(db: AsyncSession, redis_client: aioredis.Redis, actor: PlatformPrincipal,
                                 org_id: uuid.UUID, reason: str, meta: RequestMeta) -> None:
    org = await load_org(db, org_id, lock=True)
    if org.status != OrgStatus.SUSPENDED.value:
        raise Conflict("The organization is not suspended", code="not_suspended")
    sub = await db.scalar(select(Subscription).where(Subscription.organization_id == org_id))
    org.status = OrgStatus.TRIAL.value if sub and sub.status == SubscriptionStatus.TRIALING.value else OrgStatus.ACTIVE.value
    org.suspended_at = org.suspension_reason = None
    add_subscription_event(db, org_id, "reinstated", actor.admin.id, {"reason": reason})
    await append_audit(db, action="org.reinstate", admin_id=actor.admin.id, target_type="organization", target_id=org_id,
                       before={"status": OrgStatus.SUSPENDED.value}, after={"status": org.status}, reason=reason, meta=meta)
    await commit_and_notify(db, redis_client, [org_id])


async def cancel_subscription(db: AsyncSession, redis_client: aioredis.Redis, actor: PlatformPrincipal,
                              org_id: uuid.UUID, payload: CancelBody, meta: RequestMeta) -> Subscription:
    await load_org(db, org_id, lock=True)
    sub = await load_subscription(db, org_id, lock=True)
    if sub.status == SubscriptionStatus.CANCELLED.value:
        raise Conflict("The subscription is already cancelled", code="already_cancelled")
    before = _sub_snapshot(sub)
    sub.auto_renew = False
    sub.pending_billing_term = sub.pending_price_amount = None
    if payload.at_period_end and sub.current_period_end and sub.current_period_end > _now():
        sub.cancel_at_period_end = True
    else:  # immediate: read-only from now on (data stays readable and exportable)
        sub.status = SubscriptionStatus.CANCELLED.value
        sub.cancel_at_period_end = False
    sub.version += 1
    add_subscription_event(db, org_id, "cancelled", actor.admin.id,
                           {"reason": payload.reason, "at_period_end": sub.cancel_at_period_end})
    await append_audit(db, action="subscription.cancel", admin_id=actor.admin.id, target_type="organization", target_id=org_id,
                       before=before, after=_sub_snapshot(sub), reason=payload.reason, meta=meta)
    await commit_and_notify(db, redis_client, [org_id])
    return sub


async def activate_subscription(db: AsyncSession, redis_client: aioredis.Redis, actor: PlatformPrincipal,
                                org_id: uuid.UUID, payload: ActivateBody, meta: RequestMeta) -> Invoice:
    """Start (or restart) a paid period now: converts a trial, or revives an expired/cancelled subscription."""
    org = await load_org(db, org_id, lock=True)
    sub = await load_subscription(db, org_id, lock=True)
    if org.status == OrgStatus.SUSPENDED.value:
        raise Conflict("Reinstate the organization first", code="org_suspended")
    plan = await _load_plan(db, sub.plan_id, must_be_active=False)
    price = payload.price_amount if payload.price_amount is not None else (sub.price_amount if sub.price_amount > 0 else plan_price(plan, sub.billing_term))
    if price is None:
        raise ValidationFailed("No price is set for this term; provide price_amount", code="price_required")
    before = _sub_snapshot(sub)
    now = _now()
    sub.status, sub.trial_ends_at, sub.grace_until = SubscriptionStatus.ACTIVE.value, None, None
    sub.price_amount, sub.current_period_start, sub.current_period_end = q(price), now, add_term(now, sub.billing_term)
    sub.auto_renew, sub.cancel_at_period_end = True, False
    sub.version += 1
    if org.status != OrgStatus.SUSPENDED.value:
        org.status = OrgStatus.ACTIVE.value
    invoice = await billing_service.issue_period_invoice(db, sub, InvoiceKind.ACTIVATION, price, actor.admin.id, f"{sub.billing_term.capitalize()} subscription")
    add_subscription_event(db, org_id, "activated", actor.admin.id,
                           {"reason": payload.reason, "amount_due": str(invoice.amount_due), "invoice": invoice.number})
    await append_audit(db, action="subscription.activate", admin_id=actor.admin.id, target_type="organization", target_id=org_id,
                       before=before, after=_sub_snapshot(sub), reason=payload.reason, meta=meta)
    await commit_and_notify(db, redis_client, [org_id])
    return invoice


# --- term / plan / price changes ---------------------------------------------------------------------------


async def _resolve_change(db: AsyncSession, sub: Subscription, change: SubscriptionChange) -> Tuple[Plan, str, Decimal, ChangePreview]:
    if change.effective == EFFECTIVE_NEXT_RENEWAL and change.plan_id and change.plan_id != sub.plan_id:
        raise ValidationFailed("Plan changes apply immediately; schedule only term or price changes",
                               code="plan_change_immediate")
    plan = await _load_plan(db, change.plan_id or sub.plan_id, must_be_active=change.plan_id is not None)
    term = change.billing_term.value if change.billing_term else sub.billing_term
    if change.price_amount is not None:
        price = change.price_amount
    elif term == sub.billing_term and plan.id == sub.plan_id:
        price = sub.price_amount
    else:
        price = plan_price(plan, term)
        if price is None:
            raise ValidationFailed(f"The plan has no {term} price; set price_amount", code="price_required")
    preview = compute_change(
        now=_now(), effective=change.effective, current_term=sub.billing_term, current_price=sub.price_amount,
        period_start=sub.current_period_start, period_end=sub.current_period_end,
        paid=sub.status != SubscriptionStatus.TRIALING.value, new_term=term, new_price=q(price),
    )
    return plan, term, q(price), preview


async def change_shortens(db: AsyncSession, sub: Subscription, change: SubscriptionChange) -> bool:
    """
    Whether a plan, term or price change shortens access. Only a change that takes effect now on a paid subscription moves
    the end (to now + the new term); a scheduled one waits for the renewal, and a trial keeps its period.
    """
    if not (change.plan_id or change.billing_term or change.price_amount is not None):
        return False
    if sub.status == SubscriptionStatus.TRIALING.value:
        return False
    preview = (await _resolve_change(db, sub, change))[3]
    if preview.effective != EFFECTIVE_NOW:
        return False
    return shortens_access(sub, preview.new_period_end, sub.grace_days)


async def preview_change(db: AsyncSession, org_id: uuid.UUID, change: SubscriptionChange) -> ChangePreview:
    sub = await load_subscription(db, org_id)
    return (await _resolve_change(db, sub, change))[3]


async def update_subscription(db: AsyncSession, redis_client: aioredis.Redis, actor: PlatformPrincipal, org_id: uuid.UUID,
                              payload: SubscriptionUpdate, meta: RequestMeta, *, allow_shortening: bool = False,
                              ) -> Tuple[Subscription, Optional[ChangePreview], Optional[Invoice]]:
    """
    Change plan, term, price, auto-renew or limits. A change that shortens access (see `change_shortens`) is cleared by the
    caller with step-up and four-eyes and passed `allow_shortening`; one the caller did not clear is refused.
    """
    await load_org(db, org_id, lock=True)
    sub = await load_subscription(db, org_id, lock=True)
    check_version(sub, payload.version)
    old_end = current_end(sub)
    shortening = await change_shortens(db, sub, payload)
    if shortening and not allow_shortening:
        raise Conflict("This change now moves the end earlier; reload and retry", code="stale_version",
                       details={"current_version": sub.version})
    before = _sub_snapshot(sub)
    preview: Optional[ChangePreview] = None
    invoice: Optional[Invoice] = None
    events: List[Tuple[str, Dict[str, Any]]] = []

    if payload.plan_id or payload.billing_term or payload.price_amount is not None:
        plan, term, price, preview = await _resolve_change(db, sub, payload)
        if payload.plan_id and payload.plan_id != sub.plan_id:
            events.append(("plan_changed", {"from": str(sub.plan_id), "to": str(plan.id)}))
            sub.plan_id = plan.id
            sub.currency = plan.currency
        trialing = sub.status == SubscriptionStatus.TRIALING.value
        if preview.effective == EFFECTIVE_NEXT_RENEWAL:
            sub.pending_billing_term, sub.pending_price_amount = term, price
            events.append(("term_change_scheduled", {"to": term, "price": str(price), "at": preview.effective_at.isoformat()}))
        else:
            if term != sub.billing_term:
                events.append(("term_changed", preview.as_dict()))
            elif price != sub.price_amount:
                events.append(("price_changed", {"from": str(sub.price_amount), "to": str(price)}))
            sub.billing_term, sub.price_amount = term, price
            sub.pending_billing_term = sub.pending_price_amount = None
            if not trialing:  # a paid change restarts the period; a trial keeps running
                sub.current_period_start, sub.current_period_end = preview.new_period_start, preview.new_period_end
                sub.grace_until = None
                if sub.status in (SubscriptionStatus.PAST_DUE.value, SubscriptionStatus.EXPIRED.value):
                    sub.status = SubscriptionStatus.ACTIVE.value
                # Money side of the proration: invoice what is owed now, keep what is left over as account credit.
                if preview.account_credit_remaining > 0:
                    sub.credit_balance = q(sub.credit_balance + preview.account_credit_remaining)
                if preview.amount_due_now > 0:
                    invoice = await billing_service.issue_period_invoice(
                        db, sub, InvoiceKind.PLAN_CHANGE, preview.amount_due_now, actor.admin.id,
                        f"Change to {term} billing (prorated)")
                    events.append(("invoice_issued", {"invoice": invoice.number, "amount_due": str(invoice.amount_due)}))

    if payload.auto_renew is not None and payload.auto_renew != sub.auto_renew:
        sub.auto_renew = payload.auto_renew
        events.append(("auto_renew_changed", {"auto_renew": payload.auto_renew}))
    if payload.clear_limit_overrides:
        sub.max_branches_override = sub.max_staff_override = None
        events.append(("limits_changed", {"cleared": True}))
    elif payload.max_branches_override is not None or payload.max_staff_override is not None:
        if payload.max_branches_override is not None:
            sub.max_branches_override = payload.max_branches_override
        if payload.max_staff_override is not None:
            sub.max_staff_override = payload.max_staff_override
        events.append(("limits_changed", {"max_branches": sub.max_branches_override, "max_staff": sub.max_staff_override}))
    if not events:
        raise ValidationFailed("Nothing to change", code="no_changes")

    sub.version += 1
    for event_type, data in events:
        add_subscription_event(db, org_id, event_type, actor.admin.id, {**data, "reason": payload.reason})
    await append_audit(db, action="subscription.update", admin_id=actor.admin.id, target_type="organization", target_id=org_id,
                       before=before, after=_sub_snapshot(sub), reason=payload.reason, meta=meta)
    if shortening:
        await raise_alert(db, "subscription.shortened", AlertSeverity.WARNING,
                          f"{actor.admin.email} changed organization {org_id}'s subscription so that it ends earlier, on "
                          f"{sub.current_period_end:%d %b %Y}",
                          {"by": actor.admin.email, "organization_id": org_id,
                           "from": old_end.isoformat() if old_end else None,
                           "to": sub.current_period_end.isoformat(), "reason": payload.reason})
    await commit_and_notify(db, redis_client, [org_id])
    return sub, preview, invoice


async def extend_subscription(db: AsyncSession, redis_client: aioredis.Redis, actor: PlatformPrincipal, org_id: uuid.UUID,
                              payload: ExtendBody, meta: RequestMeta) -> Subscription:
    """Add days to the current period: the older `/extend`, now the same rules as setting the term, auto-renew kept as is."""
    sub = await load_subscription(db, org_id)
    if sub.current_period_end is None:
        raise ValidationFailed("The subscription has no end date to extend", code="open_ended")
    term = TermBody(add=TermAdd(unit="days", count=payload.days), reason=payload.reason, version=payload.version)
    return await set_subscription_term(db, redis_client, actor, org_id, term, meta, keep_auto_renew=True,
                                       action="subscription.extend", event="extended", event_data={"days": payload.days})


# --- setting the term (when access ends) -------------------------------------------------------------------------------

TERM_MIN_AHEAD = timedelta(hours=1)  # a past (or imminent) end is never a back door to suspending: use Suspend
TERM_MAX_AHEAD = relativedelta(years=5)


def current_end(sub: Subscription) -> Optional[datetime]:
    """When the subscription's paid (or trial) time ends; None when it never does."""
    if sub.status == SubscriptionStatus.TRIALING.value:
        return sub.trial_ends_at or sub.current_period_end
    return sub.current_period_end


def _access_end(sub: Subscription, end: Optional[datetime], grace_days: Optional[int]) -> Optional[datetime]:
    """The instant full access ends for a given end and grace: a trial has no grace."""
    if end is None or sub.status == SubscriptionStatus.TRIALING.value:
        return end
    return end + timedelta(days=settings.SUBSCRIPTION_GRACE_DAYS if grace_days is None else grace_days)


def resolve_term(sub: Subscription, payload: TermBody, now: datetime) -> Tuple[datetime, bool]:
    """
    The new end, and whether it shortens access (an earlier lock instant than today's, or an end for an open-ended
    subscription). Shortening needs a fresh step-up and goes through four-eyes approval.
    """
    old = current_end(sub)
    if payload.ends_at is not None:
        new = payload.ends_at.astimezone(timezone.utc)
    else:
        base = max(old, now) if old is not None else now
        step = payload.add
        new = base + (timedelta(days=step.count) if step.unit == "days" else relativedelta(months=step.count))
    if new < now + TERM_MIN_AHEAD or new > now + TERM_MAX_AHEAD:
        raise ValidationFailed("The end must be between one hour and five years from now; use Suspend to cut access now",
                               code="term_out_of_range", details={"earliest": (now + TERM_MIN_AHEAD).isoformat(),
                                                                  "latest": (now + TERM_MAX_AHEAD).isoformat()})
    grace = payload.grace_days if "grace_days" in payload.model_fields_set else sub.grace_days
    return new, shortens_access(sub, new, grace)


def shortens_access(sub: Subscription, new_end: Optional[datetime], new_grace_days: Optional[int]) -> bool:
    """
    Whether moving the end to `new_end` (with `new_grace_days`) makes access end earlier than it does today: an earlier lock
    instant (end plus grace), or an end for a subscription that had none. The one rule for every console path that moves an
    end; each of them needs a fresh step-up and four-eyes approval when it shortens.
    """
    if new_end is None:
        return False
    old = current_end(sub)
    if old is None:
        return True
    old_access = old if sub.status == SubscriptionStatus.TRIALING.value else grace_end(sub, old)
    return _access_end(sub, new_end, new_grace_days) < old_access


def _check_term_allowed(org: Organization, sub: Subscription) -> None:
    if org.status == OrgStatus.CANCELLED.value:
        raise Conflict("The organization is cancelled", code="org_cancelled")
    if sub.status in (SubscriptionStatus.CANCELLED.value, SubscriptionStatus.PAUSED.value):
        raise Conflict("Restart a cancelled or paused subscription with Activate, which keeps an invoice trail",
                       code="use_activate")


async def _void_stale_renewal(db: AsyncSession, sub: Subscription, old_end: Optional[datetime],
                              new_end: Optional[datetime], actor_id: uuid.UUID) -> Optional[str]:
    """
    Moving the end leaves the renewal invoice for the old period start pointing at a period that no longer exists; paying it
    later would apply that stale period. Void it (giving back any credit it took), or refuse when money was already paid.
    """
    if old_end is None or old_end == new_end:
        return None
    invoice = await db.scalar(select(Invoice).where(
        Invoice.subscription_id == sub.id, Invoice.kind == InvoiceKind.RENEWAL.value, Invoice.period_start == old_end,
        Invoice.status == InvoiceStatus.OPEN.value).with_for_update())
    if invoice is None:
        return None
    if invoice.amount_paid > ZERO:
        raise Conflict("The open renewal invoice is partly paid; settle or void it first",
                       code="renewal_invoice_partially_paid", details={"invoice": invoice.number})
    sub.credit_balance = q(sub.credit_balance + invoice.credit_applied)
    invoice.status, invoice.voided_at, invoice.void_reason = InvoiceStatus.VOID.value, _now(), "term_changed"
    add_subscription_event(db, sub.organization_id, "invoice_voided", actor_id, {"invoice": invoice.number, "reason": "term_changed"})
    return invoice.number


async def set_subscription_term(db: AsyncSession, redis_client: aioredis.Redis, actor: PlatformPrincipal, org_id: uuid.UUID,
                                payload: TermBody, meta: RequestMeta, *, allow_shortening: bool = False,
                                keep_auto_renew: bool = False,
                                action: str = "subscription.set_term", event: str = "term_set",
                                event_data: Optional[Dict[str, Any]] = None) -> Subscription:
    """
    Set when the subscription ends. The caller applies step-up and four-eyes to a shortening (see `resolve_term`) and says
    so with `allow_shortening`; this re-derives everything under row locks, so a stale `version` is refused rather than
    overwritten and a shortening the caller did not clear is refused.
    A suspended organization keeps its new end but stays suspended until reinstated.
    """
    org = await load_org(db, org_id, lock=True)
    sub = await load_subscription(db, org_id, lock=True)
    check_version(sub, payload.version)
    _check_term_allowed(org, sub)
    now = _now()
    new_end, shortening = resolve_term(sub, payload, now)
    if shortening and not allow_shortening:  # only reachable if the state moved under the caller's step-up/approval check
        raise Conflict("This change now moves the end earlier; reload and retry", code="stale_version",
                       details={"current_version": sub.version})
    auto_renew = sub.auto_renew if keep_auto_renew else payload.auto_renew
    if auto_renew and not keep_auto_renew and billing_service.renewal_terms(sub)[1] <= ZERO:
        raise ValidationFailed("A free subscription cannot renew itself; set an end date and extend it when due",
                               code="free_cannot_auto_renew")

    before = _sub_snapshot(sub)
    old_end = current_end(sub)
    voided = await _void_stale_renewal(db, sub, old_end, new_end, actor.admin.id)
    if sub.status == SubscriptionStatus.TRIALING.value:
        sub.trial_ends_at = new_end
    elif sub.status in (SubscriptionStatus.PAST_DUE.value, SubscriptionStatus.EXPIRED.value):
        sub.status = SubscriptionStatus.ACTIVE.value
    sub.current_period_end = new_end
    sub.grace_until = None
    if "grace_days" in payload.model_fields_set:
        sub.grace_days = payload.grace_days
    sub.auto_renew = auto_renew
    sub.version += 1
    if org.status == OrgStatus.PAST_DUE.value and sub.status == SubscriptionStatus.ACTIVE.value:
        org.status = OrgStatus.ACTIVE.value

    change = {"from": old_end.isoformat() if old_end else None, "to": new_end.isoformat(), "grace_days": sub.grace_days,
              "auto_renew": sub.auto_renew, "shortened": shortening, "voided_invoice": voided}
    add_subscription_event(db, org_id, event, actor.admin.id, {**change, **(event_data or {}), "reason": payload.reason})
    await append_audit(db, action=action, admin_id=actor.admin.id, target_type="organization", target_id=org_id,
                       before=before, after={**_sub_snapshot(sub), "voided_invoice": voided}, reason=payload.reason, meta=meta)
    if shortening:
        await raise_alert(db, "subscription.shortened", AlertSeverity.WARNING,
                          f"{actor.admin.email} moved the end of organization {org_id}'s subscription earlier, to {new_end:%d %b %Y}",
                          {"by": actor.admin.email, "organization_id": org_id, "from": change["from"], "to": change["to"],
                           "reason": payload.reason})
    await commit_and_notify(db, redis_client, [org_id])
    return sub


async def make_open_ended(db: AsyncSession, redis_client: aioredis.Redis, actor: PlatformPrincipal, org_id: uuid.UUID,
                          payload: OpenEndedBody, meta: RequestMeta) -> Subscription:
    """Remove the end date: the business keeps full access with no end. Super admins only, behind step-up and four-eyes."""
    org = await load_org(db, org_id, lock=True)
    sub = await load_subscription(db, org_id, lock=True)
    check_version(sub, payload.version)
    _check_term_allowed(org, sub)
    if sub.status == SubscriptionStatus.TRIALING.value:
        raise Conflict("A trial cannot be made open-ended; activate it first", code="trialing")
    if sub.current_period_end is None:
        raise Conflict("The subscription already has no end date", code="already_open_ended")

    before = _sub_snapshot(sub)
    old_end = sub.current_period_end
    voided = await _void_stale_renewal(db, sub, old_end, None, actor.admin.id)
    sub.current_period_end = sub.grace_until = None
    sub.status, sub.auto_renew, sub.cancel_at_period_end = SubscriptionStatus.ACTIVE.value, False, False
    sub.version += 1
    if org.status == OrgStatus.PAST_DUE.value:
        org.status = OrgStatus.ACTIVE.value
    add_subscription_event(db, org_id, "made_open_ended", actor.admin.id,
                           {"from": old_end.isoformat(), "voided_invoice": voided, "reason": payload.reason})
    await append_audit(db, action="subscription.open_ended", admin_id=actor.admin.id, target_type="organization", target_id=org_id,
                       before=before, after={**_sub_snapshot(sub), "voided_invoice": voided}, reason=payload.reason, meta=meta)
    await raise_alert(db, "subscription.open_ended", AlertSeverity.CRITICAL,
                      f"{actor.admin.email} removed the end date of organization {org_id}'s subscription",
                      {"by": actor.admin.email, "organization_id": org_id, "from": old_end.isoformat(), "reason": payload.reason})
    await commit_and_notify(db, redis_client, [org_id])
    return sub


# --- support impersonation ----------------------------------------------------------------------------------------


async def reset_owner_password(db: AsyncSession, redis_client: aioredis.Redis, actor: PlatformPrincipal, org_id: uuid.UUID,
                               payload: OwnerPasswordResetBody, meta: RequestMeta) -> OwnerPasswordReset:
    """
    Give a locked-out owner a temporary password, shown once. Every session of theirs ends, any sign-in lockout on their
    username is lifted, and they must choose their own password at the next sign-in. Owners reset their own staff.
    """
    await load_org(db, org_id)
    stmt = select(StaffUser).where(StaffUser.organization_id == org_id, StaffUser.is_active.is_(True),
                                   StaffUser.role == Role.OWNER.value)
    if payload.staff_id:
        stmt = stmt.where(StaffUser.id == payload.staff_id)
    target = (await db.scalars(stmt.order_by(StaffUser.created_at).limit(1).with_for_update())).first()
    if target is None:
        raise NotFound("No matching active owner in this organization")
    temporary = generate_temporary_password()
    target.hashed_password = get_password_hash(temporary)
    target.must_change_password = True
    target.token_version += 1
    await append_audit(db, action="org.owner_password_reset", admin_id=actor.admin.id, target_type="organization",
                       target_id=org_id, after={"staff_id": str(target.id), "username": target.username},
                       reason=payload.reason, meta=meta)
    await raise_alert(db, "org.owner_password_reset", AlertSeverity.INFO,
                      f"{actor.admin.email} reset the owner password of organization {org_id}",
                      {"by": actor.admin.email, "organization_id": org_id, "reason": payload.reason})
    add_subscription_event(db, org_id, "owner_password_reset", actor.admin.id,
                           {"staff": target.username, "reason": payload.reason})
    await db.commit()
    await LoginRateLimiter(redis_client, scope="pwd-user", key=target.username).reset()  # let them sign in now
    return OwnerPasswordReset(staff_id=target.id, username=target.username, full_name=target.full_name,
                              temporary_password=temporary)


async def impersonate(db: AsyncSession, actor: PlatformPrincipal, org_id: uuid.UUID, payload: ImpersonateBody,
                      meta: RequestMeta) -> ImpersonationToken:
    """A short, read-only tenant token for support. Every use is audited and the token cannot write."""
    await load_org(db, org_id)
    stmt = select(StaffUser).where(StaffUser.organization_id == org_id, StaffUser.is_active.is_(True))
    if payload.staff_id:
        stmt = stmt.where(StaffUser.id == payload.staff_id)
    else:
        stmt = stmt.where(StaffUser.role == Role.OWNER.value).order_by(StaffUser.created_at)
    target = (await db.scalars(stmt.limit(1))).first()
    if target is None:
        raise NotFound("No matching active staff member in this organization")
    ttl = timedelta(minutes=payload.minutes)
    token = create_access_token(target.id, claims={**token_claims(target, "pwd"), "imp": str(actor.admin.id)}, expires_delta=ttl)
    await append_audit(db, action="org.impersonate", admin_id=actor.admin.id, target_type="organization", target_id=org_id,
                       after={"staff_id": str(target.id), "username": target.username, "minutes": payload.minutes},
                       reason=payload.reason, meta=meta)
    await raise_alert(db, "org.impersonation", AlertSeverity.INFO, f"{actor.admin.email} opened a read-only support session on organization {org_id}",
                      {"by": actor.admin.email, "organization_id": org_id, "reason": payload.reason})
    add_subscription_event(db, org_id, "impersonated", actor.admin.id, {"staff": target.username, "reason": payload.reason})
    await db.commit()
    return ImpersonationToken(access_token=token, expires_in=int(ttl.total_seconds()), staff_id=target.id, username=target.username)

