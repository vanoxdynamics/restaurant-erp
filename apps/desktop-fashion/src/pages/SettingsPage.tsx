import React, { useEffect, useState } from 'react';
import { bridge } from '../api';
import type { ShopSettings, StaffRole, StaffUser } from '../types';

interface SettingsPageProps {
  settings: ShopSettings;
  onSaved: (next: ShopSettings) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({ settings, onSaved }) => {
  const api = bridge();
  const [form, setForm] = useState<ShopSettings>(settings);
  const [staff, setStaff] = useState<StaffUser[]>([]);
  const [dbPath, setDbPath] = useState('');
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<StaffRole>('cashier');
  const [newPin, setNewPin] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = async () => {
    const [s, paths] = await Promise.all([api.listStaff(true), api.getDataPaths()]);
    setStaff(s);
    setDbPath(paths.dbPath);
  };

  useEffect(() => {
    void load();
  }, []);

  const saveSettings = async () => {
    setErr(null);
    setMsg(null);
    try {
      const updated = await api.updateSettings(form);
      onSaved(updated);
      setMsg('Shop & GST slab settings saved.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Save failed');
    }
  };

  const addStaff = async () => {
    setErr(null);
    try {
      await api.createStaff(newName, newRole, newPin);
      setNewName('');
      setNewPin('');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not add staff');
    }
  };

  const handleBackup = async () => {
    const res = await api.backupDatabase();
    if (res.saved) setMsg(`Database backed up to ${res.filePath}`);
  };

  const handleExportCsv = async () => {
    const res = await api.exportCatalogCsv();
    if (res.saved) setMsg(`Catalog & stock CSV exported to ${res.filePath}`);
  };

  return (
    <div className="col" style={{ gap: 14 }}>
      {err ? <div className="alert alert-error">{err}</div> : null}
      {msg ? <div className="alert alert-ok">{msg}</div> : null}

      <div className="grid-2">
        <div className="panel col">
          <h2 className="panel-title">Shop Profile &amp; Bill Header</h2>
          <label>
            Shop Name
            <input value={form.shop_name} onChange={(e) => setForm({ ...form, shop_name: e.target.value })} />
          </label>
          <div className="grid-2">
            <label>
              Branch Name
              <input value={form.branch_name} onChange={(e) => setForm({ ...form, branch_name: e.target.value })} />
            </label>
            <label>
              Bill Series Code
              <input value={form.branch_code} onChange={(e) => setForm({ ...form, branch_code: e.target.value })} />
            </label>
          </div>
          <label>
            Address
            <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          </label>
          <div className="grid-2">
            <label>
              Phone
              <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </label>
            <label>
              GSTIN
              <input value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value })} />
            </label>
          </div>
        </div>

        <div className="panel col">
          <h2 className="panel-title">Apparel Slab GST &amp; Receipt</h2>
          <div className="grid-3">
            <label>
              Low GST %
              <input
                type="number"
                value={form.low_rate}
                onChange={(e) => setForm({ ...form, low_rate: Number(e.target.value) })}
              />
            </label>
            <label>
              Slab Threshold (₹)
              <input
                type="number"
                value={form.slab_price_paise / 100}
                onChange={(e) => setForm({ ...form, slab_price_paise: Math.round((Number(e.target.value) || 0) * 100) })}
              />
            </label>
            <label>
              High GST %
              <input
                type="number"
                value={form.high_rate}
                onChange={(e) => setForm({ ...form, high_rate: Number(e.target.value) })}
              />
            </label>
          </div>
          <div className="grid-3">
            <label>
              Thermal Width
              <select
                value={form.paper_mm}
                onChange={(e) => setForm({ ...form, paper_mm: Number(e.target.value) === 58 ? 58 : 80 })}
              >
                <option value={80}>80 mm</option>
                <option value={58}>58 mm</option>
              </select>
            </label>
            <label>
              Return Window (days)
              <input
                type="number"
                value={form.return_days}
                onChange={(e) => setForm({ ...form, return_days: Number(e.target.value) })}
              />
            </label>
            <label>
              Manager PIN Discount %
              <input
                type="number"
                value={form.discount_approval_pct}
                onChange={(e) => setForm({ ...form, discount_approval_pct: Number(e.target.value) })}
              />
            </label>
          </div>
          <div className="grid-3">
            <label>
              Day Auto-Close Cutoff
              <input
                type="time"
                value={form.day_cutoff_time}
                onChange={(e) => setForm({ ...form, day_cutoff_time: e.target.value })}
              />
            </label>
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={form.prices_include_tax}
                onChange={(e) => setForm({ ...form, prices_include_tax: e.target.checked })}
              />
              Tag prices include GST
            </label>
            <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={form.round_to_rupee}
                onChange={(e) => setForm({ ...form, round_to_rupee: e.target.checked })}
              />
              Round invoice to ₹1
            </label>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => void saveSettings()}>
            Save Settings
          </button>
        </div>
      </div>

      <div className="grid-2">
        <div className="panel col">
          <h2 className="panel-title">Staff &amp; PINs</h2>
          <div className="row">
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Staff name" />
            <select style={{ width: 130 }} value={newRole} onChange={(e) => setNewRole(e.target.value as StaffRole)}>
              <option value="cashier">Cashier</option>
              <option value="manager">Manager</option>
              <option value="owner">Owner</option>
            </select>
            <input
              style={{ width: 110 }}
              value={newPin}
              onChange={(e) => setNewPin(e.target.value)}
              placeholder="4-6 PIN"
            />
            <button type="button" className="btn btn-sm" onClick={() => void addStaff()}>
              Add
            </button>
          </div>
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Role</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {staff.map((s) => (
                <tr key={s.id}>
                  <td>{s.full_name}</td>
                  <td>{s.role}</td>
                  <td>{s.is_active ? 'Active' : 'Disabled'}</td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void api.setStaffActive(s.id, !s.is_active).then(load)}
                    >
                      {s.is_active ? 'Disable' : 'Enable'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="panel col">
          <h2 className="panel-title">Local Data, Backup &amp; Cloud Migration</h2>
          <div className="topbar-sub">SQLite database file:</div>
          <code style={{ fontSize: 12, background: 'var(--surface-alt)', padding: 8, borderRadius: 6 }}>{dbPath}</code>
          <div className="row" style={{ marginTop: 8 }}>
            <button type="button" className="btn btn-primary" onClick={() => void handleBackup()}>
              Save .db Backup
            </button>
            <button type="button" className="btn" onClick={() => void handleExportCsv()}>
              Export Catalog CSV
            </button>
          </div>
          <p className="topbar-sub" style={{ margin: 0 }}>
            Backups are hot SQLite snapshots safe to copy to a USB drive. The exported CSV matches the cloud apparel
            importer if you ever upgrade to the online SaaS.
          </p>
        </div>
      </div>
    </div>
  );
};
