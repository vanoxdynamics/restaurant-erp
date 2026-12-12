import { describe, expect, it } from 'vitest';
import {
  addTime, canSetTerm, currentEnd, describeAccess, endOfDay, explainAccess, explainRefusal, factsOf, factsWhenEnabled, previewTerm, renewsFree, shortens,
  type AccessFacts,
} from './access';
import { ApiError, type OrgDetail, type Subscription } from './api';
import { date } from './format';

const NOW = new Date('2027-03-10T12:00:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000).toISOString();

const subscription = (over: Partial<Subscription> = {}): Subscription => ({
  id: 's1', plan_id: 'p1', plan_code: 'pro', billing_term: 'monthly', status: 'active', effective_status: 'active', price_amount: '1000.00',
  currency: 'INR', started_at: at(-60), current_period_start: at(-20), current_period_end: at(10), trial_ends_at: null, grace_until: null,
  grace_days: null, auto_renew: false, cancel_at_period_end: false, pending_billing_term: null, pending_price_amount: null,
  credit_balance: '0.00', max_branches_override: null, max_staff_override: null, version: 4, ...over,
});
const organization = (over: Partial<OrgDetail> = {}, sub: Subscription | null = subscription()) => ({
  status: 'active', access: 'full', access_ends_at: at(17), block_reason: null, when_enabled: null, default_grace_days: 7,
  suspended_at: null, suspension_reason: null, subscription: sub, ...over,
}) as OrgDetail;
const facts = (over: Partial<AccessFacts>): AccessFacts => ({
  access: 'full', access_ends_at: at(17), block_reason: null, subscription_status: 'active', current_period_end: at(10), ...over,
});
const headline = (over: Partial<AccessFacts>) => describeAccess(facts(over), NOW).headline;

describe('access in words', () => {
  it('names a running period by its end, not by the end of its grace', () => {
    expect(headline({})).toBe(`Active until ${date(at(10))}`);
    expect(headline({ subscription_status: 'trialing', access_ends_at: at(3), current_period_end: null })).toBe(`Active until ${date(at(3))}`);
  });

  it('shows the lock instant while in grace', () => {
    const state = describeAccess(facts({ current_period_end: at(-2), access_ends_at: at(5) }), NOW);
    expect([state.kind, state.headline]).toEqual(['in_grace', `In grace until ${date(at(5), true)}`]);
  });

  it('tells an ended subscription apart from a suspension', () => {
    const ended = { access: 'blocked' as const, current_period_end: at(-20), access_ends_at: at(-13) };
    expect(headline({ ...ended, block_reason: 'subscription_expired' })).toBe(`Locked: subscription ended ${date(at(-20))}`);
    // The billing sweep marks it expired; the server then no longer knows the lock instant.
    expect(headline({ ...ended, block_reason: 'subscription_expired', access_ends_at: null })).toBe(`Locked: subscription ended ${date(at(-20))}`);
    expect(headline({ ...ended, block_reason: 'trial_expired', current_period_end: null, access_ends_at: at(-1) })).toBe(`Locked: trial ended ${date(at(-1))}`);
    expect(headline({ ...ended, block_reason: 'suspended', suspended_at: at(-1), suspension_reason: 'Unpaid' })).toBe(`Suspended ${date(at(-1))} (Unpaid)`);
    expect(headline({ ...ended, block_reason: 'organization_cancelled' })).toBe('Business cancelled');
  });

  it('never shows a date for an ending that had none, and says read-only while the hard lock is off', () => {
    expect(headline({ access: 'blocked', access_ends_at: null, block_reason: 'subscription_cancelled' })).toBe('Locked: subscription cancelled');
    expect(headline({ access: 'read_only', access_ends_at: null, block_reason: 'paused' })).toBe('Read-only: subscription paused');
    expect(headline({ access: 'read_only', access_ends_at: null, current_period_end: null, block_reason: 'no_subscription' })).toBe('Read-only: no subscription on record');
  });

  it('knows an unlimited subscription', () => {
    expect(headline({ access_ends_at: null, current_period_end: null })).toBe('No end date');
  });

  it('says what enabling a suspended business gives', () => {
    const org = organization({
      status: 'suspended', access: 'blocked', access_ends_at: null, block_reason: 'suspended', suspended_at: at(-1),
      when_enabled: { access: 'blocked', access_ends_at: at(-13), block_reason: 'subscription_expired' },
    }, subscription({ current_period_end: at(-20) }));
    expect(describeAccess(factsOf(org), NOW).kind).toBe('suspended');
    expect(describeAccess(factsWhenEnabled(org)!, NOW).headline).toBe(`Locked: subscription ended ${date(at(-20))}`);
    expect(factsWhenEnabled(organization())).toBeNull();
  });

  it('explains the next step', () => {
    const explain = (org: OrgDetail) => explainAccess(org, describeAccess(factsOf(org), NOW));
    expect(explain(organization())).toContain('7 days of grace');
    expect(explain(organization({}, subscription({ cancel_at_period_end: true })))).toContain('no grace');
    const locked = { access: 'blocked' as const, block_reason: 'subscription_expired' };
    expect(explain(organization(locked, subscription({ status: 'expired', current_period_end: at(-20) })))).toContain('Set a new end date');
    expect(explain(organization({ ...locked, block_reason: 'subscription_cancelled' }, subscription({ status: 'cancelled' })))).toContain('Start a paid period');
  });

  it('offers a new end only where the server accepts one', () => {
    expect(canSetTerm(organization())).toBe(true);
    expect(canSetTerm(organization({ status: 'suspended' }))).toBe(true);
    expect(canSetTerm(organization({ status: 'cancelled' }))).toBe(false);
    expect(canSetTerm(organization({}, null))).toBe(false);
    for (const status of ['cancelled', 'paused']) expect(canSetTerm(organization({}, subscription({ status })))).toBe(false);
  });
});

describe('moving the end', () => {
  it('adds calendar months like the server: the day is clamped, never rolled over', () => {
    const add = (iso: string, count: number) => addTime(new Date(iso), { unit: 'months', count }).toISOString();
    expect(add('2027-01-31T18:29:59Z', 1)).toBe('2027-02-28T18:29:59.000Z');
    expect(add('2028-01-31T00:00:00Z', 1)).toBe('2028-02-29T00:00:00.000Z');
    expect(add('2027-08-31T00:00:00Z', 6)).toBe('2028-02-29T00:00:00.000Z');
    expect(add('2027-11-15T00:00:00Z', 12)).toBe('2028-11-15T00:00:00.000Z');
    expect(addTime(new Date('2027-01-31T00:00:00Z'), { unit: 'days', count: 1 }).toISOString()).toBe('2027-02-01T00:00:00.000Z');
  });

  it('counts from the current end, or from now once that has passed', () => {
    const add = { add: { unit: 'days' as const, count: 5 } };
    expect(previewTerm(subscription(), add, null, 7, NOW).end.toISOString()).toBe(at(15));
    expect(previewTerm(subscription({ status: 'expired', current_period_end: at(-40) }), add, null, 7, NOW).end.toISOString()).toBe(at(5));
    expect(previewTerm(subscription({ current_period_end: null }), add, null, 7, NOW).end.toISOString()).toBe(at(5));
  });

  it('puts the lock at the end plus grace, and gives a trial or a leaving customer none', () => {
    const to = { ends_at: at(30) };
    expect(previewTerm(subscription(), to, null, 7, NOW).lockAt.toISOString()).toBe(at(37));
    expect(previewTerm(subscription(), to, 0, 7, NOW).lockAt.toISOString()).toBe(at(30));
    expect(previewTerm(subscription({ status: 'trialing', trial_ends_at: at(2) }), to, 9, 7, NOW).lockAt.toISOString()).toBe(at(30));
    expect(previewTerm(subscription({ cancel_at_period_end: true }), to, null, 7, NOW).lockAt.toISOString()).toBe(at(30));
  });

  it('judges a shortening on the lock instant', () => {
    const s = (sub: Subscription, end: number, grace: number | null) => shortens(sub, new Date(at(end)), grace, 7);
    expect(s(subscription(), 9, null)).toBe(true); // earlier end
    expect(s(subscription(), 10, null)).toBe(false); // same
    expect(s(subscription(), 10, 6)).toBe(true); // same end, less grace
    expect(s(subscription(), 5, 12)).toBe(false); // earlier end, made up by grace
    expect(s(subscription({ grace_days: 30 }), 12, null)).toBe(true); // back to the platform default
    expect(s(subscription({ grace_until: at(40) }), 30, null)).toBe(true); // a one-off grace ran longer
    expect(s(subscription({ current_period_end: null }), 900, null)).toBe(true); // a first end
    expect(s(subscription({ status: 'trialing', trial_ends_at: at(5), current_period_end: at(5) }), 4, 60)).toBe(true); // grace does not count on a trial
  });

  it('refuses ends the server would refuse', () => {
    const out = (ends_at: string) => previewTerm(subscription(), { ends_at }, null, 7, NOW).outOfRange;
    expect(out(at(-1))).toBe(true);
    expect(out(new Date(NOW.getTime() + 59 * 60_000).toISOString())).toBe(true);
    expect(out(new Date(NOW.getTime() + 61 * 60_000).toISOString())).toBe(false);
    expect(out('2032-03-10T11:59:59Z')).toBe(false);
    expect(out('2032-03-10T12:00:01Z')).toBe(true);
  });

  it('sends a picked day as its last second, with a time zone', () => {
    expect(endOfDay('2027-06-30')).toMatch(/Z$/);
    const local = new Date(endOfDay('2027-06-30'));
    expect([local.getMonth(), local.getDate(), local.getHours(), local.getMinutes(), local.getSeconds()]).toEqual([5, 30, 23, 59, 59]);
  });

  it('reads the end of a trial from the trial', () => {
    expect(currentEnd(subscription({ status: 'trialing', trial_ends_at: at(3), current_period_end: at(9) }))?.toISOString()).toBe(at(3));
    expect(currentEnd(subscription({ current_period_end: null }))).toBeNull();
  });

  it('knows which subscriptions would renew for free', () => {
    expect(renewsFree(subscription())).toBe(false);
    expect(renewsFree(subscription({ price_amount: '0.00' }))).toBe(true);
    expect(renewsFree(subscription({ price_amount: '0.00', pending_billing_term: 'yearly', pending_price_amount: '10.00' }))).toBe(false);
    expect(renewsFree(subscription({ pending_billing_term: 'yearly', pending_price_amount: '0.00' }))).toBe(true);
  });
});

describe('refusals', () => {
  it('turns the codes of a subscription change into next steps', () => {
    for (const code of ['stale_version', 'use_activate', 'org_cancelled', 'term_out_of_range', 'free_cannot_auto_renew']) {
      const e = explainRefusal(new ApiError(409, code, 'server text')) as ApiError;
      expect(e.code).toBe(code);
      expect(e.message).not.toBe('server text');
    }
    expect((explainRefusal(new ApiError(409, 'renewal_invoice_partially_paid', 'x', { invoice: 'INV-7' })) as ApiError).message).toContain('INV-7');
    const other = new ApiError(500, 'http_error', 'Bad Gateway');
    expect(explainRefusal(other)).toBe(other);
    expect(explainRefusal(null)).toBeNull();
  });
});
