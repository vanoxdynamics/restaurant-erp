import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, colors, fonts, Input, radii, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import {
  ApiError, HardwareRefundMode, HardwareReturn, HardwareSale, hardwareApi, hardwareReturnsApi, hardwareSalesApi, newIdempotencyKey,
  useCreateHardwareReturn,
} from '@repo/api-client';
import { Choice } from '../components/Choice';
import { TopBar } from '../components/TopBar';
import { printHtml } from '../printing/printHtml';
import { useDeviceStore } from '../stores/deviceStore';
import { usePrinterSettings } from '../stores/printerStore';
import { qtyText } from './hardwareCartStore';

const money = (paise: number) => formatPaiseToRupees(paise);
const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');

interface Pick {
  /** The unit the cashier counts the goods back in: the unit sold, or the base unit. */
  unit: string;
  quantity: string;
  restock: boolean;
}

const typedQty = (raw: string) => {
  let v = raw.replace(/[^0-9.]/g, '');
  const dot = v.indexOf('.');
  if (dot >= 0) v = v.slice(0, dot + 1) + v.slice(dot + 1).replace(/\./g, '').slice(0, 3);
  return v.startsWith('.') ? `0${v}` : v;
};

/**
 * Goods back against a paid sale, in any unit (10 m back from a coil). Find the sale by invoice number or phone, choose what
 * comes back, then refund in cash or credit the customer's account. A sale with anything on account is always credited to the
 * account; the server works out the amounts from the original invoice.
 */
export const ReturnsScreen: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const device = useDeviceStore((s) => s.device)!;
  const paperMm = usePrinterSettings((s) => s.paperMm);
  const createReturn = useCreateHardwareReturn();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<HardwareSale[] | null>(null);
  const [sale, setSale] = useState<HardwareSale | null>(null);
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [reason, setReason] = useState('');
  const [mode, setMode] = useState<HardwareRefundMode>('cash');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<HardwareReturn | null>(null);
  const [key, setKey] = useState(newIdempotencyKey);

  const find = async () => {
    const q = query.trim();
    if (!q) return;
    setError(null);
    try {
      // A phone number is ten or more digits; an invoice number has letters and slashes, or is just the counter's tail.
      const digits = q.replace(/\D/g, '');
      const byPhone = /^\+?[\d\s-]+$/.test(q) && digits.length >= 10;
      const page = await hardwareSalesApi.list({ branch_id: device.branchId, status: 'paid', ...(byPhone ? { phone: digits } : { search: q }), limit: 20 });
      const items = page.items;
      setFound(items);
      if (items.length === 1) choose(items[0]);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const choose = (s: HardwareSale) => {
    setSale(s);
    setPicks({});
    setDone(null);
    setMode(s.on_account_paise > 0 ? 'account' : 'cash');
    setKey(newIdempotencyKey());
  };

  const left = (l: HardwareSale['lines'][number]) => Math.round((l.base_quantity - l.returned_base_quantity) * 1000) / 1000;
  const [baseUnits, setBaseUnits] = useState<Record<string, string>>({});
  /** The product's base unit name (metre for a coil line), fetched the first time it is asked for. */
  const pickBase = async (l: HardwareSale['lines'][number]) => {
    let base = baseUnits[l.product_id];
    if (!base) {
      try {
        base = (await hardwareApi.product(l.product_id)).base_unit;
        setBaseUnits((b) => ({ ...b, [l.product_id]: base }));
      } catch (e) {
        setError(errorText(e));
        return;
      }
    }
    setPick(l.id, { unit: base }, base);
  };

  const setPick = (lineId: string, changes: Partial<Pick>, unit: string) =>
    setPicks((p) => ({ ...p, [lineId]: { ...(p[lineId] ?? { unit, quantity: '', restock: true }), ...changes } }));

  const chosen = sale ? sale.lines.filter((l) => Number(picks[l.id]?.quantity) > 0) : [];
  const preview = chosen.reduce((n, l) => {
    const p = picks[l.id];
    const base = Math.min(left(l), p.unit === l.unit ? Number(p.quantity) * l.unit_factor : Number(p.quantity));
    return n + Math.round((l.line_total_paise * base) / l.base_quantity);
  }, 0);

  const submit = async () => {
    if (!sale || !chosen.length) return;
    setError(null);
    try {
      const ret = await createReturn.mutateAsync({
        idempotencyKey: key,
        input: {
          sale_id: sale.id, reason, refund_mode: mode,
          lines: chosen.map((l) => ({
            sale_line_id: l.id, quantity: picks[l.id].quantity, restock: picks[l.id].restock,
            unit: picks[l.id].unit,
          })),
        },
      });
      setDone(ret);
      setKey(newIdempotencyKey());
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <View style={styles.container}>
      <TopBar title="Returns" subtitle={device.branchName} onBack={sale ? () => { setSale(null); setDone(null); } : onBack} />
      {/* Without this, the first tap on Find or Make credit note only takes focus off the text box. */}
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {!sale ? (
          <>
            <View style={styles.searchRow}>
              <TextInput value={query} onChangeText={setQuery} onSubmitEditing={find} placeholder="Invoice number or customer phone"
                placeholderTextColor={colors.textMuted} style={styles.search} autoCapitalize="characters" />
              <Button title="Find" onPress={find} />
            </View>
            {found?.map((s) => (
              <Pressable key={s.id} onPress={() => choose(s)} accessibilityRole="button" style={styles.card}>
                <Text style={[styles.title, { flex: 1 }]}>{s.number}</Text>
                <Text style={styles.meta}>{[s.customer?.name, s.business_date].filter(Boolean).join(' · ')}</Text>
                <Text style={styles.title}>{money(s.total_paise)}</Text>
              </Pressable>
            ))}
            {found && found.length === 0 ? <Text style={styles.meta}>No paid sale found.</Text> : null}
          </>
        ) : done ? (
          <View style={styles.cardCol}>
            <Text style={styles.title}>Credit note {done.number}</Text>
            <Text style={styles.meta}>
              {money(done.total_paise)} {done.refund_mode === 'cash' ? 'to give back in cash' : 'credited to the account'}.
            </Text>
            <View style={styles.searchRow}>
              <Button title="Print" variant="secondary" onPress={() => void hardwareReturnsApi.html(done.id, paperMm).then((h) => printHtml(h, paperMm))} />
              <Button title="Done" onPress={() => { setSale(null); setDone(null); setFound(null); setQuery(''); }} />
            </View>
          </View>
        ) : (
          <View style={{ gap: spacing.md }}>
            <Text style={styles.title}>{sale.number} · {money(sale.total_paise)}{sale.customer ? ` · ${sale.customer.name}` : ''}</Text>
            {sale.lines.map((l) => {
              const p = picks[l.id];
              const unit = p?.unit ?? l.unit;
              return (
                <View key={l.id} style={styles.cardCol}>
                  <Text style={styles.title}>{l.name}{l.size_spec ? ` ${l.size_spec}` : ''}</Text>
                  <Text style={styles.meta}>Sold {qtyText(l.quantity, l.unit)} · {money(l.line_total_paise)} · left to return {left(l)} base units</Text>
                  {l.unit_factor !== 1 ? (
                    <View style={styles.searchRow}>
                      <Choice label={`In ${l.unit}`} selected={unit === l.unit} onPress={() => setPick(l.id, { unit: l.unit }, l.unit)} />
                      <Choice label={`In ${baseUnits[l.product_id] ?? 'base units'}`} selected={unit !== l.unit} onPress={() => void pickBase(l)} />
                    </View>
                  ) : null}
                  <View style={styles.searchRow}>
                    <View style={{ flex: 1 }}>
                      <Input label={`Quantity back (${unit})`} value={p?.quantity ?? ''} keyboardType="decimal-pad" containerStyle={{ marginBottom: 0 }}
                        onChangeText={(v) => setPick(l.id, { quantity: typedQty(v) }, unit)} />
                    </View>
                    <Choice label={p?.restock === false ? 'Damaged' : 'Back on shelf'} selected={p?.restock !== false}
                      onPress={() => setPick(l.id, { restock: !(p?.restock ?? true) }, unit)} />
                  </View>
                </View>
              );
            })}
            <Input label="Reason" value={reason} onChangeText={setReason} placeholder="e.g. Wrong size" />
            <View style={styles.searchRow}>
              <Choice label="Refund in cash" selected={mode === 'cash'} onPress={() => sale.on_account_paise > 0 ? undefined : setMode('cash')} />
              <Choice label="Credit the account" selected={mode === 'account'} onPress={() => setMode('account')} />
            </View>
            {sale.on_account_paise > 0 ? <Text style={styles.meta}>Part of this sale was on account, so the refund goes to the account.</Text> : null}
            <Text style={styles.title}>About {money(preview)} back</Text>
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Button title="Make credit note" onPress={submit} disabled={!chosen.length || reason.trim().length < 3} loading={createReturn.isPending} />
          </View>
        )}
        {!sale && error ? <Text style={styles.error}>{error}</Text> : null}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  body: { padding: spacing.lg, gap: spacing.md, maxWidth: 760, width: '100%', alignSelf: 'center' },
  searchRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, flexWrap: 'wrap' },
  search: {
    flex: 1, ...typography.body, color: colors.text, minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radii.md, borderWidth: 1,
    borderColor: colors.surfaceBorder, backgroundColor: colors.surface,
  },
  card: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.surfaceBorder,
  },
  cardCol: { gap: spacing.sm, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.surfaceBorder },
  title: { ...typography.bodyBold, color: colors.text },
  meta: { ...typography.caption, color: colors.textSecondary },
  error: { ...typography.caption, color: colors.danger, fontFamily: fonts.semibold },
});
