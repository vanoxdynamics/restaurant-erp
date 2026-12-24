import type { OfflineLease } from '@repo/api-client';
import type { OfflineSale } from './types';

/** How far a clock may be behind the last time we saw before we say it was changed. */
const CLOCK_TOLERANCE_MS = 10 * 60 * 1000;

export interface OfflineLimits {
  lease: OfflineLease | null;
  /** The latest time this device has seen, from its own clock or the server's. */
  lastSeenAt: number;
  /** How far this device's clock was ahead of the server's when they last spoke (negative: behind). */
  aheadMs?: number;
  unsent: Pick<OfflineSale, 'grand_total_paise' | 'payment'>[];
}

export type OfflineStop = 'no_permission' | 'expired' | 'clock' | 'too_many' | 'too_much_cash';

/** Why no new offline sale can be made, or null. The owner's limits come with the permission the server signed. */
export function whyStopped({ lease, lastSeenAt, aheadMs = 0, unsent }: OfflineLimits, now: number, cashPaise = 0): OfflineStop | null {
  if (!lease) return 'no_permission';
  if (Math.abs(aheadMs) > CLOCK_TOLERANCE_MS || now < lastSeenAt - CLOCK_TOLERANCE_MS || now < Date.parse(lease.issued_at) - CLOCK_TOLERANCE_MS) return 'clock';
  if (now >= Date.parse(lease.expires_at)) return 'expired';
  if (unsent.length >= lease.max_sales) return 'too_many';
  const held = unsent.reduce((n, s) => n + (s.payment.mode === 'cash' ? s.grand_total_paise : 0), 0);
  if (cashPaise > 0 && held + cashPaise > lease.max_cash_paise) return 'too_much_cash';
  return null;
}

export const STOP_TEXT: Record<OfflineStop, string> = {
  no_permission: 'This till is not set up to bill offline. Connect to the internet to continue.',
  expired: 'This till has been offline for too long. Connect to the internet to continue.',
  clock: 'The date or time on this device looks wrong. Correct it, then connect to the internet, to continue.',
  too_many: 'This till has reached its limit of offline sales. Connect to the internet to send them.',
  too_much_cash: 'This till has reached its limit of offline cash. Take UPI or card, or connect to the internet.',
};

const rupees = (paise: number) => `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, '0')}`;

/** The sale as `POST /staff/devices/offline-sales` takes it. */
export function toRequest(sale: OfflineSale) {
  return {
    client_sale_id: sale.client_sale_id,
    bill_number: sale.bill_number,
    sold_at: sale.sold_at,
    cashier_id: sale.cashier_id,
    lease: sale.lease,
    lines: sale.lines.map((l) => ({
      item_id: l.item_id,
      variant_id: l.variant_id,
      name: l.name,
      variant_name: l.variant_name,
      modifiers: l.modifiers.map((m) => ({ id: m.id, name: m.name, price: rupees(m.price_paise) })),
      unit: l.unit,
      hsn: l.hsn,
      quantity: String(l.quantity),
      unit_price: rupees(l.unit_price_paise),
      tax_rate: String(l.tax_rate_percent),
      line_total: rupees(l.line_total_paise),
    })),
    subtotal: rupees(sale.subtotal_paise),
    cgst: rupees(sale.cgst_paise),
    sgst: rupees(sale.sgst_paise),
    grand_total: rupees(sale.grand_total_paise),
    payments: sale.grand_total_paise > 0
      ? [{ payment_mode: sale.payment.mode, amount: rupees(sale.grand_total_paise), reference_id: sale.payment.reference }]
      : [],
  };
}
