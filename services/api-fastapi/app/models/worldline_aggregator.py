import uuid
from decimal import Decimal
from typing import Optional

from sqlalchemy import CheckConstraint, ForeignKey, Index, Numeric, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin


class AggregatorTransaction(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """
    A successful UPI / BharatQR payment Worldline told us about. Like WorldlineTransaction it is only a record: it pays no
    bill by itself. The customer's card number is never stored. Text is kept as received ("" when Worldline sent nothing).
    """

    __tablename__ = "aggregator_transactions"
    __table_args__ = (
        # Worldline retries a notification it got no answer to: the same payment is stored once.
        Index("uq_aggregator_transactions_payment", "mid", "ref_no", "primary_id", unique=True),
        Index("ix_aggregator_transactions_branch_created", "branch_id", "created_at"),
        CheckConstraint("txn_amount > 0", name="ck_aggregator_transactions_amount"),
    )

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False)
    # The person the reporting machine was linked to at the time (see CardMachine).
    staff_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("staff_users.id", name="fk_aggregator_transactions_staff"), nullable=True)
    mid: Mapped[str] = mapped_column(String(30), nullable=False)
    tid: Mapped[str] = mapped_column(String(20), nullable=False)
    txn_amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    settlement_amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    txn_currency: Mapped[str] = mapped_column(String(3), nullable=False)
    ref_no: Mapped[str] = mapped_column(String(30), nullable=False)
    primary_id: Mapped[str] = mapped_column(String(50), nullable=False)
    secondary_id: Mapped[str] = mapped_column(String(50), nullable=False)
    tr_id: Mapped[str] = mapped_column(String(50), nullable=False)
    transaction_type: Mapped[str] = mapped_column(String(1), nullable=False)  # 1 BharatQR card, 2 UPI
    time_stamp: Mapped[str] = mapped_column(String(14), nullable=False)  # yyyymmddHHMMSS as sent
    bank_code: Mapped[str] = mapped_column(String(10), nullable=False)
    aggregator_id: Mapped[str] = mapped_column(String(50), nullable=False)
    customer_name: Mapped[str] = mapped_column(String(255), nullable=False)
    customer_vpa: Mapped[str] = mapped_column(String(255), nullable=False)
    merchant_vpa: Mapped[str] = mapped_column(String(80), nullable=False)
    mpan: Mapped[str] = mapped_column(String(30), nullable=False)  # masked
    auth_code: Mapped[str] = mapped_column(String(12), nullable=False)
    account_type: Mapped[str] = mapped_column(String(16), nullable=False)
    card_type: Mapped[str] = mapped_column(String(20), nullable=False)
    card_bin: Mapped[str] = mapped_column(String(16), nullable=False)
