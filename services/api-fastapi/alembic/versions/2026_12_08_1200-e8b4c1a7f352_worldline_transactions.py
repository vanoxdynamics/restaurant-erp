"""Worldline terminal reports

One new branch-scoped table with the `tenant_scope` row-level security policy. No other table is touched.

Revision ID: e8b4c1a7f352
Revises: d5f2b8c4e613
Create Date: 2026-12-08 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'e8b4c1a7f352'
down_revision: Union[str, None] = 'd5f2b8c4e613'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

BRANCH_SCOPE = 'app_org_scope() IS NULL OR branch_id IN (SELECT id FROM branches WHERE organization_id = app_org_scope())'
TEXT_COLUMNS = (('tid', 20), ('mid', 30), ('status', 30), ('rrn', 30), ('txn_type', 30), ('txn_date', 20), ('txn_time', 20),
                ('card_scheme', 30), ('masked_card_number', 30), ('app_code', 20), ('urn', 40), ('billing_number', 40))


def upgrade() -> None:
    op.create_table(
        'worldline_transactions',
        sa.Column('id', postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column('branch_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('branches.id'), nullable=False),
        sa.Column('amount', sa.Numeric(10, 2), nullable=False),
        *[sa.Column(name, sa.String(length), nullable=False) for name, length in TEXT_COLUMNS],
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.CheckConstraint('amount > 0', name='ck_worldline_transactions_amount'),
    )
    op.create_index('uq_worldline_transactions_report', 'worldline_transactions',
                    ['tid', 'rrn', 'txn_type', 'status', 'txn_date', 'amount'], unique=True)
    op.create_index('ix_worldline_transactions_branch_created', 'worldline_transactions', ['branch_id', 'created_at'])
    op.execute('ALTER TABLE "worldline_transactions" ENABLE ROW LEVEL SECURITY')
    op.execute('ALTER TABLE "worldline_transactions" FORCE ROW LEVEL SECURITY')
    op.execute(f'CREATE POLICY tenant_scope ON "worldline_transactions" USING ({BRANCH_SCOPE}) WITH CHECK ({BRANCH_SCOPE})')


def downgrade() -> None:
    op.execute('DROP POLICY IF EXISTS tenant_scope ON "worldline_transactions"')
    op.drop_table('worldline_transactions')
