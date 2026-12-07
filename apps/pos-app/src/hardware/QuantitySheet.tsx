import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, colors, fonts, Input, Modal, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import { HardwareProduct, HardwarePriceTier, HardwareUnitOption, toPaise, toRupees } from '@repo/api-client';
import { Choice } from '../components/Choice';
import { HardwareCartLine, qtyText } from './hardwareCartStore';

const money = (paise: number) => formatPaiseToRupees(paise);
const priceOf = (o: HardwareUnitOption, tier: HardwarePriceTier) => toPaise(String(tier === 'wholesale' ? o.wholesale_price : o.retail_price));
const floorOf = (o: HardwareUnitOption, tier: HardwarePriceTier) => {
  const f = tier === 'wholesale' ? o.wholesale_floor : o.retail_floor;
  return f === undefined ? undefined : toPaise(String(f));
};

export interface QuantitySheetProps {
  product: HardwareProduct | null;
  /** The unit to start on (a scanned box barcode starts on the box). */
  initialUnit?: string;
  tier: HardwarePriceTier;
  /** Managers see the floor price of the unit. */
  showFloor: boolean;
  onClose: () => void;
  onAdd: (line: Omit<HardwareCartLine, 'key' | 'line_discount_paise'>) => void;
}

/** Only digits and one dot, at most `places` decimals. */
const typed = (raw: string, places: number) => {
  let v = raw.replace(/[^0-9.]/g, '');
  const dot = v.indexOf('.');
  if (dot >= 0) v = places ? v.slice(0, dot + 1) + v.slice(dot + 1).replace(/\./g, '').slice(0, places) : v.slice(0, dot);
  return v.startsWith('.') ? `0${v}` : v;
};

/**
 * Opens when a product is tapped or scanned: unit chips (each with its price), the quantity (decimals only where the product
 * is sold loose or in a unit that splits), and the rate, which the cashier may change. Modelled on the grocery weight sheet.
 */
export const QuantitySheet: React.FC<QuantitySheetProps> = ({ product, initialUnit, tier, showFloor, onClose, onAdd }) => {
  const [unit, setUnit] = useState<string>('');
  const [quantity, setQuantity] = useState('1');
  const [rate, setRate] = useState('');

  const option = product?.options.find((o) => o.unit === unit) ?? product?.options[0];
  useEffect(() => {
    if (!product) return;
    const start = product.options.find((o) => o.unit === initialUnit) ?? product.options[0];
    setUnit(start?.unit ?? product.base_unit);
    setQuantity('1');
    setRate(start ? toRupees(priceOf(start, tier)) : '');
  }, [product, initialUnit, tier]);

  if (!product || !option) return null;
  const listPaise = priceOf(option, tier);
  const ratePaise = toPaise(rate || '0');
  const decimals = product.allow_fraction || !option.is_base ? 3 : 0;
  const n = Number(quantity) || 0;
  const base = Math.round(n * option.factor * 1000) / 1000;
  const wholeOnly = !product.allow_fraction && base !== Math.round(base);
  const floor = floorOf(option, tier);
  const mrp = option.mrp === undefined ? undefined : toPaise(String(option.mrp));
  const aboveMrp = mrp !== undefined && ratePaise > mrp;
  const valid = n > 0 && ratePaise > 0 && !wholeOnly && !aboveMrp;

  const pick = (o: HardwareUnitOption) => {
    setUnit(o.unit);
    setRate(toRupees(priceOf(o, tier)));
  };

  return (
    <Modal
      visible={!!product}
      onClose={onClose}
      title={product.name}
      subtitle={[product.size_spec, product.brand, product.on_hand !== undefined ? `${qtyText(product.on_hand, product.base_unit)} in stock` : null].filter(Boolean).join(' · ')}
      footer={
        <Button
          title={`Add ${n > 0 ? qtyText(n, option.unit) : ''} · ${money(Math.round(ratePaise * n))}`}
          disabled={!valid}
          onPress={() => {
            onAdd({
              product_id: product.id, name: product.name, size_spec: product.size_spec, unit: option.unit, factor: option.factor,
              base_unit: product.base_unit, allow_fraction: product.allow_fraction, quantity: String(n), list_price_paise: listPaise,
              price_paise: ratePaise, floor_paise: floor, on_hand: product.on_hand,
            });
            onClose();
          }}
        />
      }
    >
      <View style={styles.units}>
        {product.options.map((o) => (
          <Choice
            key={o.unit}
            label={`${o.unit}${o.is_base ? '' : ` (${o.factor} ${product.base_unit})`} · ${money(priceOf(o, tier))}`}
            selected={o.unit === option.unit}
            onPress={() => pick(o)}
          />
        ))}
      </View>
      <Input
        label={`Quantity (${option.unit})`}
        value={quantity}
        onChangeText={(v) => setQuantity(typed(v, decimals))}
        keyboardType={decimals ? 'decimal-pad' : 'number-pad'}
        autoFocus
        selectTextOnFocus
      />
      {!option.is_base && n > 0 ? <Text style={styles.hint}>= {qtyText(base, product.base_unit)}</Text> : null}
      {wholeOnly ? <Text style={styles.error}>This product is sold in whole {product.base_unit} only.</Text> : null}
      <Input
        label={`Rate per ${option.unit} (₹)`}
        value={rate}
        onChangeText={(v) => setRate(typed(v, 2))}
        keyboardType="decimal-pad"
        prefix="₹"
      />
      {ratePaise !== listPaise ? <Text style={styles.hint}>List price {money(listPaise)}{tier === 'wholesale' ? ' (wholesale)' : ''}</Text> : null}
      {aboveMrp ? <Text style={styles.error}>The rate may not exceed the MRP of {money(mrp!)}.</Text> : null}
      {showFloor && floor !== undefined ? (
        <Text style={[styles.hint, ratePaise < floor ? styles.warn : null]}>
          Lowest without a PIN: {money(floor)}{ratePaise < floor ? ' — this rate needs a manager' : ''}
        </Text>
      ) : null}
    </Modal>
  );
};

const styles = StyleSheet.create({
  units: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.md },
  hint: { ...typography.caption, color: colors.textSecondary, marginTop: -spacing.xs, marginBottom: spacing.sm },
  warn: { color: colors.warning, fontFamily: fonts.semibold },
  error: { ...typography.caption, color: colors.danger, marginBottom: spacing.sm },
});
