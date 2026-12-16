# Subscription access control: console-controlled on/off and duration

Status: **Approved** (2026-12-11) · Author: principal-architect · 2026-12-11
Feature slug: `subscription-access-control`

## 1. Goal

From the platform console, an operator must be able to:

1. Turn access **off and on** for a whole business: the owner/admin and every staff user, device and live connection under it.
2. Set **how long** the business's subscription runs (exact end date or presets), including shortening it, and have access end by itself when that time passes.

It has to be "very secure": no path into a business's data or operations while it is switched off or expired, no way for a tenant to change their own term, and every operator action authenticated, authorised, and audited.

## 2. Decisions taken with the user

| Question | Decision |
|---|---|
| What happens when the duration runs out? | **Grace, then hard lock.** Full access for a grace window (per business, set in console, 0 allowed, platform default 7 days), then **fully blocked** exactly like a suspension. Login is refused with a "subscription ended" message. (Replaces today's "read-only forever".) |
| How is duration set? | **Exact end date + presets** (1/3/6/12 months, N days). Shortening is allowed but needs a fresh 2FA step-up and a reason. Works for legacy businesses with no end date. |
| Offline POS devices | **Cap every offline lease at the business's access end.** A manual suspend reaches an offline device when it reconnects, at most the lease length. |
| Login behaviour | **Check status at login and tell the user why**: role-tailored lock message, plus an "ending soon / in grace" notice for owners in the login response (§5.4, §5.9). |
| Who sees subscription details | **Owner only, in the admin app profile**, enforced by a new owner-only `GET /me/subscription`. Commercial fields leave `/me/entitlements`, which every role can read (§5.9). |
| Per-user disable from console | **Out of scope (assumption).** "Everyone under one business" is read as the whole-organization switch. Owners already deactivate individual staff (`StaffUser.is_active`). |

Follow-on behaviour changes **proposed by the architect, not yet confirmed by the user**:

- A subscription that is **cancelled** (immediately) or **paused** becomes fully blocked. Today it stays readable and exportable.
- **Trials get no grace**: blocked the moment `trial_ends_at` passes.
- **Support impersonation is blocked** for a locked business; operators use the console's own views.
- Once hard lock is on, a locked business cannot export its own data; exports go through the platform operator.

## 3. Existing landscape (verified against code)

This is a **hardening and extension** of a system that already exists, not a new one.

Already in place:

- `Organization.status` (`trial|active|past_due|suspended|cancelled`), `Subscription` (one per org, `current_period_end`, `grace_until`, `trial_ends_at`, optimistic `version`), `Plan`/`PlanModule`, per-org and platform-wide module switches — `app/models/subscription.py`.
- Single entitlement gate `compute_entitlements` → `FULL | READ_ONLY | BLOCKED`, cached in Redis with TTL bounded by `valid_until`, invalidated on every console change — `app/core/entitlements.py`.
- Enforced on every staff REST request in `get_current_user` and on the print station — `app/core/auth.py`.
- Console: suspend / reinstate / cancel / activate / extend-by-days / plan change, with 2FA, step-up for dangerous actions, optional four-eyes approvals, IP allowlist, hardened headers, hash-chained append-only audit log, security alerts — `app/modules/platform/*`, `apps/platform-console`.
- Suspend bumps every staff `token_version` (kills all sessions) and publishes `access.revoked`, which closes open sockets — `org_service.suspend_organization`, `platform/notify.py`, `realtime/connection_manager.py:68`.
- Expiry is computed **at request time from timestamps**, not by the worker, so it is enforced even when the billing sweep is down.

Gaps found (these are what this design fixes):

| # | Gap | Where | Severity |
|---|---|---|---|
| G1 | After grace, access is `READ_ONLY` forever; never blocked | `_evaluate_subscription` | Functional (user decision) |
| G2 | Login (PIN and password) issues tokens for suspended/expired orgs; the app then 403s on every call with no clear reason | `staff/service.py` `login_with_pin`, `login_with_password` | Medium |
| G3 | WebSocket auth checks the token only, not entitlements; a socket opened before a **time-based** expiry stays open (only manual suspend publishes `access.revoked`) | `realtime/router.py` `authenticate_ws` | Medium |
| G4 | Device-token routes (`/auth/device`, `/auth/roster`) skip the entitlement gate: a suspended shop's tablet still lists staff names (the lease route already requires FULL) | `auth.require_device`, `staff/router.py` | Low–Medium |
| G5 | Offline lease lifetime ignores the subscription end: a lease issued 1h before expiry runs up to 72h past it | `devices/service.issue_lease` | Medium |
| G6 | Duration can only be **extended by N days**; no end date, no shortening, and open-ended (legacy) subscriptions cannot be given an end at all | `org_service.extend_subscription`, console `ExtendDialog` | Functional |
| G7 | No client handles `organization_suspended` / `subscription_inactive`: users see generic errors, not a lock screen | `packages/api-client`, all apps | UX |
| G8 | A subscription row missing → `READ_ONLY` (should fail fully closed) | `compute_entitlements` | Low |
| G8b | `/me/entitlements` returns `current_period_end`, `grace_until`, `trial_ends_at`, `billing_term` and `subscription_status` to **every role**, including POS cashiers. Hiding them in the UI does not stop a staff token reading them | `modules/entitlements/router.py`, `schemas/entitlements.py` | Low (commercial info leak) |
| G9 | **A ₹0 (or credit-covered) renewal invoice is created already `PAID` and `apply_renewal` advances the period.** With `auto_renew` on (the default), a free/legacy business given an end date renews itself forever and never locks. `apply_renewal` also uses the platform grace default, not a per-business one | `billing_service.create_invoice`, `issue_renewal_invoice`, `apply_renewal` | **High** — defeats the duration control |
| G10 | Moving an end date leaves an open renewal invoice for the old period; paying it later would apply a stale period | `find_renewal_invoice` keyed on `period_start` | Medium |

## 4. Options considered

### A. Harden and extend the existing entitlement gate — **recommended**

Keep `Subscription` as the single source of truth for "until when", keep `Organization.status` as the manual on/off switch, and make the one entitlement function the only decision point. Close every enforcement gap so each principal type (staff token, device token, socket, offline lease) goes through it.

- Pros: one source of truth, so billing renewals, manual extensions and expiry never disagree. Reuses audited, 2FA-protected console flows. Small diff, and the existing tests already cover most of it.
- Cons: `_evaluate_subscription` gets one more branch. A behaviour change for existing post-grace businesses (read-only → blocked) needs a controlled rollout.

### B. Separate "access grant" table (`org_access_grants`: enabled, starts_at, ends_at)

A licence record independent of billing.

- Pros: a very simple mental model ("licence valid from–to").
- Cons: **two sources of truth.** Every paid renewal must update both, and any drift is a security bug: a paying customer locked out, or an unpaid one let in. It duplicates logic that already works. Rejected.

### C. Signed licence tokens verified by clients/edge

- Pros: works offline natively.
- Cons: client-side checks are bypassable. Revocation latency equals token lifetime, and it adds key management. The server must still enforce, so it is pure added complexity. Rejected; the bounded offline lease (§5.6) already covers the offline need.

## 5. Recommended design (Option A)

### 5.1 One rule

> **Every** request or connection that can read or change tenant data, or reveal anything about the tenant, is decided by `get_entitlements(org_id)`. If `access == BLOCKED`, it is refused. There is no other code path that grants tenant access.

Principals and where the rule is applied:

| Principal | Entry point | Check |
|---|---|---|
| Staff REST | `get_current_user` | existing `enforce_access` (now blocks after grace) |
| Staff login (PIN/password) | `login_with_pin`, `_login_staff_with_pin`, `login_with_password` | **new**: after credentials verify, before `_issue_token` |
| WebSocket | `authenticate_ws` + keepalive loop | **new**: at connect, and re-checked every ping (cached, cheap) |
| Linked device (roster, branch, lease) | `require_device` / `load_device` | **new**: after device lookup |
| Print station | `require_print_station` | existing |
| Offline lease | `issue_lease` | existing `FULL` check + **new** expiry cap |
| Payment-terminal callbacks (Worldline push) | token-addressed webhook | **deliberately not blocked**: it only records a payment the terminal already took; refusing it would lose money records. It grants no access. |
| Support impersonation | `get_current_user` | stays subject to the block (simplest, smallest surface). Operators see status and history in the console itself. |

### 5.2 Data model (one migration)

`subscriptions`:

- `grace_days SMALLINT NULL` with `CHECK (grace_days BETWEEN 0 AND 60)`. NULL means the platform default `SUBSCRIPTION_GRACE_DAYS`. The existing `grace_until` stays as an explicit one-off override.

**No data backfill.** Giving subscription-less organizations the legacy plan would *widen* their access (read-only core → full, all modules, no expiry). They are listed in the console's "would be locked" view instead, and the operator gives each a plan and end date explicitly.

No new tables. `Organization.status/suspended_at/suspension_reason` remain the manual switch.

### 5.3 Entitlement evaluation (`app/core/entitlements.py`)

`Entitlements` gains:

- `block_reason: Optional[str]`, one of `suspended | organization_cancelled` (the operator's switch → code `organization_suspended`) or `no_subscription | subscription_expired | trial_expired | subscription_cancelled | paused` (→ code `subscription_ended`). It is also set while READ_ONLY with the flag off.
- `access_ends_at: Optional[datetime]`, the instant FULL access ends (future) or ended (past): grace end for paid, `trial_ends_at` for trials, period end for cancel-at-period-end. NULL means open-ended, or unknown (paused/cancelled outright).

`_evaluate_subscription(sub, now)`:

| State | Access | Notes |
|---|---|---|
| org `suspended` / `cancelled` | BLOCKED (`suspended`/`cancelled`) | unchanged |
| no subscription row | BLOCKED (`no_subscription`) | was READ_ONLY (G8) |
| `paused`, `cancelled`, `expired` | BLOCKED | was READ_ONLY |
| `trialing`, now ≤ `trial_ends_at` | FULL, `access_ends_at = trial_ends_at` | trials get **no grace** (nothing was paid) |
| `trialing`, past end | BLOCKED (`trial_expired`) | |
| `active`/`past_due`, end NULL | FULL, open-ended | legacy |
| now ≤ end | FULL | |
| `cancel_at_period_end` and now > end | BLOCKED | no grace when the customer chose to leave |
| end < now ≤ grace end | FULL, effective status `past_due` | grace end = `grace_until` or `end + (grace_days ?? default)` |
| now > grace end | BLOCKED (`subscription_expired`) | was READ_ONLY (G1) |

`valid_until` is already the next self-change instant, so the Redis TTL expires exactly at the block instant. No worker is needed for the lock to take effect.

`enforce_access` maps BLOCKED to HTTP 403 with a stable code the clients key on:

- `organization_suspended`: suspended or cancelled by the operator.
- `subscription_ended`: expired, trial expired, paused, no subscription. `details: {reason, ended_at}`.

`READ_ONLY` stays in the enum. With `SUBSCRIPTION_HARD_LOCK=false` (rollout, §8), the new BLOCKED reasons (`no_subscription`, `subscription_expired`, `trial_expired`, `paused`, subscription `cancelled`) evaluate to `READ_ONLY` exactly as today. Only an operator suspend or org cancel is BLOCKED. With the flag on, they are BLOCKED.

### 5.4 Login gate (G2)

In all three login paths, **after** the credential check succeeds and **before** `_issue_token`:

```python
ent = await get_entitlements(db, user.organization_id, redis_client)
if ent.access == BLOCKED:          # BLOCKED only: a READ_ONLY business must still be able to sign in and read
    raise_blocked(ent)             # 403 organization_suspended / subscription_ended
```

The 403 body is **role-tailored** (same rule mid-session in `enforce_access`, since `get_current_user` knows the role):

| Caller | `message` | `details` |
|---|---|---|
| Owner | "Your subscription ended on 30 Jun 2027" / "This business has been suspended" | `{reason, ended_at, support_contact}` |
| Anyone else | "This business's account is inactive. Please contact the owner." | `{reason: "inactive"}`, with no dates, plan or price |

`support_contact` comes from a new setting `PLATFORM_SUPPORT_CONTACT` (phone/email shown to owners).

On a **successful** login, `TokenResponse` gains `subscription_notice: Optional[SubscriptionNotice]`. It is always `null` for non-owners. For owners it is filled only when action is needed:

```
SubscriptionNotice {
  level:      "ending_soon" | "in_grace" | "read_only"   // ending_soon = ≤ 14 days left (matches REMINDER_DAYS)
  ends_at:    datetime          // period / trial end
  access_ends_at: datetime|null // end of grace: the lock instant
  days_left:  int               // whole days until access_ends_at (server-computed)
}
```

The admin app shows it as a dismissible banner after login. The POS ignores it. The existing reminder emails (14/7/1 days) continue unchanged.

Ordering is a security property. A wrong password for a suspended business must return the **same 401** as for an active one, so an attacker cannot learn a business's status by probing usernames. Rate-limiter bookkeeping stays exactly as it is.

### 5.5 Live connections (G3)

- `authenticate_ws`: after `resolve_token`, run `enforce_access(get_entitlements(...), "GET")`. On refusal, close with `4403`.
- `_keepalive`: every ping (`PING_INTERVAL_SECONDS`), re-read cached entitlements. If BLOCKED, send `{"type":"access.revoked","reason":"inactive"}` (no dates: any role may hold the socket) and close `4403`. This covers time-based expiry, which has no console event. It costs one Redis GET per socket per interval.
- The billing sweep, on any transition into BLOCKED, also calls `commit_and_notify(..., revoked=True)` so sockets close promptly rather than at the next ping.

### 5.6 Devices and offline leases (G4, G5)

- `load_device`: after the device record is validated, load the branch's org entitlements. If BLOCKED, raise 403 with the same code. The roster and branch name are no longer served for a locked business.
- `issue_lease`: `exp = min(now + offline_max_hours, ent.access_ends_at)`. Refuse (`offline_not_allowed`, reason `subscription_ending`) if fewer than 15 minutes remain. A manual suspend reaches an offline device when it next reconnects. The worst case is the lease length the owner configured (1–72h, default 24h), and the console suspend dialog states that.
- **Constraint for the future offline-sync endpoint** (not built yet; `offline_groundwork` only): sync authenticates with the **device token**, accepts only sales whose lease was valid **at sale time** (lease `exp` ≥ sale timestamp, lease signature valid), and is otherwise subject to the block. Sales rung up under a valid lease then sync after expiry without reopening general access. This is the only planned exemption, and it is narrow and write-only.

### 5.7 Setting the duration (G6)

New endpoint, replacing the console's use of `/extend` (which stays as a thin wrapper over the same service for compatibility):

```
PUT /api/v1/platform/organizations/{org_id}/subscription/term
Headers: Idempotency-Key, X-CSRF (existing console pattern)
Body:
  {
    "ends_at":    "2027-06-30T23:59:59+05:30"   // exactly one of ends_at | add
    "add":        {"unit": "days"|"months", "count": 1..1825},
    "grace_days": 0..60 | null,                  // optional; null = platform default
    "reason":     "5..255 chars",
    "version":    <subscription.version>         // optimistic lock, 409 on mismatch
  }
→ 200 OrganizationDetail
```

Rules (service `set_subscription_term`):

- `add` counts from `max(current_period_end, now)`; for an open-ended subscription it counts from now.
- The resulting end must be in `[now + 1h, now + 5 years]`. Use **Suspend** to cut access immediately; a past date is never accepted as a back door to it.
- **Shortening** (new end < current end, or giving an end to an open-ended subscription) requires a fresh step-up (`assert_step_up`). It raises a `medium` platform alert `subscription.shortened` and goes through four-eyes approval when `PLATFORM_FOUR_EYES` is on.
- State rules: trialing sets `trial_ends_at`. `active`/`past_due`/`expired` set `current_period_end` and become `active` (as `/extend` does today). Subscription `cancelled`/`paused` → 409 `use_activate`: restarting a cancelled customer goes through **Activate**, which keeps an invoice trail. Org `suspended` → allowed (the date changes, the business **stays suspended** until reinstated). Org `cancelled` → 409. Clears `grace_until`.
- **No free self-renewal (fixes G9).** Invariant: *time is only ever added by an operator action or by a real payment.* Concretely:
  - set-term sets `auto_renew = false` unless the operator explicitly ticks it, and refuses `auto_renew = true` when `price_amount = 0`;
  - the sweep never auto-issues a renewal invoice whose amount after credit is ₹0 on its own; a credit-covered renewal is issued only when `price_amount > 0` (credit was real money);
  - `apply_renewal` uses the business's `grace_days` instead of the platform default.
- **Stale invoices (fixes G10).** When the end moves, an open renewal invoice for the old `period_start` with no payments is voided (audited, reason `term_changed`). If it has partial payments, set-term → 409 `renewal_invoice_partially_paid` and the operator settles or voids it first.
- Roles: `super_admin`, `billing` (`money_roles`). `read_only`/support roles get 403.
- **Removing** an end date (making a subscription unlimited) is a separate action: `POST .../subscription/open-ended`, `super_admin` only, step-up, always four-eyes when a second super admin exists, high-severity alert.
- Every change: `SELECT … FOR UPDATE` on org + subscription, `version += 1`, `SubscriptionEvent("term_set", {from, to, grace_days})`, hash-chained `append_audit` with before/after, then `commit_and_notify` (cache dropped, clients told).
- Interaction with billing: `auto_renew` is shown and editable in the same dialog. A paid renewal invoice still advances the period via `apply_renewal`. A manual end date is just the new period end, so the two never conflict.

### 5.8 Console UI (`apps/platform-console`)

- Subscriber detail: a **"Access"** card with a big state (`Active until 30 Jun 2027` / `In grace until …` / `Locked: subscription ended …` / `Suspended …`), a **Disable access** button (existing suspend) and **Enable access** (existing reinstate). Reinstating a business whose period has ended warns that it stays locked until a new end date is set, and offers the term dialog inline.
- **Set duration** dialog: date picker, presets (1/3/6/12 months, custom days), grace days, auto-renew, reason. It previews the new end and the exact lock instant, and marks shortening in red with a step-up prompt.
- Subscribers list: filters for `ending in 7 days`, `in grace`, `locked`, `no end date`.

### 5.9 Owner-only subscription details (G8b)

Split what every role needs from what only the owner should see:

- **`GET /me/entitlements`** (all roles, unchanged path) keeps only what apps need to render: `access`, `org_status`, `plan_code`, `modules`, `max_branches`, `max_staff`, `category`, `settings`, `impersonation`. **Removed:** `subscription_status`, `billing_term`, `current_period_end`, `trial_ends_at`, `grace_until`. No client reads them (verified: `api-client.getEntitlements` maps only `access`, `plan_code`, `modules`, `category`, `settings`), so removal is safe in one release.
- **New `GET /me/subscription`**, `require_roles(Role.OWNER, password_session=True)` (the same bar as analytics). Any other role gets 403, and a PIN session gets 403 `password_login_required`. It is read-only, so it also works while the business is READ_ONLY or in grace. While BLOCKED the owner sees the lock screen (§5.4) instead.

```
SubscriptionRead {
  plan_name, billing_term, status,                 // effective status (active | past_due | trialing | ...)
  current_period_end, trial_ends_at,
  grace_until, access_ends_at, days_left,
  auto_renew, cancel_at_period_end,
  price_amount, currency,
  open_invoices: [{number, amount_due, currency, due_at}]   // renewal / activation invoices still unpaid
}
```

- Served from the same cached `Entitlements` plus one query for the subscription and open invoices. Org-scoped by `scope_session`, so it can only ever return the caller's own organization.
- The tenant has **no write path**. Renewing or changing a term is done by the platform operator (or by paying an invoice, later). The screen shows the support contact.
- **Admin app**: `ProfileScreen` gets a "Subscription" card **rendered only when `currentUser.role === 'owner'`**. It shows the plan, the "Active until …" or "In grace — locks on …" state, days left, auto-renew, and open invoices. The card is a convenience; the server is the gate. It sits next to the in-progress "Your ERP" card; that card's `read_only` text should be reworded once hard lock ships, because a BLOCKED business never reaches the profile.
- `api-client`: `getSubscription()` + `useSubscription()` hook, enabled only for owners (no 403 noise for managers).

### 5.10 Tenant clients (G7)

- `packages/api-client`: recognise 403 `organization_suspended` / `subscription_ended` (and WS close `4403` / `access.revoked`) and raise a typed `AccessBlockedError`. Add an `onAccessBlocked(reason, endedAt)` callback next to `onUnauthorized`.
- `pos-app`, `admin-app`, `desktop-fashion`: a full-screen lock view ("This business's subscription ended on …; contact <support>") that drops the session token and offline lease. It is shown at login and whenever the callback fires.
- During grace, `/me/entitlements` already returns `subscription_status=past_due` and `grace_until`, so the admin app shows a "renew by …" banner.

Client checks are presentation only. **All enforcement is server-side.**

## 6. Security properties and threat model

| Threat | Mitigation |
|---|---|
| Tenant extends own subscription | No tenant endpoint writes `subscriptions`/`organizations.status`. Platform routes use separate tables, keys, tokens and cookies (`PLATFORM_SECRET_KEY` ≠ `SECRET_KEY`, enforced at boot), and sit behind the IP allowlist. |
| Stolen staff token used after lock | Every request re-evaluates entitlements; suspend also bumps `token_version`. |
| Open socket outlives lock | Connect-time check, per-ping re-check, sweep publishes `access.revoked`. |
| Offline device keeps billing | Lease capped to `access_ends_at`; suspend bounded by lease length. |
| Learning a business's status by probing login | Status checked only after valid credentials; identical 401 otherwise. |
| Compromised console account | Password + TOTP, short access tokens (10 min), step-up for shortening/suspend, four-eyes for open-ended/immediate cancel, IP allowlist, tamper-evident audit chain, webhook alerts. **Recommend `PLATFORM_FOUR_EYES=true` in production.** |
| Lost update between two operators | `version` optimistic lock + row locks + idempotency keys. |
| Clock manipulation | Server UTC only; client clocks never consulted. Hosts must run NTP. |
| Redis outage | Falls back to DB (fail-closed computation, not fail-open). |
| Worker outage | Lock still enforced (computed from timestamps); only emails/invoices are delayed. |
| Cache invalidation fails after commit | Staleness bounded by `ENTITLEMENT_CACHE_SECONDS` (60s) and by `valid_until`. Log and raise an alert on invalidation failure instead of 500-ing after a committed change. |

## 7. Failure modes

| Component down | Effect | Recovery |
|---|---|---|
| Postgres | All tenant and console requests fail (closed) | Standard DB HA |
| Redis | Slower entitlement checks (DB each time); sockets not notified instantly, ping re-check still closes them | Automatic on recovery |
| Billing worker | No reminders/invoices/emails; access transitions still correct | Sweep is idempotent; catches up |
| Console unreachable | Cannot change terms; existing terms keep running and expiring | — |

## 8. Rollout (no big bang)

1. **Migration**: `grace_days` column. Safe and additive. The G9 sweep fix ships here too (it only stops free time being added).
2. **Ship the gates behind `SUBSCRIPTION_HARD_LOCK=false`**. Login/WS/device/lease checks apply to suspended orgs immediately (no behaviour change for paying customers). Post-grace stays READ_ONLY while the flag is off.
3. **Console**: Set-duration dialog, access card, and a "would be locked if hard lock were on" view, so operators can fix legitimate businesses' dates first. It covers post-grace, no-subscription, cancelled/paused, and **₹0 subscriptions that currently self-renew** (G9 already affects them today). Give legacy open-ended businesses real end dates.
4. **Clients**: lock screen in api-client and the three apps, published through EAS update and a desktop build.
5. **Flip `SUBSCRIPTION_HARD_LOCK=true`**, then remove the flag in a later release.

Reversibility: steps 1–4 are two-way doors. Step 5 is reversible by flag until the flag is removed.

**Before deploying slice 3 (run against production, read-only).** The ₹0 fix applies on deploy whatever the flag says. A free business with an end date and auto-renew on has been renewing itself; after deploy it stops, and once grace runs out it goes read-only (locked after step 5). Each business listed needs a term set, or to be made open-ended:

```sql
SELECT o.name, o.slug, s.status, s.current_period_end, s.price_amount, s.pending_price_amount
FROM subscriptions s JOIN organizations o ON o.id = s.organization_id
WHERE s.auto_renew AND s.current_period_end IS NOT NULL
  AND s.status IN ('active', 'past_due')
  AND (CASE WHEN s.pending_billing_term IS NOT NULL THEN COALESCE(s.pending_price_amount, s.price_amount)
            ELSE s.price_amount END) <= 0
ORDER BY s.current_period_end;
```

Open renewal invoices that earlier `/extend` calls left pointing at a period that no longer exists (set-term voids these only for moves made after this release). Void each unpaid one from the console; settle any partly paid one by hand:

```sql
SELECT i.number, o.name, i.period_start, s.current_period_end, i.amount_due, i.amount_paid
FROM invoices i
JOIN subscriptions s ON s.id = i.subscription_id
JOIN organizations o ON o.id = i.organization_id
WHERE i.kind = 'renewal' AND i.status = 'open'
  AND (s.current_period_end IS NULL OR i.period_start <> s.current_period_end)
ORDER BY o.name;
```

## 9. Test plan (minimum, in `tests/modules/`)

- Freeze time at `end + grace − 1s` → FULL; at `+1s` → every principal refused: REST GET, REST POST, password login, PIN login, staff-picked PIN login, WS connect, open WS closed within one ping, `/auth/roster`, `/auth/device`, lease, print station.
- Wrong password for a suspended org → identical 401 body to an active org.
- Lease `exp` ≤ `access_ends_at`; refused inside the 15-minute window.
- `PUT …/term`: past date → 422; > 5y → 422; stale `version` → 409; shortening without step-up → 403; with step-up → 200 plus an alert row; `read_only` role → 403; `billing` role open-ended → 403.
- Each change writes exactly one audit row, and `audit-logs/verify` still passes.
- ₹0 subscription with an end date and `auto_renew` true in the DB: run the sweep past the end → no PAID invoice, period not advanced, business locks after grace.
- Move the end date with an open unpaid renewal invoice → it is voided; with a partial payment → 409.
- set-term on a cancelled subscription → 409 `use_activate`; on a suspended org → date changes, still BLOCKED.
- Flag off: a READ_ONLY business can still log in (password and PIN).
- Locked business: owner login 403 carries `ended_at` + `support_contact`; cashier/manager login 403 carries `{reason: "inactive"}` only. The same holds mid-session.
- `subscription_notice`: null for every non-owner; for an owner, null with > 14 days left, `ending_soon` at ≤ 14, `in_grace` after the period end.
- `/me/subscription`: owner + password → 200; owner via PIN → 403 `password_login_required`; manager/cashier/waiter → 403; works while READ_ONLY; never returns another org's data.
- `/me/entitlements` no longer contains any date or term field, for any role.
- Cache: change term → the next tenant request reflects it without waiting for TTL.
- Missing subscription → BLOCKED.
- Flag off → post-grace READ_ONLY (regression guard for rollout).

## 10. Implementation slices (for Staff Engineer / EM)

1. Backend core: migration, `_evaluate_subscription`, `Entitlements.block_reason/access_ends_at`, error codes, flag. Tests for the table in §5.3. **Done** (`tests/modules/test_subscription_lock.py`). The billing sweep and `apply_renewal` also read `grace_days` via `entitlements.grace_end`, so the gate and the sweep agree; expiry emails say "locked" when the flag is on.
2. Backend gates: login, WS (connect + ping), `load_device`, lease cap, sweep `revoked=True` on lock. Tests in §9. **Done** (`tests/modules/test_subscription_gates.py`). The device gate sits in `require_device` (roster, `/auth/device`, lease), so a locked business's device gets `organization_suspended` / `subscription_ended` before the lease checks. Role-tailored refusals (§5.4) apply at sign-in and mid-session; `PLATFORM_SUPPORT_CONTACT` is the owner's contact line. A failed ping-time check skips that round rather than ending the socket's checks.
3. Backend console API: `set_subscription_term`, `open-ended`, schemas, audit/alerts, approvals wiring, `/extend` as a wrapper, stale-invoice voiding. Billing sweep and `apply_renewal` fixes for G9. **Done** (`tests/modules/test_subscription_term.py`). Notes for slice 4: shortening is judged on the **lock instant** (end + grace), so cutting `grace_days` also needs step-up and approval; a shortening that needs approval returns 202 with the approval, both outcomes are replayed by the idempotency key; the service refuses (409 `stale_version`) a shortening the route did not clear. `/extend` keeps `auto_renew` as it was and still refuses open-ended subscriptions (422 `open_ended`). The sweep's rule is `billing_service.renews_itself`: auto-renew on **and** a renewal price above ₹0. The stale-invoice void is recorded in the term change's own audit row (`after.voided_invoice`) plus an `invoice_voided` event, so each change is still one audit row. The same shortening rule (`org_service.shortens_access`) now also gates `PUT …/subscription`: a plan, term or price change effective now on a paid subscription restarts the period, and when that ends access earlier (yearly to monthly mid-year, or a first end for an open-ended subscription, where even `next_renewal` applies now) it needs step-up and four-eyes (approval action `subscription.shortening_change`). Scheduling for the next renewal, trials, and limit or auto-renew changes are never a shortening. Removing an end always needs a second super admin when one exists, even with `PLATFORM_FOUR_EYES` off (`approvals_service.gate(always=True)`). `OrganizationDetail` now returns `access_ends_at` and `block_reason`, and `SubscriptionRead` returns `grace_days`, for the slice 4 dialog.
4. Console UI: Access card, Set duration dialog, list filters, would-lock count. **Done** (`apps/platform-console/src/access.ts` for the wording and the preview arithmetic, `src/pages/access.tsx` for the card and dialogs; `tests/modules/test_subscription_access_views.py`). The console no longer uses `/extend`. The card says "Read-only: subscription ended …" instead of "Locked" while the hard lock is off. Backend additions: `GET /platform/organizations?access_state=ending_soon|in_grace|locked|no_end_date`, which runs the gate's own rule (`entitlements.evaluate_access`, now also used by `compute_entitlements`) over the matching businesses rather than restating it in SQL; `locked` means the subscription ended, so with the flag off it is the "would be locked" list, and suspended businesses are found by status instead. List rows carry `access`, `access_ends_at` and `block_reason`. `OrganizationDetail` gains `default_grace_days` (for the exact lock instant) and, while a business is suspended, `when_enabled` (the access enabling it would give). Gap: a business with no subscription row shows as locked, but no console action can give it one yet.
5. Clients: api-client `AccessBlockedError` + callback; lock screens in pos-app, admin-app, desktop-fashion (role-tailored text comes from the server). **Done for api-client, pos-app and admin-app; not possible for desktop-fashion as it stands** (`packages/api-client/tests/accessBlocked.test.ts`). Notes:
   - **`desktop-fashion` has no lock.** It is a standalone offline app: its own SQLite database, local PINs, no network calls, token or lease. It never hears from the server, so no lock code can reach it and a suspended business keeps using it. Locking it needs an activation or lease design first.
   - `onAccessBlocked(error)` passes the whole `AccessBlockedError` (an `ApiError` with `reason`, `endedAt`, `supportContact`). It also fires for calls without a session (sign-in, device routes).
   - WS close `4403` also means "not your branch or topic", so the realtime client asks `GET /staff/me` before reporting a lock. `access.revoked` is always reported unless that call already reported it. No app uses the realtime client yet, and its URL (`/ws/channels/…`) and missing auth message do not match `app/realtime/router.py`.
   - "Try again": the POS asks `GET /staff/auth/device` with the device token (the device stays linked). The admin app has no credential once the token is dropped, so it signs in again: with what was typed when refused at sign-in, through the sign-in form when locked mid-session.
   - A manual suspend bumps `token_version`, so a running session first gets a 401 and is signed out. The POS then shows the lock from the roster call, the admin app at the next sign-in.
   - No app stores an offline lease yet (`getOfflineLease` has no callers). When offline billing stores one, `lockStore.block` in pos-app must remove it.
5b. Owner view: `subscription_notice` on login, `/me/subscription`, trimming `/me/entitlements`, api-client `getSubscription`, and the admin-app profile card plus login banner.
6. Rollout: backfill end dates, flip flag.

Slices 1→2→3 are sequential (same files). Slice 4 depends on 3's contract. Slice 5 depends only on the error codes from slice 1 and can run in parallel with 3–4. Slice 5b depends on slice 1 (`access_ends_at`) and slice 2 (login gate). It touches `ProfileScreen.tsx`, which has uncommitted local work, so land or commit that first.
