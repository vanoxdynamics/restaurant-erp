import type { CartLine, MenuItem } from '@repo/api-client';
import type { OfflineLine, OfflineTotals } from './types';

/**
 * The bill worked out on the device, to the same paisa as the server (app/modules/billing/tax.py). Everything is done in whole
 * numbers (paise, thousandths of a unit, hundredths of a percent), because fractions such as 0.1 are not exact in JavaScript.
 * tests/offlineBill.test.ts holds both sides to the same sample bills.
 */

/** a / b rounded half up, for whole a >= 0. */
const divideHalfUp = (a: number, b: number) => Math.floor((a * 2 + b) / (b * 2));

export function lineTotalPaise(unitPaise: number, quantity: number): number {
  return divideHalfUp(unitPaise * Math.round(quantity * 1000), 1000);
}

export function billTotals(lines: Pick<OfflineLine, 'line_total_paise' | 'tax_rate_percent'>[]): OfflineTotals {
  const subtotal = lines.reduce((n, l) => n + l.line_total_paise, 0);
  // The tax of all lines is added up exactly and rounded once, then halved: SGST takes what is left of an odd paisa.
  const exactTax = lines.reduce((n, l) => n + l.line_total_paise * Math.round(l.tax_rate_percent * 100), 0);
  const tax = divideHalfUp(exactTax, 10000);
  const cgst = divideHalfUp(tax, 2);
  return { subtotal_paise: subtotal, cgst_paise: cgst, sgst_paise: tax - cgst, grand_total_paise: subtotal + tax };
}

/** The cart as bill lines, or the name of an item the saved item list no longer has. */
export function linesFromCart(cart: CartLine[], items: MenuItem[]): { lines: OfflineLine[] } | { missing: string } {
  const lines: OfflineLine[] = [];
  for (const row of cart) {
    const item = items.find((i) => i.id === row.item_id);
    const variant = item?.variants.find((v) => v.id === row.variant_id);
    const options = (item?.modifier_groups ?? []).flatMap((g) => g.modifiers);
    const modifiers = row.modifier_ids.map((id) => options.find((m) => m.id === id));
    if (!item || (row.variant_id && !variant) || modifiers.some((m) => !m)) return { missing: row.name };
    const unitPrice = variant?.price_paise ?? item.base_price_paise;
    const chosen = modifiers.map((m) => ({ id: m!.id, name: m!.name, price_paise: m!.price_paise }));
    lines.push({
      item_id: item.id,
      variant_id: variant?.id,
      name: item.name,
      variant_name: variant?.name,
      modifiers: chosen,
      unit: item.unit,
      hsn: item.hsn_code || undefined,
      quantity: row.quantity,
      unit_price_paise: unitPrice,
      tax_rate_percent: item.tax_rate_percent,
      line_total_paise: lineTotalPaise(unitPrice + chosen.reduce((n, m) => n + m.price_paise, 0), row.quantity),
    });
  }
  return { lines };
}

/** The Indian financial year of a date in the shop's own time zone: April 2026 to March 2027 is "2627". */
export function financialYear(at: Date, timeZone: string): string {
  const { year, month } = localParts(at, timeZone);
  const start = month >= 4 ? year : year - 1;
  return `${String(start % 100).padStart(2, '0')}${String((start + 1) % 100).padStart(2, '0')}`;
}

export function localParts(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(at);
  const read = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: read('year'), month: read('month'), day: read('day'), hour: read('hour'), minute: read('minute') };
}

/** The device's own bill series: branch code, device letter, year, five digits (at most 16 characters, as GST allows). */
export const seriesOf = (branchCode: string, letter: string, year: string) => `${branchCode}${letter}/${year}`;
export const billNumber = (series: string, n: number) => `${series}/${String(n).padStart(5, '0')}`;
