# Architecture decisions — index

## Active features

| Slug | Description | Status |
|---|---|---|
| [subscription-access-control](subscription-access-control.md) | Console-controlled on/off and duration for a whole business; hard lock after grace; close every enforcement gap | Approved — ready for implementation |

## Cross-cutting principles

- **One entitlement gate.** `app/core/entitlements.get_entitlements` is the only place that decides whether a tenant may act. Every principal type (staff token, device token, socket, offline lease) goes through it; no route grants tenant access on its own.
- **Server-side enforcement, server time.** Client checks are presentation only; client clocks are never trusted.
- **Fail closed.** Missing data (no subscription, Redis down → DB path) never widens access.
- **Platform and tenant are separate trust domains.** Separate tables, signing keys, tokens, cookies and network guard for `/platform`.
- **Every operator change is locked, versioned, idempotent and audited** (row lock + `version` + Idempotency-Key + hash-chained audit + `commit_and_notify`).

_Note: `.10x/` was created by the architect role; the full `/10x-team` discovery pass has not been run on this repo yet._
