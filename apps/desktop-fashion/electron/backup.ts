import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FashionStore } from './db';

function csvCell(val: string | number | null | undefined): string {
  if (val == null) return '';
  const str = String(val);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function backupSqliteDatabase(db: DatabaseSync, destPath: string): void {
  const dir = path.dirname(destPath);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(destPath)) {
    fs.unlinkSync(destPath);
  }
  const escaped = destPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);
}

export function exportCatalogCsv(store: FashionStore): string {
  const header = 'style_code,name,category,brand,hsn,size,colour,mrp,price,barcode,sku,gst_rate,opening_stock';
  const rows: string[] = [header];
  for (const product of store.listProducts()) {
    const gstRate = product.tax_mode === 'fixed' && product.fixed_tax_rate != null ? product.fixed_tax_rate : '';
    for (const v of product.variants) {
      rows.push(
        [
          product.style_code,
          product.name,
          product.category_name,
          product.brand,
          product.hsn_code,
          v.size,
          v.colour,
          v.mrp_paise != null ? (v.mrp_paise / 100).toFixed(2) : '',
          (v.price_paise / 100).toFixed(2),
          v.barcode,
          v.sku,
          gstRate,
          v.stock_qty,
        ]
          .map(csvCell)
          .join(','),
      );
    }
  }
  return rows.join('\n');
}
