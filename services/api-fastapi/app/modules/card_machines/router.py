import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import CurrentUser, require_roles, resolve_branch_id
from app.core.database import get_db
from app.core.enums import Role
from app.modules.card_machines import service
from app.schemas.card_machines import CardMachineCreate, CardMachineRead, CardMachineUpdate, CardTransactions, Provider

router = APIRouter(tags=["Card machines"])

managers = require_roles(Role.OWNER, Role.MANAGER)


@router.get("/card-machines", response_model=List[CardMachineRead])
async def list_machines(branch_id: Optional[uuid.UUID] = None, user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db)):
    return await service.list_machines(db, resolve_branch_id(user, branch_id))


@router.post("/card-machines", response_model=CardMachineRead, status_code=status.HTTP_201_CREATED)
async def add_machine(payload: CardMachineCreate, user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db)):
    """Register a Pine Labs or Worldline machine, optionally linked to the one person who uses it."""
    return await service.add_machine(db, user, payload)


@router.patch("/card-machines/{machine_id}", response_model=CardMachineRead)
async def update_machine(machine_id: uuid.UUID, payload: CardMachineUpdate, user: CurrentUser = Depends(managers),
                         db: AsyncSession = Depends(get_db)):
    return await service.update_machine(db, user, machine_id, payload)


@router.delete("/card-machines/{machine_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_machine(machine_id: uuid.UUID, user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db)):
    """Past transactions keep the person they were filed under."""
    await service.remove_machine(db, user, machine_id)


@router.get("/card-transactions", response_model=CardTransactions)
async def list_transactions(branch_id: Optional[uuid.UUID] = None, provider: Optional[Provider] = None,
                            limit: int = Query(default=100, ge=1, le=200),
                            user: CurrentUser = Depends(managers), db: AsyncSession = Depends(get_db)):
    """Card/UPI payments of a branch from Pine Labs and Worldline together, or one `provider`'s only, newest first."""
    return CardTransactions(items=await service.list_transactions(db, resolve_branch_id(user, branch_id), limit, provider))
