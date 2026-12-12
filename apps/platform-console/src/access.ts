/**
 * Subscriber access in words, and the arithmetic behind the Set duration preview.
 *
 * The server decides everything; this only explains its answer and predicts what a change will do. `previewTerm` and `shortens`
 * mirror `resolve_term` and `shortens_access` in services/api-fastapi/app/modules/platform/org_service.py.
 */
import { ApiError, type AccessLevel, type OrgDetail, type OrgSummary, type Subscription, type TermAdd } from './api';
import { date } from './format';

const DAY = 86_400_000;
const HOUR = 3_600_000;
export const MAX_GRACE_DAYS = 60;

export const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

// ------------------------------------------------------------------------------------------------ state in words

/** What both the subscriber page and the list know about a business's access. */
export interface AccessFacts {
  access: AccessLevel;
  access_ends_at: string | null;
  block_reason: string | null;
  subscription_status: string | null;
  current_period_end: string | null;
  suspended_at?: string | null;
  suspension_reason?: string | null;
}

export interface AccessState {
  kind: 'active' | 'no_end_date' | 'in_grace' | 'ended' | 'suspended' | 'cancelled';
  tone: 'good' | 'info' | 'warn' | 'bad';
  /** One or two words, for lists. */
  badge: string;
  headline: string;
}

const ENDED: Record<string, string> = {
  subscription_expired: 'subscription ended',
  trial_expired: 'trial ended',
  subscription_cancelled: 'subscription cancelled',
  paused: 'subscription paused',
  no_subscription: 'no subscription on record',
};

export function describeAccess(f: AccessFacts, now = new Date()): AccessState {
  if (f.block_reason === 'suspended') {
    const when = f.suspended_at ? ` ${date(f.suspended_at)}` : '';
    const why = f.suspension_reason ? ` (${f.suspension_reason})` : '';
    return { kind: 'suspended', tone: 'bad', badge: 'Suspended', headline: `Suspended${when}${why}` };
  }
  if (f.block_reason === 'organization_cancelled') return { kind: 'cancelled', tone: 'bad', badge: 'Cancelled', headline: 'Business cancelled' };
  if (f.access !== 'full') {
    // Until the platform's hard lock is on, an ended subscription leaves the business read-only instead of locked.
    const word = f.access === 'blocked' ? 'Locked' : 'Read-only';
    const ended = f.block_reason === 'trial_expired' ? f.access_ends_at ?? f.current_period_end : f.current_period_end;
    const dated = (f.block_reason === 'subscription_expired' || f.block_reason === 'trial_expired') && ended !== null;
    return {
      kind: 'ended', tone: f.access === 'blocked' ? 'bad' : 'warn', badge: word,
      headline: `${word}: ${ENDED[f.block_reason ?? ''] ?? 'subscription not active'}${dated ? ` ${date(ended)}` : ''}`,
    };
  }
  if (f.access_ends_at === null) return { kind: 'no_end_date', tone: 'info', badge: 'No end date', headline: 'No end date' };
  const trial = f.subscription_status === 'trialing';
  const end = trial ? f.access_ends_at : f.current_period_end ?? f.access_ends_at;
  if (!trial && new Date(end) < now) {
    return { kind: 'in_grace', tone: 'warn', badge: 'In grace', headline: `In grace until ${date(f.access_ends_at, true)}` };
  }
  return { kind: 'active', tone: 'good', badge: 'Active', headline: `Active until ${date(end)}` };
}

export const factsOf = (org: OrgDetail): AccessFacts => ({
  access: org.access, access_ends_at: org.access_ends_at, block_reason: org.block_reason,
  subscription_status: org.subscription?.status ?? null, current_period_end: org.subscription?.current_period_end ?? null,
  suspended_at: org.suspended_at, suspension_reason: org.suspension_reason,
});

export const factsOfRow = (o: OrgSummary): AccessFacts => o;

/** What enabling a switched-off business would give it; null while it is not switched off. */
export const factsWhenEnabled = (org: OrgDetail): AccessFacts | null => (org.when_enabled ? { ...factsOf(org), ...org.when_enabled } : null);

/** One sentence under the headline: what happens next, or how to bring the business back. */
export function explainAccess(org: OrgDetail, state: AccessState): string {
  const sub = org.subscription;
  if (state.kind === 'suspended') return 'All sessions were revoked and nothing works until access is enabled again.';
  if (state.kind === 'cancelled') return 'This business is closed. Nobody can sign in.';
  if (state.kind === 'no_end_date') return 'Access never ends by itself.';
  const lock = date(org.access_ends_at, true);
  if (state.kind === 'in_grace') return `The period ended ${date(sub?.current_period_end)}. Everything still works until the grace runs out.`;
  if (state.kind === 'active') {
    if (sub?.status === 'trialing') return `Trial. A trial has no grace, so full access ends ${lock}.`;
    if (sub?.cancel_at_period_end) return `The subscription is cancelled at the period end, so there is no grace: full access ends ${lock}.`;
    const grace = sub?.grace_until ? 'one-off grace' : `${days(graceDays(org))} of grace`;
    return `With ${grace}, full access ends ${lock}.`;
  }
  const effect = org.access === 'blocked' ? 'Nobody can sign in.' : 'Staff can read data but not change it. Once the platform hard lock is switched on, nobody will be able to sign in.';
  if (!sub) return effect;
  return `${effect} ${canSetTerm(org) ? 'Set a new end date to restore access.' : 'Start a paid period to restore access.'}`;
}

/** The business's own grace, or the platform's. */
export const graceDays = (org: OrgDetail): number => org.subscription?.grace_days ?? org.default_grace_days;

/** A cancelled or paused subscription is restarted with "Start paid period", which keeps an invoice trail. */
export const canSetTerm = (org: OrgDetail): boolean =>
  org.status !== 'cancelled' && !!org.subscription && !['cancelled', 'paused'].includes(org.subscription.status);

// ------------------------------------------------------------------------------------------------ moving the end

type TermSubscription = Pick<Subscription, 'status' | 'current_period_end' | 'trial_ends_at' | 'grace_until' | 'grace_days' | 'cancel_at_period_end'>;

/** Add days or calendar months in UTC, like the server: 31 Jan + 1 month is 28 (or 29) Feb, never March. */
export function addTime(from: Date, { unit, count }: TermAdd): Date {
  if (unit === 'days') return new Date(from.getTime() + count * DAY);
  const to = new Date(from);
  to.setUTCDate(1);
  to.setUTCMonth(to.getUTCMonth() + count);
  const lastDay = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() + 1, 0)).getUTCDate();
  to.setUTCDate(Math.min(from.getUTCDate(), lastDay));
  return to;
}

/** When the paid (or trial) time ends now; null when it never does. */
export function currentEnd(sub: TermSubscription): Date | null {
  const end = sub.status === 'trialing' ? sub.trial_ends_at ?? sub.current_period_end : sub.current_period_end;
  return end ? new Date(end) : null;
}

/**
 * Whether ending at `newEnd` with `newGrace` days (null: platform default) takes access away earlier than today: an earlier lock
 * instant, or a first end for a subscription that had none. The server then wants a fresh sign-in check and maybe an approval.
 */
export function shortens(sub: TermSubscription, newEnd: Date, newGrace: number | null, defaultGrace: number): boolean {
  const old = currentEnd(sub);
  if (!old) return true;
  if (sub.status === 'trialing') return newEnd < old;
  const oldLock = sub.grace_until ? new Date(sub.grace_until) : new Date(old.getTime() + (sub.grace_days ?? defaultGrace) * DAY);
  return newEnd.getTime() + (newGrace ?? defaultGrace) * DAY < oldLock.getTime();
}

export interface TermPreview {
  end: Date;
  /** The instant full access ends: the end plus grace. A trial, and a subscription cancelled at its period end, have none. */
  lockAt: Date;
  graceDays: number;
  shortening: boolean;
  outOfRange: boolean;
}

export function previewTerm(sub: TermSubscription, to: { ends_at: string } | { add: TermAdd }, grace: number | null, defaultGrace: number, now = new Date()): TermPreview {
  const old = currentEnd(sub);
  const base = old && old > now ? old : now;
  const end = 'ends_at' in to ? new Date(to.ends_at) : addTime(base, to.add);
  const applied = sub.status === 'trialing' || sub.cancel_at_period_end ? 0 : grace ?? defaultGrace;
  return {
    end, graceDays: applied, lockAt: new Date(end.getTime() + applied * DAY),
    shortening: shortens(sub, end, grace, defaultGrace),
    outOfRange: end.getTime() < now.getTime() + HOUR || end > addTime(now, { unit: 'months', count: 60 }),
  };
}

/** The last second of a picked day (yyyy-mm-dd) in the operator's time zone, as an ISO instant. */
export const endOfDay = (day: string): string => new Date(`${day}T23:59:59`).toISOString();

/** The server refuses auto-renew when the next period would cost nothing: free time must never add itself. */
export const renewsFree = (sub: Pick<Subscription, 'price_amount' | 'pending_billing_term' | 'pending_price_amount'>): boolean =>
  Number(sub.pending_billing_term ? sub.pending_price_amount ?? sub.price_amount : sub.price_amount) <= 0;

// ------------------------------------------------------------------------------------------------ refusals

const REFUSALS: Record<string, string> = {
  stale_version: 'Someone else changed this subscription while you had it open. The latest version is loaded now: check the preview and submit again.',
  use_activate: 'This subscription is cancelled or paused. Use "Start paid period" to restart it, so there is an invoice for it.',
  org_cancelled: 'This business is cancelled, so its subscription can no longer be changed.',
  term_out_of_range: 'The end must be between one hour and five years from now. To cut access right away, use Disable access.',
  free_cannot_auto_renew: 'A free subscription cannot renew itself. Switch auto-renew off and set a new end date when it is due.',
  trialing: 'A trial cannot be made open-ended. Start a paid period first.',
  already_open_ended: 'This subscription already has no end date.',
};

/** The refusal of a subscription change in the operator's terms; anything unknown passes through unchanged. */
export function explainRefusal(error: unknown): unknown {
  if (!(error instanceof ApiError)) return error;
  let message = REFUSALS[error.code];
  if (error.code === 'renewal_invoice_partially_paid') {
    const invoice = error.details.invoice ? ` ${String(error.details.invoice)}` : '';
    message = `The open renewal invoice${invoice} is partly paid. Record the rest of the payment or void the invoice, then change the end date.`;
  }
  return message ? new ApiError(error.status, error.code, message, error.details) : error;
}

export const isStale = (error: unknown) => error instanceof ApiError && error.code === 'stale_version';
