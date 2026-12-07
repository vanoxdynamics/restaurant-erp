"""hardware shops, stages H3 to H7: sales, payments, customer accounts, estimates and returns

New tables only, each with the `tenant_scope` row-level security policy: accounts and their ledger are scoped to the
organization, the rest to the branch. `hardware_stock_movements` gains `sale_id` and `return_id`. No other table is touched.

Revision ID: d5f2b8c4e613
Revises: c3e8a1f5d927
Create Date: 2026-11-28 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'd5f2b8c4e613'
down_revision: Union[str, None] = 'c3e8a1f5d927'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

ORG_SCOPE = 'app_org_scope() IS NULL OR organization_id = app_org_scope()'
BRANCH_SCOPE = 'app_org_scope() IS NULL OR branch_id IN (SELECT id FROM branches WHERE organization_id = app_org_scope())'
ORG_TABLES = ('hardware_accounts', 'hardware_ledger_entries')
BRANCH_TABLES = ('hardware_account_receipts', 'hardware_sales', 'hardware_sale_lines', 'hardware_payments', 'hardware_estimates',
                 'hardware_estimate_lines', 'hardware_returns', 'hardware_return_lines')

UUID = postgresql.UUID(as_uuid=True)
MONEY = sa.Numeric(10, 2)
BIG = sa.Numeric(12, 2)
QTY = sa.Numeric(14, 3)
TIERS = "'retail', 'wholesale'"
MODES = "'cash', 'card', 'upi', 'cheque', 'bank_transfer'"
BILL_STATUSES = "'unpaid', 'partially_paid', 'paid', 'voided', 'refunded'"


def _stamps(*, updated: bool = True):
    cols = [sa.Column('id', UUID, nullable=False),
            sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False)]
    if updated:
        cols.append(sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False))
    return cols


def _line_columns():
    return [
        sa.Column('product_id', UUID, sa.ForeignKey('hardware_products.id'), nullable=False),
        sa.Column('name_snapshot', sa.String(150), nullable=False),
        sa.Column('size_spec_snapshot', sa.String(60), nullable=True),
        sa.Column('hsn_snapshot', sa.String(8), nullable=True),
        sa.Column('unit', sa.String(10), nullable=False),
        sa.Column('unit_factor', sa.Numeric(12, 4), nullable=False),
        sa.Column('quantity', QTY, nullable=False),
        sa.Column('base_quantity', QTY, nullable=False),
        sa.Column('unit_price', MONEY, nullable=False),
        sa.Column('line_discount', MONEY, nullable=False),
        sa.Column('discount', MONEY, nullable=False),
        sa.Column('tax_rate', sa.Numeric(5, 2), nullable=False),
        sa.Column('taxable_value', BIG, nullable=False),
        sa.Column('cgst', MONEY, nullable=False),
        sa.Column('sgst', MONEY, nullable=False),
        sa.Column('igst', MONEY, nullable=False),
        sa.Column('line_total', BIG, nullable=False),
    ]


def _totals():
    return [
        sa.Column('subtotal', BIG, nullable=False),
        sa.Column('discount_amount', BIG, nullable=False),
        sa.Column('discount_reason', sa.Text(), nullable=True),
        sa.Column('taxable_value', BIG, nullable=False),
        sa.Column('tax_cgst', BIG, nullable=False),
        sa.Column('tax_sgst', BIG, nullable=False),
        sa.Column('tax_igst', BIG, nullable=False),
        sa.Column('round_off', MONEY, nullable=False),
        sa.Column('grand_total', BIG, nullable=False),
    ]


def upgrade() -> None:
    op.create_table(
        'hardware_accounts',
        sa.Column('organization_id', UUID, sa.ForeignKey('organizations.id'), nullable=False),
        sa.Column('customer_id', UUID, sa.ForeignKey('customers.id'), nullable=False),
        sa.Column('price_tier', sa.String(10), server_default='retail', nullable=False),
        sa.Column('credit_limit', BIG, server_default='0', nullable=False),
        sa.Column('balance', BIG, server_default='0', nullable=False),
        sa.Column('state_code', sa.String(2), nullable=True),
        sa.Column('is_active', sa.Boolean(), server_default='true', nullable=False),
        *_stamps(),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('customer_id', name='uq_hardware_accounts_customer'),
        sa.CheckConstraint(f'price_tier IN ({TIERS})', name='ck_hardware_accounts_price_tier'),
        sa.CheckConstraint('credit_limit >= 0', name='ck_hardware_accounts_credit_limit'),
        sa.CheckConstraint("state_code IS NULL OR state_code ~ '^[0-9]{2}$'", name='ck_hardware_accounts_state_code'),
    )
    op.create_index(op.f('ix_hardware_accounts_organization_id'), 'hardware_accounts', ['organization_id'])

    op.create_table(
        'hardware_account_receipts',
        sa.Column('branch_id', UUID, sa.ForeignKey('branches.id'), nullable=False),
        sa.Column('customer_id', UUID, sa.ForeignKey('customers.id'), nullable=False),
        sa.Column('amount', BIG, nullable=False),
        sa.Column('payment_mode', sa.String(30), nullable=False),
        sa.Column('reference_id', sa.String(100), nullable=True),
        sa.Column('shift_id', UUID, sa.ForeignKey('shifts.id'), nullable=True),
        sa.Column('idempotency_key', sa.String(100), nullable=True),
        sa.Column('created_by_id', UUID, sa.ForeignKey('staff_users.id'), nullable=True),
        sa.Column('id', UUID, nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('clock_timestamp()'), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.CheckConstraint(f'payment_mode IN ({MODES})', name='ck_hardware_account_receipts_payment_mode'),
        sa.CheckConstraint('amount > 0', name='ck_hardware_account_receipts_amount'),
    )
    op.create_index(op.f('ix_hardware_account_receipts_branch_id'), 'hardware_account_receipts', ['branch_id'])
    op.create_index(op.f('ix_hardware_account_receipts_customer_id'), 'hardware_account_receipts', ['customer_id'])
    op.create_index(op.f('ix_hardware_account_receipts_shift_id'), 'hardware_account_receipts', ['shift_id'])
    op.create_index('uq_hardware_account_receipts_customer_idempotency', 'hardware_account_receipts',
                    ['customer_id', 'idempotency_key'], unique=True, postgresql_where=sa.text('idempotency_key IS NOT NULL'))

    op.create_table(
        'hardware_sales',
        sa.Column('branch_id', UUID, sa.ForeignKey('branches.id'), nullable=False),
        sa.Column('sale_number', sa.String(50), nullable=False),
        sa.Column('business_date', sa.Date(), nullable=False),
        sa.Column('customer_id', UUID, sa.ForeignKey('customers.id'), nullable=True),
        sa.Column('created_by_id', UUID, sa.ForeignKey('staff_users.id'), nullable=True),
        sa.Column('price_tier', sa.String(10), nullable=False),
        *_totals(),
        sa.Column('discount_approved_by_id', UUID, sa.ForeignKey('staff_users.id'), nullable=True),
        sa.Column('paid_amount', BIG, nullable=False),
        sa.Column('on_account_amount', BIG, server_default='0', nullable=False),
        sa.Column('buyer_gstin', sa.String(15), nullable=True),
        sa.Column('place_of_supply', sa.String(2), nullable=True),
        sa.Column('is_interstate', sa.Boolean(), server_default='false', nullable=False),
        sa.Column('estimate_id', UUID, nullable=True),
        sa.Column('status', sa.String(30), nullable=False),
        sa.Column('settled_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('voided_by_id', UUID, sa.ForeignKey('staff_users.id'), nullable=True),
        sa.Column('void_reason', sa.Text(), nullable=True),
        sa.Column('client_sale_id', sa.String(64), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        *_stamps(),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('branch_id', 'sale_number', name='uq_hardware_sales_branch_number'),
        sa.CheckConstraint(f'status IN ({BILL_STATUSES})', name='ck_hardware_sales_status'),
        sa.CheckConstraint(f'price_tier IN ({TIERS})', name='ck_hardware_sales_price_tier'),
        sa.CheckConstraint('grand_total >= 0 AND paid_amount >= 0 AND on_account_amount >= 0', name='ck_hardware_sales_amounts'),
    )
    op.create_index(op.f('ix_hardware_sales_branch_id'), 'hardware_sales', ['branch_id'])
    op.create_index(op.f('ix_hardware_sales_business_date'), 'hardware_sales', ['business_date'])
    op.create_index(op.f('ix_hardware_sales_customer_id'), 'hardware_sales', ['customer_id'])
    op.create_index('uq_hardware_sales_branch_client_sale', 'hardware_sales', ['branch_id', 'client_sale_id'], unique=True,
                    postgresql_where=sa.text('client_sale_id IS NOT NULL'))

    op.create_table(
        'hardware_sale_lines',
        sa.Column('branch_id', UUID, sa.ForeignKey('branches.id'), nullable=False),
        sa.Column('sale_id', UUID, sa.ForeignKey('hardware_sales.id', ondelete='CASCADE'), nullable=False),
        *_line_columns(),
        sa.Column('returned_base_quantity', QTY, server_default='0', nullable=False),
        *_stamps(),
        sa.PrimaryKeyConstraint('id'),
        sa.CheckConstraint('quantity > 0 AND base_quantity > 0', name='ck_hardware_sale_lines_quantity'),
        sa.CheckConstraint('returned_base_quantity >= 0 AND returned_base_quantity <= base_quantity',
                           name='ck_hardware_sale_lines_returned'),
    )
    for col in ('branch_id', 'sale_id', 'product_id'):
        op.create_index(op.f(f'ix_hardware_sale_lines_{col}'), 'hardware_sale_lines', [col])

    op.create_table(
        'hardware_payments',
        sa.Column('branch_id', UUID, sa.ForeignKey('branches.id'), nullable=False),
        sa.Column('sale_id', UUID, sa.ForeignKey('hardware_sales.id'), nullable=False),
        sa.Column('payment_mode', sa.String(30), nullable=False),
        sa.Column('amount', MONEY, nullable=False),
        sa.Column('reference_id', sa.String(100), nullable=True),
        sa.Column('status', sa.String(30), nullable=False),
        sa.Column('idempotency_key', sa.String(100), nullable=True),
        sa.Column('provider', sa.String(30), server_default='manual', nullable=False),
        sa.Column('provider_meta', postgresql.JSONB(), nullable=True),
        sa.Column('received_by_id', UUID, sa.ForeignKey('staff_users.id'), nullable=True),
        sa.Column('shift_id', UUID, sa.ForeignKey('shifts.id'), nullable=True),
        *_stamps(),
        sa.PrimaryKeyConstraint('id'),
        sa.CheckConstraint(f'payment_mode IN ({MODES})', name='ck_hardware_payments_payment_mode'),
        sa.CheckConstraint('amount > 0', name='ck_hardware_payments_amount'),
    )
    for col in ('branch_id', 'sale_id', 'shift_id'):
        op.create_index(op.f(f'ix_hardware_payments_{col}'), 'hardware_payments', [col])
    op.create_index('uq_hardware_payments_sale_idempotency', 'hardware_payments', ['sale_id', 'idempotency_key'], unique=True,
                    postgresql_where=sa.text('idempotency_key IS NOT NULL'))

    op.create_table(
        'hardware_estimates',
        sa.Column('branch_id', UUID, sa.ForeignKey('branches.id'), nullable=False),
        sa.Column('estimate_number', sa.String(50), nullable=False),
        sa.Column('business_date', sa.Date(), nullable=False),
        sa.Column('valid_until', sa.Date(), nullable=False),
        sa.Column('customer_id', UUID, sa.ForeignKey('customers.id'), nullable=True),
        sa.Column('party_name', sa.String(150), nullable=True),
        sa.Column('party_phone', sa.String(15), nullable=True),
        sa.Column('price_tier', sa.String(10), nullable=False),
        *_totals(),
        sa.Column('is_interstate', sa.Boolean(), server_default='false', nullable=False),
        sa.Column('status', sa.String(20), nullable=False),
        sa.Column('converted_sale_id', UUID, sa.ForeignKey('hardware_sales.id'), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('created_by_id', UUID, sa.ForeignKey('staff_users.id'), nullable=True),
        *_stamps(),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('branch_id', 'estimate_number', name='uq_hardware_estimates_branch_number'),
        sa.CheckConstraint("status IN ('open', 'converted', 'cancelled')", name='ck_hardware_estimates_status'),
        sa.CheckConstraint(f'price_tier IN ({TIERS})', name='ck_hardware_estimates_price_tier'),
    )
    for col in ('branch_id', 'business_date', 'customer_id'):
        op.create_index(op.f(f'ix_hardware_estimates_{col}'), 'hardware_estimates', [col])
    op.create_foreign_key('fk_hardware_sales_estimate_id', 'hardware_sales', 'hardware_estimates', ['estimate_id'], ['id'])

    op.create_table(
        'hardware_estimate_lines',
        sa.Column('branch_id', UUID, sa.ForeignKey('branches.id'), nullable=False),
        sa.Column('estimate_id', UUID, sa.ForeignKey('hardware_estimates.id', ondelete='CASCADE'), nullable=False),
        *_line_columns(),
        *_stamps(),
        sa.PrimaryKeyConstraint('id'),
        sa.CheckConstraint('quantity > 0 AND base_quantity > 0', name='ck_hardware_estimate_lines_quantity'),
    )
    for col in ('branch_id', 'estimate_id', 'product_id'):
        op.create_index(op.f(f'ix_hardware_estimate_lines_{col}'), 'hardware_estimate_lines', [col])

    op.create_table(
        'hardware_returns',
        sa.Column('branch_id', UUID, sa.ForeignKey('branches.id'), nullable=False),
        sa.Column('return_number', sa.String(50), nullable=False),
        sa.Column('sale_id', UUID, sa.ForeignKey('hardware_sales.id'), nullable=False),
        sa.Column('business_date', sa.Date(), nullable=False),
        sa.Column('reason', sa.Text(), nullable=False),
        sa.Column('refund_mode', sa.String(20), nullable=False),
        sa.Column('total_amount', BIG, nullable=False),
        sa.Column('taxable_value', BIG, nullable=False),
        sa.Column('tax_cgst', BIG, nullable=False),
        sa.Column('tax_sgst', BIG, nullable=False),
        sa.Column('tax_igst', BIG, nullable=False),
        sa.Column('created_by_id', UUID, sa.ForeignKey('staff_users.id'), nullable=True),
        sa.Column('shift_id', UUID, sa.ForeignKey('shifts.id'), nullable=True),
        sa.Column('client_return_id', sa.String(64), nullable=True),
        *_stamps(),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('branch_id', 'return_number', name='uq_hardware_returns_branch_number'),
        sa.CheckConstraint("refund_mode IN ('cash', 'account')", name='ck_hardware_returns_refund_mode'),
        sa.CheckConstraint('total_amount >= 0', name='ck_hardware_returns_total'),
    )
    for col in ('branch_id', 'sale_id', 'business_date', 'shift_id'):
        op.create_index(op.f(f'ix_hardware_returns_{col}'), 'hardware_returns', [col])
    op.create_index('uq_hardware_returns_branch_client_return', 'hardware_returns', ['branch_id', 'client_return_id'],
                    unique=True, postgresql_where=sa.text('client_return_id IS NOT NULL'))

    op.create_table(
        'hardware_return_lines',
        sa.Column('branch_id', UUID, sa.ForeignKey('branches.id'), nullable=False),
        sa.Column('return_id', UUID, sa.ForeignKey('hardware_returns.id', ondelete='CASCADE'), nullable=False),
        sa.Column('sale_line_id', UUID, sa.ForeignKey('hardware_sale_lines.id'), nullable=False),
        sa.Column('unit', sa.String(10), nullable=False),
        sa.Column('quantity', QTY, nullable=False),
        sa.Column('base_quantity', QTY, nullable=False),
        sa.Column('amount', BIG, nullable=False),
        sa.Column('taxable_value', BIG, nullable=False),
        sa.Column('cgst', MONEY, nullable=False),
        sa.Column('sgst', MONEY, nullable=False),
        sa.Column('igst', MONEY, nullable=False),
        sa.Column('restock', sa.Boolean(), server_default='true', nullable=False),
        *_stamps(),
        sa.PrimaryKeyConstraint('id'),
        sa.CheckConstraint('quantity > 0 AND base_quantity > 0', name='ck_hardware_return_lines_quantity'),
    )
    for col in ('branch_id', 'return_id', 'sale_line_id'):
        op.create_index(op.f(f'ix_hardware_return_lines_{col}'), 'hardware_return_lines', [col])

    op.create_table(
        'hardware_ledger_entries',
        sa.Column('organization_id', UUID, sa.ForeignKey('organizations.id'), nullable=False),
        sa.Column('customer_id', UUID, sa.ForeignKey('customers.id'), nullable=False),
        sa.Column('branch_id', UUID, sa.ForeignKey('branches.id'), nullable=True),
        sa.Column('kind', sa.String(20), nullable=False),
        sa.Column('amount', BIG, nullable=False),
        sa.Column('balance_after', BIG, nullable=False),
        sa.Column('sale_id', UUID, sa.ForeignKey('hardware_sales.id'), nullable=True),
        sa.Column('receipt_id', UUID, sa.ForeignKey('hardware_account_receipts.id'), nullable=True),
        sa.Column('return_id', UUID, sa.ForeignKey('hardware_returns.id'), nullable=True),
        sa.Column('note', sa.String(500), nullable=True),
        sa.Column('created_by_id', UUID, sa.ForeignKey('staff_users.id'), nullable=True),
        sa.Column('id', UUID, nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('clock_timestamp()'), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.CheckConstraint("kind IN ('opening', 'sale', 'receipt', 'return', 'adjustment')", name='ck_hardware_ledger_entries_kind'),
        sa.CheckConstraint('amount <> 0', name='ck_hardware_ledger_entries_amount'),
    )
    op.create_index(op.f('ix_hardware_ledger_entries_organization_id'), 'hardware_ledger_entries', ['organization_id'])
    op.create_index('ix_hardware_ledger_entries_customer_created', 'hardware_ledger_entries', ['customer_id', 'created_at'])

    op.add_column('hardware_stock_movements', sa.Column('sale_id', UUID, nullable=True))
    op.add_column('hardware_stock_movements', sa.Column('return_id', UUID, nullable=True))
    op.create_foreign_key('hardware_stock_movements_sale_id_fkey', 'hardware_stock_movements', 'hardware_sales', ['sale_id'], ['id'])
    op.create_foreign_key('hardware_stock_movements_return_id_fkey', 'hardware_stock_movements', 'hardware_returns',
                          ['return_id'], ['id'])
    op.create_index(op.f('ix_hardware_stock_movements_sale_id'), 'hardware_stock_movements', ['sale_id'])
    op.create_index(op.f('ix_hardware_stock_movements_return_id'), 'hardware_stock_movements', ['return_id'])

    for table, scope in [(t, ORG_SCOPE) for t in ORG_TABLES] + [(t, BRANCH_SCOPE) for t in BRANCH_TABLES]:
        op.execute(f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY')
        op.execute(f'ALTER TABLE "{table}" FORCE ROW LEVEL SECURITY')
        op.execute(f'CREATE POLICY tenant_scope ON "{table}" USING ({scope}) WITH CHECK ({scope})')


def downgrade() -> None:
    op.drop_index(op.f('ix_hardware_stock_movements_return_id'), table_name='hardware_stock_movements')
    op.drop_index(op.f('ix_hardware_stock_movements_sale_id'), table_name='hardware_stock_movements')
    op.drop_constraint('hardware_stock_movements_return_id_fkey', 'hardware_stock_movements', type_='foreignkey')
    op.drop_constraint('hardware_stock_movements_sale_id_fkey', 'hardware_stock_movements', type_='foreignkey')
    op.drop_column('hardware_stock_movements', 'return_id')
    op.drop_column('hardware_stock_movements', 'sale_id')
    op.drop_constraint('fk_hardware_sales_estimate_id', 'hardware_sales', type_='foreignkey')
    for table in ('hardware_ledger_entries', 'hardware_return_lines', 'hardware_returns', 'hardware_estimate_lines',
                  'hardware_estimates', 'hardware_payments', 'hardware_sale_lines', 'hardware_sales', 'hardware_account_receipts',
                  'hardware_accounts'):
        op.execute(f'DROP POLICY IF EXISTS tenant_scope ON "{table}"')
        op.drop_table(table)
