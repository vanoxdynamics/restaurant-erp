import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, Card, colors, Input, spacing, typography, fontFace } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import { useHardwareDayReport, useHardwareOutstanding, useHardwareSalesByProduct } from '@repo/api-client';
import { QueryState } from '../../components/QueryState';
import { useAuthStore } from '../../stores/authStore';
import { BOTTOM_BAR_CLEARANCE } from '../../layout';

const money = (paise: number) => formatPaiseToRupees(paise);
const mode = (m: string) => m.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const isoDate = (d: Date) => d.toLocaleDateString('en-CA');
const shift = (iso: string, days: number) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return isoDate(d);
};
const qty = (n: number, unit?: string) => `${n.toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit ?? ''}`;

const Line: React.FC<{ label: string; value: string; strong?: boolean }> = ({ label, value, strong }) => (
  <View style={styles.line}>
    <Text style={strong ? styles.strong : styles.label}>{label}</Text>
    <Text style={strong ? styles.strong : styles.value}>{value}</Text>
  </View>
);

/** The hardware day report: sales and GST, payments, account charges and receipts, returns, net cash and top products. */
export const DayReport: React.FC = () => {
  const branchId = useAuthStore((s) => s.activeBranchId) ?? undefined;
  const [date, setDate] = useState(isoDate(new Date()));
  const query = useHardwareDayReport({ date, branch_id: branchId }, !!branchId);
  const r = query.data;
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.dateRow}>
        <Button title="‹" variant="secondary" size="sm" onPress={() => setDate(shift(date, -1))} accessibilityLabel="Previous day" />
        <Text style={styles.strong}>{date}</Text>
        <Button title="›" variant="secondary" size="sm" onPress={() => setDate(shift(date, 1))} accessibilityLabel="Next day" />
      </View>
      <QueryState query={query} isEmpty={!r}>
        {r ? (
          <>
            <Card style={styles.card}>
              <Text style={styles.title}>Sales ({r.sales.count})</Text>
              <Line label="Subtotal" value={money(r.sales.subtotal_paise)} />
              <Line label="Discounts" value={`−${money(r.sales.discount_paise)}`} />
              <Line label="Taxable value" value={money(r.sales.taxable_paise)} />
              <Line label="CGST" value={money(r.sales.cgst_paise)} />
              <Line label="SGST" value={money(r.sales.sgst_paise)} />
              <Line label="IGST" value={money(r.sales.igst_paise)} />
              <Line label="Round off" value={money(r.sales.round_off_paise)} />
              <Line label="Total invoiced" value={money(r.sales.total_paise)} strong />
            </Card>
            <Card style={styles.card}>
              <Text style={styles.title}>Tax by rate</Text>
              {r.tax_by_rate.map((t) => <Line key={t.rate} label={`${t.rate}% on ${money(t.taxable_paise)}`} value={money(t.tax_paise)} />)}
            </Card>
            <Card style={styles.card}>
              <Text style={styles.title}>Money</Text>
              {r.payments.map((p) => <Line key={p.mode} label={`${mode(p.mode)} (${p.count})`} value={money(p.amount_paise)} />)}
              <Line label="Charged to accounts" value={money(r.charged_to_account_paise)} />
              {r.received_on_accounts.map((p) => <Line key={`r${p.mode}`} label={`Received on accounts: ${mode(p.mode)} (${p.count})`} value={money(p.amount_paise)} />)}
              <Line label={`Returns (${r.returns.count}) in cash`} value={`−${money(r.returns.cash_paise)}`} />
              <Line label="Returns credited to accounts" value={money(r.returns.account_paise)} />
              <Line label="Net cash" value={money(r.net_cash_paise)} strong />
            </Card>
            <Card style={styles.card}>
              <Text style={styles.title}>Top products</Text>
              {r.top_products.map((p, i) => <Line key={i} label={`${p.name}${p.size_spec ? ` ${p.size_spec}` : ''} · ${qty(p.quantity, p.base_unit)}`} value={money(p.value_paise)} />)}
              <Text style={styles.label}>{r.estimates_created} {r.estimates_created === 1 ? 'estimate' : 'estimates'} made this day.</Text>
            </Card>
          </>
        ) : null}
      </QueryState>
    </ScrollView>
  );
};

/** Quantity (base unit, net of returns) and value by product over a date range. */
export const ProductSales: React.FC = () => {
  const branchId = useAuthStore((s) => s.activeBranchId) ?? undefined;
  const today = isoDate(new Date());
  const [from, setFrom] = useState(shift(today, -29));
  const [to, setTo] = useState(today);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to);
  const query = useHardwareSalesByProduct({ from, to, branch_id: branchId }, !!branchId && valid);
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.dateRow}>
        <View style={{ flex: 1 }}><Input label="From (yyyy-mm-dd)" value={from} onChangeText={setFrom} /></View>
        <View style={{ flex: 1 }}><Input label="To" value={to} onChangeText={setTo} /></View>
      </View>
      <QueryState query={query} isEmpty={!query.data?.products.length} emptyText="No sales in this range.">
        <Card style={styles.card}>
          <Line label="Total" value={money(query.data?.value_paise ?? 0)} strong />
          {query.data?.products.map((p, i) => <Line key={i} label={`${p.name}${p.size_spec ? ` ${p.size_spec}` : ''} · ${qty(p.quantity, p.base_unit)}`} value={money(p.value_paise)} />)}
        </Card>
      </QueryState>
    </ScrollView>
  );
};

/** Balances owed, largest first, with the days since each customer last paid. */
export const Outstanding: React.FC = () => {
  const query = useHardwareOutstanding();
  const d = query.data;
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <QueryState query={query} isEmpty={!d?.accounts.length} emptyText="Nobody owes anything.">
        <Card style={styles.card}>
          <Line label="Total owed" value={money(d?.total_paise ?? 0)} strong />
          {d?.accounts.map((a) => (
            <Line key={a.customer.id}
              label={`${a.customer.name}${a.customer.phone ? ` · ${a.customer.phone}` : ''} · ${a.days_since_receipt === undefined ? 'never paid' : `${a.days_since_receipt} days since paid`}`}
              value={money(a.balance_paise)} />
          ))}
        </Card>
      </QueryState>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 820, width: '100%', alignSelf: 'center', paddingBottom: BOTTOM_BAR_CLEARANCE },
  dateRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  card: { gap: spacing.xs },
  title: { ...typography.bodyBold, color: colors.text, marginBottom: spacing.xs },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md, paddingVertical: 2 },
  label: { ...typography.caption, color: colors.textSecondary, flexShrink: 1 },
  value: { ...typography.caption, color: colors.text },
  strong: { ...typography.bodyBold, color: colors.text, ...fontFace.semibold },
});
