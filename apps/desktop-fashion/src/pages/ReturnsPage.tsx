import React, { useEffect, useState } from 'react';
import { bridge } from '../api';
import { renderReturnReceiptHtml, renderSaleReceiptHtml, rupee } from '../core/receipt';
import type { RefundMode, Sale, SaleReturn, ShopSettings, StaffUser } from '../types';
import type { PendingCredit } from './PosSalePage';

interface ReturnsPageProps {
  user: StaffUser;
  settings: ShopSettings;
  onExchange: (credit: PendingCredit) => void;
}

export const ReturnsPage: React.FC<ReturnsPageProps> = ({ user, settings, onExchange }) => {
  const api = bridge();
  const [query, setQuery] = useState('');
  const [sales, setSales] = useState<Sale[]>([]);
  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);
  const [picks, setPicks] = useState<Record<string, { qty: number; restock: boolean }>>({});
  const [reason, setReason] = useState('Size mismatch');
  const [refundMode, setRefundMode] = useState<RefundMode>('store_credit');
  const [approverPin, setApproverPin] = useState('');
  const [lastReturn, setLastReturn] = useState<SaleReturn | null>(null);
  const [error, setError] = useState<string | null>(null);

  const search = async () => {
    setSales(await api.searchSales(query, undefined, 25));
  };

  useEffect(() => {
    void search();
  }, []);

  const pickSale = (sale: Sale) => {
    setSelectedSale(sale);
    setPicks({});
    setLastReturn(null);
    setError(null);
  };

  const toggleLine = (lineId: string, maxQty: number) => {
    setPicks((prev) => {
      if (prev[lineId]) {
        const copy = { ...prev };
        delete copy[lineId];
        return copy;
      }
      if (maxQty <= 0) return prev;
      return { ...prev, [lineId]: { qty: 1, restock: true } };
    });
  };

  const submitReturn = async () => {
    if (!selectedSale) return;
    const lines = Object.entries(picks).map(([sale_line_id, v]) => ({
      sale_line_id,
      quantity: v.qty,
      restock: v.restock,
    }));
    if (lines.length === 0) {
      setError('Select at least one line to return');
      return;
    }
    setError(null);
    try {
      const ret = await api.createReturn(
        {
          sale_id: selectedSale.id,
          lines,
          reason,
          refund_mode: refundMode,
          approver_pin: approverPin || null,
        },
        user.id,
      );
      setLastReturn(ret);
      const refreshed = await api.getSale(selectedSale.id);
      if (refreshed) setSelectedSale(refreshed);
      setPicks({});
      await search();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Return failed');
    }
  };

  return (
    <div className="grid-2" style={{ height: '100%' }}>
      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Recent Bills</h2>
          <div className="row" style={{ width: 280 }}>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void search()}
              placeholder="Bill # or customer phone..."
            />
            <button type="button" className="btn btn-sm" onClick={() => void search()}>
              Find
            </button>
          </div>
        </div>

        <div style={{ overflowY: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>Bill #</th>
                <th>Date</th>
                <th>Customer</th>
                <th>Total</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {sales.map((s) => (
                <tr key={s.id} style={selectedSale?.id === s.id ? { background: 'var(--primary-soft)' } : undefined}>
                  <td>
                    <strong>{s.sale_number}</strong>
                    {s.payments.some((p) => p.payment_mode === 'credit_note') ? (
                      <span className="tag-exchange">Exchange</span>
                    ) : null}
                  </td>
                  <td>{s.business_date}</td>
                  <td>{s.customer_name ? `${s.customer_name} (${s.customer_phone ?? ''})` : 'Walk-in'}</td>
                  <td>{rupee(s.grand_total_paise)}</td>
                  <td>
                    <button type="button" className="btn btn-sm" onClick={() => pickSale(s)}>
                      Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        {!selectedSale ? (
          <div style={{ color: 'var(--text-muted)', marginTop: 40, textAlign: 'center' }}>
            Select a bill on the left to reprint, refund, or exchange.
          </div>
        ) : (
          <div className="col" style={{ overflowY: 'auto' }}>
            <div className="row-between">
              <div>
                <h2 className="panel-title">Bill {selectedSale.sale_number}</h2>
                <div className="topbar-sub">
                  {selectedSale.business_date} · Cashier: {selectedSale.cashier_name}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void api.printHtml(renderSaleReceiptHtml(selectedSale, settings))}
              >
                Reprint Invoice
              </button>
            </div>

            {error ? <div className="alert alert-error">{error}</div> : null}

            {lastReturn ? (
              <div className="alert alert-ok col">
                <div className="row-between">
                  <strong>
                    Credit Note {lastReturn.return_number} issued for {rupee(lastReturn.total_paise)}
                  </strong>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void api.printHtml(renderReturnReceiptHtml(lastReturn, settings))}
                  >
                    Print Credit Note
                  </button>
                </div>
                {lastReturn.credit_note_code ? (
                  <div className="row-between">
                    <span>Store Credit: <strong>{lastReturn.credit_note_code}</strong></span>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() =>
                        onExchange({
                          code: lastReturn.credit_note_code!,
                          balancePaise: lastReturn.total_paise,
                        })
                      }
                    >
                      Use for Exchange in POS →
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}

            <table className="table">
              <thead>
                <tr>
                  <th>Pick</th>
                  <th>Item</th>
                  <th>Qty</th>
                  <th>Return Qty</th>
                  <th>Restock</th>
                </tr>
              </thead>
              <tbody>
                {selectedSale.lines.map((l) => {
                  const rem = l.quantity - l.returned_quantity;
                  const picked = picks[l.id];
                  return (
                    <tr key={l.id}>
                      <td>
                        <input
                          type="checkbox"
                          style={{ width: 'auto' }}
                          disabled={rem <= 0}
                          checked={!!picked}
                          onChange={() => toggleLine(l.id, rem)}
                        />
                      </td>
                      <td>
                        <strong>{l.name_snapshot}</strong>
                        {l.returned_quantity > 0 ? (
                          <span className="tag-exchange">Returned ×{l.returned_quantity}</span>
                        ) : null}
                        <div className="topbar-sub">
                          {l.size_snapshot} / {l.colour_snapshot} · {rupee(l.line_total_paise)}
                        </div>
                      </td>
                      <td>
                        {rem} / {l.quantity}
                      </td>
                      <td>
                        {picked ? (
                          <input
                            type="number"
                            min={1}
                            max={rem}
                            value={picked.qty}
                            style={{ width: 65 }}
                            onChange={(e) => {
                              const val = Math.max(1, Math.min(rem, Number(e.target.value) || 1));
                              setPicks((p) => ({ ...p, [l.id]: { ...p[l.id]!, qty: val } }));
                            }}
                          />
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        {picked ? (
                          <input
                            type="checkbox"
                            style={{ width: 'auto' }}
                            checked={picked.restock}
                            onChange={(e) =>
                              setPicks((p) => ({ ...p, [l.id]: { ...p[l.id]!, restock: e.target.checked } }))
                            }
                          />
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <div className="grid-2">
              <label>
                Refund Mode
                <select value={refundMode} onChange={(e) => setRefundMode(e.target.value as RefundMode)}>
                  <option value="store_credit">Store Credit / Exchange</option>
                  <option value="cash">Cash Refund</option>
                </select>
              </label>
              <label>
                Reason
                <input value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
            </div>

            {user.role === 'cashier' ? (
              <label>
                Manager PIN (if past {settings.return_days} days)
                <input
                  type="password"
                  value={approverPin}
                  onChange={(e) => setApproverPin(e.target.value)}
                  placeholder="Optional unless expired"
                />
              </label>
            ) : null}

            <button type="button" className="btn btn-primary" onClick={() => void submitReturn()}>
              Process Return
            </button>
          </div>
        )}
      </section>
    </div>
  );
};
