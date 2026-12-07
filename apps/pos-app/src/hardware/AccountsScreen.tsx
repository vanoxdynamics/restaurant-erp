import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, colors, fonts, Input, radii, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees, StaffRole } from '@repo/shared-utils';
import {
  ApiError, Customer, hardwareAccountsApi, newIdempotencyKey, toPaise, useHardwareAccount, useHardwareAccountReceipt, useHardwareAccounts,
  useHardwareLedger,
} from '@repo/api-client';
import { Choice } from '../components/Choice';
import { CustomerSheet } from '../components/CustomerSheet';
import { QueryState } from '../components/QueryState';
import { TopBar } from '../components/TopBar';
import { printHtml } from '../printing/printHtml';
import { useDeviceStore } from '../stores/deviceStore';
import { useSessionStore } from '../stores/sessionStore';

const money = (paise: number) => formatPaiseToRupees(paise);
const MODES = [
  { mode: 'cash', label: 'Cash' }, { mode: 'upi', label: 'UPI' }, { mode: 'card', label: 'Card' },
  { mode: 'cheque', label: 'Cheque' }, { mode: 'bank_transfer', label: 'Bank transfer' },
];
const KIND = { opening: 'Opening balance', sale: 'Invoice', receipt: 'Received', return: 'Return', adjustment: 'Adjustment' } as const;

const typedMoney = (raw: string) => {
  let v = raw.replace(/[^0-9.]/g, '');
  const dot = v.indexOf('.');
  if (dot >= 0) v = v.slice(0, dot + 1) + v.slice(dot + 1).replace(/\./g, '').slice(0, 2);
  return v.startsWith('.') ? `0${v}` : v;
};

/**
 * Customer accounts at the counter: find a customer, see what they owe, take money against the account and print a statement.
 * Cashiers look up one customer at a time; managers also see everyone who owes.
 */
export const AccountsScreen: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const device = useDeviceStore((s) => s.device)!;
  const role = useSessionStore((s) => s.user?.role);
  const manager = role === StaffRole.OWNER || role === StaffRole.MANAGER;
  const [customerId, setCustomerId] = useState<string | undefined>();
  const [pickOpen, setPickOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState('cash');
  const [reference, setReference] = useState('');
  const [key, setKey] = useState(newIdempotencyKey);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const account = useHardwareAccount(customerId);
  const ledger = useHardwareLedger(customerId);
  const owing = useHardwareAccounts({ owing_only: true }, manager && !customerId);
  const receive = useHardwareAccountReceipt();
  const a = account.data;

  const pick = (c: Customer | null) => {
    setPickOpen(false);
    setCustomerId(c?.id);
    setMessage(null);
  };

  const take = async () => {
    if (!customerId) return;
    setMessage(null);
    try {
      const after = await receive.mutateAsync({
        customerId, idempotencyKey: key,
        input: { branch_id: device.branchId, amountPaise: toPaise(amount), mode, reference: reference || undefined },
      });
      setKey(newIdempotencyKey());
      setAmount('');
      setReference('');
      setMessage({ text: `Received ${money(toPaise(amount))}. Now owes ${money(after.balance_paise)}.` });
    } catch (e) {
      setMessage({ text: e instanceof ApiError ? e.message : 'Could not record the payment.', error: true });
    }
  };

  const statement = async () => {
    if (!customerId) return;
    try {
      await printHtml(await hardwareAccountsApi.statementHtml(customerId));
    } catch (e) {
      setMessage({ text: e instanceof ApiError ? e.message : 'Could not open the statement.', error: true });
    }
  };

  const needsRef = mode !== 'cash';
  const canTake = !!a?.exists && a.is_active && toPaise(amount || '0') > 0 && (!needsRef || reference.trim().length > 0);

  return (
    <View style={styles.container}>
      <TopBar title="Accounts" subtitle={device.branchName} onBack={customerId ? () => setCustomerId(undefined) : onBack} />
      <ScrollView contentContainerStyle={styles.body}>
        <Button title={customerId ? 'Choose another customer' : 'Find a customer'} variant="secondary" onPress={() => setPickOpen(true)} />
        {customerId ? (
          <QueryState query={account} isEmpty={!a} emptyText="Customer not found.">
            {a ? (
              <View style={{ gap: spacing.md }}>
                <View style={styles.card}>
                  <Text style={styles.name}>{a.customer?.name}</Text>
                  <Text style={styles.meta}>{[a.customer?.phone, a.customer?.gstin ? `GSTIN ${a.customer.gstin}` : null].filter(Boolean).join(' · ')}</Text>
                  {a.exists ? (
                    <>
                      <Text style={[styles.balance, a.balance_paise > 0 ? { color: colors.danger } : null]}>
                        {a.balance_paise >= 0 ? `Owes ${money(a.balance_paise)}` : `Advance ${money(-a.balance_paise)}`}
                      </Text>
                      <Text style={styles.meta}>Limit {money(a.credit_limit_paise)} · {a.price_tier} prices{a.is_active ? '' : ' · account switched off'}</Text>
                    </>
                  ) : (
                    <Text style={styles.meta}>No account yet. A manager can open one in the admin app.</Text>
                  )}
                </View>
                {a.exists && a.is_active ? (
                  <View style={styles.card}>
                    <Text style={styles.section}>Receive money</Text>
                    <View style={styles.chips}>
                      {MODES.map((m) => <Choice key={m.mode} label={m.label} selected={mode === m.mode} onPress={() => setMode(m.mode)} />)}
                    </View>
                    <Input label="Amount (₹)" value={amount} onChangeText={(v) => setAmount(typedMoney(v))} keyboardType="decimal-pad" prefix="₹" />
                    {needsRef ? <Input label="Reference" value={reference} onChangeText={setReference} placeholder="UTR, approval code or cheque number" /> : null}
                    <Button title="Record payment" onPress={take} disabled={!canTake} loading={receive.isPending} />
                  </View>
                ) : null}
                {message ? <Text style={[styles.meta, message.error ? styles.error : styles.ok]}>{message.text}</Text> : null}
                {a.exists ? <Button title="Print statement (last 30 days)" variant="secondary" onPress={statement} /> : null}
                {a.exists ? (
                  <View style={styles.card}>
                    <Text style={styles.section}>Recent entries</Text>
                    {(ledger.data?.items ?? []).map((e) => (
                      <View key={e.id} style={styles.entry}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.entryTitle}>{KIND[e.kind]}{e.reference ? ` · ${e.reference}` : ''}</Text>
                          <Text style={styles.meta}>{new Date(e.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</Text>
                        </View>
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={[styles.entryTitle, e.amount_paise < 0 ? styles.ok : null]}>{e.amount_paise < 0 ? '−' : '+'}{money(Math.abs(e.amount_paise))}</Text>
                          <Text style={styles.meta}>{money(e.balance_after_paise)}</Text>
                        </View>
                      </View>
                    ))}
                    {ledger.data && ledger.data.items.length === 0 ? <Text style={styles.meta}>No entries yet.</Text> : null}
                  </View>
                ) : null}
              </View>
            ) : null}
          </QueryState>
        ) : manager ? (
          <QueryState query={owing} isEmpty={(owing.data?.items.length ?? 0) === 0} emptyText="Nobody owes anything.">
            <View style={{ gap: spacing.sm }}>
              <Text style={styles.section}>Customers who owe</Text>
              {(owing.data?.items ?? []).map((row) => (
                <Pressable key={row.customer_id} onPress={() => setCustomerId(row.customer_id)} accessibilityRole="button" style={styles.entryCard}>
                  <Text style={[styles.entryTitle, { flex: 1 }]} numberOfLines={1}>{row.customer?.name}</Text>
                  <Text style={styles.entryTitle}>{money(row.balance_paise)}</Text>
                </Pressable>
              ))}
            </View>
          </QueryState>
        ) : (
          <Text style={styles.meta}>Find the customer to see their account or take a payment.</Text>
        )}
      </ScrollView>
      <CustomerSheet visible={pickOpen} onClose={() => setPickOpen(false)} onPick={pick} />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  body: { padding: spacing.lg, gap: spacing.md, maxWidth: 720, width: '100%', alignSelf: 'center' },
  card: { gap: spacing.sm, padding: spacing.lg, borderRadius: radii.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.surfaceBorder },
  name: { ...typography.h3, color: colors.text },
  balance: { ...typography.h2, fontFamily: fonts.bold, color: colors.text },
  section: { ...typography.bodyBold, color: colors.text },
  meta: { ...typography.caption, color: colors.textSecondary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  entry: { flexDirection: 'row', gap: spacing.md, paddingVertical: spacing.xs, borderBottomWidth: 1, borderBottomColor: colors.surfaceBorder },
  entryCard: { flexDirection: 'row', gap: spacing.md, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.surfaceBorder },
  entryTitle: { ...typography.bodyBold, color: colors.text },
  ok: { color: colors.success },
  error: { color: colors.danger, fontFamily: fonts.semibold },
});
