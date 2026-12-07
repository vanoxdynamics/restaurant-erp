import React, { useEffect, useState } from 'react';
import { bridge } from './api';
import { TopBar, type NavTab } from './components/TopBar';
import { CatalogPage } from './pages/CatalogPage';
import { PosSalePage, type PendingCredit } from './pages/PosSalePage';
import { ReportsPage } from './pages/ReportsPage';
import { ReturnsPage } from './pages/ReturnsPage';
import { SettingsPage } from './pages/SettingsPage';
import { StockPage } from './pages/StockPage';
import type { AppMode, DayPreview, Shift, ShopSettings, StaffUser } from './types';

export const App: React.FC = () => {
  const [settings, setSettings] = useState<ShopSettings | null>(null);
  const [user, setUser] = useState<StaffUser | null>(null);
  const [mode, setMode] = useState<AppMode>('simple');
  const [activeTab, setActiveTab] = useState<NavTab>('pos');
  const [shift, setShift] = useState<Shift | null>(null);
  const [dayPreview, setDayPreview] = useState<DayPreview | null>(null);
  const [pendingCredit, setPendingCredit] = useState<PendingCredit | null>(null);

  const [pin, setPin] = useState('');
  const [pinErr, setPinErr] = useState<string | null>(null);
  const [adminPromptOpen, setAdminPromptOpen] = useState(false);
  const [adminPin, setAdminPin] = useState('');
  const [adminErr, setAdminErr] = useState<string | null>(null);
  const [bootErr, setBootErr] = useState<string | null>(null);

  const refreshShell = async () => {
    const api = bridge();
    const [s, openShift, preview] = await Promise.all([
      api.getSettings(),
      api.getOpenShift(),
      api.getDayPreview(),
    ]);
    setSettings(s);
    setShift(openShift);
    setDayPreview(preview);
    return openShift;
  };

  useEffect(() => {
    try {
      void refreshShell();
    } catch (e) {
      setBootErr(e instanceof Error ? e.message : 'Unable to start');
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    const timer = window.setInterval(() => {
      void refreshShell();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [user]);

  const selectTab = (tab: NavTab) => {
    setActiveTab(tab);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinErr(null);
    try {
      const api = bridge();
      const staff = await api.verifyPin(pin.trim());
      setUser(staff);
      setPin('');
      setMode(staff.role === 'cashier' ? 'simple' : 'admin');
      setActiveTab('pos');
      await refreshShell();
    } catch (err) {
      setPinErr(err instanceof Error ? err.message : 'Invalid PIN');
    }
  };

  const handleToggleMode = () => {
    if (mode === 'admin') {
      setMode('simple');
      if (activeTab !== 'pos' && activeTab !== 'returns') setActiveTab('pos');
      return;
    }
    if (user && (user.role === 'owner' || user.role === 'manager')) {
      setMode('admin');
      return;
    }
    setAdminErr(null);
    setAdminPin('');
    setAdminPromptOpen(true);
  };

  const unlockAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminErr(null);
    try {
      await bridge().verifyPin(adminPin.trim(), ['owner', 'manager']);
      setMode('admin');
      setAdminPromptOpen(false);
    } catch (err) {
      setAdminErr(err instanceof Error ? err.message : 'Invalid Manager PIN');
    }
  };

  if (bootErr) {
    return (
      <div className="pin-screen">
        <div className="pin-card">
          <h2 style={{ marginTop: 0 }}>Vanox Fashion — Offline PC</h2>
          <div className="alert alert-error">{bootErr}</div>
        </div>
      </div>
    );
  }

  if (!settings) {
    return (
      <div className="pin-screen">
        <div className="pin-card">Loading local store database...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="pin-screen">
        <form className="pin-card col" onSubmit={handleLogin}>
          <div>
            <h2 style={{ margin: 0 }}>{settings.shop_name}</h2>
            <div className="topbar-sub">{settings.branch_name} · Offline Billing &amp; Inventory</div>
          </div>
          {pinErr ? <div className="alert alert-error">{pinErr}</div> : null}
          <label>
            Enter Staff PIN
            <input
              autoFocus
              type="password"
              inputMode="numeric"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="4–6 digit PIN"
            />
          </label>
          <button type="submit" className="btn btn-primary">
            Sign In
          </button>
          <div className="topbar-sub" style={{ marginTop: 6 }}>
            Demo PINs: Owner <code>4821</code> · Manager <code>5521</code> · Cashier <code>6630</code>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <TopBar
        settings={settings}
        user={user}
        mode={mode}
        activeTab={activeTab}
        shift={shift}
        dayPreview={dayPreview}
        onSelectTab={selectTab}
        onToggleMode={handleToggleMode}
        onLock={() => {
          setUser(null);
          setActiveTab('pos');
        }}
      />

      <main className="main-area">
        {activeTab === 'pos' ? (
          <PosSalePage
            user={user}
            settings={settings}
            pendingCredit={pendingCredit}
            onClearCredit={() => setPendingCredit(null)}
            onSessionChanged={() => void refreshShell()}
          />
        ) : activeTab === 'returns' ? (
          <ReturnsPage
            user={user}
            settings={settings}
            onExchange={(credit) => {
              setPendingCredit(credit);
              selectTab('pos');
            }}
          />
        ) : activeTab === 'catalog' ? (
          <CatalogPage user={user} settings={settings} />
        ) : activeTab === 'inventory' ? (
          <StockPage user={user} />
        ) : activeTab === 'reports' ? (
          <ReportsPage
            user={user}
            settings={settings}
            shift={shift}
            dayPreview={dayPreview}
            onShiftChanged={() => void refreshShell()}
          />
        ) : (
          <SettingsPage settings={settings} onSaved={(next) => setSettings(next)} />
        )}
      </main>

      {adminPromptOpen ? (
        <div className="modal-backdrop" onClick={() => setAdminPromptOpen(false)}>
          <form className="modal-card col" style={{ maxWidth: 360 }} onSubmit={unlockAdmin} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: 0 }}>Open Admin View</h3>
            <div className="topbar-sub">Enter Owner or Manager PIN to manage products, inventory, and reports.</div>
            {adminErr ? <div className="alert alert-error">{adminErr}</div> : null}
            <input
              autoFocus
              type="password"
              value={adminPin}
              onChange={(e) => setAdminPin(e.target.value)}
              placeholder="Manager / Owner PIN"
            />
            <div className="row">
              <button type="submit" className="btn btn-primary">
                Unlock
              </button>
              <button type="button" className="btn" onClick={() => setAdminPromptOpen(false)}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
};
