import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Badge, Button, colors, fonts, Modal, radii, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import {
  ApiError, Customer, HardwareEstimate, HardwareEstimateStatus, hardwareApi, hardwareEstimatesApi, newIdempotencyKey, toPaise,
  useCancelHardwareEstimate, useConvertHardwareEstimate, useHardwareEstimates,
} from '@repo/api-client';
import { Choice } from '../components/Choice';
import { QueryState } from '../components/QueryState';
import { TopBar } from '../components/TopBar';
import { printHtml } from '../printing/printHtml';
import { useDeviceStore } from '../stores/deviceStore';
import { usePrinterSettings } from '../stores/printerStore';
import { HardwareCartLine, lineKey, qtyText, useHardwareCartStore } from './hardwareCartStore';

const money = (paise: number) => formatPaiseToRupees(paise);

export interface EstimatesScreenProps {
  onBack: () => void;
  /** An estimate was loaded into the cart to edit. */
  onEdit: () => void;
  /** An estimate became a sale: take it to payment. */
  onSale: (saleId: string) => void;
}

const STATUS_BADGE = { open: 'warning', converted: 'available', cancelled: 'neutral' } as const;

/** Quotations: find one, print it, edit it in the cart, turn it into a sale at its own prices, or cancel it. */
export const EstimatesScreen: React.FC<EstimatesScreenProps> = ({ onBack, onEdit, onSale }) => {
  const device = useDeviceStore((s) => s.device)!;
  const paperMm = usePrinterSettings((s) => s.paperMm);
  const [status, setStatus] = useState<HardwareEstimateStatus>('open');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState<HardwareEstimate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const convert = useConvertHardwareEstimate();
  const cancel = useCancelHardwareEstimate();

  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);
  const list = useHardwareEstimates({ branch_id: device.branchId, status, search: term || undefined });

  const act = async (work: () => Promise<unknown>) => {
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  /** Loads the estimate into the cart at today's prices; saving it updates the same estimate. */
  const edit = (est: HardwareEstimate) => act(async () => {
    const tier = est.price_tier;
    const lines: HardwareCartLine[] = [];
    for (const l of est.lines) {
      const product = await hardwareApi.product(l.product_id, device.branchId);
      const o = product.options.find((x) => x.unit === l.unit) ?? product.options[0];
      const list = toPaise(String(tier === 'wholesale' ? o.wholesale_price : o.retail_price));
      const floor = tier === 'wholesale' ? o.wholesale_floor : o.retail_floor;
      lines.push({
        key: lineKey(l.product_id, o.unit), product_id: l.product_id, name: l.name, size_spec: l.size_spec, unit: o.unit, factor: o.factor,
        base_unit: product.base_unit, allow_fraction: product.allow_fraction, quantity: String(l.quantity), list_price_paise: list,
        price_paise: list, line_discount_paise: l.line_discount_paise, floor_paise: floor === undefined ? undefined : toPaise(String(floor)), on_hand: product.on_hand,
      });
    }
    const customer: Customer | null = est.customer
      ? { id: est.customer.id, name: est.customer.name, phone: est.customer.phone, gstin: est.customer.gstin, is_active: true, visits: 0, total_spent_paise: 0, created_at: '' }
      : null;
    const lineDiscounts = est.lines.reduce((n, l) => n + l.line_discount_paise, 0);
    useHardwareCartStore.getState().loadEstimate(
      { id: est.id, number: est.number, party_name: est.party_name, party_phone: est.party_phone }, lines, customer, tier,
      { billPaise: Math.max(0, est.discount_paise - lineDiscounts), reason: est.discount_reason ?? '' });
    setOpen(null);
    onEdit();
  });

  const toSale = (est: HardwareEstimate) => act(async () => {
    const sale = await convert.mutateAsync({ id: est.id, clientSaleId: newIdempotencyKey() });
    setOpen(null);
    onSale(sale.id);
  });

  const items = list.data?.items ?? [];

  return (
    <View style={styles.container}>
      <TopBar title="Estimates" subtitle={device.branchName} onBack={onBack} />
      <View style={styles.body}>
        <TextInput value={search} onChangeText={setSearch} placeholder="Search number, name or phone" placeholderTextColor={colors.textMuted}
          style={styles.search} accessibilityLabel="Search estimates" />
        <View style={styles.chips}>
          {(['open', 'converted', 'cancelled'] as const).map((s) => (
            <Choice key={s} label={s[0].toUpperCase() + s.slice(1)} selected={status === s} onPress={() => setStatus(s)} />
          ))}
        </View>
        <QueryState query={list} isEmpty={items.length === 0} emptyText="No estimates here.">
          <ScrollView contentContainerStyle={{ gap: spacing.sm, paddingBottom: spacing.xl }}>
            {items.map((est) => (
              <Pressable key={est.id} onPress={() => { setError(null); setOpen(est); }} accessibilityRole="button" style={styles.card}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.title}>{est.number}</Text>
                  <Text style={styles.meta}>
                    {[est.customer?.name ?? est.party_name, est.customer?.phone ?? est.party_phone, `valid until ${est.valid_until}`].filter(Boolean).join(' · ')}
                  </Text>
                </View>
                <View style={{ alignItems: 'flex-end', gap: 4 }}>
                  <Text style={styles.title}>{money(est.total_paise)}</Text>
                  <Badge label={est.status} variant={STATUS_BADGE[est.status]} />
                </View>
              </Pressable>
            ))}
          </ScrollView>
        </QueryState>
      </View>

      <Modal visible={!!open} onClose={() => setOpen(null)} title={open?.number ?? ''}
        subtitle={open ? `${open.customer?.name ?? open.party_name ?? 'No name'} · ${money(open.total_paise)} · ${open.price_tier}` : undefined}
        footer={open ? (
          <View style={styles.actions}>
            <Button title="Print" variant="secondary" onPress={() => act(async () => printHtml(await hardwareEstimatesApi.html(open.id, paperMm), paperMm))} />
            <Button title="A4" variant="secondary" onPress={() => act(async () => printHtml(await hardwareEstimatesApi.a4(open.id)))} />
            {open.status === 'open' ? (
              <>
                <Button title="Edit" variant="secondary" onPress={() => edit(open)} />
                <Button title="Cancel estimate" variant="danger" onPress={() => act(async () => { await cancel.mutateAsync(open.id); setOpen(null); })} />
                <Button title="Make sale" onPress={() => toSale(open)} loading={busy} />
              </>
            ) : null}
            {open.status === 'converted' && open.converted_sale_id ? <Button title="Open sale" onPress={() => onSale(open.converted_sale_id!)} /> : null}
          </View>
        ) : null}
      >
        {open?.lines.map((l) => (
          <View key={l.id} style={styles.line}>
            <Text style={styles.meta} numberOfLines={2}>{qtyText(l.quantity, l.unit)} × {l.name}{l.size_spec ? ` ${l.size_spec}` : ''} @ {money(l.unit_price_paise)}</Text>
            <Text style={styles.meta}>{money(l.line_total_paise)}</Text>
          </View>
        ))}
        {open?.status === 'open' ? <Text style={styles.hint}>"Make sale" bills at the quoted prices. "Edit" loads it into the cart at today's prices, with its discounts.</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  body: { flex: 1, padding: spacing.lg, gap: spacing.md, maxWidth: 860, width: '100%', alignSelf: 'center' },
  search: {
    ...typography.body, color: colors.text, minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radii.md, borderWidth: 1,
    borderColor: colors.surfaceBorder, backgroundColor: colors.surface,
  },
  chips: { flexDirection: 'row', gap: spacing.sm },
  card: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radii.lg, backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.surfaceBorder,
  },
  title: { ...typography.bodyBold, color: colors.text },
  meta: { ...typography.caption, color: colors.textSecondary, flexShrink: 1 },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md, paddingVertical: 4 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, justifyContent: 'flex-end' },
  hint: { ...typography.caption, color: colors.textMuted, marginTop: spacing.sm },
  error: { ...typography.caption, color: colors.danger, fontFamily: fonts.semibold, marginTop: spacing.sm },
});
