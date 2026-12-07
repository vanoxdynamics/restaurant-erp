import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { buildInStoreEan13 } from '../src/core/barcode';

export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPin(pin: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(pin, salt, 32);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      shop_name TEXT NOT NULL,
      branch_name TEXT NOT NULL,
      branch_code TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      gstin TEXT NOT NULL DEFAULT '',
      paper_mm INTEGER NOT NULL DEFAULT 80 CHECK (paper_mm IN (58, 80)),
      prices_include_tax INTEGER NOT NULL DEFAULT 1,
      round_to_rupee INTEGER NOT NULL DEFAULT 1,
      low_rate REAL NOT NULL DEFAULT 5,
      slab_price_paise INTEGER NOT NULL DEFAULT 250000,
      high_rate REAL NOT NULL DEFAULT 18,
      return_days INTEGER NOT NULL DEFAULT 7,
      discount_approval_pct REAL NOT NULL DEFAULT 10,
      day_cutoff_time TEXT NOT NULL DEFAULT '12:00',
      next_barcode INTEGER NOT NULL DEFAULT 1,
      next_bill_seq INTEGER NOT NULL DEFAULT 1,
      next_return_seq INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS staff_users (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'cashier')),
      pin_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      category_id TEXT NOT NULL REFERENCES categories(id),
      name TEXT NOT NULL,
      brand TEXT,
      style_code TEXT UNIQUE,
      hsn_code TEXT,
      tax_mode TEXT NOT NULL DEFAULT 'slab' CHECK (tax_mode IN ('slab', 'fixed')),
      fixed_tax_rate REAL,
      season TEXT,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS variants (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id),
      size TEXT NOT NULL,
      colour TEXT NOT NULL,
      sku TEXT UNIQUE,
      barcode TEXT UNIQUE,
      mrp_paise INTEGER,
      price_paise INTEGER NOT NULL CHECK (price_paise >= 0),
      cost_paise INTEGER,
      stock_qty INTEGER NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
      low_stock_level INTEGER,
      exchange_count INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      UNIQUE (product_id, size, colour)
    );

    CREATE INDEX IF NOT EXISTS ix_variants_barcode ON variants(barcode);
    CREATE INDEX IF NOT EXISTS ix_variants_sku ON variants(sku);

    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      gstin TEXT,
      address TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shifts (
      id TEXT PRIMARY KEY,
      day_number INTEGER NOT NULL DEFAULT 1,
      session_number INTEGER NOT NULL DEFAULT 1,
      business_date TEXT NOT NULL DEFAULT '',
      cutoff_at TEXT NOT NULL DEFAULT '',
      user_id TEXT NOT NULL REFERENCES staff_users(id),
      start_time TEXT NOT NULL,
      end_time TEXT,
      opening_cash_paise INTEGER NOT NULL DEFAULT 0,
      closing_cash_paise INTEGER,
      expected_cash_paise INTEGER,
      variance_paise INTEGER,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'auto_closed')),
      is_zero_activity INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sales (
      id TEXT PRIMARY KEY,
      sale_number TEXT NOT NULL UNIQUE,
      business_date TEXT NOT NULL,
      customer_id TEXT REFERENCES customers(id),
      salesperson_id TEXT REFERENCES staff_users(id),
      cashier_id TEXT NOT NULL REFERENCES staff_users(id),
      shift_id TEXT REFERENCES shifts(id),
      subtotal_paise INTEGER NOT NULL,
      discount_paise INTEGER NOT NULL DEFAULT 0,
      discount_reason TEXT,
      taxable_paise INTEGER NOT NULL,
      cgst_paise INTEGER NOT NULL,
      sgst_paise INTEGER NOT NULL,
      round_off_paise INTEGER NOT NULL DEFAULT 0,
      grand_total_paise INTEGER NOT NULL,
      paid_paise INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'voided')),
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS ix_sales_date ON sales(business_date);

    CREATE TABLE IF NOT EXISTS sale_lines (
      id TEXT PRIMARY KEY,
      sale_id TEXT NOT NULL REFERENCES sales(id),
      variant_id TEXT NOT NULL REFERENCES variants(id),
      name_snapshot TEXT NOT NULL,
      size_snapshot TEXT NOT NULL,
      colour_snapshot TEXT NOT NULL,
      hsn_snapshot TEXT,
      barcode_snapshot TEXT,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      mrp_paise INTEGER,
      unit_price_paise INTEGER NOT NULL,
      line_discount_paise INTEGER NOT NULL DEFAULT 0,
      discount_paise INTEGER NOT NULL DEFAULT 0,
      tax_rate REAL NOT NULL,
      taxable_paise INTEGER NOT NULL,
      cgst_paise INTEGER NOT NULL,
      sgst_paise INTEGER NOT NULL,
      line_total_paise INTEGER NOT NULL,
      returned_quantity INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS returns (
      id TEXT PRIMARY KEY,
      return_number TEXT NOT NULL UNIQUE,
      sale_id TEXT NOT NULL REFERENCES sales(id),
      business_date TEXT NOT NULL,
      reason TEXT NOT NULL,
      refund_mode TEXT NOT NULL CHECK (refund_mode IN ('cash', 'store_credit')),
      total_paise INTEGER NOT NULL,
      taxable_paise INTEGER NOT NULL,
      cgst_paise INTEGER NOT NULL,
      sgst_paise INTEGER NOT NULL,
      created_by_id TEXT NOT NULL REFERENCES staff_users(id),
      shift_id TEXT REFERENCES shifts(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS return_lines (
      id TEXT PRIMARY KEY,
      return_id TEXT NOT NULL REFERENCES returns(id),
      sale_line_id TEXT NOT NULL REFERENCES sale_lines(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      amount_paise INTEGER NOT NULL,
      taxable_paise INTEGER NOT NULL,
      cgst_paise INTEGER NOT NULL,
      sgst_paise INTEGER NOT NULL,
      restock INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS store_credits (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      return_id TEXT NOT NULL UNIQUE REFERENCES returns(id),
      customer_id TEXT REFERENCES customers(id),
      amount_paise INTEGER NOT NULL,
      balance_paise INTEGER NOT NULL CHECK (balance_paise >= 0 AND balance_paise <= amount_paise),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'used', 'cancelled')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      sale_id TEXT NOT NULL REFERENCES sales(id),
      payment_mode TEXT NOT NULL CHECK (payment_mode IN ('cash', 'card', 'upi', 'credit_note')),
      amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
      reference_id TEXT,
      credit_note_id TEXT REFERENCES store_credits(id),
      shift_id TEXT REFERENCES shifts(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchases (
      id TEXT PRIMARY KEY,
      supplier_name TEXT,
      invoice_number TEXT,
      received_on TEXT NOT NULL,
      notes TEXT,
      total_cost_paise INTEGER NOT NULL DEFAULT 0,
      created_by_id TEXT NOT NULL REFERENCES staff_users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id TEXT PRIMARY KEY,
      variant_id TEXT NOT NULL REFERENCES variants(id),
      kind TEXT NOT NULL CHECK (kind IN ('purchase', 'sale', 'sale_void', 'return', 'adjustment', 'count')),
      quantity INTEGER NOT NULL CHECK (quantity <> 0),
      balance_after INTEGER NOT NULL,
      unit_cost_paise INTEGER,
      reason TEXT,
      purchase_id TEXT REFERENCES purchases(id),
      sale_id TEXT REFERENCES sales(id),
      return_id TEXT REFERENCES returns(id),
      created_by_id TEXT NOT NULL REFERENCES staff_users(id),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS ix_movements_variant ON stock_movements(variant_id, created_at);
  `);

  // Idempotent migration for existing databases created before exchange_count existed.
  const variantCols = db.prepare('PRAGMA table_info(variants)').all() as { name: string }[];
  if (!variantCols.some((c) => c.name === 'exchange_count')) {
    db.exec(`
      ALTER TABLE variants ADD COLUMN exchange_count INTEGER NOT NULL DEFAULT 0;
      UPDATE variants
      SET exchange_count = COALESCE((
        SELECT SUM(rl.quantity)
        FROM return_lines rl
        JOIN returns r ON r.id = rl.return_id
        JOIN sale_lines sl ON sl.id = rl.sale_line_id
        WHERE sl.variant_id = variants.id AND r.refund_mode = 'store_credit'
      ), 0);
    `);
  }

  // Idempotent migration for settings.day_cutoff_time and daily-session columns on shifts.
  const settingsCols = db.prepare('PRAGMA table_info(settings)').all() as { name: string }[];
  if (!settingsCols.some((c) => c.name === 'day_cutoff_time')) {
    db.exec("ALTER TABLE settings ADD COLUMN day_cutoff_time TEXT NOT NULL DEFAULT '12:00';");
  }

  const shiftCols = db.prepare('PRAGMA table_info(shifts)').all() as { name: string }[];
  if (!shiftCols.some((c) => c.name === 'day_number')) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE shifts_migrated (
        id TEXT PRIMARY KEY,
        day_number INTEGER NOT NULL DEFAULT 1,
        session_number INTEGER NOT NULL DEFAULT 1,
        business_date TEXT NOT NULL DEFAULT '',
        cutoff_at TEXT NOT NULL DEFAULT '',
        user_id TEXT NOT NULL REFERENCES staff_users(id),
        start_time TEXT NOT NULL,
        end_time TEXT,
        opening_cash_paise INTEGER NOT NULL DEFAULT 0,
        closing_cash_paise INTEGER,
        expected_cash_paise INTEGER,
        variance_paise INTEGER,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'auto_closed')),
        is_zero_activity INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO shifts_migrated (
        id, day_number, session_number, business_date, cutoff_at,
        user_id, start_time, end_time, opening_cash_paise, closing_cash_paise,
        expected_cash_paise, variance_paise, status, is_zero_activity
      )
      SELECT
        id,
        ROW_NUMBER() OVER (ORDER BY start_time ASC),
        1,
        substr(start_time, 1, 10),
        '',
        user_id, start_time, end_time, opening_cash_paise, closing_cash_paise,
        expected_cash_paise, variance_paise, status, 0
      FROM shifts;
      DROP TABLE shifts;
      ALTER TABLE shifts_migrated RENAME TO shifts;
      PRAGMA foreign_keys = ON;
    `);
  }
}

export function seedIfEmpty(db: DatabaseSync): void {
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM settings').get() as { cnt: number };
  if (row.cnt > 0) return;

  const now = new Date().toISOString();
  let barcodeSeq = 1;
  const nextBarcode = () => buildInStoreEan13(barcodeSeq++);

  const ownerId = crypto.randomUUID();
  const managerId = crypto.randomUUID();
  const cashierId = crypto.randomUUID();

  db.prepare(`
    INSERT INTO settings (id, shop_name, branch_name, branch_code, address, phone, gstin, next_barcode)
    VALUES (1, 'Vastra Studio', 'Indiranagar', 'VST1', '100 Feet Road, Indiranagar, Bengaluru', '9880011223', '29AABCV1234F1Z5', 1)
  `).run();

  const insStaff = db.prepare(
    'INSERT INTO staff_users (id, full_name, role, pin_hash, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)',
  );
  insStaff.run(ownerId, 'Ananya Rao (Owner)', 'owner', hashPin('4821'), now);
  insStaff.run(managerId, 'Rohan Verma (Manager)', 'manager', hashPin('5521'), now);
  insStaff.run(cashierId, 'Meera Nair (Cashier)', 'cashier', hashPin('6630'), now);

  const catShirts = crypto.randomUUID();
  const catEthnic = crypto.randomUUID();
  const catDenim = crypto.randomUUID();
  const catAcc = crypto.randomUUID();

  const insCat = db.prepare('INSERT INTO categories (id, name, sort_order, is_active) VALUES (?, ?, ?, 1)');
  insCat.run(catShirts, 'Shirts & Tops', 1);
  insCat.run(catEthnic, 'Kurtas & Ethnic', 2);
  insCat.run(catDenim, 'Denim & Trousers', 3);
  insCat.run(catAcc, 'Belts & Accessories', 4);

  const insProd = db.prepare(`
    INSERT INTO products (id, category_id, name, brand, style_code, hsn_code, tax_mode, fixed_tax_rate, season, is_active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);
  const insVar = db.prepare(`
    INSERT INTO variants (id, product_id, size, colour, sku, barcode, mrp_paise, price_paise, cost_paise, stock_qty, low_stock_level, sort_order, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  const insMove = db.prepare(`
    INSERT INTO stock_movements (id, variant_id, kind, quantity, balance_after, unit_cost_paise, reason, created_by_id, created_at)
    VALUES (?, ?, 'count', ?, ?, ?, 'Opening stock', ?, ?)
  `);

  const addGrid = (
    catId: string,
    name: string,
    brand: string,
    styleCode: string,
    hsn: string,
    taxMode: 'slab' | 'fixed',
    fixedRate: number | null,
    season: string,
    mrpPaise: number,
    pricePaise: number,
    costPaise: number,
    sizes: string[],
    colours: string[],
    qty: number,
  ) => {
    const pid = crypto.randomUUID();
    insProd.run(pid, catId, name, brand, styleCode, hsn, taxMode, fixedRate, season, now);
    let sort = 0;
    for (const colour of colours) {
      for (const size of sizes) {
        const vid = crypto.randomUUID();
        const sku = `${styleCode}-${colour.slice(0, 3).toUpperCase()}-${size.toUpperCase()}`;
        insVar.run(vid, pid, size, colour, sku, nextBarcode(), mrpPaise, pricePaise, costPaise, qty, 3, sort++);
        insMove.run(crypto.randomUUID(), vid, qty, qty, costPaise, ownerId, now);
      }
    }
  };

  addGrid(catShirts, "Men's Oxford Shirt", 'Vastra Basic', 'VS-OXF-01', '6205', 'slab', null, 'AW26', 149900, 129900, 62000, ['S', 'M', 'L', 'XL'], ['White', 'Sky Blue'], 12);
  addGrid(catShirts, 'Linen Resort Shirt', 'Coastal', 'VS-LIN-02', '6205', 'slab', null, 'SS26', 249900, 219900, 98000, ['M', 'L', 'XL'], ['Olive', 'Sand'], 8);
  addGrid(catEthnic, 'Chanderi Silk Kurta', 'Noor', 'VS-KUR-01', '6204', 'slab', null, 'Festive26', 349900, 299900, 145000, ['S', 'M', 'L', 'XL'], ['Maroon', 'Emerald'], 6);
  addGrid(catDenim, 'Slim Tapered Jeans', 'Indigo Co', 'VS-DNM-01', '6203', 'slab', null, 'Core', 279900, 239900, 110000, ['30', '32', '34', '36'], ['Dark Wash', 'Black'], 10);
  addGrid(catAcc, 'Full-Grain Leather Belt', 'Vastra Acc', 'VS-BLT-01', '4203', 'fixed', 18, 'Core', 119900, 99900, 42000, ['M', 'L'], ['Tan', 'Black'], 15);

  db.prepare('UPDATE settings SET next_barcode = ? WHERE id = 1').run(barcodeSeq);
}
