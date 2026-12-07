import React, { useEffect, useMemo, useState } from 'react';
import { bridge } from '../api';
import { localDateStr, rupee } from '../core/receipt';
import type { Product, StaffUser, StockMovement, Variant } from '../types';

interface StockPageProps {
  user: StaffUser;
}

export const StockPage: React.FC<StockPageProps> = ({ user }) => {
  const api = bridge();
  const [products, setProducts] = useState<Product[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [filter, setFilter] = useState<'all' | 'low'>('all');
  const [search, setSearch] = useState('');

  // Quick Adjustment
  const [adjustVariant, setAdjustVariant] = useState<{ prod: Product; v: Variant } | null>(null);
  const [adjMode, setAdjMode] = useState<'count' | 'delta'>('count');
  const [adjValue, setAdjValue] = useState('');
  const [adjReason, setAdjReason] = useState('');

  // Receive Delivery (GRN)
  const [showGrn, setShowGrn] = useState(false);
  const [supplier, setSupplier] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [grnLines, setGrnLines] = useState<{ variantId: string; label: string; qty: number; costRs: string }[]>([]);
  const [grnPickId, setGrnPickId] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = async () => {
    const [prods, moves] = await Promise.all([api.listProducts(search), api.listMovements(undefined, 50)]);
    setProducts(prods);
    setMovements(moves);
  };

  useEffect(() => {
    void load();
  }, [search]);

  const flatVariants = useMemo(() => {
    const rows: { prod: Product; v: Variant }[] = [];
    for (const p of products) {
      for (const v of p.variants) {
        const isLow = v.stock_qty <= 0 || (v.low_stock_level != null && v.stock_qty <= v.low_stock_level);
        if (filter === 'all' || isLow) {
          rows.push({ prod: p, v });
        }
      }
    }
    return rows;
  }, [products, filter]);

  const totalUnits = flatVariants.reduce((acc, r) => acc + r.v.stock_qty, 0);
  const totalCostValue = flatVariants.reduce(
    (acc, r) => acc + Math.max(0, r.v.stock_qty) * (r.v.cost_paise ?? 0),
    0,
  );
  const lowCount = flatVariants.filter(
    (r) => r.v.stock_qty <= 0 || (r.v.low_stock_level != null && r.v.stock_qty <= r.v.low_stock_level),
  ).length;

  const submitAdjustment = async () => {
    if (!adjustVariant) return;
    setErr(null);
    try {
      await api.adjustStock({
        variant_id: adjustVariant.v.id,
        mode: adjMode,
        value: Number(adjValue) || 0,
        reason: adjReason || 'Stock count',
        user_id: user.id,
      });
      setAdjustVariant(null);
      setAdjValue('');
      setAdjReason('');
      setMsg('Inventory updated');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Adjustment failed');
    }
  };

  const addGrnLine = () => {
    const hit = flatVariants.find((r) => r.v.id === grnPickId);
    if (!hit) return;
    setGrnLines((prev) => [
      ...prev,
      {
        variantId: hit.v.id,
        label: `${hit.prod.name} (${hit.v.size}/${hit.v.colour})`,
        qty: 6,
        costRs: hit.v.cost_paise != null ? String(hit.v.cost_paise / 100) : '',
      },
    ]);
  };

  const submitGrn = async () => {
    setErr(null);
    try {
      await api.receivePurchase(
        {
          supplier_name: supplier || null,
          invoice_number: invoiceNo || null,
          received_on: localDateStr(),
          notes: null,
          lines: grnLines.map((l) => ({
            variant_id: l.variantId,
            quantity: l.qty,
            unit_cost_paise: l.costRs ? Math.round(Number(l.costRs) * 100) : null,
          })),
        },
        user.id,
      );
      setGrnLines([]);
      setSupplier('');
      setInvoiceNo('');
      setShowGrn(false);
      setMsg('Purchase received and inventory updated.');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not save delivery');
    }
  };

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="grid-3">
        <div className="stat-card">
          <div className="stat-label">Total Inventory Pieces</div>
          <div className="stat-value">{totalUnits}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Low / Out of Stock</div>
          <div className="stat-value" style={{ color: lowCount ? 'var(--warn)' : undefined }}>
            {lowCount}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Inventory Value (Cost)</div>
          <div className="stat-value">{rupee(totalCostValue)}</div>
        </div>
      </div>

      {err ? <div className="alert alert-error">{err}</div> : null}
      {msg ? <div className="alert alert-ok">{msg}</div> : null}

      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Inventory</h2>
          <div className="row">
            <input
              style={{ width: 220 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, barcode, SKU..."
            />
            <button
              type="button"
              className={`chip ${filter === 'all' ? 'active' : ''}`}
              onClick={() => setFilter('all')}
            >
              All
            </button>
            <button
              type="button"
              className={`chip ${filter === 'low' ? 'active' : ''}`}
              onClick={() => setFilter('low')}
            >
              Low / Out
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowGrn((v) => !v)}>
              + Add Purchase Stock
            </button>
          </div>
        </div>

        {showGrn ? (
          <div className="panel" style={{ background: '#fafbfc', marginBottom: 12 }}>
            <h3 style={{ marginTop: 0 }}>Add Purchase to Inventory</h3>
            <div className="grid-2" style={{ marginBottom: 8 }}>
              <input value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="Supplier name" />
              <input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="Supplier Invoice #" />
            </div>
            <div className="row" style={{ marginBottom: 8 }}>
              <select value={grnPickId} onChange={(e) => setGrnPickId(e.target.value)}>
                <option value="">Choose variant to add...</option>
                {flatVariants.map(({ prod, v }) => (
                  <option key={v.id} value={v.id}>
                    {prod.name} — {v.size} / {v.colour} (Current: {v.stock_qty})
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn-sm" onClick={addGrnLine}>
                Add Line
              </button>
            </div>
            {grnLines.map((l, idx) => (
              <div key={`${l.variantId}-${idx}`} className="row" style={{ marginBottom: 6 }}>
                <span style={{ flex: 1 }}>{l.label}</span>
                <input
                  type="number"
                  style={{ width: 80 }}
                  value={l.qty}
                  onChange={(e) =>
                    setGrnLines((prev) => prev.map((x, i) => (i === idx ? { ...x, qty: Number(e.target.value) || 0 } : x)))
                  }
                />
                <input
                  style={{ width: 100 }}
                  placeholder="Unit cost ₹"
                  value={l.costRs}
                  onChange={(e) =>
                    setGrnLines((prev) => prev.map((x, i) => (i === idx ? { ...x, costRs: e.target.value } : x)))
                  }
                />
              </div>
            ))}
            <div className="row" style={{ marginTop: 8 }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void submitGrn()}>
                Save Delivery
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setShowGrn(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : null}

        <table className="table">
          <thead>
            <tr>
              <th>Product</th>
              <th>Variant</th>
              <th>Barcode</th>
              <th>On Hand</th>
              <th>Cost</th>
              <th>Price</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {flatVariants.map(({ prod, v }) => (
              <tr key={v.id}>
                <td><strong>{prod.name}</strong></td>
                <td>
                  {v.size} / {v.colour}
                  {v.exchange_count > 0 ? <span className="tag-exchange">Exchanged ×{v.exchange_count}</span> : null}
                </td>
                <td style={{ fontFamily: 'monospace' }}>{v.barcode ?? '—'}</td>
                <td>
                  <strong style={{ color: v.stock_qty <= 0 ? 'var(--danger)' : undefined }}>{v.stock_qty}</strong>
                </td>
                <td>{v.cost_paise != null ? rupee(v.cost_paise) : '—'}</td>
                <td>{rupee(v.price_paise)}</td>
                <td>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setAdjustVariant({ prod, v });
                      setAdjValue(String(v.stock_qty));
                    }}
                  >
                    Count / Adjust
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="panel">
        <h2 className="panel-title" style={{ marginBottom: 8 }}>Recent Inventory History</h2>
        <table className="table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Item</th>
              <th>Type</th>
              <th>Change</th>
              <th>Balance</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            {movements.map((m) => (
              <tr key={m.id}>
                <td>{new Date(m.created_at).toLocaleString()}</td>
                <td>{m.product_name} ({m.size}/{m.colour})</td>
                <td>{m.kind}</td>
                <td style={{ color: m.quantity > 0 ? 'var(--success)' : 'var(--danger)', fontWeight: 700 }}>
                  {m.quantity > 0 ? `+${m.quantity}` : m.quantity}
                </td>
                <td>{m.balance_after}</td>
                <td>{m.reason ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {adjustVariant ? (
        <div className="modal-backdrop" onClick={() => setAdjustVariant(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 420 }}>
            <h3 style={{ marginTop: 0 }}>
              {adjustVariant.prod.name} ({adjustVariant.v.size}/{adjustVariant.v.colour})
            </h3>
            <div className="col">
              <label>
                Update Type
                <select value={adjMode} onChange={(e) => setAdjMode(e.target.value as 'count' | 'delta')}>
                  <option value="count">Set exact count</option>
                  <option value="delta">Add / Remove pieces (+/-)</option>
                </select>
              </label>
              <label>
                {adjMode === 'count' ? 'New Inventory Count' : 'Pieces to Add or Remove (e.g. +5 or -2)'}
                <input type="number" value={adjValue} onChange={(e) => setAdjValue(e.target.value)} />
              </label>
              <label>
                Reason
                <input value={adjReason} onChange={(e) => setAdjReason(e.target.value)} placeholder="Damaged, audit count..." />
              </label>
              <div className="row" style={{ marginTop: 6 }}>
                <button type="button" className="btn btn-primary" onClick={() => void submitAdjustment()}>
                  Save
                </button>
                <button type="button" className="btn" onClick={() => setAdjustVariant(null)}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
