import uuid
from typing import List

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import KITCHEN_CATEGORIES, CurrentUser, get_current_user, require_category, require_roles
from app.core.database import get_db
from app.core.enums import Role
from app.modules.floor import service
from app.schemas.floor import (
    BranchCreate,
    BranchRead,
    BranchUpdate,
    DiningTableCreate,
    DiningTableRead,
    DiningTableUpdate,
    FloorCreate,
    FloorUpdate,
    FloorRead,
    TableMergeRequest,
    TableTransferRequest,
)

router = APIRouter(
    prefix="/floor",
    tags=["Floor & Table Operations"],
    dependencies=[Depends(get_current_user)],
)

owners = require_roles(Role.OWNER)
# Floors and tables are for restaurants and cafés; branches belong to every business.
tables_only = Depends(require_category(*KITCHEN_CATEGORIES))
managers = require_roles(Role.OWNER, Role.MANAGER)
transfer_roles = require_roles(Role.OWNER, Role.MANAGER, Role.CAPTAIN, Role.WAITER)
merge_roles = require_roles(Role.OWNER, Role.MANAGER, Role.CAPTAIN)


@router.get("/branches", response_model=List[BranchRead])
async def list_branches(user: CurrentUser = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """List restaurant branches visible to the caller."""
    return await service.list_branches(db, user)


@router.post("/branches", response_model=BranchRead, status_code=status.HTTP_201_CREATED,
             dependencies=[Depends(owners)])
async def create_branch(
    payload: BranchCreate,
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Create a new branch in the caller's organization."""
    return await service.create_branch(db, user, payload)


@router.patch("/branches/{branch_id}", response_model=BranchRead, dependencies=[Depends(owners)])
async def update_branch(
    branch_id: uuid.UUID,
    payload: BranchUpdate,
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Change a branch's name or UPI ID (owners only). The branch code, used in bill numbers, does not change."""
    return await service.update_branch(db, user, branch_id, payload)


@router.get("/branches/{branch_id}/floors", response_model=List[FloorRead], dependencies=[tables_only])
async def list_floors_and_tables(
    branch_id: uuid.UUID,
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """List all floors and dining tables for a given branch."""
    return await service.list_floors_and_tables(db, user, branch_id)


@router.post("/branches/{branch_id}/floors", response_model=FloorRead, status_code=status.HTTP_201_CREATED, dependencies=[tables_only])
async def create_floor(
    branch_id: uuid.UUID,
    payload: FloorCreate,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """Add a floor to a branch."""
    return await service.create_floor(db, user, branch_id, payload)


@router.post("/floors/{floor_id}/tables", response_model=DiningTableRead, status_code=status.HTTP_201_CREATED, dependencies=[tables_only])
async def create_table(
    floor_id: uuid.UUID,
    payload: DiningTableCreate,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """Add a dining table to a floor."""
    return await service.create_table(db, user, floor_id, payload)


@router.patch("/floors/{floor_id}", response_model=FloorRead, dependencies=[tables_only])
async def update_floor(
    floor_id: uuid.UUID,
    payload: FloorUpdate,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """Rename a floor or change its place in the list."""
    return await service.update_floor(db, user, floor_id, payload)


@router.delete("/floors/{floor_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[tables_only])
async def delete_floor(
    floor_id: uuid.UUID,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """Remove a floor and its tables (409 while any table is in use)."""
    await service.delete_floor(db, user, floor_id)


@router.patch("/tables/{table_id}", response_model=DiningTableRead, dependencies=[tables_only])
async def update_table(
    table_id: uuid.UUID,
    payload: DiningTableUpdate,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """Rename a table or change its seats."""
    return await service.update_table(db, user, table_id, payload)


@router.delete("/tables/{table_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[tables_only])
async def delete_table(
    table_id: uuid.UUID,
    user: CurrentUser = Depends(managers),
    db: AsyncSession = Depends(get_db),
):
    """Remove a table (409 while it is in use). Adding its number again brings it back."""
    await service.delete_table(db, user, table_id)


@router.post("/tables/transfer", response_model=DiningTableRead, dependencies=[tables_only])
async def transfer_table(
    payload: TableTransferRequest,
    user: CurrentUser = Depends(transfer_roles),
    db: AsyncSession = Depends(get_db),
):
    """Transfer orders and occupancy from one table to another."""
    return await service.transfer_table(db, user, payload)


@router.post("/tables/merge", response_model=DiningTableRead, dependencies=[tables_only])
async def merge_tables(
    payload: TableMergeRequest,
    user: CurrentUser = Depends(merge_roles),
    db: AsyncSession = Depends(get_db),
):
    """Merge multiple dining tables for large party guest seating."""
    return await service.merge_tables(db, user, payload)


@router.post("/tables/{table_id}/unmerge", response_model=DiningTableRead, dependencies=[tables_only])
async def unmerge_table(
    table_id: uuid.UUID,
    user: CurrentUser = Depends(merge_roles),
    db: AsyncSession = Depends(get_db),
):
    """Release tables previously merged into this one."""
    return await service.unmerge_table(db, user, table_id)
