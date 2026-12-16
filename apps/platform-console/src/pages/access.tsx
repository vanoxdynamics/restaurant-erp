import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import {
  canSetTerm, currentEnd, days, describeAccess, endOfDay, explainAccess, explainRefusal, factsOf, factsWhenEnabled, graceDays, isStale,
  MAX_GRACE_DAYS, previewTerm, renewsFree, type TermPreview,
} from '../access';
import { api, isApproval, newKey, type OrgDetail, type TermBody } from '../api';
import { useCan } from '../auth';
import { date, relativeDays } from '../format';
import { Field, ReasonDialog, Segmented, useToast } from '../ui';

export type AccessDialog = 'suspend' | 'reinstate' | 'term' | 'open-ended';

export const PENDING_TOAST = 'Sent for approval: nothing changes until a second super admin approves it';

/** Reload everything a change to one business can affect. */
export function useRefresh(id: string) {
  const qc = useQueryClient();
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: ['organization', id] }),
    qc.invalidateQueries({ queryKey: ['organizations'] }),
    qc.invalidateQueries({ queryKey: ['dashboard'] }),
    qc.invalidateQueries({ queryKey: ['approvals'] }),
    qc.invalidateQueries({ queryKey: ['security-summary'] }),
  ]);
}

// ------------------------------------------------------------------------------------------------ card

export function AccessCard({ org, onOpen }: { org: OrgDetail; onOpen: (dialog: AccessDialog) => void }) {
  const can = useCan();
  const state = describeAccess(factsOf(org));
  const later = factsWhenEnabled(org);
  const settable = canSetTerm(org);
  const removable = settable && org.subscription!.status !== 'trialing' && org.subscription!.current_period_end !== null;
  return (
    <section className={`card access ${state.tone}`} aria-labelledby="access-title">
      <div className="card-head">
        <h2 id="access-title">Access</h2>
        <span className="actions">
          {can.superAdmin && removable && <button className="btn small ghost" onClick={() => onOpen('open-ended')}>Remove end date…</button>}
          {can.manageBilling && settable && <button className="btn small" onClick={() => onOpen('term')}>Set duration…</button>}
          {can.manageBilling && state.kind === 'suspended' && <button className="btn small primary" onClick={() => onOpen('reinstate')}>Enable access…</button>}
          {can.manageBilling && state.kind !== 'suspended' && state.kind !== 'cancelled' && (
            <button className="btn small danger" onClick={() => onOpen('suspend')}>Disable access…</button>
          )}
        </span>
      </div>
      <p className="access-state" role="status">{state.headline}</p>
      <p className="muted access-detail">{explainAccess(org, state)}</p>
      {state.kind === 'suspended' && later && <p className="muted access-detail">If enabled now: <strong>{describeAccess(later).headline}</strong>.</p>}
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ disable / enable

export function SwitchDialog({ org, kind, onClose, onSetDuration }: { org: OrgDetail; kind: 'suspend' | 'reinstate'; onClose: () => void; onSetDuration: () => void }) {
  const toast = useToast();
  const refresh = useRefresh(org.id);
  const run = useMutation({
    mutationFn: (reason: string) => (kind === 'suspend' ? api.suspend(org.id, reason) : api.reinstate(org.id, reason)),
    onSuccess: async (now) => {
      await refresh();
      const ended = kind === 'reinstate' && now.access !== 'full';
      toast(kind === 'suspend' ? `Access disabled for ${org.name}` : ended ? `${org.name} is enabled, but: ${describeAccess(factsOf(now)).headline}` : `Access enabled for ${org.name}`, ended);
      onClose();
    },
  });
  if (kind === 'suspend') {
    return (
      <ReasonDialog title={`Disable access for ${org.name}?`} danger confirm="Disable now" busy={run.isPending} error={run.error} onClose={onClose} onSubmit={(r) => run.mutate(r)}
        lead="Every staff session is revoked and open connections are closed right away. Nothing works until you enable access again. A device that is offline can keep selling until it reconnects or its offline lease runs out (24 hours by default, at most 72)." />
    );
  }
  const later = factsWhenEnabled(org);
  const then = later && describeAccess(later);
  return (
    <ReasonDialog title={`Enable access for ${org.name}?`} confirm="Enable access" busy={run.isPending} error={run.error} onClose={onClose} onSubmit={(r) => run.mutate(r)}
      lead="Staff can sign in again. They will need to log in, because their sessions were revoked.">
      {then?.kind === 'ended' && (
        <div className="alert warn" role="alert">
          <strong>{then.headline}.</strong>{' '}
          {later!.access === 'blocked' ? 'Enabling access does not unlock it: the business stays locked' : 'Enabling access only makes its data readable: it stays read-only'}
          {canSetTerm(org) ? ' until a new end date is set.' : org.subscription ? ' until you start a paid period, which you can do once access is enabled.' : ', because it has no subscription.'}
          {canSetTerm(org) && <p style={{ margin: '8px 0 0' }}><button type="button" className="btn small" onClick={onSetDuration}>Set duration…</button></p>}
        </div>
      )}
      {then?.kind === 'in_grace' && (
        <div className="alert info">
          {then.headline}. Set a new end date soon, or access ends then.{' '}
          <button type="button" className="btn small" onClick={onSetDuration}>Set duration…</button>
        </div>
      )}
    </ReasonDialog>
  );
}

// ------------------------------------------------------------------------------------------------ set duration

type Length = '1' | '3' | '6' | '12' | 'days' | 'date';
const LENGTHS: Array<{ value: Length; label: string }> = [
  { value: '1', label: '1 month' }, { value: '3', label: '3 months' }, { value: '6', label: '6 months' }, { value: '12', label: '12 months' },
  { value: 'days', label: 'Days' }, { value: 'date', label: 'End date' },
];
const whole = (v: string, min: number, max: number) => (/^\d+$/.test(v) && Number(v) >= min && Number(v) <= max ? Number(v) : null);

/** When the business's access ends: time added to the current end, or an exact day; plus its grace and auto-renew. */
export function SetDurationDialog({ org, onClose }: { org: OrgDetail; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefresh(org.id);
  const sub = org.subscription!;
  const trial = sub.status === 'trialing';
  const [length, setLength] = useState<Length>('1');
  const [count, setCount] = useState('30');
  const [day, setDay] = useState('');
  // Untouched (null) follows the business's current setting, also when it is reloaded under the open dialog.
  const [ownGrace, setOwnGrace] = useState<boolean | null>(null);
  const [graceText, setGraceText] = useState<string | null>(null);
  const [autoRenew, setAutoRenew] = useState(false);
  const sent = useRef({ body: '', key: '' });

  const hasOwnGrace = ownGrace ?? sub.grace_days !== null;
  const graceInput = graceText ?? String(graceDays(org));
  const grace = hasOwnGrace ? whole(graceInput, 0, MAX_GRACE_DAYS) : null;
  const graceValid = trial || !hasOwnGrace || grace !== null;

  const addDays = whole(count, 1, 1825);
  const to = length === 'date' ? (day ? { ends_at: endOfDay(day) } : null)
    : length === 'days' ? (addDays ? { add: { unit: 'days' as const, count: addDays } } : null)
      : { add: { unit: 'months' as const, count: Number(length) } };
  const preview = to && graceValid ? previewTerm(sub, to, grace, org.default_grace_days) : null;
  const free = renewsFree(sub);
  const current = currentEnd(sub);

  const run = useMutation({
    mutationFn: (reason: string) => {
      const body: TermBody = { ...to!, ...(trial ? {} : { grace_days: grace }), auto_renew: autoRenew && !free, reason, version: sub.version };
      // The same request keeps its key, so a retry after a lost answer is replayed; any edit is a new request.
      const json = JSON.stringify(body);
      if (sent.current.body !== json) sent.current = { body: json, key: newKey() };
      return api.setTerm(org.id, body, sent.current.key);
    },
    onSuccess: async (r) => {
      await refresh();
      if (isApproval(r)) toast(PENDING_TOAST);
      else toast(`New end: ${date(r.subscription?.current_period_end)}${r.status === 'suspended' ? '. Access is still disabled' : ''}`);
      onClose();
    },
    onError: (e) => { if (isStale(e)) void refresh(); },
  });

  return (
    <ReasonDialog title="Set duration" wide confirm={preview?.shortening ? 'Shorten access' : 'Set duration'} danger={preview?.shortening}
      busy={run.isPending} disabled={!preview || preview.outOfRange} error={explainRefusal(run.error)} onClose={onClose} onSubmit={(r) => run.mutate(r)}
      lead={<>
        {current ? <>{trial ? 'The trial' : 'The period'} {current < new Date() ? 'ended' : 'ends'} <strong>{date(current.toISOString())}</strong> ({relativeDays(current.toISOString())}).</> : 'This subscription has no end date.'}
        {org.status === 'suspended' && ' Access stays disabled until you enable it.'}
      </>}>
      <div className="field">
        <span className="label">Length</span>
        <Segmented name="Length" value={length} onChange={setLength} options={LENGTHS} />
        {length !== 'date' && <span className="hint">Added to {current && current > new Date() ? `the current end, ${date(current.toISOString())}` : 'today, from now'}.</span>}
      </div>
      {length === 'days' && (
        <Field label="Days to add" htmlFor="term-days">
          <input id="term-days" className="input" type="number" min={1} max={1825} step={1} value={count} onChange={(e) => setCount(e.target.value)} required />
        </Field>
      )}
      {length === 'date' && (
        <Field label="Last day" hint="Access runs to the end of this day, in your time zone." htmlFor="term-date">
          <input id="term-date" className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} required />
        </Field>
      )}
      {!trial && (
        <div className="row">
          <Field label="Grace after the end" htmlFor="term-grace">
            <select id="term-grace" value={hasOwnGrace ? 'own' : 'default'} onChange={(e) => setOwnGrace(e.target.value === 'own')}>
              <option value="default">Platform default ({days(org.default_grace_days)})</option>
              <option value="own">Set for this business</option>
            </select>
          </Field>
          {hasOwnGrace && (
            <Field label="Grace days" hint={`0 to ${MAX_GRACE_DAYS}. 0 ends access at the end date.`} htmlFor="term-grace-days">
              <input id="term-grace-days" className="input" type="number" min={0} max={MAX_GRACE_DAYS} step={1} value={graceInput} onChange={(e) => setGraceText(e.target.value)} required />
            </Field>
          )}
        </div>
      )}
      <div className="field">
        <label className="check">
          <input type="checkbox" checked={autoRenew && !free} disabled={free} onChange={(e) => setAutoRenew(e.target.checked)} />
          Renew automatically at the end
        </label>
        <span className="hint">
          {free ? 'Not available: this subscription is free, and free time must be added by hand.'
            : sub.auto_renew && !autoRenew ? 'It renews automatically today. Leaving this unticked switches that off.'
              : 'Issues a renewal invoice before the end. Off: access ends unless you set a new end.'}
        </span>
      </div>
      {preview && <TermPreviewPanel org={org} preview={preview} />}
    </ReasonDialog>
  );
}

function TermPreviewPanel({ org, preview: p }: { org: OrgDetail; preview: TermPreview }) {
  if (p.outOfRange) return <div className="alert error" role="status">The end must be between one hour and five years from now. To cut access right away, use Disable access.</div>;
  const sub = org.subscription!;
  const grace = sub.status === 'trialing' ? 'a trial has no grace' : sub.cancel_at_period_end ? 'no grace: cancelled at the period end' : p.graceDays === 0 ? 'no grace' : `end + ${days(p.graceDays)} of grace`;
  return (
    <div className={`alert ${p.shortening ? 'error' : 'info'}`} aria-live="polite">
      <dl className="kv preview">
        <dt>New end</dt><dd><strong>{date(p.end.toISOString(), true)}</strong></dd>
        <dt>Access ends</dt><dd><strong>{date(p.lockAt.toISOString(), true)}</strong> ({grace})</dd>
      </dl>
      {p.shortening && <ShorteningNote first={currentEnd(sub) === null} />}
    </div>
  );
}

/** Shown wherever a change takes access away earlier, so the sign-in check and a possible approval are no surprise. */
export function ShorteningNote({ first }: { first: boolean }) {
  return (
    <p style={{ margin: '8px 0 0' }}>
      <strong>{first ? 'This gives an unlimited subscription an end.' : 'This ends access earlier than today.'}</strong>{' '}
      You will be asked to confirm your password and code, and a second super admin may have to approve it first.
    </p>
  );
}

// ------------------------------------------------------------------------------------------------ remove end date

export function RemoveEndDateDialog({ org, onClose }: { org: OrgDetail; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefresh(org.id);
  const sub = org.subscription!;
  const run = useMutation({
    mutationFn: (reason: string) => api.makeOpenEnded(org.id, reason, sub.version),
    onSuccess: async (r) => { await refresh(); toast(isApproval(r) ? PENDING_TOAST : `${org.name} no longer has an end date`); onClose(); },
    onError: (e) => { if (isStale(e)) void refresh(); },
  });
  return (
    <ReasonDialog title={`Remove the end date for ${org.name}?`} danger confirm="Remove end date" busy={run.isPending} error={explainRefusal(run.error)}
      onClose={onClose} onSubmit={(r) => run.mutate(r)}
      lead={`The end on ${date(sub.current_period_end)} goes away and access never ends by itself. Auto-renew is switched off, so no renewal invoices are issued.`}>
      <div className="alert warn">You will be asked to confirm your password and code. If there is another super admin, they must approve this before it takes effect.</div>
    </ReasonDialog>
  );
}
