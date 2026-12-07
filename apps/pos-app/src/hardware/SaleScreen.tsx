import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, type TextInputInstance, useWindowDimensions, View } from 'react-native';
import { Button, colors, fonts, Input, Modal, radii, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees, StaffRole } from '@repo/shared-utils';
import {
  ApiError, Customer, HardwarePriceTier, HardwareProduct, hardwareAccountsApi, hardwareApi, newIdempotencyKey, toPaise, toRupees,
  useCreateHardwareSale, useHardwareCategories, useHardwareSearch, useSaveHardwareEstimate, useVoidHardwareSale,
} from '@repo/api-client';
import { CashDayBanner, cashButtonLabel, useCounterCashDay } from '../components/CashDayBanner';
import { Choice } from '../components/Choice';
import { CustomerSheet } from '../components/CustomerSheet';
import { Icon } from '../components/Icon';
import { QueryState } from '../components/QueryState';
import { TopBar } from '../components/TopBar';
import { useDeviceStore } from '../stores/deviceStore';
import { useSessionStore } from '../stores/sessionStore';
import {
  belowFloor, cartSignature, cartTotals, hasDiscount, HardwareCartLine, lineNet, qtyText, useHardwareCartStore,
} from './hardwareCartStore';
import { QuantitySheet } from './QuantitySheet';

const money = (paise: number) => formatPaiseToRupees(paise);

export interface SaleScreenProps {
  onSale: (saleId: string) => void;
  onEstimates: () => void;
  onAccounts: () => void;
  onReturns: () => void;
  onToday: () => void;
  onPrinter: () => void;
  onDayEnd: () => void;
}

const typedDecimal = (raw: string, places: number) => {
  let v = raw.replace(/[^0-9.]/g, '');
  const dot = v.indexOf('.');
  if (dot >= 0) v = v.slice(0, dot + 1) + v.slice(dot + 1).replace(/\./g, '').slice(0, places);
  return v.startsWith('.') ? `0${v}` : v;
};

/**
 * The hardware shop counter, search-first because most hardware has no barcode. Typing lists products (name, size, price per
 * base unit and stock); a keyboard scanner's code followed by Enter adds the unit the code belongs to. Tapping a product opens
 * the quantity sheet. The customer is chosen at the top: a wholesale account reprices the cart. "Bill" makes the invoice;
 * "Save as estimate" makes a quotation instead.
 */
export const SaleScreen: React.FC<SaleScreenProps> = ({ onSale, onEstimates, onAccounts, onReturns, onToday, onPrinter, onDayEnd }) => {
  const role = useSessionStore((s) => s.user?.role);
  const manager = role === StaffRole.OWNER || role === StaffRole.MANAGER;
  const device = useDeviceStore((s) => s.device)!;
  const cashDay = useCounterCashDay();
  const createSale = useCreateHardwareSale();
  const voidSale = useVoidHardwareSale();
  const saveEstimate = useSaveHardwareEstimate();
  const cart = useHardwareCartStore();
  const { lines, billDiscountPaise, discountReason, customer, tier, pendingSale, estimate } = cart;
  const unchanged = !!pendingSale && pendingSale.signature === cartSignature(cart);
  const wide = useWindowDimensions().width >= 900;

  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [categoryId, setCategoryId] = useState<string | undefined>();
  const [picking, setPicking] = useState<{ product: HardwareProduct; unit?: string } | null>(null);
  const [editing, setEditing] = useState<HardwareCartLine | null>(null);
  const [edit, setEdit] = useState({ quantity: '', rate: '', discount: '' });
  const [billOpen, setBillOpen] = useState(false);
  const [billText, setBillText] = useState('');
  const [customerOpen, setCustomerOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [estimateOpen, setEstimateOpen] = useState(false);
  const [party, setParty] = useState({ name: '', phone: '' });
  const [pinFor, setPinFor] = useState<'bill' | 'estimate' | null>(null);
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [saleKey, setSaleKey] = useState(newIdempotencyKey);
  const searchRef = useRef<TextInputInstance>(null);

  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);
  const products = useHardwareSearch({ q: term || undefined, category_id: categoryId, branch_id: device.branchId });
  const categories = useHardwareCategories();

  const totals = cartTotals(lines, billDiscountPaise);
  const discounted = hasDiscount(lines, billDiscountPaise);
  const needsPin = lines.some(belowFloor);

  const changed = () => {
    setSaleKey(newIdempotencyKey());
    setMessage(null);
  };

  /** Prices follow the tier: lines still at their list price take the new tier's price; changed rates stay. */
  const reprice = async (next: HardwarePriceTier) => {
    const state = useHardwareCartStore.getState();
    for (const line of state.lines) {
      if (line.price_paise !== line.list_price_paise) continue;
      try {
        const product = await hardwareApi.product(line.product_id, device.branchId);
        const o = product.options.find((x) => x.unit === line.unit);
        if (!o) continue;
        const list = toPaise(String(next === 'wholesale' ? o.wholesale_price : o.retail_price));
        const floor = next === 'wholesale' ? o.wholesale_floor : o.retail_floor;
        useHardwareCartStore.setState((s) => ({
          lines: s.lines.map((l) => (l.key === line.key
            ? { ...l, list_price_paise: list, price_paise: list, floor_paise: floor === undefined ? undefined : toPaise(String(floor)) } : l)),
        }));
      } catch {
        // keep the line as it is; the server prices the invoice anyway
      }
    }
  };

  const pickCustomer = async (picked: Customer | null) => {
    setCustomerOpen(false);
    let nextTier: HardwarePriceTier = 'retail';
    if (picked) {
      try {
        const account = await hardwareAccountsApi.get(picked.id);
        if (account.exists && account.is_active) nextTier = account.price_tier;
      } catch {
        nextTier = 'retail';
      }
    }
    cart.setCustomer(picked, nextTier);
    if (nextTier !== tier) await reprice(nextTier);
    changed();
  };

  const switchTier = async (next: HardwarePriceTier) => {
    if (next === tier) return;
    cart.setTier(next);
    await reprice(next);
    changed();
  };

  const submitSearch = async () => {
    const code = search.trim();
    if (!code || /\s/.test(code)) return;
    try {
      const found = await hardwareApi.lookup(code, device.branchId);
      setSearch('');
      setTerm('');
      setPicking({ product: found.product, unit: found.unit.unit });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        const list = products.data ?? [];
        if (list.length === 1) {
          setPicking({ product: list[0] });
          setSearch('');
        } else if (list.length === 0) setMessage({ text: `Nothing matches ${code}.`, error: true });
      } else setMessage({ text: 'Could not look up the code.', error: true });
    }
  };

  const openEdit = (line: HardwareCartLine) => {
    setEditing(line);
    setEdit({ quantity: line.quantity, rate: toRupees(line.price_paise), discount: line.line_discount_paise ? toRupees(line.line_discount_paise) : '' });
  };

  const saveEdit = () => {
    if (!editing) return;
    const n = Number(edit.quantity) || 0;
    if (n <= 0) cart.remove(editing.key);
    else cart.update(editing.key, { quantity: String(n), price_paise: toPaise(edit.rate || '0'), line_discount_paise: toPaise(edit.discount || '0') });
    setEditing(null);
    changed();
  };

  const cartInput = (approverPin?: string) => ({
    branch_id: device.branchId,
    lines: lines.map((l) => ({
      product_id: l.product_id, unit: l.unit, quantity: l.quantity, line_discount_paise: l.line_discount_paise,
      unit_price_paise: l.price_paise !== l.list_price_paise ? l.price_paise : undefined,
    })),
    bill_discount_paise: billDiscountPaise,
    discount_reason: discounted ? discountReason : undefined,
    customer_id: customer?.id,
    price_tier: tier,
    approver_pin: approverPin,
  });

  const failed = (e: unknown, kind: 'bill' | 'estimate', approverPin?: string) => {
    if (e instanceof ApiError && e.code === 'approval_required') {
      setPinFor(kind);
      setPin('');
      setMessage({ text: approverPin ? 'That PIN was not accepted. Ask a manager.' : 'A rate below the lowest price or a large discount needs a manager.', error: true });
      return;
    }
    setPinFor(null);
    setMessage({ text: e instanceof ApiError ? e.message : 'Something went wrong. Try again.', error: true });
  };

  const bill = async (approverPin?: string) => {
    if (!lines.length) return;
    if (pendingSale && unchanged) return onSale(pendingSale.id);
    if (discounted && !discountReason.trim()) {
      setMessage({ text: 'Enter the reason for the discount first.', error: true });
      return;
    }
    if (pendingSale) {
      try {
        await voidSale.mutateAsync({ saleId: pendingSale.id, reason: 'Cart changed before payment; billed again' });
      } catch (e) {
        const gone = e instanceof ApiError && (e.status === 404 || (e.code === 'refund_required' && e.details?.status === 'voided'));
        if (!gone) {
          setMessage({ text: `Invoice ${pendingSale.number ?? ''} already has a payment or account charge on it. Resume payment to finish it.`, error: true });
          return;
        }
      }
      cart.setPendingSale(null);
    }
    const key = approverPin ? newIdempotencyKey() : saleKey;
    try {
      const sale = await createSale.mutateAsync({ idempotencyKey: key, input: { ...cartInput(approverPin), client_sale_id: key } });
      cart.setPendingSale({ id: sale.id, number: sale.number, signature: cartSignature(useHardwareCartStore.getState()) });
      setSaleKey(newIdempotencyKey());
      setPinFor(null);
      setCartOpen(false);
      onSale(sale.id);
    } catch (e) {
      failed(e, 'bill', approverPin);
    }
  };

  const saveAsEstimate = async (approverPin?: string) => {
    if (!lines.length) return;
    if (discounted && !discountReason.trim()) {
      setMessage({ text: 'Enter the reason for the discount first.', error: true });
      return;
    }
    try {
      const saved = await saveEstimate.mutateAsync({
        id: estimate?.id,
        idempotencyKey: approverPin ? newIdempotencyKey() : saleKey,
        input: {
          ...cartInput(approverPin),
          // A walk-in quote keeps the name and phone it was saved with when it is updated.
          party_name: customer ? undefined : party.name || estimate?.party_name,
          party_phone: customer ? undefined : party.phone || estimate?.party_phone,
        },
      });
      cart.clear();
      setEstimateOpen(false);
      setPinFor(null);
      setParty({ name: '', phone: '' });
      setSaleKey(newIdempotencyKey());
      setMessage({ text: `Estimate ${saved.number} saved (${money(saved.total_paise)}). Find it under Estimates.` });
    } catch (e) {
      setEstimateOpen(false);
      failed(e, 'estimate', approverPin);
    }
  };

  const busy = createSale.isPending || voidSale.isPending || saveEstimate.isPending;

  const cartPanel = (
    <View style={styles.cart}>
      <Pressable onPress={() => setCustomerOpen(true)} accessibilityRole="button" style={styles.customer}>
        <View style={{ flex: 1 }}>
          <Text style={styles.cartName} numberOfLines={1}>{customer ? customer.name : 'Walk-in customer'}</Text>
          <Text style={styles.cartMeta} numberOfLines={1}>
            {customer ? [customer.phone, customer.gstin ? `GSTIN ${customer.gstin}` : null].filter(Boolean).join(' · ') || 'Tap to change' : 'Tap to choose a customer'}
          </Text>
        </View>
        <Icon name="user" size={18} color={colors.textSecondary} />
      </Pressable>
      <View style={styles.tierRow}>
        <Choice label="Retail" selected={tier === 'retail'} onPress={() => void switchTier('retail')} />
        <Choice label="Wholesale" selected={tier === 'wholesale'} onPress={() => void switchTier('wholesale')} />
      </View>
      {estimate ? <Text style={styles.editingEstimate}>Editing estimate {estimate.number}</Text> : null}
      <ScrollView contentContainerStyle={{ gap: spacing.xs }}>
        {lines.length === 0 ? <Text style={styles.empty}>Search or scan to add goods.</Text> : null}
        {lines.map((line) => (
          <Pressable key={line.key} onPress={() => openEdit(line)} accessibilityRole="button" style={styles.cartLine}>
            <View style={{ flex: 1 }}>
              <Text style={styles.cartName} numberOfLines={2}>{line.name}{line.size_spec ? ` ${line.size_spec}` : ''}</Text>
              <Text style={styles.cartMeta}>
                {qtyText(line.quantity, line.unit)} × {money(line.price_paise)}
                {line.price_paise !== line.list_price_paise ? ` (list ${money(line.list_price_paise)})` : ''}
                {line.line_discount_paise ? ` · −${money(line.line_discount_paise)}` : ''}
              </Text>
              {manager && belowFloor(line) ? <Text style={styles.warnText}>Below the lowest price: needs a manager</Text> : null}
            </View>
            <Text style={styles.lineTotal}>{money(lineNet(line))}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <View style={styles.cartFoot}>
        {lines.length ? (
          <Pressable onPress={() => { setBillText(billDiscountPaise ? toRupees(billDiscountPaise) : ''); setBillOpen(true); }} accessibilityRole="button">
            <Text style={styles.link}>{billDiscountPaise ? `Bill discount −${money(billDiscountPaise)}` : 'Add a discount on the whole bill'}</Text>
          </Pressable>
        ) : null}
        {discounted ? (
          <Input label="Reason for the discount" value={discountReason} onChangeText={(v) => { cart.setDiscountReason(v); changed(); }} placeholder="e.g. Contractor rate" />
        ) : null}
        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>{totals.count} {totals.count === 1 ? 'line' : 'lines'} · {tier} prices</Text>
          <Text style={styles.total}>{money(totals.total)}</Text>
        </View>
        {needsPin && !manager ? <Text style={styles.warnText}>A rate is below the lowest price: a manager's PIN will be asked.</Text> : null}
        {message ? <Text style={[styles.message, message.error ? { color: colors.danger } : null]}>{message.text}</Text> : null}
        <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
          {lines.length && !pendingSale ? <Button title="Clear" variant="secondary" onPress={() => { cart.clear(); changed(); }} /> : null}
          {lines.length && !pendingSale ? (
            <Button title={estimate ? 'Update estimate' : 'Save as estimate'} variant="secondary" disabled={busy}
              onPress={() => (customer || estimate ? saveAsEstimate() : setEstimateOpen(true))} />
          ) : null}
          <Button
            title={!pendingSale ? 'Bill' : unchanged || !lines.length ? 'Resume payment' : 'Update bill'}
            onPress={() => (pendingSale && (unchanged || !lines.length) ? onSale(pendingSale.id) : bill())}
            disabled={(!lines.length && !pendingSale) || busy}
            loading={createSale.isPending || voidSale.isPending}
            style={{ flex: 1 }}
          />
        </View>
      </View>
    </View>
  );

  const actions = (
    <>
      <Button title="Estimates" variant="secondary" size="sm" onPress={onEstimates} />
      <Button title="Accounts" variant="secondary" size="sm" onPress={onAccounts} />
      <Button title="Returns" variant="secondary" size="sm" onPress={onReturns} />
      {manager ? <Button title="Today" variant="secondary" size="sm" onPress={onToday} /> : null}
      {wide ? <Button title="Printer" variant="secondary" size="sm" onPress={onPrinter} icon={<Icon name="printer" size={14} color={colors.text} />} /> : null}
      <Button title={cashButtonLabel(cashDay?.status)} variant="secondary" size="sm" onPress={onDayEnd} />
    </>
  );

  const list = products.data ?? [];
  const priceText = (p: HardwareProduct) => {
    const base = p.options[0];
    const value = base ? (tier === 'wholesale' ? base.wholesale_price : base.retail_price) : p.price;
    return `${money(toPaise(String(value)))}/${p.base_unit}`;
  };

  return (
    <View style={styles.container}>
      <TopBar
        title="Hardware shop"
        subtitle={device.branchName}
        right={wide ? <View style={styles.topActions}>{actions}</View> : undefined}
      />
      {/* On a handheld the buttons would squeeze out the title and Lock, so they get a row of their own. */}
      {!wide ? <View style={styles.actionRow}>{actions}</View> : null}
      <CashDayBanner onPress={onDayEnd} />
      {pendingSale ? (
        <Pressable onPress={() => (unchanged || !lines.length ? onSale(pendingSale.id) : bill())} accessibilityRole="button" style={styles.pendingBar}>
          <Text style={styles.pendingText}>
            {unchanged
              ? `Invoice ${pendingSale.number ?? ''} is waiting for payment. Tap to resume.`
              : `The cart has changed since invoice ${pendingSale.number ?? ''} was made. Tap "Update bill" to bill the whole cart.`}
          </Text>
        </Pressable>
      ) : null}

      <View style={[styles.body, wide ? { flexDirection: 'row' } : null]}>
        <View style={styles.items}>
          <View style={styles.searchBox}>
            <Icon name="search" size={18} color={colors.textSecondary} />
            <TextInput
              ref={searchRef}
              value={search}
              onChangeText={(v) => { setSearch(v); setMessage(null); }}
              onSubmitEditing={submitSearch}
              placeholder="Search name, size or code, or scan"
              placeholderTextColor={colors.textMuted}
              autoFocus={Platform.OS === 'web'}
              autoCorrect={false}
              autoCapitalize="none"
              blurOnSubmit={false}
              returnKeyType="search"
              accessibilityLabel="Search products"
              style={styles.searchInput}
            />
            {search ? (
              <Pressable onPress={() => setSearch('')} accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={8}>
                <Icon name="x" size={18} color={colors.textSecondary} />
              </Pressable>
            ) : null}
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsRow} contentContainerStyle={styles.chips}>
            <Choice label="All" selected={!categoryId} onPress={() => setCategoryId(undefined)} />
            {(categories.data ?? []).filter((c) => c.is_active).map((c) => (
              <Choice key={c.id} label={c.name} selected={categoryId === c.id} onPress={() => setCategoryId(categoryId === c.id ? undefined : c.id)} />
            ))}
          </ScrollView>
          {!wide && message ? <Text style={[styles.message, message.error ? { color: colors.danger } : null]}>{message.text}</Text> : null}
          <QueryState query={products} isEmpty={list.length === 0} emptyText={term ? 'No products match.' : 'No products yet. Add them in the admin app.'}>
            <ScrollView contentContainerStyle={{ paddingBottom: spacing.xl }} keyboardShouldPersistTaps="handled">
              {list.map((p) => {
                const stock = p.on_hand ?? 0;
                return (
                  <Pressable key={p.id} onPress={() => setPicking({ product: p })} accessibilityRole="button"
                    style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowName} numberOfLines={1}>{p.name}{p.size_spec ? ` · ${p.size_spec}` : ''}</Text>
                      <Text style={styles.rowMeta} numberOfLines={1}>
                        {[p.brand, p.options.length > 1 ? p.options.slice(1).map((o) => o.unit).join(', ') : null].filter(Boolean).join(' · ') || p.category_name}
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={styles.rowPrice}>{priceText(p)}</Text>
                      <Text style={[styles.rowStock, stock <= 0 ? { color: colors.danger } : null]}>
                        {stock <= 0 ? 'Out of stock' : `${qtyText(stock, p.base_unit)} in stock`}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </ScrollView>
          </QueryState>
        </View>
        {wide ? (
          <View style={styles.side}>{cartPanel}</View>
        ) : lines.length ? (
          <Pressable onPress={() => setCartOpen(true)} style={styles.cartBar} accessibilityRole="button">
            <Text style={styles.cartBarText}>{totals.count} {totals.count === 1 ? 'line' : 'lines'}</Text>
            <Text style={styles.cartBarTotal}>{money(totals.total)}</Text>
            <Text style={styles.cartBarText}>View and bill</Text>
          </Pressable>
        ) : null}
      </View>

      {!wide ? (
        <Modal visible={cartOpen} onClose={() => setCartOpen(false)} title="This sale">
          <View style={{ minHeight: 360 }}>{cartPanel}</View>
        </Modal>
      ) : null}

      <QuantitySheet
        product={picking?.product ?? null}
        initialUnit={picking?.unit}
        tier={tier}
        showFloor={manager}
        onClose={() => { setPicking(null); searchRef.current?.focus(); }}
        onAdd={(line) => { cart.add(line); changed(); }}
      />

      <CustomerSheet visible={customerOpen} current={customer ?? undefined} onClose={() => setCustomerOpen(false)} onPick={(c) => void pickCustomer(c)} />

      <Modal
        visible={!!editing}
        onClose={() => setEditing(null)}
        title={editing ? `${editing.name}${editing.size_spec ? ` ${editing.size_spec}` : ''}` : ''}
        subtitle={editing ? `Per ${editing.unit}; list price ${money(editing.list_price_paise)}` : undefined}
        footer={
          <>
            <Button title="Remove" variant="danger" onPress={() => { if (editing) cart.remove(editing.key); setEditing(null); changed(); }} />
            <Button title="Save" onPress={saveEdit} />
          </>
        }
      >
        <Input label={`Quantity (${editing?.unit ?? ''})`} value={edit.quantity} keyboardType="decimal-pad"
          onChangeText={(v) => setEdit((s) => ({ ...s, quantity: typedDecimal(v, 3) }))} />
        <Input label="Rate (₹)" value={edit.rate} keyboardType="decimal-pad" prefix="₹"
          onChangeText={(v) => setEdit((s) => ({ ...s, rate: typedDecimal(v, 2) }))} />
        <Input label="Discount on this line (₹)" value={edit.discount} keyboardType="decimal-pad" prefix="₹"
          onChangeText={(v) => setEdit((s) => ({ ...s, discount: typedDecimal(v, 2) }))} />
        {editing ? (
          <Text style={styles.message}>
            Line comes to {money(Math.max(0, Math.round(toPaise(edit.rate || '0') * (Number(edit.quantity) || 0)) - toPaise(edit.discount || '0')))}
          </Text>
        ) : null}
        {manager && editing?.floor_paise !== undefined ? <Text style={styles.message}>Lowest without a PIN: {money(editing.floor_paise)} per {editing.unit}</Text> : null}
      </Modal>

      <Modal
        visible={billOpen}
        onClose={() => setBillOpen(false)}
        title="Discount on the whole bill"
        footer={<Button title="Apply" onPress={() => { cart.setBillDiscount(toPaise(billText || '0')); setBillOpen(false); changed(); }} />}
      >
        <Input label="Amount off (₹)" value={billText} onChangeText={(v) => setBillText(typedDecimal(v, 2))} keyboardType="decimal-pad" prefix="₹" autoFocus />
        <Text style={styles.message}>More than 25% off needs a manager's PIN when you bill. Enter 0 to remove it.</Text>
      </Modal>

      <Modal
        visible={estimateOpen}
        onClose={() => setEstimateOpen(false)}
        title="Save as estimate"
        subtitle="Who is the quotation for? (optional)"
        footer={<Button title="Save estimate" onPress={() => saveAsEstimate()} loading={saveEstimate.isPending} />}
      >
        <Input label="Name" value={party.name} onChangeText={(v) => setParty((s) => ({ ...s, name: v }))} />
        <Input label="Phone" value={party.phone} onChangeText={(v) => setParty((s) => ({ ...s, phone: v.replace(/[^0-9+]/g, '') }))} keyboardType="phone-pad" />
      </Modal>

      <Modal
        visible={!!pinFor}
        onClose={() => setPinFor(null)}
        title="Manager approval"
        subtitle="A rate below the lowest price or a large discount needs a manager's PIN."
        footer={
          <Button
            title={pinFor === 'estimate' ? 'Approve and save estimate' : 'Approve and bill'}
            onPress={() => (pinFor === 'estimate' ? saveAsEstimate(pin) : bill(pin))}
            disabled={pin.length < 4}
            loading={busy}
          />
        }
      >
        <Input label="Manager PIN" value={pin} onChangeText={(v) => setPin(v.replace(/\D/g, ''))} secureTextEntry keyboardType="number-pad" maxLength={6} autoFocus />
        {message?.error ? <Text style={[styles.message, { color: colors.danger }]}>{message.text}</Text> : null}
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  topActions: { flexDirection: 'row', gap: spacing.xs, marginRight: spacing.sm, flexWrap: 'wrap' },
  pendingBar: { marginHorizontal: spacing.lg, marginTop: spacing.md, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.warningBg },
  pendingText: { ...typography.caption, color: colors.warning, fontFamily: fonts.semibold },
  body: { flex: 1 },
  items: { flex: 1, padding: spacing.lg, gap: spacing.sm },
  searchBox: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 48, paddingHorizontal: spacing.md,
    borderRadius: radii.md, borderWidth: 1, borderColor: colors.surfaceBorder, backgroundColor: colors.surface,
  },
  searchInput: { flex: 1, ...typography.body, color: colors.text, paddingVertical: spacing.sm, outlineStyle: 'none' } as never,
  actionRow: {
    flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm,
    backgroundColor: colors.surface,
  },
  // Without this the product list squeezes the chip row and cuts the chips off.
  chipsRow: { flexGrow: 0, flexShrink: 0 },
  chips: { gap: spacing.sm, paddingVertical: spacing.xs },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md, paddingHorizontal: spacing.sm,
    borderBottomWidth: 1, borderBottomColor: colors.surfaceBorder,
  },
  rowPressed: { backgroundColor: colors.primaryGlow },
  rowName: { ...typography.bodyBold, color: colors.text },
  rowMeta: { ...typography.caption, color: colors.textMuted },
  rowPrice: { ...typography.bodyBold, color: colors.text },
  rowStock: { ...typography.label, color: colors.textMuted },
  message: { ...typography.caption, color: colors.textSecondary, marginTop: spacing.xs },
  warnText: { ...typography.caption, color: colors.warning, fontFamily: fonts.semibold },
  side: { width: 420, borderLeftWidth: 1, borderLeftColor: colors.surfaceBorder, backgroundColor: colors.surface },
  cart: { flex: 1, padding: spacing.lg, gap: spacing.sm },
  customer: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md, borderRadius: radii.md,
    borderWidth: 1, borderColor: colors.surfaceBorder, backgroundColor: colors.background,
  },
  tierRow: { flexDirection: 'row', gap: spacing.sm },
  editingEstimate: { ...typography.caption, color: colors.primary, fontFamily: fonts.semibold },
  empty: { ...typography.body, color: colors.textMuted, textAlign: 'center', marginTop: spacing.xl },
  cartLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.surfaceBorder },
  cartName: { ...typography.bodyBold, color: colors.text },
  cartMeta: { ...typography.caption, color: colors.textSecondary },
  link: { ...typography.caption, color: colors.primary, fontFamily: fonts.semibold },
  lineTotal: { ...typography.bodyBold, minWidth: 80, textAlign: 'right', color: colors.text },
  cartFoot: { gap: spacing.sm, paddingTop: spacing.sm },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  totalLabel: { ...typography.caption, color: colors.textSecondary },
  total: { ...typography.h2, fontFamily: fonts.bold, color: colors.text },
  cartBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: spacing.md, padding: spacing.lg,
    borderRadius: radii.lg, backgroundColor: colors.primary,
  },
  cartBarText: { ...typography.bodyBold, color: colors.textInverse },
  cartBarTotal: { ...typography.h3, fontFamily: fonts.bold, color: colors.textInverse },
});
