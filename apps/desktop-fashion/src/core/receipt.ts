import type { DayHistoryItem, DayReport, Sale, SaleReturn, ShopSettings } from '../types';
import { ean13Svg, isEan13 } from './barcode';

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function localDateStr(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function money(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  return `${sign}${(abs / 100).toFixed(2)}`;
}

export function rupee(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  return `${sign}₹${(abs / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function renderSaleReceiptHtml(sale: Sale, settings: ShopSettings): string {
  const widthMm = settings.paper_mm;
  const taxMap = new Map<number, { taxable: number; tax: number }>();
  let mrpSavings = 0;

  for (const line of sale.lines) {
    const prev = taxMap.get(line.tax_rate) ?? { taxable: 0, tax: 0 };
    prev.taxable += line.taxable_paise;
    prev.tax += line.cgst_paise + line.sgst_paise;
    taxMap.set(line.tax_rate, prev);
    if (line.mrp_paise && line.mrp_paise > line.unit_price_paise) {
      mrpSavings += (line.mrp_paise - line.unit_price_paise) * line.quantity;
    }
  }
  mrpSavings += sale.discount_paise;

  const taxRows = Array.from(taxMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(
      ([rate, v]) =>
        `<tr><td>${rate}% GST</td><td class="r">${money(v.taxable)}</td><td class="r">${money(v.tax)}</td></tr>`,
    )
    .join('');

  const itemRows = sale.lines
    .map(
      (l) => `
      <div class="item">
        <div class="row"><strong>${esc(l.name_snapshot)}</strong><span>${money(l.line_total_paise)}</span></div>
        <div class="meta">${esc(l.size_snapshot)} / ${esc(l.colour_snapshot)} · ${l.quantity} × ${money(l.unit_price_paise)}${
          l.hsn_snapshot ? ` · HSN ${esc(l.hsn_snapshot)}` : ''
        } · ${l.tax_rate}%</div>
        ${l.discount_paise > 0 ? `<div class="meta">Discount: -${money(l.discount_paise)}</div>` : ''}
      </div>`,
    )
    .join('');

  const payRows = sale.payments
    .map(
      (p) =>
        `<div class="row"><span>${esc(p.payment_mode.toUpperCase())}${
          p.reference_id ? ` (${esc(p.reference_id)})` : ''
        }</span><span>${money(p.amount_paise)}</span></div>`,
    )
    .join('');

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>Invoice ${esc(sale.sale_number)}</title>
<style>
  @page { margin: 3mm; size: ${widthMm}mm auto; }
  body { font-family: 'Courier New', monospace; width: ${widthMm - 6}mm; margin: 0 auto; font-size: 11px; color: #000; }
  .c { text-align: center; }
  .r { text-align: right; }
  .title { font-size: 15px; font-weight: 700; letter-spacing: 0.4px; }
  hr { border: none; border-top: 1px dashed #000; margin: 6px 0; }
  .row { display: flex; justify-content: space-between; gap: 6px; }
  .item { margin: 4px 0; }
  .meta { font-size: 10px; color: #222; }
  table { width: 100%; border-collapse: collapse; font-size: 10px; }
  th, td { padding: 1px 0; }
  .grand { font-size: 14px; font-weight: 700; }
</style>
</head>
<body>
  <div class="c title">${esc(settings.shop_name)}</div>
  ${settings.branch_name ? `<div class="c">${esc(settings.branch_name)}</div>` : ''}
  ${settings.address ? `<div class="c meta">${esc(settings.address)}</div>` : ''}
  ${settings.phone ? `<div class="c meta">Ph: ${esc(settings.phone)}</div>` : ''}
  ${settings.gstin ? `<div class="c meta">GSTIN: ${esc(settings.gstin)}</div>` : ''}
  <hr />
  <div class="c"><strong>TAX INVOICE</strong></div>
  <div class="row"><span>Bill: ${esc(sale.sale_number)}</span><span>${esc(sale.business_date)}</span></div>
  <div class="row"><span>Cashier: ${esc(sale.cashier_name)}</span><span>${esc(new Date(sale.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</span></div>
  ${sale.customer_name ? `<div class="meta">Customer: ${esc(sale.customer_name)}${sale.customer_phone ? ` (${esc(sale.customer_phone)})` : ''}</div>` : ''}
  ${sale.customer_gstin ? `<div class="meta">Buyer GSTIN: ${esc(sale.customer_gstin)}</div>` : ''}
  <hr />
  ${itemRows}
  <hr />
  <div class="row"><span>Subtotal</span><span>${money(sale.subtotal_paise)}</span></div>
  ${sale.discount_paise > 0 ? `<div class="row"><span>Discount</span><span>-${money(sale.discount_paise)}</span></div>` : ''}
  <div class="row"><span>Taxable</span><span>${money(sale.taxable_paise)}</span></div>
  <div class="row"><span>CGST</span><span>${money(sale.cgst_paise)}</span></div>
  <div class="row"><span>SGST</span><span>${money(sale.sgst_paise)}</span></div>
  ${sale.round_off_paise !== 0 ? `<div class="row"><span>Round off</span><span>${money(sale.round_off_paise)}</span></div>` : ''}
  <div class="row grand"><span>GRAND TOTAL</span><span>${money(sale.grand_total_paise)}</span></div>
  ${mrpSavings > 0 ? `<div class="c meta">You saved Rs ${money(mrpSavings)}</div>` : ''}
  <hr />
  <table><thead><tr><th align="left">Slab</th><th align="right">Taxable</th><th align="right">GST</th></tr></thead><tbody>${taxRows}</tbody></table>
  <hr />
  ${payRows}
  <hr />
  <div class="c meta">Exchange within ${settings.return_days} days with original tag &amp; bill.</div>
  <div class="c">Thank you. Visit again!</div>
</body>
</html>`;
}

export function renderReturnReceiptHtml(ret: SaleReturn, settings: ShopSettings): string {
  const widthMm = settings.paper_mm;
  const rows = ret.lines
    .map(
      (l) =>
        `<div class="item"><div class="row"><strong>${esc(l.name_snapshot)}</strong><span>${money(l.amount_paise)}</span></div>` +
        `<div class="meta">${esc(l.size_snapshot)} / ${esc(l.colour_snapshot)} · Qty ${l.quantity} · ${l.restock ? 'Restocked' : 'Damaged'}</div></div>`,
    )
    .join('');

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>Credit Note ${esc(ret.return_number)}</title>
<style>
  @page { margin: 3mm; size: ${widthMm}mm auto; }
  body { font-family: 'Courier New', monospace; width: ${widthMm - 6}mm; margin: 0 auto; font-size: 11px; color: #000; }
  .c { text-align: center; }
  .title { font-size: 15px; font-weight: 700; }
  hr { border: none; border-top: 1px dashed #000; margin: 6px 0; }
  .row { display: flex; justify-content: space-between; }
  .meta { font-size: 10px; color: #222; }
  .item { margin: 4px 0; }
  .grand { font-size: 14px; font-weight: 700; }
</style>
</head>
<body>
  <div class="c title">${esc(settings.shop_name)}</div>
  ${settings.gstin ? `<div class="c meta">GSTIN: ${esc(settings.gstin)}</div>` : ''}
  <hr />
  <div class="c"><strong>CREDIT NOTE</strong></div>
  <div class="row"><span>Note: ${esc(ret.return_number)}</span><span>${esc(ret.business_date)}</span></div>
  <div class="meta">Against Bill: ${esc(ret.sale_number)}</div>
  <div class="meta">Reason: ${esc(ret.reason)}</div>
  <hr />
  ${rows}
  <hr />
  <div class="row"><span>Taxable</span><span>${money(ret.taxable_paise)}</span></div>
  <div class="row"><span>CGST + SGST</span><span>${money(ret.cgst_paise + ret.sgst_paise)}</span></div>
  <div class="row grand"><span>REFUND (${ret.refund_mode === 'store_credit' ? 'CREDIT' : 'CASH'})</span><span>${money(ret.total_paise)}</span></div>
  ${ret.credit_note_code ? `<div class="c" style="margin-top:8px;"><strong>STORE CREDIT CODE: ${esc(ret.credit_note_code)}</strong></div>` : ''}
</body>
</html>`;
}

export interface LabelPrintItem {
  productName: string;
  size: string;
  colour: string;
  pricePaise: number;
  mrpPaise: number | null;
  barcode: string;
  copies: number;
}

export function renderBarcodeLabelsHtml(items: LabelPrintItem[], settings: ShopSettings): string {
  const labels: string[] = [];
  for (const item of items) {
    const svg = isEan13(item.barcode)
      ? ean13Svg(item.barcode)
      : `<div style="font-family:monospace;font-size:11px;padding:8px 0;">${esc(item.barcode)}</div>`;
    for (let c = 0; c < item.copies; c++) {
      labels.push(`
        <div class="label">
          <div class="shop">${esc(settings.shop_name)}</div>
          <div class="name">${esc(item.productName)}</div>
          <div class="var">Size: <strong>${esc(item.size)}</strong> · ${esc(item.colour)}</div>
          <div class="price">
            ${item.mrpPaise && item.mrpPaise > item.pricePaise ? `<span class="mrp">MRP Rs ${money(item.mrpPaise)}</span> ` : ''}
            <strong>Rs ${money(item.pricePaise)}</strong>
          </div>
          <div class="code">${svg}</div>
        </div>
      `);
    }
  }
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>Barcode Stickers</title>
<style>
  @page { size: A4; margin: 8mm; }
  body { font-family: Arial, sans-serif; margin: 0; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4mm; }
  .label { border: 1px dashed #ccc; padding: 3mm; height: 34mm; box-sizing: border-box; display: flex; flex-direction: column; justify-content: space-between; break-inside: avoid; }
  .shop { font-size: 8px; text-transform: uppercase; letter-spacing: 0.5px; color: #444; }
  .name { font-size: 11px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .var { font-size: 10px; color: #222; }
  .price { font-size: 11px; }
  .mrp { text-decoration: line-through; color: #666; font-size: 9px; }
  .code svg { width: 100%; height: 14mm; }
</style>
</head>
<body><div class="grid">${labels.join('')}</div></body>
</html>`;
}

export function renderDayReportHtml(
  report: DayReport,
  settings: ShopSettings,
  dayMeta?: Pick<DayHistoryItem, 'day_number' | 'status' | 'is_zero_activity'>,
): string {
  const widthMm = settings.paper_mm;
  const payRows = report.payments_by_mode
    .map((p) => `<div class="row"><span>${esc(p.mode.toUpperCase())} (${p.count})</span><span>${money(p.amount_paise)}</span></div>`)
    .join('');
  const taxRows = report.tax_by_rate
    .map((t) => `<tr><td>${t.rate}%</td><td class="r">${money(t.taxable_paise)}</td><td class="r">${money(t.tax_paise)}</td></tr>`)
    .join('');

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>Day Report ${esc(report.business_date)}</title>
<style>
  @page { margin: 3mm; size: ${widthMm}mm auto; }
  body { font-family: 'Courier New', monospace; width: ${widthMm - 6}mm; margin: 0 auto; font-size: 11px; color: #000; }
  .c { text-align: center; }
  .r { text-align: right; }
  .title { font-size: 15px; font-weight: 700; }
  hr { border: none; border-top: 1px dashed #000; margin: 6px 0; }
  .row { display: flex; justify-content: space-between; gap: 6px; }
  .meta { font-size: 10px; color: #222; }
  table { width: 100%; border-collapse: collapse; font-size: 10px; }
  th, td { padding: 1px 0; }
  .grand { font-size: 13px; font-weight: 700; }
</style>
</head>
<body>
  <div class="c title">${esc(settings.shop_name)}</div>
  ${settings.branch_name ? `<div class="c">${esc(settings.branch_name)}</div>` : ''}
  <hr />
  <div class="c"><strong>DAILY Z-REPORT</strong></div>
  <div class="row"><span>${dayMeta ? `Day #${dayMeta.day_number}` : 'Date'}</span><span>${esc(report.business_date)}</span></div>
  ${dayMeta ? `<div class="row"><span>Status</span><span>${esc(dayMeta.is_zero_activity ? 'NO SALES / HOLIDAY' : dayMeta.status.toUpperCase())}</span></div>` : ''}
  <hr />
  ${
    report.sales_count === 0 && report.returns_count === 0
      ? `<div class="c meta" style="padding:8px 0;">No bills or returns recorded for this day.</div>`
      : `
  <div class="row"><span>Bills</span><span>${report.sales_count}</span></div>
  <div class="row"><span>Pieces Sold</span><span>${report.units_sold}</span></div>
  <div class="row"><span>Subtotal</span><span>${money(report.subtotal_paise)}</span></div>
  ${report.discount_paise > 0 ? `<div class="row"><span>Discounts</span><span>-${money(report.discount_paise)}</span></div>` : ''}
  <div class="row"><span>Taxable</span><span>${money(report.taxable_paise)}</span></div>
  <div class="row"><span>CGST + SGST</span><span>${money(report.cgst_paise + report.sgst_paise)}</span></div>
  <div class="row grand"><span>GROSS SALES</span><span>${money(report.grand_total_paise)}</span></div>
  <hr />
  <div class="row"><span>Returns (${report.returns_count})</span><span>-${money(report.returns_total_paise)}</span></div>
  <div class="row"><span>Net Cash</span><span>${money(report.net_cash_paise)}</span></div>
  ${payRows ? `<hr /><div class="meta"><strong>Tenders</strong></div>${payRows}` : ''}
  ${taxRows ? `<hr /><table><thead><tr><th align="left">Slab</th><th align="right">Taxable</th><th align="right">GST</th></tr></thead><tbody>${taxRows}</tbody></table>` : ''}
  `
  }
  <hr />
  <div class="c meta">Printed ${esc(new Date().toLocaleString())}</div>
</body>
</html>`;
}
