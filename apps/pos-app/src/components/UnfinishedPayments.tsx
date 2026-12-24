import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { Button, colors, Input, radii, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import { ApiError, apiClient, type UnfinishedPayment, useUnfinishedPayments } from '@repo/api-client';

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
const when = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * Card/UPI payments that never got an answer, whichever sale they belong to: ask Pine Labs again, or settle them from the
 * charge slip. Shown before the day is closed; nothing is shown when there are none.
 */
export const UnfinishedPayments: React.FC = () => {
  const query = useUnfinishedPayments();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const payments = query.data ?? [];

  const run = async (p: UnfinishedPayment, work: () => Promise<{ text: string; error?: boolean }>) => {
    setMessage(null);
    setBusy(p.id);
    try {
      setMessage(await work());
    } catch (e) {
      setMessage({ text: errorText(e), error: true });
    } finally {
      setBusy(null);
      void queryClient.invalidateQueries();
    }
  };

  const check = (p: UnfinishedPayment) => run(p, async () => {
    const result = await apiClient.pinelabsCloud(p.scope, p.id, 'check');
    if (result.state === 'approved') return { text: `${p.number}: the payment was approved.` };
    if (result.state === 'declined') return { text: `${p.number}: the payment was not taken.` };
    return { text: `${p.number}: ${result.message}`, error: true };
  });

  const resolve = (p: UnfinishedPayment, approved: boolean) => run(p, async () => {
    await apiClient.resolvePayment(p.scope, p.id, {
      outcome: approved ? 'approved' : 'declined',
      approval_code: approved ? code.trim() : undefined,
      message: approved ? 'Approved (from charge slip)' : 'Not charged (checked by cashier)',
      source: 'manual',
      details: {},
    });
    setResolving(null);
    setCode('');
    return { text: `${p.number}: ${approved ? 'recorded as paid.' : 'recorded as not charged.'}` };
  });

  if (query.isError) {
    return <Text style={styles.error}>Could not check for unfinished card payments: {errorText(query.error)}</Text>;
  }
  if (payments.length === 0) return message ? <Text style={message.error ? styles.error : styles.notice}>{message.text}</Text> : null;
  return (
    <View style={styles.card}>
      <Text style={styles.title}>{payments.length} card/UPI payment{payments.length === 1 ? '' : 's'} not confirmed</Text>
      <Text style={styles.hint}>The customer may have been charged. Finish these before closing the day.</Text>
      {message ? <Text style={message.error ? styles.error : styles.notice}>{message.text}</Text> : null}
      {payments.map((p) => (
        <View key={p.id} style={styles.item}>
          <View style={styles.row}>
            <Text style={styles.body}>{p.number} · {p.payment_mode.toUpperCase()}</Text>
            <Text style={styles.body}>{formatPaiseToRupees(p.amount_paise)}</Text>
          </View>
          <Text style={styles.hint}>{when(p.created_at)} · terminal reference {p.billing_ref_no}</Text>
          {resolving === p.id ? (
            <>
              <Input label="Approval code on the charge slip" value={code} onChangeText={setCode} autoCapitalize="characters" />
              <View style={styles.actions}>
                <Button title="Approved" variant="success" size="sm" onPress={() => void resolve(p, true)} disabled={!code.trim() || !!busy} />
                <Button title="Not charged" variant="secondary" size="sm" onPress={() => void resolve(p, false)} disabled={!!busy} />
                <Button title="Back" variant="ghost" size="sm" onPress={() => setResolving(null)} />
              </View>
            </>
          ) : (
            <View style={styles.actions}>
              {p.can_check ? <Button title="Check now" size="sm" onPress={() => void check(p)} loading={busy === p.id} disabled={!!busy} /> : null}
              <Button title="Resolve from charge slip" variant="ghost" size="sm" onPress={() => { setCode(''); setResolving(p.id); }} disabled={!!busy} />
            </View>
          )}
        </View>
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.billed, padding: spacing.lg, gap: spacing.md },
  title: { ...typography.bodyBold, color: colors.text },
  body: { ...typography.body, color: colors.text },
  hint: { ...typography.caption, color: colors.textSecondary },
  item: { gap: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.surfaceBorder, paddingTop: spacing.md },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  error: { ...typography.caption, color: colors.danger, backgroundColor: colors.dangerBg, padding: spacing.md, borderRadius: radii.md },
  notice: { ...typography.caption, color: colors.primary, backgroundColor: colors.primaryGlow, padding: spacing.md, borderRadius: radii.md },
});
