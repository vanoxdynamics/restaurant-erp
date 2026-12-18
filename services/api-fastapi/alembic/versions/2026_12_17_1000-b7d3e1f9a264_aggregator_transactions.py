"""Worldline aggregator transactions

One new branch-scoped table with the `tenant_scope` row-level security policy. No other table is touched.

Revision ID: b7d3e1f9a264
Revises: a2c6e9b3d518
Create Date: 2026-12-17 10:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = 'b7d3e1f9a264'
down_revision: Union[str, None] = 'a2c6e9b3d518'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

BRANCH_SCOPE = 'app_org_scope() IS NULL OR branch_id IN (SELECT id FROM branches WHERE organization_id = app_org_scope())'
TEXT_COLUMNS = (('mid', 30), ('tid', 20), ('txn_currency', 3), ('ref_no', 30), ('primary_id', 50), ('secondary_id', 50),
                ('tr_id', 50), ('transaction_type', 1), ('time_stamp', 14), ('bank_code', 10), ('aggregator_id', 50),
                ('customer_name', 255), ('customer_vpa', 255), ('merchant_vpa', 80), ('mpan', 30), ('auth_code', 12),
                ('account_type', 16), ('card_type', 20), ('card_bin', 16))


def upgrade() -> None:
    op.create_table(
        'aggregator_transactions',
        sa.Column('id', postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column('branch_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('branches.id'), nullable=False),
        sa.Column('txn_amount', sa.Numeric(12, 2), nullable=False),
        sa.Column('settlement_amount', sa.Numeric(12, 2), nullable=False),
        *[sa.Column(name, sa.String(length), nullable=False) for name, length in TEXT_COLUMNS],
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.CheckConstraint('txn_amount > 0', name='ck_aggregator_transactions_amount'),
    )
    op.create_index('uq_aggregator_transactions_payment', 'aggregator_transactions',
                    ['mid', 'ref_no', 'primary_id'], unique=True)
    op.create_index('ix_aggregator_transactions_branch_created', 'aggregator_transactions', ['branch_id', 'created_at'])
    op.execute('ALTER TABLE "aggregator_transactions" ENABLE ROW LEVEL SECURITY')
    op.execute('ALTER TABLE "aggregator_transactions" FORCE ROW LEVEL SECURITY')
    op.execute(f'CREATE POLICY tenant_scope ON "aggregator_transactions" USING ({BRANCH_SCOPE}) WITH CHECK ({BRANCH_SCOPE})')


def downgrade() -> None:
    op.execute('DROP POLICY IF EXISTS tenant_scope ON "aggregator_transactions"')
    op.drop_table('aggregator_transactions')
