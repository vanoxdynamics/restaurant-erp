import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, radii, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import { useHardwareDayReport } from '@repo/api-client';
import { QueryState } from '../components/QueryState';
import { TopBar } from '../components/TopBar';
import { Row } from '../retailkit/PayPanel';
import { useDeviceStore } from '../stores/deviceStore';
import { qtyText } from './hardwareCartStore';

const money = (paise: number) => formatPaiseToRupees(paise);
const mode = (m: string) => m.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** Today's report for managers: sales and tax, payments, account charges and receipts, returns, net cash and top products. */
export const DayScreen: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const device = useDeviceStore((s) => s.device)!;
  const report = useHardwareDayReport({ branch_id: device.branchId });
  const r = report.data;
  return (
    <View style={styles.container}>
      <TopBar title="Today" subtitle={r?.date ?? device.branchName} onBack={onBack} />
      <QueryState query={report} isEmpty={!r}>
        {r ? (
          <ScrollView contentContainerStyle={styles.body}>
            <View style={styles.card}>
              <Text style={styles.section}>Sales ({r.sales.count})</Text>
              <Row label="Subtotal" value={money(r.sales.subtotal_paise)} />
              {r.sales.discount_paise ? <Row label="Discounts" value={`−${money(r.sales.discount_paise)}`} /> : null}
              <Row label="Taxable value" value={money(r.sales.taxable_paise)} />
              <Row label="CGST" value={money(r.sales.cgst_paise)} />
              <Row label="SGST" value={money(r.sales.sgst_paise)} />
              {r.sales.igst_paise ? <Row label="IGST" value={money(r.sales.igst_paise)} /> : null}
              <Row label="Total" value={money(r.sales.total_paise)} strong />
            </View>
            <View style={styles.card}>
              <Text style={styles.section}>Money</Text>
              {r.payments.map((p) => <Row key={p.mode} label={`${mode(p.mode)} (${p.count})`} value={money(p.amount_paise)} />)}
              <Row label="Charged to accounts" value={money(r.charged_to_account_paise)} />
              {r.received_on_accounts.map((p) => <Row key={`r-${p.mode}`} label={`Received on accounts, ${mode(p.mode)} (${p.count})`} value={money(p.amount_paise)} />)}
              {r.returns.count ? <Row label={`Returns (${r.returns.count}), cash`} value={`−${money(r.returns.cash_paise)}`} /> : null}
              {r.returns.account_paise ? <Row label="Returns credited to accounts" value={money(r.returns.account_paise)} /> : null}
              <Row label="Net cash" value={money(r.net_cash_paise)} strong />
            </View>
            {r.tax_by_rate.length ? (
              <View style={styles.card}>
                <Text style={styles.section}>Tax by rate</Text>
                {r.tax_by_rate.map((t) => <Row key={t.rate} label={`${t.rate}% on ${money(t.taxable_paise)}`} value={money(t.tax_paise)} />)}
              </View>
            ) : null}
            <View style={styles.card}>
              <Text style={styles.section}>Top products</Text>
              {r.top_products.map((p, i) => (
                <Row key={i} label={`${p.name}${p.size_spec ? ` ${p.size_spec}` : ''} · ${qtyText(p.quantity, p.base_unit ?? '')}`} value={money(p.value_paise)} />
              ))}
              {r.top_products.length === 0 ? <Text style={styles.meta}>No sales yet today.</Text> : null}
              <Text style={styles.meta}>{r.estimates_created} {r.estimates_created === 1 ? 'estimate' : 'estimates'} made today.</Text>
            </View>
          </ScrollView>
        ) : null}
      </QueryState>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  body: { padding: spacing.lg, gap: spacing.md, maxWidth: 720, width: '100%', alignSelf: 'center' },
  card: { gap: spacing.xs, padding: spacing.lg, borderRadius: radii.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.surfaceBorder },
  section: { ...typography.bodyBold, color: colors.text, marginBottom: spacing.xs },
  meta: { ...typography.caption, color: colors.textSecondary },
});
