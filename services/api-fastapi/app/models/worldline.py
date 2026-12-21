import uuid
from decimal import Decimal
from typing import Optional

from sqlalchemy import CheckConstraint, ForeignKey, Index, Numeric, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin


class WorldlineTransaction(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """
    A transaction a Worldline card terminal reported to us. It is only a record of what Worldline said: it does not pay
    any bill. Text fields are kept as received ("" when Worldline sent nothing), and the card number is stored masked.
    """

    __tablename__ = "worldline_transactions"
    __table_args__ = (
        # Worldline may send the same transaction again: it is stored once.
        Index("uq_worldline_transactions_report", "tid", "rrn", "txn_type", "status", "txn_date", "amount", unique=True),
        Index("ix_worldline_transactions_branch_created", "branch_id", "created_at"),
        CheckConstraint("amount > 0", name="ck_worldline_transactions_amount"),
    )

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False)
    # The person the reporting machine was linked to at the time (see CardMachine).
    staff_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("staff_users.id", name="fk_worldline_transactions_staff"), nullable=True)
    tid: Mapped[str] = mapped_column(String(20), nullable=False)
    mid: Mapped[str] = mapped_column(String(30), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    status: Mapped[str] = mapped_column(String(30), nullable=False)
    rrn: Mapped[str] = mapped_column(String(30), nullable=False)
    txn_type: Mapped[str] = mapped_column(String(30), nullable=False)
    txn_date: Mapped[str] = mapped_column(String(20), nullable=False)
    txn_time: Mapped[str] = mapped_column(String(20), nullable=False)
    card_scheme: Mapped[str] = mapped_column(String(30), nullable=False)
    masked_card_number: Mapped[str] = mapped_column(String(30), nullable=False)
    app_code: Mapped[str] = mapped_column(String(20), nullable=False)
    urn: Mapped[str] = mapped_column(String(40), nullable=False)
    billing_number: Mapped[str] = mapped_column(String(40), nullable=False)
