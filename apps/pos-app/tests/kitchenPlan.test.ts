import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kitchenOffMessage, kitchenPlanOf, sendLabel } from '../src/kitchenPlan.ts';

test('each kitchen mode turns on its own workflow', () => {
  const none = kitchenPlanOf('none', true);
  assert.deepEqual([none.kots, none.slip, none.screen], [false, false, false]);
  const print = kitchenPlanOf('print', true);
  assert.deepEqual([print.kots, print.slip, print.screen], [true, true, false]);
  const screen = kitchenPlanOf('screen', true);
  assert.deepEqual([screen.kots, screen.slip, screen.screen], [true, false, true]);
});

test('until the plan loads the app assumes the kitchen display, the strictest mode', () => {
  const plan = kitchenPlanOf(undefined, true);
  assert.equal(plan.loaded, false);
  assert.equal(plan.mode, 'screen');
  assert.equal(plan.canBill('WAITER'), false);
  assert.equal(kitchenPlanOf('none', true).loaded, true);
});

test('billing roles always bill; waiters only at the counter and only without the kitchen display', () => {
  for (const mode of ['none', 'print', 'screen'] as const) {
    for (const role of ['OWNER', 'MANAGER', 'CASHIER']) assert.equal(kitchenPlanOf(mode, true).canBill(role), true, `${mode} ${role}`);
    assert.equal(kitchenPlanOf(mode, true).canBill('KITCHEN'), false);
    assert.equal(kitchenPlanOf(mode, true).canBill('CAPTAIN'), false);
    assert.equal(kitchenPlanOf(mode, false).canBill('WAITER'), false, `a phone never bills (${mode})`);
  }
  assert.equal(kitchenPlanOf('print', true).canBill('WAITER'), true);
  assert.equal(kitchenPlanOf('none', true).canBill('WAITER'), true); // the server's rule: no kitchen display, waiters take payment
  assert.equal(kitchenPlanOf('screen', true).canBill('WAITER'), false);
  assert.equal(kitchenPlanOf('print', true).canBill(undefined), false);
});

test('the send button says what will happen', () => {
  assert.equal(sendLabel(kitchenPlanOf('none', true), true), 'Save order');
  assert.equal(sendLabel(kitchenPlanOf('print', true), true), 'Send KOT');
  assert.equal(sendLabel(kitchenPlanOf('print', false), false), 'Print KOT');
  assert.equal(sendLabel(kitchenPlanOf('screen', false), false), 'Send to kitchen');
});

test('kitchen staff are told why there is no kitchen screen', () => {
  assert.match(kitchenOffMessage('none'), /does not send orders to the kitchen/);
  assert.match(kitchenOffMessage('print'), /printed at the counter/);
});
