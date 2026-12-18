# Hosting the platform console on a server

Step by step, for one Ubuntu server running Docker, with nginx on the host. Background and the reasons behind each
setting are in [operations.md](operations.md) (sections 1 and 9).

The console is a static site. Its API calls go to `/api/...` on **the same hostname**: the sign-in cookies only work that
way. nginx serves both: the files, and `/api/` forwarded to the API container.

## 1. Server (once)

```bash
# SSH: keys only. In /etc/ssh/sshd_config set PasswordAuthentication no, PermitRootLogin no; then:
sudo systemctl restart ssh

sudo apt update && sudo apt install -y nginx certbot python3-certbot-nginx unattended-upgrades
sudo ufw default deny incoming && sudo ufw allow 22 && sudo ufw allow 80 && sudo ufw allow 443 && sudo ufw enable
```

Install Docker Engine with the Compose plugin (v2.24 or newer). Docker bypasses ufw, which is why
`docker-compose.prod.yml` publishes no database ports and binds the API to `127.0.0.1` only.

Point a DNS record such as `console.yourdomain.com` at the server.

## 2. Secrets

At the repo root on the server, create `.env.prod` (git-ignored). Generate each secret separately with
`openssl rand -base64 48`; each must be unique and 32+ characters, or the API refuses to start.

```env
POSTGRES_PASSWORD=...
SECRET_KEY=...
PIN_PEPPER=...
PLATFORM_SECRET_KEY=...
PLATFORM_ENCRYPTION_KEY=...
PLATFORM_IP_ALLOWLIST=203.0.113.10/32,198.51.100.0/24   # office / VPN addresses, comma-separated
DB_SET_ROLE=app_role
# Optional: PLATFORM_ALERT_WEBHOOK_URL=https://...  PLATFORM_ALERT_WEBHOOK_SECRET=...
```

```bash
chmod 600 .env.prod
```

Keep a copy of `.env.prod` in your password manager. Losing `PIN_PEPPER` breaks every staff PIN; losing
`PLATFORM_ENCRYPTION_KEY` breaks every operator's authenticator.

## 3. Start the backend

Use this alias for every compose command below:

```bash
alias dc='docker compose --env-file .env.prod -f docker-compose.yml -f docker-compose.prod.yml'
```

```bash
dc up -d --build postgres redis
dc run --rm api-fastapi alembic upgrade head      # migrations run as the database owner
```

Create the API's own role (no superuser, so row-level security applies). Run once, and run the `GRANT` lines again after
any migration that adds tables:

```bash
dc exec -T postgres psql -U postgres -d restaurant_erp <<'SQL'
CREATE ROLE app_role NOLOGIN;
GRANT app_role TO postgres;
GRANT USAGE ON SCHEMA public TO app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_role;
REVOKE UPDATE, DELETE, TRUNCATE ON platform_audit_logs FROM app_role;
SQL
```

```bash
dc up -d --build
curl -s http://127.0.0.1:8000/health/ready        # must show "rls": "enforced"
```

## 4. Build and copy the console

```bash
pnpm install --frozen-lockfile
pnpm --filter @restaurant-erp/platform-console build
sudo mkdir -p /srv/platform-console
sudo rsync -a --delete apps/platform-console/dist/ /srv/platform-console/
```

Repeat these three commands for every console update.

## 5. nginx and HTTPS

Create `/etc/nginx/sites-available/console`:

```nginx
server {
    listen 80;
    server_name console.yourdomain.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name console.yourdomain.com;
    # ssl_certificate lines are added by certbot

    # Only the office / VPN may reach the console at all (same addresses as PLATFORM_IP_ALLOWLIST).
    allow 203.0.113.10/32;
    deny  all;

    server_tokens off;
    client_max_body_size 256k;

    root /srv/platform-console;
    location / { try_files $uri /index.html; }

    location /api/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;    # overwrite, never append
        proxy_set_header X-Forwarded-Proto https;
    }

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;
    add_header Referrer-Policy no-referrer always;
}
```

```bash
sudo ln -s /etc/nginx/sites-available/console /etc/nginx/sites-enabled/
sudo certbot --nginx -d console.yourdomain.com
sudo nginx -t && sudo systemctl reload nginx
```

If the same server also has a **public** hostname for the POS apps' API, add this to that server block so the platform
API is only reachable through the console hostname:

```nginx
location /api/v1/platform/ { return 404; }
```

## 6. First operators

```bash
dc exec api-fastapi python -m app.cli create-platform-admin --email you@example.com --full-name "Your Name"
```

It prints the authenticator key and recovery codes **once**: save them in a password manager. Create a second super
admin straight away. Once there are two, set `PLATFORM_FOUR_EYES=true` in `.env.prod` and run `dc up -d`.

## 7. Check before go-live

- [ ] `https://console.yourdomain.com` loads, sign-in works, and the padlock shows a valid certificate.
- [ ] From an address outside the allowlist (a phone on mobile data) the console returns **403**.
- [ ] From another machine, `nmap -p 5432,6379,8000 <server-ip>` shows all three closed.
- [ ] Security > audit log shows your **real** IP, not `172.30.0.1`. If it shows 172.30.x, set
      `FORWARDED_ALLOW_IPS` in `.env.prod` to the address shown, then `dc up -d`.
- [ ] `curl -s http://127.0.0.1:8000/health/ready` shows `"rls": "enforced"`.

## 8. Keep it running

Add to the server's crontab (`crontab -e`), adjusting the path:

```cron
*/5 * * * * cd /opt/restaurant-erp && docker compose --env-file .env.prod -f docker-compose.yml -f docker-compose.prod.yml exec -T api-fastapi python -m app.cli dispatch-alerts
0 3 * * *   cd /opt/restaurant-erp && docker compose --env-file .env.prod -f docker-compose.yml -f docker-compose.prod.yml exec -T api-fastapi python -m app.cli verify-audit
30 2 * * *  cd /opt/restaurant-erp && docker compose --env-file .env.prod -f docker-compose.yml -f docker-compose.prod.yml exec -T postgres pg_dump -U postgres -Fc restaurant_erp > /var/backups/erp-$(date +\%F).dump
```

- Copy `/var/backups` off the server (another machine or object storage); a backup on the same disk is not a backup.
- The billing worker runs on its own (`billing-worker` container).
- Monthly: `sudo apt upgrade`, then `git pull && dc up -d --build` and rebuild the console (step 4).
- Yearly: rotate `PLATFORM_SECRET_KEY` and `SECRET_KEY` (everyone signs in again; nothing breaks).
