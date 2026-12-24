import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, StringConstraints, model_validator

Provider = Literal["pinelabs", "worldline"]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
MachineId = Annotated[str, StringConstraints(strip_whitespace=True, max_length=20, pattern=r"^[A-Za-z0-9_-]+$")]
MerchantId = Annotated[str, StringConstraints(strip_whitespace=True, max_length=30, pattern=r"^[A-Za-z0-9_-]*$")]


class CardMachineCreate(BaseModel):
    branch_id: uuid.UUID
    provider: Provider
    name: Name
    terminal_id: MachineId
    store_id: Optional[MachineId] = None
    merchant_id: MerchantId = ""
    staff_id: Optional[uuid.UUID] = None

    @model_validator(mode="after")
    def ids_fit_the_provider(self) -> "CardMachineCreate":
        if self.provider == "pinelabs" and not self.store_id:
            raise ValueError("A Pine Labs machine needs its store ID")
        if self.provider == "worldline":
            if self.store_id:
                raise ValueError("A Worldline machine has no store ID")
            # Worldline's reports are matched without regard to case.
            self.terminal_id, self.merchant_id = self.terminal_id.upper(), self.merchant_id.upper()
        return self


class CardMachineUpdate(BaseModel):
    """Only what is sent changes; `staff_id: null` unlinks the machine. A machine's ids never change: remove it and add it again."""
    name: Optional[Name] = None
    staff_id: Optional[uuid.UUID] = None


class CardMachineRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    branch_id: uuid.UUID
    provider: Provider
    name: str
    terminal_id: str
    store_id: str
    merchant_id: str
    staff_id: Optional[uuid.UUID]


class CardTransactionRead(BaseModel):
    """One card/UPI payment, in the same shape whoever reported it."""
    id: uuid.UUID
    source: Literal["pinelabs", "worldline_card", "worldline_upi"]
    payment_mode: Literal["card", "upi"]
    amount: Decimal
    status: str
    transaction_type: str
    rrn: str
    terminal_id: str
    merchant_id: str
    payer: str  # masked card number or UPI id
    staff_name: Optional[str]
    bill_number: Optional[str]  # Worldline: the bill whose hand-keyed payment has this reference and amount
    created_at: datetime


class CardTransactions(BaseModel):
    items: List[CardTransactionRead]
