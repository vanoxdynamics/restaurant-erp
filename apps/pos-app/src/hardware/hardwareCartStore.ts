import { create } from 'zustand';
import type { Customer, HardwarePriceTier } from '@repo/api-client';
import { storage } from '../stores/storage';

/** Each staff member's cart is kept under their own key, so one person's bill never shows up for the next. */
const cartKey = (staffId: string) => `hardware.cart.${staffId}`;
/** The most lines one invoice may hold (the server refuses more). */
export const MAX_LINES = 300;

/** A product in one unit: 2.5 m of a cable and 1 coil of the same cable are two lines. */
export interface HardwareCartLine {
  key: string;
  product_id: string;
  name: string;
  size_spec?: string;
  unit: string;
  factor: number;
  base_unit: string;
  allow_fraction: boolean;
  /** As typed, up to 3 decimals. */
  quantity: string;
  /** The tier price of one of this unit when it was added. */
  list_price_paise: number;
  /** What one of this unit is billed at: the list price unless the cashier changed the rate. */
  price_paise: number;
  line_discount_paise: number;
  /** Below this (per unit, after the line discount) a manager's PIN is needed. Shown to managers only. */
  floor_paise?: number;
  on_hand?: number;
}

/** The invoice made from this cart that is not paid yet. */
export interface PendingHardwareSale {
  id: string;
  number?: string;
  signature: string;
}

interface HardwareCartState {
  lines: HardwareCartLine[];
  billDiscountPaise: number;
  discountReason: string;
  customer: Customer | null;
  tier: HardwarePriceTier;
  pendingSale: PendingHardwareSale | null;
  /** The open estimate loaded for editing, saved back to the same estimate. */
  estimate: { id: string; number: string; party_name?: string; party_phone?: string } | null;
  owner: string | null;
  loading: boolean;
  openFor: (staffId: string) => Promise<void>;
  setPendingSale: (sale: PendingHardwareSale | null) => void;
  /** Adds a line, or adds to the quantity when the product is already in the cart in this unit. */
  add: (line: Omit<HardwareCartLine, 'key' | 'line_discount_paise'>) => void;
  update: (key: string, changes: Partial<Pick<HardwareCartLine, 'quantity' | 'price_paise' | 'line_discount_paise'>>) => void;
  remove: (key: string) => void;
  setBillDiscount: (paise: number) => void;
  setDiscountReason: (reason: string) => void;
  setCustomer: (customer: Customer | null, tier: HardwarePriceTier) => void;
  setTier: (tier: HardwarePriceTier) => void;
  loadEstimate: (estimate: HardwareCartState['estimate'], lines: HardwareCartLine[], customer: Customer | null, tier: HardwarePriceTier,
    discount?: { billPaise: number; reason: string }) => void;
  clear: () => void;
}

export const lineKey = (productId: string, unit: string) => `${productId}:${unit}`;

/** Quantity as a number (0 when not a number). */
export const qty = (l: Pick<HardwareCartLine, 'quantity'>) => {
  const n = Number(l.quantity);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** What a line comes to after its own discount. Display only: the server's invoice is the truth. */
export const lineGross = (l: HardwareCartLine) => Math.round(l.price_paise * qty(l));
export const lineNet = (l: HardwareCartLine) => Math.max(0, lineGross(l) - l.line_discount_paise);

/** True when the net rate of the line is under its floor: the sale then needs a manager's PIN. */
export const belowFloor = (l: HardwareCartLine) =>
  l.floor_paise !== undefined && qty(l) > 0 && lineNet(l) / qty(l) < l.floor_paise - 0.0001;

const fit = (l: HardwareCartLine): HardwareCartLine => ({ ...l, line_discount_paise: Math.min(Math.max(0, l.line_discount_paise || 0), lineGross(l)) });
const fitBill = (lines: HardwareCartLine[], paise: number) => Math.min(Math.max(0, paise || 0), lines.reduce((n, l) => n + lineNet(l), 0));

/** Adds two typed quantities without floating-point noise (3 decimals at most). */
const addQty = (a: string, b: string) => String(Math.round((Number(a) + Number(b)) * 1000) / 1000);

export const cartSignature = (s: Pick<HardwareCartState, 'lines' | 'billDiscountPaise' | 'discountReason' | 'customer' | 'tier'>) =>
  JSON.stringify([
    s.lines.map((l) => [l.product_id, l.unit, l.quantity, l.price_paise, l.line_discount_paise]), s.billDiscountPaise, s.discountReason.trim(),
    s.customer?.id ?? null, s.tier,
  ]);

const EMPTY = { lines: [], billDiscountPaise: 0, discountReason: '', customer: null, tier: 'retail' as HardwarePriceTier, pendingSale: null, estimate: null };

export const useHardwareCartStore = create<HardwareCartState>((set, get) => ({
  ...EMPTY,
  owner: null,
  loading: false,

  openFor: async (staffId) => {
    if (get().owner === staffId) return;
    set({ owner: staffId, loading: true, ...EMPTY });
    let saved: Partial<HardwareCartState> | null = null;
    try {
      saved = await storage.get(cartKey(staffId));
    } catch {
      saved = null;
    }
    set((state) => {
      if (state.owner !== staffId) return state;
      if (!saved || !Array.isArray(saved.lines) || state.lines.length || state.pendingSale) return { loading: false };
      const lines = saved.lines.filter((l) => l && typeof l.product_id === 'string' && qty(l) > 0).map(fit);
      return {
        lines, billDiscountPaise: fitBill(lines, saved.billDiscountPaise ?? 0), discountReason: saved.discountReason ?? '',
        customer: saved.customer && typeof saved.customer.id === 'string' ? saved.customer : null, tier: saved.tier ?? 'retail',
        pendingSale: saved.pendingSale ?? null, estimate: saved.estimate ?? null, loading: false,
      };
    });
  },
  setPendingSale: (pendingSale) => set({ pendingSale }),

  add: (line) =>
    set((state) => {
      const key = lineKey(line.product_id, line.unit);
      const existing = state.lines.find((l) => l.key === key);
      if (existing) {
        return { lines: state.lines.map((l) => (l === existing ? fit({ ...l, quantity: addQty(l.quantity, line.quantity), on_hand: line.on_hand }) : l)) };
      }
      if (state.lines.length >= MAX_LINES) return state;
      return { lines: [...state.lines, { ...line, key, line_discount_paise: 0 }] };
    }),

  update: (key, changes) =>
    set((state) => {
      const lines = state.lines.map((l) => (l.key === key ? fit({ ...l, ...changes }) : l));
      return { lines, billDiscountPaise: fitBill(lines, state.billDiscountPaise) };
    }),

  remove: (key) =>
    set((state) => {
      const lines = state.lines.filter((l) => l.key !== key);
      return { lines, billDiscountPaise: fitBill(lines, state.billDiscountPaise) };
    }),

  setBillDiscount: (paise) => set((state) => ({ billDiscountPaise: fitBill(state.lines, paise) })),
  setDiscountReason: (discountReason) => set({ discountReason }),
  setCustomer: (customer, tier) => set({ customer, tier }),
  setTier: (tier) => set({ tier }),
  loadEstimate: (estimate, lines, customer, tier, discount) => {
    const fitted = lines.map(fit);
    set({ estimate, lines: fitted, customer, tier, billDiscountPaise: fitBill(fitted, discount?.billPaise ?? 0), discountReason: discount?.reason ?? '', pendingSale: null });
  },
  clear: () => set({ ...EMPTY }),
}));

useHardwareCartStore.subscribe((s) => {
  if (!s.owner || s.loading) return;
  void storage.trySet(cartKey(s.owner), {
    lines: s.lines, billDiscountPaise: s.billDiscountPaise, discountReason: s.discountReason, customer: s.customer, tier: s.tier,
    pendingSale: s.pendingSale, estimate: s.estimate,
  });
});

export function cartTotals(lines: HardwareCartLine[], billDiscountPaise: number) {
  const net = lines.reduce((n, l) => n + lineNet(l), 0);
  return { total: Math.max(0, net - billDiscountPaise), count: lines.length };
}

export const hasDiscount = (lines: HardwareCartLine[], billDiscountPaise: number) =>
  billDiscountPaise > 0 || lines.some((l) => l.line_discount_paise > 0);

/** "2.5 m", "1 coil", "50 pcs". */
export const qtyText = (quantity: number | string, unit: string) => `${Number(quantity).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit}`;
