import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, colors, fonts, Input, Modal, radii, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import { CartLine, toPaise } from '@repo/api-client';
import { Choice } from '../components/Choice';
import { QrCode } from '../components/UpiQrCard';
import { useDeviceStore } from '../stores/deviceStore';
import { useSessionStore } from '../stores/sessionStore';
import { billTotals, linesFromCart } from './bill';
import { offlineStop, useOfflineStore } from './offlineStore';
import { printSale } from './printSale';
import type { OfflineSale, OfflineTender } from './types';
import { qrRows, upiLink } from './upi';

const money = (paise: number) => formatPaiseToRupees(paise);

const Row: React.FC<{ label: string; value: string; strong?: boolean }> = ({ label, value, strong }) => (
  <View style={styles.row}>
    <Text style={strong ? styles.strong : styles.label}>{label}</Text>
    <Text style={strong ? styles.strong : styles.value}>{value}</Text>
  </View>
);

export interface OfflinePaySheetProps {
  visible: boolean;
  cart: CartLine[];
  /** The sale's own id. The online attempt used the same one, so the server never bills it twice. */
  saleId: string;
  onClose: () => void;
  /** The sale is saved on this till: the cart is done with. */
  onSold: () => void;
}

/**
 * Bill and take payment without the server. One tender for the whole bill. Nothing here can check that UPI or card money
 * arrived, so the cashier says so: they look for it on the shop's phone or sound box, or have the card machine's slip.
 */
export const OfflinePaySheet: React.FC<OfflinePaySheetProps> = ({ visible, cart, saleId, onClose, onSold }) => {
  const device = useDeviceStore((s) => s.device)!;
  const user = useSessionStore((s) => s.user);
  const { shop, permission, sell } = useOfflineStore();
  const state = useOfflineStore();
  const [mode, setMode] = useState<OfflineTender>('cash');
  const [received, setReceived] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<OfflineSale | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    if (!visible) return;
    setMode('cash');
    setReceived('');
    setReference('');
    setError(null);
    setDone(null);
  }, [visible]);

  const items = useMemo(() => (shop?.catalog ?? []).flatMap((c) => c.items), [shop]);
  const made = useMemo(() => linesFromCart(cart, items), [cart, items]);
  const totals = 'lines' in made ? billTotals(made.lines) : null;
  const total = totals?.grand_total_paise ?? 0;
  const pack = permission?.pack;
  // The bill number is given when the sale is saved, so the QR carries the sale's own id for the shop's UPI records instead.
  const qr = useMemo(() => (pack?.upi_vpa && total > 0 ? qrRows(upiLink(pack, saleId, total)) : null), [pack, saleId, total]);

  const receivedPaise = received.trim() ? toPaise(received) : total;
  const short = mode === 'cash' && !(receivedPaise >= total);
  const stop = offlineStop(state, device.branchId, mode === 'cash' ? total : 0);
  const blocked = 'missing' in made ? `${made.missing} is not in the items saved on this till. Remove it to continue.` : stop;
  const needsCode = mode === 'card' && !reference.trim();

  const save = async () => {
    if (busy.current || !user) return;
    busy.current = true;
    setSaving(true);
    setError(null);
    try {
      const sale = await sell({
        id: saleId, device, cashier: user, cart,
        payment: { mode, reference: mode === 'cash' ? undefined : reference.trim() || undefined, received_paise: mode === 'cash' ? receivedPaise : undefined },
      });
      setDone(sale);
      onSold();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Could not save the sale on this till. Try again.');
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const print = async () => {
    if (!done) return;
    setError(null);
    try {
      await printSale(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not print.');
    }
  };

  if (done) {
    const change = (done.payment.received_paise ?? 0) - done.grand_total_paise;
    return (
      <Modal visible={visible} onClose={onClose} title={`Paid ${money(done.grand_total_paise)}`} subtitle={`Bill ${done.bill_number}`}>
        <View style={styles.stack}>
          {done.payment.mode === 'cash' && change > 0 ? <Text style={styles.change}>Return {money(change)} change</Text> : null}
          <Text style={styles.hint}>Saved on this till. It is sent by itself when the internet is back.</Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Button title="Print bill" size="lg" onPress={() => void print()} />
          <Button title="New sale" variant="secondary" size="lg" onPress={onClose} />
        </View>
      </Modal>
    );
  }

  return (
    <Modal visible={visible} onClose={saving ? () => undefined : onClose} title="Bill without internet">
      <View style={styles.stack}>
        {totals ? (
          <View style={styles.totals}>
            <Row label="Subtotal" value={money(totals.subtotal_paise)} />
            <Row label="GST" value={money(totals.cgst_paise + totals.sgst_paise)} />
            <Row label="Total" value={money(total)} strong />
          </View>
        ) : null}
        <View style={styles.choices} accessibilityRole="radiogroup">
          <Choice label="Cash" selected={mode === 'cash'} onPress={() => setMode('cash')} />
          <Choice label="UPI" selected={mode === 'upi'} onPress={() => setMode('upi')} />
          <Choice label="Card" selected={mode === 'card'} onPress={() => setMode('card')} />
        </View>

        {mode === 'cash' ? (
          <>
            <Input label="Cash received (₹)" value={received} onChangeText={setReceived} keyboardType="decimal-pad" placeholder={(total / 100).toFixed(2)} />
            {receivedPaise > total ? <Text style={styles.change}>Return {money(receivedPaise - total)} change</Text> : null}
          </>
        ) : null}
        {mode === 'upi' ? (
          <>
            {qr ? (
              <View style={styles.qr}>
                <QrCode rows={qr} />
              </View>
            ) : (
              <Text style={styles.hint}>The shop&apos;s UPI ID is not saved in Settings. The customer can scan the QR on your counter.</Text>
            )}
            <Text style={styles.hint}>
              The till cannot check this payment. Wait until the money shows on the shop&apos;s phone or sound box, not on the customer&apos;s screen.
            </Text>
            <Input label="UTR / transaction ID (optional)" value={reference} onChangeText={setReference} autoCapitalize="characters" />
          </>
        ) : null}
        {mode === 'card' ? (
          <>
            <Text style={styles.hint}>Take the payment on the card machine first, then enter the approval code from its slip.</Text>
            <Input label="Approval code" value={reference} onChangeText={setReference} autoCapitalize="characters" />
          </>
        ) : null}

        {blocked ? <Text style={styles.error}>{blocked}</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {short && received.trim() ? <Text style={styles.error}>That is less than the total.</Text> : null}
        <Button
          title={mode === 'cash' ? `Cash received · ${money(total)}` : mode === 'upi' ? `Money has arrived · ${money(total)}` : `Card paid · ${money(total)}`}
          size="lg"
          onPress={() => void save()}
          loading={saving}
          disabled={!totals || !!blocked || short || needsCode}
        />
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  stack: { gap: spacing.md, paddingBottom: spacing.md },
  totals: { gap: spacing.xs, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surfaceLight },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
  label: { ...typography.body, color: colors.textSecondary },
  value: { ...typography.body, color: colors.text },
  strong: { ...typography.h3, color: colors.text, fontFamily: fonts.bold },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  qr: { alignItems: 'center' },
  hint: { ...typography.caption, color: colors.textSecondary },
  change: { ...typography.h3, color: colors.success, fontFamily: fonts.bold },
  error: { ...typography.caption, color: colors.danger, backgroundColor: colors.dangerBg, padding: spacing.md, borderRadius: radii.md },
});
