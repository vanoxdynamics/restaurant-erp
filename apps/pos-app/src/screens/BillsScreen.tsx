import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Badge, BadgeProps, Button, colors, Input, radii, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import { Bill, useBills } from '@repo/api-client';
import { QueryState } from '../components/QueryState';
import { TopBar } from '../components/TopBar';
import { useDeviceStore } from '../stores/deviceStore';

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
};

/** What the cashier needs to see at a glance: money given back and payments without an answer come before the plain status. */
export function billBadge(bill: Bill): { label: string; variant: BadgeProps['variant'] } {
  if (bill.payments.some((p) => p.status === 'pending')) return { label: 'Not confirmed', variant: 'danger' };
  if (bill.refunded_paise > 0) return { label: bill.refunded_paise >= bill.paid_paise ? 'Refunded' : 'Part refunded', variant: 'neutral' };
  if (bill.status === 'paid') return { label: 'Paid', variant: 'available' };
  if (bill.status === 'voided') return { label: 'Cancelled', variant: 'danger' };
  return { label: bill.status === 'partially_paid' ? 'Part paid' : 'Not paid', variant: 'warning' };
}

/** A day's bills, paid ones too: open one to print it again, refund it, reverse a card payment or finish one. */
export const BillsScreen: React.FC<{ onBack: () => void; onOpenBill: (orderId: string, title: string) => void }> = ({ onBack, onOpenBill }) => {
  const device = useDeviceStore((s) => s.device)!;
  const [back, setBack] = useState(0);
  const [search, setSearch] = useState('');
  const day = daysAgo(back);
  const query = useBills(device.branchId, isoDay(day));
  const wanted = search.trim().toLowerCase();
  const bills = (query.data ?? []).filter((b) => !wanted || b.bill_number.toLowerCase().includes(wanted));

  return (
    <View style={styles.container}>
      <TopBar title="Bills" subtitle={device.branchName} onBack={onBack} />
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} />}
      >
        <View style={styles.days}>
          <Button title="Earlier" variant="secondary" size="sm" onPress={() => setBack((n) => n + 1)} />
          <Text style={styles.day}>{back === 0 ? 'Today' : back === 1 ? 'Yesterday' : day.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}</Text>
          <Button title="Later" variant="secondary" size="sm" onPress={() => setBack((n) => Math.max(0, n - 1))} disabled={back === 0} />
        </View>
        <Input label="Bill number" value={search} onChangeText={setSearch} placeholder="Any part of it" autoCapitalize="characters" />
        <QueryState query={query} isEmpty={bills.length === 0} emptyText={wanted ? 'No bill with that number on this day.' : 'No bills on this day.'}>
          {bills.map((bill) => {
            const badge = billBadge(bill);
            const row = (
              <>
                <View style={{ flex: 1 }}>
                  <Text style={styles.title}>{bill.bill_number}</Text>
                  <Text style={styles.meta}>{new Date(bill.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
                </View>
                <Badge label={badge.label} variant={badge.variant} size="sm" />
                <Text style={styles.title}>{formatPaiseToRupees(bill.grand_total_paise)}</Text>
              </>
            );
            // A cancelled bill has nothing left to do; its order has moved on to a new bill.
            if (bill.status === 'voided') return <View key={bill.id} style={[styles.row, { opacity: 0.6 }]}>{row}</View>;
            return (
              <Pressable key={bill.id} onPress={() => onOpenBill(bill.order_id, bill.bill_number)} accessibilityRole="button"
                accessibilityLabel={`${bill.bill_number}, ${badge.label}, ${formatPaiseToRupees(bill.grand_total_paise)}`}
                style={({ pressed }) => [styles.row, pressed ? { backgroundColor: colors.surfaceLight } : null]}>
                {row}
              </Pressable>
            );
          })}
        </QueryState>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  scroll: { padding: spacing.lg, gap: spacing.sm, maxWidth: 640, width: '100%', alignSelf: 'center' },
  days: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  day: { ...typography.bodyBold, color: colors.text },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radii.lg,
    borderWidth: 1, borderColor: colors.surfaceBorder, backgroundColor: colors.surface,
  },
  title: { ...typography.bodyBold, color: colors.text },
  meta: { ...typography.caption, color: colors.textSecondary },
});
