import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Card, colors, Input, Modal, spacing, Switch, typography } from '@repo/shared-ui';
import { ApiError, apiClient, toPaise, type Device, type OfflineSaleRecord, type OfflineSettings } from '@repo/api-client';
import { formatPaiseToRupees } from '@repo/shared-utils';
import { QueryState } from './QueryState';

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
const when = (iso?: string) =>
  iso ? new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never';

/** What to do about each thing the server noticed, in the owner's words. */
const ISSUES: Record<string, string> = {
  bill_number_taken: 'Another bill already has this number, so this sale is not in your reports. Enter it again as a new sale.',
  wrong_series: 'The bill number is not from this till’s own series, so this sale is not in your reports. Enter it again as a new sale.',
  item_missing: 'An item on it no longer exists, so this sale is not in your reports. Enter it again as a new sale.',
  payments_differ: 'The payment does not add up to the bill, so this sale is not in your reports. Check with the cashier.',
  billed_online: 'The same sale was also billed online. Only the online bill counts; check that the customer paid once.',
  not_stored: 'It could not be saved as a bill, so it is not in your reports. Enter it again as a new sale.',
  amounts_differ: 'Our own GST working gives another amount. The printed bill was kept.',
  price_changed: 'Sold at a price or GST rate you have changed since.',
  outside_permission: 'Sold when this till was not allowed to bill offline.',
  after_closing: 'Its cash came in after that day was closed, so it is missing from that day’s cash count.',
  clock_wrong: 'The till’s clock was wrong, so the time on the bill may be too.',
  cashier_unknown: 'The cashier could not be recognised.',
};

const Limits: React.FC<{ settings: OfflineSettings; onSave: (changes: Partial<OfflineSettings>) => void; saving: boolean }> = ({ settings, onSave, saving }) => {
  const [hours, setHours] = useState('');
  const [sales, setSales] = useState('');
  const [cash, setCash] = useState('');
  useEffect(() => {
    setHours(String(settings.offline_max_hours));
    setSales(String(settings.offline_max_sales));
    setCash(String(settings.offline_max_cash_paise / 100));
  }, [settings]);
  const next = { offline_max_hours: Number(hours), offline_max_sales: Number(sales), offline_max_cash_paise: toPaise(cash || '0') };
  const valid = [next.offline_max_hours, next.offline_max_sales].every((n) => Number.isInteger(n) && n > 0) && next.offline_max_cash_paise > 0;
  const changed = (Object.keys(next) as (keyof typeof next)[]).some((key) => next[key] !== settings[key]);
  return (
    <View style={styles.stack}>
      <Text style={styles.sub}>A till stops billing when it reaches any of these before the internet is back.</Text>
      <View style={styles.limits}>
        <Input label="Hours offline" value={hours} onChangeText={setHours} keyboardType="number-pad" containerStyle={styles.limit} />
        <Input label="Unsent sales" value={sales} onChangeText={setSales} keyboardType="number-pad" containerStyle={styles.limit} />
        <Input label="Unsent cash (₹)" value={cash} onChangeText={setCash} keyboardType="decimal-pad" containerStyle={styles.limit} />
      </View>
      {changed ? <Button title="Save limits" size="sm" onPress={() => onSave(next)} loading={saving} disabled={!valid} style={{ alignSelf: 'flex-start' }} /> : null}
    </View>
  );
};

/** Offline billing for a shop: the owner's switch and limits, which tills may do it, and offline sales that need a look. */
export const OfflineBillingCard: React.FC<{ branchId: string; isOwner: boolean }> = ({ branchId, isOwner }) => {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ['offlineSettings'], queryFn: () => apiClient.getOfflineSettings() });
  const devices = useQuery({ queryKey: ['devices', branchId], queryFn: () => apiClient.listDevices(branchId) });
  const review = useQuery({ queryKey: ['offlineSales', branchId], queryFn: () => apiClient.listOfflineSales(branchId, true), refetchInterval: 60000 });
  const [error, setError] = useState<string | null>(null);
  const [cutOff, setCutOff] = useState<Device | null>(null);
  const [settling, setSettling] = useState<OfflineSaleRecord | null>(null);
  const [note, setNote] = useState('');

  const act = { onError: (e: unknown) => setError(errorText(e)), onMutate: () => setError(null) };
  const update = useMutation({
    mutationFn: (changes: Partial<OfflineSettings>) => apiClient.updateOfflineSettings(changes),
    onSuccess: (saved) => queryClient.setQueryData(['offlineSettings'], saved),
    ...act,
  });
  const refreshDevices = () => queryClient.invalidateQueries({ queryKey: ['devices', branchId] });
  const toggle = useMutation({
    mutationFn: (d: Device) => apiClient.updateDevice(d.id, { offline_enabled: !d.offline_enabled }),
    onSuccess: refreshDevices,
    ...act,
  });
  const revoke = useMutation({
    mutationFn: (d: Device) => apiClient.revokeDevice(d.id),
    onSuccess: () => {
      setCutOff(null);
      void refreshDevices();
    },
    ...act,
  });
  const resolve = useMutation({
    mutationFn: ({ id, text }: { id: string; text: string }) => apiClient.resolveOfflineSale(id, text),
    onSuccess: () => {
      setSettling(null);
      void queryClient.invalidateQueries({ queryKey: ['offlineSales', branchId] });
    },
    ...act,
  });

  const on = !!settings.data?.offline_allowed;
  const sales = review.data ?? [];
  const deviceName = (d: Device) => d.name || (d.series_letter ? `Till ${d.series_letter}` : `Device ${d.device_id.slice(-6)}`);

  return (
    <Card style={styles.card}>
      <QueryState query={settings}>
        {settings.data ? (
          <>
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>Bill without internet</Text>
                <Text style={styles.sub}>
                  Tills you choose below keep billing in a browser when the internet is down: cash, UPI QR and card machine slips. The sales are
                  sent by themselves when it is back.
                </Text>
              </View>
              <Switch
                value={on}
                onValueChange={(value) => update.mutate({ offline_allowed: value })}
                disabled={!isOwner || update.isPending}
                accessibilityLabel="Bill without internet"
              />
            </View>
            {!isOwner ? <Text style={styles.sub}>Only the owner can change this and the limits.</Text> : null}
            {on && isOwner ? <Limits settings={settings.data} onSave={(changes) => update.mutate(changes)} saving={update.isPending} /> : null}
          </>
        ) : null}
      </QueryState>
      {error && !settling && !cutOff ? <Text style={styles.error}>{error}</Text> : null}

      {on ? (
        <View style={styles.section}>
          <Text style={styles.label}>Tills and devices</Text>
          <QueryState query={devices} isEmpty={!devices.data?.length} emptyText="No device is linked yet. Link one under Staff.">
            {(devices.data ?? []).map((d) => (
              <View key={d.id} style={styles.item}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.label}>{deviceName(d)}</Text>
                  <Text style={styles.sub}>
                    Linked {when(d.created_at)} · last seen {when(d.last_seen_at)}
                  </Text>
                </View>
                <Button title="Cut off" variant="ghost" size="sm" onPress={() => { setError(null); setCutOff(d); }} textStyle={{ color: colors.danger }} accessibilityLabel={`Cut off ${deviceName(d)}`} />
                <Switch
                  value={d.offline_enabled}
                  onValueChange={() => toggle.mutate(d)}
                  disabled={toggle.isPending}
                  accessibilityLabel={`${deviceName(d)} may bill without internet`}
                />
              </View>
            ))}
          </QueryState>
        </View>
      ) : null}

      {sales.length ? (
        <View style={styles.section}>
          <Text style={styles.label}>Offline sales to check ({sales.length})</Text>
          {sales.map((s) => (
            <View key={s.id} style={styles.item}>
              <View style={{ flex: 1, gap: 2 }}>
                <View style={styles.title}>
                  <Text style={styles.label}>{s.bill_number}</Text>
                  {s.status === 'review' ? <Badge label="Not in reports" variant="danger" /> : null}
                </View>
                <Text style={styles.sub}>
                  {when(s.sold_at)} · {formatPaiseToRupees(s.grand_total_paise)} · {s.payments.map((p) => p.payment_mode.toUpperCase()).join(', ')}
                </Text>
                {s.issues.map((issue) => (
                  <Text key={issue} style={styles.issue}>{ISSUES[issue] ?? issue}</Text>
                ))}
              </View>
              <Button title="Done" variant="secondary" size="sm" onPress={() => { setError(null); setNote(''); setSettling(s); }} accessibilityLabel={`Mark ${s.bill_number} as dealt with`} />
            </View>
          ))}
        </View>
      ) : null}

      <Modal
        visible={!!settling}
        onClose={() => setSettling(null)}
        title={settling?.bill_number ?? ''}
        subtitle="The sale itself does not change. Your note is kept with it."
        footer={<Button title="Mark as dealt with" onPress={() => settling && resolve.mutate({ id: settling.id, text: note.trim() })} loading={resolve.isPending} disabled={note.trim().length < 3} />}
      >
        <View style={styles.stack}>
          {settling?.lines.map((l, i) => (
            <Text key={i} style={styles.sub}>
              {l.quantity} {l.unit === 'pcs' ? '×' : l.unit} {l.name}{l.variant_name ? ` (${l.variant_name})` : ''} · {formatPaiseToRupees(l.line_total_paise)}
            </Text>
          ))}
          <Input label="What did you do about it?" value={note} onChangeText={setNote} placeholder="Checked with Asha, entered again as a new sale" />
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>
      </Modal>

      <Modal
        visible={!!cutOff}
        onClose={() => setCutOff(null)}
        centered
        title={`Cut off ${cutOff ? deviceName(cutOff) : ''}?`}
        footer={<Button title="Cut off" variant="danger" onPress={() => cutOff && revoke.mutate(cutOff)} loading={revoke.isPending} />}
      >
        <View style={styles.stack}>
          <Text style={styles.body}>
            Use this for a lost or stolen device. It stops working at once and has to be linked again with a new code. Offline sales it has not
            sent yet can then not be sent.
          </Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>
      </Modal>
    </Card>
  );
};

const styles = StyleSheet.create({
  card: { marginBottom: spacing.xl, gap: spacing.md },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  stack: { gap: spacing.sm },
  limits: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  limit: { flexGrow: 1, flexBasis: 120 },
  section: { gap: spacing.xs, borderTopWidth: 1, borderTopColor: colors.surfaceBorder, paddingTop: spacing.md },
  item: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm },
  title: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  label: { ...typography.bodyBold, color: colors.text },
  body: { ...typography.body, color: colors.text },
  sub: { ...typography.caption, color: colors.textSecondary },
  issue: { ...typography.caption, color: colors.danger },
  error: { ...typography.caption, color: colors.danger },
});
