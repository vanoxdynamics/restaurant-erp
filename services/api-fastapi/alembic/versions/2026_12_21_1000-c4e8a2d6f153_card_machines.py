"""Card machines, each linked to a branch and optionally to one staff member

One new branch-scoped table with the `tenant_scope` policy, and an empty `staff_id` on the two Worldline tables.

Revision ID: c4e8a2d6f153
Revises: b7d3e1f9a264
Create Date: 2026-12-21 10:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = 'c4e8a2d6f153'
down_revision: Union[str, None] = 'b7d3e1f9a264'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

BRANCH_SCOPE = 'app_org_scope() IS NULL OR branch_id IN (SELECT id FROM branches WHERE organization_id = app_org_scope())'
REPORT_TABLES = ('worldline_transactions', 'aggregator_transactions')


def upgrade() -> None:
    op.create_table(
        'card_machines',
        sa.Column('id', postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column('branch_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('branches.id'), nullable=False),
        sa.Column('provider', sa.String(20), nullable=False),
        sa.Column('name', sa.String(60), nullable=False),
        sa.Column('terminal_id', sa.String(20), nullable=False),
        sa.Column('store_id', sa.String(20), nullable=False),
        sa.Column('merchant_id', sa.String(30), nullable=False),
        sa.Column('staff_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('staff_users.id'), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.CheckConstraint("provider IN ('pinelabs', 'worldline')", name='ck_card_machines_provider'),
        sa.CheckConstraint("(store_id <> '') = (provider = 'pinelabs')", name='ck_card_machines_store'),
    )
    op.create_index('uq_card_machines_machine', 'card_machines', ['provider', 'terminal_id', 'store_id'], unique=True)
    op.create_index('uq_card_machines_staff', 'card_machines', ['provider', 'staff_id'], unique=True,
                    postgresql_where=sa.text('staff_id IS NOT NULL'))
    op.create_index('ix_card_machines_branch', 'card_machines', ['branch_id'])
    op.execute('ALTER TABLE "card_machines" ENABLE ROW LEVEL SECURITY')
    op.execute('ALTER TABLE "card_machines" FORCE ROW LEVEL SECURITY')
    op.execute(f'CREATE POLICY tenant_scope ON "card_machines" USING ({BRANCH_SCOPE}) WITH CHECK ({BRANCH_SCOPE})')
    for table in REPORT_TABLES:
        op.add_column(table, sa.Column('staff_id', postgresql.UUID(as_uuid=True), nullable=True))
        op.create_foreign_key(f'fk_{table}_staff', table, 'staff_users', ['staff_id'], ['id'])


def downgrade() -> None:
    for table in REPORT_TABLES:
        op.drop_constraint(f'fk_{table}_staff', table, type_='foreignkey')
        op.drop_column(table, 'staff_id')
    op.execute('DROP POLICY IF EXISTS tenant_scope ON "card_machines"')
    op.drop_table('card_machines')
