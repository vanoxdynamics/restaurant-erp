"""Refunds on paid restaurant bills

A new branch-scoped `bill_refunds` table with the `tenant_scope` policy, `bills.refunded_amount`, and the `bill_refund` audit action.

Revision ID: d9f3b6a1c784
Revises: c4e8a2d6f153
Create Date: 2026-12-22 10:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = 'd9f3b6a1c784'
down_revision: Union[str, None] = 'c4e8a2d6f153'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

BRANCH_SCOPE = 'app_org_scope() IS NULL OR branch_id IN (SELECT id FROM branches WHERE organization_id = app_org_scope())'
OLD_ACTIONS = ("'kot_void', 'order_cancel', 'order_item_cancel', 'bill_void', 'high_discount', "
               "'table_transfer', 'table_merge', 'login_lockout', 'cash_variance', 'kot_reprint', 'payment_reverse', "
               "'sale_return', 'price_override', 'credit_limit_override', 'password_reset'")
NEW_ACTIONS = OLD_ACTIONS + ", 'bill_refund'"


def _actions(actions: str) -> None:
    op.drop_constraint('ck_audit_logs_action_type', 'audit_logs', type_='check')
    op.create_check_constraint('ck_audit_logs_action_type', 'audit_logs', f"action_type IN ({actions})")


def _id(name: str, target: str, nullable: bool = True) -> sa.Column:
    return sa.Column(name, postgresql.UUID(as_uuid=True), sa.ForeignKey(target), nullable=nullable)


def upgrade() -> None:
    op.add_column('bills', sa.Column('refunded_amount', sa.Numeric(10, 2), server_default='0', nullable=False))
    op.create_check_constraint('ck_bills_refunded', 'bills', 'refunded_amount >= 0 AND refunded_amount <= paid_amount')
    op.create_table(
        'bill_refunds',
        sa.Column('id', postgresql.UUID(as_uuid=True), nullable=False),
        _id('branch_id', 'branches.id', False),
        _id('bill_id', 'bills.id', False),
        sa.Column('refund_number', sa.String(50), nullable=False),
        sa.Column('business_date', sa.Date(), nullable=False),
        sa.Column('refund_mode', sa.String(30), nullable=False),
        sa.Column('amount', sa.Numeric(10, 2), nullable=False),
        sa.Column('reference_id', sa.String(100), nullable=True),
        sa.Column('reason', sa.Text(), nullable=False),
        _id('refunded_by_id', 'staff_users.id'),
        _id('approved_by_id', 'staff_users.id'),
        _id('shift_id', 'shifts.id'),
        sa.Column('idempotency_key', sa.String(100), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('branch_id', 'refund_number', name='uq_bill_refunds_branch_number'),
        sa.CheckConstraint("refund_mode IN ('cash', 'card', 'upi')", name='ck_bill_refunds_refund_mode'),
        sa.CheckConstraint('amount > 0', name='ck_bill_refunds_amount'),
    )
    for column in ('branch_id', 'bill_id', 'business_date', 'shift_id'):
        op.create_index(f'ix_bill_refunds_{column}', 'bill_refunds', [column])
    op.create_index('uq_bill_refunds_idempotency', 'bill_refunds', ['bill_id', 'idempotency_key'], unique=True,
                    postgresql_where=sa.text('idempotency_key IS NOT NULL'))
    op.execute('ALTER TABLE "bill_refunds" ENABLE ROW LEVEL SECURITY')
    op.execute('ALTER TABLE "bill_refunds" FORCE ROW LEVEL SECURITY')
    op.execute(f'CREATE POLICY tenant_scope ON "bill_refunds" USING ({BRANCH_SCOPE}) WITH CHECK ({BRANCH_SCOPE})')
    _actions(NEW_ACTIONS)


def downgrade() -> None:
    # Refuse rather than lose financial records or rewrite the audit trail.
    refunds = op.get_bind().scalar(sa.text('SELECT count(*) FROM bill_refunds'))
    if refunds:
        raise RuntimeError(f"Cannot downgrade: {refunds} bill refunds exist")
    _actions(OLD_ACTIONS)
    op.execute('DROP POLICY IF EXISTS tenant_scope ON "bill_refunds"')
    op.drop_table('bill_refunds')
    op.drop_constraint('ck_bills_refunded', 'bills', type_='check')
    op.drop_column('bills', 'refunded_amount')
