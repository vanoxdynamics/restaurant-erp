import uuid
from typing import Optional

from sqlalchemy import CheckConstraint, ForeignKey, Index, String, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin


class CardMachine(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """
    A card machine of a branch, optionally linked to the one staff member who uses it. The ids are the ones the bank gave:
    Worldline's TID (and MID), Pine Labs' client id and store id. No secret is kept here.
    """

    __tablename__ = "card_machines"
    __table_args__ = (
        # A machine exists once on this server, whichever business it belongs to.
        Index("uq_card_machines_machine", "provider", "terminal_id", "store_id", unique=True),
        Index("uq_card_machines_staff", "provider", "staff_id", unique=True, postgresql_where=text("staff_id IS NOT NULL")),
        Index("ix_card_machines_branch", "branch_id"),
        CheckConstraint("provider IN ('pinelabs', 'worldline')", name="ck_card_machines_provider"),
        CheckConstraint("(store_id <> '') = (provider = 'pinelabs')", name="ck_card_machines_store"),
    )

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False)
    provider: Mapped[str] = mapped_column(String(20), nullable=False)
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    terminal_id: Mapped[str] = mapped_column(String(20), nullable=False)  # Worldline TID, Pine Labs ClientID
    store_id: Mapped[str] = mapped_column(String(20), nullable=False)  # Pine Labs StoreID, "" for Worldline
    merchant_id: Mapped[str] = mapped_column(String(30), nullable=False)  # Worldline MID, "" when not given
    staff_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("staff_users.id"), nullable=True)
