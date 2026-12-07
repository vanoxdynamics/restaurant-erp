import React from 'react';
import type { AppMode, DayPreview, Shift, ShopSettings, StaffUser } from '../types';

export type NavTab = 'pos' | 'returns' | 'catalog' | 'inventory' | 'reports' | 'settings';

interface TopBarProps {
  settings: ShopSettings;
  user: StaffUser;
  mode: AppMode;
  activeTab: NavTab;
  shift: Shift | null;
  dayPreview: DayPreview | null;
  onSelectTab: (tab: NavTab) => void;
  onToggleMode: () => void;
  onLock: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  settings,
  user,
  mode,
  activeTab,
  shift,
  dayPreview,
  onSelectTab,
  onToggleMode,
  onLock,
}) => {
  const tabs: { id: NavTab; label: string; adminOnly?: boolean }[] = [
    { id: 'pos', label: 'Billing' },
    { id: 'returns', label: 'Returns' },
    { id: 'catalog', label: 'Products & Barcodes', adminOnly: true },
    { id: 'inventory', label: 'Inventory', adminOnly: true },
    { id: 'reports', label: 'Day Close & Reports', adminOnly: true },
    { id: 'settings', label: 'Settings', adminOnly: true },
  ];

  const visibleTabs = mode === 'admin' ? tabs : tabs.filter((t) => !t.adminOnly);

  return (
    <header className="topbar">
      <div className="topbar-brand">
        <div>
          <div className="topbar-title">{settings.shop_name}</div>
          <div className="topbar-sub">
            {settings.branch_name} · {user.full_name}
          </div>
        </div>
        <span className="pill offline">Offline PC</span>
        {shift ? (
          <span className="pill">Day #{shift.day_number} · Active</span>
        ) : (
          <span className="pill warn">Day #{dayPreview?.day_number ?? 1} · Ready</span>
        )}
      </div>

      <nav className="nav-tabs">
        {visibleTabs.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`nav-tab ${activeTab === t.id ? 'active' : ''}`}
            onClick={() => onSelectTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <div className="topbar-right">
        <button type="button" className="btn btn-sm" onClick={onToggleMode}>
          {mode === 'simple' ? 'Admin View' : 'Simple Billing'}
        </button>
        <button type="button" className="btn btn-sm" onClick={onLock}>
          Lock
        </button>
      </div>
    </header>
  );
};
