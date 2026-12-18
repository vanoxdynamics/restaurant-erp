"""
What an organization is currently allowed to do, derived from its status, subscription, plan and module overrides.

Access levels:
    full       everything its modules allow
    read_only  reads only: the subscription ended (lapsed past grace, trial over, paused, cancelled or missing) and
               SUBSCRIPTION_HARD_LOCK is off
    blocked    nothing: the operator suspended or cancelled the organization, or the subscription ended and
               SUBSCRIPTION_HARD_LOCK is on

`block_reason` says why access is not full; `access_ends_at` is the instant full access ends (future) or ended (past).

Results are cached in Redis for a short time and dropped explicitly (`invalidate_entitlements`) whenever
an operator changes an organization, so a change takes effect on the next request.
"""

import json
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Dict, FrozenSet, Optional

import redis.asyncio as aioredis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.business import KITCHEN_MODE_SCREEN, KITCHEN_TICKETS, effective_settings, kitchen_mode
from app.core.config import settings
from app.core.enums import BillingTerm, OrgStatus, SubscriptionStatus
from app.core.errors import Forbidden
from app.core.modules import ALL_MODULES, ModuleKey, core_modules_for, modules_for, resolve_dependencies
from app.models.organization import Organization
from app.models.subscription import OrganizationModule, Plan, PlanModule, PlatformModule, Subscription

SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
LEGACY_PLAN_CODE = "legacy_all_modules"

FULL, READ_ONLY, BLOCKED = "full", "read_only", "blocked"

# Why access is not full. The first two are the operator's switch; the rest mean the subscription ended.
SUSPENDED, ORGANIZATION_CANCELLED = "suspended", "organization_cancelled"
NO_SUBSCRIPTION, SUBSCRIPTION_EXPIRED, TRIAL_EXPIRED = "no_subscription", "subscription_expired", "trial_expired"
SUBSCRIPTION_CANCELLED, PAUSED = "subscription_cancelled", "paused"
ORGANIZATION_REASONS = frozenset({SUSPENDED, ORGANIZATION_CANCELLED})


def _cache_key(org_id: uuid.UUID) -> str:
    return f"entitlements:{org_id}"


def _now() -> datetime:
    return datetime.now(timezone.utc)


@dataclass(frozen=True)
class Entitlements:
    organization_id: str
    org_status: str
    access: str
    modules: FrozenSet[str]
    plan_code: Optional[str] = None
    subscription_status: Optional[str] = None  # effective (past_due once the period has lapsed)
    billing_term: Optional[str] = None
    current_period_end: Optional[datetime] = None
    trial_ends_at: Optional[datetime] = None
    grace_until: Optional[datetime] = None
    max_branches: Optional[int] = None
    max_staff: Optional[int] = None
    valid_until: Optional[datetime] = None  # next instant at which this result may change by itself
    block_reason: Optional[str] = None  # why access is not full (see the reason constants); None while full
    access_ends_at: Optional[datetime] = None  # when full access ends (future) or ended (past); None: open-ended/unknown
    category: str = "restaurant"  # business category (app.core.business)
    settings: Dict[str, bool] = field(default_factory=lambda: effective_settings(None))  # effective workflow settings

    def has_module(self, key: str) -> bool:
        return self.access != BLOCKED and key in self.modules

    def setting(self, key: str) -> bool:
        return bool(self.settings.get(key, False))

    @property
    def kitchen_mode(self) -> str:
        """
        none, print or screen (app.core.business). Computed, never stored or cached, so it always matches the settings and
        modules it comes from. Reads the module list rather than `has_module`: a blocked business is refused before it gets here.
        """
        return kitchen_mode(self.setting(KITCHEN_TICKETS), ModuleKey.KDS.value in self.modules)

    @property
    def kitchen_screen(self) -> bool:
        """The kitchen works from the kitchen display: kitchen accounts, kitchen stages and the kitchen's ticket list."""
        return self.kitchen_mode == KITCHEN_MODE_SCREEN

    def to_json(self) -> str:
        data: Dict[str, Any] = asdict(self)
        data["modules"] = sorted(self.modules)
        for k, v in data.items():
            if isinstance(v, datetime):
                data[k] = v.isoformat()
        return json.dumps(data)

    @classmethod
    def from_json(cls, raw: str) -> "Entitlements":
        data = json.loads(raw)
        data["modules"] = frozenset(data["modules"])
        for k in ("current_period_end", "trial_ends_at", "grace_until", "valid_until", "access_ends_at"):
            if data.get(k):
                data[k] = datetime.fromisoformat(data[k])
        return cls(**data)


def _earliest(*candidates: Optional[datetime]) -> Optional[datetime]:
    future = [c for c in candidates if c is not None]
    return min(future) if future else None


@dataclass(frozen=True)
class _SubscriptionState:
    access: str
    status: str  # effective status (past_due once the period has lapsed, expired once grace is over)
    grace_until: Optional[datetime] = None  # set once the period has ended and a grace window applies
    change_at: Optional[datetime] = None  # next instant this evaluation changes by itself
    block_reason: Optional[str] = None
    access_ends_at: Optional[datetime] = None


def _ended() -> str:
    """Access once a subscription has ended: blocked outright under the hard lock, read-only otherwise."""
    return BLOCKED if settings.SUBSCRIPTION_HARD_LOCK else READ_ONLY


def grace_end(sub: Subscription, period_end: datetime) -> datetime:
    """Last instant of full access after `period_end`: an explicit `grace_until`, else the business's or platform's days."""
    if sub.grace_until is not None:
        return sub.grace_until
    days = sub.grace_days if sub.grace_days is not None else settings.SUBSCRIPTION_GRACE_DAYS
    return period_end + timedelta(days=days)


_INACTIVE_REASONS = {
    SubscriptionStatus.CANCELLED.value: SUBSCRIPTION_CANCELLED,
    SubscriptionStatus.EXPIRED.value: SUBSCRIPTION_EXPIRED,
    SubscriptionStatus.PAUSED.value: PAUSED,
}


def _evaluate_subscription(sub: Subscription, now: datetime) -> _SubscriptionState:
    """How much access a subscription gives at `now`. Time alone decides: no worker has to run for access to end."""
    status = sub.status
    if status in _INACTIVE_REASONS:
        return _SubscriptionState(_ended(), status, block_reason=_INACTIVE_REASONS[status])

    if status == SubscriptionStatus.TRIALING.value:  # a trial gets no grace: nothing was paid
        ends = sub.trial_ends_at
        if ends is not None and now > ends:
            return _SubscriptionState(_ended(), SubscriptionStatus.EXPIRED.value, block_reason=TRIAL_EXPIRED,
                                      access_ends_at=ends)
        return _SubscriptionState(FULL, status, change_at=ends, access_ends_at=ends)

    # active / past_due: paid through current_period_end, then a grace window.
    end = sub.current_period_end
    if end is None:  # open-ended (legacy)
        return _SubscriptionState(FULL, status)
    if sub.cancel_at_period_end:  # the customer asked to leave: no grace once the paid period is over
        if now <= end:
            return _SubscriptionState(FULL, status, change_at=end, access_ends_at=end)
        return _SubscriptionState(_ended(), SubscriptionStatus.EXPIRED.value, block_reason=SUBSCRIPTION_EXPIRED,
                                  access_ends_at=end)
    grace = grace_end(sub, end)
    if now <= end:
        return _SubscriptionState(FULL, status, change_at=end, access_ends_at=grace)
    if now <= grace:
        return _SubscriptionState(FULL, SubscriptionStatus.PAST_DUE.value, grace_until=grace, change_at=grace,
                                  access_ends_at=grace)
    return _SubscriptionState(_ended(), SubscriptionStatus.EXPIRED.value, grace_until=grace,
                              block_reason=SUBSCRIPTION_EXPIRED, access_ends_at=grace)


def evaluate_access(org_status: str, sub: Optional[Subscription], now: datetime) -> _SubscriptionState:
    """The whole access rule for one business: the operator's switch first, then its subscription (None: it has none)."""
    if org_status in (OrgStatus.SUSPENDED.value, OrgStatus.CANCELLED.value):
        cancelled = org_status == OrgStatus.CANCELLED.value
        return _SubscriptionState(BLOCKED, org_status, block_reason=ORGANIZATION_CANCELLED if cancelled else SUSPENDED)
    if sub is None:  # fail closed: never full access
        return _SubscriptionState(_ended(), "none", block_reason=NO_SUBSCRIPTION)
    return _evaluate_subscription(sub, now)


# What an operator looks for in the subscriber list.
ENDING_SOON, IN_GRACE, LOCKED, NO_END_DATE = "ending_soon", "in_grace", "locked", "no_end_date"
ENDING_SOON_DAYS = 7


def in_access_state(wanted: str, state: _SubscriptionState, now: datetime) -> bool:
    """
    Whether an evaluated business belongs in one of the operator's views. `locked` means its subscription ended, so it
    also lists the businesses that are only read-only while SUBSCRIPTION_HARD_LOCK is off (they would be locked with it on);
    a suspended business is not in it, since it is the operator's switch and not the subscription that keeps it out.
    """
    if wanted == LOCKED:
        return state.block_reason is not None and state.block_reason not in ORGANIZATION_REASONS
    if state.access != FULL:
        return False
    if wanted == IN_GRACE:
        return state.grace_until is not None
    if wanted == NO_END_DATE:
        return state.access_ends_at is None
    if wanted == ENDING_SOON:  # change_at is the end of the period (or trial) until that has passed
        return state.grace_until is None and state.change_at is not None and state.change_at <= now + timedelta(days=ENDING_SOON_DAYS)
    raise ValueError(f"unknown access state {wanted!r}")


async def compute_entitlements(db: AsyncSession, org_id: uuid.UUID) -> Entitlements:
    now = _now()
    org = await db.get(Organization, org_id)
    if org is None or org.status in (OrgStatus.SUSPENDED.value, OrgStatus.CANCELLED.value):
        org_status = org.status if org else OrgStatus.SUSPENDED.value
        return Entitlements(
            organization_id=str(org_id), org_status=org_status, access=BLOCKED, modules=frozenset(),
            block_reason=evaluate_access(org_status, None, now).block_reason,
        )
    business = {"category": org.category, "settings": effective_settings(org.category, org.settings)}

    sub = await db.scalar(select(Subscription).where(Subscription.organization_id == org_id))
    state = evaluate_access(org.status, sub, now)
    if sub is None:  # no subscription on record: core modules only
        return Entitlements(
            organization_id=str(org_id), org_status=org.status, access=state.access, modules=core_modules_for(org.category),
            block_reason=state.block_reason, **business,
        )

    plan = await db.get(Plan, sub.plan_id)
    plan_keys = frozenset(
        (await db.scalars(select(PlanModule.module_key).where(PlanModule.plan_id == sub.plan_id))).all()
    ) if plan is not None and plan.is_active else frozenset()

    enabled = set(plan_keys)
    expiries = []
    for override in (await db.scalars(select(OrganizationModule).where(OrganizationModule.organization_id == org_id))).all():
        if override.expires_at is not None:
            if override.expires_at <= now:
                continue  # lapsed override: the plan decides again
            expiries.append(override.expires_at)
        (enabled.add if override.enabled else enabled.discard)(override.module_key)
    # Platform-wide kill switch beats plans and overrides (but never core modules).
    killed = frozenset((await db.scalars(select(PlatformModule.module_key).where(PlatformModule.enabled.is_(False)))).all())
    # Core modules cannot be switched off; everything else must have its dependencies on. A business only ever gets the
    # modules of its own type, whatever its plan or overrides list.
    modules = resolve_dependencies(((frozenset(enabled) - killed) | core_modules_for(org.category)) & modules_for(org.category))

    return Entitlements(
        organization_id=str(org_id),
        org_status=org.status,
        access=state.access,
        modules=modules,
        plan_code=plan.code if plan else None,
        subscription_status=state.status,
        billing_term=sub.billing_term,
        current_period_end=sub.current_period_end,
        trial_ends_at=sub.trial_ends_at,
        grace_until=state.grace_until,
        max_branches=sub.max_branches_override if sub.max_branches_override is not None else (plan.max_branches if plan else None),
        max_staff=sub.max_staff_override if sub.max_staff_override is not None else (plan.max_staff if plan else None),
        valid_until=_earliest(state.change_at, *expiries),
        block_reason=state.block_reason,
        access_ends_at=state.access_ends_at,
        **business,
    )


async def cached_entitlements(redis_client: aioredis.Redis, org_id: uuid.UUID) -> Optional[Entitlements]:
    """The cached result while it is still valid, or None (absent, expired, unreadable or Redis unavailable)."""
    try:
        raw = await redis_client.get(_cache_key(org_id))
        if raw:
            cached = Entitlements.from_json(raw)
            if cached.valid_until is None or cached.valid_until > _now():
                return cached
    except (aioredis.RedisError, ValueError, TypeError, KeyError):
        pass
    return None


async def get_entitlements(
    db: AsyncSession, org_id: uuid.UUID, redis_client: Optional[aioredis.Redis] = None
) -> Entitlements:
    """Cached lookup. Redis trouble never blocks a request: it falls back to the database."""
    if redis_client is not None:
        cached = await cached_entitlements(redis_client, org_id)
        if cached is not None:
            return cached

    result = await compute_entitlements(db, org_id)
    if redis_client is not None:
        ttl = settings.ENTITLEMENT_CACHE_SECONDS
        if result.valid_until is not None:
            ttl = max(1, min(ttl, int((result.valid_until - _now()).total_seconds())))
        try:
            await redis_client.set(_cache_key(org_id), result.to_json(), ex=ttl)
        except aioredis.RedisError:
            pass
    return result


async def invalidate_entitlements(redis_client: aioredis.Redis, org_id: uuid.UUID) -> None:
    """Call after any change to an organization, its subscription, plan or module overrides."""
    await redis_client.delete(_cache_key(org_id))


async def invalidate_all_entitlements(redis_client: aioredis.Redis) -> None:
    """Drop every organization's cached entitlements (platform-wide changes: kill switch, plan edits)."""
    keys = [k async for k in redis_client.scan_iter(match="entitlements:*", count=500)]
    if keys:
        await redis_client.delete(*keys)


INACTIVE_MESSAGE = "This business's account is inactive. Please contact the owner."


def blocked_error(ent: Entitlements, *, owner: bool = False) -> Forbidden:
    """
    The refusal for a blocked organization: the operator's switch, or a subscription that has ended. Only the owner is told
    why, when, and whom to call; everyone else gets `{reason: "inactive"}` and no dates, plan or price.
    """
    suspended = ent.block_reason is None or ent.block_reason in ORGANIZATION_REASONS
    code = "organization_suspended" if suspended else "subscription_ended"
    if not owner:
        return Forbidden(INACTIVE_MESSAGE, code=code, details={"reason": "inactive"})
    contact = settings.PLATFORM_SUPPORT_CONTACT
    if suspended:
        return Forbidden("This business has been suspended", code=code,
                         details={"reason": ent.block_reason or SUSPENDED, "support_contact": contact})
    ended = ent.access_ends_at
    return Forbidden(f"Your subscription ended on {ended:%d %b %Y}" if ended else "Your subscription has ended", code=code,
                     details={"reason": ent.block_reason, "ended_at": ended.isoformat() if ended else None,
                              "support_contact": contact})


def enforce_access(ent: Entitlements, method: str, *, owner: bool = False) -> None:
    """Refuse a blocked organization outright, and writes to a read-only one. `owner` decides how much the refusal says."""
    if ent.access == BLOCKED:
        raise blocked_error(ent, owner=owner)
    if ent.access == READ_ONLY and method.upper() not in SAFE_METHODS:
        raise Forbidden("The subscription is not active; this account is read-only", code="subscription_inactive",
                        details={"subscription_status": ent.subscription_status})


def enforce_module(ent: Entitlements, module_key: str) -> None:
    if not ent.has_module(module_key):
        raise Forbidden("This module is not enabled for your subscription", code="module_disabled",
                        details={"module": module_key})


def enforce_limit(current: int, limit: Optional[int], what: str) -> None:
    if limit is not None and current >= limit:
        raise Forbidden(f"Your plan allows at most {limit} {what}", code="plan_limit_reached",
                        details={"limit": limit, "resource": what})


async def ensure_legacy_subscription(db: AsyncSession, org: Organization) -> Subscription:
    """Attach the all-modules, non-expiring legacy plan to an organization that has no subscription."""
    existing = await db.scalar(select(Subscription).where(Subscription.organization_id == org.id))
    if existing is not None:
        return existing
    plan = await db.scalar(select(Plan).where(Plan.code == LEGACY_PLAN_CODE))
    if plan is None:
        plan = Plan(code=LEGACY_PLAN_CODE, name="Legacy (all modules)")
        db.add(plan)
        await db.flush()
        db.add_all(PlanModule(plan_id=plan.id, module_key=key) for key in sorted(ALL_MODULES))
    sub = Subscription(
        organization_id=org.id, plan_id=plan.id, billing_term=BillingTerm.YEARLY.value,
        status=SubscriptionStatus.ACTIVE.value, price_amount=Decimal("0.00"),
    )
    db.add(sub)
    await db.flush()
    return sub
