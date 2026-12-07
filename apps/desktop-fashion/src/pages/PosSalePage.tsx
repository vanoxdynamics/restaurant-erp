import React, { useEffect, useMemo, useRef, useState } from 'react';
import { bridge } from '../api';
import { VariantGridModal } from '../components/VariantGridModal';
import { renderSaleReceiptHtml, rupee } from '../core/receipt';
import { computeApparelInvoice } from '../core/tax';
import type {
  Category,
  Customer,
  PaymentMode,
  Product,
  Sale,
  ShopSettings,
  StaffUser,
  StoreCredit,
  TaxMode,
  Variant,
} from '../types';

function parseRupeeInput(text: string): { paise: number; valid: boolean } {
  const trimmed = text.trim();
  if (!trimmed) return { paise: 0, valid: true };
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return { paise: 0, valid: false };
  return { paise: Math.round(n * 100), valid: true };
}

export interface CartItem {
  variantId: string;
  productName: string;
  size: string;
  colour: string;
  taxMode: TaxMode;
  fixedTaxRate: number | null;
  mrpPaise: number | null;
  unitPricePaise: number;
  stockQty: number;
  quantity: number;
  lineDiscountPaise: number;
  lineDiscountText?: string;
}

export interface PendingCredit {
  code: string;
  balancePaise: number;
}

interface PosSalePageProps {
  user: StaffUser;
  settings: ShopSettings;
  pendingCredit: PendingCredit | null;
  onClearCredit: () => void;
  onSessionChanged: () => void;
}

export const PosSalePage: React.FC<PosSalePageProps> = ({
  user,
  settings,
  pendingCredit,
  onClearCredit,
  onSessionChanged,
}) => {
  const api = bridge();
  const scanInputRef = useRef<HTMLInputElement>(null);

  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('');
  const [search, setSearch] = useState('');
  const [pickerProduct, setPickerProduct] = useState<Product | null>(null);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [billDiscountText, setBillDiscountText] = useState('');
  const [discountReason, setDiscountReason] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerGstin, setCustomerGstin] = useState('');
  const [customer, setCustomer] = useState<Customer | null>(null);

  const [payMode, setPayMode] = useState<PaymentMode>('cash');
  const [cashTenderedText, setCashTenderedText] = useState('');
  const [payRef, setPayRef] = useState('');
  const [creditCodeInput, setCreditCodeInput] = useState('');
  const [loadedCredit, setLoadedCredit] = useState<StoreCredit | null>(null);
  const [creditBalanceMode, setCreditBalanceMode] = useState<'cash' | 'card' | 'upi'>('cash');

  const [approverPin, setApproverPin] = useState('');
  const [lastSale, setLastSale] = useState<Sale | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadCatalog = async () => {
    setProducts(await api.listProducts(search, selectedCategory || undefined));
  };

  useEffect(() => {
    void api.listCategories().then(setCategories);
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [selectedCategory, search]);

  const lookupCreditCode = async (code: string) => {
    const trimmed = code.trim();
    if (!trimmed) {
      setLoadedCredit(null);
      return null;
    }
    const found = await api.getStoreCredit(trimmed);
    setLoadedCredit(found);
    return found;
  };

  useEffect(() => {
    if (pendingCredit) {
      setCreditCodeInput(pendingCredit.code);
      setPayMode('credit_note');
      void lookupCreditCode(pendingCredit.code);
    }
  }, [pendingCredit]);

  const addVariantToCart = (
    prod: { name: string; tax_mode: TaxMode; fixed_tax_rate: number | null },
    v: Variant,
  ) => {
    setError(null);
    setCart((prev) => {
      const idx = prev.findIndex((i) => i.variantId === v.id);
      if (idx >= 0) {
        const cur = prev[idx]!;
        if (cur.quantity + 1 > v.stock_qty) {
          setError(`Only ${v.stock_qty} left in stock for ${prod.name} (${v.size}/${v.colour})`);
          return prev;
        }
        const next = [...prev];
        next[idx] = { ...cur, quantity: cur.quantity + 1 };
        return next;
      }
      if (v.stock_qty < 1) {
        setError(`${prod.name} (${v.size}/${v.colour}) is out of stock — update stock first`);
        return prev;
      }
      return [
        ...prev,
        {
          variantId: v.id,
          productName: prod.name,
          size: v.size,
          colour: v.colour,
          taxMode: prod.tax_mode,
          fixedTaxRate: prod.fixed_tax_rate,
          mrpPaise: v.mrp_paise,
          unitPricePaise: v.price_paise,
          stockQty: v.stock_qty,
          quantity: 1,
          lineDiscountPaise: 0,
        },
      ];
    });
    setPickerProduct(null);
    scanInputRef.current?.focus();
  };

  const handleScanOrEnter = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const code = search.trim();
    if (!code) return;
    const hit = await api.lookupCode(code);
    if (hit) {
      addVariantToCart(hit.product, hit.variant);
      setSearch('');
      setStatusMsg(`Added ${hit.product.name} (${hit.variant.size} / ${hit.variant.colour})`);
    } else {
      setError(`No item found for barcode or SKU "${code}"`);
    }
  };

  const billDiscParsed = parseRupeeInput(billDiscountText);
  const billDiscountPaise = billDiscParsed.paise;

  const { taxPreview, taxError } = useMemo(() => {
    if (cart.length === 0) return { taxPreview: null, taxError: null };
    if (!billDiscParsed.valid) {
      return { taxPreview: null, taxError: 'Enter a valid non-negative bill discount' };
    }
    for (const c of cart) {
      if (c.lineDiscountText !== undefined && !parseRupeeInput(c.lineDiscountText).valid) {
        return { taxPreview: null, taxError: `Enter a valid discount for ${c.productName}` };
      }
    }
    try {
      const invoice = computeApparelInvoice(
        cart.map((c) => ({
          quantity: c.quantity,
          unitPricePaise: c.unitPricePaise,
          lineDiscountPaise: c.lineDiscountPaise,
          taxMode: c.taxMode,
          fixedRate: c.fixedTaxRate,
        })),
        billDiscountPaise,
        {
          lowRate: settings.low_rate,
          slabPricePaise: settings.slab_price_paise,
          highRate: settings.high_rate,
          inclusive: settings.prices_include_tax,
        },
        settings.round_to_rupee,
      );
      return { taxPreview: invoice, taxError: null };
    } catch (e) {
      return { taxPreview: null, taxError: e instanceof Error ? e.message : 'Invalid discount or price' };
    }
  }, [cart, billDiscountPaise, billDiscParsed.valid, settings]);

  const grandTotalPaise = taxPreview?.grandTotalPaise ?? 0;
  const discountPct =
    taxPreview && taxPreview.subtotalPaise > 0 ? (taxPreview.discountPaise * 100) / taxPreview.subtotalPaise : 0;
  const needsApproval = user.role === 'cashier' && discountPct > settings.discount_approval_pct;

  const lookupCustomer = async () => {
    const clean = customerPhone.replace(/\D/g, '');
    if (clean.length < 10) return;
    const found = await api.findCustomerByPhone(clean);
    if (found) {
      setCustomer(found);
      setCustomerName(found.name);
      setCustomerGstin(found.gstin ?? '');
    } else {
      setCustomer(null);
    }
  };

  const handleCheckout = async () => {
    if (cart.length === 0) return;
    if (taxError || !taxPreview) {
      setError(taxError ?? 'Cannot compute bill totals');
      return;
    }
    setError(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      let customerId = customer?.id ?? null;
      const cleanPhone = customerPhone.replace(/\D/g, '');
      const trimmedName = customerName.trim();
      const trimmedGstin = customerGstin.trim();
      const customerChanged =
        customer != null &&
        ((trimmedName && trimmedName !== customer.name) || (trimmedGstin || null) !== (customer.gstin ?? null));
      if (cleanPhone.length >= 10 && (!customerId || customerChanged)) {
        const saved = await api.upsertCustomer(trimmedName || customer?.name || 'Walk-in Customer', cleanPhone, trimmedGstin || null);
        customerId = saved.id;
        setCustomer(saved);
      }

      const payments = [];
      let remainingCreditAfter = 0;
      let changeReturnedPaise = 0;
      if (payMode === 'credit_note') {
        const credit = await lookupCreditCode(creditCodeInput);
        if (!credit || credit.status !== 'open' || credit.balance_paise <= 0) {
          throw new Error('Store credit code not found or already used');
        }
        const apply = Math.min(credit.balance_paise, grandTotalPaise);
        remainingCreditAfter = credit.balance_paise - apply;
        payments.push({ mode: 'credit_note' as const, amount_paise: apply, credit_note_code: credit.code });
        const rem = grandTotalPaise - apply;
        if (rem > 0) {
          if (creditBalanceMode === 'cash') {
            const parsedCash = parseRupeeInput(cashTenderedText);
            if (!parsedCash.valid) {
              throw new Error('Enter a valid cash amount received for the remaining balance');
            }
            const tendered = cashTenderedText.trim() ? parsedCash.paise : rem;
            if (tendered < rem) {
              throw new Error('Cash received is less than the remaining balance');
            }
            changeReturnedPaise = tendered - rem;
          }
          payments.push({ mode: creditBalanceMode, amount_paise: rem, reference_id: creditBalanceMode === 'cash' ? null : payRef || null });
        }
      } else {
        let tendered = grandTotalPaise;
        if (payMode === 'cash' && cashTenderedText.trim()) {
          const parsedCash = parseRupeeInput(cashTenderedText);
          if (!parsedCash.valid) {
            throw new Error('Enter a valid cash amount received');
          }
          tendered = parsedCash.paise;
        }
        if (tendered < grandTotalPaise) {
          throw new Error('Cash received is less than the bill total');
        }
        changeReturnedPaise = payMode === 'cash' ? tendered - grandTotalPaise : 0;
        payments.push({ mode: payMode, amount_paise: grandTotalPaise, reference_id: payMode === 'cash' ? null : payRef || null });
      }

      const sale = await api.createSale(
        {
          lines: cart.map((c) => ({
            variant_id: c.variantId,
            quantity: c.quantity,
            unit_price_paise: c.unitPricePaise,
            line_discount_paise: c.lineDiscountPaise,
          })),
          bill_discount_paise: billDiscountPaise,
          discount_reason: discountReason || null,
          customer_id: customerId,
          payments,
          approver_pin: approverPin || null,
        },
        user.id,
      );

      setLastSale(sale);
      setCart([]);
      onSessionChanged();
      setBillDiscountText('');
      setDiscountReason('');
      setCashTenderedText('');
      setPayRef('');
      setApproverPin('');
      setCreditCodeInput('');
      setLoadedCredit(null);
      onClearCredit();
      const extras: string[] = [];
      if (changeReturnedPaise > 0) extras.push(`Change: ${rupee(changeReturnedPaise)}`);
      if (remainingCreditAfter > 0) extras.push(`Credit left: ${rupee(remainingCreditAfter)}`);
      setStatusMsg(
        `Bill ${sale.sale_number} saved (${rupee(sale.grand_total_paise)})${extras.length ? ` · ${extras.join(' · ')}` : ''}`,
      );
      await loadCatalog();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save bill');
    } finally {
      setBusy(false);
    }
  };

  const printSale = async (sale: Sale) => {
    await api.printHtml(renderSaleReceiptHtml(sale, settings));
  };

  const appliedCreditPaise =
    payMode === 'credit_note' && loadedCredit && loadedCredit.status === 'open'
      ? Math.min(loadedCredit.balance_paise, grandTotalPaise)
      : 0;
  const creditBalanceDuePaise = payMode === 'credit_note' ? Math.max(0, grandTotalPaise - appliedCreditPaise) : 0;
  const creditRemainingAfterPaise =
    payMode === 'credit_note' && loadedCredit && loadedCredit.status === 'open'
      ? Math.max(0, loadedCredit.balance_paise - appliedCreditPaise)
      : 0;
  const cashTargetPaise = payMode === 'cash' ? grandTotalPaise : creditBalanceDuePaise;
  const cashParsed = parseRupeeInput(cashTenderedText);
  const changePaise =
    (payMode === 'cash' || (payMode === 'credit_note' && creditBalanceDuePaise > 0 && creditBalanceMode === 'cash')) &&
    cashParsed.valid &&
    cashParsed.paise > cashTargetPaise
      ? cashParsed.paise - cashTargetPaise
      : 0;

  return (
    <div className="pos-grid">
      {/* Left: Scan & Catalog */}
      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Scan Barcode or Pick Item</h2>
        </div>

        <input
          ref={scanInputRef}
          autoFocus
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={handleScanOrEnter}
          placeholder="Scan barcode / SKU and press Enter, or search product name / brand..."
        />

        <div className="chips">
          <button
            type="button"
            className={`chip ${selectedCategory === '' ? 'active' : ''}`}
            onClick={() => setSelectedCategory('')}
          >
            All ({products.length})
          </button>
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`chip ${selectedCategory === c.id ? 'active' : ''}`}
              onClick={() => setSelectedCategory(c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>

        <div className="product-grid">
          {products.map((p) => {
            const prices = p.variants.map((v) => v.price_paise);
            const minP = prices.length ? Math.min(...prices) : 0;
            const totalStock = p.variants.reduce((acc, v) => acc + v.stock_qty, 0);
            const totalExchanges = p.variants.reduce((acc, v) => acc + v.exchange_count, 0);
            return (
              <button
                key={p.id}
                type="button"
                className="product-card"
                onClick={() => setPickerProduct(p)}
              >
                <div className="product-name">
                  {p.name}
                  {totalExchanges > 0 ? <span className="tag-exchange">Exch ×{totalExchanges}</span> : null}
                </div>
                <div className="product-meta">
                  {[p.brand, p.style_code].filter(Boolean).join(' · ') || p.category_name}
                </div>
                <div className="product-meta">
                  {p.variants.length} variants · {totalStock} pcs in stock
                </div>
                <div className="product-price">{rupee(minP)}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Right: Cart & Checkout */}
      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Current Bill ({cart.reduce((a, c) => a + c.quantity, 0)} pcs)</h2>
          {cart.length > 0 ? (
            <button type="button" className="btn btn-sm" onClick={() => setCart([])}>
              Clear Cart
            </button>
          ) : null}
        </div>

        {error ? <div className="alert alert-error">{error}</div> : null}
        {statusMsg ? (
          <div className="alert alert-ok row-between">
            <span>{statusMsg}</span>
            {lastSale ? (
              <button type="button" className="btn btn-sm" onClick={() => void printSale(lastSale)}>
                Print Bill
              </button>
            ) : null}
          </div>
        ) : null}

        {pendingCredit ? (
          <div className="alert alert-warn row-between">
            <span>
              Exchange Credit Applied: <strong>{pendingCredit.code}</strong> ({rupee(pendingCredit.balancePaise)})
            </span>
            <button type="button" className="btn btn-sm" onClick={onClearCredit}>
              Drop
            </button>
          </div>
        ) : null}

        <div className="cart-list">
          {cart.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', textAlign: 'center', marginTop: 40, fontSize: 13 }}>
              Scan a garment barcode or pick a style from the left.
            </div>
          ) : (
            cart.map((item, idx) => {
              const computedLine = taxPreview?.lines[idx];
              return (
                <div key={item.variantId} className="cart-item">
                  <div className="row-between">
                    <div>
                      <strong>{item.productName}</strong>{' '}
                      <span className="topbar-sub">
                        ({item.size} / {item.colour})
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setCart((prev) => prev.filter((x) => x.variantId !== item.variantId))}
                    >
                      ×
                    </button>
                  </div>
                  <div className="row-between">
                    <div className="row">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          setCart((prev) =>
                            prev
                              .map((x) => {
                                if (x.variantId !== item.variantId) return x;
                                const nextQty = x.quantity - 1;
                                const maxDisc = x.unitPricePaise * nextQty;
                                const clampedDisc = Math.min(x.lineDiscountPaise, maxDisc);
                                return {
                                  ...x,
                                  quantity: nextQty,
                                  lineDiscountPaise: clampedDisc,
                                  lineDiscountText:
                                    clampedDisc !== x.lineDiscountPaise
                                      ? clampedDisc > 0
                                        ? String(clampedDisc / 100)
                                        : ''
                                      : x.lineDiscountText,
                                };
                              })
                              .filter((x) => x.quantity > 0),
                          )
                        }
                      >
                        −
                      </button>
                      <strong>{item.quantity}</strong>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={item.quantity >= item.stockQty}
                        onClick={() =>
                          setCart((prev) =>
                            prev.map((x) =>
                              x.variantId === item.variantId && x.quantity + 1 <= item.stockQty
                                ? { ...x, quantity: x.quantity + 1 }
                                : x,
                            ),
                          )
                        }
                      >
                        +
                      </button>
                      <span className="topbar-sub">
                        {item.mrpPaise && item.mrpPaise > item.unitPricePaise ? (
                          <span className="strike">{rupee(item.mrpPaise)}</span>
                        ) : null}
                        {rupee(item.unitPricePaise)} · GST {computedLine?.taxRate ?? 5}%
                      </span>
                    </div>

                    <div className="row">
                      <input
                        style={{ width: 78, padding: '4px 6px', fontSize: 12 }}
                        placeholder="Disc ₹"
                        value={item.lineDiscountText ?? (item.lineDiscountPaise > 0 ? String(item.lineDiscountPaise / 100) : '')}
                        onChange={(e) => {
                          const text = e.target.value;
                          const parsed = parseRupeeInput(text);
                          const maxDisc = item.unitPricePaise * item.quantity;
                          const paise = parsed.valid ? Math.min(parsed.paise, maxDisc) : 0;
                          setCart((prev) =>
                            prev.map((x) =>
                              x.variantId === item.variantId
                                ? { ...x, lineDiscountText: text, lineDiscountPaise: paise }
                                : x,
                            ),
                          );
                        }}
                      />
                      <strong>{rupee(computedLine?.lineTotalPaise ?? item.unitPricePaise * item.quantity)}</strong>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Customer + Discounts + Payment */}
        <div className="summary-box">
          <div className="grid-3">
            <label>
              Customer Mobile
              <input
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                onBlur={() => void lookupCustomer()}
                placeholder="10-digit phone"
              />
            </label>
            <label>
              Customer Name
              <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Optional" />
            </label>
            <label>
              Bill Discount (₹)
              <input
                value={billDiscountText}
                onChange={(e) => setBillDiscountText(e.target.value)}
                placeholder="0"
              />
            </label>
          </div>

          {(taxPreview && taxPreview.discountPaise > 0) || needsApproval ? (
            <div className="grid-2">
              <input
                value={discountReason}
                onChange={(e) => setDiscountReason(e.target.value)}
                placeholder="Discount reason (e.g. Festive / VIP)"
              />
              {needsApproval ? (
                <input
                  type="password"
                  value={approverPin}
                  onChange={(e) => setApproverPin(e.target.value)}
                  placeholder="Manager PIN required"
                />
              ) : null}
            </div>
          ) : null}

          {taxError ? (
            <div className="alert alert-error" style={{ marginBottom: 0 }}>
              {taxError}
            </div>
          ) : null}

          <div className="row-between">
            <span className="topbar-sub">Subtotal</span>
            <span>{rupee(taxPreview?.subtotalPaise ?? 0)}</span>
          </div>
          {taxPreview && taxPreview.discountPaise > 0 ? (
            <div className="row-between">
              <span className="topbar-sub">Discount ({discountPct.toFixed(1)}%)</span>
              <span>−{rupee(taxPreview.discountPaise)}</span>
            </div>
          ) : null}
          <div className="row-between">
            <span className="topbar-sub">
              Includes GST ({rupee((taxPreview?.cgstPaise ?? 0) + (taxPreview?.sgstPaise ?? 0))})
            </span>
            <span className="topbar-sub">Taxable {rupee(taxPreview?.taxablePaise ?? 0)}</span>
          </div>
          <div className="row-between grand-total">
            <span>Total to Pay</span>
            <span>{rupee(grandTotalPaise)}</span>
          </div>

          <div className="chips" style={{ margin: '6px 0' }}>
            {(['cash', 'card', 'upi', 'credit_note'] as PaymentMode[]).map((m) => (
              <button
                key={m}
                type="button"
                className={`chip ${payMode === m ? 'active' : ''}`}
                onClick={() => setPayMode(m)}
              >
                {m === 'credit_note' ? 'Store Credit' : m.toUpperCase()}
              </button>
            ))}
          </div>

          {payMode === 'cash' ? (
            <label>
              Cash Given by Customer (₹)
              <input
                value={cashTenderedText}
                onChange={(e) => setCashTenderedText(e.target.value)}
                placeholder={grandTotalPaise ? String(grandTotalPaise / 100) : '0'}
              />
            </label>
          ) : payMode === 'credit_note' ? (
            <div className="col" style={{ gap: 6 }}>
              <div className="grid-2">
                <label>
                  Credit Note Code
                  <input
                    value={creditCodeInput}
                    onChange={(e) => {
                      setCreditCodeInput(e.target.value);
                      if (!e.target.value.trim()) setLoadedCredit(null);
                    }}
                    onBlur={() => void lookupCreditCode(creditCodeInput)}
                    onKeyDown={(e) => e.key === 'Enter' && void lookupCreditCode(creditCodeInput)}
                    placeholder="CN/VST1/..."
                  />
                </label>
                <label>
                  Extra Balance Paid By
                  <select
                    value={creditBalanceMode}
                    onChange={(e) => setCreditBalanceMode(e.target.value as 'cash' | 'card' | 'upi')}
                  >
                    <option value="cash">Cash</option>
                    <option value="card">Card</option>
                    <option value="upi">UPI</option>
                  </select>
                </label>
              </div>
              {loadedCredit ? (
                <div className="topbar-sub">
                  {loadedCredit.status === 'open' && loadedCredit.balance_paise > 0 ? (
                    <>
                      Available: <strong>{rupee(loadedCredit.balance_paise)}</strong> · Applied:{' '}
                      <strong>{rupee(appliedCreditPaise)}</strong>
                      {creditBalanceDuePaise > 0
                        ? ` · Balance to pay: ${rupee(creditBalanceDuePaise)}`
                        : creditRemainingAfterPaise > 0
                          ? ` · Credit left after bill: ${rupee(creditRemainingAfterPaise)}`
                          : ''}
                    </>
                  ) : (
                    <span style={{ color: 'var(--danger)' }}>Credit note is {loadedCredit.status} (₹0.00 available)</span>
                  )}
                </div>
              ) : null}
              {creditBalanceDuePaise > 0 && creditBalanceMode === 'cash' ? (
                <label>
                  Cash Given for Balance (₹)
                  <input
                    value={cashTenderedText}
                    onChange={(e) => setCashTenderedText(e.target.value)}
                    placeholder={String(creditBalanceDuePaise / 100)}
                  />
                </label>
              ) : null}
            </div>
          ) : (
            <label>
              {payMode === 'upi' ? 'UPI Ref / Note (Optional)' : 'Card Slip / Approval # (Optional)'}
              <input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="Optional" />
            </label>
          )}

          {changePaise > 0 ? (
            <div className="alert alert-ok" style={{ marginBottom: 0 }}>
              Change to return: <strong>{rupee(changePaise)}</strong>
            </div>
          ) : null}

          <button
            type="button"
            className="btn btn-primary"
            disabled={cart.length === 0 || busy || !!taxError}
            onClick={() => void handleCheckout()}
            style={{ padding: '11px 16px', fontSize: 15, marginTop: 4 }}
          >
            {busy ? 'Saving Bill...' : `Complete & Save Bill · ${rupee(grandTotalPaise)}`}
          </button>
        </div>
      </section>

      <VariantGridModal
        product={pickerProduct}
        onClose={() => setPickerProduct(null)}
        onPick={(p, v) => addVariantToCart(p, v)}
      />
    </div>
  );
};
