import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { Button, colors, fonts, Input, Modal, radii, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import {
  ApiError, Customer, HardwareSale, hardwareSalesApi, newIdempotencyKey, TerminalOutcome, toPaise, toRupees, useChargeHardwareSale,
  useHardwareAccount, useHardwareSale, useSetHardwareSaleCustomer, useVoidHardwareSale,
} from '@repo/api-client';
import { CustomerSheet } from '../components/CustomerSheet';
import { QueryState } from '../components/QueryState';
import { TopBar } from '../components/TopBar';
import { printHtml } from '../printing/printHtml';
import { PayPanel, Row, type TenderApi, type TenderSale } from '../retailkit/PayPanel';
import { cloudCalls } from '../retailkit/cloudCharge';
import { cartSignature, qtyText, useHardwareCartStore } from './hardwareCartStore';

const money = (paise: number) => formatPaiseToRupees(paise);
/** Keyed in by hand with their reference; no change is given. */
const MANUAL_MODES = [
  { mode: 'cheque', label: 'Cheque', referenceLabel: 'Cheque number' },
  { mode: 'bank_transfer', label: 'Bank transfer', referenceLabel: 'Transfer reference' },
];

export interface PayScreenProps {
  saleId: string;
  onBack: () => void;
  onDone: () => void;
  onCancelled: () => void;
}

const asTenderSale = (sale: HardwareSale): TenderSale => ({
  id: sale.id, number: sale.number, status: sale.status, balance_due_paise: sale.status === 'voided' ? 0 : sale.balance_due_paise,
  payments: sale.payments,
});

const asCustomer = (c: NonNullable<HardwareSale['customer']>): Customer => ({
  id: c.id, name: c.name, phone: c.phone, gstin: c.gstin, is_active: true, visits: 0, total_spent_paise: 0, created_at: '',
});

const typedMoney = (raw: string) => {
  let v = raw.replace(/[^0-9.]/g, '');
  const dot = v.indexOf('.');
  if (dot >= 0) v = v.slice(0, dot + 1) + v.slice(dot + 1).replace(/\./g, '').slice(0, 2);
  return v.startsWith('.') ? `0${v}` : v;
};

/** "On account" for a customer with an account: the balance and limit, part or all of the bill, a PIN over the limit. */
const OnAccountTender: React.FC<{ sale: HardwareSale; onCharged: () => void }> = ({ sale, onCharged }) => {
  const account = useHardwareAccount(sale.customer?.id);
  const charge = useChargeHardwareSale();
  const [amount, setAmount] = useState('');
  const [pin, setPin] = useState('');
  const [askPin, setAskPin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState(newIdempotencyKey);
  const a = account.data;
  if (!sale.customer || !a || !a.exists || !a.is_active || sale.balance_due_paise <= 0) return null;
  const paise = amount ? Math.min(toPaise(amount), sale.balance_due_paise) : sale.balance_due_paise;
  const over = a.balance_paise + paise > a.credit_limit_paise;

  const go = async (approverPin?: string) => {
    setError(null);
    try {
      await charge.mutateAsync({ saleId: sale.id, amountPaise: paise === sale.balance_due_paise ? undefined : paise, approverPin, idempotencyKey: approverPin ? newIdempotencyKey() : key });
      setKey(newIdempotencyKey());
      setAmount('');
      setAskPin(false);
      setPin('');
      onCharged();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'approval_required') {
        setAskPin(true);
        setError(approverPin ? 'That PIN was not accepted.' : null);
        return;
      }
      setError(e instanceof ApiError ? e.message : 'Could not charge the account.');
    }
  };

  return (
    <View style={styles.tender}>
      <Text style={styles.tenderTitle}>On account</Text>
      <Text style={styles.tenderMeta}>
        Owes {money(a.balance_paise)} · limit {money(a.credit_limit_paise)}{over ? ' · over the limit: a manager must approve' : ''}
      </Text>
      <View style={styles.tenderRow}>
        <View style={{ flex: 1 }}>
          <Input label="Amount (₹)" value={amount} onChangeText={(v) => setAmount(typedMoney(v))} placeholder={toRupees(sale.balance_due_paise)} keyboardType="decimal-pad" prefix="₹" />
        </View>
        <Button title={`Charge ${money(paise)}`} onPress={() => go()} loading={charge.isPending} />
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Modal centered visible={askPin} onClose={() => setAskPin(false)} title="Over the credit limit"
        subtitle={`${sale.customer.name} would owe ${money(a.balance_paise + paise)}; the limit is ${money(a.credit_limit_paise)}.`}
        footer={<Button title="Approve" onPress={() => go(pin)} disabled={pin.length < 4} loading={charge.isPending} />}>
        <Input label="Manager PIN" value={pin} onChangeText={(v) => setPin(v.replace(/\D/g, ''))} secureTextEntry keyboardType="number-pad" maxLength={6} autoFocus />
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </Modal>
    </View>
  );
};

/** Payment for a hardware invoice: the shared pay panel, plus on account, cheque and bank transfer, and the A4 tax invoice. */
export const PayScreen: React.FC<PayScreenProps> = ({ saleId, onBack, onDone, onCancelled }) => {
  const query = useHardwareSale(saleId);
  const queryClient = useQueryClient();
  const voidSale = useVoidHardwareSale();
  const setCustomer = useSetHardwareSaleCustomer();
  const sale = query.data;
  const [customerOpen, setCustomerOpen] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['hardware'] });

  const refreshed = async <T,>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } finally {
      await queryClient.invalidateQueries({ queryKey: ['hardware', 'sale', saleId] });
    }
  };

  const api: TenderApi = useMemo(() => ({
    upiScope: 'hardware',
    cloud: cloudCalls('hardware', () => queryClient.invalidateQueries({ queryKey: ['hardware', 'sale', saleId] })),
    record: ({ mode, amountPaise, reference, idempotencyKey }) => refreshed(hardwareSalesApi.pay(saleId, { mode, amountPaise, reference }, idempotencyKey)),
    split: (tenders, key) => refreshed(hardwareSalesApi.split(saleId, tenders, key)),
    startTerminal: ({ mode, amountPaise, idempotencyKey }) => refreshed(hardwareSalesApi.startTerminal(saleId, { mode, amountPaise }, idempotencyKey)),
    completeTerminal: (paymentId: string, outcome: TerminalOutcome) => refreshed(hardwareSalesApi.completeTerminal(paymentId, outcome)),
    reverse: (paymentId, input) => refreshed(hardwareSalesApi.reverse(paymentId, {
      reason: input.reason, approver_pin: input.approverPin, details: input.details, check_only: input.checkOnly,
    })),
    receiptPrint: (paperMm) => hardwareSalesApi.receiptPrint(saleId, paperMm),
    receiptHtml: (paperMm) => hardwareSalesApi.receiptHtml(saleId, paperMm),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [saleId]);

  const pickCustomer = async (picked: Customer | null) => {
    setError(null);
    try {
      await setCustomer.mutateAsync({ saleId, customerId: picked?.id ?? null });
      const cart = useHardwareCartStore.getState();
      if (cart.pendingSale?.id === saleId) {
        cart.setCustomer(picked, cart.tier);
        cart.setPendingSale({ ...cart.pendingSale, signature: cartSignature({ ...useHardwareCartStore.getState() }) });
      }
      setCustomerOpen(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the customer.');
    }
  };

  const cancel = async () => {
    try {
      await voidSale.mutateAsync({ saleId });
      setVoiding(false);
      onCancelled();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not cancel the sale.');
    }
  };

  const printA4 = async () => {
    try {
      await printHtml(await hardwareSalesApi.invoiceA4(saleId));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not open the invoice.');
    }
  };

  const untouched = !!sale && sale.status === 'unpaid' && sale.payments.length === 0 && sale.on_account_paise === 0;

  return (
    <View style={styles.container}>
      <TopBar title="Payment" subtitle={sale?.number} onBack={sale?.status === 'voided' ? onCancelled : onBack} />
      <QueryState query={query} isEmpty={!sale} emptyText="Sale not found.">
        {sale ? (
          <ScrollView contentContainerStyle={styles.body}>
            {sale.status !== 'voided' ? (
              <View style={styles.customer}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.customerTitle} numberOfLines={1}>{sale.customer ? sale.customer.name : 'Walk-in customer'}</Text>
                  <Text style={styles.customerMeta} numberOfLines={1}>
                    {sale.customer ? [sale.customer.phone, sale.customer.gstin ? `GSTIN ${sale.customer.gstin}` : null].filter(Boolean).join(' · ') : 'Add a customer for an account or a GST invoice'}
                  </Text>
                </View>
                {sale.on_account_paise === 0 ? (
                  <Button title={sale.customer ? 'Change' : 'Add customer'} variant="secondary" size="sm" onPress={() => setCustomerOpen(true)} />
                ) : null}
                <Button title="A4 invoice" variant="secondary" size="sm" onPress={printA4} />
              </View>
            ) : null}
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <PayPanel
              sale={asTenderSale(sale)}
              api={api}
              onDone={onDone}
              extraTenders={<OnAccountTender sale={sale} onCharged={refresh} />}
              manualModes={MANUAL_MODES}
              summary={
                <View style={styles.summary}>
                  {sale.lines.map((l) => (
                    <Row key={l.id} label={`${qtyText(l.quantity, l.unit)} × ${l.name}${l.size_spec ? ` ${l.size_spec}` : ''} @ ${money(l.unit_price_paise)}`} value={money(l.line_total_paise)} />
                  ))}
                  <View style={styles.rule} />
                  <Row label="Subtotal" value={money(sale.subtotal_paise)} />
                  {sale.discount_paise > 0 ? <Row label="Discount" value={`−${money(sale.discount_paise)}`} /> : null}
                  <Row label="Taxable value" value={money(sale.taxable_paise)} />
                  {sale.is_interstate ? <Row label="IGST" value={money(sale.igst_paise)} /> : (
                    <>
                      <Row label="CGST" value={money(sale.cgst_paise)} />
                      <Row label="SGST" value={money(sale.sgst_paise)} />
                    </>
                  )}
                  {sale.round_off_paise !== 0 ? <Row label="Round off" value={money(sale.round_off_paise)} /> : null}
                  <Row label="Total" value={money(sale.total_paise)} strong />
                  {sale.on_account_paise > 0 ? <Row label="On account" value={money(sale.on_account_paise)} /> : null}
                  {sale.status === 'partially_paid' ? <Row label="Balance due" value={money(sale.balance_due_paise)} strong /> : null}
                </View>
              }
            />
            {untouched ? <Button title="Cancel this sale" variant="ghost" onPress={() => setVoiding(true)} /> : null}
            {sale.status === 'voided' ? <Text style={styles.voided}>This sale was cancelled. Its goods are back in stock.</Text> : null}
          </ScrollView>
        ) : null}
      </QueryState>

      <CustomerSheet visible={customerOpen} current={sale?.customer ? asCustomer(sale.customer) : undefined}
        onClose={() => setCustomerOpen(false)} onPick={(c) => void pickCustomer(c)} busy={setCustomer.isPending} />

      <Modal centered visible={voiding} onClose={() => setVoiding(false)} title="Cancel this sale?" subtitle={sale?.number}
        footer={
          <>
            <Button title="No, keep it" variant="secondary" onPress={() => setVoiding(false)} />
            <Button title="Yes, cancel" variant="danger" onPress={cancel} loading={voidSale.isPending} />
          </>
        }>
        <Text style={styles.customerMeta}>The invoice is cancelled and its goods go back into stock. They stay in the cart, so you can change the sale.</Text>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  body: { padding: spacing.lg, gap: spacing.md, maxWidth: 760, width: '100%', alignSelf: 'center' },
  customer: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.lg, borderRadius: radii.lg,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.surfaceBorder,
  },
  customerTitle: { ...typography.bodyBold, color: colors.text },
  customerMeta: { ...typography.caption, color: colors.textSecondary },
  summary: { gap: spacing.xs, marginVertical: spacing.sm },
  rule: { height: 1, backgroundColor: colors.surfaceBorder, marginVertical: spacing.xs },
  tender: { gap: spacing.sm, padding: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.surfaceBorder, marginTop: spacing.sm },
  tenderTitle: { ...typography.bodyBold, color: colors.text },
  tenderMeta: { ...typography.caption, color: colors.textSecondary },
  tenderRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, flexWrap: 'wrap' },
  voided: { ...typography.caption, color: colors.danger, textAlign: 'center' },
  error: { ...typography.caption, color: colors.danger, fontFamily: fonts.semibold },
});
