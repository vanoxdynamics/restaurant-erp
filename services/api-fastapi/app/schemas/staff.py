import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Optional

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    EmailStr,
    Field,
    SecretStr,
    StringConstraints,
    model_validator,
)

from app.core.enums import MANAGER_ROLES, Role, ShiftStatus
from app.schemas.common import Money, Pin

Username = Annotated[
    str,
    BeforeValidator(lambda v: v.strip().lower() if isinstance(v, str) else v),
    StringConstraints(min_length=3, max_length=50, pattern=r"^[a-z0-9_.]+$"),
]
FullName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class PINAuthRequest(BaseModel):
    pin: Pin
    # The person picked on the 'who is working' screen; the PIN is checked against them alone (and locks out per person).
    staff_id: uuid.UUID
    # Older clients still send these. The branch and device come from X-Device-Token; a branch_id that differs is refused.
    branch_id: Optional[uuid.UUID] = None
    device_id: Optional[str] = Field(default=None, max_length=100)


class DeviceSetupCodeCreate(BaseModel):
    branch_id: Optional[uuid.UUID] = None


class DeviceSetupCode(BaseModel):
    code: str
    branch_id: uuid.UUID
    branch_name: str
    expires_in: int


class DeviceLinkRequest(BaseModel):
    code: Annotated[str, StringConstraints(strip_whitespace=True, min_length=8, max_length=12)]
    device_id: str = Field(min_length=3, max_length=100)


class DeviceTokenResponse(BaseModel):
    device_token: str
    branch_id: uuid.UUID
    branch_name: str


class DeviceBranchRead(BaseModel):
    """The branch a linked tablet belongs to, as it is now (an owner may have renamed it since the tablet was linked)."""
    branch_id: uuid.UUID
    branch_name: str
    branch_code: str


class RosterEntry(BaseModel):
    id: uuid.UUID
    full_name: str
    role: Role
    pin_length: Optional[int] = None  # 4, 5 or 6; unknown for older PINs
    # The kind of business, so a device that nobody has signed in on yet can name the roles in its own words.
    category: Optional[str] = None
    model_config = ConfigDict(from_attributes=True)


class PasswordLoginRequest(BaseModel):
    username: Username
    password: SecretStr


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int
    role: Role
    user_id: uuid.UUID
    branch_id: Optional[uuid.UUID] = None
    username: str
    full_name: str
    # True while the password is a temporary one: the app must send the person to the change-password screen.
    must_change_password: bool = False


class ChangePasswordRequest(BaseModel):
    current_password: SecretStr
    new_password: SecretStr = Field(min_length=10, max_length=128)


class StaffUserBase(BaseModel):
    username: Username
    email: Optional[EmailStr] = None
    full_name: FullName
    role: Role = Role.WAITER
    branch_id: Optional[uuid.UUID] = None
    is_active: bool = True


class StaffUserCreate(StaffUserBase):
    password: Optional[SecretStr] = Field(default=None, min_length=10, max_length=128)
    pin: Pin

    @model_validator(mode="after")
    def check_password_for_managers(self) -> "StaffUserCreate":
        if self.role in MANAGER_ROLES and self.password is None:
            raise ValueError("password is required for owner and manager accounts")
        return self


class StaffUserUpdate(BaseModel):
    full_name: Optional[FullName] = None
    email: Optional[EmailStr] = None
    role: Optional[Role] = None
    branch_id: Optional[uuid.UUID] = None
    is_active: Optional[bool] = None


class PinResetRequest(BaseModel):
    pin: Pin


class TemporaryPassword(BaseModel):
    """Shown once. The person must replace it at their next sign-in; their other sessions have ended."""
    staff_id: uuid.UUID
    username: str
    temporary_password: str


class StaffUserRead(StaffUserBase):
    id: uuid.UUID
    created_at: datetime
    must_change_password: bool = False
    model_config = ConfigDict(from_attributes=True)


class ShiftOpenRequest(BaseModel):
    opening_cash: Money = Decimal("0.00")


class ShiftCloseRequest(BaseModel):
    blind_drop_cash: Money  # Blind drop: entered without knowing expected system cash


class ShiftRead(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID
    branch_id: uuid.UUID
    start_time: datetime
    end_time: Optional[datetime] = None
    opening_cash: Decimal
    closing_cash: Optional[Decimal] = None
    blind_drop_cash: Optional[Decimal] = None
    status: ShiftStatus
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)


class ShiftReadManager(ShiftRead):
    """Includes reconciliation figures; only returned to managers and owners."""
    expected_cash: Optional[Decimal] = None
    cash_variance: Optional[Decimal] = None


class ShiftHistoryRead(ShiftReadManager):
    user_name: str
    cash_sales: Optional[Decimal] = None


class CashDayOpen(BaseModel):
    opening_cash: Money = Decimal("0.00")


class CashDayClose(BaseModel):
    counted_cash: Money  # counted without seeing the expected amount


class CashDayRead(BaseModel):
    """The branch's cash day. `expected_cash` and `cash_variance` are only sent to managers and owners (blind count)."""
    status: str  # not_open | open | closed
    business_date: date
    id: Optional[uuid.UUID] = None
    opened_at: Optional[datetime] = None
    opened_on: Optional[date] = None
    opened_by: Optional[str] = None
    opening_cash: Optional[Decimal] = None
    closed_at: Optional[datetime] = None
    counted_cash: Optional[Decimal] = None
    expected_cash: Optional[Decimal] = None
    cash_variance: Optional[Decimal] = None
    stale: bool = False
