/**
 * The hardware shop module's client: types, adapters (the API speaks rupee strings, the apps use integer paise where the server
 * rounds to paise), client functions that take the shared `apiClient`, and TanStack Query hooks. Endpoints are added stage by stage.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient, toPaise, toRupees } from './client';
import type { PrintablePage, PrintRow } from './types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = Record<string, any>;

export const HARDWARE_API_PREFIX = '/hardware';
const P = HARDWARE_API_PREFIX;

export interface HardwarePage<T> {
  items: T[];
  total: number;
}

// ---- Stock (stage H2) -------------------------------------------------------------------------------------------------------
// Quantities are in the product's base unit (up to 3 decimals): numbers when read, strings when written, so a typed "12.5"
// reaches the server exactly. A cost per base unit can be a fraction of a paisa (33.3333 a metre), so costs are rupee numbers
// here, not integer paise; only stock value and delivery totals, which the server rounds to paise, are paise.

export interface HardwareStockUnit {
  unit: string;
  factor: number;
}

export interface HardwareStockRow {
  product_id: string;
  product_name: string;
  brand?: string;
  size_spec?: string;
  category_id: string;
  category_name: string;
  sku?: string;
  barcode?: string;
  base_unit: string;
  allow_fraction: boolean;
  price: number;
  quantity: number;
  low_stock_level?: number;
  is_low: boolean;
  is_out: boolean;
  /** Rupees per base unit. Owners and managers only. */
  cost_price?: number;
  stock_value_paise?: number;
  units: HardwareStockUnit[];
}

export interface HardwarePurchaseLine {
  product_id: string;
  product_name: string;
  size_spec?: string;
  unit: string;
  quantity: number;
  unit_cost?: number;
  line_cost_paise?: number;
  base_unit: string;
  base_quantity: number;
  base_unit_cost?: number;
}

export interface HardwarePurchase {
  id: string;
  branch_id: string;
  supplier_name?: string;
  invoice_number?: string;
  received_on: string;
  notes?: string;
  total_cost_paise: number;
  created_by?: string;
  created_at: string;
  lines: HardwarePurchaseLine[];
}

export interface HardwarePurchaseInput {
  branch_id?: string;
  supplier_name?: string;
  invoice_number?: string;
  received_on?: string;
  notes?: string;
  /** `unit` is the product's base unit when left out; `unit_cost` is rupees for one of that unit. */
  lines: { product_id: string; unit?: string; quantity: string; unit_cost?: string }[];
}

export type HardwareMovementKind = 'purchase' | 'sale' | 'sale_void' | 'return' | 'adjustment' | 'count';

export interface HardwareMovement {
  id: string;
  product_id: string;
  product_name: string;
  size_spec?: string;
  base_unit: string;
  kind: HardwareMovementKind;
  quantity: number;
  balance_after: number;
  unit_cost?: number;
  reason?: string;
  purchase_id?: string;
  created_by?: string;
  created_at: string;
}

export interface HardwareAdjustInput {
  branch_id?: string;
  product_id: string;
  /** Base units to add or remove; or `counted`, the physical count. Exactly one. */
  delta?: string;
  counted?: string;
  reason: string;
}

export interface HardwareStockQuery {
  branch_id?: string;
  search?: string;
  low_only?: boolean;
  category_id?: string;
  product_id?: string;
}

const optNumber = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));
const optPaise = (v: unknown) => (v === null || v === undefined ? undefined : toPaise(v as string));

export function adaptHardwareStockRow(raw: Raw): HardwareStockRow {
  return {
    product_id: raw.product_id, product_name: raw.product_name, brand: raw.brand ?? undefined, size_spec: raw.size_spec ?? undefined,
    category_id: raw.category_id, category_name: raw.category_name, sku: raw.sku ?? undefined, barcode: raw.barcode ?? undefined,
    base_unit: raw.base_unit, allow_fraction: raw.allow_fraction, price: Number(raw.price), quantity: raw.quantity,
    low_stock_level: raw.low_stock_level ?? undefined, is_low: raw.is_low, is_out: raw.is_out,
    cost_price: optNumber(raw.cost_price), stock_value_paise: optPaise(raw.stock_value),
    units: (raw.units ?? []).map((u: Raw) => ({ unit: u.unit, factor: Number(u.factor) })),
  };
}

function adaptHardwarePurchase(raw: Raw): HardwarePurchase {
  return {
    id: raw.id, branch_id: raw.branch_id, supplier_name: raw.supplier_name ?? undefined,
    invoice_number: raw.invoice_number ?? undefined, received_on: raw.received_on, notes: raw.notes ?? undefined,
    total_cost_paise: toPaise(raw.total_cost), created_by: raw.created_by ?? undefined, created_at: raw.created_at,
    lines: (raw.lines ?? []).map((l: Raw) => ({
      product_id: l.product_id, product_name: l.product_name, size_spec: l.size_spec ?? undefined, unit: l.unit,
      quantity: l.quantity, unit_cost: optNumber(l.unit_cost), line_cost_paise: optPaise(l.line_cost),
      base_unit: l.base_unit, base_quantity: l.base_quantity, base_unit_cost: optNumber(l.base_unit_cost),
    })),
  };
}

function adaptHardwareMovement(raw: Raw): HardwareMovement {
  return {
    id: raw.id, product_id: raw.product_id, product_name: raw.product_name, size_spec: raw.size_spec ?? undefined,
    base_unit: raw.base_unit, kind: raw.kind, quantity: raw.quantity, balance_after: raw.balance_after,
    unit_cost: optNumber(raw.unit_cost), reason: raw.reason ?? undefined, purchase_id: raw.purchase_id ?? undefined,
    created_by: raw.created_by ?? undefined, created_at: raw.created_at,
  };
}

type StockChanges = { branch_id?: string; low_stock_level?: string | null; cost_price?: string | null };

export const hardwareStockApi = {
  async stock(params: HardwareStockQuery = {}): Promise<HardwareStockRow[]> {
    const raw = await apiClient.request<Raw[]>('GET', `${P}/stock`, {
      query: {
        branch_id: params.branch_id, search: params.search, low_only: params.low_only ? 'true' : undefined,
        category_id: params.category_id, product_id: params.product_id,
      },
    });
    return raw.map(adaptHardwareStockRow);
  },
  /** `low_stock_level` in base units; `cost_price` in rupees per base unit. `null` clears. */
  async updateStock(productId: string, changes: StockChanges): Promise<HardwareStockRow> {
    return adaptHardwareStockRow(await apiClient.request<Raw>('PUT', `${P}/stock/${productId}`, { body: changes }));
  },
  /** Pass the same `idempotencyKey` when retrying so a delivery is not received twice. */
  async receive(input: HardwarePurchaseInput, idempotencyKey: string): Promise<HardwarePurchase> {
    const body = {
      branch_id: input.branch_id, supplier_name: input.supplier_name?.trim() || undefined,
      invoice_number: input.invoice_number?.trim() || undefined, received_on: input.received_on, notes: input.notes?.trim() || undefined,
      lines: input.lines,
    };
    return adaptHardwarePurchase(await apiClient.request<Raw>('POST', `${P}/purchases`, { body, idempotent: idempotencyKey }));
  },
  async purchases(branchId?: string): Promise<HardwarePage<HardwarePurchase>> {
    const raw = await apiClient.request<Raw>('GET', `${P}/purchases`, { query: { branch_id: branchId, limit: 50 } });
    return { items: raw.items.map(adaptHardwarePurchase), total: raw.total };
  },
  async adjust(input: HardwareAdjustInput, idempotencyKey: string): Promise<HardwareStockRow> {
    return adaptHardwareStockRow(await apiClient.request<Raw>('POST', `${P}/adjustments`, {
      body: { ...input, reason: input.reason.trim() }, idempotent: idempotencyKey,
    }));
  },
  async movements(params: { branch_id?: string; product_id?: string; kind?: HardwareMovementKind; limit?: number } = {}): Promise<HardwarePage<HardwareMovement>> {
    const raw = await apiClient.request<Raw>('GET', `${P}/movements`, { query: { ...params, limit: params.limit ?? 50 } });
    return { items: raw.items.map(adaptHardwareMovement), total: raw.total };
  },
};

// ---- Hooks ------------------------------------------------------------------------------------------------------------------

export const HARDWARE_KEYS = { all: ['hardware'] as const };

function useHardwareMutation<A, R>(fn: (args: A) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => queryClient.invalidateQueries({ queryKey: HARDWARE_KEYS.all }) });
}

export function useHardwareStock(params: HardwareStockQuery, enabled = true) {
  return useQuery({ queryKey: ['hardware', 'stock', params], queryFn: () => hardwareStockApi.stock(params), enabled, refetchInterval: 30000 });
}

export function useUpdateHardwareStock() {
  return useHardwareMutation(({ productId, changes }: { productId: string; changes: StockChanges }) =>
    hardwareStockApi.updateStock(productId, changes));
}

export function useReceiveHardwareStock() {
  return useHardwareMutation(({ input, idempotencyKey }: { input: HardwarePurchaseInput; idempotencyKey: string }) =>
    hardwareStockApi.receive(input, idempotencyKey));
}

export function useHardwarePurchases(branchId?: string, enabled = true) {
  return useQuery({ queryKey: ['hardware', 'purchases', branchId ?? ''], queryFn: () => hardwareStockApi.purchases(branchId), enabled });
}

export function useAdjustHardwareStock() {
  return useHardwareMutation(({ input, idempotencyKey }: { input: HardwareAdjustInput; idempotencyKey: string }) =>
    hardwareStockApi.adjust(input, idempotencyKey));
}

export function useHardwareMovements(params: { branch_id?: string; product_id?: string; kind?: HardwareMovementKind }, enabled = true) {
  return useQuery({ queryKey: ['hardware', 'movements', params], queryFn: () => hardwareStockApi.movements(params), enabled });
}

// ---- Catalogue (stage H1) ---------------------------------------------------------------------------------------------------
// Prices per base unit can carry 4 decimals (a screw at 0.045), so catalogue prices are rupee numbers, not paise. Every amount on
// an invoice (stages H3 onward) is rounded to paise by the server and is integer paise here.

export interface HardwareSettings {
  prices_include_tax: boolean;
  round_to_rupee: boolean;
  default_tax_rate: number;
  estimate_valid_days: number;
  state_code?: string;
}

export interface HardwareCategory {
  id: string;
  name: string;
  sort_order: number;
  is_active: boolean;
}

/** An alternate unit as stored: `factor` base units make one. Null prices follow the base price. */
export interface HardwareUnitRow {
  id?: string;
  unit: string;
  factor: number;
  price?: number;
  wholesale_price?: number;
  min_price?: number;
  barcode?: string;
}

/** One way to sell a product (the base unit first), every price worked out per that unit, in rupees. */
export interface HardwareUnitOption {
  unit: string;
  factor: number;
  is_base: boolean;
  barcode?: string;
  retail_price: number;
  wholesale_price: number;
  retail_floor?: number;
  wholesale_floor?: number;
  mrp?: number;
}

export interface HardwareProduct {
  id: string;
  category_id: string;
  category_name?: string;
  name: string;
  brand?: string;
  size_spec?: string;
  sku?: string;
  barcode?: string;
  hsn_code?: string;
  tax_rate: number;
  base_unit: string;
  allow_fraction: boolean;
  price: number;
  wholesale_price?: number;
  min_price?: number;
  mrp?: number;
  is_active: boolean;
  units: HardwareUnitRow[];
  options: HardwareUnitOption[];
  /** Base units in the branch asked about. */
  on_hand?: number;
}

/** What a product is saved with. Prices are rupee strings per base unit (up to 4 decimals). */
export interface HardwareProductInput {
  category_id: string;
  name: string;
  brand?: string | null;
  size_spec?: string | null;
  sku?: string | null;
  barcode?: string | null;
  hsn_code?: string | null;
  tax_rate?: string;
  base_unit: string;
  allow_fraction?: boolean;
  price: string;
  wholesale_price?: string | null;
  min_price?: string | null;
  mrp?: string | null;
  is_active?: boolean;
}

export interface HardwareUnitInput {
  unit: string;
  factor: string;
  price?: string | null;
  wholesale_price?: string | null;
  min_price?: string | null;
  barcode?: string | null;
}

export interface HardwareImportResult {
  products_created: number;
  products_updated: number;
  units_created: number;
  units_updated: number;
  categories_created: number;
  errors: { row: number; errors: string[] }[];
  dry_run: boolean;
}

export const HARDWARE_UNITS = ['pcs', 'box', 'pkt', 'dozen', 'set', 'pair', 'bag', 'bundle', 'roll', 'coil', 'kg', 'g', 'm', 'ft', 'sqft', 'l', 'ml'];

export function adaptHardwareProduct(raw: Raw): HardwareProduct {
  return {
    id: raw.id, category_id: raw.category_id, category_name: raw.category_name ?? undefined, name: raw.name,
    brand: raw.brand ?? undefined, size_spec: raw.size_spec ?? undefined, sku: raw.sku ?? undefined, barcode: raw.barcode ?? undefined,
    hsn_code: raw.hsn_code ?? undefined, tax_rate: Number(raw.tax_rate), base_unit: raw.base_unit, allow_fraction: raw.allow_fraction,
    price: Number(raw.price), wholesale_price: optNumber(raw.wholesale_price), min_price: optNumber(raw.min_price), mrp: optNumber(raw.mrp),
    is_active: raw.is_active,
    units: (raw.units ?? []).map((u: Raw): HardwareUnitRow => ({
      id: u.id, unit: u.unit, factor: Number(u.factor), price: optNumber(u.price), wholesale_price: optNumber(u.wholesale_price),
      min_price: optNumber(u.min_price), barcode: u.barcode ?? undefined,
    })),
    options: (raw.options ?? []).map((o: Raw): HardwareUnitOption => ({
      unit: o.unit, factor: Number(o.factor), is_base: o.is_base, barcode: o.barcode ?? undefined,
      retail_price: Number(o.retail_price), wholesale_price: Number(o.wholesale_price), retail_floor: optNumber(o.retail_floor),
      wholesale_floor: optNumber(o.wholesale_floor), mrp: optNumber(o.mrp),
    })),
    on_hand: raw.on_hand === null || raw.on_hand === undefined ? undefined : Number(raw.on_hand),
  };
}

const blankToNull = (v: string | null | undefined) => (v === undefined ? undefined : v === null || v.trim() === '' ? null : v.trim());

export const hardwareApi = {
  async settings(): Promise<HardwareSettings> {
    const raw = await apiClient.request<Raw>('GET', `${P}/settings`);
    return { ...raw, default_tax_rate: Number(raw.default_tax_rate), state_code: raw.state_code ?? undefined } as HardwareSettings;
  },
  async updateSettings(changes: Partial<Omit<HardwareSettings, 'default_tax_rate' | 'state_code'>> & { default_tax_rate?: string; state_code?: string | null }): Promise<HardwareSettings> {
    const raw = await apiClient.request<Raw>('PUT', `${P}/settings`, { body: changes });
    return { ...raw, default_tax_rate: Number(raw.default_tax_rate), state_code: raw.state_code ?? undefined } as HardwareSettings;
  },
  categories(includeInactive = false): Promise<HardwareCategory[]> {
    return apiClient.request<HardwareCategory[]>('GET', `${P}/categories`, { query: { include_inactive: includeInactive ? 'true' : undefined } });
  },
  createCategory(name: string): Promise<HardwareCategory> {
    return apiClient.request<HardwareCategory>('POST', `${P}/categories`, { body: { name: name.trim() } });
  },
  updateCategory(id: string, changes: Partial<Pick<HardwareCategory, 'name' | 'sort_order' | 'is_active'>>): Promise<HardwareCategory> {
    return apiClient.request<HardwareCategory>('PATCH', `${P}/categories/${id}`, { body: changes });
  },
  async products(params: { search?: string; category_id?: string; include_inactive?: boolean; branch_id?: string; limit?: number; offset?: number } = {}): Promise<HardwarePage<HardwareProduct>> {
    const raw = await apiClient.request<Raw>('GET', `${P}/products`, {
      query: { ...params, include_inactive: params.include_inactive ? 'true' : undefined, limit: params.limit ?? 100 },
    });
    return { items: raw.items.map(adaptHardwareProduct), total: raw.total };
  },
  async product(id: string, branchId?: string): Promise<HardwareProduct> {
    return adaptHardwareProduct(await apiClient.request<Raw>('GET', `${P}/products/${id}`, { query: { branch_id: branchId } }));
  },
  async createProduct(input: HardwareProductInput & { units?: HardwareUnitInput[] }): Promise<HardwareProduct> {
    const body = {
      ...input, brand: blankToNull(input.brand) ?? undefined, size_spec: blankToNull(input.size_spec) ?? undefined,
      sku: blankToNull(input.sku) ?? undefined, barcode: blankToNull(input.barcode) ?? undefined, hsn_code: blankToNull(input.hsn_code) ?? undefined,
      wholesale_price: blankToNull(input.wholesale_price) ?? undefined, min_price: blankToNull(input.min_price) ?? undefined,
      mrp: blankToNull(input.mrp) ?? undefined, tax_rate: blankToNull(input.tax_rate) ?? undefined,
      units: (input.units ?? []).map(cleanUnit),
    };
    return adaptHardwareProduct(await apiClient.request<Raw>('POST', `${P}/products`, { body }));
  },
  async updateProduct(id: string, changes: Partial<HardwareProductInput>): Promise<HardwareProduct> {
    const body: Raw = {};
    for (const [k, v] of Object.entries(changes)) body[k] = typeof v === 'string' ? blankToNull(v) : v;
    return adaptHardwareProduct(await apiClient.request<Raw>('PATCH', `${P}/products/${id}`, { body }));
  },
  async replaceUnits(id: string, units: HardwareUnitInput[]): Promise<HardwareProduct> {
    return adaptHardwareProduct(await apiClient.request<Raw>('PUT', `${P}/products/${id}/units`, { body: { units: units.map(cleanUnit) } }));
  },
  /** A scanned code: the product and the unit the code sells (a box barcode adds a box). 404 when unknown. */
  async lookup(code: string, branchId?: string): Promise<{ product: HardwareProduct; unit: HardwareUnitOption }> {
    const raw = await apiClient.request<Raw>('GET', `${P}/products/lookup`, { query: { code, branch_id: branchId } });
    const product = adaptHardwareProduct(raw.product);
    const unit = product.options.find((o) => o.unit === raw.unit.unit) ?? product.options[0];
    return { product, unit };
  },
  async search(params: { q?: string; category_id?: string; branch_id?: string; limit?: number }): Promise<HardwareProduct[]> {
    const raw = await apiClient.request<Raw[]>('GET', `${P}/catalog/search`, { query: { ...params, limit: params.limit ?? 40 } });
    return raw.map(adaptHardwareProduct);
  },
  /** `branchId`: where `opening_stock` is counted (the caller's branch when left out). */
  importCsv(csv: string, dryRun: boolean, branchId?: string): Promise<HardwareImportResult> {
    return apiClient.request<HardwareImportResult>('POST', `${P}/import`, { body: { csv, dry_run: dryRun, branch_id: branchId } });
  },
};

function cleanUnit(u: HardwareUnitInput): Raw {
  return {
    unit: u.unit, factor: u.factor.trim(), price: blankToNull(u.price) ?? undefined, wholesale_price: blankToNull(u.wholesale_price) ?? undefined,
    min_price: blankToNull(u.min_price) ?? undefined, barcode: blankToNull(u.barcode) ?? undefined,
  };
}

// ---- Sales (stages H3-H4) ---------------------------------------------------------------------------------------------------

export type HardwareSaleStatus = 'unpaid' | 'partially_paid' | 'paid' | 'voided';
export type HardwarePriceTier = 'retail' | 'wholesale';

export interface HardwareDocLine {
  id: string;
  product_id: string;
  name: string;
  size_spec?: string;
  hsn?: string;
  unit: string;
  unit_factor: number;
  quantity: number;
  base_quantity: number;
  unit_price_paise: number;
  line_discount_paise: number;
  discount_paise: number;
  tax_rate_percent: number;
  taxable_paise: number;
  line_total_paise: number;
  returned_base_quantity: number;
}

export interface HardwareSalePayment {
  id: string;
  payment_mode: string;
  amount_paise: number;
  status: 'success' | 'pending' | 'failed' | 'reversed';
  reference_id?: string | null;
  provider: string;
  billing_ref_no?: string;
  terminal?: Record<string, unknown>;
}

export interface HardwareCustomerRef {
  id: string;
  name: string;
  phone?: string;
  gstin?: string;
}

interface HardwareTotals {
  subtotal_paise: number;
  discount_paise: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  round_off_paise: number;
  total_paise: number;
  is_interstate: boolean;
  price_tier: HardwarePriceTier;
  customer?: HardwareCustomerRef;
  lines: HardwareDocLine[];
  created_at: string;
}

export interface HardwareSale extends HardwareTotals {
  id: string;
  number: string;
  business_date: string;
  status: HardwareSaleStatus;
  paid_paise: number;
  on_account_paise: number;
  balance_due_paise: number;
  place_of_supply?: string;
  payments: HardwareSalePayment[];
}

export interface HardwareLineInput {
  product_id: string;
  unit: string;
  /** Up to 3 decimals, as typed. */
  quantity: string;
  /** Only when the cashier changed the rate (per this unit). */
  unit_price_paise?: number;
  line_discount_paise?: number;
}

export interface HardwareCartInput {
  branch_id?: string;
  lines: HardwareLineInput[];
  bill_discount_paise?: number;
  discount_reason?: string;
  customer_id?: string;
  price_tier?: HardwarePriceTier;
  approver_pin?: string;
  notes?: string;
}

const customerRef = (c: Raw | null | undefined): HardwareCustomerRef | undefined =>
  c ? { id: c.id, name: c.name, phone: c.phone ?? undefined, gstin: c.gstin ?? undefined } : undefined;

function adaptLine(l: Raw): HardwareDocLine {
  return {
    id: l.id, product_id: l.product_id, name: l.name_snapshot, size_spec: l.size_spec_snapshot ?? undefined, hsn: l.hsn_snapshot ?? undefined,
    unit: l.unit, unit_factor: Number(l.unit_factor), quantity: Number(l.quantity), base_quantity: Number(l.base_quantity),
    unit_price_paise: toPaise(l.unit_price), line_discount_paise: toPaise(l.line_discount), discount_paise: toPaise(l.discount),
    tax_rate_percent: Number(l.tax_rate), taxable_paise: toPaise(l.taxable_value), line_total_paise: toPaise(l.line_total),
    returned_base_quantity: Number(l.returned_base_quantity ?? 0),
  };
}

function adaptTotals(raw: Raw): HardwareTotals {
  return {
    subtotal_paise: toPaise(raw.subtotal), discount_paise: toPaise(raw.discount_amount), taxable_paise: toPaise(raw.taxable_value),
    cgst_paise: toPaise(raw.tax_cgst), sgst_paise: toPaise(raw.tax_sgst), igst_paise: toPaise(raw.tax_igst),
    round_off_paise: toPaise(raw.round_off), total_paise: toPaise(raw.grand_total), is_interstate: !!raw.is_interstate,
    price_tier: raw.price_tier, customer: customerRef(raw.customer), lines: (raw.lines ?? []).map(adaptLine), created_at: raw.created_at,
  };
}

export function adaptHardwareSale(raw: Raw): HardwareSale {
  return {
    ...adaptTotals(raw), id: raw.id, number: raw.sale_number, business_date: raw.business_date, status: raw.status,
    paid_paise: toPaise(raw.paid_amount), on_account_paise: toPaise(raw.on_account_amount), balance_due_paise: toPaise(raw.balance_due),
    place_of_supply: raw.place_of_supply ?? undefined,
    payments: (raw.payments ?? []).map((p: Raw): HardwareSalePayment => ({
      id: p.id, payment_mode: p.payment_mode, amount_paise: toPaise(p.amount), status: p.status, reference_id: p.reference_id ?? null,
      provider: p.provider, billing_ref_no: p.provider_meta?.billing_ref_no ?? undefined, terminal: p.provider_meta ?? undefined,
    })),
  };
}

function cartBody(input: HardwareCartInput): Raw {
  return {
    branch_id: input.branch_id,
    lines: input.lines.map((l) => ({
      product_id: l.product_id, unit: l.unit, quantity: l.quantity,
      unit_price: l.unit_price_paise === undefined ? undefined : toRupees(l.unit_price_paise),
      line_discount: toRupees(l.line_discount_paise ?? 0),
    })),
    bill_discount: toRupees(input.bill_discount_paise ?? 0), discount_reason: input.discount_reason?.trim() || undefined,
    customer_id: input.customer_id, price_tier: input.price_tier, approver_pin: input.approver_pin || undefined,
    notes: input.notes?.trim() || undefined,
  };
}

const printable = (raw: Raw): PrintablePage => ({
  reference: raw.number, paper_mm: raw.paper_mm === 58 ? 58 : 80,
  rows: (raw.rows ?? []).map((r: Raw): PrintRow => ({ style: r.style, align: r.align, text: r.text })), text: raw.text ?? '',
});

export const hardwareSalesApi = {
  async create(input: HardwareCartInput & { client_sale_id?: string }, idempotencyKey: string): Promise<HardwareSale> {
    const body = { ...cartBody(input), client_sale_id: input.client_sale_id };
    return adaptHardwareSale(await apiClient.request<Raw>('POST', `${P}/sales`, { body, idempotent: idempotencyKey }));
  },
  async sale(id: string): Promise<HardwareSale> {
    return adaptHardwareSale(await apiClient.request<Raw>('GET', `${P}/sales/${id}`));
  },
  async list(params: { branch_id?: string; on_date?: string; status?: HardwareSaleStatus; search?: string; phone?: string; customer_id?: string; limit?: number } = {}): Promise<HardwarePage<HardwareSale>> {
    const raw = await apiClient.request<Raw>('GET', `${P}/sales`, { query: { ...params, limit: params.limit ?? 50 } });
    return { items: raw.items.map(adaptHardwareSale), total: raw.total };
  },
  async pay(saleId: string, input: { mode: string; amountPaise: number; reference?: string }, idempotencyKey: string): Promise<{ changePaise: number }> {
    const raw = await apiClient.request<Raw>('POST', `${P}/sales/${saleId}/payments`, {
      idempotent: idempotencyKey, body: { payment_mode: input.mode, amount: toRupees(input.amountPaise), reference_id: input.reference },
    });
    return { changePaise: toPaise(raw.change_due) };
  },
  async split(saleId: string, tenders: { mode: string; amountPaise: number; reference?: string }[], idempotencyKey: string): Promise<void> {
    await apiClient.request<Raw>('POST', `${P}/sales/${saleId}/payments/split`, {
      idempotent: idempotencyKey,
      body: { payments: tenders.map((t) => ({ payment_mode: t.mode, amount: toRupees(t.amountPaise), reference_id: t.reference })) },
    });
  },
  async startTerminal(saleId: string, input: { mode: 'card' | 'upi'; amountPaise: number }, idempotencyKey: string): Promise<HardwareSalePayment> {
    const raw = await apiClient.request<Raw>('POST', `${P}/sales/${saleId}/payments/terminal`, {
      idempotent: idempotencyKey, body: { payment_mode: input.mode, amount: toRupees(input.amountPaise), provider: 'pinelabs' },
    });
    return adaptHardwareSale(raw.sale).payments.find((p) => p.id === raw.payment.id)!;
  },
  async completeTerminal(paymentId: string, outcome: object): Promise<void> {
    await apiClient.request<Raw>('POST', `${P}/payments/${paymentId}/terminal/complete`, { body: outcome });
  },
  async reverse(paymentId: string, body: { reason: string; approver_pin?: string; details?: object; check_only?: boolean }): Promise<void> {
    await apiClient.request<Raw>('POST', `${P}/payments/${paymentId}/reverse`, { body: { ...body, approver_pin: body.approver_pin || undefined } });
  },
  /** Put the balance (or `amountPaise` of it) on the customer's account. Over the limit needs a manager's PIN. */
  async chargeToAccount(saleId: string, input: { amountPaise?: number; approverPin?: string }, idempotencyKey: string): Promise<HardwareSale> {
    return adaptHardwareSale(await apiClient.request<Raw>('POST', `${P}/sales/${saleId}/charge-to-account`, {
      idempotent: idempotencyKey,
      body: { amount: input.amountPaise === undefined ? undefined : toRupees(input.amountPaise), approver_pin: input.approverPin || undefined },
    }));
  },
  async setCustomer(saleId: string, customerId: string | null): Promise<HardwareSale> {
    return adaptHardwareSale(await apiClient.request<Raw>('PUT', `${P}/sales/${saleId}/customer`, { body: { customer_id: customerId } }));
  },
  async void(saleId: string, reason?: string, approverPin?: string): Promise<HardwareSale> {
    return adaptHardwareSale(await apiClient.request<Raw>('POST', `${P}/sales/${saleId}/void`, {
      body: { reason: reason?.trim() || undefined, approver_pin: approverPin || undefined },
    }));
  },
  async receiptPrint(saleId: string, paperMm: 58 | 80): Promise<PrintablePage> {
    return printable(await apiClient.request<Raw>('GET', `${P}/sales/${saleId}/receipt`, { query: { paper_mm: paperMm } }));
  },
  receiptHtml(saleId: string, paperMm: 58 | 80): Promise<string> {
    return apiClient.request<string>('GET', `${P}/sales/${saleId}/receipt`, { query: { format: 'html', paper_mm: paperMm }, text: true });
  },
  /** The A4 tax invoice for business buyers, as a printable HTML page. */
  invoiceA4(saleId: string): Promise<string> {
    return apiClient.request<string>('GET', `${P}/sales/${saleId}/receipt`, { query: { format: 'a4' }, text: true });
  },
};

export function useHardwareSale(id: string | undefined) {
  return useQuery({ queryKey: ['hardware', 'sale', id], queryFn: () => hardwareSalesApi.sale(id!), enabled: !!id });
}

export function useHardwareSales(params: { branch_id?: string; on_date?: string; status?: HardwareSaleStatus; search?: string; customer_id?: string }, enabled = true) {
  return useQuery({ queryKey: ['hardware', 'sales', params], queryFn: () => hardwareSalesApi.list(params), enabled });
}

export function useCreateHardwareSale() {
  return useHardwareMutation(({ input, idempotencyKey }: { input: HardwareCartInput & { client_sale_id?: string }; idempotencyKey: string }) =>
    hardwareSalesApi.create(input, idempotencyKey));
}

export function useVoidHardwareSale() {
  return useHardwareMutation(({ saleId, reason, approverPin }: { saleId: string; reason?: string; approverPin?: string }) =>
    hardwareSalesApi.void(saleId, reason, approverPin));
}

export function useSetHardwareSaleCustomer() {
  return useHardwareMutation(({ saleId, customerId }: { saleId: string; customerId: string | null }) =>
    hardwareSalesApi.setCustomer(saleId, customerId));
}

export function useChargeHardwareSale() {
  return useHardwareMutation(({ saleId, amountPaise, approverPin, idempotencyKey }: { saleId: string; amountPaise?: number; approverPin?: string; idempotencyKey: string }) =>
    hardwareSalesApi.chargeToAccount(saleId, { amountPaise, approverPin }, idempotencyKey));
}

export function useHardwareSearch(params: { q?: string; category_id?: string; branch_id?: string }, enabled = true) {
  return useQuery({ queryKey: ['hardware', 'search', params], queryFn: () => hardwareApi.search(params), enabled, staleTime: 15000 });
}

export function useHardwareCategories(includeInactive = false, enabled = true) {
  return useQuery({ queryKey: ['hardware', 'categories', includeInactive], queryFn: () => hardwareApi.categories(includeInactive), enabled });
}

export function useHardwareProducts(params: { search?: string; category_id?: string; include_inactive?: boolean; branch_id?: string } = {}, enabled = true) {
  return useQuery({ queryKey: ['hardware', 'products', params], queryFn: () => hardwareApi.products(params), enabled });
}

export function useHardwareSettings(enabled = true) {
  return useQuery({ queryKey: ['hardware', 'settings'], queryFn: () => hardwareApi.settings(), enabled });
}

export function useUpdateHardwareSettings() {
  return useHardwareMutation((changes: Parameters<typeof hardwareApi.updateSettings>[0]) => hardwareApi.updateSettings(changes));
}

export function useHardwareImport() {
  return useHardwareMutation(({ csv, dryRun, branchId }: { csv: string; dryRun: boolean; branchId?: string }) =>
    hardwareApi.importCsv(csv, dryRun, branchId));
}

// ---- Estimates (stage H6) ---------------------------------------------------------------------------------------------------

export type HardwareEstimateStatus = 'open' | 'converted' | 'cancelled';

export interface HardwareEstimate extends HardwareTotals {
  id: string;
  number: string;
  business_date: string;
  valid_until: string;
  party_name?: string;
  party_phone?: string;
  status: HardwareEstimateStatus;
  converted_sale_id?: string;
  discount_reason?: string;
  notes?: string;
}

export interface HardwareEstimateInput extends HardwareCartInput {
  party_name?: string;
  party_phone?: string;
  valid_days?: number;
}

export function adaptHardwareEstimate(raw: Raw): HardwareEstimate {
  return {
    ...adaptTotals(raw), id: raw.id, number: raw.estimate_number, business_date: raw.business_date, valid_until: raw.valid_until,
    party_name: raw.party_name ?? undefined, party_phone: raw.party_phone ?? undefined, status: raw.status,
    converted_sale_id: raw.converted_sale_id ?? undefined, discount_reason: raw.discount_reason ?? undefined, notes: raw.notes ?? undefined,
  };
}

const estimateBody = (input: HardwareEstimateInput): Raw => ({
  ...cartBody(input), party_name: input.party_name?.trim() || undefined, party_phone: input.party_phone?.trim() || undefined,
  valid_days: input.valid_days,
});

export const hardwareEstimatesApi = {
  async create(input: HardwareEstimateInput, idempotencyKey: string): Promise<HardwareEstimate> {
    return adaptHardwareEstimate(await apiClient.request<Raw>('POST', `${P}/estimates`, { body: estimateBody(input), idempotent: idempotencyKey }));
  },
  async update(id: string, input: HardwareEstimateInput): Promise<HardwareEstimate> {
    return adaptHardwareEstimate(await apiClient.request<Raw>('PATCH', `${P}/estimates/${id}`, { body: estimateBody(input) }));
  },
  async get(id: string): Promise<HardwareEstimate> {
    return adaptHardwareEstimate(await apiClient.request<Raw>('GET', `${P}/estimates/${id}`));
  },
  async list(params: { branch_id?: string; status?: HardwareEstimateStatus; search?: string; limit?: number } = {}): Promise<HardwarePage<HardwareEstimate>> {
    const raw = await apiClient.request<Raw>('GET', `${P}/estimates`, { query: { ...params, limit: params.limit ?? 50 } });
    return { items: raw.items.map(adaptHardwareEstimate), total: raw.total };
  },
  async convert(id: string, clientSaleId: string): Promise<HardwareSale> {
    return adaptHardwareSale(await apiClient.request<Raw>('POST', `${P}/estimates/${id}/convert`, { body: { client_sale_id: clientSaleId } }));
  },
  async cancel(id: string): Promise<HardwareEstimate> {
    return adaptHardwareEstimate(await apiClient.request<Raw>('POST', `${P}/estimates/${id}/cancel`));
  },
  async print(id: string, paperMm: 58 | 80): Promise<PrintablePage> {
    return printable(await apiClient.request<Raw>('GET', `${P}/estimates/${id}/receipt`, { query: { paper_mm: paperMm } }));
  },
  html(id: string, paperMm: 58 | 80): Promise<string> {
    return apiClient.request<string>('GET', `${P}/estimates/${id}/receipt`, { query: { format: 'html', paper_mm: paperMm }, text: true });
  },
  a4(id: string): Promise<string> {
    return apiClient.request<string>('GET', `${P}/estimates/${id}/receipt`, { query: { format: 'a4' }, text: true });
  },
};

export function useHardwareEstimates(params: { branch_id?: string; status?: HardwareEstimateStatus; search?: string }, enabled = true) {
  return useQuery({ queryKey: ['hardware', 'estimates', params], queryFn: () => hardwareEstimatesApi.list(params), enabled });
}

export function useSaveHardwareEstimate() {
  return useHardwareMutation(({ id, input, idempotencyKey }: { id?: string; input: HardwareEstimateInput; idempotencyKey: string }) =>
    id ? hardwareEstimatesApi.update(id, input) : hardwareEstimatesApi.create(input, idempotencyKey));
}

export function useConvertHardwareEstimate() {
  return useHardwareMutation(({ id, clientSaleId }: { id: string; clientSaleId: string }) => hardwareEstimatesApi.convert(id, clientSaleId));
}

export function useCancelHardwareEstimate() {
  return useHardwareMutation((id: string) => hardwareEstimatesApi.cancel(id));
}

// ---- Customer accounts (stage H5) -------------------------------------------------------------------------------------------

export type HardwareLedgerKind = 'opening' | 'sale' | 'receipt' | 'return' | 'adjustment';

export interface HardwareAccount {
  customer_id: string;
  customer?: HardwareCustomerRef;
  price_tier: HardwarePriceTier;
  credit_limit_paise: number;
  /** What the customer owes; negative is an advance the shop holds. */
  balance_paise: number;
  state_code?: string;
  is_active: boolean;
  /** False: the customer has no account yet (the values are the defaults). */
  exists: boolean;
  last_receipt_at?: string;
}

export interface HardwareLedgerEntry {
  id: string;
  kind: HardwareLedgerKind;
  amount_paise: number;
  balance_after_paise: number;
  sale_id?: string;
  return_id?: string;
  note?: string;
  reference?: string;
  created_at: string;
}

export interface HardwareStatement {
  customer: HardwareCustomerRef;
  date_from: string;
  date_to: string;
  opening_paise: number;
  closing_paise: number;
  entries: HardwareLedgerEntry[];
}

export interface HardwareOutstandingRow {
  customer: HardwareCustomerRef;
  balance_paise: number;
  credit_limit_paise: number;
  last_receipt_at?: string;
  days_since_receipt?: number;
}

export function adaptHardwareAccount(raw: Raw): HardwareAccount {
  return {
    customer_id: raw.customer_id, customer: customerRef(raw.customer), price_tier: raw.price_tier,
    credit_limit_paise: toPaise(raw.credit_limit ?? 0), balance_paise: toPaise(raw.balance), state_code: raw.state_code ?? undefined,
    is_active: raw.is_active, exists: raw.exists !== false, last_receipt_at: raw.last_receipt_at ?? undefined,
  };
}

const adaptEntry = (e: Raw): HardwareLedgerEntry => ({
  id: e.id, kind: e.kind, amount_paise: toPaise(e.amount), balance_after_paise: toPaise(e.balance_after), sale_id: e.sale_id ?? undefined,
  return_id: e.return_id ?? undefined, note: e.note ?? undefined, reference: e.reference ?? undefined, created_at: e.created_at,
});

export const hardwareAccountsApi = {
  async list(params: { search?: string; owing_only?: boolean; limit?: number } = {}): Promise<HardwarePage<HardwareAccount>> {
    const raw = await apiClient.request<Raw>('GET', `${P}/accounts`, {
      query: { search: params.search, owing_only: params.owing_only ? 'true' : undefined, limit: params.limit ?? 100 },
    });
    return { items: raw.items.map(adaptHardwareAccount), total: raw.total };
  },
  async get(customerId: string): Promise<HardwareAccount> {
    return adaptHardwareAccount(await apiClient.request<Raw>('GET', `${P}/accounts/${customerId}`));
  },
  async upsert(customerId: string, changes: { price_tier?: HardwarePriceTier; credit_limit_paise?: number; state_code?: string | null; is_active?: boolean }): Promise<HardwareAccount> {
    const body: Raw = { price_tier: changes.price_tier, state_code: changes.state_code, is_active: changes.is_active };
    if (changes.credit_limit_paise !== undefined) body.credit_limit = toRupees(changes.credit_limit_paise);
    return adaptHardwareAccount(await apiClient.request<Raw>('PUT', `${P}/accounts/${customerId}`, { body }));
  },
  async openingBalance(customerId: string, amountPaise: number, note?: string): Promise<HardwareAccount> {
    return adaptHardwareAccount(await apiClient.request<Raw>('POST', `${P}/accounts/${customerId}/opening-balance`, {
      body: { amount: toRupees(amountPaise), note: note?.trim() || undefined },
    }));
  },
  async adjust(customerId: string, amountPaise: number, note: string): Promise<HardwareAccount> {
    return adaptHardwareAccount(await apiClient.request<Raw>('POST', `${P}/accounts/${customerId}/adjustments`, {
      body: { amount: toRupees(amountPaise), note: note.trim() },
    }));
  },
  async receive(customerId: string, input: { branch_id?: string; amountPaise: number; mode: string; reference?: string }, idempotencyKey: string): Promise<HardwareAccount> {
    const raw = await apiClient.request<Raw>('POST', `${P}/accounts/${customerId}/receipts`, {
      idempotent: idempotencyKey,
      body: { branch_id: input.branch_id, amount: toRupees(input.amountPaise), payment_mode: input.mode, reference_id: input.reference?.trim() || undefined },
    });
    return adaptHardwareAccount(raw.account);
  },
  async ledger(customerId: string, limit = 50): Promise<HardwarePage<HardwareLedgerEntry>> {
    const raw = await apiClient.request<Raw>('GET', `${P}/accounts/${customerId}/ledger`, { query: { limit } });
    return { items: raw.items.map(adaptEntry), total: raw.total };
  },
  async statement(customerId: string, params: { from?: string; to?: string } = {}): Promise<HardwareStatement> {
    const raw = await apiClient.request<Raw>('GET', `${P}/accounts/${customerId}/statement`, { query: { ...params } });
    return {
      customer: customerRef(raw.customer)!, date_from: raw.date_from, date_to: raw.date_to, opening_paise: toPaise(raw.opening_balance),
      closing_paise: toPaise(raw.closing_balance), entries: raw.entries.map(adaptEntry),
    };
  },
  statementHtml(customerId: string, params: { from?: string; to?: string } = {}): Promise<string> {
    return apiClient.request<string>('GET', `${P}/accounts/${customerId}/statement`, { query: { ...params, format: 'html' }, text: true });
  },
  async outstanding(): Promise<{ total_paise: number; accounts: HardwareOutstandingRow[] }> {
    const raw = await apiClient.request<Raw>('GET', `${P}/reports/outstanding`);
    return {
      total_paise: toPaise(raw.total),
      accounts: raw.accounts.map((a: Raw): HardwareOutstandingRow => ({
        customer: customerRef(a.customer)!, balance_paise: toPaise(a.balance), credit_limit_paise: toPaise(a.credit_limit),
        last_receipt_at: a.last_receipt_at ?? undefined, days_since_receipt: a.days_since_receipt ?? undefined,
      })),
    };
  },
};

export function useHardwareAccount(customerId: string | undefined) {
  return useQuery({ queryKey: ['hardware', 'account', customerId], queryFn: () => hardwareAccountsApi.get(customerId!), enabled: !!customerId });
}

export function useHardwareAccounts(params: { search?: string; owing_only?: boolean }, enabled = true) {
  return useQuery({ queryKey: ['hardware', 'accounts', params], queryFn: () => hardwareAccountsApi.list(params), enabled });
}

export function useHardwareLedger(customerId: string | undefined) {
  return useQuery({ queryKey: ['hardware', 'ledger', customerId], queryFn: () => hardwareAccountsApi.ledger(customerId!), enabled: !!customerId });
}

export function useHardwareOutstanding(enabled = true) {
  return useQuery({ queryKey: ['hardware', 'outstanding'], queryFn: () => hardwareAccountsApi.outstanding(), enabled });
}

export function useUpsertHardwareAccount() {
  return useHardwareMutation(({ customerId, changes }: { customerId: string; changes: Parameters<typeof hardwareAccountsApi.upsert>[1] }) =>
    hardwareAccountsApi.upsert(customerId, changes));
}

export function useHardwareAccountReceipt() {
  return useHardwareMutation(({ customerId, input, idempotencyKey }: { customerId: string; input: Parameters<typeof hardwareAccountsApi.receive>[1]; idempotencyKey: string }) =>
    hardwareAccountsApi.receive(customerId, input, idempotencyKey));
}

export function useHardwareOpeningBalance() {
  return useHardwareMutation(({ customerId, amountPaise, note }: { customerId: string; amountPaise: number; note?: string }) =>
    hardwareAccountsApi.openingBalance(customerId, amountPaise, note));
}

export function useAdjustHardwareAccount() {
  return useHardwareMutation(({ customerId, amountPaise, note }: { customerId: string; amountPaise: number; note: string }) =>
    hardwareAccountsApi.adjust(customerId, amountPaise, note));
}

// ---- Returns and reports (stage H7) -----------------------------------------------------------------------------------------

export type HardwareRefundMode = 'cash' | 'account';

export interface HardwareReturn {
  id: string;
  number: string;
  sale_id: string;
  business_date: string;
  reason: string;
  refund_mode: HardwareRefundMode;
  total_paise: number;
  created_at: string;
  lines: { id: string; sale_line_id: string; unit: string; quantity: number; base_quantity: number; amount_paise: number; restock: boolean }[];
}

export interface HardwareReturnInput {
  sale_id: string;
  lines: { sale_line_id: string; unit?: string; quantity: string; restock?: boolean }[];
  reason: string;
  refund_mode: HardwareRefundMode;
  client_return_id?: string;
}

export function adaptHardwareReturn(raw: Raw): HardwareReturn {
  return {
    id: raw.id, number: raw.return_number, sale_id: raw.sale_id, business_date: raw.business_date, reason: raw.reason,
    refund_mode: raw.refund_mode, total_paise: toPaise(raw.total_amount), created_at: raw.created_at,
    lines: (raw.lines ?? []).map((l: Raw) => ({
      id: l.id, sale_line_id: l.sale_line_id, unit: l.unit, quantity: Number(l.quantity), base_quantity: Number(l.base_quantity),
      amount_paise: toPaise(l.amount), restock: l.restock,
    })),
  };
}

export interface HardwareReportMode {
  mode: string;
  count: number;
  amount_paise: number;
}

export interface HardwareReportProduct {
  name: string;
  size_spec?: string;
  base_unit?: string;
  quantity: number;
  value_paise: number;
}

export interface HardwareDayReport {
  date: string;
  sales: { count: number; subtotal_paise: number; discount_paise: number; taxable_paise: number; cgst_paise: number; sgst_paise: number; igst_paise: number; round_off_paise: number; total_paise: number };
  tax_by_rate: { rate: number; taxable_paise: number; tax_paise: number }[];
  payments: HardwareReportMode[];
  charged_to_account_paise: number;
  received_on_accounts: HardwareReportMode[];
  returns: { count: number; total_paise: number; cash_paise: number; account_paise: number };
  net_cash_paise: number;
  estimates_created: number;
  top_products: HardwareReportProduct[];
}

const adaptMode = (m: Raw): HardwareReportMode => ({ mode: m.mode, count: m.count, amount_paise: toPaise(m.amount) });
const adaptReportProduct = (p: Raw): HardwareReportProduct => ({
  name: p.name, size_spec: p.size_spec ?? undefined, base_unit: p.base_unit ?? undefined, quantity: Number(p.quantity), value_paise: toPaise(p.value),
});

export function adaptHardwareDayReport(raw: Raw): HardwareDayReport {
  const s = raw.sales;
  return {
    date: raw.date,
    sales: {
      count: s.count, subtotal_paise: toPaise(s.subtotal), discount_paise: toPaise(s.discount_amount), taxable_paise: toPaise(s.taxable_value),
      cgst_paise: toPaise(s.tax_cgst), sgst_paise: toPaise(s.tax_sgst), igst_paise: toPaise(s.tax_igst), round_off_paise: toPaise(s.round_off),
      total_paise: toPaise(s.grand_total),
    },
    tax_by_rate: raw.tax_by_rate.map((t: Raw) => ({ rate: Number(t.rate), taxable_paise: toPaise(t.taxable_value), tax_paise: toPaise(t.tax) })),
    payments: raw.payments.map(adaptMode), charged_to_account_paise: toPaise(raw.charged_to_account),
    received_on_accounts: raw.received_on_accounts.map(adaptMode),
    returns: { count: raw.returns.count, total_paise: toPaise(raw.returns.total), cash_paise: toPaise(raw.returns.cash_total), account_paise: toPaise(raw.returns.account_total) },
    net_cash_paise: toPaise(raw.net_cash), estimates_created: raw.estimates_created, top_products: raw.top_products.map(adaptReportProduct),
  };
}

export const hardwareReturnsApi = {
  async create(input: HardwareReturnInput, idempotencyKey: string): Promise<HardwareReturn> {
    const body = { ...input, reason: input.reason.trim(), client_return_id: input.client_return_id ?? idempotencyKey };
    return adaptHardwareReturn(await apiClient.request<Raw>('POST', `${P}/returns`, { body, idempotent: idempotencyKey }));
  },
  async list(params: { branch_id?: string; sale_id?: string; on_date?: string } = {}): Promise<HardwarePage<HardwareReturn>> {
    const raw = await apiClient.request<Raw>('GET', `${P}/returns`, { query: { ...params, limit: 50 } });
    return { items: raw.items.map(adaptHardwareReturn), total: raw.total };
  },
  async print(id: string, paperMm: 58 | 80): Promise<PrintablePage> {
    return printable(await apiClient.request<Raw>('GET', `${P}/returns/${id}/receipt`, { query: { paper_mm: paperMm } }));
  },
  html(id: string, paperMm: 58 | 80): Promise<string> {
    return apiClient.request<string>('GET', `${P}/returns/${id}/receipt`, { query: { format: 'html', paper_mm: paperMm }, text: true });
  },
};

export const hardwareReportsApi = {
  async day(params: { date?: string; branch_id?: string } = {}): Promise<HardwareDayReport> {
    return adaptHardwareDayReport(await apiClient.request<Raw>('GET', `${P}/reports/day`, { query: { ...params } }));
  },
  async salesByProduct(params: { from: string; to: string; branch_id?: string }): Promise<{ value_paise: number; products: HardwareReportProduct[] }> {
    const raw = await apiClient.request<Raw>('GET', `${P}/reports/sales-by-product`, { query: { ...params } });
    return { value_paise: toPaise(raw.value), products: raw.products.map(adaptReportProduct) };
  },
};

export function useCreateHardwareReturn() {
  return useHardwareMutation(({ input, idempotencyKey }: { input: HardwareReturnInput; idempotencyKey: string }) =>
    hardwareReturnsApi.create(input, idempotencyKey));
}

export function useHardwareDayReport(params: { date?: string; branch_id?: string }, enabled = true) {
  return useQuery({ queryKey: ['hardware', 'day', params], queryFn: () => hardwareReportsApi.day(params), enabled });
}

export function useHardwareSalesByProduct(params: { from: string; to: string; branch_id?: string }, enabled = true) {
  return useQuery({ queryKey: ['hardware', 'by-product', params], queryFn: () => hardwareReportsApi.salesByProduct(params), enabled });
}
