/**
 * What kind of ERP a business has and which features it includes, in plain words for owners and managers.
 *
 * Mirrors the module catalogue in services/api-fastapi/app/core/modules.py (keys and the business types each serves) and the
 * category names in app/core/business.py. The server decides what a business gets (`/me/entitlements`); this only labels it.
 */

export interface ErpFeature {
  key: string;
  name: string;
  description: string;
}

const TYPE_NAMES: Record<string, string> = {
  restaurant: 'Restaurant',
  cafe: 'Café / QSR / Bakery',
  grocery: 'Grocery / Kirana',
  retail: 'General retail',
  apparel: 'Dress / footwear shop',
  hardware: 'Hardware / electrical shop',
};

const TYPE_SUMMARIES: Record<string, string> = {
  restaurant: 'Dine-in and takeaway: tables, kitchen orders (KOTs), billing and staff across your branches.',
  cafe: 'Quick counter orders with kitchen tickets, billing and staff across your branches.',
  grocery: 'Fast counter billing with barcodes and weighed items, plus staff across your branches.',
  retail: 'Fast counter billing with barcodes, plus staff across your branches.',
  apparel: 'Sizes and colours, barcode billing, stock and day reports across your branches.',
  hardware: 'Alternate units and price tiers, counter sales, customer accounts (khata) and stock across your branches.',
};

const FOOD = ['restaurant', 'cafe'];
const COUNTER = ['restaurant', 'cafe', 'grocery', 'retail'];

/** The catalogue in display order: the key, the business types it serves, and how it reads. */
const MODULES: { key: string; types: string[]; name: string; description: string | ((category: string) => string) }[] = [
  {
    key: 'pos',
    types: COUNTER,
    name: 'Point of sale',
    description: (c) =>
      c === 'restaurant' ? 'Tables, orders, KOTs, billing, menu and staff'
        : c === 'cafe' ? 'Counter orders, kitchen tickets, billing, menu and staff'
          : c === 'grocery' ? 'Barcode and weighed-item billing, items and staff'
            : 'Barcode billing at the counter, items and staff',
  },
  { key: 'kds', types: FOOD, name: 'Kitchen display', description: 'Orders on a kitchen screen instead of printed slips' },
  { key: 'analytics', types: COUNTER, name: 'Analytics & reports', description: 'Live sales, trends, Z-reports and audit log' },
  { key: 'inventory', types: COUNTER, name: 'Inventory', description: 'Stock per branch, purchases, adjustments and low-stock alerts' },
  { key: 'offline_billing', types: COUNTER, name: 'Offline billing', description: 'Keep billing at the till when the internet is down' },
  {
    key: 'apparel',
    types: ['apparel'],
    name: 'Dress shop counter',
    description: 'Products in sizes and colours, stock and deliveries, sales and payments, shift and day reports',
  },
  { key: 'apparel_returns', types: ['apparel'], name: 'Returns & store credit', description: 'Returns, exchanges, credit notes and refunds' },
  { key: 'apparel_labels', types: ['apparel'], name: 'Barcode labels', description: 'Sticker sheets with barcode, MRP and price' },
  {
    key: 'hardware',
    types: ['hardware'],
    name: 'Hardware shop counter',
    description: 'Products with alternate units and price tiers, sales, estimates, returns, customer accounts and stock',
  },
];

/** An unknown or missing type counts as a restaurant, as on the server. */
const typeOf = (category?: string | null) => (category && TYPE_NAMES[category] ? category : 'restaurant');

/** "apparel" -> "Dress / footwear shop". */
export function businessTypeName(category?: string | null): string {
  return TYPE_NAMES[typeOf(category)] ?? TYPE_NAMES.restaurant!;
}

/** One line on what this kind of ERP is for. */
export function businessTypeSummary(category?: string | null): string {
  return TYPE_SUMMARIES[typeOf(category)] ?? TYPE_SUMMARIES.restaurant!;
}

/** The features a business of this type can have, split into those it has and those its plan does not include. */
export function erpFeatures(category: string | null | undefined, enabled: readonly string[]): { included: ErpFeature[]; notIncluded: ErpFeature[] } {
  const type = typeOf(category);
  const on = new Set(enabled);
  const included: ErpFeature[] = [];
  const notIncluded: ErpFeature[] = [];
  for (const m of MODULES) {
    if (!m.types.includes(type)) continue;
    const feature = { key: m.key, name: m.name, description: typeof m.description === 'function' ? m.description(type) : m.description };
    (on.has(m.key) ? included : notIncluded).push(feature);
  }
  return { included, notIncluded };
}
