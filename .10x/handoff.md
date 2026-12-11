# Handoff

## Current Handoff

From: principal-architect → To: staff-engineer, engineering-manager · 2026-12-11
Feature: `subscription-access-control`
Design: `.10x/decisions/architect/subscription-access-control.md`

Summary: extend the existing entitlement gate rather than building a new system. After the grace window, a business moves to **BLOCKED** (it was read-only). Every principal is gated: login, WebSocket connect and ping, device routes, and the offline lease capped to the access end. A new console endpoint `PUT /platform/organizations/{id}/subscription/term` takes an exact end date or presets, plus per-business grace days. Shortening needs step-up; open-ended needs super admin with four-eyes. Clients get a lock screen whose message depends on the role (owners see dates and the support contact; staff see 'contact the owner'). Owners get a `subscription_notice` (ending soon / in grace) on login and an owner-only `GET /me/subscription` shown in the admin-app profile. Date and term fields are removed from `/me/entitlements`. The design also fixes a confirmed bug: a ₹0 subscription with `auto_renew` renews itself for free forever (G9). Rollout goes behind `SUBSCRIPTION_HARD_LOCK`.

Components touched: `app/core/entitlements.py`, `app/core/auth.py`, `app/modules/staff/service.py`, `app/realtime/router.py`, `app/modules/devices/service.py`, `app/modules/platform/{org_service,orgs_router,billing_service}.py`, one Alembic migration, `apps/platform-console`, `packages/api-client`, `apps/{pos-app,admin-app,desktop-fashion}`.

Order: slices 1→2→3 sequential; 4 after 3; 5 parallel once error codes (slice 1) land; 5b after 1–2; 6 last.

Open items: design approved 2026-12-11. The future offline-sync endpoint must follow the constraint in §5.6.

## Handoff History

(none)
