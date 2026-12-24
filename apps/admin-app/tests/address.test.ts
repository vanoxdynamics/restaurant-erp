import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHash, toHash, type Place } from '../src/portal/address.ts';

test('every page keeps its place through its address', () => {
  const places: Place[] = [
    { screen: 'LivePulse' }, { screen: 'FloorObserver' }, { screen: 'Tables' }, { screen: 'VoidApprovals' }, { screen: 'StaffPINs' },
    { screen: 'Settings' }, { screen: 'Profile' },
    { screen: 'Insights', insights: 'payments' }, { screen: 'MenuBuilder', catalog: 'stock' },
  ];
  for (const place of places) assert.deepEqual(fromHash(toHash(place)), place);
});

test('an unknown page is refused and an unknown part of a page opens its first part', () => {
  assert.equal(fromHash(''), null);
  assert.equal(fromHash('#/nope'), null);
  assert.deepEqual(fromHash('#/insights/nope'), { screen: 'Insights', insights: 'reports' });
  assert.deepEqual(fromHash('#/catalog'), { screen: 'MenuBuilder', catalog: 'items' });
});
