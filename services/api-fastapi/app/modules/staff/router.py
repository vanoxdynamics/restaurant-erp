import uuid
from typing import List, Optional, Union

import redis.asyncio as aioredis
from fastapi import APIRouter, Depends, Request, status
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import (
    CurrentUser, bearer, get_current_user, get_current_user_pending_change, require_device, require_roles,
    require_roles_unless_kitchen_screen, resolve_branch_id, revoke_session_token,
)
from app.core.security import decode_access_token
from app.core.database import get_db
from app.core.enums import Role, ShiftStatus
from app.core.errors import Forbidden, NotFound
from app.core.lookups import get_or_404
from app.core.pagination import PageParams, page_params
from app.core.redis import get_redis
from app.models.devices import Device
from app.models.floor import Branch
from app.models.staff import Shift, StaffUser
from app.modules.staff import service
from app.schemas.common import Page
from app.schemas.staff import (
    CashDayClose,
    ChangePasswordRequest,
    CashDayOpen,
    CashDayRead,
    DeviceBranchRead,
    DeviceLinkRequest,
    DeviceSetupCode,
    DeviceSetupCodeCreate,
    DeviceTokenResponse,
    PINAuthRequest,
    PasswordLoginRequest,
    PinResetRequest,
    RosterEntry,
    ShiftCloseRequest,
    ShiftHistoryRead,
    ShiftOpenRequest,
    ShiftRead,
    ShiftReadManager,
    StaffUserCreate,
    StaffUserRead,
    StaffUserUpdate,
    TemporaryPassword,
    TokenResponse,
)

router = APIRouter(prefix="/staff", tags=["Staff, RBAC & Shifts"])

managers = require_roles(Role.OWNER, Role.MANAGER, password_session=True)
shift_roles = require_roles(Role.OWNER, Role.MANAGER, Role.CASHIER, Role.CAPTAIN, Role.WAITER)


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _shift_view(user: CurrentUser, shift: Shift) -> Union[ShiftRead, ShiftReadManager]:
    # Cashiers never see expected cash: keeps the drop blind.
    if user.is_manager:
        return ShiftReadManager.model_validate(shift)
    return ShiftRead.model_validate(shift)


@router.post("/auth/pin", response_model=TokenResponse)
async def login_with_pin(
    payload: PINAuthRequest,
    device: Device = Depends(require_device),
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
):
    """
    PIN sign-in for the person picked on a linked tablet's 'who is working' screen. Needs the X-Device-Token a manager issued
    (401 `device_not_linked` / `device_revoked` without one): the branch is the device's, never the caller's say.
    """
    return await service.login_with_pin(db, redis_client, payload, device)


@router.get("/auth/device", response_model=DeviceBranchRead)
async def device_branch(device: Device = Depends(require_device), db: AsyncSession = Depends(get_db)):
    """The linked tablet's branch with its current name, so a rename in the admin app reaches the POS. Needs X-Device-Token."""
    branch = await db.get(Branch, device.branch_id)
    return DeviceBranchRead(branch_id=branch.id, branch_name=branch.name, branch_code=branch.code)


@router.get("/auth/roster", response_model=List[RosterEntry])
async def sign_in_roster(
    device: Device = Depends(require_device),
    db: AsyncSession = Depends(get_db),
):
    """Names and roles for the POS 'who is working' screen. Needs the X-Device-Token a manager issued (401 once revoked)."""
    category = await service.branch_category(db, device.branch_id)
    staff = await service.staff_roster(db, device.branch_id)
    return [RosterEntry.model_validate(s).model_copy(update={"category": category}) for s in staff]


@router.post("/devices/setup-codes", response_model=DeviceSetupCode, status_code=status.HTTP_201_CREATED)
async def create_device_setup_code(
    payload: DeviceSetupCodeCreate,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
):
    """Make a one-time code (valid 15 minutes) that links a new tablet to a branch."""
    return await service.create_device_setup_code(db, redis_client, user, payload)


@router.post("/devices/link", response_model=DeviceTokenResponse)
async def link_device(
    payload: DeviceLinkRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
):
    """A new tablet trades its setup code for a device token. No sign-in: the code is the proof."""
    return await service.link_device(db, redis_client, payload, _client_ip(request))


@router.post("/auth/login", response_model=TokenResponse)
async def login_with_password(
    payload: PasswordLoginRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
):
    """Standard username/password authentication for managers and owners."""
    return await service.login_with_password(db, redis_client, payload, _client_ip(request))


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer),
    redis_client: aioredis.Redis = Depends(get_redis),
):
    """
    Sign out: this session's token stops working now, not at its expiry. The person's other sessions (another tablet, the admin
    app) carry on; use revoke-sessions to end those. Always 204, also for a missing or already-invalid token, and it needs no
    active business or account, so signing out always works.
    """
    payload = decode_access_token(creds.credentials) if creds else None
    if payload is not None and payload.get("typ") is None:
        await revoke_session_token(redis_client, payload)


@router.post("/auth/change-password", response_model=TokenResponse)
async def change_password(
    payload: ChangePasswordRequest,
    user: CurrentUser = Depends(get_current_user_pending_change),
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
):
    """Choose a new password (also the way out of a temporary one). Returns a fresh session; all older ones end."""
    if user.impersonated_by is not None:
        raise Forbidden("Support sessions are read-only", code="impersonation_read_only")
    return await service.change_password(db, redis_client, user, payload)


@router.get("/me", response_model=StaffUserRead)
async def get_me(user: CurrentUser = Depends(get_current_user_pending_change), db: AsyncSession = Depends(get_db)):
    """Current user profile."""
    return await db.get(StaffUser, user.id)


@router.get("", response_model=Page[StaffUserRead])
async def list_staff(
    role: Optional[Role] = None,
    is_active: Optional[bool] = None,
    branch_id: Optional[uuid.UUID] = None,
    params: PageParams = Depends(page_params),
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """List staff members and their RBAC roles."""
    items, total = await service.list_staff(db, user, params, role, is_active, branch_id)
    return Page(items=items, total=total, limit=params.limit, offset=params.offset)


@router.post("", response_model=StaffUserRead, status_code=status.HTTP_201_CREATED)
async def create_staff(
    payload: StaffUserCreate,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """Register a new staff member."""
    return await service.create_staff(db, user, payload)


@router.patch("/{staff_id}", response_model=StaffUserRead)
async def update_staff(
    staff_id: uuid.UUID,
    payload: StaffUserUpdate,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """Update a staff member's profile, role, branch or active flag."""
    return await service.update_staff(db, user, staff_id, payload)


@router.post("/{staff_id}/reset-pin", response_model=StaffUserRead)
async def reset_pin(
    staff_id: uuid.UUID,
    payload: PinResetRequest,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """
    Set a new login PIN for a staff member. Their sessions end (a reset usually means the old PIN got out), except when you reset
    your own: you are signed in with your password, and ending that session would sign you out mid-change.
    """
    return await service.reset_pin(db, user, staff_id, payload.pin)


@router.post("/{staff_id}/reset-password", response_model=TemporaryPassword)
async def reset_password(
    staff_id: uuid.UUID,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
):
    """
    A temporary password for a staff member who forgot theirs, shown once. Their sessions end and they must choose their own
    password at the next sign-in. Managers reset only lower roles in their branch; 409 `use_change_password` for yourself.
    """
    return await service.reset_password(db, redis_client, user, staff_id)


@router.post("/{staff_id}/revoke-sessions", response_model=StaffUserRead)
async def revoke_sessions(
    staff_id: uuid.UUID,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """Invalidate every issued token for a staff member."""
    return await service.revoke_sessions(db, user, staff_id)


@router.delete("/{staff_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_staff(
    staff_id: uuid.UUID,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """Delete a staff member with no history (409 `staff_has_history` otherwise: deactivate them instead)."""
    await service.delete_staff(db, user, staff_id)


# The cash day belongs to whoever takes payment: waiters too where there is no kitchen display (see billing's cashier_roles).
cash_day_roles = require_roles_unless_kitchen_screen((Role.OWNER, Role.MANAGER, Role.CASHIER), also_without_screen=(Role.WAITER,))


@router.get("/cash-day", response_model=CashDayRead)
async def get_cash_day(
    branch_id: Optional[uuid.UUID] = None,
    user: CurrentUser = Depends(cash_day_roles),
    db: AsyncSession = Depends(get_db),
):
    """Whether the branch's cash day is open (and since when), for the counter's Open day / Close day buttons."""
    branch = await get_or_404(db, Branch, resolve_branch_id(user, branch_id))
    return await service.cash_day_view(db, user, branch, await service.current_cash_day(db, branch.id))


@router.post("/cash-day/open", response_model=CashDayRead, status_code=status.HTTP_201_CREATED)
async def open_cash_day(
    payload: CashDayOpen,
    branch_id: Optional[uuid.UUID] = None,
    user: CurrentUser = Depends(cash_day_roles),
    db: AsyncSession = Depends(get_db),
):
    """Open the branch's day with the cash in the drawer. 409 `day_already_open` if it is open."""
    branch = await get_or_404(db, Branch, resolve_branch_id(user, branch_id))
    shift = await service.open_cash_day(db, user, branch.id, payload.opening_cash)
    return await service.cash_day_view(db, user, branch, shift)


@router.post("/cash-day/close", response_model=CashDayRead)
async def close_cash_day(
    payload: CashDayClose,
    branch_id: Optional[uuid.UUID] = None,
    user: CurrentUser = Depends(cash_day_roles),
    db: AsyncSession = Depends(get_db),
):
    """Close the day with the counted cash. Managers see the expected cash and difference in the answer."""
    branch = await get_or_404(db, Branch, resolve_branch_id(user, branch_id))
    shift = await service.close_cash_day(db, user, branch.id, payload.counted_cash)
    return await service.cash_day_view(db, user, branch, shift)


@router.get("/shifts", response_model=Page[ShiftHistoryRead])
async def list_shifts(
    branch_id: Optional[uuid.UUID] = None,
    status: Optional[ShiftStatus] = None,
    user_id: Optional[uuid.UUID] = None,
    params: PageParams = Depends(page_params),
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """Shift history with cash reconciliation, newest first."""
    items, total = await service.list_shifts(db, resolve_branch_id(user, branch_id), params, status, user_id)
    return Page(items=items, total=total, limit=params.limit, offset=params.offset)


@router.post("/shifts/open", response_model=ShiftRead, status_code=status.HTTP_201_CREATED)
async def open_shift(
    payload: ShiftOpenRequest,
    user: CurrentUser = Depends(shift_roles),
    db: AsyncSession = Depends(get_db),
):
    """Open a new cashier/waiter cash register shift."""
    return await service.open_shift(db, user, payload.opening_cash)


@router.get("/shifts/current", response_model=Union[ShiftReadManager, ShiftRead])
async def current_shift(user: CurrentUser = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The caller's open shift."""
    shift = await service.get_open_shift(db, user.id)
    if shift is None:
        raise NotFound("You have no open shift")
    return _shift_view(user, shift)


@router.post("/shifts/close", response_model=Union[ShiftReadManager, ShiftRead])
async def close_shift(
    payload: ShiftCloseRequest,
    user: CurrentUser = Depends(shift_roles),
    db: AsyncSession = Depends(get_db),
):
    """Close the caller's shift with blind drop cash reconciliation."""
    shift = await service.close_own_shift(db, user, payload.blind_drop_cash)
    return _shift_view(user, shift)


@router.post("/shifts/{shift_id}/close", response_model=ShiftReadManager)
async def close_shift_for_user(
    shift_id: uuid.UUID,
    payload: ShiftCloseRequest,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """Manager closes another staff member's shift."""
    shift = await service.close_shift_by_id(db, user, shift_id, payload.blind_drop_cash)
    return ShiftReadManager.model_validate(shift)
