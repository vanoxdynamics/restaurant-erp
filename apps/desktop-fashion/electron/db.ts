import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { buildInStoreEan13 } from '../src/core/barcode';
import { localDateStr } from '../src/core/receipt';
import { computeApparelInvoice } from '../src/core/tax';
import type {
  CatalogVariantHit,
  Category,
  Customer,
  DayHistoryItem,
  DayPreview,
  DayReport,
  Product,
  PurchaseInput,
  ReturnCreateInput,
  Sale,
  SaleCreateInput,
  SaleLine,
  SalePayment,
  SaleReturn,
  Shift,
  ShopSettings,
  StaffRole,
  StaffUser,
  StockMovement,
  StoreCredit,
  TaxMode,
  Variant,
} from '../src/types';
import { hashPin, initSchema, seedIfEmpty, verifyPin } from './schema';

function todayStr(): string {
  return localDateStr();
}

function parseCutoffHHMM(cutoff?: string): { hour: number; minute: number; normalized: string } {
  const m = /^(\d{2}):(\d{2})$/.exec((cutoff ?? '').trim());
  if (!m) return { hour: 12, minute: 0, normalized: '12:00' };
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return { hour: 12, minute: 0, normalized: '12:00' };
  }
  return { hour, minute, normalized: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` };
}

function addDaysToDateStr(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y!, (m ?? 1) - 1, (d ?? 1) + days);
  return localDateStr(dt);
}

function getTradingWindow(now: Date, cutoffHHMM: string): {
  businessDate: string;
  windowStart: Date;
  cutoffAt: Date;
} {
  const { hour, minute } = parseCutoffHHMM(cutoffHHMM);
  const todayCutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  if (now.getTime() < todayCutoff.getTime()) {
    const windowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, hour, minute, 0, 0);
    return {
      businessDate: localDateStr(windowStart),
      windowStart,
      cutoffAt: todayCutoff,
    };
  }
  const nextCutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hour, minute, 0, 0);
  return {
    businessDate: localDateStr(todayCutoff),
    windowStart: todayCutoff,
    cutoffAt: nextCutoff,
  };
}

function parseCsvRow(line: string): string[] {
  const cols: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

function fyCode(): string {
  const now = new Date();
  const y = now.getFullYear();
  const start = now.getMonth() >= 3 ? y : y - 1;
  return `${String(start).slice(2)}${String(start + 1).slice(2)}`;
}

export class FashionStore {
  constructor(private readonly db: DatabaseSync) {
    initSchema(this.db);
    seedIfEmpty(this.db);
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // --- Settings & Auth ------------------------------------------------------------------------

  getSettings(): ShopSettings {
    const row = this.db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, unknown>;
    return {
      shop_name: String(row.shop_name),
      branch_name: String(row.branch_name),
      branch_code: String(row.branch_code),
      address: String(row.address ?? ''),
      phone: String(row.phone ?? ''),
      gstin: String(row.gstin ?? ''),
      paper_mm: Number(row.paper_mm) === 58 ? 58 : 80,
      prices_include_tax: Boolean(row.prices_include_tax),
      round_to_rupee: Boolean(row.round_to_rupee),
      low_rate: Number(row.low_rate),
      slab_price_paise: Number(row.slab_price_paise),
      high_rate: Number(row.high_rate),
      return_days: Number(row.return_days),
      discount_approval_pct: Number(row.discount_approval_pct),
      day_cutoff_time: parseCutoffHHMM(String(row.day_cutoff_time ?? '12:00')).normalized,
      next_barcode: Number(row.next_barcode),
      next_bill_seq: Number(row.next_bill_seq),
      next_return_seq: Number(row.next_return_seq),
    };
  }

  updateSettings(patch: Partial<ShopSettings>): ShopSettings {
    const cur = this.getSettings();
    const next = { ...cur, ...patch };
    if (!next.shop_name.trim()) throw new Error('Shop name cannot be empty');
    if (!Number.isFinite(next.low_rate) || next.low_rate < 0 || next.low_rate > 100) {
      throw new Error('Low GST rate must be between 0 and 100');
    }
    if (!Number.isFinite(next.high_rate) || next.high_rate < 0 || next.high_rate > 100) {
      throw new Error('High GST rate must be between 0 and 100');
    }
    if (!Number.isFinite(next.slab_price_paise) || next.slab_price_paise < 0) {
      throw new Error('GST slab threshold cannot be negative');
    }
    if (!Number.isInteger(next.return_days) || next.return_days < 0) {
      throw new Error('Return window days must be a non-negative whole number');
    }
    if (!Number.isFinite(next.discount_approval_pct) || next.discount_approval_pct < 0 || next.discount_approval_pct > 100) {
      throw new Error('Discount approval % must be between 0 and 100');
    }
    if (patch.day_cutoff_time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(patch.day_cutoff_time.trim())) {
      throw new Error('Day cutoff time must be in HH:MM (24-hour) format');
    }
    const cutoffNormalized = parseCutoffHHMM(next.day_cutoff_time).normalized;
    this.db
      .prepare(`
        UPDATE settings
        SET shop_name = ?, branch_name = ?, branch_code = ?, address = ?, phone = ?, gstin = ?,
            paper_mm = ?, prices_include_tax = ?, round_to_rupee = ?,
            low_rate = ?, slab_price_paise = ?, high_rate = ?,
            return_days = ?, discount_approval_pct = ?, day_cutoff_time = ?
        WHERE id = 1
      `)
      .run(
        next.shop_name.trim(),
        next.branch_name.trim(),
        next.branch_code.trim().toUpperCase().slice(0, 6) || 'SHOP',
        next.address.trim(),
        next.phone.trim(),
        next.gstin.trim().toUpperCase(),
        next.paper_mm,
        next.prices_include_tax ? 1 : 0,
        next.round_to_rupee ? 1 : 0,
        next.low_rate,
        next.slab_price_paise,
        next.high_rate,
        next.return_days,
        next.discount_approval_pct,
        cutoffNormalized,
      );
    return this.getSettings();
  }

  listStaff(includeInactive = false): StaffUser[] {
    const sql = includeInactive
      ? 'SELECT id, full_name, role, is_active, created_at FROM staff_users ORDER BY role, full_name'
      : 'SELECT id, full_name, role, is_active, created_at FROM staff_users WHERE is_active = 1 ORDER BY role, full_name';
    const rows = this.db.prepare(sql).all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      full_name: String(r.full_name),
      role: String(r.role) as StaffRole,
      is_active: Boolean(r.is_active),
      created_at: String(r.created_at),
    }));
  }

  verifyStaffPin(pin: string, requiredRoles?: StaffRole[]): StaffUser {
    const rows = this.db
      .prepare('SELECT id, full_name, role, pin_hash, is_active, created_at FROM staff_users WHERE is_active = 1')
      .all() as Record<string, unknown>[];
    for (const row of rows) {
      if (verifyPin(pin, String(row.pin_hash))) {
        const role = String(row.role) as StaffRole;
        if (requiredRoles && !requiredRoles.includes(role)) {
          throw new Error('Manager or Owner PIN is required for this action');
        }
        return {
          id: String(row.id),
          full_name: String(row.full_name),
          role,
          is_active: true,
          created_at: String(row.created_at),
        };
      }
    }
    throw new Error('Invalid PIN');
  }

  createStaff(fullName: string, role: StaffRole, pin: string): StaffUser {
    if (!/^\d{4,6}$/.test(pin)) throw new Error('PIN must be 4 to 6 digits');
    const existing = this.db
      .prepare('SELECT pin_hash FROM staff_users WHERE is_active = 1')
      .all() as { pin_hash: string }[];
    if (existing.some((r) => verifyPin(pin, r.pin_hash))) {
      throw new Error('Another active staff member already uses this PIN');
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO staff_users (id, full_name, role, pin_hash, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)')
      .run(id, fullName.trim(), role, hashPin(pin), now);
    return { id, full_name: fullName.trim(), role, is_active: true, created_at: now };
  }

  updateStaffPin(userId: string, newPin: string): void {
    if (!/^\d{4,6}$/.test(newPin)) throw new Error('PIN must be 4 to 6 digits');
    const others = this.db
      .prepare('SELECT id, pin_hash FROM staff_users WHERE is_active = 1 AND id <> ?')
      .all(userId) as { id: string; pin_hash: string }[];
    if (others.some((r) => verifyPin(newPin, r.pin_hash))) {
      throw new Error('Another active staff member already uses this PIN');
    }
    this.db.prepare('UPDATE staff_users SET pin_hash = ? WHERE id = ?').run(hashPin(newPin), userId);
  }

  setStaffActive(userId: string, active: boolean): void {
    if (!active) {
      const target = this.db.prepare('SELECT role, is_active FROM staff_users WHERE id = ?').get(userId) as
        | { role: string; is_active: number }
        | undefined;
      if (target && target.role === 'owner' && target.is_active === 1) {
        const cnt = this.db
          .prepare("SELECT COUNT(*) AS cnt FROM staff_users WHERE role = 'owner' AND is_active = 1 AND id <> ?")
          .get(userId) as { cnt: number };
        if (cnt.cnt === 0) {
          throw new Error('Cannot disable the last active owner');
        }
      }
    }
    this.db.prepare('UPDATE staff_users SET is_active = ? WHERE id = ?').run(active ? 1 : 0, userId);
  }

  // --- Categories & Catalog ------------------------------------------------------------------

  listCategories(): Category[] {
    const rows = this.db
      .prepare('SELECT id, name, sort_order, is_active FROM categories WHERE is_active = 1 ORDER BY sort_order, name')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      sort_order: Number(r.sort_order),
      is_active: Boolean(r.is_active),
    }));
  }

  createCategory(name: string): Category {
    const clean = name.trim();
    if (!clean) throw new Error('Category name is required');
    const id = crypto.randomUUID();
    const maxRow = this.db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_sort FROM categories').get() as {
      next_sort: number;
    };
    this.db.prepare('INSERT INTO categories (id, name, sort_order, is_active) VALUES (?, ?, ?, 1)').run(id, clean, maxRow.next_sort);
    return { id, name: clean, sort_order: maxRow.next_sort, is_active: true };
  }

  private mapVariant(r: Record<string, unknown>): Variant {
    return {
      id: String(r.id),
      product_id: String(r.product_id),
      size: String(r.size),
      colour: String(r.colour),
      sku: r.sku ? String(r.sku) : null,
      barcode: r.barcode ? String(r.barcode) : null,
      mrp_paise: r.mrp_paise != null ? Number(r.mrp_paise) : null,
      price_paise: Number(r.price_paise),
      cost_paise: r.cost_paise != null ? Number(r.cost_paise) : null,
      stock_qty: Number(r.stock_qty),
      low_stock_level: r.low_stock_level != null ? Number(r.low_stock_level) : null,
      exchange_count: Number(r.exchange_count ?? 0),
      sort_order: Number(r.sort_order),
      is_active: Boolean(r.is_active),
    };
  }

  listProducts(search?: string, categoryId?: string, includeInactive = false): Product[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (!includeInactive) where.push('p.is_active = 1');
    if (categoryId) {
      where.push('p.category_id = ?');
      params.push(categoryId);
    }
    if (search?.trim()) {
      const q = `%${search.trim()}%`;
      where.push('(p.name LIKE ? OR p.brand LIKE ? OR p.style_code LIKE ? OR EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND (v.barcode = ? OR v.sku LIKE ?)))');
      params.push(q, q, q, search.trim(), q);
    }
    const sql = `
      SELECT p.*, c.name AS category_name
      FROM products p
      JOIN categories c ON c.id = p.category_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY p.name
    `;
    const prodRows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    if (prodRows.length === 0) return [];

    const varStmt = this.db.prepare(
      `SELECT * FROM variants WHERE product_id = ? ${includeInactive ? '' : 'AND is_active = 1'} ORDER BY sort_order, colour, size`,
    );
    return prodRows.map((p) => {
      const vars = (varStmt.all(String(p.id)) as Record<string, unknown>[]).map((v) => this.mapVariant(v));
      return {
        id: String(p.id),
        category_id: String(p.category_id),
        category_name: String(p.category_name),
        name: String(p.name),
        brand: p.brand ? String(p.brand) : null,
        style_code: p.style_code ? String(p.style_code) : null,
        hsn_code: p.hsn_code ? String(p.hsn_code) : null,
        tax_mode: String(p.tax_mode) as TaxMode,
        fixed_tax_rate: p.fixed_tax_rate != null ? Number(p.fixed_tax_rate) : null,
        season: p.season ? String(p.season) : null,
        description: p.description ? String(p.description) : null,
        is_active: Boolean(p.is_active),
        variants: vars,
      };
    });
  }

  lookupVariantByCode(code: string): CatalogVariantHit | null {
    const trimmed = code.trim();
    if (!trimmed) return null;
    const vRow =
      (this.db.prepare('SELECT * FROM variants WHERE barcode = ? AND is_active = 1').get(trimmed) as Record<string, unknown> | undefined) ??
      (this.db.prepare('SELECT * FROM variants WHERE UPPER(sku) = UPPER(?) AND is_active = 1').get(trimmed) as Record<string, unknown> | undefined);
    if (!vRow) return null;
    const pRow = this.db
      .prepare('SELECT p.*, c.name AS category_name FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ? AND p.is_active = 1')
      .get(String(vRow.product_id)) as Record<string, unknown> | undefined;
    if (!pRow) return null;
    return {
      variant: this.mapVariant(vRow),
      product: {
        id: String(pRow.id),
        category_id: String(pRow.category_id),
        category_name: String(pRow.category_name),
        name: String(pRow.name),
        brand: pRow.brand ? String(pRow.brand) : null,
        style_code: pRow.style_code ? String(pRow.style_code) : null,
        hsn_code: pRow.hsn_code ? String(pRow.hsn_code) : null,
        tax_mode: String(pRow.tax_mode) as TaxMode,
        fixed_tax_rate: pRow.fixed_tax_rate != null ? Number(pRow.fixed_tax_rate) : null,
        season: pRow.season ? String(pRow.season) : null,
        description: pRow.description ? String(pRow.description) : null,
        is_active: Boolean(pRow.is_active),
      },
    };
  }

  private allocateBarcode(): string {
    const row = this.db.prepare('SELECT next_barcode FROM settings WHERE id = 1').get() as { next_barcode: number };
    const code = buildInStoreEan13(row.next_barcode);
    this.db.prepare('UPDATE settings SET next_barcode = next_barcode + 1 WHERE id = 1').run();
    return code;
  }

  createProductWithGrid(input: {
    category_id: string;
    name: string;
    brand?: string | null;
    style_code?: string | null;
    hsn_code?: string | null;
    tax_mode: TaxMode;
    fixed_tax_rate?: number | null;
    season?: string | null;
    sizes: string[];
    colours: string[];
    mrp_paise?: number | null;
    price_paise: number;
    cost_paise?: number | null;
    opening_stock?: number;
    user_id: string;
  }): Product {
    return this.tx(() => {
      const sizes = input.sizes.map((s) => s.trim()).filter(Boolean);
      const colours = input.colours.map((c) => c.trim()).filter(Boolean);
      if (!input.name.trim()) throw new Error('Product name is required');
      if (sizes.length === 0) throw new Error('At least one size is required');
      if (colours.length === 0) colours.push('Default');
      if (input.mrp_paise != null && input.price_paise > input.mrp_paise) {
        throw new Error('Selling price cannot exceed MRP');
      }

      const pid = crypto.randomUUID();
      const now = new Date().toISOString();
      const style = input.style_code?.trim() || null;

      this.db
        .prepare(`
          INSERT INTO products (id, category_id, name, brand, style_code, hsn_code, tax_mode, fixed_tax_rate, season, is_active, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
        `)
        .run(
          pid,
          input.category_id,
          input.name.trim(),
          input.brand?.trim() || null,
          style,
          input.hsn_code?.trim() || null,
          input.tax_mode,
          input.tax_mode === 'fixed' ? (input.fixed_tax_rate ?? 18) : null,
          input.season?.trim() || null,
          now,
        );

      const insVar = this.db.prepare(`
        INSERT INTO variants (id, product_id, size, colour, sku, barcode, mrp_paise, price_paise, cost_paise, stock_qty, low_stock_level, sort_order, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 3, ?, 1)
      `);
      const insMove = this.db.prepare(`
        INSERT INTO stock_movements (id, variant_id, kind, quantity, balance_after, unit_cost_paise, reason, created_by_id, created_at)
        VALUES (?, ?, 'count', ?, ?, ?, 'Opening stock', ?, ?)
      `);

      const opening = Math.max(0, Math.trunc(input.opening_stock ?? 0));
      let sort = 0;
      for (const colour of colours) {
        for (const size of sizes) {
          const vid = crypto.randomUUID();
          const colourCode = colour.trim().replace(/[^a-zA-Z0-9]+/g, '').toUpperCase() || 'DEF';
          const sizeCode = size.trim().replace(/[^a-zA-Z0-9]+/g, '').toUpperCase() || 'STD';
          const sku = style ? `${style}-${colourCode}-${sizeCode}` : null;
          const barcode = this.allocateBarcode();
          insVar.run(
            vid,
            pid,
            size,
            colour,
            sku,
            barcode,
            input.mrp_paise ?? null,
            input.price_paise,
            input.cost_paise ?? null,
            opening,
            sort++,
          );
          if (opening > 0) {
            insMove.run(crypto.randomUUID(), vid, opening, opening, input.cost_paise ?? null, input.user_id, now);
          }
        }
      }

      return this.listProducts(undefined, undefined, true).find((p) => p.id === pid)!;
    });
  }

  importCatalogCsv(
    csvText: string,
    userId: string,
  ): { createdProducts: number; createdVariants: number; updatedVariants: number; errors: string[] } {
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) throw new Error('CSV needs a header row and at least one data row');

    const headers = parseCsvRow(lines[0]!).map((h) => h.toLowerCase());
    const idx = (name: string) => headers.indexOf(name);
    const reqCols = ['name', 'category', 'size', 'price'];
    for (const col of reqCols) {
      if (idx(col) === -1) throw new Error(`Missing required CSV column: ${col}`);
    }

    return this.tx(() => {
      let createdProducts = 0;
      let createdVariants = 0;
      let updatedVariants = 0;
      const errors: string[] = [];
      const now = new Date().toISOString();

      const catCache = new Map<string, string>();
      for (const c of this.listCategories()) {
        catCache.set(c.name.toLowerCase(), c.id);
      }

      for (let i = 1; i < lines.length; i++) {
        const cols = parseCsvRow(lines[i]!);
        const get = (col: string) => {
          const pos = idx(col);
          return pos >= 0 ? (cols[pos] ?? '') : '';
        };

        const name = get('name');
        const category = get('category');
        const size = get('size');
        const colour = get('colour') || 'Default';
        const priceNum = Number(get('price'));
        const mrpRaw = get('mrp');
        const mrpNum = mrpRaw ? Number(mrpRaw) : null;
        if (mrpNum != null && (!Number.isFinite(mrpNum) || mrpNum < 0)) {
          errors.push(`Row ${i + 1}: invalid MRP`);
          continue;
        }
        const mrpPaise = mrpNum != null ? Math.round(mrpNum * 100) : null;
        const pricePaise = Math.round(priceNum * 100);

        if (!name || !category || !size || !Number.isFinite(priceNum) || pricePaise < 0) {
          errors.push(`Row ${i + 1}: invalid name, category, size, or price`);
          continue;
        }
        if (mrpPaise != null && pricePaise > mrpPaise) {
          errors.push(`Row ${i + 1}: price cannot exceed MRP`);
          continue;
        }

        const gstRaw = get('gst_rate');
        const fixedRate = gstRaw ? Number(gstRaw) : null;
        if (fixedRate != null && (!Number.isFinite(fixedRate) || fixedRate < 0 || fixedRate > 100)) {
          errors.push(`Row ${i + 1}: invalid GST rate`);
          continue;
        }
        const openingRaw = get('opening_stock');
        const openingNum = openingRaw ? Number(openingRaw) : 0;
        if (!Number.isFinite(openingNum) || openingNum < 0) {
          errors.push(`Row ${i + 1}: invalid opening stock`);
          continue;
        }

        let catId = catCache.get(category.toLowerCase());
        if (!catId) {
          catId = this.createCategory(category).id;
          catCache.set(category.toLowerCase(), catId);
        }

        const styleCode = get('style_code') || null;
        const brand = get('brand') || null;
        const hsn = get('hsn') || null;
        const taxMode: TaxMode = gstRaw ? 'fixed' : 'slab';

        let prodRow = styleCode
          ? (this.db.prepare('SELECT id FROM products WHERE style_code = ?').get(styleCode) as { id: string } | undefined)
          : (this.db.prepare('SELECT id FROM products WHERE category_id = ? AND LOWER(name) = LOWER(?)').get(catId, name) as
              | { id: string }
              | undefined);

        if (!prodRow) {
          const pid = crypto.randomUUID();
          this.db
            .prepare(
              'INSERT INTO products (id, category_id, name, brand, style_code, hsn_code, tax_mode, fixed_tax_rate, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)',
            )
            .run(pid, catId, name, brand, styleCode, hsn, taxMode, fixedRate, now);
          prodRow = { id: pid };
          createdProducts++;
        }

        const sku = get('sku') || null;
        const barcode = get('barcode') || null;
        const existingVar = this.db
          .prepare('SELECT id FROM variants WHERE product_id = ? AND size = ? AND colour = ?')
          .get(prodRow.id, size, colour) as { id: string } | undefined;

        if (existingVar) {
          this.db
            .prepare('UPDATE variants SET price_paise = ?, mrp_paise = COALESCE(?, mrp_paise), sku = COALESCE(?, sku), barcode = COALESCE(?, barcode) WHERE id = ?')
            .run(pricePaise, mrpPaise, sku, barcode, existingVar.id);
          updatedVariants++;
        } else {
          const vid = crypto.randomUUID();
          const finalBarcode = barcode || this.allocateBarcode();
          const opening = Math.trunc(openingNum);
          this.db
            .prepare(
              'INSERT INTO variants (id, product_id, size, colour, sku, barcode, mrp_paise, price_paise, stock_qty, low_stock_level, sort_order, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 3, 0, 1)',
            )
            .run(vid, prodRow.id, size, colour, sku, finalBarcode, mrpPaise, pricePaise, opening);
          if (opening > 0) {
            this.db
              .prepare(
                "INSERT INTO stock_movements (id, variant_id, kind, quantity, balance_after, reason, created_by_id, created_at) VALUES (?, ?, 'count', ?, ?, 'CSV import opening stock', ?, ?)",
              )
              .run(crypto.randomUUID(), vid, opening, opening, userId, now);
          }
          createdVariants++;
        }
      }

      return { createdProducts, createdVariants, updatedVariants, errors };
    });
  }

  // --- Stock & Purchases ---------------------------------------------------------------------

  private moveStock(
    variantId: string,
    kind: StockMovement['kind'],
    delta: number,
    userId: string,
    opts: { reason?: string | null; unitCostPaise?: number | null; purchaseId?: string | null; saleId?: string | null; returnId?: string | null } = {},
  ): number {
    const row = this.db.prepare('SELECT stock_qty FROM variants WHERE id = ?').get(variantId) as { stock_qty: number } | undefined;
    if (!row) throw new Error('Variant not found');
    const nextQty = row.stock_qty + delta;
    if (nextQty < 0) {
      throw new Error('Insufficient stock: stock quantity cannot go below zero');
    }
    this.db.prepare('UPDATE variants SET stock_qty = ? WHERE id = ?').run(nextQty, variantId);
    if (opts.unitCostPaise != null) {
      this.db.prepare('UPDATE variants SET cost_paise = ? WHERE id = ?').run(opts.unitCostPaise, variantId);
    }
    this.db
      .prepare(`
        INSERT INTO stock_movements (id, variant_id, kind, quantity, balance_after, unit_cost_paise, reason, purchase_id, sale_id, return_id, created_by_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        crypto.randomUUID(),
        variantId,
        kind,
        delta,
        nextQty,
        opts.unitCostPaise ?? null,
        opts.reason ?? null,
        opts.purchaseId ?? null,
        opts.saleId ?? null,
        opts.returnId ?? null,
        userId,
        new Date().toISOString(),
      );
    return nextQty;
  }

  receivePurchase(input: PurchaseInput, userId: string): { id: string; total_cost_paise: number } {
    if (input.lines.length === 0) throw new Error('Add at least one item to receive');
    return this.tx(() => {
      const pid = crypto.randomUUID();
      const now = new Date().toISOString();
      let totalCost = 0;
      for (const l of input.lines) {
        if (l.quantity <= 0) throw new Error('Received quantity must be greater than zero');
        if (l.unit_cost_paise != null) totalCost += l.quantity * l.unit_cost_paise;
      }
      this.db
        .prepare(
          'INSERT INTO purchases (id, supplier_name, invoice_number, received_on, notes, total_cost_paise, created_by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(pid, input.supplier_name?.trim() || null, input.invoice_number?.trim() || null, input.received_on, input.notes?.trim() || null, totalCost, userId, now);

      for (const l of input.lines) {
        this.moveStock(l.variant_id, 'purchase', l.quantity, userId, {
          unitCostPaise: l.unit_cost_paise,
          purchaseId: pid,
        });
      }
      return { id: pid, total_cost_paise: totalCost };
    });
  }

  adjustStock(input: { variant_id: string; mode: 'count' | 'delta'; value: number; reason: string; user_id: string }): number {
    return this.tx(() => {
      const row = this.db.prepare('SELECT stock_qty FROM variants WHERE id = ?').get(input.variant_id) as { stock_qty: number } | undefined;
      if (!row) throw new Error('Variant not found');
      const delta = input.mode === 'count' ? input.value - row.stock_qty : input.value;
      if (delta === 0) return row.stock_qty;
      return this.moveStock(input.variant_id, input.mode === 'count' ? 'count' : 'adjustment', delta, input.user_id, {
        reason: input.reason.trim() || 'Manual adjustment',
      });
    });
  }

  listStockMovements(variantId?: string, limit = 80): StockMovement[] {
    const sql = `
      SELECT m.*, p.name AS product_name, v.size, v.colour
      FROM stock_movements m
      JOIN variants v ON v.id = m.variant_id
      JOIN products p ON p.id = v.product_id
      ${variantId ? 'WHERE m.variant_id = ?' : ''}
      ORDER BY m.created_at DESC
      LIMIT ?
    `;
    const rows = (variantId ? this.db.prepare(sql).all(variantId, limit) : this.db.prepare(sql).all(limit)) as Record<
      string,
      unknown
    >[];
    return rows.map((r) => ({
      id: String(r.id),
      variant_id: String(r.variant_id),
      product_name: String(r.product_name),
      size: String(r.size),
      colour: String(r.colour),
      kind: String(r.kind) as StockMovement['kind'],
      quantity: Number(r.quantity),
      balance_after: Number(r.balance_after),
      unit_cost_paise: r.unit_cost_paise != null ? Number(r.unit_cost_paise) : null,
      reason: r.reason ? String(r.reason) : null,
      created_at: String(r.created_at),
    }));
  }

  // --- Customers & Store Credits -------------------------------------------------------------

  upsertCustomer(name: string, phone: string, gstin?: string | null): Customer {
    const cleanPhone = phone.replace(/\D/g, '');
    if (cleanPhone.length < 10) throw new Error('Enter a valid 10-digit mobile number');
    const existing = this.db.prepare('SELECT * FROM customers WHERE phone = ?').get(cleanPhone) as Record<string, unknown> | undefined;
    if (existing) {
      if (name.trim()) {
        this.db
          .prepare('UPDATE customers SET name = ?, gstin = COALESCE(?, gstin) WHERE id = ?')
          .run(name.trim(), gstin?.trim().toUpperCase() || null, String(existing.id));
      }
      const updated = this.db.prepare('SELECT * FROM customers WHERE id = ?').get(String(existing.id)) as Record<string, unknown>;
      return {
        id: String(updated.id),
        name: String(updated.name),
        phone: String(updated.phone),
        gstin: updated.gstin ? String(updated.gstin) : null,
        address: updated.address ? String(updated.address) : null,
      };
    }
    const id = crypto.randomUUID();
    this.db
      .prepare('INSERT INTO customers (id, name, phone, gstin, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, name.trim() || 'Walk-in Customer', cleanPhone, gstin?.trim().toUpperCase() || null, new Date().toISOString());
    return { id, name: name.trim() || 'Walk-in Customer', phone: cleanPhone, gstin: gstin?.trim().toUpperCase() || null, address: null };
  }

  findCustomerByPhone(phone: string): Customer | null {
    const cleanPhone = phone.replace(/\D/g, '');
    if (!cleanPhone) return null;
    const row = this.db.prepare('SELECT * FROM customers WHERE phone = ?').get(cleanPhone) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      name: String(row.name),
      phone: String(row.phone),
      gstin: row.gstin ? String(row.gstin) : null,
      address: row.address ? String(row.address) : null,
    };
  }

  getStoreCredit(code: string): StoreCredit | null {
    const row = this.db.prepare('SELECT * FROM store_credits WHERE UPPER(code) = UPPER(?)').get(code.trim()) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      code: String(row.code),
      return_id: String(row.return_id),
      customer_id: row.customer_id ? String(row.customer_id) : null,
      amount_paise: Number(row.amount_paise),
      balance_paise: Number(row.balance_paise),
      status: String(row.status) as StoreCredit['status'],
      created_at: String(row.created_at),
    };
  }

  // --- Daily Session (auto-started on first bill, auto-closed at cutoff, manual Close Day) ----

  private mapShiftRow(row: Record<string, unknown>): Shift {
    return {
      id: String(row.id),
      day_number: Number(row.day_number ?? 1),
      session_number: Number(row.session_number ?? 1),
      business_date: String(row.business_date ?? ''),
      cutoff_at: String(row.cutoff_at ?? ''),
      user_id: String(row.user_id),
      user_name: String(row.user_name ?? ''),
      start_time: String(row.start_time),
      end_time: row.end_time ? String(row.end_time) : null,
      opening_cash_paise: Number(row.opening_cash_paise ?? 0),
      closing_cash_paise: row.closing_cash_paise != null ? Number(row.closing_cash_paise) : null,
      expected_cash_paise: row.expected_cash_paise != null ? Number(row.expected_cash_paise) : null,
      variance_paise: row.variance_paise != null ? Number(row.variance_paise) : null,
      status: String(row.status) as Shift['status'],
      is_zero_activity: Boolean(row.is_zero_activity),
    };
  }

  private computeSessionExpectedCash(shiftId: string, openingCashPaise: number): {
    expected: number;
    hasActivity: boolean;
  } {
    const cashInRow = this.db
      .prepare("SELECT COALESCE(SUM(amount_paise), 0) AS total FROM payments WHERE shift_id = ? AND payment_mode = 'cash'")
      .get(shiftId) as { total: number };
    const cashOutRow = this.db
      .prepare("SELECT COALESCE(SUM(total_paise), 0) AS total FROM returns WHERE shift_id = ? AND refund_mode = 'cash'")
      .get(shiftId) as { total: number };
    const activityRow = this.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM sales WHERE shift_id = ? AND status = 'paid')
              + (SELECT COUNT(*) FROM returns WHERE shift_id = ?) AS cnt`,
      )
      .get(shiftId, shiftId) as { cnt: number };

    return {
      expected: openingCashPaise + cashInRow.total - cashOutRow.total,
      hasActivity: activityRow.cnt > 0,
    };
  }

  private _syncDailySessions(now: Date = new Date()): void {
    const settings = this.getSettings();
    const current = getTradingWindow(now, settings.day_cutoff_time);
    const { hour, minute } = parseCutoffHHMM(settings.day_cutoff_time);

    // 1. Auto-close any open session whose cutoff_at has passed.
    const openRows = this.db
      .prepare("SELECT * FROM shifts WHERE status = 'open' ORDER BY start_time ASC")
      .all() as Record<string, unknown>[];

    for (const openRow of openRows) {
      const cutoffStr = String(openRow.cutoff_at ?? '');
      const fallbackCutoff = (() => {
        const bDate = String(openRow.business_date || String(openRow.start_time).slice(0, 10));
        const nextDate = addDaysToDateStr(bDate, 1);
        const [ny, nm, nd] = nextDate.split('-').map(Number);
        return new Date(ny!, (nm ?? 1) - 1, nd ?? 1, hour, minute, 0, 0);
      })();
      const cutoffDate = cutoffStr ? new Date(cutoffStr) : fallbackCutoff;

      if (now.getTime() >= cutoffDate.getTime()) {
        const shiftId = String(openRow.id);
        const { expected, hasActivity } = this.computeSessionExpectedCash(
          shiftId,
          Number(openRow.opening_cash_paise ?? 0),
        );
        this.db
          .prepare(
            `UPDATE shifts
             SET end_time = ?, expected_cash_paise = ?, status = 'auto_closed',
                 is_zero_activity = ?
             WHERE id = ?`,
          )
          .run(cutoffDate.toISOString(), expected, hasActivity ? 0 : 1, shiftId);
      }
    }

    // 2. Backfill empty closed days for any missed calendar trading days (holidays / closed shop).
    const latest = this.db
      .prepare('SELECT * FROM shifts ORDER BY day_number DESC, session_number DESC LIMIT 1')
      .get() as Record<string, unknown> | undefined;

    if (latest) {
      const latestBDate = String(latest.business_date || String(latest.start_time).slice(0, 10));
      // Guard against system clock jumping backwards: only backfill strictly forward.
      if (latestBDate < current.businessDate) {
        let nextDayNum = Number(latest.day_number ?? 1) + 1;
        const fallbackUserId = String(latest.user_id);
        let d = addDaysToDateStr(latestBDate, 1);
        const insEmpty = this.db.prepare(`
          INSERT INTO shifts (
            id, day_number, session_number, business_date, cutoff_at,
            user_id, start_time, end_time, opening_cash_paise, closing_cash_paise,
            expected_cash_paise, variance_paise, status, is_zero_activity
          ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, 0, 0, 0, 0, 'auto_closed', ?)
        `);

        while (d < current.businessDate) {
          const [y, m, day] = d.split('-').map(Number);
          const wStart = new Date(y!, (m ?? 1) - 1, day ?? 1, hour, minute, 0, 0);
          const wCutoff = new Date(y!, (m ?? 1) - 1, (day ?? 1) + 1, hour, minute, 0, 0);
          const cntRow = this.db
            .prepare(
              `SELECT (SELECT COUNT(*) FROM sales WHERE business_date = ? AND status = 'paid')
                    + (SELECT COUNT(*) FROM returns WHERE business_date = ?) AS cnt`,
            )
            .get(d, d) as { cnt: number };
          insEmpty.run(
            crypto.randomUUID(),
            nextDayNum++,
            d,
            wCutoff.toISOString(),
            fallbackUserId,
            wStart.toISOString(),
            wCutoff.toISOString(),
            cntRow.cnt === 0 ? 1 : 0,
          );
          d = addDaysToDateStr(d, 1);
        }
      }
    }
  }

  syncDailySessions(now: Date = new Date()): void {
    this.tx(() => {
      this._syncDailySessions(now);
    });
  }

  getNextDayPreview(now: Date = new Date()): DayPreview {
    this.syncDailySessions(now);
    const open = this.db
      .prepare("SELECT day_number, business_date, cutoff_at FROM shifts WHERE status = 'open' ORDER BY start_time DESC LIMIT 1")
      .get() as { day_number: number; business_date: string; cutoff_at: string } | undefined;
    if (open) {
      return {
        day_number: Number(open.day_number),
        business_date: String(open.business_date),
        cutoff_at: String(open.cutoff_at),
        is_open: true,
      };
    }

    const settings = this.getSettings();
    const current = getTradingWindow(now, settings.day_cutoff_time);
    const sameDay = this.db
      .prepare('SELECT day_number FROM shifts WHERE business_date = ? ORDER BY session_number DESC LIMIT 1')
      .get(current.businessDate) as { day_number: number } | undefined;

    const dayNumber = sameDay
      ? Number(sameDay.day_number)
      : Number(
          (this.db.prepare('SELECT COALESCE(MAX(day_number), 0) AS max_day FROM shifts').get() as { max_day: number })
            .max_day,
        ) + 1;

    return {
      day_number: dayNumber,
      business_date: current.businessDate,
      cutoff_at: current.cutoffAt.toISOString(),
      is_open: false,
    };
  }

  getOpenShift(_userId?: string, now: Date = new Date()): Shift | null {
    this.syncDailySessions(now);
    const row = this.db
      .prepare(
        "SELECT s.*, u.full_name AS user_name FROM shifts s JOIN staff_users u ON u.id = s.user_id WHERE s.status = 'open' ORDER BY s.start_time DESC LIMIT 1",
      )
      .get() as Record<string, unknown> | undefined;
    return row ? this.mapShiftRow(row) : null;
  }

  private ensureActiveDaySession(userId: string, now: Date = new Date()): Shift {
    this._syncDailySessions(now);
    const existingOpen = this.db
      .prepare(
        "SELECT s.*, u.full_name AS user_name FROM shifts s JOIN staff_users u ON u.id = s.user_id WHERE s.status = 'open' ORDER BY s.start_time DESC LIMIT 1",
      )
      .get() as Record<string, unknown> | undefined;
    if (existingOpen) {
      return this.mapShiftRow(existingOpen);
    }

    const settings = this.getSettings();
    const current = getTradingWindow(now, settings.day_cutoff_time);

    const sameDayRow = this.db
      .prepare(
        'SELECT day_number, COALESCE(MAX(session_number), 0) AS max_sess FROM shifts WHERE business_date = ? GROUP BY day_number',
      )
      .get(current.businessDate) as { day_number: number; max_sess: number } | undefined;

    let dayNumber: number;
    let sessionNumber: number;
    if (sameDayRow) {
      dayNumber = Number(sameDayRow.day_number);
      sessionNumber = Number(sameDayRow.max_sess) + 1;
    } else {
      const maxRow = this.db.prepare('SELECT COALESCE(MAX(day_number), 0) AS max_day FROM shifts').get() as {
        max_day: number;
      };
      dayNumber = Number(maxRow.max_day) + 1;
      sessionNumber = 1;
    }

    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO shifts (
          id, day_number, session_number, business_date, cutoff_at,
          user_id, start_time, opening_cash_paise, status, is_zero_activity
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'open', 0)`,
      )
      .run(
        id,
        dayNumber,
        sessionNumber,
        current.businessDate,
        current.cutoffAt.toISOString(),
        userId,
        now.toISOString(),
      );

    const created = this.db
      .prepare('SELECT s.*, u.full_name AS user_name FROM shifts s JOIN staff_users u ON u.id = s.user_id WHERE s.id = ?')
      .get(id) as Record<string, unknown>;
    return this.mapShiftRow(created);
  }

  openShift(userId: string, openingCashPaise = 0, now: Date = new Date()): Shift {
    if (!Number.isFinite(openingCashPaise) || openingCashPaise < 0) {
      throw new Error('Cash in hand cannot be negative');
    }
    return this.tx(() => {
      const session = this.ensureActiveDaySession(userId, now);
      if (openingCashPaise > 0 && session.opening_cash_paise === 0) {
        this.db.prepare('UPDATE shifts SET opening_cash_paise = ? WHERE id = ?').run(Math.round(openingCashPaise), session.id);
        const updated = this.db
          .prepare('SELECT s.*, u.full_name AS user_name FROM shifts s JOIN staff_users u ON u.id = s.user_id WHERE s.id = ?')
          .get(session.id) as Record<string, unknown>;
        return this.mapShiftRow(updated);
      }
      return session;
    });
  }

  closeShift(shiftId: string, closingCashPaise?: number | null, now: Date = new Date()): Shift {
    if (closingCashPaise != null && (!Number.isFinite(closingCashPaise) || closingCashPaise < 0)) {
      throw new Error('Closing cash cannot be negative');
    }
    const shift = this.db.prepare("SELECT * FROM shifts WHERE id = ? AND status = 'open'").get(shiftId) as
      | Record<string, unknown>
      | undefined;
    if (!shift) throw new Error('Open daily session not found');

    const { expected, hasActivity } = this.computeSessionExpectedCash(shiftId, Number(shift.opening_cash_paise ?? 0));
    const counted = closingCashPaise != null ? Math.round(closingCashPaise) : expected;
    const variance = counted - expected;
    const endTime = now.toISOString();

    this.db
      .prepare(
        `UPDATE shifts
         SET end_time = ?, closing_cash_paise = ?, expected_cash_paise = ?, variance_paise = ?,
             status = 'closed', is_zero_activity = ?
         WHERE id = ?`,
      )
      .run(endTime, counted, expected, variance, hasActivity ? 0 : 1, shiftId);

    const row = this.db
      .prepare('SELECT s.*, u.full_name AS user_name FROM shifts s JOIN staff_users u ON u.id = s.user_id WHERE s.id = ?')
      .get(shiftId) as Record<string, unknown>;
    return this.mapShiftRow(row);
  }

  listDayHistory(limit = 60, includeZeroActivity = true, now: Date = new Date()): DayHistoryItem[] {
    this.syncDailySessions(now);
    const rows = this.db
      .prepare(
        `SELECT
           sh.day_number,
           sh.business_date,
           CASE
             WHEN SUM(CASE WHEN sh.status = 'open' THEN 1 ELSE 0 END) > 0 THEN 'open'
             WHEN SUM(CASE WHEN sh.status = 'closed' THEN 1 ELSE 0 END) > 0 THEN 'closed'
             ELSE 'auto_closed'
           END AS status,
           MIN(sh.start_time) AS opened_at,
           CASE
             WHEN SUM(CASE WHEN sh.status = 'open' THEN 1 ELSE 0 END) > 0 THEN NULL
             ELSE MAX(sh.end_time)
           END AS closed_at,
           MIN(sh.is_zero_activity) AS is_zero_activity,
           COALESCE((SELECT COUNT(*) FROM sales s WHERE s.business_date = sh.business_date AND s.status = 'paid'), 0) AS sales_count,
           COALESCE((SELECT SUM(s.grand_total_paise) FROM sales s WHERE s.business_date = sh.business_date AND s.status = 'paid'), 0) AS grand_total_paise,
           COALESCE((SELECT COUNT(*) FROM returns r WHERE r.business_date = sh.business_date), 0) AS returns_count,
           COALESCE((SELECT SUM(r.total_paise) FROM returns r WHERE r.business_date = sh.business_date), 0) AS returns_total_paise,
           COALESCE((SELECT SUM(p.amount_paise) FROM payments p JOIN sales s ON s.id = p.sale_id WHERE s.business_date = sh.business_date AND s.status = 'paid' AND p.payment_mode = 'cash'), 0)
             - COALESCE((SELECT SUM(r.total_paise) FROM returns r WHERE r.business_date = sh.business_date AND r.refund_mode = 'cash'), 0) AS net_cash_paise
         FROM shifts sh
         GROUP BY sh.day_number, sh.business_date
         ORDER BY sh.day_number DESC
         LIMIT ?`,
      )
      .all(limit) as Record<string, unknown>[];

    const mapped: DayHistoryItem[] = rows.map((r) => {
      const salesCount = Number(r.sales_count ?? 0);
      const returnsCount = Number(r.returns_count ?? 0);
      const isZero = salesCount === 0 && returnsCount === 0 && Boolean(r.is_zero_activity);
      return {
        day_number: Number(r.day_number),
        business_date: String(r.business_date),
        status: String(r.status) as DayHistoryItem['status'],
        is_zero_activity: isZero,
        sales_count: salesCount,
        grand_total_paise: Number(r.grand_total_paise ?? 0),
        returns_count: returnsCount,
        returns_total_paise: Number(r.returns_total_paise ?? 0),
        net_cash_paise: Number(r.net_cash_paise ?? 0),
        opened_at: String(r.opened_at),
        closed_at: r.closed_at ? String(r.closed_at) : null,
      };
    });

    return includeZeroActivity ? mapped : mapped.filter((d) => !d.is_zero_activity);
  }

  // --- Sales, Payments & Returns -------------------------------------------------------------

  createSale(input: SaleCreateInput, cashier: StaffUser, nowDate: Date = new Date()): Sale {
    if (input.lines.length === 0) throw new Error('Add at least one item to bill');
    if (input.payments.length === 0) throw new Error('Enter payment details');
    for (const p of input.payments) {
      if (!Number.isInteger(p.amount_paise) || p.amount_paise <= 0) {
        throw new Error('Payment amounts must be positive whole paise');
      }
    }

    return this.tx(() => {
      const settings = this.getSettings();
      const requestedByVariant = new Map<string, number>();
      const loaded = input.lines.map((line) => {
        const vRow = this.db
          .prepare('SELECT v.*, p.name AS product_name, p.hsn_code, p.tax_mode, p.fixed_tax_rate FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ? AND v.is_active = 1 AND p.is_active = 1')
          .get(line.variant_id) as Record<string, unknown> | undefined;
        if (!vRow) throw new Error('One of the selected items is inactive or missing');
        const stockQty = Number(vRow.stock_qty);
        const totalRequested = (requestedByVariant.get(line.variant_id) ?? 0) + line.quantity;
        requestedByVariant.set(line.variant_id, totalRequested);
        if (stockQty < totalRequested) {
          throw new Error(
            `Insufficient stock for ${String(vRow.product_name)} (${String(vRow.size)}/${String(vRow.colour)}): only ${stockQty} left`,
          );
        }
        const mrp = vRow.mrp_paise != null ? Number(vRow.mrp_paise) : null;
        if (mrp != null && line.unit_price_paise > mrp) {
          throw new Error(`Price cannot exceed MRP for ${String(vRow.product_name)}`);
        }
        return { input: line, vRow };
      });

      const needsOverridePin = loaded.some((x) => x.input.unit_price_paise !== Number(x.vRow.price_paise));
      const computed = computeApparelInvoice(
        loaded.map((x) => ({
          quantity: x.input.quantity,
          unitPricePaise: x.input.unit_price_paise,
          lineDiscountPaise: x.input.line_discount_paise,
          taxMode: String(x.vRow.tax_mode) as TaxMode,
          fixedRate: x.vRow.fixed_tax_rate != null ? Number(x.vRow.fixed_tax_rate) : null,
        })),
        input.bill_discount_paise,
        {
          lowRate: settings.low_rate,
          slabPricePaise: settings.slab_price_paise,
          highRate: settings.high_rate,
          inclusive: settings.prices_include_tax,
        },
        settings.round_to_rupee,
      );

      const discountPct = computed.subtotalPaise > 0 ? (computed.discountPaise * 100) / computed.subtotalPaise : 0;
      const needsHighDiscountPin = discountPct > settings.discount_approval_pct;
      if ((needsOverridePin || needsHighDiscountPin) && cashier.role === 'cashier') {
        if (!input.approver_pin) {
          throw new Error('Manager PIN required for price override or high discount');
        }
        this.verifyStaffPin(input.approver_pin, ['owner', 'manager']);
      }

      const paidTotal = input.payments.reduce((acc, p) => acc + p.amount_paise, 0);
      if (paidTotal < computed.grandTotalPaise) {
        throw new Error('Payment total is less than the grand total');
      }

      const saleNumber = `${settings.branch_code}/${fyCode()}/${String(settings.next_bill_seq).padStart(6, '0')}`;
      this.db.prepare('UPDATE settings SET next_bill_seq = next_bill_seq + 1 WHERE id = 1').run();

      const shift = this.ensureActiveDaySession(cashier.id, nowDate);
      const saleId = crypto.randomUUID();
      const bDate = shift.business_date;
      const now = nowDate.toISOString();

      this.db
        .prepare(`
          INSERT INTO sales (
            id, sale_number, business_date, customer_id, salesperson_id, cashier_id, shift_id,
            subtotal_paise, discount_paise, discount_reason, taxable_paise, cgst_paise, sgst_paise,
            round_off_paise, grand_total_paise, paid_paise, status, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?)
        `)
        .run(
          saleId,
          saleNumber,
          bDate,
          input.customer_id ?? null,
          input.salesperson_id ?? cashier.id,
          cashier.id,
          shift?.id ?? null,
          computed.subtotalPaise,
          computed.discountPaise,
          input.discount_reason?.trim() || null,
          computed.taxablePaise,
          computed.cgstPaise,
          computed.sgstPaise,
          computed.roundOffPaise,
          computed.grandTotalPaise,
          computed.grandTotalPaise,
          input.notes?.trim() || null,
          now,
        );

      const insLine = this.db.prepare(`
        INSERT INTO sale_lines (
          id, sale_id, variant_id, name_snapshot, size_snapshot, colour_snapshot, hsn_snapshot, barcode_snapshot,
          quantity, mrp_paise, unit_price_paise, line_discount_paise, discount_paise,
          tax_rate, taxable_paise, cgst_paise, sgst_paise, line_total_paise, returned_quantity
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      `);

      loaded.forEach((item, idx) => {
        const cLine = computed.lines[idx]!;
        insLine.run(
          crypto.randomUUID(),
          saleId,
          item.input.variant_id,
          String(item.vRow.product_name),
          String(item.vRow.size),
          String(item.vRow.colour),
          item.vRow.hsn_code ? String(item.vRow.hsn_code) : null,
          item.vRow.barcode ? String(item.vRow.barcode) : null,
          item.input.quantity,
          item.vRow.mrp_paise != null ? Number(item.vRow.mrp_paise) : null,
          item.input.unit_price_paise,
          item.input.line_discount_paise,
          cLine.discountPaise,
          cLine.taxRate,
          cLine.taxablePaise,
          cLine.cgstPaise,
          cLine.sgstPaise,
          cLine.lineTotalPaise,
        );
        this.moveStock(item.input.variant_id, 'sale', -item.input.quantity, cashier.id, {
          saleId,
          reason: `Sale ${saleNumber}`,
        });
      });

      const insPay = this.db.prepare(`
        INSERT INTO payments (id, sale_id, payment_mode, amount_paise, reference_id, credit_note_id, shift_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      let remainingDue = computed.grandTotalPaise;
      for (const p of input.payments) {
        if (remainingDue <= 0) break;
        const applied = Math.min(p.amount_paise, remainingDue);
        let creditNoteId: string | null = null;
        if (p.mode === 'credit_note') {
          if (!p.credit_note_code) throw new Error('Credit note code is required');
          const credit = this.getStoreCredit(p.credit_note_code);
          if (!credit || credit.status !== 'open' || credit.balance_paise <= 0) {
            throw new Error('Store credit is invalid or already used');
          }
          const redeem = Math.min(credit.balance_paise, applied);
          const nextBal = credit.balance_paise - redeem;
          this.db
            .prepare("UPDATE store_credits SET balance_paise = ?, status = ? WHERE id = ?")
            .run(nextBal, nextBal === 0 ? 'used' : 'open', credit.id);
          creditNoteId = credit.id;
          insPay.run(crypto.randomUUID(), saleId, 'credit_note', redeem, credit.code, creditNoteId, shift?.id ?? null, now);
          remainingDue -= redeem;
        } else {
          insPay.run(
            crypto.randomUUID(),
            saleId,
            p.mode,
            applied,
            p.reference_id?.trim() || null,
            null,
            shift?.id ?? null,
            now,
          );
          remainingDue -= applied;
        }
      }

      if (remainingDue > 0) {
        throw new Error('Payments did not cover the bill total');
      }

      return this.getSale(saleId)!;
    });
  }

  getSale(saleId: string): Sale | null {
    const s = this.db
      .prepare(`
        SELECT s.*, c.name AS customer_name, c.phone AS customer_phone, c.gstin AS customer_gstin,
               u.full_name AS cashier_name, sp.full_name AS salesperson_name
        FROM sales s
        LEFT JOIN customers c ON c.id = s.customer_id
        JOIN staff_users u ON u.id = s.cashier_id
        LEFT JOIN staff_users sp ON sp.id = s.salesperson_id
        WHERE s.id = ?
      `)
      .get(saleId) as Record<string, unknown> | undefined;
    if (!s) return null;

    const lineRows = this.db.prepare('SELECT * FROM sale_lines WHERE sale_id = ?').all(saleId) as Record<string, unknown>[];
    const payRows = this.db.prepare('SELECT * FROM payments WHERE sale_id = ? ORDER BY created_at').all(saleId) as Record<
      string,
      unknown
    >[];

    const lines: SaleLine[] = lineRows.map((l) => ({
      id: String(l.id),
      sale_id: String(l.sale_id),
      variant_id: String(l.variant_id),
      name_snapshot: String(l.name_snapshot),
      size_snapshot: String(l.size_snapshot),
      colour_snapshot: String(l.colour_snapshot),
      hsn_snapshot: l.hsn_snapshot ? String(l.hsn_snapshot) : null,
      barcode_snapshot: l.barcode_snapshot ? String(l.barcode_snapshot) : null,
      quantity: Number(l.quantity),
      mrp_paise: l.mrp_paise != null ? Number(l.mrp_paise) : null,
      unit_price_paise: Number(l.unit_price_paise),
      line_discount_paise: Number(l.line_discount_paise),
      discount_paise: Number(l.discount_paise),
      tax_rate: Number(l.tax_rate),
      taxable_paise: Number(l.taxable_paise),
      cgst_paise: Number(l.cgst_paise),
      sgst_paise: Number(l.sgst_paise),
      line_total_paise: Number(l.line_total_paise),
      returned_quantity: Number(l.returned_quantity),
    }));

    const payments: SalePayment[] = payRows.map((p) => ({
      id: String(p.id),
      sale_id: String(p.sale_id),
      payment_mode: String(p.payment_mode) as SalePayment['payment_mode'],
      amount_paise: Number(p.amount_paise),
      reference_id: p.reference_id ? String(p.reference_id) : null,
      credit_note_id: p.credit_note_id ? String(p.credit_note_id) : null,
      created_at: String(p.created_at),
    }));

    return {
      id: String(s.id),
      sale_number: String(s.sale_number),
      business_date: String(s.business_date),
      customer_id: s.customer_id ? String(s.customer_id) : null,
      customer_name: s.customer_name ? String(s.customer_name) : null,
      customer_phone: s.customer_phone ? String(s.customer_phone) : null,
      customer_gstin: s.customer_gstin ? String(s.customer_gstin) : null,
      salesperson_id: s.salesperson_id ? String(s.salesperson_id) : null,
      salesperson_name: s.salesperson_name ? String(s.salesperson_name) : null,
      cashier_id: String(s.cashier_id),
      cashier_name: String(s.cashier_name),
      subtotal_paise: Number(s.subtotal_paise),
      discount_paise: Number(s.discount_paise),
      discount_reason: s.discount_reason ? String(s.discount_reason) : null,
      taxable_paise: Number(s.taxable_paise),
      cgst_paise: Number(s.cgst_paise),
      sgst_paise: Number(s.sgst_paise),
      round_off_paise: Number(s.round_off_paise),
      grand_total_paise: Number(s.grand_total_paise),
      paid_paise: Number(s.paid_paise),
      status: String(s.status) as 'paid' | 'voided',
      created_at: String(s.created_at),
      lines,
      payments,
    };
  }

  searchSales(query?: string, onDate?: string, limit = 30): Sale[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (onDate) {
      where.push('s.business_date = ?');
      params.push(onDate);
    }
    if (query?.trim()) {
      const q = `%${query.trim()}%`;
      where.push('(s.sale_number LIKE ? OR c.phone LIKE ? OR c.name LIKE ?)');
      params.push(q, q, q);
    }
    const sql = `
      SELECT s.id
      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY s.created_at DESC
      LIMIT ?
    `;
    params.push(limit);
    const ids = this.db.prepare(sql).all(...params) as { id: string }[];
    return ids.map((r) => this.getSale(r.id)!);
  }

  createReturn(input: ReturnCreateInput, user: StaffUser, nowDate: Date = new Date()): SaleReturn {
    if (input.lines.length === 0) throw new Error('Select at least one line to return');
    if (!input.reason.trim()) throw new Error('Return reason is required');

    return this.tx(() => {
      const sale = this.getSale(input.sale_id);
      if (!sale || sale.status !== 'paid') throw new Error('Only paid sales can be returned');

      const settings = this.getSettings();
      const saleDay = new Date(`${sale.business_date}T00:00:00Z`).getTime();
      const nowDay = new Date(`${todayStr()}T00:00:00Z`).getTime();
      const ageDays = Math.floor((nowDay - saleDay) / 86400000);
      if (settings.return_days > 0 && ageDays > settings.return_days && user.role === 'cashier') {
        if (!input.approver_pin) throw new Error(`Return is older than ${settings.return_days} days; manager PIN required`);
        this.verifyStaffPin(input.approver_pin, ['owner', 'manager']);
      }

      const lineMap = new Map(sale.lines.map((l) => [l.id, l]));
      let totalPaise = 0;
      let taxablePaise = 0;
      let cgstPaise = 0;
      let sgstPaise = 0;

      const computedRetLines: {
        saleLine: SaleLine;
        qty: number;
        restock: boolean;
        amount: number;
        taxable: number;
        cgst: number;
        sgst: number;
      }[] = [];

      const seenSaleLineIds = new Set<string>();
      for (const req of input.lines) {
        if (seenSaleLineIds.has(req.sale_line_id)) {
          throw new Error('Duplicate sale line in return request');
        }
        seenSaleLineIds.add(req.sale_line_id);
        const sLine = lineMap.get(req.sale_line_id);
        if (!sLine) throw new Error('Sale line not found');
        const remainingQty = sLine.quantity - sLine.returned_quantity;
        if (!Number.isInteger(req.quantity) || req.quantity <= 0 || req.quantity > remainingQty) {
          throw new Error(`Invalid return quantity for ${sLine.name_snapshot}`);
        }
        // Proportional valuation; if returning remaining pieces, match exact line total minus previously returned.
        const prevRet = this.db
          .prepare('SELECT COALESCE(SUM(amount_paise), 0) AS amt, COALESCE(SUM(taxable_paise), 0) AS tax, COALESCE(SUM(cgst_paise), 0) AS c, COALESCE(SUM(sgst_paise), 0) AS s FROM return_lines WHERE sale_line_id = ?')
          .get(sLine.id) as { amt: number; tax: number; c: number; s: number };

        const isLast = req.quantity === remainingQty;
        const amount = isLast ? sLine.line_total_paise - prevRet.amt : Math.round((sLine.line_total_paise * req.quantity) / sLine.quantity);
        const taxable = isLast ? sLine.taxable_paise - prevRet.tax : Math.round((sLine.taxable_paise * req.quantity) / sLine.quantity);
        const cgst = isLast ? sLine.cgst_paise - prevRet.c : Math.round((sLine.cgst_paise * req.quantity) / sLine.quantity);
        const sgst = isLast ? sLine.sgst_paise - prevRet.s : amount - taxable - cgst;

        totalPaise += amount;
        taxablePaise += taxable;
        cgstPaise += cgst;
        sgstPaise += sgst;
        computedRetLines.push({ saleLine: sLine, qty: req.quantity, restock: req.restock, amount, taxable, cgst, sgst });
      }

      const returnNumber = `CN/${settings.branch_code}/${fyCode()}/${String(settings.next_return_seq).padStart(5, '0')}`;
      this.db.prepare('UPDATE settings SET next_return_seq = next_return_seq + 1 WHERE id = 1').run();

      const shift = this.ensureActiveDaySession(user.id, nowDate);
      const returnId = crypto.randomUUID();
      const bDate = shift.business_date;
      const now = nowDate.toISOString();

      this.db
        .prepare(`
          INSERT INTO returns (id, return_number, sale_id, business_date, reason, refund_mode, total_paise, taxable_paise, cgst_paise, sgst_paise, created_by_id, shift_id, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          returnId,
          returnNumber,
          sale.id,
          bDate,
          input.reason.trim(),
          input.refund_mode,
          totalPaise,
          taxablePaise,
          cgstPaise,
          sgstPaise,
          user.id,
          shift?.id ?? null,
          now,
        );

      const insRetLine = this.db.prepare(
        'INSERT INTO return_lines (id, return_id, sale_line_id, quantity, amount_paise, taxable_paise, cgst_paise, sgst_paise, restock) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const rl of computedRetLines) {
        insRetLine.run(
          crypto.randomUUID(),
          returnId,
          rl.saleLine.id,
          rl.qty,
          rl.amount,
          rl.taxable,
          rl.cgst,
          rl.sgst,
          rl.restock ? 1 : 0,
        );
        this.db
          .prepare('UPDATE sale_lines SET returned_quantity = returned_quantity + ? WHERE id = ?')
          .run(rl.qty, rl.saleLine.id);
        if (rl.restock) {
          this.moveStock(rl.saleLine.variant_id, 'return', rl.qty, user.id, {
            returnId,
            reason: `Return ${returnNumber}`,
          });
        }
        if (input.refund_mode === 'store_credit') {
          this.db
            .prepare('UPDATE variants SET exchange_count = exchange_count + ? WHERE id = ?')
            .run(rl.qty, rl.saleLine.variant_id);
        }
      }

      let creditCode: string | null = null;
      if (input.refund_mode === 'store_credit') {
        creditCode = returnNumber;
        this.db
          .prepare(
            "INSERT INTO store_credits (id, code, return_id, customer_id, amount_paise, balance_paise, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)",
          )
          .run(crypto.randomUUID(), creditCode, returnId, sale.customer_id, totalPaise, totalPaise, now);
      }

      return {
        id: returnId,
        return_number: returnNumber,
        sale_id: sale.id,
        sale_number: sale.sale_number,
        business_date: bDate,
        reason: input.reason.trim(),
        refund_mode: input.refund_mode,
        total_paise: totalPaise,
        taxable_paise: taxablePaise,
        cgst_paise: cgstPaise,
        sgst_paise: sgstPaise,
        credit_note_code: creditCode,
        created_at: now,
        lines: computedRetLines.map((rl) => ({
          id: rl.saleLine.id,
          sale_line_id: rl.saleLine.id,
          name_snapshot: rl.saleLine.name_snapshot,
          size_snapshot: rl.saleLine.size_snapshot,
          colour_snapshot: rl.saleLine.colour_snapshot,
          quantity: rl.qty,
          amount_paise: rl.amount,
          restock: rl.restock,
        })),
      };
    });
  }

  // --- Day Report ----------------------------------------------------------------------------

  getDayReport(businessDate?: string, nowDate: Date = new Date()): DayReport {
    this.syncDailySessions(nowDate);
    const settings = this.getSettings();
    const date = businessDate || getTradingWindow(nowDate, settings.day_cutoff_time).businessDate;
    const sAgg = this.db
      .prepare(`
        SELECT COUNT(*) AS cnt,
               COALESCE(SUM(subtotal_paise), 0) AS subtotal,
               COALESCE(SUM(discount_paise), 0) AS discount,
               COALESCE(SUM(taxable_paise), 0) AS taxable,
               COALESCE(SUM(cgst_paise), 0) AS cgst,
               COALESCE(SUM(sgst_paise), 0) AS sgst,
               COALESCE(SUM(round_off_paise), 0) AS round_off,
               COALESCE(SUM(grand_total_paise), 0) AS grand_total
        FROM sales WHERE business_date = ? AND status = 'paid'
      `)
      .get(date) as Record<string, number>;

    const unitsRow = this.db
      .prepare("SELECT COALESCE(SUM(l.quantity), 0) AS units FROM sale_lines l JOIN sales s ON s.id = l.sale_id WHERE s.business_date = ? AND s.status = 'paid'")
      .get(date) as { units: number };

    const taxRows = this.db
      .prepare(`
        SELECT l.tax_rate AS rate, COALESCE(SUM(l.taxable_paise), 0) AS taxable_paise,
               COALESCE(SUM(l.cgst_paise + l.sgst_paise), 0) AS tax_paise
        FROM sale_lines l
        JOIN sales s ON s.id = l.sale_id
        WHERE s.business_date = ? AND s.status = 'paid'
        GROUP BY l.tax_rate
        ORDER BY l.tax_rate
      `)
      .all(date) as { rate: number; taxable_paise: number; tax_paise: number }[];

    const payRows = this.db
      .prepare(`
        SELECT p.payment_mode AS mode, COALESCE(SUM(p.amount_paise), 0) AS amount_paise, COUNT(*) AS count
        FROM payments p
        JOIN sales s ON s.id = p.sale_id
        WHERE s.business_date = ? AND s.status = 'paid'
        GROUP BY p.payment_mode
      `)
      .all(date) as { mode: DayReport['payments_by_mode'][number]['mode']; amount_paise: number; count: number }[];

    const retRow = this.db
      .prepare(`
        SELECT COUNT(*) AS cnt,
               COALESCE(SUM(total_paise), 0) AS total,
               COALESCE(SUM(CASE WHEN refund_mode = 'cash' THEN total_paise ELSE 0 END), 0) AS cash_ref,
               COALESCE(SUM(CASE WHEN refund_mode = 'store_credit' THEN total_paise ELSE 0 END), 0) AS credit_ref
        FROM returns WHERE business_date = ?
      `)
      .get(date) as { cnt: number; total: number; cash_ref: number; credit_ref: number };

    const cashIn = payRows.find((p) => p.mode === 'cash')?.amount_paise ?? 0;

    const topProducts = this.db
      .prepare(`
        SELECT l.name_snapshot AS name, SUM(l.quantity) AS units, SUM(l.line_total_paise) AS total_paise
        FROM sale_lines l
        JOIN sales s ON s.id = l.sale_id
        WHERE s.business_date = ? AND s.status = 'paid'
        GROUP BY l.name_snapshot
        ORDER BY total_paise DESC
        LIMIT 10
      `)
      .all(date) as { name: string; units: number; total_paise: number }[];

    const unitsBySize = this.db
      .prepare(`
        SELECT l.size_snapshot AS size, SUM(l.quantity) AS units
        FROM sale_lines l
        JOIN sales s ON s.id = l.sale_id
        WHERE s.business_date = ? AND s.status = 'paid'
        GROUP BY l.size_snapshot
        ORDER BY units DESC
      `)
      .all(date) as { size: string; units: number }[];

    return {
      business_date: date,
      sales_count: sAgg.cnt ?? 0,
      units_sold: unitsRow.units ?? 0,
      subtotal_paise: sAgg.subtotal ?? 0,
      discount_paise: sAgg.discount ?? 0,
      taxable_paise: sAgg.taxable ?? 0,
      cgst_paise: sAgg.cgst ?? 0,
      sgst_paise: sAgg.sgst ?? 0,
      round_off_paise: sAgg.round_off ?? 0,
      grand_total_paise: sAgg.grand_total ?? 0,
      tax_by_rate: taxRows,
      payments_by_mode: payRows,
      returns_count: retRow.cnt ?? 0,
      returns_total_paise: retRow.total ?? 0,
      cash_refunds_paise: retRow.cash_ref ?? 0,
      store_credit_refunds_paise: retRow.credit_ref ?? 0,
      net_cash_paise: cashIn - (retRow.cash_ref ?? 0),
      top_products: topProducts,
      units_by_size: unitsBySize,
    };
  }
}
