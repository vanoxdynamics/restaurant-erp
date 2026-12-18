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


def _clean(v: object) -> object:
    return "" if v is None else v


class AggregatorNotification(BaseModel):
    """
    The decrypted body of an aggregator notification. As lenient as WorldlinePush: the document's examples disagree with
    its own lengths. Only what identifies and sizes the payment is required. consumer_pan is ignored on purpose.
    """

    model_config = ConfigDict(coerce_numbers_to_str=True)

    mid: Annotated[str, _text(30), Field(min_length=1)]
    txn_amount: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    ref_no: Annotated[str, _text(30), Field(min_length=1)]
    settlement_amount: Decimal = Field(default=Decimal("0"), ge=0, max_digits=12, decimal_places=2)
    tid: Annotated[str, _text(20)] = ""
    txn_currency: Annotated[str, _text(3)] = ""
    primary_id: Annotated[str, _text(50)] = ""
    secondary_id: Annotated[str, _text(50)] = ""
    tr_id: Annotated[str, _text(50)] = ""
    transaction_type: Annotated[str, _text(1)] = ""
    time_stamp: Annotated[str, _text(14)] = ""
    bank_code: Annotated[str, _text(10)] = ""
    aggregator_id: Annotated[str, _text(50)] = ""
    customer_name: Annotated[str, _text(255)] = ""
    customer_vpa: Annotated[str, _text(255)] = ""
    merchant_vpa: Annotated[str, _text(80)] = ""
    mpan: Annotated[str, _text(30)] = ""
    auth_code: Annotated[str, _text(12)] = ""
    account_type: Annotated[str, _text(16)] = ""
    card_type: Annotated[str, _text(20)] = ""
    card_bin: Annotated[str, _text(16)] = ""

    @field_validator("tid", "txn_currency", "primary_id", "secondary_id", "tr_id", "transaction_type", "time_stamp",
                     "bank_code", "aggregator_id", "customer_name", "customer_vpa", "merchant_vpa", "mpan", "auth_code",
                     "account_type", "card_type", "card_bin", mode="before")
    @classmethod
    def null_is_empty(cls, v: object) -> object:
        return _clean(v)

    @field_validator("settlement_amount", mode="before")
    @classmethod
    def blank_settlement_is_zero(cls, v: object) -> object:
        return 0 if v is None or v == "" else v


class AggregatorEnvelope(BaseModel):
    data: str


class AggregatorAck(BaseModel):
    status: str
    errorMsg: str = ""
