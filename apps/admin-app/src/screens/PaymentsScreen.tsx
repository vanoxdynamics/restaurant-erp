import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Badge, Button, colors, fontFace, Input, Modal, radii, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import {
  ApiError, CardMachine, CardMachineInput, CardMachineProvider, CardTransaction, StaffUser,
  useCardMachines, useCardTransactions, useChangeCardMachine, useStaffUsers,
} from '@repo/api-client';
import { Icon } from '../components/Icon';
import { QueryState } from '../components/QueryState';
import { useAuthStore } from '../stores/authStore';
import { BOTTOM_BAR_CLEARANCE } from '../layout';

const PROVIDER: Record<CardMachineProvider, string> = { pinelabs: 'Pine Labs', worldline: 'Worldline' };
const ID_OK = /^[A-Za-z0-9_-]{1,20}$/;
const PAGE = 100;
const EMPTY = {
  all: 'No card machine payments yet.',
  pinelabs: 'No Pine Labs payments yet.',
  worldline: 'No Worldline payments yet. They appear here once the machine is added above with its TID and Worldline reports a payment.',
};

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Worldline sends its own status words, so anything not clearly paid or failed is shown as it came, in grey. */
const statusVariant = (status: string) => {
  const s = status.toLowerCase();
  if (s === 'pending') return 'warning' as const;
  if (/fail|declin|cancel|reject|void|revers/.test(s)) return 'danger' as const;
  return /^(success|approved)/.test(s) ? ('available' as const) : ('neutral' as const);
};

type Dialog = null | { kind: 'add' } | { kind: 'edit'; machine: CardMachine } | { kind: 'remove'; machine: CardMachine };

/**
 * The branch's card machines, each linked to the one person who uses it, and the card/UPI payments taken on them. Pine Labs
 * payments belong to a bill. Worldline's are what Worldline reported: a bill is shown only when a payment keyed in by hand has
 * the same reference and amount.
 */
export const PaymentsScreen: React.FC = () => {
  const branchId = useAuthStore((s) => s.activeBranchId);
  const machines = useCardMachines(branchId);
  const [filter, setFilter] = useState<'all' | CardMachineProvider>('all');
  const transactions = useCardTransactions(branchId, PAGE, filter === 'all' ? undefined : filter);
  const staff = useStaffUsers(branchId);
  const change = useChangeCardMachine();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<string | null>(null);

  const people = (staff.data ?? []).filter((s) => s.is_active);
  const nameOf = (id: string | null) => (staff.data ?? []).find((s) => s.id === id)?.full_name ?? 'a staff member';
  const rows = transactions.data ?? [];

  const open = (d: Dialog) => {
    setError(null);
    setDialog(d);
  };

  const run = async (input: Parameters<typeof change.mutateAsync>[0]) => {
    setError(null);
    try {
      await change.mutateAsync(input);
      setDialog(null);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={transactions.isRefetching}
          onRefresh={() => { void transactions.refetch(); void machines.refetch(); }}
          tintColor={colors.primary}
        />
      }
    >
      <View style={styles.head}>
        <Text style={styles.title}>Card machines</Text>
        <Button title="Add machine" size="sm" variant="secondary" onPress={() => open({ kind: 'add' })} />
      </View>
      <QueryState query={machines}>
        {(machines.data ?? []).length === 0 ? (
          <Text style={styles.hint}>No machines yet. Add one and link it to the person who uses it.</Text>
        ) : (
          (machines.data ?? []).map((m) => (
            <Pressable
              key={m.id}
              onPress={() => open({ kind: 'edit', machine: m })}
              accessibilityRole="button"
              accessibilityLabel={`${m.name}, ${PROVIDER[m.provider]}, ${m.staff_id ? `linked to ${nameOf(m.staff_id)}` : 'not linked'}. Edit`}
              style={({ pressed }) => [styles.card, styles.row, pressed ? styles.pressed : null]}
            >
              <Icon name="credit-card" size={18} color={colors.textSecondary} />
              <View style={{ flex: 1 }}>
                <Text style={styles.name} numberOfLines={1}>{m.name}</Text>
                <Text style={styles.meta} numberOfLines={1}>
                  {PROVIDER[m.provider]} · {m.provider === 'pinelabs' ? `Client ${m.terminal_id} · Store ${m.store_id}` : `TID ${m.terminal_id}${m.merchant_id ? ` · MID ${m.merchant_id}` : ''}`}
                </Text>
              </View>
              <Badge label={m.staff_id ? nameOf(m.staff_id) : 'Not linked'} variant={m.staff_id ? 'primary' : 'neutral'} size="sm" />
            </Pressable>
          ))
        )}
      </QueryState>

      <View style={[styles.head, { marginTop: spacing.lg }]}>
        <Text style={styles.title}>Card and UPI payments</Text>
        <Button title="Refresh" size="sm" variant="secondary" loading={transactions.isRefetching} onPress={() => void transactions.refetch()} />
      </View>
      <View style={styles.chips} accessibilityRole="radiogroup">
        <Choice label="All" selected={filter === 'all'} onPress={() => setFilter('all')} />
        <Choice label="Worldline" selected={filter === 'worldline'} onPress={() => setFilter('worldline')} />
        <Choice label="Pine Labs" selected={filter === 'pinelabs'} onPress={() => setFilter('pinelabs')} />
      </View>
      <QueryState query={transactions} isEmpty={rows.length === 0} emptyText={EMPTY[filter]}>
        {rows.map((t) => <TransactionCard key={`${t.source}-${t.id}`} t={t} />)}
        {rows.length === PAGE ? <Text style={styles.hint}>Showing the latest {PAGE}.</Text> : null}
      </QueryState>

      {dialog?.kind === 'add' && (
        <MachineDialog
          people={people}
          machines={machines.data ?? []}
          busy={change.isPending}
          error={error}
          onClose={() => setDialog(null)}
          onSave={(input) => void run({ kind: 'add', machine: { ...input, branch_id: branchId } })}
        />
      )}
      {dialog?.kind === 'edit' && (
        <MachineDialog
          machine={dialog.machine}
          people={people}
          machines={machines.data ?? []}
          busy={change.isPending}
          error={error}
          onClose={() => setDialog(null)}
          onRemove={() => open({ kind: 'remove', machine: dialog.machine })}
          onSave={(input) => void run({ kind: 'edit', id: dialog.machine.id, name: input.name, staffId: input.staff_id })}
        />
      )}
      {dialog?.kind === 'remove' && (
        <Modal
          centered
          visible
          onClose={() => setDialog(null)}
          title={`Remove ${dialog.machine.name}?`}
          footer={
            <>
              <Button title="Keep" variant="secondary" onPress={() => setDialog(null)} />
              <Button title="Remove" variant="danger" loading={change.isPending} onPress={() => void run({ kind: 'remove', id: dialog.machine.id })} />
            </>
          }
        >
          <Text style={styles.body}>Payments already taken on it stay in the list.</Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </Modal>
      )}
    </ScrollView>
  );
};

const TransactionCard: React.FC<{ t: CardTransaction }> = ({ t }) => {
  const details = [
    t.source === 'pinelabs' ? 'Pine Labs' : 'Worldline',
    t.payment_mode === 'upi' ? 'UPI' : 'Card',
    t.payer,
  ].filter(Boolean).join(' · ');
  const ids = [t.terminal_id && `TID ${t.terminal_id}`, t.rrn && `RRN ${t.rrn}`, t.merchant_id && `MID ${t.merchant_id}`].filter(Boolean).join(' · ');
  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <Text style={styles.amount}>{formatPaiseToRupees(t.amount_paise)}</Text>
        <Badge label={t.status} variant={statusVariant(t.status)} size="sm" />
        <Text style={[styles.meta, { flex: 1, textAlign: 'right' }]}>{when(t.created_at)}</Text>
      </View>
      <Text style={styles.meta}>{details}{t.transaction_type && t.source === 'worldline_card' ? ` · ${t.transaction_type}` : ''}</Text>
      {ids ? <Text style={styles.meta} selectable>{ids}</Text> : null}
      <Text style={styles.meta}>
        {t.staff_name ?? 'No person linked'} · {t.bill_number ? `Bill ${t.bill_number}` : 'Not matched to a bill'}
      </Text>
    </View>
  );
};

const Choice: React.FC<{ label: string; selected: boolean; disabled?: boolean; onPress: () => void }> = ({ label, selected, disabled, onPress }) => (
  <Pressable
    onPress={onPress}
    disabled={disabled}
    accessibilityRole="radio"
    accessibilityState={{ selected, disabled }}
    style={[styles.chip, selected ? styles.chipOn : null, disabled ? { opacity: 0.45 } : null]}
  >
    <Text style={[styles.chipText, selected ? { color: colors.primary } : null]}>{label}</Text>
  </Pressable>
);

const MachineDialog: React.FC<{
  machine?: CardMachine; people: StaffUser[]; machines: CardMachine[]; busy: boolean; error: string | null;
  onClose: () => void; onRemove?: () => void; onSave: (input: Omit<CardMachineInput, 'branch_id'>) => void;
}> = ({ machine, people, machines, busy, error, onClose, onRemove, onSave }) => {
  const [provider, setProvider] = useState<CardMachineProvider>(machine?.provider ?? 'pinelabs');
  const [name, setName] = useState(machine?.name ?? '');
  const [terminalId, setTerminalId] = useState(machine?.terminal_id ?? '');
  const [storeId, setStoreId] = useState(machine?.store_id ?? '');
  const [merchantId, setMerchantId] = useState(machine?.merchant_id ?? '');
  const [staffId, setStaffId] = useState<string | null>(machine?.staff_id ?? null);
  const pine = provider === 'pinelabs';
  const idError = (v: string) => (v.trim() && !ID_OK.test(v.trim()) ? 'Letters, digits, - and _ only, up to 20' : undefined);
  const ok = !!name.trim() && (!!machine || (ID_OK.test(terminalId.trim()) && (pine ? ID_OK.test(storeId.trim()) : /^[A-Za-z0-9_-]{0,30}$/.test(merchantId.trim()))));
  // One person has at most one machine per provider.
  const busyPerson = (id: string) => machines.some((m) => m.provider === provider && m.staff_id === id && m.id !== machine?.id);

  const pick = (p: CardMachineProvider) => {
    setProvider(p);
    setStaffId(null);
  };

  return (
    <Modal
      visible
      onClose={onClose}
      title={machine ? machine.name : 'Add a card machine'}
      subtitle={machine ? `${PROVIDER[machine.provider]} · ${pine ? `Client ${machine.terminal_id}` : `TID ${machine.terminal_id}`}` : undefined}
      footer={
        <>
          {onRemove ? <Button title="Remove" variant="ghost" textStyle={{ color: colors.danger }} onPress={onRemove} /> : <Button title="Cancel" variant="secondary" onPress={onClose} />}
          <Button
            title={machine ? 'Save' : 'Add machine'}
            disabled={!ok}
            loading={busy}
            onPress={() => onSave({
              provider, name: name.trim(), terminal_id: terminalId.trim(), staff_id: staffId,
              store_id: pine ? storeId.trim() : undefined, merchant_id: pine ? undefined : merchantId.trim(),
            })}
          />
        </>
      }
    >
      <ScrollView keyboardShouldPersistTaps="handled">
        {machine ? null : (
          <View style={[styles.chips, { marginBottom: spacing.md }]} accessibilityRole="radiogroup">
            {(['pinelabs', 'worldline'] as const).map((p) => <Choice key={p} label={PROVIDER[p]} selected={provider === p} onPress={() => pick(p)} />)}
          </View>
        )}
        <Input label="Name" helper="Such as Counter 1 or Bar" value={name} onChangeText={setName} maxLength={60} />
        {machine ? null : (
          <>
            <Input
              label={pine ? 'Client ID' : 'Terminal ID (TID)'}
              helper={pine ? 'Pine Labs gives each machine its own client ID' : 'Printed on the machine’s charge slip'}
              value={terminalId} onChangeText={setTerminalId} maxLength={20} autoCapitalize="characters" autoCorrect={false} error={idError(terminalId)}
            />
            {pine
              ? <Input label="Store ID" value={storeId} onChangeText={setStoreId} maxLength={20} autoCorrect={false} error={idError(storeId)} />
              : <Input label="Merchant ID (MID), optional" helper="Needed for UPI payments that come without a terminal ID" value={merchantId} onChangeText={setMerchantId} maxLength={30} autoCapitalize="characters" autoCorrect={false} />}
          </>
        )}
        <Text style={styles.label}>Used by</Text>
        <View style={styles.chips} accessibilityRole="radiogroup">
          <Choice label="No one yet" selected={staffId === null} onPress={() => setStaffId(null)} />
          {people.map((p) => (
            <Choice key={p.id} label={p.full_name} selected={staffId === p.id} disabled={busyPerson(p.id)} onPress={() => setStaffId(p.id)} />
          ))}
        </View>
        <Text style={styles.hint}>
          {pine
            ? 'Card payments this person takes go to this machine. If it is the only one not linked, everyone without a machine uses it.'
            : 'Payments this machine reports are shown under this person.'}
        </Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </ScrollView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.lg, paddingBottom: BOTTOM_BAR_CLEARANCE, gap: spacing.sm },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  title: { ...typography.h2, color: colors.text, flexShrink: 1 },
  card: { padding: spacing.lg, borderRadius: radii.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.surfaceBorder, gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  pressed: { opacity: 0.8 },
  name: { ...typography.bodyBold, color: colors.text },
  amount: { ...typography.bodyBold, color: colors.text },
  meta: { ...typography.caption, color: colors.textSecondary },
  hint: { ...typography.caption, color: colors.textSecondary, marginTop: spacing.xs },
  label: { fontSize: 13, ...fontFace.medium, color: colors.textSecondary, marginBottom: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: { minHeight: 40, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.surfaceBorder, backgroundColor: colors.surface },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.primaryGlow },
  chipText: { fontSize: 13, ...fontFace.medium, color: colors.text },
  body: { ...typography.body, color: colors.textSecondary, marginTop: spacing.sm },
  error: { ...typography.caption, color: colors.danger, marginTop: spacing.sm },
});
