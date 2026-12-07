export type TaxMode = 'slab' | 'fixed';
export type PaymentMode = 'cash' | 'card' | 'upi' | 'credit_note';
export type RefundMode = 'cash' | 'store_credit';
export type StaffRole = 'owner' | 'manager' | 'cashier';
export type AppMode = 'simple' | 'admin';

export interface ShopSettings {
  shop_name: string;
  branch_name: string;
  branch_code: string;
  address: string;
  phone: string;
  gstin: string;
  paper_mm: 58 | 80;
  prices_include_tax: boolean;
  round_to_rupee: boolean;
  low_rate: number;      // e.g. 5
  slab_price_paise: number; // e.g. 250000 (Rs 2,500.00)
  high_rate: number;     // e.g. 18
  return_days: number;
  discount_approval_pct: number;
  day_cutoff_time: string;
  next_barcode: number;
  next_bill_seq: number;
  next_return_seq: number;
}

export interface StaffUser {
  id: string;
  full_name: string;
  role: StaffRole;
  is_active: boolean;
  created_at: string;
}

export interface Category {
  id: string;
  name: string;
  sort_order: number;
  is_active: boolean;
}

export interface Variant {
  id: string;
  product_id: string;
  size: string;
  colour: string;
  sku: string | null;
  barcode: string | null;
  mrp_paise: number | null;
  price_paise: number;
  cost_paise: number | null;
  stock_qty: number;
  low_stock_level: number | null;
  exchange_count: number;
  sort_order: number;
  is_active: boolean;
}

export interface Product {
  id: string;
  category_id: string;
  category_name: string;
  name: string;
  brand: string | null;
  style_code: string | null;
  hsn_code: string | null;
  tax_mode: TaxMode;
  fixed_tax_rate: number | null;
  season: string | null;
  description: string | null;
  is_active: boolean;
  variants: Variant[];
}

export interface CatalogVariantHit {
  variant: Variant;
  product: Omit<Product, 'variants'>;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  gstin: string | null;
  address: string | null;
}

export interface SaleLineInput {
  variant_id: string;
  quantity: number;
  unit_price_paise: number;
  line_discount_paise: number;
}

export interface PaymentInput {
  mode: PaymentMode;
  amount_paise: number;
  reference_id?: string | null;
  credit_note_code?: string | null;
}

export interface SaleCreateInput {
  lines: SaleLineInput[];
  bill_discount_paise: number;
  discount_reason?: string | null;
  customer_id?: string | null;
  salesperson_id?: string | null;
  payments: PaymentInput[];
  approver_pin?: string | null;
  notes?: string | null;
}

export interface SaleLine {
  id: string;
  sale_id: string;
  variant_id: string;
  name_snapshot: string;
  size_snapshot: string;
  colour_snapshot: string;
  hsn_snapshot: string | null;
  barcode_snapshot: string | null;
  quantity: number;
  mrp_paise: number | null;
  unit_price_paise: number;
  line_discount_paise: number;
  discount_paise: number;
  tax_rate: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  line_total_paise: number;
  returned_quantity: number;
}

export interface SalePayment {
  id: string;
  sale_id: string;
  payment_mode: PaymentMode;
  amount_paise: number;
  reference_id: string | null;
  credit_note_id: string | null;
  created_at: string;
}

export interface Sale {
  id: string;
  sale_number: string;
  business_date: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_gstin: string | null;
  salesperson_id: string | null;
  salesperson_name: string | null;
  cashier_id: string;
  cashier_name: string;
  subtotal_paise: number;
  discount_paise: number;
  discount_reason: string | null;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  round_off_paise: number;
  grand_total_paise: number;
  paid_paise: number;
  status: 'paid' | 'voided';
  created_at: string;
  lines: SaleLine[];
  payments: SalePayment[];
}

export interface StoreCredit {
  id: string;
  code: string;
  return_id: string;
  customer_id: string | null;
  amount_paise: number;
  balance_paise: number;
  status: 'open' | 'used' | 'cancelled';
  created_at: string;
}

export interface ReturnCreateInput {
  sale_id: string;
  lines: { sale_line_id: string; quantity: number; restock: boolean }[];
  reason: string;
  refund_mode: RefundMode;
  approver_pin?: string | null;
}

export interface SaleReturn {
  id: string;
  return_number: string;
  sale_id: string;
  sale_number: string;
  business_date: string;
  reason: string;
  refund_mode: RefundMode;
  total_paise: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  credit_note_code: string | null;
  created_at: string;
  lines: {
    id: string;
    sale_line_id: string;
    name_snapshot: string;
    size_snapshot: string;
    colour_snapshot: string;
    quantity: number;
    amount_paise: number;
    restock: boolean;
  }[];
}

export interface Shift {
  id: string;
  day_number: number;
  session_number: number;
  business_date: string;
  cutoff_at: string;
  user_id: string;
  user_name: string;
  start_time: string;
  end_time: string | null;
  opening_cash_paise: number;
  closing_cash_paise: number | null;
  expected_cash_paise: number | null;
  variance_paise: number | null;
  status: 'open' | 'closed' | 'auto_closed';
  is_zero_activity: boolean;
}

export interface DayHistoryItem {
  day_number: number;
  business_date: string;
  status: 'open' | 'closed' | 'auto_closed';
  is_zero_activity: boolean;
  sales_count: number;
  grand_total_paise: number;
  returns_count: number;
  returns_total_paise: number;
  net_cash_paise: number;
  opened_at: string;
  closed_at: string | null;
}

export interface DayPreview {
  day_number: number;
  business_date: string;
  cutoff_at: string;
  is_open: boolean;
}

export interface StockMovement {
  id: string;
  variant_id: string;
  product_name: string;
  size: string;
  colour: string;
  kind: 'purchase' | 'sale' | 'sale_void' | 'return' | 'adjustment' | 'count';
  quantity: number;
  balance_after: number;
  unit_cost_paise: number | null;
  reason: string | null;
  created_at: string;
}

export interface PurchaseInput {
  supplier_name: string | null;
  invoice_number: string | null;
  received_on: string;
  notes: string | null;
  lines: { variant_id: string; quantity: number; unit_cost_paise: number | null }[];
}

export interface DayReport {
  business_date: string;
  sales_count: number;
  units_sold: number;
  subtotal_paise: number;
  discount_paise: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  round_off_paise: number;
  grand_total_paise: number;
  tax_by_rate: { rate: number; taxable_paise: number; tax_paise: number }[];
  payments_by_mode: { mode: PaymentMode; amount_paise: number; count: number }[];
  returns_count: number;
  returns_total_paise: number;
  cash_refunds_paise: number;
  store_credit_refunds_paise: number;
  net_cash_paise: number;
  top_products: { name: string; units: number; total_paise: number }[];
  units_by_size: { size: string; units: number }[];
}
