import uuid
from typing import List, Optional

import redis.asyncio as aioredis
from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CurrentUser, require_device, require_roles, require_sending_device
from app.core.database import get_db
from app.core.enums import Role
from app.core.redis import get_redis
from app.models.devices import Device
from app.modules.devices import offline_sales, service
from app.schemas.devices import DeviceRead, DeviceUpdate, OfflineLeaseRead
from app.schemas.offline_sales import OfflinePackRead, OfflineSaleRead, OfflineSaleResolve, OfflineSaleResult, OfflineSalesIn

# Included before the staff router, which also has paths under /staff/devices (setup codes and linking).
router = APIRouter(prefix="/staff/devices", tags=["Devices"])

managers = require_roles(Role.OWNER, Role.MANAGER, password_session=True)


@router.post("/lease", response_model=OfflineLeaseRead)
async def offline_lease(
    device: Device = Depends(require_device),
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
):
    """
    The device's permission to bill offline for a while (X-Device-Token only, no staff session). Refused with 403
    `offline_not_allowed` and `details.reason`: `subscription_inactive`, `subscription_ending` (full access ends within
    15 minutes), `module_disabled`, `business_disabled` or `device_disabled`. A revoked device gets 401 `device_revoked`, and
    a locked business 403 `organization_suspended` / `subscription_ended`. The lease never outlives the business's access.
    """
    return await service.issue_lease(db, redis_client, device)


@router.get("/offline-pack", response_model=OfflinePackRead)
async def offline_pack(device: Device = Depends(require_device), db: AsyncSession = Depends(get_db)):
    """What the device prints on a bill it makes offline: business and branch details, the UPI ID, and its last bill number."""
    return await offline_sales.offline_pack(db, device)


@router.post("/offline-sales", response_model=List[OfflineSaleResult])
async def send_offline_sales(
    payload: OfflineSalesIn, device: Device = Depends(require_sending_device), db: AsyncSession = Depends(get_db),
):
    """
    Hand over sales made offline (X-Device-Token only), at most 50 at a time. Safe to repeat: a sale already here answers with its
    first result and `already_had`. Accepted whatever the subscription and the offline switches say by now; only a revoked device
    is refused. `review` means kept but not billed. `unreadable` was not kept.
    """
    return await offline_sales.accept_sales(db, device, payload.sales)


@router.get("/offline-sales", response_model=List[OfflineSaleRead])
async def list_offline_sales(
    branch_id: Optional[uuid.UUID] = None,
    attention: bool = Query(default=True),
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """The branch's offline sales a person should look at, newest first; all of them with `attention=false`."""
    return await offline_sales.list_sales(db, user, branch_id, attention)


@router.post("/offline-sales/{sale_id}/resolve", response_model=OfflineSaleRead)
async def resolve_offline_sale(
    sale_id: uuid.UUID, payload: OfflineSaleResolve, user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db),
):
    """Mark an offline sale as dealt with, with a note of what was done."""
    return await offline_sales.resolve_sale(db, user, sale_id, payload.note)


@router.get("", response_model=List[DeviceRead])
async def list_devices(
    branch_id: Optional[uuid.UUID] = None,
    include_revoked: bool = Query(default=False),
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """The branch's linked devices, newest first. Revoked devices only with `include_revoked=true`."""
    return await service.list_devices(db, user, branch_id, include_revoked)


@router.patch("/{device_id}", response_model=DeviceRead)
async def update_device(
    device_id: uuid.UUID,
    payload: DeviceUpdate,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
):
    """
    Name a device, or switch offline billing on or off for it. Switching on needs the `offline_billing` module (403
    `module_disabled`), a device that is not revoked (409 `device_revoked`) and a branch code of at most 4 characters (422
    `branch_code_too_long`); the first time, it gives the device its bill series letter (409 `no_series_left` when none is left).
    """
    return await service.update_device(db, redis_client, user, device_id, payload)


@router.post("/{device_id}/revoke", response_model=DeviceRead)
async def revoke_device(device_id: uuid.UUID, user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db)):
    """Cut a device off (lost or stolen): its token stops working at once. Final; revoking again returns the record."""
    return await service.revoke_device(db, user, device_id)
