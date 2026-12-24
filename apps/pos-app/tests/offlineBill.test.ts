import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import jsQR from 'jsqr';
import { billNumber, billTotals, financialYear, lineTotalPaise, seriesOf } from '../src/offline/bill.ts';
import { receiptHtml, receiptRows } from '../src/offline/receipt.ts';
import { qrRows, upiLink } from '../src/offline/upi.ts';

// Made by the server's own billing code: services/api-fastapi/scripts/offline_sample_bills.py
const samples = JSON.parse(readFileSync(new URL('./fixtures/offline-bills.json', import.meta.url), 'utf8'));

test('a thousand bills come to the same paisa as on the server', () => {
  assert.equal(samples.taxes.length, 1000);
  for (const { lines, bill } of samples.taxes) {
    const worked = lines.map(([quantity, price, rate]: [string, number, string]) => ({
      line_total_paise: lineTotalPaise(price, Number(quantity)), tax_rate_percent: Number(rate),
    }));
    assert.deepEqual(worked.map((l: { line_total_paise: number }) => l.line_total_paise), lines.map((l: number[]) => l[3]));
    const t = billTotals(worked);
    assert.deepEqual([t.subtotal_paise, t.cgst_paise, t.sgst_paise, t.grand_total_paise], bill);
  }
});

test('the printed bill is the same page the server makes', () => {
  for (const { sale, paper, html, year } of samples.receipts) {
    assert.equal(receiptHtml(sale, paper, false), html);
    assert.equal(financialYear(new Date(sale.sold_at), sale.pack.timezone), year);
  }
});

test('an unsent bill says OFFLINE at its foot and has no order number', () => {
  const { sale } = samples.receipts[0];
  const rows = receiptRows({ ...sale, order_number: undefined }, 80, true).map((r) => r[2]);
  assert.equal(rows.at(-1), 'OFFLINE');
  assert.ok(!rows.some((r) => r.startsWith('Order:')));
});

test('the UPI link is the one the server makes, and a camera reads it back from the code', () => {
  for (const { pack, amount_paise, link } of samples.upi) {
    assert.equal(upiLink(pack, 'FM1A/2627/00001', amount_paise), link);
    const rows = qrRows(link);
    const cell = 4;
    const side = (rows.length + 8) * cell;
    const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
    rows.forEach((row, y) => [...row].forEach((bit, x) => {
      if (bit === '0') return;
      for (let dy = 0; dy < cell; dy++) for (let dx = 0; dx < cell; dx++) {
        pixels.fill(0, (((y + 4) * cell + dy) * side + (x + 4) * cell + dx) * 4, (((y + 4) * cell + dy) * side + (x + 4) * cell + dx) * 4 + 3);
      }
    }));
    const read = (jsQR as unknown as { default?: typeof jsQR }).default ?? jsQR;
    assert.equal(read(pixels, side, side)?.data, link);
  }
});

test('the bill number stays within the 16 characters GST allows', () => {
  const number = billNumber(seriesOf('BLR1', 'A', '2627'), 7);
  assert.equal(number, 'BLR1A/2627/00007');
  assert.ok(number.length <= 16);
});
