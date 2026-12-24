/**
 * HTTP client for the Restaurant ERP FastAPI backend.
 *
 * The backend speaks rupee decimal strings ("525.00") and lower-case enums; the apps use integer
 * paise and the enums in @repo/shared-utils. All conversion happens in the adapters below so
 * screens never see raw API shapes.
 */
import {
  KitchenStation,
  ShiftStatus,
  StaffRole,
  TableStatus,
  VoidApprovalStatus,
} from '@repo/shared-utils';
import {
  AuthSession,
  BillDiscount,
  CartLine,
  BusinessOverview,
  BusinessProfile,
  CashDay,
  Notice,
  OverviewPeriod,
  OverviewPoint,
  OverviewSlice,
  OverviewTotals,
  CashShift,
  Entitlements,
  KitchenTicket,
  PrintablePage,
  PrintRow,
  TerminalOutcome,
  CloudPaymentState,
  Bill,
  BillPayment,
  BillRefund,
  BillRefundInput,
  PaymentScope,
  UnfinishedPayment,
  UpiQr,
  BoardTicket,
  OrderDetail,
  OrderLine,
  PaymentInput,
  PaymentOutcome,
  BranchSummary,
  Category,
  DiningTable,
  Floor,
  FraudAuditLog,
  LiveKPIs,
  MenuItem,
  MenuItemUpdate,
  MenuItemCreate,
  ItemImportResult,
  Customer,
  CustomerBill,
  CustomerInput,
  StockAdjustment,
  StockItem,
  StockMovement,
  StockPurchase,
  StockPurchaseInput,
  StockSettings,
  RESTAURANT_SETTINGS,
  BusinessSettings,
  kitchenModeOf,
  PaymentBreakdown,
  ShiftClosureAudit,
  RosterEntry,
  Device,
  DeviceLink,
  DeviceSetupCode,
  TemporaryPassword,
  OfflineLease,
  OfflinePackDetails,
  OfflineSaleRecord,
  OfflineSaleResult,
  OfflineSettings,
  OfflineSettingsUpdate,
  StaffUser,
  TopSellingItem,
  VoidApprovalItem,
  ZReport,
  CardMachine,
  CardMachineInput,
  CardTransaction,
  CardMachineProvider,
} from './types';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Statuses a gateway gives while the server behind it is down or restarting. */
const GATEWAY_DOWN = new Set([502, 503, 504]);

/** The request got no answer from our server: no connection, a timeout, or only a gateway in front of a server that is down. */
export const isUnreachable = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 0 || GATEWAY_DOWN.has(error.status));

/**
 * The 403 codes that mean the whole business is locked: the operator suspended or cancelled it, or its subscription ran out.
 * `subscription_inactive` is not one of them: that business is read-only, and its staff keep working with what they can see.
 */
export type AccessBlockedCode = 'organization_suspended' | 'subscription_ended';
const ACCESS_BLOCKED_CODES = new Set<string>(['organization_suspended', 'subscription_ended']);

const textOrUndefined = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined);

/**
 * The business is locked. `message` is the server's own wording for whoever asked: the owner is told why, since when and whom
 * to call; everyone else only that the account is inactive. Show it as it is instead of composing text from the dates.
 */
export class AccessBlockedError extends ApiError {
  /** `inactive` for everyone but the owner. */
  readonly reason: string;
  /** ISO time the subscription ended (owner only). */
  readonly endedAt?: string;
  /** Phone or email of the platform's support (owner only, when one is configured). */
  readonly supportContact?: string;

  constructor(code: AccessBlockedCode, message: string, details: Record<string, unknown> = {}) {
    super(403, code, message, details);
    this.name = 'AccessBlockedError';
    this.reason = textOrUndefined(details.reason) ?? 'inactive';
    this.endedAt = textOrUndefined(details.ended_at);
    this.supportContact = textOrUndefined(details.support_contact);
  }
}

// ---------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------

/** "525.50" | 525.5 -> 52550 */
export function toPaise(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === '') return 0;
  return Math.round(Number(value) * 100);
}

/** 52550 -> "525.50" */
export function toRupees(paise: number): string {
  return (Math.round(paise) / 100).toFixed(2);
}

const TABLE_STATUS: Record<string, TableStatus> = {
  vacant: TableStatus.AVAILABLE,
  occupied: TableStatus.OCCUPIED,
  billed: TableStatus.BILLED,
  reserved: TableStatus.RESERVED,
};

const STATION_FROM_API: Record<string, KitchenStation> = {
  kitchen: KitchenStation.MAIN_KITCHEN,
  grill: KitchenStation.GRILL,
  dessert: KitchenStation.DESSERT,
};

/** Stations the backend supports, in display order. */
export const SUPPORTED_STATIONS: KitchenStation[] = [
  KitchenStation.MAIN_KITCHEN,
  KitchenStation.GRILL,
  KitchenStation.DESSERT,
];

function stationToApi(station: KitchenStation | string | undefined): string {
  const entry = Object.entries(STATION_FROM_API).find(([, s]) => s === station);
  return entry ? entry[0] : 'kitchen';
}

const roleFromApi = (role: string): StaffRole => (role.toUpperCase() as StaffRole);
const roleToApi = (role: StaffRole | string): string => String(role).toLowerCase();

// ---------------------------------------------------------------------------
// Raw API shapes (only the fields the adapters read)
// ---------------------------------------------------------------------------

type Raw = Record<string, any>;
interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

// ---------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------

function adaptFloorPlan(floor: Raw): Floor {
  return {
    id: floor.id,
    branch_id: floor.branch_id,
    name: floor.name,
    section: floor.name,
    sort_order: floor.sort_order ?? 0,
    tables: (floor.tables ?? []).map((t: Raw): DiningTable => ({
      id: t.id,
      floor_id: t.floor_id,
      table_number: t.table_number,
      capacity: t.capacity,
      status: TABLE_STATUS[t.status] ?? TableStatus.AVAILABLE,
      section: floor.name,
      merged_into_table_id: t.merged_into_table_id ?? undefined,
    })),
  };
}

function adaptStaff(raw: Raw): StaffUser {
  return {
    id: raw.id,
    username: raw.username,
    email: raw.email ?? undefined,
    full_name: raw.full_name,
    role: roleFromApi(raw.role),
    branch_id: raw.branch_id ?? undefined,
    is_active: raw.is_active,
    must_change_password: raw.must_change_password === true,
  };
}

function adaptMenuItem(raw: Raw): MenuItem {
  return {
    id: raw.id,
    category_id: raw.category_id,
    name: raw.name,
    description: raw.description ?? undefined,
    base_price_paise: toPaise(raw.base_price),
    tax_rate_percent: Number(raw.tax_rate),
    station: STATION_FROM_API[raw.station] ?? KitchenStation.MAIN_KITCHEN,
    is_active: raw.is_active,
    is_available_86: raw.is_available_86,
    image_url: raw.image_url ?? undefined,
    barcode: raw.barcode ?? undefined,
    sku: raw.sku ?? undefined,
    hsn_code: raw.hsn_code ?? undefined,
    unit: raw.unit ?? 'pcs',
    sold_by_weight: !!raw.sold_by_weight,
    variants: (raw.variants ?? [])
      .filter((v: Raw) => v.is_active !== false)
      .map((v: Raw) => ({
        id: v.id,
        item_id: v.item_id,
        name: v.name,
        price_paise: toPaise(v.price),
        is_available_86: v.is_available_86,
      })),
    modifier_group_ids: (raw.modifier_groups ?? []).map((g: Raw) => g.id),
    modifier_groups: (raw.modifier_groups ?? []).map((g: Raw) => ({
      id: g.id,
      name: g.name,
      min_selection: g.min_selection,
      max_selection: g.max_selection,
      is_forced: g.min_selection > 0,
      modifiers: (g.modifiers ?? []).map((m: Raw) => ({
        id: m.id,
        group_id: m.group_id,
        name: m.name,
        price_paise: toPaise(m.price),
        is_available: m.is_available,
      })),
    })),
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
}

function adaptCategory(raw: Raw): Category {
  const items = (raw.items ?? []).map(adaptMenuItem);
  return {
    id: raw.id,
    name: raw.name,
    description: raw.description ?? undefined,
    sort_order: raw.sort_order,
    station_default: items[0]?.station ?? KitchenStation.MAIN_KITCHEN,
    tax_rate_percent: items[0]?.tax_rate_percent ?? 5,
    is_active: raw.is_active,
    items,
  };
}

const AUDIT_HIGH_RISK = new Set(['kot_void', 'bill_void', 'bill_refund', 'payment_reverse', 'high_discount', 'cash_variance', 'login_lockout']);

function rupees(value: unknown): string {
  return `₹${Math.round(Number(value ?? 0)).toLocaleString('en-IN')}`;
}

/** One-line description of an audit entry, built from its structured details. */
function describeAudit(raw: Raw): string {
  const d: Raw = raw.details ?? {};
  switch (raw.action_type) {
    case 'kot_void':
      return `Voided ${d.kot_number ?? 'KOT'}${d.reason ? ` — ${d.reason}` : ''}`;
    case 'order_cancel':
      return `Cancelled order ${d.order_number ?? ''}${d.reason ? ` — ${d.reason}` : ''}`.trim();
    case 'order_item_cancel':
      return `Cancelled ${d.item ?? 'item'} on ${d.order_number ?? 'order'}`;
    case 'bill_void':
      return `Voided bill ${d.bill_number ?? ''}${d.reason ? ` — ${d.reason}` : ''}`.trim();
    case 'bill_refund':
      return `Refunded ${rupees(raw.amount)} (${d.mode ?? 'cash'}) on ${d.bill_number ?? 'bill'}${d.reason ? ` — ${d.reason}` : ''}`;
    case 'payment_reverse':
      return `Reversed a terminal payment on ${d.bill_number ?? d.sale_number ?? 'a bill'}${d.reason ? ` — ${d.reason}` : ''}`;
    case 'high_discount':
      return `Discount ${rupees(raw.amount)} on ${d.bill_number ?? 'bill'} (subtotal ${rupees(d.subtotal)})`;
    case 'table_transfer':
      return 'Table transfer';
    case 'table_merge':
      return 'Tables merged';
    case 'login_lockout':
      return `Sign-in locked after failed attempts${d.username ? ` (${d.username})` : ''}`;
    case 'cash_variance':
      return `Cash variance at shift close: expected ${rupees(d.expected)}, counted ${rupees(d.dropped)}`;
    default:
      return String(raw.action_type).replace(/_/g, ' ');
  }
}

function adaptAudit(raw: Raw): FraudAuditLog {
  return {
    id: raw.id,
    action_type: raw.action_type,
    actor_id: raw.actor_id ?? '',
    actor_name: raw.actor_name ?? 'System',
    details: describeAudit(raw),
    amount_paise: raw.amount != null ? Math.abs(toPaise(raw.amount)) : undefined,
    risk_level: AUDIT_HIGH_RISK.has(raw.action_type) ? 'HIGH' : 'MEDIUM',
    timestamp: raw.created_at,
  };
}

function adaptVoidRequest(raw: Raw): VoidApprovalItem {
  const items: Raw[] = raw.items ?? [];
  return {
    id: raw.id,
    kot_id: raw.kot_id,
    kot_number: raw.kot_number,
    station: STATION_FROM_API[raw.station] ?? KitchenStation.MAIN_KITCHEN,
    kot_status: raw.kot_status,
    order_id: raw.order_id,
    table_number: raw.table_number ?? 'Takeaway',
    requested_by_user_id: raw.requested_by_id,
    requested_by_user_name: raw.requested_by_name,
    item_name: items.map((i) => i.name).join(', '),
    quantity: items.reduce((sum, i) => sum + (i.quantity ?? 0), 0),
    items: items.map((i) => ({ name: i.name, quantity: i.quantity })),
    amount_paise: toPaise(raw.amount),
    wastage_reason: raw.reason,
    status: String(raw.status).toUpperCase() as VoidApprovalStatus,
    requested_at: raw.created_at,
    reviewed_at: raw.reviewed_at ?? undefined,
    reviewed_by_user_id: raw.reviewed_by_name ?? undefined,
    review_note: raw.review_note ?? undefined,
  };
}

function adaptBoardTicket(raw: Raw): BoardTicket {
  return {
    id: raw.id,
    kot_number: raw.kot_number,
    station: STATION_FROM_API[raw.station] ?? KitchenStation.MAIN_KITCHEN,
    status: raw.status,
    fulfilment: raw.fulfilment ?? 'screen',
    print_count: raw.print_count ?? 0,
    table_label: raw.table_number ?? 'Takeaway',
    order_id: raw.order_id,
    order_number: raw.order_number ?? '',
    waiter_id: raw.waiter_id ?? undefined,
    items: (raw.items ?? [])
      .filter((i: Raw) => i.status !== 'voided')
      .map((i: Raw) => ({ name: i.item_name, quantity: i.quantity, notes: i.notes ?? undefined })),
    created_at: raw.created_at,
  };
}

function adaptOrderLine(raw: Raw): OrderLine {
  return {
    id: raw.id,
    item_id: raw.item_id,
    variant_id: raw.variant_id ?? undefined,
    name: raw.name_snapshot,
    variant_name: raw.variant_name_snapshot ?? undefined,
    modifiers: (raw.modifiers ?? []).map((m: Raw) => m.name_snapshot),
    quantity: raw.quantity,
    unit_price_paise: toPaise(raw.unit_price_snapshot),
    line_total_paise: toPaise(raw.line_total),
    status: raw.status,
    notes: raw.notes ?? undefined,
    station: STATION_FROM_API[raw.station_snapshot] ?? KitchenStation.MAIN_KITCHEN,
    unit: raw.unit_snapshot ?? 'pcs',
  };
}

function adaptOrder(raw: Raw): OrderDetail {
  return {
    id: raw.id,
    order_number: raw.order_number,
    order_type: raw.order_type,
    token_number: raw.token_number ?? undefined,
    status: raw.status,
    table_id: raw.table_id ?? undefined,
    customer_id: raw.customer_id ?? undefined,
    client_sale_id: raw.client_sale_id ?? undefined,
    guest_count: raw.guest_count,
    version: raw.version,
    subtotal_paise: toPaise(raw.subtotal),
    created_at: raw.created_at,
    lines: (raw.items ?? []).map(adaptOrderLine),
  };
}

function adaptDevice(raw: Raw): Device {
  return {
    id: raw.id,
    branch_id: raw.branch_id,
    device_id: raw.device_id,
    name: raw.name ?? undefined,
    offline_enabled: raw.offline_enabled,
    series_letter: raw.series_letter ?? undefined,
    last_seen_at: raw.last_seen_at ?? undefined,
    revoked_at: raw.revoked_at ?? undefined,
    revoked_by_id: raw.revoked_by_id ?? undefined,
    created_at: raw.created_at,
  };
}

function adaptOfflineSettings(raw: Raw): OfflineSettings {
  return {
    offline_allowed: raw.offline_allowed,
    offline_max_hours: raw.offline_max_hours,
    offline_max_sales: raw.offline_max_sales,
    offline_max_cash_paise: toPaise(raw.offline_max_cash),
    module_enabled: raw.module_enabled,
  };
}

function adaptOfflineSale(raw: Raw): OfflineSaleRecord {
  return {
    id: raw.id,
    branch_id: raw.branch_id,
    device_id: raw.device_id,
    bill_number: raw.bill_number,
    sold_at: raw.sold_at,
    received_at: raw.received_at,
    grand_total_paise: toPaise(raw.grand_total),
    status: raw.status,
    issues: raw.issues ?? [],
    lines: (raw.payload?.lines ?? []).map((l: Raw) => ({
      name: l.name, variant_name: l.variant_name ?? undefined, quantity: Number(l.quantity), unit: l.unit, line_total_paise: toPaise(l.line_total),
    })),
    payments: (raw.payload?.payments ?? []).map((p: Raw) => ({
      payment_mode: p.payment_mode, amount_paise: toPaise(p.amount), reference_id: p.reference_id ?? undefined,
    })),
    resolved_at: raw.resolved_at ?? undefined,
    resolution: raw.resolution ?? undefined,
  };
}

function adaptCustomer(raw: Raw): Customer {
  return {
    id: raw.id,
    name: raw.name,
    phone: raw.phone ?? undefined,
    email: raw.email ?? undefined,
    gstin: raw.gstin ?? undefined,
    address: raw.address ?? undefined,
    notes: raw.notes ?? undefined,
    is_active: raw.is_active,
    visits: raw.visits ?? 0,
    total_spent_paise: toPaise(raw.total_spent),
    last_visit_at: raw.last_visit_at ?? undefined,
    created_at: raw.created_at,
  };
}

/** Empty text boxes are sent as null, which clears the field on an update and is ignored on a new customer. */
function customerBody(input: Partial<CustomerInput>): Raw {
  const body: Raw = {};
  for (const key of ['name', 'phone', 'email', 'gstin', 'address', 'notes'] as const) {
    if (input[key] !== undefined) body[key] = input[key]!.trim() || null;
  }
  return body;
}

function adaptTicket(raw: Raw): KitchenTicket {
  return {
    id: raw.id,
    kot_number: raw.kot_number,
    station: STATION_FROM_API[raw.station] ?? KitchenStation.MAIN_KITCHEN,
    status: raw.status,
    fulfilment: raw.fulfilment ?? 'screen',
    print_count: raw.print_count ?? 0,
    table_label: raw.order_number ? raw.table_number ?? 'Takeaway' : undefined,
    order_number: raw.order_number ?? undefined,
    void_printed: !!raw.void_printed_at,
    items: (raw.items ?? []).map((i: Raw) => ({
      order_item_id: i.order_item_id,
      name: i.item_name,
      quantity: i.quantity,
      notes: i.notes ?? undefined,
      status: i.status,
    })),
    created_at: raw.created_at,
  };
}

const cartToApi = (line: CartLine) => ({
  item_id: line.item_id,
  variant_id: line.variant_id,
  quantity: line.quantity,
  notes: line.notes || undefined,
  modifier_ids: line.modifier_ids,
});

function adaptShift(raw: Raw): ShiftClosureAudit {
  return {
    id: raw.id,
    user_id: raw.user_id,
    cashier_name: raw.user_name,
    branch_id: raw.branch_id,
    start_time: raw.start_time,
    end_time: raw.end_time ?? undefined,
    opening_float_paise: toPaise(raw.opening_cash),
    cash_sales_paise: toPaise(raw.cash_sales),
    card_sales_paise: 0,
    upi_sales_paise: 0,
    expected_cash_paise: toPaise(raw.expected_cash),
    blind_drop_cash_paise: toPaise(raw.blind_drop_cash),
    variance_paise: toPaise(raw.cash_variance),
    status: String(raw.status).toUpperCase() as ShiftStatus,
  };
}

function adaptPayments(raw: Raw | undefined): PaymentBreakdown {
  return {
    cash_paise: toPaise(raw?.cash),
    card_paise: toPaise(raw?.card),
    upi_paise: toPaise(raw?.upi),
    total_paise: toPaise(raw?.total),
  };
}

function adaptTopItems(rows: Raw[] | undefined): TopSellingItem[] {
  return (rows ?? []).map((r) => ({
    item_id: r.name,
    name: r.name,
    quantity: r.quantity,
    total_sales_paise: toPaise(r.total),
    category_name: r.category ?? '',
  }));
}

function adaptBill(raw: Raw): Bill {
  return {
    id: raw.id,
    order_id: raw.order_id,
    bill_number: raw.bill_number,
    status: raw.status,
    subtotal_paise: toPaise(raw.subtotal),
    cgst_paise: toPaise(raw.tax_cgst),
    sgst_paise: toPaise(raw.tax_sgst),
    discount_paise: toPaise(raw.discount_amount),
    grand_total_paise: toPaise(raw.grand_total),
    paid_paise: toPaise(raw.paid_amount),
    refunded_paise: toPaise(raw.refunded_amount ?? 0),
    balance_due_paise: toPaise(raw.balance_due),
    settled_at: raw.settled_at ?? undefined,
    refunds: (raw.refunds ?? []).map(
      (r: Raw): BillRefund => ({
        id: r.id,
        refund_number: r.refund_number,
        refund_mode: r.refund_mode,
        amount_paise: toPaise(r.amount),
        reference_id: r.reference_id ?? undefined,
        reason: r.reason,
        created_at: r.created_at,
      }),
    ),
    payments: (raw.payments ?? []).map(
      (p: Raw): BillPayment => ({
        id: p.id,
        payment_mode: p.payment_mode,
        amount_paise: toPaise(p.amount),
        reference_id: p.reference_id ?? undefined,
        provider: p.provider ?? 'manual',
        status: p.status,
        billing_ref_no: p.provider_meta?.billing_ref_no ?? undefined,
        terminal: p.provider_meta ?? undefined,
        created_at: p.created_at,
      }),
    ),
    created_at: raw.created_at,
  };
}

const adaptBranch = (b: Raw): BranchSummary => ({
  id: b.id, name: b.name, code: b.code, is_active: b.is_active, upi_vpa: b.upi_vpa ?? undefined, upi_payee_name: b.upi_payee_name ?? undefined,
});

function adaptPrintable(reference: string, raw: Raw): PrintablePage {
  return {
    reference,
    paper_mm: raw.paper_mm === 58 ? 58 : 80,
    rows: (raw.rows ?? []).map((r: Raw): PrintRow => ({ style: r.style, align: r.align, text: r.text })),
    text: raw.text ?? '',
  };
}

const optionalPaise = (value: unknown) => (value === null || value === undefined ? undefined : toPaise(value as string));

const adaptPoint = (p: Raw): OverviewPoint => ({ label: p.label, sales_paise: toPaise(p.sales), bills: p.bills });
const adaptSlice = (s: Raw): OverviewSlice => ({ name: s.name, amount_paise: toPaise(s.amount), count: s.count });
const adaptTotals = (t: Raw): OverviewTotals => ({
  net_sales_paise: toPaise(t.net_sales),
  gross_sales_paise: toPaise(t.gross_sales),
  discounts_paise: toPaise(t.discounts),
  tax_paise: toPaise(t.tax),
  bills: t.bills,
  average_bill_paise: toPaise(t.average_bill),
  guests: t.guests,
  cancellations: t.cancellations,
  cancelled_paise: toPaise(t.cancelled_amount),
  refunds_paise: toPaise(t.refunds ?? 0),
});

function adaptOverview(raw: Raw): BusinessOverview {
  return {
    period: raw.period,
    start: raw.start,
    end: raw.end,
    branches: raw.branches,
    totals: adaptTotals(raw.totals),
    previous: adaptTotals(raw.previous),
    changes: raw.changes,
    trend: raw.trend.map(adaptPoint),
    by_hour: raw.by_hour.map(adaptPoint),
    by_weekday: raw.by_weekday.map(adaptPoint),
    categories: raw.categories.map(adaptSlice),
    top_items: raw.top_items.map((i: Raw) => ({ name: i.name, category: i.category ?? undefined, quantity: i.quantity, total_paise: toPaise(i.total) })),
    staff: raw.staff.map(adaptSlice),
    order_types: raw.order_types.map(adaptSlice),
    payments: adaptPayments(raw.payments),
  };
}

function adaptProfile(raw: Raw): BusinessProfile {
  return {
    name: raw.name,
    display_name: raw.display_name ?? undefined,
    registered_name: raw.registered_name,
    logo_data_url: raw.logo_data_url ?? undefined,
  };
}

function adaptCashDay(raw: Raw): CashDay {
  return {
    status: raw.status,
    business_date: raw.business_date,
    id: raw.id ?? undefined,
    opened_at: raw.opened_at ?? undefined,
    opened_by: raw.opened_by ?? undefined,
    opening_cash_paise: optionalPaise(raw.opening_cash),
    closed_at: raw.closed_at ?? undefined,
    counted_cash_paise: optionalPaise(raw.counted_cash),
    expected_cash_paise: optionalPaise(raw.expected_cash),
    variance_paise: optionalPaise(raw.cash_variance),
    stale: !!raw.stale,
  };
}

function adaptCashShift(raw: Raw): CashShift {
  return {
    id: raw.id,
    start_time: raw.start_time,
    opening_cash_paise: toPaise(raw.opening_cash),
    status: String(raw.status),
    expected_cash_paise: raw.expected_cash != null ? toPaise(raw.expected_cash) : undefined,
    variance_paise: raw.cash_variance != null ? toPaise(raw.cash_variance) : undefined,
  };
}

function paymentBody(p: PaymentInput): Raw {
  return { payment_mode: p.payment_mode, amount: toRupees(p.amount_paise), reference_id: p.reference_id || undefined };
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface ApiClientOptions {
  baseUrl?: string;
  token?: string;
  onUnauthorized?: () => void;
  /**
   * The server refused because the business is locked: at sign-in, on any request, or on a device call. It can fire several times
   * in a row (requests already on their way), so the handler must not mind being called again.
   */
  onAccessBlocked?: (error: AccessBlockedError) => void;
  /** After every request: whether our server answered it at all (a refusal is an answer). */
  onReach?: (reached: boolean) => void;
}

/** How long any API call may take before it is abandoned (see `request`). */
export const REQUEST_TIMEOUT_MS = 20000;

export function newIdempotencyKey(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function adaptStockItem(raw: Raw): StockItem {
  return {
    item_id: raw.item_id,
    name: raw.name,
    category_id: raw.category_id,
    category_name: raw.category_name,
    unit: raw.unit,
    sku: raw.sku ?? undefined,
    barcode: raw.barcode ?? undefined,
    quantity: Number(raw.quantity),
    low_stock_level: raw.low_stock_level != null ? Number(raw.low_stock_level) : undefined,
    is_low: raw.is_low,
    is_out: raw.is_out,
    is_tracked: raw.is_tracked,
    cost_price_paise: raw.cost_price != null ? toPaise(raw.cost_price) : undefined,
    stock_value_paise: raw.stock_value != null ? toPaise(raw.stock_value) : undefined,
    updated_at: raw.updated_at,
  };
}

function adaptStockPurchase(raw: Raw): StockPurchase {
  return {
    id: raw.id,
    supplier_name: raw.supplier_name ?? undefined,
    invoice_number: raw.invoice_number ?? undefined,
    received_on: raw.received_on,
    notes: raw.notes ?? undefined,
    total_cost_paise: toPaise(raw.total_cost),
    created_by: raw.created_by ?? undefined,
    created_at: raw.created_at,
    lines: (raw.lines ?? []).map((l: Raw) => ({
      item_id: l.item_id,
      name: l.name,
      unit: l.unit,
      quantity: Number(l.quantity),
      unit_cost_paise: l.unit_cost != null ? toPaise(l.unit_cost) : undefined,
      line_cost_paise: l.line_cost != null ? toPaise(l.line_cost) : undefined,
    })),
  };
}

export class RestaurantApiClient {
  private baseUrl: string;
  private token?: string;
  private onUnauthorized?: () => void;
  private onAccessBlocked?: (error: AccessBlockedError) => void;
  private onReach?: (reached: boolean) => void;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'http://localhost:8000').replace(/\/$/, '');
    this.token = options.token;
    this.onUnauthorized = options.onUnauthorized;
    this.onAccessBlocked = options.onAccessBlocked;
    this.onReach = options.onReach;
  }

  configure(options: ApiClientOptions) {
    if (options.baseUrl) this.baseUrl = options.baseUrl.replace(/\/$/, '');
    if ('token' in options) this.token = options.token;
    if (options.onUnauthorized) this.onUnauthorized = options.onUnauthorized;
    if (options.onAccessBlocked) this.onAccessBlocked = options.onAccessBlocked;
    if (options.onReach) this.onReach = options.onReach;
  }

  setToken(token?: string) {
    this.token = token;
  }

  /** A quick question to the server that needs no sign-in: is it there? Never throws. */
  async ping(timeoutMs = 4000): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return (await fetch(`${this.baseUrl}/health`, { signal: controller.signal, cache: 'no-store' })).ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Sign out: forget the session here at once, and tell the server so the token stops working now rather than at its expiry.
   * Never throws and never waits: signing out (or locking the till) must work offline. Safe from an `onUnauthorized` handler,
   * since the call cannot trigger that handler again. The person's other sessions carry on.
   */
  logout(): void {
    const token = this.token;
    this.token = undefined;
    if (!token) return;
    this.request('POST', '/staff/auth/logout', {
      anonymous: true,
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: 5000,
    }).catch(() => undefined);
  }

  /** Tells the app its business is locked. Requests do this themselves; the realtime client calls it for a revoked stream. */
  reportAccessBlocked(error: AccessBlockedError) {
    this.onAccessBlocked?.(error);
  }

  /** Public so each shop module's own client file (apparel.ts, hardware.ts) can call its endpoints. */
  async request<T>(
    method: string,
    path: string,
    options: { body?: unknown; query?: Record<string, string | number | undefined>;
      idempotent?: boolean | string;
      headers?: Record<string, string>;
      /** Return the body as text instead of parsing JSON (printable pages). Errors are still parsed as JSON. */
      text?: boolean;
      /** Send no staff session (device-token calls): a refusal must not sign out whoever is using the device. */
      anonymous?: boolean;
      /** Give up after this long (default 20 s). Without a limit a stalled connection would leave a spinner forever. */
      timeoutMs?: number;
    } = {},
  ): Promise<T> {
    const query = Object.entries(options.query ?? {})
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&');
    const url = `${this.baseUrl}/api/v1${path}${query ? `?${query}` : ''}`;

    const sentToken = options.anonymous ? undefined : this.token;
    const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (sentToken) headers.Authorization = `Bearer ${sentToken}`;
    if (options.idempotent) {
      headers['X-Idempotency-Key'] = typeof options.idempotent === 'string' ? options.idempotent : newIdempotencyKey();
    }

    // Phones and tablets on Wi-Fi often keep a dead connection open (after sleep, a dropped network): fetch then never
    // settles. Abort after a limit so the screen can say so and offer a retry. Writes carry idempotency keys, so retrying one
    // that did reach the server is safe.
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), options.timeoutMs ?? REQUEST_TIMEOUT_MS) : undefined;
    let response: Response;
    let text: string;
    try {
      response = await fetch(url, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller?.signal,
      });
      text = response.status === 204 ? '' : await response.text();
    } catch {
      this.onReach?.(false);
      if (controller?.signal.aborted) {
        throw new ApiError(0, 'timeout', 'The server is taking too long to answer. Check the connection and try again.');
      }
      throw new ApiError(0, 'network_error', 'Cannot reach the server. Check your connection.');
    } finally {
      if (timer) clearTimeout(timer);
    }

    this.onReach?.(!GATEWAY_DOWN.has(response.status));

    if (response.status === 204) return undefined as T;
    if (options.text && response.ok) return text as T;
    let data: any;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      // A proxy or gateway answered with a plain page instead of our JSON.
      if (response.status === 413) throw new ApiError(413, 'payload_too_large', 'That file is too big. Please choose a smaller one.');
      if (!response.ok) throw new ApiError(response.status, 'request_failed', 'Something went wrong on our side. Please try again.');
      throw new ApiError(response.status, 'bad_response', 'We got an unexpected reply from the server. Please try again.');
    }

    if (!response.ok) {
      if (response.status === 413) throw new ApiError(413, 'payload_too_large', 'That file is too big. Please choose a smaller one.');
      const err = data?.error;
      if (response.status === 401 && this.token && !options.anonymous) this.onUnauthorized?.();
      const message =
        err?.message ??
        (Array.isArray(data?.detail) ? data.detail.map((d: Raw) => String(d.msg ?? '').replace(/^Value error, /, '')).join('; ') : undefined) ??
        `Request failed (${response.status})`;
      if (response.status === 403 && ACCESS_BLOCKED_CODES.has(err?.code)) {
        const blocked = new AccessBlockedError(err.code, message, err.details ?? {});
        // Unlike a 401 this also counts at sign-in and on device calls, which carry no session. The one answer to ignore is a
        // late one for a session that is already gone: it must not lock an app that has since signed in again.
        if (!sentToken || sentToken === this.token) this.reportAccessBlocked(blocked);
        throw blocked;
      }
      throw new ApiError(response.status, err?.code ?? 'request_failed', message, err?.details ?? {});
    }
    return data as T;
  }

  // ---- Auth & branches --------------------------------------------------------

  /**
   * Staff PIN sign-in on a linked tablet: the PIN is checked against the person picked on screen. The branch comes from the
   * device token; 401 `device_not_linked` / `device_revoked` when the tablet has no valid link.
   */
  async pinLogin(deviceToken: string, staffId: string, pin: string): Promise<AuthSession> {
    const raw = await this.request<Raw>('POST', '/staff/auth/pin', {
      body: { pin, staff_id: staffId },
      headers: { 'X-Device-Token': deviceToken },
      anonymous: true,
    });
    this.token = raw.access_token;
    const me = await this.getMe();
    return { access_token: raw.access_token, expires_at: Date.now() + raw.expires_in * 1000, user: me };
  }

  /** A manager makes a one-time code (valid 15 minutes) for linking a new tablet. */
  async createDeviceSetupCode(branchId?: string): Promise<DeviceSetupCode> {
    return this.request<DeviceSetupCode>('POST', '/staff/devices/setup-codes', { body: { branch_id: branchId } });
  }

  /** A new tablet trades its setup code for a device token. No sign-in is involved. */
  async linkDevice(code: string, deviceId: string): Promise<DeviceLink> {
    return this.request<DeviceLink>('POST', '/staff/devices/link', { body: { code, device_id: deviceId } });
  }

  /** Owners and managers (password session): the branch's linked devices, newest first. */
  async listDevices(branchId?: string, includeRevoked = false): Promise<Device[]> {
    const rows = await this.request<Raw[]>('GET', '/staff/devices', {
      query: { branch_id: branchId, include_revoked: includeRevoked ? 'true' : undefined },
    });
    return rows.map(adaptDevice);
  }

  /** Name a device or switch offline billing on or off for it; only the fields given change. */
  async updateDevice(id: string, changes: { name?: string | null; offline_enabled?: boolean }): Promise<Device> {
    return adaptDevice(await this.request<Raw>('PATCH', `/staff/devices/${id}`, { body: changes }));
  }

  /** Cut a lost or stolen device off. Final: it is linked again with a new setup code. */
  async revokeDevice(id: string): Promise<Device> {
    return adaptDevice(await this.request<Raw>('POST', `/staff/devices/${id}/revoke`));
  }

  /** The device's permission to bill offline for a while. Sent with the device token only, no staff session. */
  async getOfflineLease(deviceToken: string): Promise<OfflineLease> {
    const raw = await this.request<Raw>('POST', '/staff/devices/lease', {
      headers: { 'X-Device-Token': deviceToken },
      anonymous: true,
      timeoutMs: 10000,
    });
    return {
      lease: raw.lease,
      device_id: raw.device_id,
      branch_id: raw.branch_id,
      series_letter: raw.series_letter,
      issued_at: raw.issued_at,
      expires_at: raw.expires_at,
      max_sales: raw.max_sales,
      max_cash_paise: toPaise(raw.max_cash),
      server_time: raw.server_time,
    };
  }

  /** The shop's details for billing without the internet. Device token only, like the lease. */
  async getOfflinePack(deviceToken: string): Promise<OfflinePackDetails> {
    const raw = await this.request<Raw>('GET', '/staff/devices/offline-pack', {
      headers: { 'X-Device-Token': deviceToken },
      anonymous: true,
      timeoutMs: 10000,
    });
    return {
      business_name: raw.business_name,
      logo_data_url: raw.logo_data_url ?? undefined,
      branch_name: raw.branch_name,
      branch_code: raw.branch_code,
      address: raw.address ?? undefined,
      phone: raw.phone ?? undefined,
      gstin: raw.gstin ?? undefined,
      timezone: raw.timezone,
      upi_vpa: raw.upi_vpa ?? undefined,
      upi_payee_name: raw.upi_payee_name ?? undefined,
      financial_year: raw.financial_year,
      last_number: raw.last_number,
    };
  }

  /** Hand over sales made without the internet (at most 50). Safe to repeat: the server keeps each sale once. */
  async sendOfflineSales(deviceToken: string, sales: unknown[]): Promise<OfflineSaleResult[]> {
    return this.request<OfflineSaleResult[]>('POST', '/staff/devices/offline-sales', {
      body: { sales },
      headers: { 'X-Device-Token': deviceToken },
      anonymous: true,
      timeoutMs: 60000,
    });
  }

  /** Owners and managers: the branch's offline sales, newest first; `attention` leaves only those that need a look. */
  async listOfflineSales(branchId?: string, attention = false): Promise<OfflineSaleRecord[]> {
    const rows = await this.request<Raw[]>('GET', '/staff/devices/offline-sales', {
      query: { branch_id: branchId, attention: String(attention) },
    });
    return rows.map(adaptOfflineSale);
  }

  /** Mark an offline sale as dealt with, saying what was done. The sale itself does not change. */
  async resolveOfflineSale(id: string, note: string): Promise<OfflineSaleRecord> {
    return adaptOfflineSale(await this.request<Raw>('POST', `/staff/devices/offline-sales/${id}/resolve`, { body: { note } }));
  }

  /** The linked tablet's branch as it is now: its name changes when an owner renames it in the admin app. */
  async getDeviceBranch(deviceToken: string): Promise<{ branch_id: string; branch_name: string; branch_code: string }> {
    return this.request('GET', '/staff/auth/device', { headers: { 'X-Device-Token': deviceToken }, anonymous: true, timeoutMs: 10000 });
  }

  /** Staff who can sign in at this branch's tablets, before anyone is signed in. */
  async getSignInRoster(deviceToken: string): Promise<RosterEntry[]> {
    const rows = await this.request<Raw[]>('GET', '/staff/auth/roster', {
      headers: { 'X-Device-Token': deviceToken },
      anonymous: true,
      timeoutMs: 10000,
    });
    return rows.map((r) => ({
      id: r.id, full_name: r.full_name, role: roleFromApi(r.role), pin_length: r.pin_length ?? undefined, category: r.category ?? undefined,
    }));
  }

  async login(username: string, password: string): Promise<AuthSession> {
    const raw = await this.request<Raw>('POST', '/staff/auth/login', { body: { username, password } });
    this.token = raw.access_token;
    const me = await this.getMe();
    return { access_token: raw.access_token, expires_at: Date.now() + raw.expires_in * 1000, user: me };
  }

  /**
   * Replace the signed-in person's password (the way out of a temporary one). Every older session ends and a new one is
   * returned, already set as this client's token.
   */
  async changePassword(currentPassword: string, newPassword: string): Promise<AuthSession> {
    const raw = await this.request<Raw>('POST', '/staff/auth/change-password', {
      body: { current_password: currentPassword, new_password: newPassword },
    });
    this.token = raw.access_token;
    const me = await this.getMe();
    return { access_token: raw.access_token, expires_at: Date.now() + raw.expires_in * 1000, user: me };
  }

  async getMe(): Promise<StaffUser> {
    return adaptStaff(await this.request<Raw>('GET', '/staff/me'));
  }

  /** What the organization's plan includes. The server enforces it; apps use it to show the right workflow. */
  async getEntitlements(): Promise<Entitlements> {
    const raw = await this.request<Raw>('GET', '/me/entitlements');
    const modules: string[] = raw.modules ?? [];
    const settings: BusinessSettings = { ...RESTAURANT_SETTINGS, ...(raw.settings ?? {}) };
    const sent = raw.kitchen_mode;
    return {
      access: raw.access,
      plan_code: raw.plan_code ?? undefined,
      modules,
      category: raw.category ?? 'restaurant',
      settings,
      kitchen_mode: sent === 'none' || sent === 'print' || sent === 'screen' ? sent : kitchenModeOf(settings, modules),
    };
  }

  async getBranches(): Promise<BranchSummary[]> {
    const rows = await this.request<Raw[]>('GET', '/floor/branches');
    return rows.map(adaptBranch);
  }

  /** Renames a branch (owners only). Its code, used in bill numbers, stays the same. */
  async renameBranch(branchId: string, name: string): Promise<BranchSummary> {
    return adaptBranch(await this.request<Raw>('PATCH', `/floor/branches/${branchId}`, { body: { name: name.trim() } }));
  }

  /** Sets the UPI ID the bill's QR pays into (owners only). An empty ID switches the QR off. */
  async updateBranchUpi(branchId: string, upi: { vpa: string; payeeName: string }): Promise<BranchSummary> {
    return adaptBranch(await this.request<Raw>('PATCH', `/floor/branches/${branchId}`, {
      body: { upi_vpa: upi.vpa.trim(), upi_payee_name: upi.payeeName.trim() },
    }));
  }

  // ---- Floor ---------------------------------------------------------------------

  /** Floors and tables, with each busy table's running bill taken from its active order. */
  async getFloorLayout(branchId: string): Promise<Floor[]> {
    const [floors, active, billed] = await Promise.all([
      this.request<Raw[]>('GET', `/floor/branches/${branchId}/floors`),
      this.request<Page<Raw>>('GET', '/orders', { query: { branch_id: branchId, status: 'active', limit: 200 } }),
      this.request<Page<Raw>>('GET', '/orders', { query: { branch_id: branchId, status: 'billed', limit: 200 } }),
    ]);
    const orderByTable = new Map<string, Raw>();
    for (const order of [...active.items, ...billed.items]) {
      if (order.table_id) orderByTable.set(order.table_id, order);
    }

    return floors.map((floor) => ({
      id: floor.id,
      branch_id: floor.branch_id,
      name: floor.name,
      section: floor.name,
      sort_order: floor.sort_order,
      tables: (floor.tables ?? []).map((t: Raw): DiningTable => {
        const order = orderByTable.get(t.id);
        const liveItems = (order?.items ?? []).filter((i: Raw) => i.status !== 'cancelled');
        return {
          id: t.id,
          floor_id: t.floor_id,
          table_number: t.table_number,
          capacity: t.capacity,
          status: TABLE_STATUS[t.status] ?? TableStatus.AVAILABLE,
          section: floor.name,
          merged_into_table_id: t.merged_into_table_id ?? undefined,
          running_order_id: order?.id,
          running_bill_paise: order ? toPaise(order.total_amount) : undefined,
          occupied_at: order?.created_at,
          item_count: order ? liveItems.reduce((n: number, i: Raw) => n + i.quantity, 0) : undefined,
        };
      }),
    }));
  }

  // ---- Floor plan setup (owners and managers) -------------------------------------

  /** Floors and tables as set up, without the live order details the floor view adds. */
  async getFloorPlan(branchId: string): Promise<Floor[]> {
    const floors = await this.request<Raw[]>('GET', `/floor/branches/${branchId}/floors`);
    return floors.map(adaptFloorPlan);
  }

  async createFloor(branchId: string, name: string, sortOrder = 0): Promise<Floor> {
    return adaptFloorPlan(await this.request<Raw>('POST', `/floor/branches/${branchId}/floors`, { body: { name: name.trim(), sort_order: sortOrder } }));
  }

  async updateFloor(floorId: string, changes: { name?: string; sort_order?: number }): Promise<Floor> {
    const body = { ...changes, name: changes.name?.trim() };
    return adaptFloorPlan(await this.request<Raw>('PATCH', `/floor/floors/${floorId}`, { body }));
  }

  /** Removes a floor and its tables; refused (409 table_in_use) while any table has guests. */
  async deleteFloor(floorId: string): Promise<void> {
    await this.request<void>('DELETE', `/floor/floors/${floorId}`);
  }

  /** Adds a table. A number removed earlier from the same floor brings that table back. */
  async createTable(floorId: string, tableNumber: string, capacity: number): Promise<void> {
    await this.request<Raw>('POST', `/floor/floors/${floorId}/tables`, { body: { table_number: tableNumber.trim(), capacity } });
  }

  async updateTable(tableId: string, changes: { table_number?: string; capacity?: number }): Promise<void> {
    await this.request<Raw>('PATCH', `/floor/tables/${tableId}`, { body: { ...changes, table_number: changes.table_number?.trim() } });
  }

  /** Removes a table; refused (409 table_in_use) while it has guests or an open order. */
  async deleteTable(tableId: string): Promise<void> {
    await this.request<void>('DELETE', `/floor/tables/${tableId}`);
  }

  // ---- Card machines --------------------------------------------------------------

  async getCardMachines(branchId: string): Promise<CardMachine[]> {
    return this.request<CardMachine[]>('GET', '/card-machines', { query: { branch_id: branchId } });
  }

  /** Refused with `machine_taken` when it is registered already, `staff_has_machine` when the person has one from this provider. */
  async addCardMachine(machine: CardMachineInput): Promise<CardMachine> {
    return this.request<CardMachine>('POST', '/card-machines', { body: machine });
  }

  /** `staff_id: null` unlinks the machine. */
  async updateCardMachine(machineId: string, changes: { name?: string; staff_id?: string | null }): Promise<CardMachine> {
    return this.request<CardMachine>('PATCH', `/card-machines/${machineId}`, { body: changes });
  }

  async deleteCardMachine(machineId: string): Promise<void> {
    await this.request<void>('DELETE', `/card-machines/${machineId}`);
  }

  /** The branch's card/UPI payments from Pine Labs and Worldline together, newest first. */
  async getCardTransactions(branchId: string, limit = 100, provider?: CardMachineProvider): Promise<CardTransaction[]> {
    const raw = await this.request<{ items: Raw[] }>('GET', '/card-transactions', { query: { branch_id: branchId, limit, provider } });
    return raw.items.map(({ amount, ...rest }) => ({ ...rest, amount_paise: toPaise(amount) }) as CardTransaction);
  }

  // ---- Catalog --------------------------------------------------------------------

  async getCatalog(): Promise<Category[]> {
    const raw = await this.request<Raw>('GET', '/catalog/menu');
    return (raw.categories ?? []).map(adaptCategory);
  }

  async toggleItem86(itemId: string, isAvailable: boolean): Promise<MenuItem> {
    return adaptMenuItem(
      await this.request<Raw>('PATCH', `/catalog/items/${itemId}/toggle-86`, { body: { is_available_86: isAvailable } }),
    );
  }

  async createMenuItem(item: MenuItemCreate): Promise<MenuItem> {
    return adaptMenuItem(
      await this.request<Raw>('POST', '/catalog/items', {
        body: {
          category_id: item.category_id,
          name: item.name,
          description: item.description || undefined,
          base_price: toRupees(item.base_price_paise),
          tax_rate: (item.tax_rate_percent ?? 5).toFixed(2),
          station: stationToApi(item.station),
          barcode: item.barcode || undefined,
          sku: item.sku || undefined,
          hsn_code: item.hsn_code || undefined,
          unit: item.unit ?? 'pcs',
          sold_by_weight: item.sold_by_weight ?? false,
        },
      }),
    );
  }

  /** The item a scanner read (barcode or SKU), or an ApiError with code `barcode_not_found`. */
  async lookupBarcode(code: string): Promise<MenuItem> {
    return adaptMenuItem(await this.request<Raw>('GET', '/retail/items/lookup', { query: { code } }));
  }

  /** Create or update items from CSV text. With `dryRun` nothing is saved; the result says what would happen. */
  async importItems(csv: string, dryRun = false): Promise<ItemImportResult> {
    return this.request<ItemImportResult>('POST', '/retail/items/import', { body: { csv, dry_run: dryRun }, timeoutMs: 120000 });
  }

  // ---- Inventory (the `inventory` module) ---------------------------------------------

  /** Stock on hand for the branch's tracked items. */
  async getStock(branchId: string, options: { lowOnly?: boolean } = {}): Promise<StockItem[]> {
    const rows = await this.request<Raw[]>('GET', '/inventory/stock', {
      query: { branch_id: branchId, low_only: options.lowOnly ? 'true' : undefined },
    });
    return rows.map(adaptStockItem);
  }

  /** Start or stop tracking an item in a branch, and set its low-stock level and cost price. */
  async updateStockSettings(branchId: string, itemId: string, settings: StockSettings): Promise<StockItem> {
    const body: Raw = { branch_id: branchId };
    if (settings.is_tracked !== undefined) body.is_tracked = settings.is_tracked;
    if (settings.low_stock_level !== undefined) body.low_stock_level = settings.low_stock_level;
    if (settings.cost_price_paise !== undefined) body.cost_price = toRupees(settings.cost_price_paise);
    return adaptStockItem(await this.request<Raw>('PUT', `/inventory/stock/${itemId}`, { body }));
  }

  /** Record a delivery from a supplier. Pass the same `idempotencyKey` when retrying so it is not received twice. */
  async receiveStock(branchId: string, purchase: StockPurchaseInput, idempotencyKey?: string): Promise<StockPurchase> {
    return adaptStockPurchase(
      await this.request<Raw>('POST', '/inventory/purchases', {
        idempotent: idempotencyKey ?? true,
        body: {
          branch_id: branchId,
          supplier_name: purchase.supplier_name?.trim() || undefined,
          invoice_number: purchase.invoice_number?.trim() || undefined,
          notes: purchase.notes?.trim() || undefined,
          lines: purchase.lines.map((l) => ({
            item_id: l.item_id,
            quantity: l.quantity,
            unit_cost: l.unit_cost_paise !== undefined ? toRupees(l.unit_cost_paise) : undefined,
          })),
        },
      }),
    );
  }

  async getStockPurchases(branchId: string, limit = 30): Promise<StockPurchase[]> {
    const page = await this.request<Page<Raw>>('GET', '/inventory/purchases', { query: { branch_id: branchId, limit } });
    return page.items.map(adaptStockPurchase);
  }

  /** Correct stock by hand: add or remove (`delta`), or set it to a physical count (`counted`). */
  async adjustStock(branchId: string, adjustment: StockAdjustment, idempotencyKey?: string): Promise<StockItem> {
    return adaptStockItem(
      await this.request<Raw>('POST', '/inventory/adjustments', {
        idempotent: idempotencyKey ?? true,
        body: { branch_id: branchId, ...adjustment },
      }),
    );
  }

  /** The stock ledger, newest first, optionally for one item. */
  async getStockMovements(branchId: string, itemId?: string, limit = 50): Promise<StockMovement[]> {
    const page = await this.request<Page<Raw>>('GET', '/inventory/movements', {
      query: { branch_id: branchId, item_id: itemId, limit },
    });
    return page.items.map((m) => ({
      id: m.id, item_id: m.item_id, name: m.name, unit: m.unit, kind: m.kind, quantity: Number(m.quantity),
      balance_after: Number(m.balance_after), reason: m.reason ?? undefined, created_by: m.created_by ?? undefined,
      created_at: m.created_at,
    }));
  }

  async updateMenuItem(itemId: string, changes: MenuItemUpdate): Promise<MenuItem> {
    const body: Raw = {};
    if (changes.name !== undefined) body.name = changes.name;
    if (changes.description !== undefined) body.description = changes.description;
    if (changes.base_price_paise !== undefined) body.base_price = toRupees(changes.base_price_paise);
    if (changes.tax_rate_percent !== undefined) body.tax_rate = changes.tax_rate_percent.toFixed(2);
    if (changes.station !== undefined) body.station = stationToApi(changes.station);
    if (changes.category_id !== undefined) body.category_id = changes.category_id;
    if (changes.is_active !== undefined) body.is_active = changes.is_active;
    for (const key of ['barcode', 'sku', 'hsn_code'] as const) {
      if (changes[key] !== undefined) body[key] = changes[key] || null;
    }
    if (changes.unit !== undefined) body.unit = changes.unit;
    if (changes.sold_by_weight !== undefined) body.sold_by_weight = changes.sold_by_weight;
    return adaptMenuItem(await this.request<Raw>('PATCH', `/catalog/items/${itemId}`, { body }));
  }

  async createCategory(category: { name: string; sort_order?: number }): Promise<Category> {
    return adaptCategory(await this.request<Raw>('POST', '/catalog/categories', { body: category }));
  }

  // ---- Void approvals ------------------------------------------------------------

  async getVoidRequests(branchId: string, status?: 'pending' | 'approved' | 'rejected'): Promise<VoidApprovalItem[]> {
    const page = await this.request<Page<Raw>>('GET', '/approvals/void-requests', {
      query: { branch_id: branchId, status, limit: 100 },
    });
    return page.items.map(adaptVoidRequest);
  }

  /** Cancellation requests raised on one order, newest first, so floor staff can see the kitchen's answer. */
  async getOrderVoidRequests(orderId: string): Promise<VoidApprovalItem[]> {
    const rows = await this.request<Raw[]>('GET', `/orders/${orderId}/void-requests`);
    return rows.map(adaptVoidRequest);
  }

  async approveVoidRequest(requestId: string, note?: string): Promise<VoidApprovalItem> {
    return adaptVoidRequest(
      await this.request<Raw>('POST', `/approvals/void-requests/${requestId}/approve`, { body: { note } }),
    );
  }

  async rejectVoidRequest(requestId: string, note?: string): Promise<VoidApprovalItem> {
    return adaptVoidRequest(
      await this.request<Raw>('POST', `/approvals/void-requests/${requestId}/reject`, { body: { note } }),
    );
  }

  // ---- Staff & shifts ---------------------------------------------------------------

  async getStaff(branchId: string): Promise<StaffUser[]> {
    const page = await this.request<Page<Raw>>('GET', '/staff', { query: { branch_id: branchId, limit: 200 } });
    return page.items.map(adaptStaff);
  }

  async createStaff(staff: {
    full_name: string;
    username: string;
    role: StaffRole;
    pin: string;
    password?: string;
    email?: string;
    branch_id?: string;
  }): Promise<StaffUser> {
    return adaptStaff(
      await this.request<Raw>('POST', '/staff', {
        body: { ...staff, role: roleToApi(staff.role), password: staff.password || undefined, email: staff.email || undefined },
      }),
    );
  }

  async resetStaffPin(userId: string, pin: string): Promise<StaffUser> {
    return adaptStaff(await this.request<Raw>('POST', `/staff/${userId}/reset-pin`, { body: { pin } }));
  }

  /** A temporary password for someone who forgot theirs (shown once). Their sessions end; they choose their own at sign-in. */
  async resetStaffPassword(userId: string): Promise<TemporaryPassword> {
    return this.request<TemporaryPassword>('POST', `/staff/${userId}/reset-password`);
  }

  async setStaffActive(userId: string, isActive: boolean): Promise<StaffUser> {
    return adaptStaff(await this.request<Raw>('PATCH', `/staff/${userId}`, { body: { is_active: isActive } }));
  }

  /** Delete a staff member who has no history. 409 `staff_has_history` when they do: deactivate instead. */
  async deleteStaff(userId: string): Promise<void> {
    await this.request<void>('DELETE', `/staff/${userId}`);
  }

  async getShiftHistory(branchId: string): Promise<ShiftClosureAudit[]> {
    const page = await this.request<Page<Raw>>('GET', '/staff/shifts', {
      query: { branch_id: branchId, status: 'closed', limit: 50 },
    });
    return page.items.map(adaptShift);
  }

  // ---- Orders & kitchen tickets (waiter) ------------------------------------------------

  async createOrder(input: {
    tableId?: string;
    orderType: 'dine_in' | 'takeaway' | 'counter_sale';
    guestCount: number;
    customerId?: string;
    /** Lines to add straight away (a quick sale is created with its whole cart). */
    items?: CartLine[];
    idempotencyKey?: string;
    /** The device's own id for the sale (8-64 of A-Z a-z 0-9 _ -): sent again, it returns the first order. */
    clientSaleId?: string;
    timeoutMs?: number;
  }): Promise<OrderDetail> {
    return adaptOrder(
      await this.request<Raw>('POST', '/orders', {
        timeoutMs: input.timeoutMs,
        idempotent: input.idempotencyKey ?? true,
        body: {
          order_type: input.orderType,
          table_id: input.orderType === 'dine_in' ? input.tableId : undefined,
          guest_count: input.guestCount,
          customer_id: input.customerId,
          client_sale_id: input.clientSaleId,
          items: (input.items ?? []).map(cartToApi),
        },
      }),
    );
  }

  /** Put a customer on an order, or take them off with `null`. Works after billing too; the printed bill shows them. */
  async setOrderCustomer(orderId: string, customerId: string | null): Promise<OrderDetail> {
    return adaptOrder(await this.request<Raw>('PUT', `/orders/${orderId}/customer`, { body: { customer_id: customerId } }));
  }

  // ---- Customers --------------------------------------------------------------------------

  /** Customers by name; `search` matches part of a name, or part of a phone number when it is digits. */
  async getCustomers(options: { search?: string; includeInactive?: boolean; limit?: number } = {}): Promise<Customer[]> {
    const page = await this.request<Page<Raw>>('GET', '/customers', {
      query: { search: options.search?.trim(), include_inactive: options.includeInactive ? 'true' : undefined, limit: options.limit ?? 50 },
    });
    return page.items.map(adaptCustomer);
  }

  async getCustomer(customerId: string): Promise<Customer> {
    return adaptCustomer(await this.request<Raw>('GET', `/customers/${customerId}`));
  }

  /** Refused with `customer_phone_taken` when the number is already someone's; `details.customer_id` is that customer. */
  async createCustomer(input: CustomerInput): Promise<Customer> {
    return adaptCustomer(await this.request<Raw>('POST', '/customers', { body: customerBody(input) }));
  }

  async updateCustomer(customerId: string, changes: Partial<CustomerInput> & { is_active?: boolean }): Promise<Customer> {
    const body = customerBody(changes);
    if (changes.is_active !== undefined) body.is_active = changes.is_active;
    return adaptCustomer(await this.request<Raw>('PATCH', `/customers/${customerId}`, { body }));
  }

  /** A customer's bills, newest first (owners and managers). */
  async getCustomerBills(customerId: string, limit = 30): Promise<CustomerBill[]> {
    const page = await this.request<Page<Raw>>('GET', `/customers/${customerId}/bills`, { query: { limit } });
    return page.items.map((b) => ({
      id: b.id,
      order_id: b.order_id ?? null,
      bill_number: b.bill_number,
      business_date: b.business_date,
      grand_total_paise: toPaise(b.grand_total),
      status: b.status,
      created_at: b.created_at,
    }));
  }

  async getOrder(orderId: string): Promise<OrderDetail> {
    return adaptOrder(await this.request<Raw>('GET', `/orders/${orderId}`));
  }

  /** Active takeaway orders (no table) for the waiter's branch. */
  async getOpenTakeaways(branchId: string): Promise<OrderDetail[]> {
    const page = await this.request<Page<Raw>>('GET', '/orders', {
      query: { branch_id: branchId, status: 'active', limit: 100 },
    });
    return page.items.filter((o) => !o.table_id).map(adaptOrder);
  }

  // ---- Billing -----------------------------------------------------------------------

  /** The live (non-voided) bill of an order, if one has been generated. */
  async getBillForOrder(orderId: string): Promise<Bill | null> {
    const page = await this.request<Page<Raw>>('GET', '/billing/bills', { query: { order_id: orderId, limit: 10 } });
    const live = page.items.find((b) => b.status !== 'voided');
    return live ? adaptBill(live) : null;
  }

  /** A branch's bills of one business day, newest first. */
  async listBills(branchId: string, businessDate: string): Promise<Bill[]> {
    const page = await this.request<Page<Raw>>('GET', '/billing/bills', { query: { branch_id: branchId, business_date: businessDate, limit: 200 } });
    return page.items.map(adaptBill);
  }

  /** Cancels an unpaid bill: its order opens again to be changed and billed. Needs a manager. */
  async voidBill(billId: string, reason: string, approverPin?: string): Promise<Bill> {
    return adaptBill(await this.request<Raw>('POST', `/billing/bills/${billId}/void`, { body: { reason, approver_pin: approverPin || undefined } }));
  }

  /** Records money already given back on a paid bill. Needs a manager. Safe to retry with the same key. */
  async refundBill(billId: string, refund: BillRefundInput, idempotencyKey: string): Promise<Bill> {
    return adaptBill(await this.request<Raw>('POST', `/billing/bills/${billId}/refunds`, {
      idempotent: idempotencyKey,
      body: {
        amount: toRupees(refund.amount_paise), refund_mode: refund.refund_mode, reference_id: refund.reference_id || undefined,
        reason: refund.reason, approver_pin: refund.approver_pin || undefined,
      },
    }));
  }

  /** The QR a guest scans to pay `amountPaise` to the branch's UPI ID. `id` is the bill's, or the shop sale's. */
  async getUpiQr(scope: PaymentScope, id: string, amountPaise: number): Promise<UpiQr> {
    const raw = await this.request<Raw>('GET', scope === 'billing' ? `/billing/bills/${id}/upi-qr` : `/${scope}/sales/${id}/upi-qr`, {
      query: { amount: toRupees(amountPaise) },
    });
    return { amount_paise: toPaise(raw.amount), payee: raw.payee, qr_rows: raw.qr_rows };
  }

  /** Card/UPI terminal payments of the branch still without a result, oldest first. */
  async getUnfinishedPayments(): Promise<UnfinishedPayment[]> {
    const rows = await this.request<Raw[]>('GET', '/billing/unfinished-payments');
    return rows.map((r) => ({
      id: r.id, scope: r.scope, number: r.number, payment_mode: r.payment_mode, amount_paise: toPaise(r.amount),
      billing_ref_no: r.billing_ref_no, can_check: r.can_check, created_at: r.created_at,
    }));
  }

  /** Settles an unfinished payment from its charge slip, whichever module it belongs to. */
  async resolvePayment(scope: PaymentScope, paymentId: string, outcome: TerminalOutcome): Promise<void> {
    await this.request<Raw>('POST', scope === 'billing' ? `/billing/payments/${paymentId}/complete` : `/${scope}/payments/${paymentId}/terminal/complete`, { body: outcome });
  }

  /** Bill an order. Safe to retry with the same key. */
  async generateBill(orderId: string, idempotencyKey: string, discount?: BillDiscount): Promise<Bill> {
    const body: Raw = { order_id: orderId };
    if (discount && discount.amount_paise > 0) {
      body.discount_amount = toRupees(discount.amount_paise);
      body.discount_reason = discount.reason;
      body.approver_pin = discount.approver_pin || undefined;
    }
    return adaptBill(await this.request<Raw>('POST', '/billing/bills', { idempotent: idempotencyKey, body }));
  }

  /**
   * Start a card/UPI payment on the terminal: saved as pending (not counted yet) with the `billing_ref_no` to give the
   * terminal. Safe to retry with the same key.
   */
  async startTerminalPayment(
    billId: string, mode: 'card' | 'upi', amountPaise: number, idempotencyKey: string,
  ): Promise<{ payment: BillPayment; bill: Bill }> {
    const raw = await this.request<Raw>('POST', `/billing/bills/${billId}/terminal-payments`, {
      idempotent: idempotencyKey,
      body: { payment_mode: mode, amount: toRupees(amountPaise), provider: 'pinelabs' },
    });
    return { payment: adaptBill(raw.bill).payments.find((p) => p.id === raw.payment.id)!, bill: adaptBill(raw.bill) };
  }

  /** Record the terminal's answer. Sending the same answer again is safe. */
  async completeTerminalPayment(paymentId: string, outcome: TerminalOutcome): Promise<Bill> {
    const raw = await this.request<Raw>('POST', `/billing/payments/${paymentId}/complete`, { body: outcome });
    return adaptBill(raw.bill);
  }

  /** A terminal payment was voided on the device: stop counting it and reopen the bill. Needs a manager. */
  async reverseTerminalPayment(
    paymentId: string,
    body: { reason: string; approver_pin?: string; details?: TerminalOutcome['details']; check_only?: boolean },
  ): Promise<Bill> {
    const raw = await this.request<Raw>('POST', `/billing/payments/${paymentId}/reverse`, {
      body: { ...body, approver_pin: body.approver_pin || undefined },
    });
    return adaptBill(raw.bill);
  }

  /** Whether the server can send card/UPI payments to a terminal through Pine Labs' cloud. */
  async pinelabsCloudEnabled(): Promise<boolean> {
    const raw = await this.request<Raw>('GET', '/billing/terminal-cloud');
    return !!raw.enabled;
  }

  /**
   * Work on a pending card/UPI payment through Pine Labs' cloud: `send` it to the terminal, `check` how it went (an approved or
   * failed answer is recorded by the server), or `cancel` it. `scope` is the module that owns the payment.
   */
  async pinelabsCloud(scope: PaymentScope, paymentId: string, action: 'send' | 'check' | 'cancel'): Promise<CloudPaymentState> {
    const raw = await this.request<Raw>('POST', `/${scope}/payments/${paymentId}/cloud/${action}`);
    return { state: raw.state, message: raw.message };
  }

  /** The customer bill as print rows for the paper width. */
  async getReceiptPrint(billId: string, widthMm: 58 | 80 = 80): Promise<PrintablePage> {
    const raw = await this.request<Raw>('GET', `/billing/bills/${billId}/receipt`, { query: { width: widthMm } });
    return adaptPrintable(raw.bill_number, raw);
  }

  /** The customer bill as a print-ready HTML page (browsers and the system print dialog). */
  async getReceiptHtml(billId: string, widthMm: 58 | 80 = 80): Promise<string> {
    return this.request<string>('GET', `/billing/bills/${billId}/receipt`, { query: { format: 'html', width: widthMm }, text: true });
  }

  // ---- Cash shift ------------------------------------------------------------------

  /** The signed-in person's open cash shift, or null. */
  async getCurrentShift(): Promise<CashShift | null> {
    try {
      return adaptCashShift(await this.request<Raw>('GET', '/staff/shifts/current'));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  }

  /** What happened since `since` (the `now` of the previous answer) that floor staff act on. Without it: none, and the clock. */
  async getNotices(since?: string): Promise<{ now: string; notices: Notice[] }> {
    const raw = await this.request<Raw>('GET', '/notices', { query: { since }, timeoutMs: 10000 });
    return {
      now: raw.now,
      notices: (raw.notices ?? []).map((n: Raw) => ({
        id: n.id, kind: n.kind, title: n.title, detail: n.detail ?? undefined, order_id: n.order_id ?? undefined, at: n.at,
      })),
    };
  }

  /** Owners and managers: the business over a period with breakdowns. `allBranches` is for owners. */
  async getOverview(branchId: string, period: OverviewPeriod, allBranches = false): Promise<BusinessOverview> {
    const query = allBranches ? { period, all_branches: 'true' } : { period, branch_id: branchId };
    return adaptOverview(await this.request<Raw>('GET', '/analytics/overview', { query }));
  }

  async getBusinessProfile(): Promise<BusinessProfile> {
    return adaptProfile(await this.request<Raw>('GET', '/business/profile'));
  }

  /** The name printed on bills; null goes back to the registered name. */
  async setBusinessName(displayName: string | null): Promise<BusinessProfile> {
    return adaptProfile(await this.request<Raw>('PATCH', '/business/profile', { body: { display_name: displayName } }));
  }

  /** A PNG or JPEG under 500 KB, base64 (a data: URL is fine). */
  async setBusinessLogo(imageBase64: string): Promise<BusinessProfile> {
    return adaptProfile(await this.request<Raw>('PUT', '/business/logo', { body: { image_base64: imageBase64 }, timeoutMs: 60000 }));
  }

  async removeBusinessLogo(): Promise<BusinessProfile> {
    return adaptProfile(await this.request<Raw>('DELETE', '/business/logo'));
  }

  /** Owners and managers: the business's offline billing switch and lease limits. */
  async getOfflineSettings(): Promise<OfflineSettings> {
    return adaptOfflineSettings(await this.request<Raw>('GET', '/business/offline'));
  }

  /** Owners only. Turning offline billing on needs the `offline_billing` module. */
  async updateOfflineSettings(changes: OfflineSettingsUpdate): Promise<OfflineSettings> {
    const body: Raw = {
      offline_allowed: changes.offline_allowed,
      offline_max_hours: changes.offline_max_hours,
      offline_max_sales: changes.offline_max_sales,
      offline_max_cash: changes.offline_max_cash_paise === undefined ? undefined : toRupees(changes.offline_max_cash_paise),
    };
    return adaptOfflineSettings(await this.request<Raw>('PATCH', '/business/offline', { body }));
  }

  /** The branch's cash day (see CashDay). */
  async getCashDay(): Promise<CashDay> {
    return adaptCashDay(await this.request<Raw>('GET', '/staff/cash-day'));
  }

  async openCashDay(openingCashPaise: number): Promise<CashDay> {
    return adaptCashDay(await this.request<Raw>('POST', '/staff/cash-day/open', { body: { opening_cash: toRupees(openingCashPaise) } }));
  }

  /** Close with a blind count: the counted cash is entered without seeing what the system expects. */
  async closeCashDay(countedCashPaise: number): Promise<CashDay> {
    return adaptCashDay(await this.request<Raw>('POST', '/staff/cash-day/close', { body: { counted_cash: toRupees(countedCashPaise) } }));
  }

  async openShift(openingCashPaise: number): Promise<CashShift> {
    return adaptCashShift(await this.request<Raw>('POST', '/staff/shifts/open', { body: { opening_cash: toRupees(openingCashPaise) } }));
  }

  /** Close with a blind count: the counted cash is entered without seeing what the system expects. */
  async closeShift(countedCashPaise: number): Promise<CashShift> {
    return adaptCashShift(await this.request<Raw>('POST', '/staff/shifts/close', { body: { blind_drop_cash: toRupees(countedCashPaise) } }));
  }

  /**
   * Record one tender. `idempotencyKey` must stay the same across retries of the same attempt so a
   * dropped connection can never take the money twice.
   */
  async recordPayment(billId: string, payment: PaymentInput, idempotencyKey: string): Promise<PaymentOutcome> {
    const raw = await this.request<Raw>('POST', `/billing/bills/${billId}/payments`, {
      idempotent: idempotencyKey,
      body: paymentBody(payment),
    });
    return { bill: adaptBill(raw.bill), change_due_paise: toPaise(raw.change_due) };
  }

  /** Open tickets (queued, preparing, ready) for the branch, oldest first. */
  async getKitchenBoard(branchId: string): Promise<BoardTicket[]> {
    const rows = await this.request<Raw[]>('GET', '/kots', { query: { branch_id: branchId } });
    return rows.map(adaptBoardTicket);
  }

  /** Tickets already served, so the floor can tell which running orders have nothing left to deliver. */
  async getServedTickets(branchId: string): Promise<BoardTicket[]> {
    const rows = await this.request<Raw[]>('GET', '/kots', { query: { branch_id: branchId, status: 'served' } });
    return rows.map(adaptBoardTicket);
  }

  /** The kitchen starts and finishes tickets; floor staff mark a ready ticket served. */
  async advanceTicket(kotId: string, status: 'preparing' | 'ready' | 'served'): Promise<void> {
    await this.request<Raw>('PATCH', `/kots/${kotId}/status`, { body: { status } });
  }

  /** What this branch's print station still has to print, oldest first (new paper KOTs and owed VOID notices). */
  async getPrintQueue(branchId: string): Promise<KitchenTicket[]> {
    const rows = await this.request<Raw[]>('GET', '/kots/print-queue', { query: { branch_id: branchId } });
    return rows.map(adaptTicket);
  }

  // ---- Print station: the counter device prints with its own device token, so it works while no one is signed in ----

  async getStationPrintQueue(deviceToken: string): Promise<KitchenTicket[]> {
    const rows = await this.request<Raw[]>('GET', '/kots/station/print-queue', { headers: { 'X-Device-Token': deviceToken }, anonymous: true });
    return rows.map(adaptTicket);
  }

  async getStationSlipPrint(deviceToken: string, kotId: string, widthMm: 58 | 80): Promise<PrintablePage> {
    const raw = await this.request<Raw>('GET', `/kots/station/${kotId}/slip`, {
      query: { width: widthMm },
      headers: { 'X-Device-Token': deviceToken },
      anonymous: true,
    });
    return adaptPrintable(raw.kot_number, raw);
  }

  /** The printer reported success. Retry with the same key: it is never a second print. */
  async confirmStationPrinted(deviceToken: string, kotId: string, idempotencyKey: string): Promise<KitchenTicket> {
    return adaptTicket(
      await this.request<Raw>('POST', `/kots/station/${kotId}/printed`, {
        idempotent: idempotencyKey,
        headers: { 'X-Device-Token': deviceToken },
        anonymous: true,
      }),
    );
  }

  /** A KOT as print rows for the paper width (line printers such as the Pine Labs device). */
  async getSlipPrint(kotId: string, widthMm: 58 | 80 = 80): Promise<PrintablePage> {
    const raw = await this.request<Raw>('GET', `/kots/${kotId}/slip`, { query: { width: widthMm } });
    return adaptPrintable(raw.kot_number, raw);
  }

  async getOrderTickets(orderId: string): Promise<KitchenTicket[]> {
    const rows = await this.request<Raw[]>('GET', '/kots', { query: { order_id: orderId } });
    return rows.map(adaptTicket);
  }

  /**
   * Add the cart to the order without sending anything to the kitchen: for a business with no KOTs (kitchen mode `none`),
   * where the counter bills the order as it is.
   */
  async saveOrderItems(orderId: string, version: number, cart: CartLine[]): Promise<OrderDetail> {
    return adaptOrder(
      await this.request<Raw>('POST', `/orders/${orderId}/items`, { body: { version, items: cart.map(cartToApi) } }),
    );
  }

  /**
   * Add the cart to the order and fire every unsent line to its kitchen station.
   * Fires even when the cart is empty, so lines left unsent earlier also go out.
   */
  async sendToKitchen(orderId: string, version: number, cart: CartLine[]): Promise<KitchenTicket[]> {
    if (cart.length > 0) {
      await this.request<Raw>('POST', `/orders/${orderId}/items`, {
        body: { version, items: cart.map(cartToApi) },
      });
    }
    const rows = await this.request<Raw[]>('POST', '/kots/fire', { idempotent: true, body: { order_id: orderId } });
    return rows.map(adaptTicket);
  }

  async cancelOrderLine(orderId: string, lineId: string, reason: string): Promise<OrderDetail> {
    return adaptOrder(
      await this.request<Raw>('POST', `/orders/${orderId}/items/${lineId}/cancel`, { body: { reason } }),
    );
  }

  /** Cancel a whole unbilled order: voids its KOTs and frees the table. The reason is optional. */
  async cancelOrder(orderId: string, version: number, reason?: string, approverPin?: string): Promise<OrderDetail> {
    return adaptOrder(
      await this.request<Raw>('POST', `/orders/${orderId}/cancel`, {
        body: { version, reason: reason?.trim() || undefined, approver_pin: approverPin || undefined },
      }),
    );
  }

  async requestVoid(kotId: string, reason: string): Promise<void> {
    await this.request<Raw>('POST', `/kots/${kotId}/void-requests`, { body: { reason } });
  }

  /** Cancel a ticket on the spot with a manager's PIN (no kitchen screen to ask on a slip plan). */
  async voidTicket(kotId: string, reason: string, approverPin: string): Promise<KitchenTicket> {
    return adaptTicket(
      await this.request<Raw>('POST', `/kots/${kotId}/void`, { body: { void_reason: reason, approver_pin: approverPin } }),
    );
  }

  /** The kitchen slip as a print-ready HTML page for the paper width. Reading it never counts as printing. */
  async getSlipHtml(kotId: string, widthMm: 58 | 80 = 80): Promise<string> {
    return this.request<string>('GET', `/kots/${kotId}/slip`, { query: { format: 'html', width: widthMm }, text: true });
  }

  /** Confirm the paper came out. Retry with the same key; a new key is a reprint and is audited. */
  async confirmSlipPrinted(kotId: string, idempotencyKey: string): Promise<KitchenTicket> {
    return adaptTicket(await this.request<Raw>('POST', `/kots/${kotId}/slip/printed`, { idempotent: idempotencyKey }));
  }

  async transferTable(sourceTableId: string, targetTableId: string, reason?: string): Promise<void> {
    await this.request<Raw>('POST', '/floor/tables/transfer', {
      body: { source_table_id: sourceTableId, target_table_id: targetTableId, reason: reason || undefined },
    });
  }

  // ---- Analytics ----------------------------------------------------------------------

  async getLiveKPIs(branchId: string): Promise<LiveKPIs> {
    const [kpi, sales] = await Promise.all([
      this.request<Raw>('GET', '/analytics/kpis/live', { query: { branch_id: branchId } }),
      this.request<Raw>('GET', '/analytics/sales/today', { query: { branch_id: branchId } }),
    ]);
    return {
      branch_id: kpi.branch_id,
      active_tables_count: kpi.active_tables_count,
      vacant_tables_count: kpi.vacant_tables_count,
      billed_tables_count: 0,
      dirty_tables_count: 0,
      open_orders_count: kpi.open_orders_count,
      pending_kots_count: kpi.pending_kots_count,
      total_sales_today_paise: toPaise(kpi.total_sales_today),
      average_ticket_size_paise: toPaise(kpi.average_ticket_size),
      sales_velocity_paise_per_hour: 0,
      timestamp: kpi.timestamp,
      hourly_sales: (sales.hourly ?? []).map((h: Raw) => ({
        hour: h.hour,
        sales_paise: toPaise(h.sales),
        orders_count: h.bills,
      })),
    };
  }

  async getAuditLog(branchId: string): Promise<FraudAuditLog[]> {
    const page = await this.request<Page<Raw>>('GET', '/analytics/audit-log', {
      query: { branch_id: branchId, limit: 20 },
    });
    return page.items.map(adaptAudit);
  }

  async getZReport(branchId: string, date?: string): Promise<ZReport> {
    const [z, sales] = await Promise.all([
      this.request<Raw>('GET', '/analytics/reports/z-report', { query: { branch_id: branchId, report_date: date } }),
      this.request<Raw>('GET', '/analytics/sales/today', { query: { branch_id: branchId } }),
    ]);
    const net = toPaise(z.net_sales);
    const cgst = toPaise(z.total_tax_cgst);
    const sgst = toPaise(z.total_tax_sgst);
    const isToday = !date || date === sales.business_date;
    return {
      branch_id: z.branch_id,
      report_date: z.report_date,
      opening_time: '',
      closing_time: '',
      gross_sales_paise: toPaise(z.gross_sales),
      net_sales_paise: net,
      total_tax_cgst_paise: cgst,
      total_tax_sgst_paise: sgst,
      total_tax_paise: cgst + sgst,
      total_discounts_paise: toPaise(z.total_discounts),
      total_service_charges_paise: 0,
      round_off_paise: 0,
      payment_breakdown: {
        cash_paise: toPaise(z.cash_collected),
        card_paise: toPaise(z.card_collected),
        upi_paise: toPaise(z.upi_collected),
        total_paise: toPaise(z.cash_collected) + toPaise(z.card_collected) + toPaise(z.upi_collected),
      },
      refunds: {
        cash_paise: toPaise(z.cash_refunded ?? 0),
        card_paise: toPaise(z.card_refunded ?? 0),
        upi_paise: toPaise(z.upi_refunded ?? 0),
        total_paise: toPaise(z.total_refunds ?? 0),
      },
      voided_orders_count: z.voided_orders_count + z.voided_bills_count,
      voided_amount_paise: 0,
      total_bills_count: z.total_bills_count,
      // Same definition as the live dashboard: amount guests paid per bill (after discount, incl. GST).
      average_bill_value_paise: z.total_bills_count
        ? Math.round((toPaise(z.cash_collected) + toPaise(z.card_collected) + toPaise(z.upi_collected)) / z.total_bills_count)
        : 0,
      // Top items are only tracked for the current business day.
      top_selling_items: isToday ? adaptTopItems(sales.top_items) : [],
      generated_at: z.generated_at,
    };
  }

  /** Today's payment split, available before the day is closed. */
  async getTodayPayments(branchId: string): Promise<PaymentBreakdown> {
    const sales = await this.request<Raw>('GET', '/analytics/sales/today', { query: { branch_id: branchId } });
    return adaptPayments(sales.payments);
  }
}

// Expo inlines EXPO_PUBLIC_* variables at build time; declared here so the package needs no Node types.
declare const process: { env?: Record<string, string | undefined> } | undefined;

const defaultBaseUrl =
  (typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_API_URL) || 'http://localhost:8000';

export const apiClient = new RestaurantApiClient({ baseUrl: defaultBaseUrl });
