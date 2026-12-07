import React, { useEffect, useState } from 'react';
import { bridge } from '../api';
import { renderBarcodeLabelsHtml, rupee } from '../core/receipt';
import type { Category, Product, ShopSettings, StaffUser, TaxMode } from '../types';

interface CatalogPageProps {
  user: StaffUser;
  settings: ShopSettings;
}

export const CatalogPage: React.FC<CatalogPageProps> = ({ user, settings }) => {
  const api = bridge();
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState('');
  const [newCategory, setNewCategory] = useState('');

  // New Product Form
  const [showCreate, setShowCreate] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [name, setName] = useState('');
  const [brand, setBrand] = useState('');
  const [styleCode, setStyleCode] = useState('');
  const [hsn, setHsn] = useState('6205');
  const [taxMode, setTaxMode] = useState<TaxMode>('slab');
  const [fixedRate, setFixedRate] = useState('18');
  const [season, setSeason] = useState('AW26');
  const [sizesText, setSizesText] = useState('S, M, L, XL');
  const [coloursText, setColoursText] = useState('Black, White');
  const [mrpText, setMrpText] = useState('');
  const [priceText, setPriceText] = useState('');
  const [costText, setCostText] = useState('');
  const [openingText, setOpeningText] = useState('10');

  // CSV Import
  const [showCsv, setShowCsv] = useState(false);
  const [csvText, setCsvText] = useState(
    'style_code,name,category,brand,hsn,size,colour,mrp,price,barcode,sku,gst_rate,opening_stock\nVS-POLO-1,Classic Pique Polo,Shirts & Tops,Vastra,6105,M,Navy,1299,999,,, ,6',
  );

  const [labelCopies, setLabelCopies] = useState<Record<string, number>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = async () => {
    const [cats, prods] = await Promise.all([api.listCategories(), api.listProducts(search)]);
    setCategories(cats);
    setProducts(prods);
    if (!categoryId && cats[0]) setCategoryId(cats[0].id);
  };

  useEffect(() => {
    void load();
  }, [search]);

  const handleAddCategory = async () => {
    if (!newCategory.trim()) return;
    setErr(null);
    try {
      await api.createCategory(newCategory);
      setNewCategory('');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to create category');
    }
  };

  const handleCreateProduct = async () => {
    setErr(null);
    setMsg(null);
    try {
      const pricePaise = Math.round((Number(priceText) || 0) * 100);
      const mrpPaise = mrpText.trim() ? Math.round(Number(mrpText) * 100) : null;
      const costPaise = costText.trim() ? Math.round(Number(costText) * 100) : null;
      const created = await api.createProductWithGrid({
        category_id: categoryId,
        name,
        brand,
        style_code: styleCode,
        hsn_code: hsn,
        tax_mode: taxMode,
        fixed_tax_rate: taxMode === 'fixed' ? Number(fixedRate) : null,
        season,
        sizes: sizesText.split(','),
        colours: coloursText.split(','),
        mrp_paise: mrpPaise,
        price_paise: pricePaise,
        cost_paise: costPaise,
        opening_stock: Number(openingText) || 0,
        user_id: user.id,
      });
      setMsg(`Created ${created.name} with ${created.variants.length} variants and EAN-13 barcodes.`);
      setName('');
      setStyleCode('');
      setShowCreate(false);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not create product');
    }
  };

  const handleImportCsv = async () => {
    setErr(null);
    setMsg(null);
    try {
      const res = await api.importCsv(csvText, user.id);
      setMsg(
        `Imported: ${res.createdProducts} products, ${res.createdVariants} new variants, ${res.updatedVariants} updated.${
          res.errors.length ? ` Errors: ${res.errors.join(' | ')}` : ''
        }`,
      );
      setShowCsv(false);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Import failed');
    }
  };

  const printSelectedLabels = async () => {
    const items = [];
    for (const p of products) {
      for (const v of p.variants) {
        const copies = labelCopies[v.id] ?? 0;
        if (copies > 0 && v.barcode) {
          items.push({
            productName: p.name,
            size: v.size,
            colour: v.colour,
            pricePaise: v.price_paise,
            mrpPaise: v.mrp_paise,
            barcode: v.barcode,
            copies,
          });
        }
      }
    }
    if (items.length === 0) {
      setErr('Set sticker copies (> 0) on at least one variant below to print labels.');
      return;
    }
    setErr(null);
    await api.printHtml(renderBarcodeLabelsHtml(items, settings));
  };

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Fashion Catalog &amp; Barcode Stickers</h2>
          <div className="row">
            <input
              style={{ width: 240 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search style, brand, barcode..."
            />
            <button type="button" className="btn btn-sm" onClick={() => setShowCsv((v) => !v)}>
              CSV Import
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void printSelectedLabels()}>
              Print Selected Stickers
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowCreate((v) => !v)}>
              + Add Style Grid
            </button>
          </div>
        </div>

        <div className="row" style={{ marginBottom: 8 }}>
          <input
            style={{ width: 200 }}
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value)}
            placeholder="New category name"
          />
          <button type="button" className="btn btn-sm" onClick={() => void handleAddCategory()}>
            Add Category
          </button>
        </div>

        {err ? <div className="alert alert-error">{err}</div> : null}
        {msg ? <div className="alert alert-ok">{msg}</div> : null}

        {showCreate ? (
          <div className="panel" style={{ background: '#fafbfc', marginBottom: 12 }}>
            <h3 style={{ marginTop: 0 }}>New Garment Style (Auto Size × Colour Grid)</h3>
            <div className="grid-4">
              <label>
                Category
                <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Style Name
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Linen Kurta" />
              </label>
              <label>
                Brand
                <input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Optional" />
              </label>
              <label>
                Style Code
                <input value={styleCode} onChange={(e) => setStyleCode(e.target.value)} placeholder="VS-KUR-09" />
              </label>
              <label>
                Sizes (comma-separated)
                <input value={sizesText} onChange={(e) => setSizesText(e.target.value)} />
              </label>
              <label>
                Colours (comma-separated)
                <input value={coloursText} onChange={(e) => setColoursText(e.target.value)} />
              </label>
              <label>
                Selling Price (₹)
                <input value={priceText} onChange={(e) => setPriceText(e.target.value)} placeholder="1499" />
              </label>
              <label>
                MRP (₹)
                <input value={mrpText} onChange={(e) => setMrpText(e.target.value)} placeholder="1999" />
              </label>
              <label>
                Cost Price (₹)
                <input value={costText} onChange={(e) => setCostText(e.target.value)} placeholder="700" />
              </label>
              <label>
                Opening Stock / variant
                <input value={openingText} onChange={(e) => setOpeningText(e.target.value)} />
              </label>
              <label>
                HSN Code
                <input value={hsn} onChange={(e) => setHsn(e.target.value)} />
              </label>
              <label>
                Tax Mode
                <select value={taxMode} onChange={(e) => setTaxMode(e.target.value as TaxMode)}>
                  <option value="slab">Apparel Slab ({settings.low_rate}% / {settings.high_rate}%)</option>
                  <option value="fixed">Fixed GST %</option>
                </select>
              </label>
              {taxMode === 'fixed' ? (
                <label>
                  Fixed GST %
                  <input value={fixedRate} onChange={(e) => setFixedRate(e.target.value)} />
                </label>
              ) : null}
              <label>
                Season / Collection
                <input value={season} onChange={(e) => setSeason(e.target.value)} />
              </label>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <button type="button" className="btn btn-primary" onClick={() => void handleCreateProduct()}>
                Create Style &amp; Generate Barcodes
              </button>
              <button type="button" className="btn" onClick={() => setShowCreate(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : null}

        {showCsv ? (
          <div className="panel" style={{ background: '#fafbfc', marginBottom: 12 }}>
            <h3 style={{ marginTop: 0 }}>Import Variants from CSV</h3>
            <textarea rows={5} value={csvText} onChange={(e) => setCsvText(e.target.value)} />
            <div className="row" style={{ marginTop: 8 }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleImportCsv()}>
                Run Import
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setShowCsv(false)}>
                Close
              </button>
            </div>
          </div>
        ) : null}

        {products.map((p) => (
          <div key={p.id} style={{ marginBottom: 16, border: '1px solid var(--border)', borderRadius: 8, padding: 10 }}>
            <div className="row-between" style={{ marginBottom: 6 }}>
              <div>
                <strong>{p.name}</strong>{' '}
                <span className="topbar-sub">
                  {[p.category_name, p.brand, p.style_code, p.season, p.hsn_code ? `HSN ${p.hsn_code}` : null]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const next = { ...labelCopies };
                  for (const v of p.variants) next[v.id] = Math.max(1, v.stock_qty);
                  setLabelCopies(next);
                }}
              >
                Fill Label Copies = Stock
              </button>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>Size</th>
                  <th>Colour</th>
                  <th>SKU</th>
                  <th>Barcode</th>
                  <th>MRP</th>
                  <th>Price</th>
                  <th>Stock</th>
                  <th>Label Copies</th>
                </tr>
              </thead>
              <tbody>
                {p.variants.map((v) => (
                  <tr key={v.id}>
                    <td><strong>{v.size}</strong></td>
                    <td>
                      {v.colour}
                      {v.exchange_count > 0 ? <span className="tag-exchange">Exchanged ×{v.exchange_count}</span> : null}
                    </td>
                    <td>{v.sku ?? '—'}</td>
                    <td style={{ fontFamily: 'monospace' }}>{v.barcode ?? '—'}</td>
                    <td>{v.mrp_paise ? rupee(v.mrp_paise) : '—'}</td>
                    <td>{rupee(v.price_paise)}</td>
                    <td>{v.stock_qty}</td>
                    <td>
                      <input
                        type="number"
                        min={0}
                        style={{ width: 70, padding: '4px 6px' }}
                        value={labelCopies[v.id] ?? 0}
                        onChange={(e) =>
                          setLabelCopies((prev) => ({ ...prev, [v.id]: Math.max(0, Number(e.target.value) || 0) }))
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </div>
  );
};
