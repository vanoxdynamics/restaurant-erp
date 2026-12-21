import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { currentEnd, days, describeAccess, explainRefusal, factsOf, graceDays, isStale, shortens } from '../access';
import { api, isApproval, newKey, type BillingTerm, type ChangePreview, type Effective, type KitchenMode, type ModuleState, type OrgDetail, type Plan, type SettingKey } from '../api';
import { useCan } from '../auth';
import { date, label, localToIso, money, relativeDays } from '../format';
import { AccessCard, PENDING_TOAST, RemoveEndDateDialog, SetDurationDialog, ShorteningNote, SwitchDialog, useRefresh, type AccessDialog } from './access';
import { InvoiceTable } from './invoices';
import { hasKitchen, KITCHEN_MODES, kitchenModeLabel, kitchenSwitchNote } from '../kitchen';
import { Icon } from '../icons';
import { Badge, CopyButton, ErrorBox, Field, Loading, Modal, PageHead, ReasonDialog, Segmented, Switch, useToast } from '../ui';
import { usernameProblem } from '../username';

type Dialog = null | AccessDialog | 'cancel' | 'activate' | 'change' | 'impersonate' | 'ownerPassword' | 'profile' | 'business'
  | { module: ModuleState; enable: boolean } | { kitchen: KitchenMode };

export function SubscriberDetailPage() {
  const { id = '' } = useParams();
  const can = useCan();
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = useCallback(() => setDialog(null), []); // stable, so a background reload does not move the focus in an open dialog
  const { data: org, error, isLoading } = useQuery({ queryKey: ['organization', id], queryFn: () => api.organization(id) });
  const categories = useQuery({ queryKey: ['business-categories'], queryFn: api.businessCategories, staleTime: Infinity });
  if (isLoading) return <Loading />;
  if (error || !org) return <><Link to="/subscribers">← Subscribers</Link><ErrorBox error={error} /></>;

  const sub = org.subscription;
  const suspended = org.status === 'suspended';
  const canActivate = !!sub && (sub.status === 'trialing' || sub.status === 'expired' || sub.status === 'cancelled' || sub.status === 'paused');

  return (
    <>
      <p style={{ margin: '0 0 10px' }}><Link className="back" to="/subscribers"><Icon.back />Subscribers</Link></p>
      <PageHead title={org.name} sub={<span className="actions"><code>{org.slug}</code><Badge value={org.status} /></span>}>
        {can.manageBilling && !suspended && canActivate && <button className="btn primary" onClick={() => setDialog('activate')}>Start paid period</button>}
        {can.impersonate && <button className="btn" onClick={() => setDialog('impersonate')}>View as owner</button>}
        {can.impersonate && <button className="btn" onClick={() => setDialog('ownerPassword')}>Reset owner password</button>}
      </PageHead>

      <AccessCard org={org} onOpen={setDialog} />

      <div className="grid cols-2" style={{ margin: '16px 0' }}>
        <section className="card">
          <div className="card-head">
            <h2>Business</h2>
            {can.manageBilling && <button className="btn small" onClick={() => setDialog('profile')}>Edit</button>}
          </div>
          <dl className="kv">
            <dt>Type</dt>
            <dd>
              <strong>{categories.data?.categories.find((c) => c.key === org.category)?.name ?? label(org.category)}</strong>
              {can.manageBilling && <> <button className="btn small ghost" onClick={() => setDialog('business')}>Change…</button></>}
              <div className="muted">
                {OWN_MODULE.includes(org.category) ? 'Runs its own shop module' : <>
                  {[...(org.has_kitchen ? [kitchenModeLabel(org.kitchen_mode)] : []),
                    ...(Object.keys(org.settings) as SettingKey[]).filter((k) => org.settings[k] && !(org.has_kitchen && k === 'kitchen_tickets'))
                      .map((k) => categories.data?.setting_labels[k] ?? label(k))].join(' · ') || 'Basic billing only'}
                  {Object.keys(org.settings_overrides).length > 0 && ' (customised)'}
                </>}
              </div>
            </dd>
            <dt>Owner login</dt>
            <dd>
              {org.owners?.length ? org.owners.map((o) => (
                <div key={o.staff_id}>
                  <code>{o.username}</code> <span className="muted">{o.full_name}{o.is_active ? '' : ' (inactive)'}</span>
                  {usernameProblem(o.username) && <div className="field-error">Can't sign in to the admin app with this username. Ask engineering to rename it.</div>}
                </div>
              )) : '—'}
              <div className="muted">Signs in to the admin app with this username, not an email.</div>
            </dd>
            <dt>Legal name</dt><dd>{org.legal_name ?? '—'}</dd>
            <dt>Billing email</dt><dd>{org.billing_email ?? '—'}</dd>
            <dt>Country</dt><dd>{org.country ?? '—'}</dd>
            <dt>Customer since</dt><dd>{date(org.created_at)}</dd>
            <dt>Branches</dt><dd>{org.branches}{sub && effectiveLimit(sub.max_branches_override) ? ` of ${sub.max_branches_override}` : ''}</dd>
            <dt>Active staff</dt><dd>{org.active_staff}{sub && effectiveLimit(sub.max_staff_override) ? ` of ${sub.max_staff_override}` : ''}</dd>
          </dl>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Subscription</h2>
            <span className="actions">
              {can.manageBilling && sub && <button className="btn small" onClick={() => setDialog('change')}>Change plan / term</button>}
            </span>
          </div>
          {!sub ? <div className="empty">No subscription on record.</div> : (
            <dl className="kv">
              <dt>Plan</dt><dd>{sub.plan_code}</dd>
              <dt>Billing term</dt><dd><strong>{label(sub.billing_term)}</strong> · {money(sub.price_amount, sub.currency)} / {sub.billing_term === 'monthly' ? 'month' : 'year'}</dd>
              <dt>Status</dt><dd><Badge value={sub.effective_status ?? sub.status} />{sub.cancel_at_period_end && <> <Badge value="cancels at period end" tone="warn" /></>}</dd>
              <dt>Current period</dt><dd>{date(sub.current_period_start)} → {date(sub.current_period_end)} <span className="muted">{relativeDays(sub.current_period_end)}</span></dd>
              {sub.trial_ends_at && <><dt>Trial ends</dt><dd>{date(sub.trial_ends_at)} <span className="muted">{relativeDays(sub.trial_ends_at)}</span></dd></>}
              {sub.status !== 'trialing' && <><dt>Grace</dt><dd>{days(graceDays(org))}{sub.grace_days === null && <span className="muted"> (platform default)</span>}</dd></>}
              <dt>Auto-renew</dt><dd>{sub.auto_renew ? 'On' : 'Off'}</dd>
              {Number(sub.credit_balance) > 0 && <><dt>Account credit</dt><dd>{money(sub.credit_balance, sub.currency)} <span className="muted">applied to the next invoice</span></dd></>}
              {sub.pending_billing_term && (
                <><dt>Scheduled</dt><dd>Switches to <strong>{label(sub.pending_billing_term)}</strong> at {money(sub.pending_price_amount, sub.currency)} on renewal</dd></>
              )}
            </dl>
          )}
          {can.manageBilling && sub && !suspended && sub.status !== 'cancelled' && (
            <p style={{ marginBottom: 0 }}><button className="btn small ghost" onClick={() => setDialog('cancel')}>Cancel subscription…</button></p>
          )}
        </section>
      </div>

      {org.has_kitchen && <KitchenCard org={org} canEdit={can.manageBilling} onChoose={(mode) => setDialog({ kitchen: mode })} />}

      <ModulesCard org={org} blocked={org.access === 'blocked' ? describeAccess(factsOf(org)).badge : null} canEdit={can.manageBilling} onToggle={(m, enable) => setDialog({ module: m, enable })} />

      <InvoicesCard org={org} canIssue={can.manageBilling && !!sub?.current_period_end && sub.status !== 'trialing'} />

      <section className="card">
        <div className="card-head"><h2>History</h2></div>
        {org.recent_events.length === 0 ? <div className="empty">Nothing yet.</div> : (
          <ul className="timeline">
            {org.recent_events.map((e, i) => (
              <li key={i}>
                <span className="muted nowrap">{date(e.at, true)}</span>
                <span><strong>{label(e.type)}</strong>{describeEvent(e.data) && <span className="muted"> — {describeEvent(e.data)}</span>}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {(dialog === 'suspend' || dialog === 'reinstate') && <SwitchDialog org={org} kind={dialog} onClose={close} onSetDuration={() => setDialog('term')} />}
      {dialog === 'term' && sub && <SetDurationDialog org={org} onClose={close} />}
      {dialog === 'open-ended' && sub && <RemoveEndDateDialog org={org} onClose={close} />}
      {dialog === 'cancel' && <CancelDialog org={org} onClose={close} />}
      {dialog === 'activate' && <ActivateDialog org={org} onClose={close} />}
      {dialog === 'change' && sub && <ChangeDialog org={org} onClose={close} />}
      {dialog === 'impersonate' && <ImpersonateDialog org={org} onClose={close} />}
      {dialog === 'ownerPassword' && <OwnerPasswordDialog org={org} onClose={close} />}
      {dialog === 'profile' && <ProfileDialog org={org} onClose={close} />}
      {dialog === 'business' && categories.data && <BusinessDialog org={org} catalog={categories.data} onClose={close} />}
      {dialog && typeof dialog === 'object' && 'module' in dialog && <ModuleDialog org={org} module={dialog.module} enable={dialog.enable} onClose={close} />}
      {dialog && typeof dialog === 'object' && 'kitchen' in dialog && <KitchenModeDialog org={org} mode={dialog.kitchen} onClose={close} />}
    </>
  );
}

function InvoicesCard({ org, canIssue }: { org: OrgDetail; canIssue: boolean }) {
  const toast = useToast();
  const refresh = useRefresh(org.id);
  const qc = useQueryClient();
  const invoices = useQuery({ queryKey: ['invoices', 'org', org.id], queryFn: () => api.orgInvoices(org.id) });
  const issue = useMutation({
    mutationFn: () => api.issueRenewal(org.id),
    onSuccess: async (inv) => { await refresh(); await qc.invalidateQueries({ queryKey: ['invoices'] }); toast(`Renewal invoice ${inv.number} ready`); },
    onError: (e) => toast((e as Error).message, true),
  });
  return (
    <section className="card">
      <div className="card-head">
        <h2>Invoices</h2>
        {canIssue && <button className="btn small" disabled={issue.isPending} onClick={() => issue.mutate()}>Issue renewal invoice</button>}
      </div>
      <ErrorBox error={invoices.error} />
      {invoices.isLoading ? <Loading /> : <InvoiceTable invoices={invoices.data ?? []} />}
    </section>
  );
}

const effectiveLimit = (v: number | null) => v !== null;

function describeEvent(d: Record<string, unknown>): string {
  const parts: string[] = [];
  if (d.reason) parts.push(String(d.reason));
  if (d.module) parts.push(`${d.module}: ${d.enabled ? 'on' : 'off'}`);
  if (typeof d.to === 'string' && /^\d{4}-\d\d-\d\dT/.test(d.to)) parts.push(`→ ${date(d.to)}`);
  else if (d.to && typeof d.to === 'string' && d.to.length < 20) parts.push(`→ ${d.to}`);
  if (d.days) parts.push(`+${d.days} days`);
  if (d.amount_due) parts.push(`due ${d.amount_due}`);
  return parts.join(' · ');
}

// ------------------------------------------------------------------------------------------------ modules

const SOURCE: Record<string, { text: string; tone: string }> = {
  core: { text: 'Always on', tone: '' },
  plan: { text: 'From plan', tone: 'info' },
  override: { text: 'Forced on', tone: 'good' },
  off: { text: 'Off', tone: '' },
  platform_disabled: { text: 'Disabled platform-wide', tone: 'bad' },
  dependency_missing: { text: 'Missing a required module', tone: 'warn' },
};

function ModulesCard({ org, blocked, canEdit, onToggle }: { org: OrgDetail; blocked: string | null; canEdit: boolean; onToggle: (m: ModuleState, enable: boolean) => void }) {
  const toast = useToast();
  const refresh = useRefresh(org.id);
  const clear = useMutation({
    mutationFn: (key: string) => api.clearModule(org.id, key, 'Override removed'),
    onSuccess: async () => { await refresh(); toast('Override removed'); },
    onError: (e) => toast((e as Error).message, true),
  });
  return (
    <section className="card">
      <div className="card-head"><h2>Modules</h2></div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Module</th><th>State</th><th>Source</th><th>Override</th><th className="right">Enabled</th></tr></thead>
          <tbody>
            {org.modules.map((m) => {
              const src = SOURCE[m.source] ?? { text: label(m.source), tone: '' };
              // A restaurant's or café's kitchen display is part of its kitchen mode, normally set in the Kitchen orders card.
              // The switch stays for a dated trial, which that card does not give.
              const viaKitchen = org.has_kitchen && m.key === 'kds';
              const locked = m.is_core || m.source === 'platform_disabled' || blocked !== null;
              return (
                <tr key={m.key}>
                  <td><strong>{m.name}</strong><div className="muted mono">{m.key}</div></td>
                  <td>{blocked ? <Badge value={blocked} tone="bad" /> : <Badge value={m.enabled ? 'enabled' : 'disabled'} tone={m.enabled ? 'good' : 'bad'} />}</td>
                  <td>{blocked ? <span className="muted">No access</span> : <Badge value={src.text} tone={src.tone} />}</td>
                  <td>
                    {m.override ? (
                      <>
                        <div>{m.override.enabled ? 'On' : 'Off'}{m.override.expires_at ? ` until ${date(m.override.expires_at)}` : ''}{!m.override.active && ' (expired)'}</div>
                        <div className="muted">{m.override.reason}</div>
                        {canEdit && <button className="btn small ghost" onClick={() => clear.mutate(m.key)} disabled={clear.isPending}>Remove</button>}
                      </>
                    ) : <span className="muted">—</span>}
                    {viaKitchen && <div className="muted">Set by Kitchen orders (KOT) above; switch it here only for a dated trial.</div>}
                  </td>
                  <td className="right">
                    <Switch label={`${m.name} enabled`} checked={m.enabled && !blocked} disabled={!canEdit || locked} onChange={(v) => onToggle(m, v)} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ModuleDialog({ org, module: m, enable, onClose }: { org: OrgDetail; module: ModuleState; enable: boolean; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefresh(org.id);
  const [expires, setExpires] = useState('');
  const run = useMutation({
    mutationFn: (reason: string) => api.setModule(org.id, m.key, { enabled: enable, reason, expires_at: localToIso(expires) }),
    onSuccess: async () => { await refresh(); toast(`${m.name} ${enable ? 'enabled' : 'disabled'}`); onClose(); },
  });
  return (
    <ReasonDialog title={`${enable ? 'Enable' : 'Disable'} ${m.name}`} danger={!enable} confirm={enable ? 'Enable module' : 'Disable module'}
      lead={`Takes effect for ${org.name} immediately${enable ? '' : ' — connected apps will lose access to it'}.`}
      busy={run.isPending} error={run.error} onSubmit={(r) => run.mutate(r)} onClose={onClose}>
      <Field label="Until (optional)" hint="Leave empty for no expiry. After this time the plan decides again." htmlFor="mod-exp">
        <input id="mod-exp" className="input" type="datetime-local" value={expires} onChange={(e) => setExpires(e.target.value)} />
      </Field>
    </ReasonDialog>
  );
}

// ------------------------------------------------------------------------------------------------ kitchen orders

/**
 * How a restaurant's or café's orders reach the kitchen: POS only (no KOT), KOTs printed at the counter, or the kitchen display.
 * One choice here sets both the KOT setting and the kitchen display module; the business's devices pick it up within a minute.
 */
function KitchenCard({ org, canEdit, onChoose }: { org: OrgDetail; canEdit: boolean; onChoose: (mode: KitchenMode) => void }) {
  const display = org.modules.find((m) => m.key === 'kds');
  const screenOff = display?.source === 'platform_disabled';
  const until = org.kitchen_mode === 'screen' && display?.override?.active && display.override.enabled ? display.override.expires_at : null;
  return (
    <section className="card" aria-labelledby="kitchen-head">
      <div className="card-head">
        <h2 id="kitchen-head">Kitchen orders (KOT)</h2>
        <Badge value={kitchenModeLabel(org.kitchen_mode)} tone="info" />
      </div>
      <p className="muted" style={{ marginTop: 0 }}>How this business sends orders to its kitchen. Its devices switch within a minute of saving.</p>
      <ul className="module-pick" role="radiogroup" aria-label="Kitchen orders">
        {KITCHEN_MODES.map((m) => {
          const current = org.kitchen_mode === m.value;
          const blocked = m.value === 'screen' && screenOff && !current;
          return (
            <li key={m.value}>
              <label>
                <input type="radio" name="kitchen-mode" value={m.value} checked={current} disabled={!canEdit || blocked}
                  onChange={() => onChoose(m.value)} />
                <span>
                  <strong>{m.label}</strong>
                  {current && <> <Badge value="current" tone="good" /></>}
                  {blocked && <> <Badge value="kitchen display off platform-wide" tone="bad" /></>}
                  <span className="muted" style={{ display: 'block' }}>{m.text}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {until && <p className="muted" style={{ marginBottom: 0 }}>The kitchen display is on until {date(until)} (module override). After that KOTs print.</p>}
    </section>
  );
}

function KitchenModeDialog({ org, mode, onClose }: { org: OrgDetail; mode: KitchenMode; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefresh(org.id);
  const run = useMutation({
    mutationFn: (reason: string) => api.setKitchenMode(org.id, mode, reason),
    onSuccess: async () => { await refresh(); toast(`Kitchen orders: ${kitchenModeLabel(mode)}`); onClose(); },
  });
  return (
    <ReasonDialog title={`Switch to ${kitchenModeLabel(mode)}`} confirm="Switch" busy={run.isPending} error={run.error}
      lead={`${org.name} is on ${kitchenModeLabel(org.kitchen_mode)}. ${kitchenSwitchNote(org.kitchen_mode, mode)}`}
      onSubmit={(r) => run.mutate(r)} onClose={onClose} />
  );
}

// ------------------------------------------------------------------------------------------------ lifecycle

function CancelDialog({ org, onClose }: { org: OrgDetail; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefresh(org.id);
  const [atEnd, setAtEnd] = useState(true);
  const end = org.subscription?.current_period_end;
  const run = useMutation({
    mutationFn: (reason: string) => api.cancel(org.id, reason, atEnd),
    onSuccess: async (r) => {
      await refresh();
      toast(isApproval(r) ? PENDING_TOAST : 'Subscription cancelled');
      onClose();
    },
  });
  return (
    <ReasonDialog title="Cancel subscription" danger confirm="Cancel subscription" busy={run.isPending} error={run.error} onClose={onClose} onSubmit={(r) => run.mutate(r)}>
      <Segmented name="When" value={atEnd ? 'end' : 'now'} onChange={(v) => setAtEnd(v === 'end')}
        options={[{ value: 'end', label: 'At period end' }, { value: 'now', label: 'Immediately' }]} />
      <p className="muted">
        {atEnd ? `Full access continues until ${date(end)}, then ends without grace. Auto-renew is switched off.` : 'Full access ends right now.'}
      </p>
    </ReasonDialog>
  );
}

function ActivateDialog({ org, onClose }: { org: OrgDetail; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefresh(org.id);
  const key = useRef(newKey());
  const sub = org.subscription!;
  const run = useMutation({
    mutationFn: (reason: string) => api.activate(org.id, reason, key.current),
    onSuccess: async (r) => { await refresh(); toast(`Paid period started. Invoice ${r.invoice_number}: ${money(r.amount_due, r.currency)} due`); onClose(); },
  });
  return (
    <ReasonDialog title="Start a paid period" confirm="Start now" busy={run.isPending} error={run.error} onClose={onClose} onSubmit={(r) => run.mutate(r)}
      lead={`Starts a ${sub.billing_term} period today at ${money(sub.price_amount, sub.currency)}. Record how the payment was received in the reason.`} />
  );
}

/**
 * Business types that run their own module (dress and hardware shops). The six workflow settings have no effect on them, so
 * they are not offered.
 */
const OWN_MODULE = ['apparel', 'hardware'];

/**
 * The business type and its workflow settings. Each setting follows the type's preset unless overridden here; changing the type
 * keeps the overrides. Devices pick the change up straight away (their entitlements are refreshed).
 */
function BusinessDialog({ org, catalog, onClose }: { org: OrgDetail; catalog: NonNullable<Awaited<ReturnType<typeof api.businessCategories>>>; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefresh(org.id);
  const [category, setCategory] = useState(org.category);
  const [overrides, setOverrides] = useState<Partial<Record<SettingKey, boolean>>>(org.settings_overrides);
  const preset = catalog.categories.find((c) => c.key === category)?.settings;
  // A restaurant's or café's KOTs are set in the Kitchen orders card, together with the kitchen display.
  const kitchenType = hasKitchen(catalog.categories.find((c) => c.key === category)?.modules);
  const keys = (Object.keys(catalog.setting_labels) as SettingKey[]).filter((k) => !(kitchenType && k === 'kitchen_tickets'));
  const run = useMutation({
    mutationFn: (reason: string) => api.updateOrganization(org.id, { category, settings: overrides, reason }),
    onSuccess: async () => { await refresh(); toast('Business type saved'); onClose(); },
  });
  const choose = (key: SettingKey, value: string) => setOverrides((o) => {
    const next = { ...o };
    if (value === 'preset') delete next[key]; else next[key] = value === 'on';
    return next;
  });
  return (
    <ReasonDialog title="Business type" lead="Changes which screens and steps the apps show for this business. Billing, payments and reports work the same for every type."
      confirm="Save" busy={run.isPending} error={run.error} onClose={onClose} onSubmit={(r) => run.mutate(r)}>
      <Field label="Type" htmlFor="b-cat">
        <select id="b-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
          {catalog.categories.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
        </select>
      </Field>
      {OWN_MODULE.includes(category) ? (
        <p className="muted" style={{ marginBottom: 12 }}>This type runs its own shop module; the workflow settings do not apply to it.</p>
      ) : <>{kitchenType && <p className="muted" style={{ margin: '0 0 8px' }}>Kitchen orders (KOT) are set in the Kitchen orders card.</p>}<table style={{ marginBottom: 12 }}>
        <thead><tr><th>Setting</th><th>Preset</th><th>For this business</th></tr></thead>
        <tbody>
          {keys.map((k) => (
            <tr key={k}>
              <td>{catalog.setting_labels[k]}</td>
              <td className="muted">{preset?.[k] ? 'On' : 'Off'}</td>
              <td>
                <select aria-label={catalog.setting_labels[k]} value={overrides[k] === undefined ? 'preset' : overrides[k] ? 'on' : 'off'} onChange={(e) => choose(k, e.target.value)}>
                  <option value="preset">As preset ({preset?.[k] ? 'on' : 'off'})</option>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table></>}
    </ReasonDialog>
  );
}

function ProfileDialog({ org, onClose }: { org: OrgDetail; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefresh(org.id);
  const [f, setF] = useState({ name: org.name, legal_name: org.legal_name ?? '', billing_email: org.billing_email ?? '', country: org.country ?? '' });
  const run = useMutation({
    mutationFn: (reason: string) => api.updateOrganization(org.id, {
      name: f.name.trim(), legal_name: f.legal_name.trim() || null, billing_email: f.billing_email.trim() || null,
      country: f.country.trim().toUpperCase() || null, reason,
    }),
    onSuccess: async () => { await refresh(); toast('Saved'); onClose(); },
  });
  return (
    <ReasonDialog title="Edit business details" confirm="Save" busy={run.isPending} error={run.error} onClose={onClose} onSubmit={(r) => run.mutate(r)}>
      <Field label="Name" htmlFor="p-name"><input id="p-name" className="input" required minLength={2} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Legal name" htmlFor="p-legal"><input id="p-legal" className="input" value={f.legal_name} onChange={(e) => setF({ ...f, legal_name: e.target.value })} /></Field>
      <div className="row">
        <Field label="Billing email" htmlFor="p-mail"><input id="p-mail" className="input" type="email" value={f.billing_email} onChange={(e) => setF({ ...f, billing_email: e.target.value })} /></Field>
        <Field label="Country" htmlFor="p-cty"><input id="p-cty" className="input" maxLength={2} pattern="[A-Za-z]{2}" value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })} /></Field>
      </div>
    </ReasonDialog>
  );
}

// ------------------------------------------------------------------------------------------------ plan / term change

function ChangeDialog({ org, onClose }: { org: OrgDetail; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefresh(org.id);
  const key = useRef(newKey());
  const sub = org.subscription!;
  const plans = useQuery({ queryKey: ['plans'], queryFn: api.plans });
  const [planId, setPlanId] = useState(sub.plan_id);
  const [term, setTerm] = useState<BillingTerm>(sub.billing_term);
  const [price, setPrice] = useState('');
  const [effective, setEffective] = useState<Effective>('now');
  const [reason, setReason] = useState('');

  const planChanged = planId !== sub.plan_id;
  const changed = planChanged || term !== sub.billing_term || price !== '';
  const body = { plan_id: planChanged ? planId : undefined, billing_term: term !== sub.billing_term ? term : undefined,
    price_amount: price !== '' ? price : undefined, effective: planChanged ? 'now' : effective };

  const preview = useQuery({
    queryKey: ['preview', org.id, body],
    queryFn: () => api.previewChange(org.id, body),
    enabled: changed,
    retry: false,
  });
  const apply = useMutation({
    mutationFn: () => api.updateSubscription(org.id, { ...body, reason: reason.trim(), version: sub.version }, key.current),
    onSuccess: async (r) => {
      await refresh();
      if (isApproval(r)) toast(PENDING_TOAST);
      else toast(r.invoice_number ? `Updated. Invoice ${r.invoice_number} for ${money(r.change?.amount_due_now, sub.currency)}` : 'Subscription updated');
      onClose();
    },
    onError: (e) => { if (isStale(e)) void refresh(); },
  });
  // A change effective now restarts a paid period from today, which can end access earlier (yearly to monthly, say).
  const shorter = changed && preview.data?.effective === 'now' && sub.status !== 'trialing'
    && shortens(sub, new Date(preview.data.new_period_end), sub.grace_days, org.default_grace_days);
  const plan = plans.data?.find((p) => p.id === planId);
  const listPrice = term === 'monthly' ? plan?.price_monthly : plan?.price_yearly;

  return (
    <Modal title="Change plan or billing term" lead={`${org.name} is on ${sub.plan_code}, billed ${sub.billing_term}.`} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); apply.mutate(); }}>
        <ErrorBox error={explainRefusal(apply.error)} />
        <div className="row">
          <div className="field">
            <span className="label">Billing term</span>
            <Segmented name="Billing term" value={term} onChange={setTerm} options={[{ value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }]} />
          </div>
          <Field label="Plan" htmlFor="ch-plan">
            <select id="ch-plan" value={planId} onChange={(e) => setPlanId(e.target.value)}>
              {(plans.data ?? []).filter((p: Plan) => p.is_active || p.id === sub.plan_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Custom price (optional)" htmlFor="ch-price"
          hint={listPrice ? `List price for ${term}: ${money(listPrice, plan?.currency)}. Leave empty to use it.` : 'No list price for this term — enter one.'}>
          <input id="ch-price" className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
        </Field>
        <div className="field">
          <span className="label">When</span>
          <Segmented name="When" value={planChanged ? 'now' : effective} onChange={(v) => !planChanged && setEffective(v)}
            options={[{ value: 'now', label: 'Now (prorated)' }, { value: 'next_renewal', label: 'At next renewal' }]} />
          {planChanged && <span className="hint">Plan changes always apply immediately.</span>}
        </div>

        {changed && <PreviewPanel preview={preview.data} loading={preview.isFetching} error={preview.error} currency={sub.currency} />}
        {shorter && <div className="alert error" role="status"><ShorteningNote first={currentEnd(sub) === null} /></div>}

        <Field label="Reason" hint="Recorded in the audit log and the subscriber's history." htmlFor="ch-reason">
          <textarea id="ch-reason" value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
        </Field>
        <div className="foot">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className={`btn ${shorter ? 'danger' : 'primary'}`} disabled={!changed || reason.trim().length < 3 || apply.isPending || preview.isError}>
            {apply.isPending ? 'Applying…' : 'Apply change'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function PreviewPanel({ preview, loading, error, currency }: { preview?: ChangePreview; loading: boolean; error: unknown; currency: string }) {
  if (error) return <ErrorBox error={error} />;
  if (!preview) return <div className="alert info"><span className="spinner" /> Calculating…</div>;
  const now = preview.effective === 'now';
  return (
    <div className="alert info" style={{ opacity: loading ? 0.6 : 1 }} aria-live="polite">
      <strong>{label(preview.current_term)} → {label(preview.new_term)}</strong>
      <dl className="kv" style={{ marginTop: 8, gridTemplateColumns: '210px 1fr' }}>
        <dt>New price</dt><dd>{money(preview.new_price, currency)} / {preview.new_term === 'monthly' ? 'month' : 'year'}</dd>
        {now ? (
          <>
            <dt>Credit for unused time</dt><dd>{money(preview.credit_for_unused_time, currency)}</dd>
            <dt>Amount due now</dt><dd><strong>{money(preview.amount_due_now, currency)}</strong></dd>
            {Number(preview.account_credit_remaining) > 0 && <><dt>Credit left over</dt><dd>{money(preview.account_credit_remaining, currency)}</dd></>}
            <dt>New period</dt><dd>{date(preview.new_period_start)} → {date(preview.new_period_end)}</dd>
          </>
        ) : (
          <>
            <dt>Takes effect</dt><dd>{date(preview.effective_at)} (next renewal)</dd>
            <dt>Charged then</dt><dd>{money(preview.new_price, currency)}. Nothing changes today.</dd>
          </>
        )}
      </dl>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ owner password reset

function OwnerPasswordDialog({ org, onClose }: { org: OrgDetail; onClose: () => void }) {
  const run = useMutation({ mutationFn: (reason: string) => api.resetOwnerPassword(org.id, reason) });

  if (run.data) {
    return (
      <Modal title="Temporary owner password" onClose={onClose}
        lead={`For ${run.data.full_name} (${run.data.username}). Their sessions have ended; they must choose their own password at sign-in.`}>
        <div className="alert warn">Shown once. Give it to the verified owner only, the way you hand over a new account.</div>
        <div className="secret-box" aria-label="Temporary password">{run.data.temporary_password}</div>
        <div className="foot"><CopyButton text={run.data.temporary_password} label="Copy password" /><button className="btn primary" onClick={onClose}>Done</button></div>
      </Modal>
    );
  }
  return (
    <ReasonDialog title="Reset owner password" confirm="Reset password" busy={run.isPending} error={run.error} onClose={onClose} onSubmit={(r) => run.mutate(r)}
      lead="For an owner who is locked out. Confirm who you are talking to first. Include the ticket number in the reason." />
  );
}

// ------------------------------------------------------------------------------------------------ impersonation

function ImpersonateDialog({ org, onClose }: { org: OrgDetail; onClose: () => void }) {
  const [minutes, setMinutes] = useState('15');
  const run = useMutation({ mutationFn: (reason: string) => api.impersonate(org.id, { reason, minutes: Number(minutes) }) });

  if (run.data) {
    return (
      <Modal title="Read-only access token" onClose={onClose}
        lead={`Signed in as ${run.data.username} for ${Math.round(run.data.expires_in / 60)} minutes. It can read but never change anything.`}>
        <div className="alert warn">Treat this like a password. It is shown once and is recorded in the audit log.</div>
        <div className="secret-box" aria-label="Access token">{run.data.access_token}</div>
        <div className="foot"><CopyButton text={run.data.access_token} label="Copy token" /><button className="btn primary" onClick={onClose}>Done</button></div>
      </Modal>
    );
  }
  return (
    <ReasonDialog title="View as the owner" confirm="Get read-only token" busy={run.isPending} error={run.error} onClose={onClose} onSubmit={(r) => run.mutate(r)}
      lead="For support: see exactly what the subscriber sees. Every use is audited. Include the ticket number in the reason.">
      <Field label="Minutes" hint="Up to 30" htmlFor="imp-min">
        <input id="imp-min" className="input" type="number" min={1} max={30} value={minutes} onChange={(e) => setMinutes(e.target.value)} required />
      </Field>
    </ReasonDialog>
  );
}
