import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toRequest, whyStopped } from '../src/offline/rules.ts';

const now = Date.parse('2026-12-24T10:00:00Z');
const lease = {
  lease: 'signed', device_id: 'd', branch_id: 'b', series_letter: 'A', issued_at: '2026-12-24T08:00:00Z', expires_at: '2026-12-25T08:00:00Z',
  max_sales: 3, max_cash_paise: 100000, server_time: '2026-12-24T08:00:00Z',
};
const sale = (mode: 'cash' | 'upi', paise: number) => ({ grand_total_paise: paise, payment: { mode } });
const base = { lease, lastSeenAt: now - 1000, unsent: [] };

test('offline sales need a permission that has not run out', () => {
  assert.equal(whyStopped(base, now), null);
  assert.equal(whyStopped({ ...base, lease: null }, now), 'no_permission');
  assert.equal(whyStopped(base, Date.parse(lease.expires_at)), 'expired');
});

test('a clock set back stops offline sales; a small correction does not', () => {
  assert.equal(whyStopped({ ...base, lastSeenAt: now + 86400000 }, now), 'clock');
  assert.equal(whyStopped({ ...base, lastSeenAt: now + 60000 }, now), null);
});

test('the limits count what has not been sent, and only cash counts as cash', () => {
  const unsent = [sale('cash', 60000), sale('upi', 90000)];
  assert.equal(whyStopped({ ...base, unsent }, now, 40000), null);
  assert.equal(whyStopped({ ...base, unsent }, now, 40001), 'too_much_cash');
  assert.equal(whyStopped({ ...base, unsent }, now, 0), null); // paid by UPI
  assert.equal(whyStopped({ ...base, unsent: [...unsent, sale('upi', 1)] }, now), 'too_many');
});

test('a sale is sent in rupees, without the empty fields', () => {
  const body = JSON.parse(JSON.stringify(toRequest({
    client_sale_id: 'abcdefgh', bill_number: 'FM1A/2627/00001', branch_id: 'b', sold_at: '2026-12-24T10:00:00.000Z', cashier_id: 'c', cashier_name: 'Asha',
    lease: 'signed', subtotal_paise: 1005, cgst_paise: 25, sgst_paise: 25, grand_total_paise: 1055, payment: { mode: 'upi' }, pack: {} as never,
    lines: [{ item_id: 'i', name: 'Onion', modifiers: [], unit: 'kg', quantity: 0.335, unit_price_paise: 3000, tax_rate_percent: 5, line_total_paise: 1005 }],
  })));
  assert.deepEqual(body.lines[0], {
    item_id: 'i', name: 'Onion', modifiers: [], unit: 'kg', quantity: '0.335', unit_price: '30.00', tax_rate: '5', line_total: '10.05',
  });
  assert.deepEqual(body.payments, [{ payment_mode: 'upi', amount: '10.55' }]);
  assert.equal(body.grand_total, '10.55');
});
