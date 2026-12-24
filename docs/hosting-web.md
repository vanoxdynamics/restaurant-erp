# Hosting the web portal and the web tills

Three websites are built from the same code as the Android apps. They are plain files: any static host works (Cloudflare Pages, Netlify,
nginx, cPanel). Only the files are hosted here. The API, the database and the workers stay where they are.

| Site | For | Build output | Example address |
| --- | --- | --- | --- |
| `portal` | owners and managers | `apps/admin-app/dist/web` | `https://portal.yourdomain.com` |
| `shop` | tills of cafés and shops | `apps/pos-app/dist/shop` | `https://till.yourdomain.com` |
| `counter` | the restaurant's counter | `apps/pos-app/dist/counter` | `https://counter.yourdomain.com` |

Give each site **its own hostname**, at the root (`/`), with **HTTPS**. A folder such as `yourdomain.com/till` does not work. Without HTTPS
the till cannot be saved for use without internet.

Choose the till's hostname once. A till's link and its unsent offline sales belong to that address in that browser; at a new address
every till must be linked again.

## 1. Prepare the API (once)

Do these in order. The sites do not work properly with the older API version.

1. **Back up the database**, then deploy the current API code.
2. **Run the migrations** as the database owner. `python -m alembic upgrade head`, then `python -m alembic current` must print `e1a7c4d9b625`.
3. **Let the API's own database role use the new tables**, or refunds and offline sales fail with a permission error:

   ```sql
   GRANT SELECT, INSERT, UPDATE, DELETE ON card_machines, aggregator_transactions, bill_refunds, offline_sales TO <that role>;
   ```

4. **Allow the new addresses.** Add them to `ALLOWED_ORIGINS`, separated by commas, exactly as the browser shows them: `https://`, no
   slash at the end, never `*`. Restart the API.

   ```env
   ALLOWED_ORIGINS=https://portal.yourdomain.com,https://till.yourdomain.com,https://counter.yourdomain.com
   ```

   Keep the addresses that are already there and still in use.

## 2. Build

```bash
pnpm install --frozen-lockfile
pnpm build:web                 # all three, about two minutes
pnpm build:web shop            # or one of: portal, counter, shop
```

The API address is fixed at build time: `https://erpapi.vanoxdynamics.com` unless you set `API_URL`. Use `API_URL=/` if the web server
forwards `/api/` and `/ws/` to the API on the same hostname.

To try a build on this computer: `node tools/web/preview.mjs apps/pos-app/dist/shop 8095`. That address must be in the API's
`ALLOWED_ORIGINS` too.

## 3. Upload

**Cloudflare Pages or Netlify.** Create one project per site, upload the output folder, and add the hostname. The caching and security
headers are in the `_headers` file inside the folder.

**nginx.** Copy the folder to the server and use one server block per site:

```nginx
server {
    listen 443 ssl http2;
    server_name till.yourdomain.com;
    # ssl_certificate lines are added by certbot
    root /srv/till;

    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;
    add_header Referrer-Policy no-referrer always;
    add_header Strict-Transport-Security "max-age=31536000" always;
    add_header Cache-Control $web_cache always;

    location = /_headers { return 404; }
    location / { try_files $uri $uri/ =404; }
}
```

with this once, outside the server blocks:

```nginx
map $uri $web_cache {
    default     "no-cache";
    ~^/static/  "public, max-age=31536000, immutable";
}
```

The host must not keep old copies of `index.html` and `service-worker.js`, or tills stay on an old version.

**Updating.** Build and upload again. A till changes to the new version when it is next opened or reloaded with internet. Update the
API first, then the sites.

## 4. Set up a till

1. Open the till's address in Chrome or Edge on the counter computer, and install it (the install icon in the address bar) so it opens
   in its own window.
2. In the portal, open **Team**, choose **Link a device**, and type the code on the till.
3. Set up printing (below).

Use one browser profile per till, never a private window, and do not let a "clean on exit" tool clear its data.

## 5. Billing without internet

It covers **quick sales in grocery and general shops, on the web till**. To switch it on, all three are needed:

1. **Platform console:** give the business the *Offline billing* module.
2. **Portal > Settings > Offline billing:** switch it on and set the limits (hours, number of sales, cash).
3. **The same card, under tills:** switch on each till that may do it.

Then open the till with internet once and let the cashier sign in. That saves the prices, the permission and the sign-in.

| Without internet | |
| --- | --- |
| Works | Opening the till, the last cashier signing in, scanning and weighing, billing, printing |
| Payments | Cash. UPI QR: the cashier must see the money arrive before confirming. Card: taken on the card machine, slip number typed in |
| Waits for the internet | Automatic card charges through Pine Labs, discounts, voids and refunds, split payments, open bills, opening or closing the day |
| Not covered | Restaurants, cafés with kitchen tickets or tokens, clothes and hardware shops, the Android app |

- Bills use the till's own number series, for example `FM1A/2627/00001`. Sales are sent when the internet returns, and one sale is never
  counted twice. **Ask your accountant to confirm the separate series before going live.**
- A sale that needs a look (for example, one made after the permission ran out) is listed in the portal's offline billing card.
- Unsent sales exist **only in that browser**. Clearing its data, or a broken disk, loses them. Close the day only after they are sent;
  the till refuses to close it before.
- A bill already started online when the connection drops is finished from *Open bills* when it is back.

## 6. Known limits, and what to do about them

| Limit | What to do |
| --- | --- |
| A browser shows a print dialog for every receipt | Start Chrome with `--kiosk-printing` and the receipt printer as the default printer. It then prints without asking |
| A browser cannot talk to a card machine by cable or Bluetooth | Keep the Android app on Pine Labs devices. On the web, charge through the Pine Labs cloud, or type the slip number |
| Opening the cash drawer | Set the printer's driver to open the drawer after printing |
| Safari deletes a site's data after a week without use | Use Chrome or Edge for tills |
| Silent printing, drawer and scales become a must | The same web code can be packaged as a Windows app later. Nothing built now is lost |

## 7. Before real customers use it: the API's mode

Run the API with `ENVIRONMENT=production`, and with `SECRET_KEY`, `PIN_PEPPER`, `PLATFORM_SECRET_KEY` and `PLATFORM_ENCRYPTION_KEY` each set to its own
random value. It refuses to start if one is missing. Changing `PIN_PEPPER` stops every staff PIN until it is reset, so plan it for a quiet
hour (see [operations.md](operations.md), section 1).

## 8. Check it

1. `https://erpapi.vanoxdynamics.com/health/ready` answers, with `"rls": "enforced"`.
2. Each site opens and you can sign in. "Cannot reach the server" means the address is missing from `ALLOWED_ORIGINS`.
3. On a shop till: sign in, switch the Wi-Fi off, **reload the page**, sign in again, make a small cash sale and print it. Switch the Wi-Fi
   on: the notice about waiting sales goes away and the sale is in the portal.
