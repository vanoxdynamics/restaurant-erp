import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radii, spacing, fontFace } from '@repo/shared-ui';
import { useEntitlements } from '@repo/api-client';
import { DayReport as ApparelDayReport, ProductSales as ApparelProductSales } from './apparel/ReportsScreen';
import { AccountsScreen as HardwareAccountsScreen } from './hardware/AccountsScreen';
import { DayReport as HardwareDayReport, Outstanding as HardwareOutstanding, ProductSales as HardwareProductSales } from './hardware/ReportsScreen';
import { InsightsScreen } from './InsightsScreen';
import { ZReportsScreen } from './ZReports';
import { CustomersScreen } from './CustomersScreen';
import { PaymentsScreen } from './PaymentsScreen';

export type InsightsView = 'overview' | 'reports' | 'customers' | 'accounts' | 'outstanding' | 'payments';

/** Insights: the end-of-day reports (Daily reports), the business over time (Trends), card machine payments (Payments) and who buys (Customers), one switch apart. */
export const InsightsHub: React.FC<{
  view: InsightsView;
  onChangeView: (view: InsightsView) => void;
  /** The web portal's side menu lists each view, so it needs no switch here. */
  hideSwitch?: boolean;
}> = ({ view, onChangeView, hideSwitch = false }) => {
  // A dress shop's reports come from its own module: the day report replaces the Z-report, and sales by product and size over a
  // date range replace the trends, which read restaurant orders and bills.
  // A hardware shop's the same way, plus its customer accounts (khata) and what is owed.
  const category = useEntitlements().data?.category;
  const apparel = category === 'apparel';
  const hardware = category === 'hardware';
  const shopReports = apparel || hardware;
  return (
  <View style={styles.container}>
    {hideSwitch ? null : <View style={styles.segmentWrapper}>
      <View style={styles.segmented} accessibilityRole="tablist">
        {([
          ['reports', 'Daily reports'],
          ['overview', shopReports ? 'Sales by product' : 'Trends'],
          ...(hardware ? ([['accounts', 'Accounts'], ['outstanding', 'Outstanding']] as const) : []),
          ['payments', 'Payments'],
          ['customers', 'Customers'],
        ] as const).map(([key, label]) => (
          <Pressable
            key={key}
            onPress={() => onChangeView(key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: view === key }}
            style={[styles.segment, view === key ? styles.segmentActive : null]}
          >
            <Text style={[styles.segmentText, view === key ? styles.segmentTextActive : null]}>{label}</Text>
          </Pressable>
        ))}
      </View>
    </View>}
    <View style={{ flex: 1 }}>{view === 'overview'
      ? (apparel ? <ApparelProductSales /> : hardware ? <HardwareProductSales /> : <InsightsScreen />)
      : view === 'reports' ? (apparel ? <ApparelDayReport /> : hardware ? <HardwareDayReport /> : <ZReportsScreen />)
      : view === 'accounts' && hardware ? <HardwareAccountsScreen />
      : view === 'outstanding' && hardware ? <HardwareOutstanding />
      : view === 'payments' ? <PaymentsScreen />
      : <CustomersScreen />}</View>
  </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  segmentWrapper: { paddingHorizontal: spacing.xl, paddingTop: spacing.md },
  segmented: { flexDirection: 'row', backgroundColor: colors.surfaceLight, borderRadius: radii.md, padding: 3 },
  segment: { flex: 1, minHeight: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radii.sm },
  segmentActive: { backgroundColor: colors.surface },
  segmentText: { fontSize: 13, ...fontFace.medium, color: colors.textSecondary },
  segmentTextActive: { color: colors.text, ...fontFace.semibold },
});
