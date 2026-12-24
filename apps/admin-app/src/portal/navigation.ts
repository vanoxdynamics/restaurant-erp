import { catalogLabel, staffLabel } from '@repo/shared-utils';
import type { IconName } from '../components/Icon';
import type { Place } from './address';

export interface NavItem {
  label: string;
  icon: IconName;
  place: Place;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

export interface BusinessShape {
  category?: string | null;
  hasTables: boolean;
  hasKitchenScreen: boolean;
  hasStock: boolean;
}

/** The portal's menu: every page one click away, and only the pages this kind of business has. */
export function navigationFor({ category, hasTables, hasKitchenScreen, hasStock }: BusinessShape): NavGroup[] {
  const apparel = category === 'apparel';
  const hardware = category === 'hardware';
  const shopReports = apparel || hardware;
  const catalog = shopReports ? 'Products' : catalogLabel(category);
  return [
    {
      title: 'Overview',
      items: [
        { label: 'Today', icon: 'home', place: { screen: 'LivePulse' } },
        ...(hasTables ? [{ label: 'Live floor', icon: 'activity', place: { screen: 'FloorObserver' } } as NavItem] : []),
        ...(hasKitchenScreen ? [{ label: 'Approvals', icon: 'check-circle', place: { screen: 'VoidApprovals' } } as NavItem] : []),
      ],
    },
    {
      title: 'Reports',
      items: [
        { label: 'Daily reports', icon: 'file-text', place: { screen: 'Insights', insights: 'reports' } },
        { label: shopReports ? 'Sales by product' : 'Trends', icon: 'trending-up', place: { screen: 'Insights', insights: 'overview' } },
        { label: 'Payments', icon: 'credit-card', place: { screen: 'Insights', insights: 'payments' } },
        { label: 'Customers', icon: 'user', place: { screen: 'Insights', insights: 'customers' } },
        ...(hardware
          ? ([
              { label: 'Accounts', icon: 'book', place: { screen: 'Insights', insights: 'accounts' } },
              { label: 'Outstanding', icon: 'clock', place: { screen: 'Insights', insights: 'outstanding' } },
            ] as NavItem[])
          : []),
      ],
    },
    {
      title: 'Set up',
      items: [
        { label: catalog, icon: 'book-open', place: { screen: 'MenuBuilder', catalog: 'items' } },
        ...(hasStock ? [{ label: 'Stock', icon: 'package', place: { screen: 'MenuBuilder', catalog: 'stock' } } as NavItem] : []),
        ...(apparel ? [{ label: 'Labels', icon: 'tag', place: { screen: 'MenuBuilder', catalog: 'labels' } } as NavItem] : []),
        ...(hasTables ? [{ label: 'Tables', icon: 'grid', place: { screen: 'Tables' } } as NavItem] : []),
        { label: staffLabel(category), icon: 'users', place: { screen: 'StaffPINs' } },
        { label: 'Settings', icon: 'settings', place: { screen: 'Settings' } },
      ],
    },
  ];
}
