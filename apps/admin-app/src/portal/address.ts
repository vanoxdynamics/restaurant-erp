/**
 * The web portal's page addresses, kept after the # so any static host serves them without rewrite rules:
 * `#/insights/payments` opens Payments, and the browser's back button, reload and bookmarks all work.
 */

export type ScreenKey =
  | 'LivePulse'
  | 'Insights'
  | 'FloorObserver'
  | 'Tables'
  | 'MenuBuilder'
  | 'VoidApprovals'
  | 'StaffPINs'
  | 'Settings'
  | 'Profile';

export type InsightsKey = 'overview' | 'reports' | 'customers' | 'accounts' | 'outstanding' | 'payments';
export type CatalogKey = 'items' | 'stock' | 'labels';

export interface Place {
  screen: ScreenKey;
  /** Which half of Insights is open; only with `screen: 'Insights'`. */
  insights?: InsightsKey;
  /** Items, stock or labels; only with `screen: 'MenuBuilder'`. */
  catalog?: CatalogKey;
}

const SCREENS: Record<ScreenKey, string> = {
  LivePulse: 'today',
  Insights: 'insights',
  FloorObserver: 'floor',
  Tables: 'tables',
  MenuBuilder: 'catalog',
  VoidApprovals: 'approvals',
  StaffPINs: 'staff',
  Settings: 'settings',
  Profile: 'profile',
};
const INSIGHTS: InsightsKey[] = ['overview', 'reports', 'customers', 'accounts', 'outstanding', 'payments'];
const CATALOG: CatalogKey[] = ['items', 'stock', 'labels'];

export function toHash(place: Place): string {
  const sub = place.screen === 'Insights' ? place.insights : place.screen === 'MenuBuilder' ? place.catalog : undefined;
  return `#/${SCREENS[place.screen]}${sub ? `/${sub}` : ''}`;
}

/** The page an address names, or null for one this app does not have. */
export function fromHash(hash: string): Place | null {
  const [name, sub] = hash.replace(/^#\/?/, '').split('/');
  const screen = (Object.keys(SCREENS) as ScreenKey[]).find((key) => SCREENS[key] === name);
  if (!screen) return null;
  if (screen === 'Insights') return { screen, insights: INSIGHTS.find((key) => key === sub) ?? 'reports' };
  if (screen === 'MenuBuilder') return { screen, catalog: CATALOG.find((key) => key === sub) ?? 'items' };
  return { screen };
}
