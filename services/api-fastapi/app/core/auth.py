"""
Authentication dependencies and role-based access control.

Permission matrix (enforced with `require_roles` on each route):

| Action                                   | Roles                                              |
|------------------------------------------|----------------------------------------------------|
| Catalog / floor / branch writes, staff   | owner, manager                                     |
| 86 toggle                                | owner, manager, captain, kitchen                   |
| Create order, add items, fire KOT        | owner, manager, captain, waiter, cashier           |
| KOT status update                        | owner, manager, kitchen                            |
| KOT void, order/item cancel, bill void   | manager+ directly; others with a manager approver_pin |
| Bills and payments                       | owner, manager, cashier                            |
| Shifts                                   | own shift: cashier, waiter, captain, manager        |
| Analytics, audit log                     | owner, manager (password session)                  |
"""

import logging
import time
import uuid
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any, Callable, Coroutine, Dict, FrozenSet, Iterable, Optional

import redis.asyncio as aioredis
from fastapi import Depends, Header, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.database import get_db, scope_session
from app.core.entitlements import BLOCKED, SAFE_METHODS, blocked_error, enforce_access, enforce_module, get_entitlements
from app.core.enums import MANAGER_ROLES, ROLE_RANK, BusinessCategory, Role
from app.core.errors import ApprovalRequired, Forbidden, NotFound, Unauthorized
from app.core.redis import get_redis
from app.core.security import DUMMY_HASH, compute_pin_lookup, decode_access_token, verify_pin
from app.models.devices import Device
from app.models.floor import Branch
from app.models.staff import StaffUser

logger = logging.getLogger(__name__)

bearer = HTTPBearer(auto_error=False)

# A device token proves a tablet was linked to a branch by a manager. It is not a user session:
# it carries no user, so it only unlocks the pre-login staff list.
DEVICE_TOKEN_TYPE = "device"


@dataclass(frozen=True)
class CurrentUser:
    id: uuid.UUID
    branch_id: Optional[uuid.UUID]
    role: Role
    username: str
    full_name: str
    auth_method: str  # "pwd" | "pin"
    organization_id: uuid.UUID
    # Owners act across branches, but only those of their own organization.
    org_branch_ids: FrozenSet[uuid.UUID] = field(default_factory=frozenset)
    # Set when a platform operator is looking at this account (support impersonation): strictly read-only.
    impersonated_by: Optional[uuid.UUID] = None
    # Set when the caller is a linked device acting as the branch's print station, not a person (see require_print_station).
    device_id: Optional[str] = None
    # The password is a temporary one; see get_current_user.
    must_change_password: bool = False

    @property
    def staff_id(self) -> Optional[uuid.UUID]:
        """The person to attribute an action to; None when a device acted on its own."""
        return None if self.device_id else self.id

    @property
    def held_for_password_change(self) -> bool:
        """
        A password session on a temporary password: held back until it is replaced. A PIN session is not (the temporary thing
        is the password, and the till cannot change it), nor is a support session (it looks at the account as it is).
        """
        return self.must_change_password and self.auth_method == "pwd" and self.impersonated_by is None

    @property
    def is_manager(self) -> bool:
        return self.role in MANAGER_ROLES

    @property
    def is_owner(self) -> bool:
        return self.role == Role.OWNER


def token_claims(user: StaffUser, auth_method: str) -> Dict[str, Any]:
    return {
        "org": str(user.organization_id),
        "role": user.role,
        "branch_id": str(user.branch_id) if user.branch_id else None,
        "tv": user.token_version,
        "amr": auth_method,
    }


def _impersonator(payload: Dict[str, Any]) -> Optional[uuid.UUID]:
    try:
        return uuid.UUID(payload["imp"]) if payload.get("imp") else None
    except ValueError:
        return None


# A signed-out session's token id, kept until the token would have expired anyway (see revoke_session_token).
REVOKED_TOKEN_PREFIX = "revoked-jti:"


async def revoke_session_token(redis_client: aioredis.Redis, payload: Dict[str, Any]) -> None:
    """End one session now instead of at its expiry. The person's other sessions carry on (unlike a token_version bump)."""
    jti, exp = payload.get("jti"), payload.get("exp")
    if not jti or not exp:
        return
    ttl = int(exp - time.time())
    if ttl > 0:
        await redis_client.set(f"{REVOKED_TOKEN_PREFIX}{jti}", "1", ex=ttl)


async def _is_revoked(redis_client: aioredis.Redis, payload: Dict[str, Any]) -> bool:
    """
    Whether this session was signed out. Fails open while Redis is unreachable, like the entitlement cache: an outage must not
    sign every till out. A signed-out token may then work until Redis is back; token_version revocation is unaffected.
    """
    jti = payload.get("jti")
    if not jti:
        return False
    try:
        return bool(await redis_client.exists(f"{REVOKED_TOKEN_PREFIX}{jti}"))
    except aioredis.RedisError:
        logger.warning("Could not check the session denylist; letting the token through", exc_info=True)
        return False


async def resolve_token(db: AsyncSession, token: Optional[str], redis_client: aioredis.Redis) -> CurrentUser:
    """Validate a bearer token and load its active user. Shared by HTTP and WebSocket auth."""
    if not token:
        raise Unauthorized("Missing bearer token")
    payload = decode_access_token(token)
    # Staff sessions carry no `typ`; anything typed (a device token, an offline lease) is never a login.
    if payload is None or payload.get("typ") is not None:
        raise Unauthorized("Invalid or expired token")
    if await _is_revoked(redis_client, payload):
        raise Unauthorized("Session is no longer valid")
    try:
        user_id = uuid.UUID(payload["sub"])
    except (KeyError, ValueError) as exc:
        raise Unauthorized("Invalid token subject") from exc

    user = await db.get(StaffUser, user_id)
    if user is None or not user.is_active or payload.get("tv") != user.token_version:
        raise Unauthorized("Session is no longer valid")

    claimed_org = payload.get("org")
    if claimed_org is not None and claimed_org != str(user.organization_id):
        raise Unauthorized("Session is no longer valid")

    org_branch_ids: FrozenSet[uuid.UUID] = frozenset()
    if user.role == Role.OWNER.value:
        org_branch_ids = frozenset(
            await db.scalars(select(Branch.id).where(Branch.organization_id == user.organization_id))
        )

    return CurrentUser(
        id=user.id,
        organization_id=user.organization_id,
        org_branch_ids=org_branch_ids,
        branch_id=user.branch_id,
        role=Role(user.role),
        username=user.username,
        full_name=user.full_name,
        auth_method=payload.get("amr", "pwd"),
        impersonated_by=_impersonator(payload),
        must_change_password=user.must_change_password,
    )


async def require_device_branch(x_device_token: Optional[str] = Header(default=None)) -> uuid.UUID:
    """Branch of the linked device making this pre-login request (X-Device-Token)."""
    payload = decode_access_token(x_device_token) if x_device_token else None
    if payload is None or payload.get("typ") != DEVICE_TOKEN_TYPE:
        raise Unauthorized("This device is not linked to a branch", code="device_not_linked")
    try:
        return uuid.UUID(payload["branch_id"])
    except (KeyError, ValueError) as exc:
        raise Unauthorized("This device is not linked to a branch", code="device_not_linked") from exc


# How stale `last_seen_at` may get before a request from the device writes it again (a polling device must not write each time).
LAST_SEEN_RESOLUTION = timedelta(minutes=5)


def _device_not_linked() -> Unauthorized:
    return Unauthorized("This device is not linked to a branch", code="device_not_linked")


async def load_device(db: AsyncSession, x_device_token: Optional[str]) -> Device:
    """
    The record of the linked device presenting `x_device_token`, refusing a revoked one. A device linked before devices were
    records has a valid token and no record: its record is made on its first request, the only place one is made besides
    linking.
    """
    branch_id = await require_device_branch(x_device_token)
    payload = decode_access_token(x_device_token) or {}
    device_id = str(payload.get("sub") or "")
    if not device_id:
        raise _device_not_linked()

    device = await db.scalar(select(Device).where(Device.device_id == device_id))
    changed = device is None
    if device is None:
        if await db.get(Branch, branch_id) is None:
            raise _device_not_linked()
        await db.execute(
            insert(Device).values(id=uuid.uuid4(), branch_id=branch_id, device_id=device_id)
            .on_conflict_do_nothing(index_elements=[Device.device_id])
        )
        device = await db.scalar(
            select(Device).where(Device.device_id == device_id).execution_options(populate_existing=True))
    if device is None or device.revoked_at is not None or device.branch_id != branch_id:
        await db.rollback()
        raise Unauthorized("This device has been cut off; link it again with a new setup code", code="device_revoked")

    now = utcnow()
    if device.last_seen_at is None or now - device.last_seen_at > LAST_SEEN_RESOLUTION:
        device.last_seen_at = now
        changed = True
    if changed:
        await db.commit()
    return device


async def require_device(
    x_device_token: Optional[str] = Header(default=None),
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
) -> Device:
    """
    The linked device making this request (X-Device-Token), as a record. 401 `device_revoked` once it has been cut off, and
    403 `organization_suspended` / `subscription_ended` while its business is locked, so a locked shop's tablet no longer
    lists staff names or its branch. A read-only business still gets through: its staff can sign in and read.
    """
    device = await load_device(db, x_device_token)
    branch = await db.get(Branch, device.branch_id)
    if branch is None:
        raise _device_not_linked()
    await scope_session(db, branch.organization_id)
    ent = await get_entitlements(db, branch.organization_id, redis_client)
    if ent.access == BLOCKED:
        raise blocked_error(ent)
    return device


async def require_sending_device(
    x_device_token: Optional[str] = Header(default=None), db: AsyncSession = Depends(get_db),
) -> Device:
    """
    The linked device handing over sales it made offline. Unlike `require_device` it gets through while its business is locked:
    those sales are made and paid, and refusing them would lose them. A revoked device is still refused.
    """
    device = await load_device(db, x_device_token)
    branch = await db.get(Branch, device.branch_id)
    if branch is None:
        raise _device_not_linked()
    await scope_session(db, branch.organization_id)
    return device


async def require_print_station(
    request: Request,
    x_device_token: Optional[str] = Header(default=None),
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
) -> CurrentUser:
    """
    The branch's counter device printing KOTs on its own (X-Device-Token), so printing carries on while no one is signed in
    on it. It acts only within its branch and organization, and only on the print-station endpoints that use this dependency.
    """
    device = await load_device(db, x_device_token)
    branch = await db.get(Branch, device.branch_id)
    if branch is None or not branch.is_active:
        raise _device_not_linked()
    await scope_session(db, branch.organization_id)
    enforce_access(await get_entitlements(db, branch.organization_id, redis_client), request.method)
    device_id = device.device_id
    return CurrentUser(
        id=uuid.uuid5(uuid.NAMESPACE_OID, f"device:{device_id}"),  # stable per device (idempotency); never stored as a person
        branch_id=branch.id,
        role=Role.CASHIER,
        username=f"device:{device_id}",
        full_name="Counter print station",
        auth_method="device",
        organization_id=branch.organization_id,
        device_id=device_id,
    )


async def get_current_user_pending_change(
    request: Request,
    creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer),
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
) -> CurrentUser:
    """
    Authenticate, then apply the organization's subscription state (suspended / read-only). Lets through someone who still has
    to change a temporary password: only the profile and the change-password endpoint use this; everything else uses
    `get_current_user`.
    """
    user = await resolve_token(db, creds.credentials if creds else None, redis_client)
    await scope_session(db, user.organization_id)  # database-level backstop: this request can only see its own organization
    if user.impersonated_by is not None and request.method.upper() not in SAFE_METHODS:
        raise Forbidden("Support sessions are read-only", code="impersonation_read_only")
    enforce_access(await get_entitlements(db, user.organization_id, redis_client), request.method, owner=user.is_owner)
    return user


async def get_current_user(user: CurrentUser = Depends(get_current_user_pending_change)) -> CurrentUser:
    """The signed-in user, once any temporary password has been replaced (403 `password_change_required` until then)."""
    if user.held_for_password_change:
        raise Forbidden("Choose a new password before you continue", code="password_change_required")
    return user


def require_module(module_key: str) -> Callable[..., Coroutine[Any, Any, CurrentUser]]:
    """Dependency factory: the caller's organization must have `module_key` enabled."""

    async def dependency(
        user: CurrentUser = Depends(get_current_user),
        db: AsyncSession = Depends(get_db),
        redis_client: aioredis.Redis = Depends(get_redis),
    ) -> CurrentUser:
        enforce_module(await get_entitlements(db, user.organization_id, redis_client), str(module_key))
        return user

    return dependency


# Which business types each shared workflow is for (the dress-shop and hardware modules gate themselves).
KITCHEN_CATEGORIES = (BusinessCategory.RESTAURANT, BusinessCategory.CAFE)  # tables, KOTs, the kitchen print station
COUNTER_CATEGORIES = (*KITCHEN_CATEGORIES, BusinessCategory.GROCERY, BusinessCategory.RETAIL)  # orders and bills
SHOP_CATEGORIES = (BusinessCategory.CAFE, BusinessCategory.GROCERY, BusinessCategory.RETAIL)  # barcode lookup, CSV import


async def _check_category(db: AsyncSession, redis_client: aioredis.Redis, org_id: uuid.UUID, allowed: set) -> None:
    category = (await get_entitlements(db, org_id, redis_client)).category or BusinessCategory.RESTAURANT.value
    if category not in allowed:
        raise NotFound("Resource not found", code="wrong_business_category")


def require_category(*categories: BusinessCategory) -> Callable[..., Coroutine[Any, Any, CurrentUser]]:
    """The caller's organization must be one of these business categories (404 otherwise, so other shops cannot probe)."""
    allowed = {c.value for c in categories}

    async def dependency(
        user: CurrentUser = Depends(get_current_user),
        db: AsyncSession = Depends(get_db),
        redis_client: aioredis.Redis = Depends(get_redis),
    ) -> CurrentUser:
        await _check_category(db, redis_client, user.organization_id, allowed)
        return user

    return dependency


def require_station_category(*categories: BusinessCategory) -> Callable[..., Coroutine[Any, Any, CurrentUser]]:
    """`require_category` for the counter print station, which signs in as a linked device rather than a person."""
    allowed = {c.value for c in categories}

    async def dependency(
        station: CurrentUser = Depends(require_print_station),
        db: AsyncSession = Depends(get_db),
        redis_client: aioredis.Redis = Depends(get_redis),
    ) -> CurrentUser:
        await _check_category(db, redis_client, station.organization_id, allowed)
        return station

    return dependency


def module_flag(module_key: str) -> Callable[..., Coroutine[Any, Any, bool]]:
    """Dependency factory yielding whether the caller's organization has `module_key` (never raises)."""

    async def dependency(
        user: CurrentUser = Depends(get_current_user),
        db: AsyncSession = Depends(get_db),
        redis_client: aioredis.Redis = Depends(get_redis),
    ) -> bool:
        return (await get_entitlements(db, user.organization_id, redis_client)).has_module(str(module_key))

    return dependency


async def current_kitchen_mode(
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
) -> str:
    """How the caller's kitchen gets its orders: none, print or screen (set per business in the platform console)."""
    return (await get_entitlements(db, user.organization_id, redis_client)).kitchen_mode


def require_roles_unless_kitchen_screen(
    roles: Iterable[Role], *, also_without_screen: Iterable[Role] = ()
) -> Callable[..., Coroutine[Any, Any, CurrentUser]]:
    """
    `roles` may always act. The `also_without_screen` roles may act too while the business does not run the kitchen display
    (its kitchen mode is print or none): a place with printed KOTs, or none at all, is small enough that the waiter takes payment.
    """
    base, extra = set(roles), set(also_without_screen)

    async def dependency(
        user: CurrentUser = Depends(get_current_user),
        db: AsyncSession = Depends(get_db),
        redis_client: aioredis.Redis = Depends(get_redis),
    ) -> CurrentUser:
        allowed = set(base)
        if extra and not (await get_entitlements(db, user.organization_id, redis_client)).kitchen_screen:
            allowed |= extra
        if user.role not in allowed:
            raise Forbidden("Your role is not allowed to perform this action")
        return user

    return dependency


def require_roles(*roles: Role, password_session: bool = False) -> Callable[..., Coroutine[Any, Any, CurrentUser]]:
    """Dependency factory: the current user must hold one of `roles`."""
    allowed = set(roles)

    async def dependency(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
        if user.role not in allowed:
            raise Forbidden("Your role is not allowed to perform this action")
        if password_session and user.auth_method != "pwd":
            raise Forbidden("This action requires a password login", code="password_login_required")
        return user

    return dependency


def can_access_branch(user: CurrentUser, branch_id: uuid.UUID) -> bool:
    if user.is_owner:
        return branch_id in user.org_branch_ids
    return user.branch_id == branch_id


def require_branch_access(user: CurrentUser, branch_id: uuid.UUID, *, hide: bool = True) -> None:
    """Owners may act on any branch; everyone else only on their own. Reads raise 404 to avoid leaking existence."""
    if not can_access_branch(user, branch_id):
        if hide:
            raise NotFound("Resource not found")
        raise Forbidden("You do not have access to this branch")


def resolve_branch_id(user: CurrentUser, requested: Optional[uuid.UUID]) -> uuid.UUID:
    """Branch a request applies to: explicit (authorized) or the user's own."""
    if requested is not None:
        require_branch_access(user, requested, hide=False)
        return requested
    if user.branch_id is None:
        raise Forbidden("branch_id is required for users without a home branch", code="branch_required")
    return user.branch_id


def outranks(actor: CurrentUser, target_role: Role) -> bool:
    return actor.is_owner or ROLE_RANK[actor.role] > ROLE_RANK[target_role]


async def find_staff_by_pin(db: AsyncSession, branch_id: uuid.UUID, pin: str) -> Optional[StaffUser]:
    """Look up an active staff member by PIN within a branch, with constant-ish timing on misses."""
    lookup = compute_pin_lookup(branch_id, pin)
    user = await db.scalar(
        select(StaffUser).where(
            StaffUser.branch_id == branch_id,
            StaffUser.pin_lookup == lookup,
            StaffUser.is_active.is_(True),
        )
    )
    if user is None:
        verify_pin(pin, DUMMY_HASH)
        return None
    if not verify_pin(pin, user.hashed_pin):
        return None
    return user


async def resolve_approver(
    db: AsyncSession,
    user: CurrentUser,
    branch_id: uuid.UUID,
    approver_pin: Optional[str],
    redis_client: Any = None,
) -> uuid.UUID:
    """
    Return the id of the manager authorizing a sensitive action.
    Managers/owners approve their own actions; others must supply a manager's PIN for the branch.
    """
    if user.is_manager:
        return user.id
    if not approver_pin:
        raise ApprovalRequired("Manager approval is required for this action")

    from app.core.rate_limit import LoginRateLimiter  # local import avoids a cycle via redis

    limiter = LoginRateLimiter(redis_client, scope="approval", key=str(branch_id)) if redis_client else None
    if limiter:
        await limiter.check()
    approver = await find_staff_by_pin(db, branch_id, approver_pin)
    if approver is None or Role(approver.role) not in MANAGER_ROLES:
        if limiter:
            await limiter.record_failure()
        raise ApprovalRequired("Manager approval PIN is invalid")
    if limiter:
        await limiter.reset()
    return approver.id
