import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any, Dict, List, Optional

from sqlalchemy import DateTime, ForeignKey, Index, Numeric, String, Text, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.enums import OfflineSaleStatus
from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin, enum_check


class OfflineSale(Base, UUIDPrimaryKeyMixin, TimestampMixin):
    """
    A sale a device made while the server could not be reached, exactly as the device sent it. The customer already has the
    printed bill, so a sale is never refused or dropped: it is `stored` as an order, bill and payment, or, when that is not
    possible (`review`), kept here for the owner to settle by hand. `issues` lists what a person should look at in either case.
    """

    __tablename__ = "offline_sales"
    __table_args__ = (
        # The same sale sent twice, by anyone, at any time, finds the first one.
        UniqueConstraint("branch_id", "client_sale_id", name="uq_offline_sales_branch_client_sale"),
        Index("ix_offline_sales_attention", "branch_id", "sold_at",
              postgresql_where=text("resolved_at IS NULL AND issues <> '[]'::jsonb")),
        enum_check("offline_sales", "status", OfflineSaleStatus),
    )

    branch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False, index=True)
    device_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("devices.id"), nullable=False, index=True)
    client_sale_id: Mapped[str] = mapped_column(String(64), nullable=False)
    bill_number: Mapped[str] = mapped_column(String(50), nullable=False)
    sold_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)  # by the device's clock
    grand_total: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    issues: Mapped[List[str]] = mapped_column(JSONB, default=list, server_default="[]", nullable=False)
    payload: Mapped[Dict[str, Any]] = mapped_column(JSONB, nullable=False)
    bill_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("bills.id"), nullable=True)
    resolved_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    resolved_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("staff_users.id"), nullable=True)
    resolution: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
