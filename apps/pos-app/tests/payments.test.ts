import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qrRuns } from '../src/retailkit/qrRuns.ts';
import { reversalWay } from '../src/retailkit/reversal.ts';

const paid = { status: 'success', provider: 'pinelabs', terminal: { InvoiceNumber: '12' } };

test('a payment charged on this terminal is voided here; one charged through the cloud is recorded after voiding it', () => {
  assert.equal(reversalWay(paid, true, true), 'terminal');
  assert.equal(reversalWay(paid, false, true), 'record');
  assert.equal(reversalWay({ ...paid, terminal: { cloud: {} } }, true, true), 'record');
});

test('cash, hand-keyed, unapproved and closed-sale payments are not reversible', () => {
  assert.equal(reversalWay({ ...paid, provider: 'manual' }, true, true), null);
  assert.equal(reversalWay({ ...paid, status: 'pending' }, true, true), null);
  assert.equal(reversalWay({ ...paid, status: 'reversed' }, false, true), null);
  assert.equal(reversalWay(paid, true, false), null);
});

test('a QR row becomes runs that add up to the row', () => {
  assert.deepEqual(qrRuns('0011101'), [
    { dark: false, length: 2 }, { dark: true, length: 3 }, { dark: false, length: 1 }, { dark: true, length: 1 },
  ]);
  assert.equal(qrRuns('0110010').reduce((n, r) => n + r.length, 0), 7);
});
