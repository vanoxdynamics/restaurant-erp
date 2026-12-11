"""Per-business grace days on subscriptions

Adds `subscriptions.grace_days` (nullable; NULL means the platform default). Additive: no data is changed.

Revision ID: f1a9c3e5b742
Revises: e8b4c1a7f352
Create Date: 2026-12-11 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'f1a9c3e5b742'
down_revision: Union[str, None] = 'e8b4c1a7f352'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('subscriptions', sa.Column('grace_days', sa.SmallInteger(), nullable=True))
    op.create_check_constraint('ck_subscriptions_grace_days', 'subscriptions', 'grace_days BETWEEN 0 AND 60')


def downgrade() -> None:
    op.drop_constraint('ck_subscriptions_grace_days', 'subscriptions', type_='check')
    op.drop_column('subscriptions', 'grace_days')
