# API reference

FastAPI service in `services/api-fastapi`: REST under `/api/v1`, authenticated WebSockets, SQLAlchemy 2 (async), Pydantic v2,
Redis for idempotency, rate limits and realtime fan-out. Interactive docs at `http://localhost:8000/docs` (disabled when
`ENVIRONMENT=production`). Health: `/health` (liveness) and `/health/ready` (database and Redis; 503 when either is down).

How to run it: see the [README](../README.md).

## Configuration

See `services/api-fastapi/.env.example`. Outside `development`/`test`, `SECRET_KEY` and `PIN_PEPPER` must be unique
values of 32+ characters and `DEBUG` must be false, or the app refuses to start.

## Authentication

Every API route requires `Authorization: Bearer <token>` except the two login routes.

- `POST /api/v1/staff/auth/login` — username + password (owners, managers).
- `POST /api/v1/staff/auth/pin` — `{staff_id, pin}` with the linked tablet's `X-Device-Token` (401 `device_not_linked` /
  `device_revoked` without a valid one). The branch is the device's; a `branch_id` in the body that differs is refused. The PIN
  is checked against the person picked on the 'who is working' screen only.

Both are rate limited (5 failures → 5-minute lockout, `429` with `Retry-After`); PIN failures count per person and per tablet.

Ending sessions:

- `POST /api/v1/staff/auth/logout` — signs out the session whose bearer token is sent: that token stops working at once (REST
  and live sockets), the person's other sessions carry on. Always `204`, also with no or an invalid token, and it works for a
  locked business or a temporary-password hold.
- `POST /staff/{id}/revoke-sessions` (managers) ends every session of a person. So do deactivating them, changing their role
  or branch, resetting their password, and resetting their PIN (except your own PIN, which keeps your session).
- An open WebSocket is re-checked at every server ping and closes with `4401` once its session has ended.

A forgotten password: an owner (or a manager, for lower roles) calls `POST /staff/{id}/reset-password`, and a locked-out owner
is reset from the platform console (`POST /platform/organizations/{id}/owner-password-reset`, support or super admin with a
fresh step-up). Either returns a temporary password once, ends the person's sessions and lifts their username lockout. A
temporary password holds back password sessions (403 `password_change_required`) until `POST /staff/auth/change-password`;
PIN sessions on the till are not held. Manager screens
(staff management, analytics) require a password login, not a PIN session. Sensitive actions
(voids, cancellations, large discounts) by non-managers take a manager's `approver_pin`.

## Idempotency

`POST /orders`, `POST /kots/fire`, `POST /billing/bills`, `POST /billing/bills/{id}/payments` and
`/split-payments` require `X-Idempotency-Key` (8–100 chars, unique per logical request).

- Retrying with the same key and body returns the original status and body (`Idempotent-Replay: true`).
- Same key with a different body → `422 idempotency_key_reused`.
- A request still in progress → `409 request_in_progress`.
- A failed request releases its key, so the client can retry.

## Errors

All errors use one envelope: `{"error": {"code": "...", "message": "...", "details": {...}}}`.
Stale optimistic-lock versions return `409` with `details.current_version`.

## Document numbers

Allocated transactionally in Postgres (`document_counters`), per branch:
`ORD-BLR1-20261028-0001`, `KOT-BLR1-20261028-0001` (daily, branch-local date) and bills
`BLR1/2627/000001` (per Indian financial year, ≤16 characters for GST).
Dress and hardware shops also number credit notes `CN/BLR1/2627/000001` and estimates `EST/BLR1/2627/000001`, each its own
series per financial year.

## WebSockets

`ws://host/ws/branches/{branch_id}/{topic}` with `topic` one of `orders`, `kots`, `tables`,
`billing`, `catalog`.

1. Within 5 s send `{"type": "auth", "token": "<JWT>"}`.
2. Server replies `{"type": "ready", ...}` or closes with `4401` (bad/missing token) or `4403`
   (no access to the branch or topic).
3. Events arrive as `{"type": "kot.fired", "branch_id", "entity_id", "data", "ts"}`.
   Send `{"type": "ping"}` to get `{"type": "pong"}`; idle sockets close after 60 s.

Delivery is best-effort: after reconnecting, refetch state over REST. Events fan out across
workers through Redis pub/sub and are only published after the database commit.

## Counter device and card terminals

- **Print station.** The counter device prints with its device token (`X-Device-Token`, issued by `POST /staff/devices/link`)
  instead of a person's session: `GET /kots/station/print-queue`, `GET /kots/station/{id}/slip`, `POST /kots/station/{id}/printed`
  (needs `X-Idempotency-Key`). Staff equivalents: `GET /kots/print-queue`, `POST /kots/{id}/slip/printed`.
- **KOT and bill printing.** `GET /kots/{id}/slip` and `GET /billing/bills/{id}/receipt` return `rows` (style, align, text) for
  58 or 80 mm paper (`width`), or `format=text|html` (slips also `escpos`).
- **Terminal payments (Pine Labs).** `POST /billing/bills/{id}/terminal-payments` saves a card/UPI payment as `pending` with a
  10-character `billing_ref_no`; `POST /billing/payments/{id}/complete` records the terminal's answer (approved or declined; safe
  to repeat); `POST /billing/payments/{id}/reverse` voids it the same day (manager approval; `check_only: true` validates first).
  While a payment is pending, other tenders and voiding the bill are refused (`409 terminal_payment_pending`).
  `GET /billing/unfinished-payments` lists the branch's pending ones across restaurant bills and shop sales; the billing worker
  also asks Pine Labs about them every minute and records final answers.
  Details: [pos-devices/02-pinelabs-integration.md](pos-devices/02-pinelabs-integration.md).
- **Refunds.** `POST /billing/bills/{id}/refunds` (manager approval, `X-Idempotency-Key`) records money given back on a paid bill:
  `amount`, `refund_mode` (`cash`, `card`, `upi`; the last two need `reference_id`), `reason`. It moves no money itself. The bill stays
  `paid` with `refunded_amount`; the refund gets a credit note number and counts on the day it is made (Z-report `*_refunded`, and
  cash leaves that day's drawer). Errors: `409 not_refundable`, `422 refund_too_large`. A refunded bill's payments can no longer be
  reversed (`409 bill_refunded`).
- **UPI QR.** `GET /billing/bills/{id}/upi-qr`, `/apparel/sales/{id}/upi-qr`, `/hardware/sales/{id}/upi-qr` (optional `amount`) return a
  payment link to the branch's UPI ID and the code as `qr_rows`. Nothing is recorded: the cashier enters the UTR. Owners set the ID
  with `PATCH /floor/branches/{id}` (`upi_vpa`, `upi_payee_name`; an empty ID switches it off).
- **Card machines.** `/card-machines` (owners, managers) registers a branch's Pine Labs machines (client ID, store ID) and Worldline
  machines (TID, optional MID), each linked to at most one person. A Pine Labs cloud payment goes to the signed-in person's machine,
  else to the branch's only unlinked one, else (no machine registered in the branch) to the server's `PINELABS_*` machine; otherwise
  `card_machine_not_linked`. A Worldline report is filed under the machine's branch and person. `GET /card-transactions` lists both;
  a Worldline report shows the bill whose hand-keyed payment has its reference and amount.

## Business categories and shops

Each organization has a `category` (`restaurant`, `cafe`, `grocery`, `retail`) that presets six workflow settings:
`table_service`, `kitchen_tickets`, `quick_sale`, `barcode`, `weighed_items`, `tokens`. Only per-business overrides are
stored (`organizations.settings`); `GET /me/entitlements` returns `category` and the effective `settings`. Operators set both
with `POST /platform/organizations` and `PATCH /platform/organizations/{id}` (`category`, `settings`); `GET
/platform/business-categories` lists the presets. Presets live in `app/core/business.py`.

Restaurants and shops use **separate apps**: restaurants the counter and waiter builds of the POS app, cafés and shops the
`retail` build (`apps/pos-app/src/retail`). Each refuses a business of the other kind. On the server, shop-only endpoints live in
their own module (`app/modules/retail`, under `/retail`); catalog, orders, billing, payments and printing are shared.

- **Counter sales.** `order_type: "counter_sale"` is a sale with no table, created with its items. When `tokens` is on it gets a
  daily per-branch `token_number`, printed large on the bill and KOT. Billing a sale when `kitchen_tickets` is off does not
  require firing; when it is on, billing a counter sale fires its KOT in the same transaction. Dine-in and takeaway orders
  keep the old rule (`409 unfired_items`).
- **Kitchen orders (KOT mode).** For restaurants and cafés, `kitchen_tickets` and the `kds` module together give one of
  three modes, returned as `kitchen_mode` by `GET /me/entitlements` (computed, never stored):
  `none` — POS only: `POST /orders/{id}/kots` answers `409 kitchen_tickets_off`, bills take unfired items as they are, and
  kitchen accounts and the kitchen board answer `403 kitchen_tickets_off`;
  `print` — one KOT slip per send, printed by the counter device (`/print-station`); floor staff move tickets on and waiters
  may take payment;
  `screen` — tickets per station on the kitchen display, with kitchen staff accounts.
  Rules about the kitchen (who bills, kitchen accounts, ticket transitions) follow the mode, not the `kds` module alone.
  Operators set it with `PUT /platform/organizations/{id}/kitchen-mode` `{"mode": "none|print|screen", "reason": "..."}`
  (super admin or billing). It writes the `kitchen_tickets` override and the `kds` module override together (an override is
  kept only where the preset or plan differs), records a `kitchen_mode_changed` subscription event and an `org.kitchen_mode`
  audit row, and queues `entitlements.changed` for the business's branches; the apps re-read their entitlements every minute. Errors: `422 no_kitchen_for_business_type` for
  other types, `409 module_disabled_platform_wide` for `screen` while the kitchen display is off platform-wide. Choosing the
  current mode changes nothing. `GET /platform/organizations/{id}` returns `kitchen_mode` and `has_kitchen`. A switch
  closes (marks served) the kitchen-screen tickets still open on orders paid on an earlier business day, which nobody can
  finish and which would come back on the kitchen screen as stale tickets; the audit row's `after.tickets_closed` counts
  them. Today's stay open (in a café, paid before it cooks, they are the kitchen's live queue, back on the screen if it is
  switched on again), and so do tickets of orders still open: outside `screen` the floor marks them served, or a manager
  cancels them.
- **Quantities** are decimals with 3 places (`0.750`). Items not `sold_by_weight` must be whole (`422
  whole_quantity_required`). Responses send whole quantities as JSON integers (`2`), others as numbers (`0.75`).
- **Item fields.** `barcode` and `sku` (unique per business, `409 duplicate_barcode|duplicate_sku`), `hsn_code` (4–8
  digits), `unit` (`pcs`, `kg`, `g`, `l`, `ml`; price is per unit), `sold_by_weight`. Order lines snapshot `unit_snapshot` and
  `hsn_snapshot`; the bill prints units, the per-unit rate of loose items, and HSN codes.
- **Barcode lookup.** `GET /retail/items/lookup?code=` finds the active item by barcode, then SKU (`404 barcode_not_found`).
- **CSV import.** `POST /retail/items/import` (managers) with `{"csv": "...", "dry_run": false}`. Columns: `name`,
  `category`, `price` (required), `gst_rate`, `hsn`, `unit`, `barcode`, `sku`, `sold_by_weight`. Rows update the item with the
  same SKU, else barcode, else name in the same category; missing categories are created. Bad rows are skipped and reported
  as `errors: [{row, errors, data}]` with the file's line number; good rows are saved together. Up to 10,000 rows.

## Dress and hardware shops (shop modules)

Two more categories run their **own** backend modules instead of the shared orders, bills and stock: `apparel` (Dress / footwear
shop, `/apparel`, `app/modules/apparel`) and `hardware` (Hardware / electrical shop, `/hardware`, `app/modules/hardware`). Plan:
[retail-modules/00-foundation.md](retail-modules/00-foundation.md). They reuse sign-in, organizations, branches, staff, shifts and
the cash day, customers, the audit log, idempotency and realtime events.

- **Category guard.** Every route of a shop module answers `404 wrong_business_category` to an organization of another category.
- **Settings.** The six workflow settings have presets for both categories but are not read by their modules; the platform
  console does not offer overrides for them.
- **Cash day.** Shift and cash-day close add each module's net cash (cash taken minus cash refunded) to the expected cash.
- **Audit actions.** `audit_logs.action_type` adds `sale_return`, `price_override` and `credit_limit_override`. Voids, high
  discounts and payment reversals on shop sales use `bill_void`, `high_discount` and `payment_reverse` with `entity_type`
  `apparel_sale` or `hardware_sale`.
- **Apps.** The `retail` build of the POS app opens the module's own counter for these categories; the admin app's Menu tab opens
  the module's catalogue and stock screens.

### Dress shops (`/apparel`)

A **product** is a style ("Oxford Shirt"); a **variant** is one size and colour of it and is what is scanned, sold and counted.
Reads are open to any signed-in staff; every write below is owners and managers only.

- **Settings.** `GET /apparel/settings` (made with the defaults on first read), `PUT /apparel/settings`: `prices_include_tax`,
  `round_to_rupee`, `low_rate` (5.00), `slab_price` (2500.00), `high_rate` (18.00), `return_days` (7). The GST values are
  settings because the government changes them; the owner should confirm them with an accountant.
- **Categories.** `GET`, `POST /apparel/categories`, `PATCH /apparel/categories/{id}` (`name` unique per business ignoring case:
  `409 duplicate_category`; `is_active` to hide).
- **Products.** `GET /apparel/products` (paged; `search`, `category_id`, `include_inactive`), `POST /apparel/products`,
  `GET|PATCH /apparel/products/{id}` (`?branch_id=` adds `on_hand` per variant). A product is created with `sizes` x `colours`
  at one `price` (and `mrp`), or an explicit `variants` list. `tax_mode` is `slab` (the rate follows the price of the piece) or
  `fixed` with `tax_rate` (belts, bags). `style_code` is unique per business (`409 duplicate_style_code`). Products are never
  deleted: `is_active: false`.
- **Variants.** `POST /apparel/products/{id}/variants` adds sizes or colours (a grid skips combinations the style has; a list must
  be new, `409 duplicate_variant`). `PATCH /apparel/variants/{id}` changes price, MRP, SKU, barcode, size, colour or `is_active`
  (`422 price_above_mrp`; `409 duplicate_barcode|duplicate_sku`). Variants list colour by colour, each in the size order typed.
- **Barcodes.** A variant saved without a barcode gets an in-store EAN-13: `29` + a 10-digit counter + check digit
  (`2900000000018`, `2900000000025`, ...). Manufacturer barcodes are kept as typed.
- **Scanner lookup.** `GET /apparel/variants/lookup?code=&branch_id=` returns `{variant, product}` for the active variant with that
  barcode, else SKU (`404 barcode_not_found`).
- **Counter search.** `GET /apparel/catalog/search?q=&category_id=&branch_id=&limit=` (at most 50): active products matching name,
  brand or style code, or a variant's exact SKU or barcode, with stock per variant when `branch_id` is given.
- **CSV import.** `POST /apparel/import` with `{"csv", "dry_run", "branch_id"}`: one row per variant. Columns `style_code`, `name`,
  `category`, `brand`, `hsn`, `size`, `colour`, `mrp`, `price`, `barcode`, `sku`, `gst_rate`, `opening_stock`; required `name`,
  `category`, `size`, `price`. Rows with the same `style_code` (or, without one, the same category and name) are one product;
  `gst_rate` blank means the slab rate, a number a fixed rate (all rows of a product must agree). A row updates the variant with
  the same SKU, else barcode, else size and colour; a code may not move to another variant. Bad rows come back as
  `errors: [{row, errors, data}]`; good rows are saved together; up to 10,000 rows. `opening_stock` (whole pieces) needs
  `branch_id` and is applied only to variants the import creates, as `count` ledger rows ("Opening stock (import)").
- **Stock.** `GET /apparel/stock?branch_id=&search=&low_only=&category_id=&product_id=`: every active variant with its pieces on
  hand in the branch (never stocked reads as 0; quantities may go negative). Anyone may read it; `cost_price` and
  `stock_value` are sent to owners and managers only. `PUT /apparel/stock/{variant_id}` sets `low_stock_level` and
  `cost_price` for a branch (managers).
- **Deliveries.** `POST /apparel/purchases` (managers, `X-Idempotency-Key`): `lines: [{variant_id, quantity, unit_cost}]` in
  whole pieces; a line's `unit_cost` becomes the variant's cost price in the branch. `GET /apparel/purchases`,
  `GET /apparel/purchases/{id}` (managers: they carry costs).
- **Adjustments and counts.** `POST /apparel/adjustments` (managers, `X-Idempotency-Key`): `{variant_id, delta | counted, reason}`.
  A count equal to the record writes nothing.
- **Ledger.** `GET /apparel/movements?branch_id=&variant_id=&kind=` (managers), newest first. Every stock change is one row with
  `kind` (`purchase`, `sale`, `sale_void`, `return`, `adjustment`, `count`), signed `quantity` and `balance_after`; rows are
  stamped when written, so time order is the order stock changed in. `apparel.stock.changed` and `apparel.stock.low` go out on
  the `catalog` topic.
- **Sales.** `POST /apparel/sales` (owner, manager, cashier; `X-Idempotency-Key`): `{lines: [{variant_id, quantity, unit_price?,
  line_discount?}], bill_discount?, discount_reason?, customer_id?, salesperson_id?, client_sale_id?, approver_pin?, notes?}` makes
  the numbered tax invoice and takes the pieces out of stock in one transaction (`sale` ledger rows, `apparel.sale.created`).
  GST is chosen per piece (slab by price, or the product's fixed rate) after the bill discount is spread over the lines; totals
  round to the rupee when the setting says so. Any price other than the variant's needs a manager PIN (`403 approval_required`)
  and may not exceed MRP (`422 price_above_mrp`); a total discount above the threshold needs a manager PIN too. A repeated
  `client_sale_id` returns the first sale. `GET /apparel/sales` (`branch_id`, `on_date`, `status`, `customer_id`, `search`),
  `GET /apparel/sales/{id}`.
- **Paying.** `POST /apparel/sales/{id}/payments` (`{payment_mode: cash|card|upi, amount, reference_id}`; cash may exceed the
  balance and returns `change_due`), `POST .../payments/split` (must add up to the balance), `POST .../payments/terminal` then
  `POST /apparel/payments/{id}/terminal/complete`, `POST /apparel/payments/{id}/reverse` (manager approval, audited). Same rules as
  restaurant bills. Settling announces `apparel.sale.settled`; stock does not move again.
- **Voiding.** `POST /apparel/sales/{id}/void` `{reason, approver_pin?}`: only an unpaid sale with nothing paid
  (`409 refund_required` otherwise); the pieces go back (`sale_void`). A paid sale is undone with a return.
- **Returns.** `POST /apparel/returns` (owner, manager, cashier; `X-Idempotency-Key`; `client_return_id` also dedupes):
  `{sale_id, lines: [{sale_line_id, quantity, restock}], reason, refund_mode: cash | store_credit, approver_pin?}`. The sale must be
  `paid` (`409 sale_not_paid`); each quantity is at most what is left on its line (`409 return_exceeds_sold`). Amounts come from the
  stored sale line in proportion, and the last pieces of a line take exactly what is left, so a line's returns add up to the line.
  A sale older than `return_days` (settings; 0 = no limit) needs a manager PIN. Restocked lines put pieces back (`return` ledger
  rows); `restock: false` is for damaged goods. Cash refunds are subtracted from the shift and cash-day expected cash. Writes a
  `sale_return` audit row and announces `apparel.return.created`. `GET /apparel/returns` (`sale_id`, `on_date`),
  `GET /apparel/returns/{id}`, `GET /apparel/returns/{id}/receipt?format=rows|text|html&paper_mm=58|80` (the credit note).
- **Store credit.** A `store_credit` return makes a credit note whose code is the return number (`CN/KF1/2627/000001`), valid at
  every branch of the business. `GET /apparel/store-credits/{code}` gives its balance and status (`open`, `used`). Spend it with
  `POST /apparel/sales/{id}/payments` `{payment_mode: "credit_note", amount, credit_note_code}`: it pays the least of its balance,
  the amount and what the sale owes, never gives change, and is `used` at zero (`409 store_credit_unavailable` afterwards).
  Two sales cannot overspend one credit. Store credit cannot be part of a split payment. An **exchange** is a return to store
  credit followed by a new sale paid with it.
- **Finding the sale.** `GET /apparel/sales?search=` (invoice number) or `?phone=` (the customer's phone).
- **Labels.** `POST /apparel/labels` (managers) `{items: [{variant_id, copies}], columns (1-6, default 3), label_height_mm (15-80,
  default 30)}` returns a printable HTML page for A4 sticker sheets (at most 1,000 labels): shop name, style, size / colour, MRP
  (struck through when the price is lower) and price, and the barcode as inline SVG: EAN-13 when the code is 13 digits with a valid
  check digit, Code 128 otherwise. `404 variant_not_found`, `422 variant_without_barcode | too_many_labels`.
- **Day report.** `GET /apparel/reports/day?branch_id=&date=` (managers; defaults to today in the branch's timezone), computed
  live (replaces the Z-report): paid invoices (count, units, subtotal, discounts, taxable value, CGST, SGST, round-off, total), GST
  by rate, successful payments by mode (including `credit_note`), returns (count, total, cash, store credit), `net_cash` (cash
  taken minus cash refunds), the top 10 products by value and pieces by size.
- **Sales by product.** `GET /apparel/reports/sales-by-product?from=&to=&branch_id=` (managers): paid sales over the range, per
  product with its units and value, split by size, dearest first (`422 invalid_range` when `to` is before `from`).
- **A customer's purchases.** `GET /apparel/customers/{id}/sales`, newest first (owners see every branch, others their own).
- **Receipt.** `GET /apparel/sales/{id}/receipt?format=rows|text|html&paper_mm=58|80`.
- **Cash day.** The module's successful cash payments are added to the shift and cash-day expected cash.

### Hardware shops (`/hardware`)

A **product** is one sellable thing at one size ("PVC Elbow 1/2 inch"); there are no variants. Stock and prices are per the
product's **base unit** (`m`, `pcs`, `kg`...); **alternate units** (`coil` = 90 m, `box` = 100 pcs) are other ways to sell it.
Prices per base unit take up to 4 decimals (`0.0450` a screw); alternate-unit prices and amounts on documents take 2. Reads are
open to any signed-in staff; every write below is owners and managers only. Plan:
[retail-modules/02-hardware.md](retail-modules/02-hardware.md). Stages so far: H1 (catalogue), H2 (stock, backend).

- **Settings.** `GET /hardware/settings` (made with the defaults on first read), `PUT /hardware/settings`: `prices_include_tax`
  (true), `round_to_rupee` (true), `default_tax_rate` (18.00, pre-filled on new products), `estimate_valid_days` (15),
  `state_code` (the shop's two-digit GST state, used when a branch has no GSTIN; `null` clears it).
- **Categories.** `GET`, `POST /hardware/categories`, `PATCH /hardware/categories/{id}` (`409 duplicate_category`).
- **Products.** `GET /hardware/products` (paged; `search`, `category_id`, `include_inactive`), `POST /hardware/products`,
  `GET|PATCH /hardware/products/{id}`. Fields: `name`, `brand`, `size_spec`, `category_id`, `sku`, `barcode`, `hsn_code`,
  `tax_rate` (defaults to the settings), `base_unit` (default `pcs`), `allow_fraction` (defaults to true for `kg g m ft sqft l ml`),
  `price`, `wholesale_price`, `min_price`, `mrp` (all per base unit; MRP includes tax), and `units`
  (`[{unit, factor, price?, wholesale_price?, min_price?, barcode?}]`, at most 10). Products are never deleted: `is_active: false`.
  `422 unit_is_base` when an alternate unit is the base unit; `409 duplicate_sku | duplicate_barcode`.
- **Alternate units.** `PUT /hardware/products/{id}/units` with `{units: [...]}` replaces the list: listed units are updated or
  added, the others removed.
- **Prices per unit.** Every product read carries `options`: one entry per way to sell it (base unit first) with `retail_price`,
  `wholesale_price`, `retail_floor`, `wholesale_floor` and `mrp` worked out per that unit: a unit's own price when set, else the
  base price x factor rounded to paise; wholesale never above that unit's retail price; a floor never above the price at its tier.
- **Barcodes.** One barcode names one product in one unit, so it is unique across products and alternate units in a business
  (`409 duplicate_barcode`).
- **Scanner lookup.** `GET /hardware/products/lookup?code=` returns `{product, unit}`: a product barcode sells the base unit, an
  alternate unit's barcode that unit (a box barcode adds a box), a SKU the base unit (`404 barcode_not_found`).
- **Counter search.** `GET /hardware/catalog/search?q=&category_id=&limit=` (at most 50): active products where every word of `q`
  is in the name, brand, size or SKU ("pvc elbow 1/2"), or `q` is an exact product or unit barcode.
- **Import.** `POST /hardware/import` with `{csv, dry_run}`: one row per product, columns `name, category, brand, size, price,
  wholesale_price, min_price, mrp, gst_rate, hsn, unit, allow_fraction, barcode, sku, alt_unit, alt_factor, alt_price,
  alt_barcode` (required: `name, category, price`; unit aliases such as `nos`, `mtr`, `feet`, `kgs`, `ltr`). A row matches a
  product by SKU, then barcode, then category + name + size; on a match a blank `unit`, `gst_rate`, `sku` or `barcode` keeps
  what the product has. Bad rows come back by line number and the rest are saved together; at most 10,000 rows.
- **Stock (H2).** Stock is kept per branch in the product's base unit, with up to 3 decimals (`92.5` m); a quantity that is a
  whole number comes back as `180`, not `180.000`. It may go below zero. Branch rows are made on first use.
  - `GET /hardware/stock?branch_id=&search=&low_only=&category_id=&product_id=` lists every active product with `quantity`,
    `low_stock_level`, `is_low`, `is_out` and its `units`; anyone may read it, but `cost_price` and `stock_value` go to owners and
    managers only. `PUT /hardware/stock/{product_id}` sets `low_stock_level` and `cost_price` (per base unit, 4 decimals).
  - `POST /hardware/purchases` (needs `X-Idempotency-Key`) records a delivery. A line is `{product_id, unit?, quantity, unit_cost?}`:
    `unit` is the base unit or one of the product's alternate units (`422 unit_not_available`), `unit_cost` is what one of that
    unit cost. Two coils at 3,000.00 add 180 m and set the cost price to 33.3333 a metre; the delivery's `total_cost` is
    quantity x cost as typed (6,000.00). A product sold whole refuses a delivery that comes to part of a piece
    (`422 whole_quantity_required`). `GET /hardware/purchases` (paged) and `GET /hardware/purchases/{id}` read a delivery back with
    each line in the unit it was entered in and in base units. Managers only.
  - `POST /hardware/adjustments` (needs `X-Idempotency-Key`): `{product_id, delta | counted, reason}` in base units. A count that
    matches the record writes nothing. `GET /hardware/movements?product_id=&kind=&branch_id=` is the ledger, newest first, with
    `balance_after`; managers only.
  - Pass `branch_id` to `GET /hardware/catalog/search`, `GET /hardware/products/lookup`, `GET /hardware/products` and
    `GET /hardware/products/{id}` to get `on_hand` (base units) on each product; without it `on_hand` is `null`.

## Inventory

A paid module (`inventory`, switched on per plan or per subscriber in the platform console). Every endpoint under `/inventory`
answers `403 module_disabled` without it. Code: `app/modules/inventory`.

- **Stock is per branch and per item.** A branch tracks an item once it has a stock level for it: the first delivery,
  adjustment or count creates one. Untracked items sell as before. An item's variants share its stock. Quantities are in the
  item's unit with 3 decimals; items not `sold_by_weight` are counted in whole numbers (`422 whole_quantity_required`).
- **Sales.** When a bill is fully paid, its order's tracked items leave stock in the same transaction (cancelled lines do
  not). A sale is never refused for lack of stock: the quantity goes negative and the item shows as out. An order is
  deducted once, also when a card payment is reversed and collected again. Voiding an unpaid bill changes nothing, because
  nothing left stock yet.
- **`GET /inventory/stock`** (any signed-in staff; `branch_id`, `low_only`, `include_untracked`, `search`): `quantity`,
  `low_stock_level`, `is_low`, `is_out`, and for owners and managers `cost_price` and `stock_value`.
- **`PUT /inventory/stock/{item_id}`** (managers): `is_tracked`, `low_stock_level` (null clears it), `cost_price`.
- **`POST /inventory/purchases`** (managers, needs `X-Idempotency-Key`): a delivery with `supplier_name`, `invoice_number`,
  `received_on` and `lines: [{item_id, quantity, unit_cost}]`. Each line adds to stock; `unit_cost` becomes the item's cost
  price. Purchases are not edited: correct a mistake with an adjustment. `GET /inventory/purchases`, `GET
  /inventory/purchases/{id}`.
- **`POST /inventory/adjustments`** (managers, needs `X-Idempotency-Key`): `item_id`, `reason`, and exactly one of `delta`
  (add or remove) or `counted` (a physical count; the quantity on record becomes this).
- **`GET /inventory/movements`** (managers; `item_id`, `kind`): the ledger, newest first. Every change is one row with
  `kind` (`purchase`, `sale`, `adjustment`, `count`), a signed `quantity` and `balance_after`. Rows are never edited.
- **Events** on the `catalog` topic: `stock.changed` (`item_ids`) after any change, and `stock.low` once when an item
  reaches its low-stock level.

Not built yet: suppliers as records, purchase orders, stock transfers between branches, returns to stock (comes with
returns and credit notes), batches and expiry, recipes for restaurant ingredients.

## Customers

Part of the core product (no module needed). A customer belongs to the business, not a branch, so every branch finds the same
person. Code: `app/modules/customers`.

- **Fields:** `name` (required), `phone`, `email`, `gstin`, `address`, `notes`, `is_active`. Phone numbers are stored as digits:
  `+91 98765 43210` and `098765-43210` both become `9876543210`; other countries keep their code. **One phone number, one
  customer per business**: a second one is refused with `409 customer_phone_taken`, whose `details` (`customer_id`, `name`,
  `is_active`) let the app offer the existing customer instead.
- **`GET /customers`** (owner, manager, captain, waiter, cashier; `search`, `include_inactive`, `limit`, `offset`): by name.
  `search` matches part of a name or an exact GSTIN, or part of the phone number when it is digits. Each row carries `visits`
  (paid bills), `total_spent` and `last_visit_at`.
- **`POST /customers`**, **`GET /customers/{id}`**, **`PATCH /customers/{id}`** (same roles). A patch changes only the fields
  sent; null clears one. Customers are never deleted: `is_active: false` hides one (owners and managers only).
- **`GET /customers/{id}/bills`** (owners and managers): the customer's bills, newest first, across branches.
- **On an order:** send `customer_id` with `POST /orders`, or set it later with **`PUT /orders/{id}/customer`**
  (`{"customer_id": "..."}`; null takes the customer off). It works after billing too, because people ask for their name or
  GSTIN once they see the bill. `OrderRead.customer_id` returns it. A hidden customer, or one from another business, is
  refused with `422 customer_not_found`.
- **On the bill:** the receipt prints `Customer:`, `Ph:` and the customer's `GSTIN:` under the cashier line. The bill reads the
  customer from its order, so a reprint shows a later correction.

Not built yet: customer credit (khata), loyalty points, sending the bill by SMS or WhatsApp, merging duplicate customers, and a
snapshot of the buyer's GSTIN on the bill for GST returns (comes with the accountant export).

## Business name and logo on bills

The business sets how its bills look (owners and managers): `GET/PATCH /business/profile` (`display_name`; null goes back to
the registered name) and `PUT/DELETE /business/logo` (a PNG or JPEG under 500 KB, base64). Bills print the business name large
with the branch name under it; the HTML bill shows the logo at the top in black and white, and `GET
/billing/bills/{id}/receipt` returns `logo_data_url` for printers that can print images. The text rows for line printers (the
Pine Labs device) do not include the logo yet.

## Devices and offline billing

The web till can bill quick sales in grocery and general shops without the internet and send them later. The plan is in
[05](pos-devices/05-offline-billing-plan.md), the first phase's build spec in [06](pos-devices/06-offline-phase-1-spec.md), and
switching it on in [hosting-web.md](hosting-web.md), section 5. With no switch turned on every existing endpoint answers as before (the only new field on an existing response is `OrderRead.client_sale_id`).

- **Module `offline_billing`** (depends on `pos`; the internal all-modules plan has it, other plans do not). It is switch 1 of
  three: the business's own switch and the device's switch must also be on before a device gets a lease.
- **Sale ids on orders.** `POST /orders` takes an optional `client_sale_id` (`^[A-Za-z0-9_-]{8,64}$`). The database keeps it
  unique per branch: the same id sent again, by any cashier, at any time, with any items, returns the first order with `201`
  (no new number, token or events). Two requests racing with one id also get one order. `X-Idempotency-Key` is still required
  and works as before; without `client_sale_id` nothing changes.
- **Devices are records.** Linking (`POST /staff/devices/link`) creates the device's record; a device linked before records
  existed gets one on its first request. A `device_id` already used by a revoked device or by another branch is refused with
  `409 device_id_taken`, and the setup code stays usable.
  - `GET /staff/devices?branch_id=&include_revoked=false`: the branch's devices, newest first (owners and managers with a
    password session; a branch the caller cannot act on is `403`).
  - `PATCH /staff/devices/{id}` (`name`, `offline_enabled`; only the fields sent change). Switching offline on needs, in this
    order: a device that is not revoked (`409 device_revoked`), the module (`403 module_disabled`), and a branch code of at most
    4 characters (`422 branch_code_too_long`), because a device's bill numbers are `{CODE}{LETTER}/{FY}/{00001}`
    (`BLR1A/2627/00001`) and GST allows 16 characters. The first time, the device is given a **series letter** `A`–`Z`: the
    first one no device of the branch has ever had, revoked ones included (`409 no_series_left` after 26). Switching off keeps
    the letter; it is never changed or reused.
  - `POST /staff/devices/{id}/revoke`: cuts the device off for good (revoking again returns the record). Its token is then
    refused with `401 device_revoked` by the sign-in roster, the print-station endpoints and the lease. To use the device again,
    link it with a new setup code and a new `device_id`.
  - Another business's device is `404` on patch and revoke and never listed.
  - Requests from a device update its `last_seen_at` at most every 5 minutes.
- **The business's switch and limits.** `GET /business/offline` (owners and managers) returns `offline_allowed` (default
  `false`), `offline_max_hours` (24, 1–72), `offline_max_sales` (300, 1–2000), `offline_max_cash` (`"50000.00"`, above 0 and at
  most 500000) and `module_enabled`. `PATCH /business/offline` is **owners only** and changes only the fields sent; turning
  `offline_allowed` on without the module is `403 module_disabled`, while changing limits or turning it off is always allowed.
  These are not part of `/me/entitlements`.
- **The lease.** `POST /staff/devices/lease`, authenticated by `X-Device-Token` only. Refused with `403 offline_not_allowed` and
  `details.reason`, checked in this order: `subscription_inactive` (read-only or suspended), `module_disabled` (also the
  platform-wide kill switch), `business_disabled`, `device_disabled`. Otherwise it returns `lease` (a signed token: `typ:
  "offline_lease"`, the device as subject, `branch_id`, `org`, `series`, `max_sales`, `max_cash`; valid for `offline_max_hours`),
  `device_id`, `branch_id`, `series_letter`, `issued_at`, `expires_at`, `max_sales`, `max_cash` and `server_time`. Each call gives
  a fresh lease and nothing is stored. A lease is never accepted as a login or as a device token.
- `POST /staff/auth/pin` needs the device token too, so a revoked device can no longer sign anyone in.
- **The offline pack.** `GET /staff/devices/offline-pack` (`X-Device-Token` only): what the device prints on its own bills
  (business, branch, GSTIN, logo, UPI ID), the `financial_year` and the `last_number` of its bill series.
- **Sending offline sales.** `POST /staff/devices/offline-sales` (`X-Device-Token` only) takes `{"sales": [...]}`, 1 to 50, and
  answers one result per sale. Safe to repeat: a `client_sale_id` already received returns its first result with `already_had:
  true`. Sales are accepted whatever the subscription and the switches say by now; only a revoked device is refused.
  - `stored`: billed, paid and deducted from stock, on the day it was sold. The printed amount is kept as it is. `issues` may hold
    `amounts_differ`, `price_changed`, `outside_permission`, `after_closing`, `clock_wrong` or `cashier_unknown`.
  - `review`: kept but **not** billed, because of `bill_number_taken`, `wrong_series`, `item_missing`, `payments_differ`,
    `billed_online` or `not_stored`.
  - `unreadable`: not in the expected form and not kept, so the device must hold on to it.
- **Sales to check.** `GET /staff/devices/offline-sales` (owners and managers, optional `branch_id`) lists the sales with something to
  look at that nobody has dealt with; `attention=false` lists all. `POST /staff/devices/offline-sales/{id}/resolve` with a `note`
  (3 to 500 characters) marks one as dealt with. It does not create a bill.

## Subscription billing

Operators record what subscribers owe and pay through the platform API (`/api/v1/platform`, see the console app).

- **Invoices and payments.** Activation and plan-change invoices describe a period that is already in effect; renewal
  invoices are issued `BILLING_INVOICE_LEAD_DAYS` (14) before a period ends, and **recording the payment in full is what
  extends the subscription** and applies any scheduled monthly/yearly change. Overpayments and downgrade leftovers become
  account credit that pays the next invoice. Payments are recorded by hand (bank transfer, UPI, cash, ...); there is no
  payment gateway yet, and the `InvoicePayment` model leaves room for a provider reference.
- **The billing worker** runs the renewal sweep: it issues renewal invoices, queues reminders (14/7/1 days before renewal,
  3/1 before a trial ends), moves unpaid subscriptions to *past due* (full access during `SUBSCRIPTION_GRACE_DAYS`), then to
  *expired* (read-only), and cancels subscriptions set to end with their period. It never suspends on its own.

  ```bash
  python -m app.cli run-billing            # one pass, e.g. from cron / a Kubernetes CronJob
  python -m app.cli run-billing --loop     # keep running every BILLING_SWEEP_INTERVAL_SECONDS (docker compose: billing-worker)
  ```

  Safe to run twice or on several machines at once: each subscription is locked with `SKIP LOCKED`, every action is
  idempotent, and a failure on one subscription does not stop the rest. Access rules are also evaluated lazily from the
  dates, so a stopped worker never grants or removes access incorrectly; it only delays invoices, reminders and the
  stored status.
- **Reminders** are written to the `billing_notifications` outbox. Delivery uses a `Mailer`; the default only logs, so
  plug in an SMTP/API mailer in `app/modules/platform/billing_service.py` before relying on emails.

## Migrations

```bash
alembic revision --autogenerate -m "describe change"   # then review: CHECKs and partial indexes need hand edits
alembic upgrade head
alembic check                                          # fails if models drift from migrations
```
