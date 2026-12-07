import React from 'react';
import { stockState } from '@repo/shared-utils';
import { rupee } from '../core/receipt';
import type { Product, Variant } from '../types';

interface VariantGridModalProps {
  product: Product | null;
  onClose: () => void;
  onPick: (product: Product, variant: Variant) => void;
}

export const VariantGridModal: React.FC<VariantGridModalProps> = ({ product, onClose, onPick }) => {
  if (!product) return null;

  const sizes: string[] = [];
  const colours: string[] = [];
  const map = new Map<string, Variant>();

  for (const v of product.variants) {
    if (!sizes.includes(v.size)) sizes.push(v.size);
    if (!colours.includes(v.colour)) colours.push(v.colour);
    map.set(`${v.colour}__${v.size}`, v);
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="row-between">
          <div>
            <h3 style={{ margin: 0 }}>{product.name}</h3>
            <div className="topbar-sub">
              {[product.brand, product.style_code, product.tax_mode === 'slab' ? 'Slab GST (5% / 18%)' : `${product.fixed_tax_rate ?? 18}% Fixed GST`]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <table className="matrix-table">
          <thead>
            <tr>
              <th>Colour \ Size</th>
              {sizes.map((s) => (
                <th key={s}>{s}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {colours.map((c) => (
              <tr key={c}>
                <th style={{ textAlign: 'left' }}>{c}</th>
                {sizes.map((s) => {
                  const v = map.get(`${c}__${s}`);
                  if (!v) return <td key={s}>—</td>;
                  const state = stockState(v.stock_qty, v.low_stock_level);
                  const billable = v.stock_qty >= 1;
                  return (
                    <td key={s}>
                      <button
                        type="button"
                        disabled={!billable}
                        className={`matrix-cell ${state === 'low' ? 'low' : ''} ${!billable ? 'out locked' : ''}`}
                        onClick={() => onPick(product, v)}
                      >
                        <div>{rupee(v.price_paise)}</div>
                        <div style={{ fontSize: 10, fontWeight: 500 }}>
                          {billable ? `${v.stock_qty} left` : 'Out of stock'}
                        </div>
                        {v.exchange_count > 0 ? (
                          <div className="tag-exchange" style={{ marginLeft: 0, marginTop: 2, fontSize: 10 }}>
                            Exch ×{v.exchange_count}
                          </div>
                        ) : null}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
