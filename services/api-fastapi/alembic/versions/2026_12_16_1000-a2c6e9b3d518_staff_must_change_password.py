"""Force a password change on first sign-in

Adds `staff_users.must_change_password` (default false). Additive: existing accounts are unaffected. The audit log gains
`password_reset` (an owner or manager gave someone a temporary password); only its check constraint changes.

Revision ID: a2c6e9b3d518
Revises: f1a9c3e5b742
Create Date: 2026-12-16 10:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'a2c6e9b3d518'
down_revision: Union[str, None] = 'f1a9c3e5b742'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


OLD_ACTIONS = ("'kot_void', 'order_cancel', 'order_item_cancel', 'bill_void', 'high_discount', "
               "'table_transfer', 'table_merge', 'login_lockout', 'cash_variance', 'kot_reprint', 'payment_reverse', "
               "'sale_return', 'price_override', 'credit_limit_override'")
NEW_ACTIONS = OLD_ACTIONS + ", 'password_reset'"


def _actions(actions: str) -> None:
    op.drop_constraint('ck_audit_logs_action_type', 'audit_logs', type_='check')
    op.create_check_constraint('ck_audit_logs_action_type', 'audit_logs', f"action_type IN ({actions})")


def upgrade() -> None:
    op.add_column('staff_users', sa.Column('must_change_password', sa.Boolean(), server_default=sa.text('false'), nullable=False))
    _actions(NEW_ACTIONS)


def downgrade() -> None:
    # Refuse rather than rewrite the audit trail: a password reset cannot be represented before this revision.
    resets = op.get_bind().scalar(sa.text("SELECT count(*) FROM audit_logs WHERE action_type = 'password_reset'"))
    if resets:
        raise RuntimeError(f"Cannot downgrade: {resets} password_reset audit rows exist")
    _actions(OLD_ACTIONS)
    op.drop_column('staff_users', 'must_change_password')
