import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator


def _text(max_length: int) -> StringConstraints:
    return StringConstraints(strip_whitespace=True, max_length=max_length)


class WorldlinePush(BaseModel):
    """
    What Worldline posts after a transaction. Deliberately lenient: their document disagrees with its own sample about
    lengths and date formats, and refusing a real transaction over that would lose it. Unknown fields are ignored.
    """

    model_config = ConfigDict(coerce_numbers_to_str=True)

    tid: Annotated[str, _text(20), Field(min_length=1)]
    amount: Decimal = Field(gt=0, max_digits=10, decimal_places=2)
    status: Annotated[str, _text(30), Field(min_length=1)]
    rrn: Annotated[str, _text(30), Field(min_length=1)]
    mid: Annotated[str, _text(30)] = ""
    txn_type: Annotated[str, _text(30)] = ""
    txn_date: Annotated[str, _text(20)] = ""
    txn_time: Annotated[str, _text(20)] = ""
    card_scheme: Annotated[str, _text(30)] = ""
    masked_card_number: Annotated[str, _text(30)] = ""
    app_code: Annotated[str, _text(20)] = ""
    urn: Annotated[str, _text(40)] = ""
    billing_number: Annotated[str, _text(40)] = ""

    @field_validator("mid", "txn_type", "txn_date", "txn_time", "card_scheme", "masked_card_number", "app_code", "urn",
                     "billing_number", mode="before")
    @classmethod
    def null_is_empty(cls, v: object) -> object:
        return "" if v is None else v


class WorldlineAck(BaseModel):
    tid: str
    urn: str
    message: str = "success"


class WorldlineTransactionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    branch_id: uuid.UUID
    tid: str
    mid: str
    amount: Decimal
    status: str
    rrn: str
    txn_type: str
    txn_date: str
    txn_time: str
    card_scheme: str
    masked_card_number: str
    app_code: str
    urn: str
    billing_number: str
    created_at: datetime
