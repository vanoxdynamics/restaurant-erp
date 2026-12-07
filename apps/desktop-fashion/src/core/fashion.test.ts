import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { FashionStore } from '../../electron/db';
import { buildInStoreEan13, ean13CheckDigit, isEan13 } from './barcode';
import { chooseSlabRate, computeApparelInvoice, type SlabRule } from './tax';

const DEFAULT_RULE: SlabRule = {
  lowRate: 5,
  slabPricePaise: 250000,
  highRate: 18,
  inclusive: true,
};

describe('Apparel Slab GST Engine (exact parity with apparel/tax.py)', () => {
  it.each([
    ['Shirt at 999.00', 1, 99900, 0, 5, 95143, 2379, 2378],
    ['Kurta at 2,999.00', 1, 299900, 0, 18, 254153, 22874, 22873],
    ['Kurta 2,999 with 15% discount (net 2,549.15)', 1, 299900, 44985, 5, 242776, 6070, 6069],
    ['Piece at exactly 2,625.00', 1, 262500, 0, 5, 250000, 6250, 6250],
    ['Piece at 2,625.01', 1, 262501, 0, 18, 222458, 20022, 20021],
    ['Two shirts at 1,400.00 each', 2, 140000, 0, 5, 266667, 6667, 6666],
  ])('%s', (_label, qty, unitPaise, discPaise, expRate, expTaxable, expCgst, expSgst) => {
    const out = computeApparelInvoice(
      [{ quantity: qty, unitPricePaise: unitPaise, lineDiscountPaise: discPaise, taxMode: 'slab' }],
      0,
      DEFAULT_RULE,
      false,
    );
    const line = out.lines[0]!;
    expect(line.taxRate).toBe(expRate);
    expect(line.taxablePaise).toBe(expTaxable);
    expect(line.cgstPaise).toBe(expCgst);
    expect(line.sgstPaise).toBe(expSgst);
  });

  it('compares unrounded value across slab boundary', () => {
    // 3 * 2625.01 = 7875.03; minus 0.02 = 7875.01 -> 2625.0033/piece -> above 2500 ex-tax -> 18%
    expect(chooseSlabRate(787501, 3, DEFAULT_RULE)).toBe(18);
    // minus 0.03 = 7875.00 -> exactly 2625.00/piece -> 5%
    expect(chooseSlabRate(787500, 3, DEFAULT_RULE)).toBe(5);
  });

  it('spreads bill discount and flips slab rate from 18% to 5%', () => {
    const out = computeApparelInvoice(
      [
        { quantity: 1, unitPricePaise: 299900, lineDiscountPaise: 0, taxMode: 'slab' },
        { quantity: 1, unitPricePaise: 99900, lineDiscountPaise: 0, taxMode: 'slab' },
      ],
      50000,
      DEFAULT_RULE,
      false,
    );
    expect(out.lines.map((l) => l.discountPaise)).toEqual([37506, 12494]);
    expect(out.lines[0]!.taxRate).toBe(5);
    expect(out.lines[0]!.taxablePaise).toBe(249899);
    expect(out.lines[0]!.cgstPaise).toBe(6248);
    expect(out.lines[0]!.sgstPaise).toBe(6247);
  });

  it('supports fixed-rate accessories ignoring slab', () => {
    const out = computeApparelInvoice(
      [{ quantity: 1, unitPricePaise: 29900, lineDiscountPaise: 0, taxMode: 'fixed', fixedRate: 18 }],
      0,
      DEFAULT_RULE,
      false,
    );
    expect(out.lines[0]!.taxRate).toBe(18);
    expect(out.lines[0]!.taxablePaise).toBe(25339);
    expect(out.lines[0]!.cgstPaise).toBe(2281);
    expect(out.lines[0]!.sgstPaise).toBe(2280);
  });
});

describe('EAN-13 Barcode Helpers', () => {
  it('computes valid in-store EAN-13 codes', () => {
    const code = buildInStoreEan13(1);
    expect(code).toBe(`290000000001${ean13CheckDigit('290000000001')}`);
    expect(isEan13(code)).toBe(true);
    expect(isEan13(`${code.slice(0, 12)}${(Number(code[12]) + 1) % 10}`)).toBe(false);
  });
});

describe('SQLite FashionStore End-to-End Flow', () => {
  it('seeds demo store, sells variants, issues store credit return, redeems in exchange, and closes shift', () => {
    const db = new DatabaseSync(':memory:');
    const store = new FashionStore(db);

    const owner = store.verifyStaffPin('4821', ['owner']);
    const cashier = store.verifyStaffPin('6630');
    expect(owner.role).toBe('owner');
    expect(cashier.role).toBe('cashier');

    const shift = store.openShift(cashier.id, 100000); // Rs 1,000 float
    const categories = store.listCategories();
    const prod = store.createProductWithGrid({
      category_id: categories[0]!.id,
      name: 'Silk Kurti',
      brand: 'Noor',
      style_code: 'NK-100',
      hsn_code: '6204',
      tax_mode: 'slab',
      sizes: ['M', 'L'],
      colours: ['Red'],
      mrp_paise: 349900,
      price_paise: 299900,
      cost_paise: 140000,
      opening_stock: 5,
      user_id: owner.id,
    });
    expect(prod.variants).toHaveLength(2);
    const vM = prod.variants.find((v) => v.size === 'M')!;
    expect(vM.barcode).toBeTruthy();
    expect(store.lookupVariantByCode(vM.barcode!)?.variant.id).toBe(vM.id);

    // High discount requires manager PIN when cashier bills
    expect(() =>
      store.createSale(
        {
          lines: [{ variant_id: vM.id, quantity: 1, unit_price_paise: 299900, line_discount_paise: 50000 }],
          bill_discount_paise: 0,
          payments: [{ mode: 'cash', amount_paise: 249900 }],
        },
        cashier,
      ),
    ).toThrow(/Manager PIN/);

    // Complete sale with manager PIN
    const sale1 = store.createSale(
      {
        lines: [{ variant_id: vM.id, quantity: 1, unit_price_paise: 299900, line_discount_paise: 50000 }],
        bill_discount_paise: 0,
        approver_pin: '5521',
        payments: [{ mode: 'cash', amount_paise: 249900 }],
      },
      cashier,
    );
    expect(sale1.grand_total_paise).toBe(249900);
    expect(store.lookupVariantByCode(vM.barcode!)!.variant.stock_qty).toBe(4);

    // Return for store credit (restocked)
    const ret = store.createReturn(
      {
        sale_id: sale1.id,
        lines: [{ sale_line_id: sale1.lines[0]!.id, quantity: 1, restock: true }],
        reason: 'Too loose',
        refund_mode: 'store_credit',
      },
      cashier,
    );
    expect(ret.credit_note_code).toBeTruthy();
    expect(store.lookupVariantByCode(vM.barcode!)!.variant.stock_qty).toBe(5);

    // Exchange using store credit + UPI for remaining
    const vL = prod.variants.find((v) => v.size === 'L')!;
    const sale2 = store.createSale(
      {
        lines: [{ variant_id: vL.id, quantity: 1, unit_price_paise: 299900, line_discount_paise: 0 }],
        bill_discount_paise: 0,
        payments: [
          { mode: 'credit_note', amount_paise: 249900, credit_note_code: ret.credit_note_code! },
          { mode: 'upi', amount_paise: 50000, reference_id: 'UTR123' },
        ],
      },
      cashier,
    );
    expect(sale2.grand_total_paise).toBe(299900);
    expect(store.getStoreCredit(ret.credit_note_code!)!.status).toBe('used');

    const report = store.getDayReport();
    expect(report.sales_count).toBe(2);
    expect(report.net_cash_paise).toBe(249900);

    const closed = store.closeShift(shift.id, 349900); // 1000 float + 2499 cash
    expect(closed.variance_paise).toBe(0);
    db.close();
  });

  it('refuses sales or adjustments that would take stock below zero', () => {
    const db = new DatabaseSync(':memory:');
    const store = new FashionStore(db);
    const owner = store.verifyStaffPin('4821', ['owner']);
    const cashier = store.verifyStaffPin('6630');
    const categories = store.listCategories();

    const prod = store.createProductWithGrid({
      category_id: categories[0]!.id,
      name: 'Limited Jacket',
      tax_mode: 'slab',
      sizes: ['M'],
      colours: ['Black'],
      price_paise: 199900,
      opening_stock: 1,
      user_id: owner.id,
    });
    const variant = prod.variants[0]!;

    // Trying to sell 2 when only 1 is in stock fails
    expect(() =>
      store.createSale(
        {
          lines: [{ variant_id: variant.id, quantity: 2, unit_price_paise: 199900, line_discount_paise: 0 }],
          bill_discount_paise: 0,
          payments: [{ mode: 'cash', amount_paise: 399800 }],
        },
        cashier,
      ),
    ).toThrow(/Insufficient stock/);
    expect(store.lookupVariantByCode(variant.barcode!)!.variant.stock_qty).toBe(1);

    // Trying to adjust stock below zero fails
    expect(() =>
      store.adjustStock({
        variant_id: variant.id,
        mode: 'delta',
        value: -2,
        reason: 'Damaged',
        user_id: owner.id,
      }),
    ).toThrow(/cannot go below zero/);
    expect(store.lookupVariantByCode(variant.barcode!)!.variant.stock_qty).toBe(1);

    // Selling the last 1 piece succeeds, bringing stock to 0
    store.createSale(
      {
        lines: [{ variant_id: variant.id, quantity: 1, unit_price_paise: 199900, line_discount_paise: 0 }],
        bill_discount_paise: 0,
        payments: [{ mode: 'cash', amount_paise: 199900 }],
      },
      cashier,
    );
    expect(store.lookupVariantByCode(variant.barcode!)!.variant.stock_qty).toBe(0);

    // Selling when stock is 0 fails
    expect(() =>
      store.createSale(
        {
          lines: [{ variant_id: variant.id, quantity: 1, unit_price_paise: 199900, line_discount_paise: 0 }],
          bill_discount_paise: 0,
          payments: [{ mode: 'cash', amount_paise: 199900 }],
        },
        cashier,
      ),
    ).toThrow(/Insufficient stock/);
    expect(store.lookupVariantByCode(variant.barcode!)!.variant.stock_qty).toBe(0);
    db.close();
  });

  it('prevents duplicate sale_line_id in returns, tracks partial store credit & ledger reasons', () => {
    const db = new DatabaseSync(':memory:');
    const store = new FashionStore(db);
    const owner = store.verifyStaffPin('4821', ['owner']);
    const cashier = store.verifyStaffPin('6630');
    const categories = store.listCategories();

    const prod = store.createProductWithGrid({
      category_id: categories[0]!.id,
      name: 'Linen Shirt',
      style_code: 'LS-01',
      tax_mode: 'slab',
      sizes: ['M', 'L'],
      colours: ['Dark Blue', 'Dark Green'],
      price_paise: 150000,
      opening_stock: 3,
      user_id: owner.id,
    });
    expect(prod.variants).toHaveLength(4);
    const vBlueM = prod.variants.find((v) => v.colour === 'Dark Blue' && v.size === 'M')!;
    const vGreenM = prod.variants.find((v) => v.colour === 'Dark Green' && v.size === 'M')!;
    expect(vBlueM.sku).not.toBe(vGreenM.sku);

    const sale = store.createSale(
      {
        lines: [{ variant_id: vBlueM.id, quantity: 2, unit_price_paise: 150000, line_discount_paise: 0 }],
        bill_discount_paise: 0,
        payments: [{ mode: 'cash', amount_paise: 300000 }],
      },
      cashier,
    );

    // Duplicate sale_line_id must be rejected
    expect(() =>
      store.createReturn(
        {
          sale_id: sale.id,
          lines: [
            { sale_line_id: sale.lines[0]!.id, quantity: 1, restock: true },
            { sale_line_id: sale.lines[0]!.id, quantity: 1, restock: true },
          ],
          reason: 'Duplicate test',
          refund_mode: 'store_credit',
        },
        cashier,
      ),
    ).toThrow(/Duplicate sale line/);

    // Return 1 piece -> 150000 store credit (increments exchange_count)
    expect(vBlueM.exchange_count).toBe(0);
    const ret = store.createReturn(
      {
        sale_id: sale.id,
        lines: [{ sale_line_id: sale.lines[0]!.id, quantity: 1, restock: true }],
        reason: 'Size issue',
        refund_mode: 'store_credit',
      },
      cashier,
    );
    expect(store.lookupVariantByCode(vBlueM.barcode!)!.variant.exchange_count).toBe(1);

    // Stock movements should record bill/credit note numbers in reason
    const movements = store.listStockMovements(vBlueM.id, 10);
    expect(movements.some((m) => m.kind === 'sale' && m.reason === `Sale ${sale.sale_number}`)).toBe(true);
    expect(movements.some((m) => m.kind === 'return' && m.reason === `Return ${ret.return_number}`)).toBe(true);

    // Partial exchange for cheaper item (100000 after 50000 discount) leaves 50000 open credit
    store.createSale(
      {
        lines: [{ variant_id: vGreenM.id, quantity: 1, unit_price_paise: 150000, line_discount_paise: 50000 }],
        bill_discount_paise: 0,
        approver_pin: '5521',
        payments: [{ mode: 'credit_note', amount_paise: 100000, credit_note_code: ret.credit_note_code! }],
      },
      cashier,
    );
    const creditAfter = store.getStoreCredit(ret.credit_note_code!)!;
    expect(creditAfter.status).toBe('open');
    expect(creditAfter.balance_paise).toBe(50000);
    db.close();
  });

  it('validates CSV quotes/numbers, owner deactivation, settings, and shift close', () => {
    const db = new DatabaseSync(':memory:');
    const store = new FashionStore(db);
    const owner = store.verifyStaffPin('4821', ['owner']);
    const cashier = store.verifyStaffPin('6630');

    expect(() => store.setStaffActive(owner.id, false)).toThrow(/last active owner/);
    expect(() => store.updateSettings({ shop_name: '   ' })).toThrow(/Shop name/);
    expect(() => store.updateSettings({ low_rate: -5 })).toThrow(/Low GST rate/);

    const shift = store.openShift(owner.id, 50000);
    expect(store.getOpenShift(owner.id)?.id).toBe(shift.id);
    expect(store.getOpenShift(cashier.id)?.id).toBe(shift.id);
    expect(shift.day_number).toBe(1);
    expect(() => store.closeShift(shift.id, -100)).toThrow(/cannot be negative/);
    expect(() => store.updateSettings({ day_cutoff_time: '25:00' })).toThrow(/HH:MM/);

    const csv = [
      'name,category,size,colour,price,mrp,gst_rate,opening_stock',
      '"Kurti, Silk",Kurtis,M,Red,1299,1599,,4',
      'BadRow,Kurtis,L,Blue,1000,1200,abc,2',
    ].join('\n');
    const res = store.importCatalogCsv(csv, owner.id);
    expect(res.createdProducts).toBe(1);
    expect(res.createdVariants).toBe(1);
    expect(res.errors).toHaveLength(1);
    db.close();
  });

  it('auto-starts daily session on first bill, auto-closes at 12:00 PM cutoff, and backfills holiday zero-sale days', () => {
    const db = new DatabaseSync(':memory:');
    const store = new FashionStore(db);
    const owner = store.verifyStaffPin('4821', ['owner']);
    const prod = store.listProducts()[0]!;
    const variant = prod.variants[0]!;

    // Before first bill, no open session exists; preview is Day #1
    const day1At1700 = new Date(2026, 11, 1, 17, 0, 0); // Dec 1, 2026 17:00
    expect(store.getOpenShift(undefined, day1At1700)).toBeNull();
    expect(store.getNextDayPreview(day1At1700).day_number).toBe(1);

    // First bill auto-starts Day #1
    const sale1 = store.createSale(
      {
        lines: [{ variant_id: variant.id, quantity: 1, unit_price_paise: variant.price_paise, line_discount_paise: 0 }],
        bill_discount_paise: 0,
        payments: [{ mode: 'cash', amount_paise: variant.price_paise }],
      },
      owner,
      day1At1700,
    );
    expect(sale1.business_date).toBe('2026-12-01');
    const openDay1 = store.getOpenShift(undefined, day1At1700);
    expect(openDay1?.day_number).toBe(1);
    expect(openDay1?.status).toBe('open');

    // Bill next morning at 11:30 AM (before 12:00 PM cutoff) still belongs to Day #1
    const day2BeforeCutoff = new Date(2026, 11, 2, 11, 30, 0); // Dec 2, 2026 11:30
    const sale2 = store.createSale(
      {
        lines: [{ variant_id: variant.id, quantity: 1, unit_price_paise: variant.price_paise, line_discount_paise: 0 }],
        bill_discount_paise: 0,
        payments: [{ mode: 'upi', amount_paise: variant.price_paise, reference_id: 'U1' }],
      },
      owner,
      day2BeforeCutoff,
    );
    expect(sale2.business_date).toBe('2026-12-01');
    expect(store.getOpenShift(undefined, day2BeforeCutoff)?.day_number).toBe(1);

    // At 12:05 PM on Dec 2, Day #1 auto-closes and next bill starts Day #2
    const day2AfterCutoff = new Date(2026, 11, 2, 12, 5, 0);
    expect(store.getOpenShift(undefined, day2AfterCutoff)).toBeNull();
    expect(store.getNextDayPreview(day2AfterCutoff).day_number).toBe(2);

    const sale3 = store.createSale(
      {
        lines: [{ variant_id: variant.id, quantity: 1, unit_price_paise: variant.price_paise, line_discount_paise: 0 }],
        bill_discount_paise: 0,
        payments: [{ mode: 'cash', amount_paise: variant.price_paise }],
      },
      owner,
      day2AfterCutoff,
    );
    expect(sale3.business_date).toBe('2026-12-02');
    const openDay2 = store.getOpenShift(undefined, day2AfterCutoff)!;
    expect(openDay2.day_number).toBe(2);

    // Manual Close Day (one-click without counted cash) + late sale same trading day reopens Day #2 Session 2
    const closedDay2 = store.closeShift(openDay2.id, null, new Date(2026, 11, 2, 21, 0, 0));
    expect(closedDay2.status).toBe('closed');
    expect(closedDay2.variance_paise).toBe(0);

    const lateSale = store.createSale(
      {
        lines: [{ variant_id: variant.id, quantity: 1, unit_price_paise: variant.price_paise, line_discount_paise: 0 }],
        bill_discount_paise: 0,
        payments: [{ mode: 'cash', amount_paise: variant.price_paise }],
      },
      owner,
      new Date(2026, 11, 2, 21, 30, 0),
    );
    expect(lateSale.business_date).toBe('2026-12-02');
    const reopenedDay2 = store.getOpenShift(undefined, new Date(2026, 11, 2, 21, 35, 0))!;
    expect(reopenedDay2.day_number).toBe(2);
    expect(reopenedDay2.session_number).toBe(2);

    // Shop is closed on Dec 3 and Dec 4; opens on Dec 5 at 14:00 -> Day #3 and Day #4 backfilled as zero-sale holidays
    const dec5 = new Date(2026, 11, 5, 14, 0, 0);
    const history = store.listDayHistory(20, true, dec5);
    expect(history.map((h) => [h.day_number, h.business_date, h.is_zero_activity, h.status])).toEqual([
      [4, '2026-12-04', true, 'auto_closed'],
      [3, '2026-12-03', true, 'auto_closed'],
      [2, '2026-12-02', false, 'closed'],
      [1, '2026-12-01', false, 'auto_closed'],
    ]);

    // Filter out zero-sale days
    const activeOnly = store.listDayHistory(20, false, dec5);
    expect(activeOnly.map((h) => h.day_number)).toEqual([2, 1]);

    // Next bill on Dec 5 starts Day #5
    const sale5 = store.createSale(
      {
        lines: [{ variant_id: variant.id, quantity: 1, unit_price_paise: variant.price_paise, line_discount_paise: 0 }],
        bill_discount_paise: 0,
        payments: [{ mode: 'cash', amount_paise: variant.price_paise }],
      },
      owner,
      dec5,
    );
    expect(sale5.business_date).toBe('2026-12-05');
    expect(store.getOpenShift(undefined, dec5)?.day_number).toBe(5);

    db.close();
  });
});
