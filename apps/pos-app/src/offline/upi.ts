import qrcode from 'qrcode-generator';
import type { OfflinePack } from './types';

const quote = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The same UPI payment link the server makes (app/modules/billing/upi.py), paying the shop's own UPI ID. */
export function upiLink(pack: OfflinePack, billNumber: string, amountPaise: number): string {
  const amount = `${Math.floor(amountPaise / 100)}.${String(amountPaise % 100).padStart(2, '0')}`;
  const fields = { pa: pack.upi_vpa ?? '', pn: pack.upi_payee_name || pack.branch_name, am: amount, cu: 'INR', tr: billNumber, tn: `Bill ${billNumber}` };
  return `upi://pay?${Object.entries(fields).map(([key, value]) => `${key}=${quote(value)}`).join('&')}`;
}

/** Rows of "0"/"1" modules, drawn by the same component as the server's codes. The link is plain ASCII, so bytes are characters. */
export function qrRows(text: string): string[] {
  const code = qrcode(0, 'M');
  code.addData(text, 'Byte');
  code.make();
  const n = code.getModuleCount();
  return Array.from({ length: n }, (_, y) => Array.from({ length: n }, (__, x) => (code.isDark(y, x) ? '1' : '0')).join(''));
}
