import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { describeAccess, factsOfRow } from '../access';
import { api, newKey, type AccessStateFilter, type BillingTerm, type BusinessCategories, type GlobalModule, type KitchenMode, type Plan } from '../api';
import { useCan } from '../auth';
import { date, label, money, relativeDays } from '../format';
import { hasKitchen, KITCHEN_MODES, kitchenModeChoice, kitchenModeLabel, planKitchenMode } from '../kitchen';
import { modulesFor, toggleModule } from '../modules';
import { generatePassphrase } from '../passphrase';
import { USERNAME_RULE, usernameProblem } from '../username';
import { Badge, ErrorBox, Field, Loading, Modal, PageHead, Pager, Segmented, useDebounced, useToast } from '../ui';

const PAGE = 25;

const ACCESS_FILTERS: Record<AccessStateFilter, string> = {
  ending_soon: 'Ending in 7 days', in_grace: 'In grace', locked: 'Locked (subscription ended)', no_end_date: 'No end date',
};

export function SubscribersPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const can = useCan();
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState(params.get('q') ?? '');
  const q = useDebounced(search);
  const offset = Number(params.get('offset') ?? 0);
  const status = params.get('status') ?? '';
  const term = params.get('term') ?? '';
  const subStatus = params.get('subscription_status') ?? '';
  const planId = params.get('plan_id') ?? '';
  const expiring = params.get('expiring_within_days') ?? '';
  const category = params.get('category') ?? '';
  const access = params.get('access_state') ?? '';

  const plans = useQuery({ queryKey: ['plans'], queryFn: api.plans });
  const categories = useQuery({ queryKey: ['business-categories'], queryFn: api.businessCategories, staleTime: Infinity });
  const modules = useQuery({ queryKey: ['modules'], queryFn: api.modules, enabled: creating });
  const categoryName = (key: string) => categories.data?.categories.find((c) => c.key === key)?.name ?? label(key);
  const list = useQuery({
    queryKey: ['organizations', { q, status, term, subStatus, planId, expiring, category, access, offset }],
    queryFn: () => api.organizations({
      q: q || undefined, status: status || undefined, term: term || undefined, subscription_status: subStatus || undefined,
      category: category || undefined, access_state: access || undefined,
      plan_id: planId || undefined, expiring_within_days: expiring || undefined, limit: PAGE, offset,
    }),
    placeholderData: (prev) => prev,
  });
  // Businesses whose subscription ended. While the platform's hard lock is off they are only read-only: say how many it would lock.
  const ended = useQuery({ queryKey: ['organizations', 'ended'], queryFn: () => api.organizations({ access_state: 'locked', limit: 1 }) });
  const wouldLock = ended.data?.items[0]?.access === 'read_only' ? ended.data.total : 0;

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    next.delete('offset');
    setParams(next, { replace: true });
  }

  return (
    <>
      <PageHead title="Subscribers" sub="Every business on the platform.">
        {can.manageBilling && <button className="btn primary" onClick={() => setCreating(true)}>New subscriber</button>}
      </PageHead>

      <div className="filters" role="search">
        <input className="input grow" type="search" placeholder="Name, slug or email" aria-label="Search subscribers"
          value={search} onChange={(e) => setSearch(e.target.value)} />
        <select aria-label="Status" value={status} onChange={(e) => setFilter('status', e.target.value)}>
          <option value="">Any status</option>
          {['trial', 'active', 'past_due', 'suspended', 'cancelled'].map((s) => <option key={s} value={s}>{label(s)}</option>)}
        </select>
        <select aria-label="Access" value={access} onChange={(e) => setFilter('access_state', e.target.value)}>
          <option value="">Any access</option>
          {Object.entries(ACCESS_FILTERS).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </select>
        <select aria-label="Business type" value={category} onChange={(e) => setFilter('category', e.target.value)}>
          <option value="">Any business type</option>
          {categories.data?.categories.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
        </select>
        <select aria-label="Billing term" value={term} onChange={(e) => setFilter('term', e.target.value)}>
          <option value="">Any term</option>
          <option value="monthly">Monthly</option>
          <option value="yearly">Yearly</option>
        </select>
        <select aria-label="Plan" value={planId} onChange={(e) => setFilter('plan_id', e.target.value)}>
          <option value="">Any plan</option>
          {plans.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select aria-label="Renewal window" value={expiring} onChange={(e) => setFilter('expiring_within_days', e.target.value)}>
          <option value="">Any renewal date</option>
          <option value="7">Renews within 7 days</option>
          <option value="30">Renews within 30 days</option>
        </select>
      </div>

      {wouldLock > 0 && (
        <div className="alert warn" role="status">
          {wouldLock === 1 ? '1 business has' : `${wouldLock} businesses have`} no running subscription. They are read-only now and will be locked out once the
          platform hard lock is switched on.{' '}
          {access !== 'locked' && <button type="button" className="btn small" onClick={() => setFilter('access_state', 'locked')}>Show them</button>}
        </div>
      )}

      <ErrorBox error={list.error} />
      {list.isLoading ? <Loading /> : (
        <>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Subscriber</th><th>Type</th><th>Status</th><th>Plan</th><th>Term</th><th>Subscription</th><th>Access</th><th>Period ends</th></tr></thead>
              <tbody>
                {list.data?.items.length === 0 && <tr><td colSpan={8}><div className="empty">No subscribers match.</div></td></tr>}
                {list.data?.items.map((o) => {
                  const state = describeAccess(factsOfRow(o));
                  return (
                  <tr key={o.id} className="link" onClick={() => navigate(`/subscribers/${o.id}`)}>
                    <td>
                      <Link to={`/subscribers/${o.id}`} onClick={(e) => e.stopPropagation()}><strong>{o.name}</strong></Link>
                      <div className="muted">{o.slug}{o.billing_email ? ` · ${o.billing_email}` : ''}</div>
                    </td>
                    <td className="nowrap">{categoryName(o.category)}</td>
                    <td><Badge value={o.status} /></td>
                    <td>{o.plan_code ?? '—'}</td>
                    <td>{o.billing_term ? label(o.billing_term) : '—'}</td>
                    <td><Badge value={o.subscription_status} /></td>
                    <td title={state.headline}><Badge value={state.badge} tone={state.tone} /></td>
                    <td className="nowrap">{date(o.current_period_end)} <span className="muted">{relativeDays(o.current_period_end)}</span></td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pager total={list.data?.total ?? 0} limit={PAGE} offset={offset} onChange={(o) => {
            const next = new URLSearchParams(params);
            if (o) next.set('offset', String(o)); else next.delete('offset');
            setParams(next);
          }} />
        </>
      )}
      {creating && plans.data && modules.data && (
        <CreateSubscriber plans={plans.data.filter((p) => p.is_active)} categories={categories.data?.categories ?? []} modules={modules.data}
          onClose={() => setCreating(false)} />
      )}
    </>
  );
}

function CreateSubscriber({ plans, categories, modules, onClose }: {
  plans: Plan[]; categories: BusinessCategories['categories']; modules: GlobalModule[]; onClose: () => void;
}) {
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const key = useRef(newKey()); // a retry of the same form reuses the key, so it can never create two subscribers
  const [f, setF] = useState({
    name: '', slug: '', legal_name: '', billing_email: '', country: 'IN', plan_id: plans[0]?.id ?? '', category: 'restaurant',
    billing_term: 'monthly' as BillingTerm, start: 'trial' as 'trial' | 'active', trial_days: '', price_amount: '',
    username: '', full_name: '', password: generatePassphrase(), pin: '', branch_code: '', branch_name: 'Main Branch',
  });
  // On by default: the password you type is temporary and the owner chooses their own at first sign-in.
  const [requireChange, setRequireChange] = useState(true);
  const set = (k: keyof typeof f, v: string) => setF((s) => ({ ...s, [k]: v }));
  const userProblem = usernameProblem(f.username);
  const [showPassword, setShowPassword] = useState(false);
  const copyPassword = () => navigator.clipboard.writeText(f.password).then(() => toast('Password copied'), () => toast('Could not copy: select it and copy instead'));
  const plan = plans.find((p) => p.id === f.plan_id);
  const listPrice = f.billing_term === 'monthly' ? plan?.price_monthly : plan?.price_yearly;
  // The modules this business type can have; add-ons start as the plan has them and may be switched here.
  const ofType = modulesFor(f.category, modules);
  const fromPlan = new Set(ofType.filter((m) => !m.is_core && plan?.module_keys.includes(m.key)).map((m) => m.key));
  const [picked, setPicked] = useState<{ basis: string; enabled: Set<string> } | null>(null);
  const basis = `${f.category}|${f.plan_id}`; // a new type or plan starts again from the plan
  const picks = picked?.basis === basis ? picked.enabled : fromPlan;
  // A restaurant or café picks how orders reach its kitchen; that choice sets the KOT setting and the kitchen display module.
  const type = categories.find((c) => c.key === f.category);
  const kitchenType = hasKitchen(type?.modules);
  const planMode = planKitchenMode(fromPlan.has('kds'));
  const [kitchen, setKitchen] = useState<{ basis: string; mode: KitchenMode } | null>(null);
  const kitchenMode = kitchen?.basis === basis ? kitchen.mode : planMode;
  const kitchenChoice = kitchenType ? kitchenModeChoice(kitchenMode, type?.settings.kitchen_tickets ?? true) : null;
  const enabled = kitchenChoice ? toggleModule(picks, 'kds', kitchenChoice.kds, ofType) : picks;
  const moduleChoices = Object.fromEntries(ofType.filter((m) => !m.is_core && enabled.has(m.key) !== fromPlan.has(m.key)).map((m) => [m.key, enabled.has(m.key)]));
  const displayOff = ofType.find((m) => m.key === 'kds')?.globally_enabled === false;

  const create = useMutation({
    mutationFn: () => api.createOrganization({
      name: f.name.trim(), slug: f.slug.trim(), category: f.category, settings: kitchenChoice?.settings, legal_name: f.legal_name.trim() || undefined, billing_email: f.billing_email.trim() || undefined,
      country: f.country.trim().toUpperCase() || undefined, plan_id: f.plan_id, billing_term: f.billing_term, start: f.start,
      trial_days: f.start === 'trial' && f.trial_days ? Number(f.trial_days) : undefined, price_amount: f.price_amount || undefined,
      modules: Object.keys(moduleChoices).length ? moduleChoices : undefined,
      owner: { username: f.username.trim(), full_name: f.full_name.trim(), password: f.password, pin: f.pin,
        branch_code: f.branch_code.trim().toUpperCase(), branch_name: f.branch_name.trim(),
        require_password_change: requireChange },
    }, key.current),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['organizations'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast(res.invoice_number ? `Created. Invoice ${res.invoice_number}: ${money(res.amount_due)} due` : 'Subscriber created');
      navigate(`/subscribers/${res.organization.id}`);
    },
  });

  return (
    <Modal title="New subscriber" lead="Creates the business, its first branch and the owner login. Share the owner's credentials over a secure channel." onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); if (userProblem) { document.getElementById('c-ouser')?.focus(); return; } create.mutate(); }}>
        <ErrorBox error={create.error} />
        <h3 style={{ margin: '4px 0 10px' }}>Business</h3>
        <div className="row">
          <Field label="Name" htmlFor="c-name"><input id="c-name" className="input" required value={f.name} maxLength={150}
            onChange={(e) => { set('name', e.target.value); if (!f.slug || f.slug === slugify(f.name)) set('slug', slugify(e.target.value)); }} /></Field>
          <Field label="Slug" hint="Lowercase letters, digits, dashes" htmlFor="c-slug"><input id="c-slug" className="input" required minLength={3} maxLength={60}
            pattern="[a-z0-9][a-z0-9\-]{1,58}[a-z0-9]" value={f.slug} onChange={(e) => set('slug', e.target.value)} /></Field>
        </div>
        <div className="row">
          <Field label="Business type" hint="Sets the screens and steps the apps show. You can fine-tune them later." htmlFor="c-cat">
            <select id="c-cat" value={f.category} onChange={(e) => set('category', e.target.value)} required>
              {(categories.length ? categories : [{ key: 'restaurant', name: 'Restaurant' }]).map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
            </select>
          </Field>
        </div>
        <div className="row">
          <Field label="Billing email" htmlFor="c-email"><input id="c-email" className="input" type="email" value={f.billing_email} onChange={(e) => set('billing_email', e.target.value)} /></Field>
          <Field label="Country" hint="2-letter code" htmlFor="c-country"><input id="c-country" className="input" maxLength={2} pattern="[A-Za-z]{2}" value={f.country} onChange={(e) => set('country', e.target.value)} /></Field>
        </div>

        <h3 style={{ margin: '8px 0 10px' }}>Plan & billing</h3>
        <div className="row">
          <Field label="Plan" htmlFor="c-plan">
            <select id="c-plan" value={f.plan_id} onChange={(e) => set('plan_id', e.target.value)} required>
              {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <div className="field">
            <span className="label">Billing term</span>
            <Segmented name="Billing term" value={f.billing_term} onChange={(v) => set('billing_term', v)} options={[{ value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }]} />
          </div>
        </div>
        <div className="row">
          <div className="field">
            <span className="label">Start</span>
            <Segmented name="Start" value={f.start} onChange={(v) => set('start', v)} options={[{ value: 'trial', label: 'Free trial' }, { value: 'active', label: 'Paid now' }]} />
          </div>
          {f.start === 'trial' && <Field label="Trial days" hint="Default 14" htmlFor="c-trial"><input id="c-trial" className="input" type="number" min={1} max={90} value={f.trial_days} onChange={(e) => set('trial_days', e.target.value)} /></Field>}
          <Field label="Custom price" hint={listPrice ? `Leave empty for the list price (${money(listPrice, plan?.currency)})` : 'This plan has no list price for the term — enter one'} htmlFor="c-price">
            <input id="c-price" className="input" type="number" min={0} step="0.01" value={f.price_amount} onChange={(e) => set('price_amount', e.target.value)} required={!listPrice} />
          </Field>
        </div>

        {kitchenType && <>
          <h3 style={{ margin: '8px 0 4px' }}>Kitchen orders (KOT)</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            How orders reach the kitchen. {plan ? <strong>{plan.name}</strong> : 'The plan'} gives {kitchenModeLabel(planMode)}; you can change it later on the subscriber's page.
          </p>
          <ul className="module-pick" role="radiogroup" aria-label="Kitchen orders">
            {KITCHEN_MODES.map((m) => (
              <li key={m.value}>
                <label>
                  <input type="radio" name="c-kitchen" value={m.value} checked={kitchenMode === m.value} onChange={() => setKitchen({ basis, mode: m.value })} />
                  <span>
                    <strong>{m.label}</strong>
                    {m.value === planMode && <> <Badge value="plan default" tone="info" /></>}
                    {m.value === 'screen' && displayOff && <> <Badge value="kitchen display off platform-wide" tone="bad" /></>}
                    <span className="muted" style={{ display: 'block' }}>{m.text}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>}

        <ModulePicker modules={kitchenType ? ofType.filter((m) => m.key !== 'kds') : ofType} enabled={enabled} fromPlan={fromPlan} planName={plan?.name}
          typeName={categories.find((c) => c.key === f.category)?.name ?? label(f.category)}
          onToggle={(key, on) => setPicked({ basis, enabled: toggleModule(enabled, key, on, ofType) })} />

        <h3 style={{ margin: '8px 0 10px' }}>First branch & owner</h3>
        <div className="row">
          <Field label="Branch code" hint="2–6 letters or digits" htmlFor="c-bcode"><input id="c-bcode" className="input" required pattern="[A-Za-z0-9]{2,6}" maxLength={6} value={f.branch_code} onChange={(e) => set('branch_code', e.target.value)} /></Field>
          <Field label="Branch name" htmlFor="c-bname"><input id="c-bname" className="input" required minLength={2} value={f.branch_name} onChange={(e) => set('branch_name', e.target.value)} /></Field>
        </div>
        <div className="row">
          <Field label="Owner's full name" htmlFor="c-oname"><input id="c-oname" className="input" required minLength={2} value={f.full_name} onChange={(e) => set('full_name', e.target.value)} /></Field>
          <Field label="Owner username" hint={`The owner signs in to the admin app with this, not an email. ${USERNAME_RULE}`} htmlFor="c-ouser">
            <input id="c-ouser" className="input" required minLength={3} maxLength={50} pattern="[a-z0-9._]+" title={USERNAME_RULE}
              aria-invalid={userProblem ? true : undefined} aria-describedby={userProblem ? 'c-ouser-err' : undefined}
              value={f.username} onChange={(e) => set('username', e.target.value.toLowerCase())} autoComplete="off" spellCheck={false} placeholder="cafe.owner" />
            {userProblem && <span id="c-ouser-err" className="field-error" role="alert">{userProblem}</span>}
          </Field>
        </div>
        <div className="row">
          <Field label="Initial password" hint="Generated for you: easy to read out, hard to guess. Note it before you create; you can edit it (at least 10 characters)." htmlFor="c-opass">
            <div style={{ display: 'flex', gap: 6 }}>
              <input id="c-opass" className="input" style={{ flex: 1, minWidth: 0 }} type={showPassword ? 'text' : 'password'} required minLength={10} maxLength={128}
                value={f.password} onChange={(e) => set('password', e.target.value)} autoComplete="new-password" spellCheck={false} />
              <button type="button" className="btn small" aria-pressed={showPassword} onClick={() => setShowPassword((v) => !v)}>{showPassword ? 'Hide' : 'Show'}</button>
              <button type="button" className="btn small" onClick={() => set('password', generatePassphrase())} title="Generate another">New</button>
              <button type="button" className="btn small" onClick={copyPassword}>Copy</button>
            </div>
          </Field>
          <Field label="Quick-login PIN" hint="4–6 digits" htmlFor="c-opin"><input id="c-opin" className="input" inputMode="numeric" required pattern="\d{4,6}" value={f.pin} onChange={(e) => set('pin', e.target.value)} autoComplete="off" /></Field>
        </div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '4px 0 12px' }}>
          <input type="checkbox" checked={requireChange} onChange={(e) => setRequireChange(e.target.checked)} />
          <span>Owner must choose a new password at first sign-in</span>
        </label>

        <div className="foot">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={create.isPending}>{create.isPending ? 'Creating…' : 'Create subscriber'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** The modules of the chosen business type only: core ones are always on, add-ons follow the plan unless switched here. */
function ModulePicker({ modules, enabled, fromPlan, planName, typeName, onToggle }: {
  modules: GlobalModule[]; enabled: Set<string>; fromPlan: Set<string>; planName: string | undefined; typeName: string;
  onToggle: (key: string, on: boolean) => void;
}) {
  return (
    <>
      <h3 style={{ margin: '8px 0 4px' }}>Modules</h3>
      <p className="muted" style={{ marginTop: 0 }}>
        What a {typeName.toLowerCase()} can have. Add-ons follow {planName ? <strong>{planName}</strong> : 'the plan'}; a change here is saved as an override for this subscriber.
      </p>
      {modules.length === 0 ? <div className="empty">No modules for this business type.</div> : (
        <ul className="module-pick">
          {modules.map((m) => {
            const on = m.is_core || enabled.has(m.key);
            const changed = !m.is_core && on !== fromPlan.has(m.key);
            return (
              <li key={m.key}>
                <label>
                  <input type="checkbox" checked={on} disabled={m.is_core} onChange={(e) => onToggle(m.key, e.target.checked)} />
                  <span>
                    <strong>{m.name}</strong>{' '}
                    {m.is_core ? <Badge value="always on" />
                      : changed ? <Badge value={on ? 'added' : 'removed'} tone={on ? 'good' : 'warn'} />
                      : on ? <Badge value="in plan" tone="info" /> : null}
                    {!m.globally_enabled && <> <Badge value="off platform-wide" tone="bad" /></>}
                    <span className="muted" style={{ display: 'block' }}>{m.description}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function slugify(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}
