# Vanox ERP — API server

**Proprietary and confidential.** © Vanox Dynamics. All rights reserved. Not open source: do not copy, share or publish
any part of this repository without written permission.

The FastAPI server behind every Vanox app (POS, admin, platform console). Multi-tenant SaaS billing for restaurants, cafés,
grocery, retail, apparel and hardware shops, with Pine Labs and Worldline card/UPI terminals.

- Code: `services/api-fastapi` (FastAPI, SQLAlchemy async, Alembic)
- Needs: PostgreSQL 16, Redis 7, Python 3.11+ (or Docker)
- Two processes: **API** (`uvicorn app.main:app`) and **billing worker** (`python -m app.cli run-billing --loop`)

**How it works:** one central server, every business is a tenant. Set the server up once; after that, new customers are
created in the platform console. Their business type presets the workflow, and their plan and modules decide what they can
use, so nothing is installed per customer. The only per-customer server setting is terminal payments (`PINELABS_*`,
`WORLDLINE_*`).

---

## Run locally

```bash
docker compose up -d                 # postgres, redis, API on :8000 (auto-migrates, auto-reloads), billing worker
```

Or run the API outside Docker (Postgres and Redis still from compose):

```bash
docker compose up -d postgres redis
cd services/api-fastapi
python -m venv venv
venv/bin/python -m pip install -e ".[dev]"     # Windows: .\venv\Scripts\python
cp .env.example .env
venv/bin/python -m alembic upgrade head
venv/bin/python -m uvicorn app.main:app --reload --port 8000
```

API docs: http://localhost:8000/docs. `.env.example` is for local use only.

**Demo data** (local databases only, API must be running):

| Script | Business | Owner sign-in | POS PIN |
|---|---|---|---|
| `python -m scripts.seed_preview` | Spice Route (restaurant) | `owner` / `preview-owner-2026` | 4821 |
| `python -m scripts.seed_shop` | Fresh Mart (grocery; `SHOP_CATEGORY=cafe\|retail`) | `shopowner` / `preview-shop-2026` | 5831 |
| `python -m scripts.seed_apparel` | Kavya Fashions (apparel) | `dressowner` / `preview-dress-2026` | 6142 |
| `python -m scripts.seed_hardware` | Sri Balaji Hardware (hardware) | `hwowner` / `preview-hardware-2026` | 7253 |
| `python -m scripts.seed_platform_admin` | Platform console operator | `preview-ops@example.com` / `preview-console-2026` + TOTP | — |

`seed_apparel` and `seed_hardware` default to `API_URL=http://127.0.0.1:8010`; set `API_URL` if your API is on 8000.

## Tests

```bash
cd services/api-fastapi
venv/bin/python -m pytest -q          # needs Postgres and Redis; uses its own test database
```

## Production

```bash
docker compose --env-file .env.prod -f docker-compose.yml -f docker-compose.prod.yml up -d --build
docker compose --env-file .env.prod -f docker-compose.yml -f docker-compose.prod.yml run --rm api-fastapi alembic upgrade head
```

The prod override publishes no database ports, binds the API to `127.0.0.1` behind nginx, drops source mounts and
`--reload`, and refuses to start without every secret. Migrations are a separate step, not run on start.

Required in `.env.prod` (git-ignored, `chmod 600`): `SECRET_KEY`, `PIN_PEPPER`, `PLATFORM_SECRET_KEY`,
`PLATFORM_ENCRYPTION_KEY`, `PLATFORM_IP_ALLOWLIST`, `POSTGRES_PASSWORD`. Payments: `PINELABS_*` (cloud; production only)
and `WORLDLINE_*` (terminal push and UPI/BharatQR aggregator). Full list with comments: `services/api-fastapi/.env.example`.

## Admin commands

Run from `services/api-fastapi` as `python -m app.cli <command>`:

| Command | Does |
|---|---|
| `create-owner --username --full-name --branch-code [--org-slug --org-name]` | first owner of a business |
| `create-platform-admin --email --full-name` | platform console operator (prints the authenticator key) |
| `reset-platform-admin-2fa --email` | break-glass: re-enrol an operator's authenticator |
| `run-billing [--loop]` | subscription renewal sweep (the billing worker) |
| `verify-audit` | check the audit-log hash chain (exit 1 if tampered) |
| `dispatch-alerts` | retry undelivered security alerts |
| `rotate-encryption-key` | re-encrypt stored secrets under the current key |

## Docs

- [docs/api.md](docs/api.md) — auth, idempotency, errors, WebSockets, terminal payments, subscription billing
- [docs/operations.md](docs/operations.md) — deployment checklist, alerts, key rotation, incidents, RLS checks
- [docs/hosting-console.md](docs/hosting-console.md) — server and platform-console hosting
- [docs/hosting-web.md](docs/hosting-web.md) — web portal and web tills: building, hosting, billing without internet
- [docs/retail-modules/](docs/retail-modules/00-foundation.md) — apparel and hardware modules
- [docs/pos-devices/02-pinelabs-integration.md](docs/pos-devices/02-pinelabs-integration.md) — Pine Labs

## Troubleshooting

| Problem | Fix |
|---|---|
| `ConnectionRefusedError` | Postgres or Redis not running: `docker compose up -d postgres redis` |
| Port 5432 in use | a local Postgres is running; use it via `DATABASE_URL` or stop it |
| App says "Cannot reach the server" | API down, or the app's origin missing from `ALLOWED_ORIGINS` |
| Phone cannot reach the API | run uvicorn with `--host 0.0.0.0` and open port 8000 in the firewall |
