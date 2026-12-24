import { localParts } from './bill.ts';
import type { OfflineSale } from './types';

/**
 * The printed bill, laid out on the device exactly as the server does it (app/modules/billing/receipt.py and the helpers it
 * takes from app/modules/kots/slip.py). tests/offlineBill.test.ts compares the two character by character.
 */

export type PaperMm = 58 | 80;
type Row = [style: 'normal' | 'bold' | 'big', align: 'left' | 'center', text: string];

const COLUMNS: Record<PaperMm, number> = { 58: 32, 80: 48 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Lengths count characters as Python does, not UTF-16 halves. */
const size = (text: string) => Array.from(text).length;
const cut = (text: string, from: number, to?: number) => Array.from(text).slice(from, to).join('');

/** One printable line: control and invisible characters become spaces, runs of spaces become one. */
export const clean = (text?: string | null) =>
  (text ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim().split(/\s+/u).join(' ');

/** Python's textwrap.wrap with long words broken and hyphens left alone. */
export function wrap(text: string, width: number, rest = ''): string[] {
  const chunks = text.split(/( +)/).filter(Boolean).reverse();
  const lines: string[] = [];
  const blank = (chunk?: string) => chunk !== undefined && chunk.trim() === '';
  while (chunks.length) {
    const indent = lines.length ? rest : '';
    const room = width - size(indent);
    const line: string[] = [];
    let used = 0;
    if (lines.length && blank(chunks[chunks.length - 1])) chunks.pop();
    while (chunks.length && used + size(chunks[chunks.length - 1]) <= room) {
      used += size(chunks[chunks.length - 1]);
      line.push(chunks.pop()!);
    }
    if (chunks.length && size(chunks[chunks.length - 1]) > room) {
      const long = chunks.pop()!;
      const left = room < 1 ? 1 : room - used;
      line.push(cut(long, 0, left));
      chunks.push(cut(long, left));
    }
    if (blank(line[line.length - 1])) line.pop();
    if (line.length) lines.push(indent + line.join(''));
  }
  return lines.length ? lines : [''];
}

const pair = (left: string, right: string, width: number): string[] => {
  if (!right) return [left];
  if (size(left) + size(right) + 1 > width) return [left, right];
  return [left + ' '.repeat(width - size(left) - size(right)) + right];
};

export function money(paise: number): string {
  const whole = String(Math.floor(paise / 100)).replace(/\B(?=(\d{3})+$)/g, ',');
  return `${whole}.${String(paise % 100).padStart(2, '0')}`;
}

export function quantityText(quantity: number, unit: string): string {
  const milli = Math.round(quantity * 1000);
  const text = `${Math.floor(milli / 1000)}.${String(milli % 1000).padStart(3, '0')}`.replace(/\.?0+$/, '');
  return unit === '' || unit === 'pcs' ? text : `${text} ${unit}`;
}

const amountLines = (left: string, amount: string, width: number): string[] => {
  const parts = wrap(left, Math.max(width - size(amount) - 1, 8), '    ');
  return [pair(parts[0], amount, width)[0], ...parts.slice(1)];
};

export function printedAt(at: Date, timeZone: string): string {
  const t = localParts(at, timeZone);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(t.day)} ${MONTHS[t.month - 1]} ${t.year} ${two(t.hour)}:${two(t.minute)}`;
}

/** What the layout needs. An offline sale has no order number yet, so that line is left out. */
export type ReceiptSale = Pick<
  OfflineSale,
  'bill_number' | 'sold_at' | 'cashier_name' | 'lines' | 'subtotal_paise' | 'cgst_paise' | 'sgst_paise' | 'grand_total_paise' | 'payment' | 'pack'
> & { order_number?: string };

export function receiptRows(sale: ReceiptSale, paperMm: PaperMm, offlineMark: boolean): Row[] {
  const width = COLUMNS[paperMm];
  const { pack } = sale;
  const rule: Row = ['normal', 'left', '-'.repeat(width)];
  const rows: Row[] = [];
  const left = (texts: string[], style: Row[0] = 'normal') => texts.forEach((t) => rows.push([style, 'left', t]));
  const centre = (text: string) => wrap(clean(text), width).forEach((t) => rows.push(['normal', 'center', t]));

  wrap(clean(pack.business_name || pack.branch_name).toUpperCase(), Math.max(Math.floor(width / 2), 8))
    .forEach((t) => rows.push(['big', 'center', t]));
  if (pack.business_name && clean(pack.branch_name).toLowerCase() !== clean(pack.business_name).toLowerCase()) centre(pack.branch_name);
  if (pack.address) centre(pack.address);
  if (pack.phone) centre(`Ph: ${pack.phone}`);
  if (pack.gstin) centre(`GSTIN: ${pack.gstin}`);
  rows.push(rule, ['bold', 'center', pack.gstin ? 'TAX INVOICE' : 'BILL']);
  left(pair(`Bill: ${clean(sale.bill_number)}`, printedAt(new Date(sale.sold_at), pack.timezone), width));
  left(['COUNTER SALE']);
  if (sale.order_number) left(wrap(`Order: ${clean(sale.order_number)}`, width));
  if (sale.cashier_name) left(wrap(`Cashier: ${clean(sale.cashier_name)}`, width));
  rows.push(rule);

  for (const line of sale.lines) {
    const name = line.variant_name ? `${line.name} (${line.variant_name})` : line.name;
    left(amountLines(`${quantityText(line.quantity, line.unit)} x ${clean(name)}`, money(line.line_total_paise), width));
    const detail: string[] = [];
    if (line.unit !== 'pcs') detail.push(`@ ${money(line.unit_price_paise)}/${line.unit}`);
    if (line.hsn) detail.push(`HSN ${clean(line.hsn)}`);
    if (detail.length) left(wrap(`    ${detail.join('  ')}`, width, '    '));
  }
  rows.push(rule);

  left(pair('Subtotal', money(sale.subtotal_paise), width));
  left(pair('CGST', money(sale.cgst_paise), width));
  left(pair('SGST', money(sale.sgst_paise), width));
  left(pair('TOTAL', money(sale.grand_total_paise), width), 'bold');
  if (sale.grand_total_paise > 0) {
    rows.push(rule);
    const reference = sale.payment.reference ? ` ${clean(sale.payment.reference)}` : '';
    left(amountLines(`Paid ${sale.payment.mode.toUpperCase()}${reference}`, money(sale.grand_total_paise), width));
  }
  rows.push(rule, ['normal', 'center', 'Thank you. Please visit again.']);
  if (offlineMark) rows.push(['normal', 'center', 'OFFLINE']);
  return rows;
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

export function receiptHtml(sale: ReceiptSale, paperMm: PaperMm, offlineMark: boolean): string {
  let body = receiptRows(sale, paperMm, offlineMark)
    .map(([style, align, text]) => `<div class="${style} ${align}">${escapeHtml(text)}</div>`)
    .join('\n');
  const logo = sale.pack.logo_data_url;
  if (logo && /^data:image\/(png|jpeg);base64,/.test(logo)) body = `<img class="logo" src="${escapeHtml(logo)}" alt="">\n${body}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(sale.bill_number)}</title>
<style>
@page { size: ${paperMm}mm auto; margin: 2mm; }
html, body { margin: 0; padding: 0; background: #fff; color: #000; }
body { width: ${paperMm - 4}mm; font: 12px/1.35 'Courier New', Courier, monospace; }
div { white-space: pre-wrap; word-break: break-word; }
.center { text-align: center; }
.bold { font-weight: 700; }
.big { font-weight: 700; font-size: 20px; }
.logo { display: block; margin: 0 auto 2mm; max-width: 60%; max-height: 30mm; filter: grayscale(1); }
</style></head><body>
${body}
</body></html>
`;
}
