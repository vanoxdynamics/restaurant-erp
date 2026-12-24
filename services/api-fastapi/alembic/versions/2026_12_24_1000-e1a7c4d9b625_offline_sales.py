"""Sales made on a device while the server could not be reached

A new branch-scoped `offline_sales` table with the `tenant_scope` policy. No existing data is changed.

Revision ID: e1a7c4d9b625
Revises: d9f3b6a1c784
Create Date: 2026-12-24 10:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = 'e1a7c4d9b625'
down_revision: Union[str, None] = 'd9f3b6a1c784'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

BRANCH_SCOPE = 'app_org_scope() IS NULL OR branch_id IN (SELECT id FROM branches WHERE organization_id = app_org_scope())'


def _id(name: str, target: str, nullable: bool = True) -> sa.Column:
    return sa.Column(name, postgresql.UUID(as_uuid=True), sa.ForeignKey(target), nullable=nullable)


def upgrade() -> None:
    op.create_table(
        'offline_sales',
        sa.Column('id', postgresql.UUID(as_uuid=True), nullable=False),
        _id('branch_id', 'branches.id', False),
        _id('device_id', 'devices.id', False),
        sa.Column('client_sale_id', sa.String(64), nullable=False),
        sa.Column('bill_number', sa.String(50), nullable=False),
        sa.Column('sold_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('grand_total', sa.Numeric(10, 2), nullable=False),
        sa.Column('status', sa.String(20), nullable=False),
        sa.Column('issues', postgresql.JSONB(), server_default='[]', nullable=False),
        sa.Column('payload', postgresql.JSONB(), nullable=False),
        _id('bill_id', 'bills.id'),
        sa.Column('resolved_at', sa.DateTime(timezone=True), nullable=True),
        _id('resolved_by_id', 'staff_users.id'),
        sa.Column('resolution', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('branch_id', 'client_sale_id', name='uq_offline_sales_branch_client_sale'),
        sa.CheckConstraint("status IN ('stored', 'review')", name='ck_offline_sales_status'),
    )
    op.create_index('ix_offline_sales_branch_id', 'offline_sales', ['branch_id'])
    op.create_index('ix_offline_sales_device_id', 'offline_sales', ['device_id'])
    op.create_index('ix_offline_sales_attention', 'offline_sales', ['branch_id', 'sold_at'],
                    postgresql_where=sa.text("resolved_at IS NULL AND issues <> '[]'::jsonb"))
    op.execute('ALTER TABLE "offline_sales" ENABLE ROW LEVEL SECURITY')
    op.execute('ALTER TABLE "offline_sales" FORCE ROW LEVEL SECURITY')
    op.execute(f'CREATE POLICY tenant_scope ON "offline_sales" USING ({BRANCH_SCOPE}) WITH CHECK ({BRANCH_SCOPE})')


def downgrade() -> None:
    # Refuse rather than lose sales a customer holds a printed bill for.
    sales = op.get_bind().scalar(sa.text('SELECT count(*) FROM offline_sales'))
    if sales:
        raise RuntimeError(f"Cannot downgrade: {sales} offline sales exist")
    op.execute('DROP POLICY IF EXISTS tenant_scope ON "offline_sales"')
    op.drop_table('offline_sales')
