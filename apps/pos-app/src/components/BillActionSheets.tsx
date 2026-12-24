import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, colors, Input, Modal, radii, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees, PaymentMode } from '@repo/shared-utils';
import { ApiError, Bill, newIdempotencyKey, toPaise, toRupees, useRefundBill, useVoidBill } from '@repo/api-client';
import { Choice } from './Choice';

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');

const PinInput: React.FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => (
  <Input label="Manager PIN" value={value} onChangeText={(v) => onChange(v.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" secureTextEntry />
);

/** Cancels an unpaid bill (wrong items, wrong table): the order opens again, to be changed and billed anew. */
export const VoidBillSheet: React.FC<{ bill: Bill | null; onClose: () => void; onDone: () => void }> = ({ bill, onClose, onDone }) => {
  const voidBill = useVoidBill();
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setReason('');
    setPin('');
    setError(null);
  }, [bill?.id]);

  const submit = async () => {
    if (!bill) return;
    setError(null);
    try {
      await voidBill.mutateAsync({ orderId: bill.order_id, billId: bill.id, reason: reason.trim(), approverPin: pin || undefined });
      onDone();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <Modal visible={bill !== null} onClose={onClose} title="Cancel this bill?" subtitle={bill ? `${bill.bill_number} · ${formatPaiseToRupees(bill.grand_total_paise)}` : ''}
      footer={
        <>
          <Button title="No, keep it" variant="secondary" onPress={onClose} />
          <Button title="Cancel bill" variant="danger" onPress={() => void submit()} disabled={reason.trim().length < 3} loading={voidBill.isPending} />
        </>
      }>
      <View style={styles.stack}>
        <Text style={styles.hint}>The order opens again, so you can change it and make a new bill. The cancelled bill number stays in the records.</Text>
        <Input label="Reason" value={reason} onChangeText={setReason} placeholder="e.g. wrong item billed" />
        <PinInput value={pin} onChange={setPin} />
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
    </Modal>
  );
};

const MODES: { mode: PaymentMode; label: string; how: string; referenceLabel?: string }[] = [
  { mode: PaymentMode.CASH, label: 'Cash', how: 'Give the guest this cash from the drawer.' },
  { mode: PaymentMode.CARD, label: 'Card', how: 'Make the refund on the card machine first, then enter its reference.', referenceLabel: 'Refund reference on the slip' },
  { mode: PaymentMode.UPI, label: 'UPI', how: 'Send the refund from your UPI app first, then enter its UTR.', referenceLabel: 'Refund UTR' },
];

/** Records money given back on a paid bill, all of it or part. */
export const RefundSheet: React.FC<{ bill: Bill | null; onClose: () => void; onDone: (message: string) => void }> = ({ bill, onClose, onDone }) => {
  const refund = useRefundBill();
  const left = bill ? bill.paid_paise - bill.refunded_paise : 0;
  const [mode, setMode] = useState<PaymentMode>(PaymentMode.CASH);
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  // The same refund sent again (a dropped connection, a corrected PIN) is one refund; a changed one is another.
  const [key, setKey] = useState(newIdempotencyKey);
  useEffect(() => setKey(newIdempotencyKey()), [mode, amount, reference, reason, bill?.id]);
  useEffect(() => {
    setMode(PaymentMode.CASH);
    setAmount(toRupees(left));
    setReference('');
    setReason('');
    setPin('');
    setError(null);
  }, [bill?.id, left]);

  const choice = MODES.find((m) => m.mode === mode)!;
  const paise = toPaise(amount);
  const tooMuch = paise > left;
  const ready = paise > 0 && !tooMuch && reason.trim().length >= 3 && (!choice.referenceLabel || !!reference.trim());

  const submit = async () => {
    if (!bill) return;
    setError(null);
    try {
      await refund.mutateAsync({
        orderId: bill.order_id, billId: bill.id, idempotencyKey: key,
        refund: { amount_paise: paise, refund_mode: mode, reference_id: choice.referenceLabel ? reference.trim() : undefined, reason: reason.trim(), approver_pin: pin || undefined },
      });
      onDone(`${formatPaiseToRupees(paise)} refund recorded.${mode === PaymentMode.CASH ? ' Give the guest the cash.' : ''}`);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <Modal visible={bill !== null} onClose={onClose} title="Refund" subtitle={bill ? `${bill.bill_number} · up to ${formatPaiseToRupees(left)}` : ''}
      footer={
        <>
          <Button title="Back" variant="secondary" onPress={onClose} />
          <Button title={`Record refund ${formatPaiseToRupees(paise)}`} variant="danger" onPress={() => void submit()} disabled={!ready} loading={refund.isPending} />
        </>
      }>
      <View style={styles.stack}>
        <View style={styles.choices}>
          {MODES.map((m) => (
            <Choice key={m.mode} label={m.label} selected={mode === m.mode} onPress={() => { setMode(m.mode); setReference(''); }} />
          ))}
        </View>
        <Text style={styles.hint}>{choice.how}</Text>
        <Input label="Amount (₹)" value={amount} onChangeText={setAmount} keyboardType="decimal-pad"
          error={tooMuch ? `More than the ${formatPaiseToRupees(left)} left on this bill` : undefined} />
        {choice.referenceLabel ? <Input label={choice.referenceLabel} value={reference} onChangeText={setReference} autoCapitalize="characters" /> : null}
        <Input label="Reason" value={reason} onChangeText={setReason} placeholder="e.g. dish sent back" />
        <PinInput value={pin} onChange={setPin} />
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  stack: { gap: spacing.md },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  hint: { ...typography.caption, color: colors.textSecondary },
  error: { ...typography.caption, color: colors.danger, backgroundColor: colors.dangerBg, padding: spacing.md, borderRadius: radii.md },
});
