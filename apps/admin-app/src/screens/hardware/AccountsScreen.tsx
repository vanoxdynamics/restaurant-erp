import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, colors, Input, Modal, radii, spacing, Switch, typography, fontFace } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import {
  ApiError, HardwareAccount, HardwarePriceTier, hardwareAccountsApi, toPaise, useAdjustHardwareAccount, useCustomers, useHardwareAccount,
  useHardwareAccounts, useHardwareLedger, useHardwareOpeningBalance, useUpsertHardwareAccount,
} from '@repo/api-client';
import { QueryState } from '../../components/QueryState';
import { printHtml } from '../../lib/files';
import { BOTTOM_BAR_CLEARANCE } from '../../layout';

const money = (paise: number) => formatPaiseToRupees(paise);
const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
const KIND = { opening: 'Opening balance', sale: 'Invoice', receipt: 'Received', return: 'Return', adjustment: 'Adjustment' } as const;

/** One customer's account: tier, limit and state; opening balance (once), adjustments, the ledger and a printable statement. */
const AccountDetail: React.FC<{ customerId: string; onClose: () => void }> = ({ customerId, onClose }) => {
  const account = useHardwareAccount(customerId);
  const ledger = useHardwareLedger(customerId);
  const upsert = useUpsertHardwareAccount();
  const opening = useHardwareOpeningBalance();
  const adjust = useAdjustHardwareAccount();
  const a = account.data;
  const [tier, setTier] = useState<HardwarePriceTier>('retail');
  const [limit, setLimit] = useState('');
  const [state, setState] = useState('');
  const [active, setActive] = useState(true);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    if (!a) return;
    setTier(a.price_tier);
    setLimit(a.exists ? String(a.credit_limit_paise / 100) : '0');
    setState(a.state_code ?? '');
    setActive(a.exists ? a.is_active : true);
  }, [a]);

  const run = async (work: () => Promise<unknown>, done: string) => {
    setMessage(null);
    try {
      await work();
      setMessage({ text: done });
      setAmount('');
      setNote('');
    } catch (e) {
      setMessage({ text: errorText(e), error: true });
    }
  };

  const signed = () => {
    const raw = amount.trim();
    const neg = raw.startsWith('-');
    return (neg ? -1 : 1) * toPaise(raw.replace('-', '') || '0');
  };
  const hasEntries = (ledger.data?.total ?? 0) > 0;

  return (
    <Modal visible onClose={onClose} title={a?.customer?.name ?? 'Account'} subtitle={a?.customer?.phone}>
      <QueryState query={account} isEmpty={!a}>
        {a ? (
          <View style={{ gap: spacing.sm }}>
            <Text style={styles.big}>{a.exists ? (a.balance_paise >= 0 ? `Owes ${money(a.balance_paise)}` : `Advance ${money(-a.balance_paise)}`) : 'No account yet'}</Text>
            <View style={styles.rowWrap}>
              {(['retail', 'wholesale'] as const).map((t) => (
                <Pressable key={t} onPress={() => setTier(t)} style={[styles.chip, tier === t ? styles.chipOn : null]}>
                  <Text style={[styles.chipText, tier === t ? styles.chipTextOn : null]}>{t === 'retail' ? 'Retail prices' : 'Wholesale prices'}</Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.rowWrap}>
              <View style={styles.cell}><Input label="Credit limit (₹)" value={limit} onChangeText={setLimit} keyboardType="decimal-pad" /></View>
              <View style={styles.cell}><Input label="State code (no GSTIN)" value={state} onChangeText={(v) => setState(v.replace(/\D/g, '').slice(0, 2))} keyboardType="number-pad" placeholder="29" /></View>
            </View>
            <View style={styles.switchRow}>
              <Text style={styles.meta}>Account open</Text>
              <Switch value={active} onValueChange={setActive} />
            </View>
            <Button title={a.exists ? 'Save account' : 'Open account'} loading={upsert.isPending}
              onPress={() => run(() => upsert.mutateAsync({ customerId, changes: { price_tier: tier, credit_limit_paise: toPaise(limit || '0'), state_code: state || null, is_active: active } }), 'Saved.')} />
            {a.exists ? (
              <>
                <Text style={styles.section}>{hasEntries ? 'Adjust the balance' : 'Opening balance'}</Text>
                <Text style={styles.meta}>{hasEntries ? 'Positive raises what the customer owes; negative lowers it.' : 'What the customer owed before you started using the app (negative for an advance).'}</Text>
                <View style={styles.rowWrap}>
                  <View style={styles.cell}><Input label="Amount (₹)" value={amount} onChangeText={(v) => setAmount(v.replace(/[^0-9.-]/g, ''))} keyboardType="numbers-and-punctuation" /></View>
                  <View style={styles.cell}><Input label={hasEntries ? 'Reason' : 'Note'} value={note} onChangeText={setNote} /></View>
                </View>
                <Button title={hasEntries ? 'Post adjustment' : 'Set opening balance'} variant="secondary"
                  disabled={!signed() || (hasEntries && note.trim().length < 3)} loading={opening.isPending || adjust.isPending}
                  onPress={() => run(() => (hasEntries
                    ? adjust.mutateAsync({ customerId, amountPaise: signed(), note })
                    : opening.mutateAsync({ customerId, amountPaise: signed(), note })), 'Posted.')} />
                <Button title="Print statement (last 30 days)" variant="ghost"
                  onPress={() => run(async () => { if (!(await printHtml(await hardwareAccountsApi.statementHtml(customerId)))) throw new Error('The print window was blocked. Allow pop-ups for this site and try again.'); }, 'Statement opened.')} />
                <Text style={styles.section}>Ledger</Text>
                {(ledger.data?.items ?? []).map((e) => (
                  <View key={e.id} style={styles.entry}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.entryTitle}>{KIND[e.kind]}{e.reference ? ` · ${e.reference}` : ''}</Text>
                      <Text style={styles.meta}>{new Date(e.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}{e.note && e.kind === 'adjustment' ? ` · ${e.note}` : ''}</Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={styles.entryTitle}>{e.amount_paise < 0 ? '−' : '+'}{money(Math.abs(e.amount_paise))}</Text>
                      <Text style={styles.meta}>{money(e.balance_after_paise)}</Text>
                    </View>
                  </View>
                ))}
              </>
            ) : null}
            {message ? <Text style={[styles.meta, message.error ? styles.error : null]}>{message.text}</Text> : null}
          </View>
        ) : null}
      </QueryState>
    </Modal>
  );
};

/** Customer accounts (khata): everyone with an account, largest balance first; open an account for any customer. */
export const AccountsScreen: React.FC = () => {
  const [search, setSearch] = useState('');
  const [owingOnly, setOwingOnly] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const accounts = useHardwareAccounts({ search: search.trim() || undefined, owing_only: owingOnly });
  const customers = useCustomers(customerSearch, { enabled: adding });
  const rows: HardwareAccount[] = accounts.data?.items ?? [];
  const total = rows.reduce((n, r) => n + Math.max(0, r.balance_paise), 0);

  return (
    <View style={styles.container}>
      <View style={styles.toolbar}>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Input label="Search" value={search} onChangeText={setSearch} placeholder="Name or phone" containerStyle={{ marginBottom: 0 }} />
        </View>
        <View style={[styles.switchRow, styles.toolbarItem]}>
          <Text style={styles.meta}>Owing only</Text>
          <Switch value={owingOnly} onValueChange={setOwingOnly} />
        </View>
        <Button title="Open an account" onPress={() => setAdding(true)} style={styles.toolbarItem} />
      </View>
      <Text style={[styles.meta, { paddingHorizontal: spacing.xl }]}>Owed to you on this list: {money(total)}</Text>
      <QueryState query={accounts} isEmpty={rows.length === 0} emptyText="No accounts yet.">
        <ScrollView contentContainerStyle={styles.list}>
          {rows.map((r) => (
            <Pressable key={r.customer_id} onPress={() => setSelected(r.customer_id)} accessibilityRole="button" style={[styles.row, !r.is_active ? { opacity: 0.55 } : null]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.entryTitle}>{r.customer?.name}</Text>
                <Text style={styles.meta}>
                  {[r.customer?.phone, `${r.price_tier} prices`, `limit ${money(r.credit_limit_paise)}`,
                    r.last_receipt_at ? `last paid ${new Date(r.last_receipt_at).toLocaleDateString('en-IN')}` : null].filter(Boolean).join(' · ')}
                </Text>
              </View>
              <Text style={[styles.entryTitle, r.balance_paise > r.credit_limit_paise ? styles.error : null]}>{money(r.balance_paise)}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </QueryState>

      <Modal visible={adding} onClose={() => setAdding(false)} title="Open an account" subtitle="Choose the customer">
        <Input label="Search customers" value={customerSearch} onChangeText={setCustomerSearch} placeholder="Name or phone" autoFocus />
        <ScrollView style={{ maxHeight: 320 }}>
          {(customers.data ?? []).map((c) => (
            <Pressable key={c.id} onPress={() => { setAdding(false); setSelected(c.id); }} style={styles.entry}>
              <Text style={styles.entryTitle}>{c.name}</Text>
              <Text style={styles.meta}>{c.phone}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <Text style={styles.meta}>New customers are added from the Customers screen or at the counter.</Text>
      </Modal>
      {selected ? <AccountDetail customerId={selected} onClose={() => setSelected(null)} /> : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  toolbar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: spacing.md, paddingHorizontal: spacing.xl, paddingVertical: spacing.md },
  // The same height as the search box, so everything beside it lines up with the box rather than with its label.
  toolbarItem: { minHeight: 48 },
  list: { paddingHorizontal: spacing.xl, gap: spacing.xs, paddingTop: spacing.sm, paddingBottom: BOTTOM_BAR_CLEARANCE },
  row: {
    flexDirection: 'row', gap: spacing.md, alignItems: 'center', padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.surfaceBorder,
  },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  cell: { flexBasis: 180, flexGrow: 1 },
  chip: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radii.full, borderWidth: 1, borderColor: colors.surfaceBorder },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.primaryGlow },
  chipText: { ...typography.caption, color: colors.textSecondary },
  chipTextOn: { color: colors.primary, ...fontFace.semibold },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, justifyContent: 'space-between' },
  big: { ...typography.h2, ...fontFace.bold, color: colors.text },
  section: { ...typography.bodyBold, color: colors.text, marginTop: spacing.md },
  entry: { flexDirection: 'row', gap: spacing.md, paddingVertical: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.surfaceBorder },
  entryTitle: { ...typography.bodyBold, color: colors.text },
  meta: { ...typography.caption, color: colors.textSecondary },
  error: { color: colors.danger, ...fontFace.semibold },
});
