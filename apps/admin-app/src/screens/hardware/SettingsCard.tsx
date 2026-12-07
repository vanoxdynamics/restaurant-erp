import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, Card, colors, Input, spacing, Switch, typography } from '@repo/shared-ui';
import { ApiError, useHardwareSettings, useUpdateHardwareSettings } from '@repo/api-client';

/**
 * The hardware shop's settings: whether prices include GST, rounding, the default GST rate for new products, how long an
 * estimate is valid, and the shop's GST state code (used when a branch has no GSTIN, to tell interstate sales).
 */
export const SettingsCard: React.FC<{ canEdit: boolean }> = ({ canEdit }) => {
  const query = useHardwareSettings();
  const update = useUpdateHardwareSettings();
  const s = query.data;
  const [inclusive, setInclusive] = useState(true);
  const [round, setRound] = useState(true);
  const [rate, setRate] = useState('');
  const [days, setDays] = useState('');
  const [state, setState] = useState('');
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    if (!s) return;
    setInclusive(s.prices_include_tax);
    setRound(s.round_to_rupee);
    setRate(String(s.default_tax_rate));
    setDays(String(s.estimate_valid_days));
    setState(s.state_code ?? '');
  }, [s]);

  if (!s) return query.isError ? <Text style={styles.error}>Could not load the hardware shop settings.</Text> : null;

  const save = async () => {
    setMessage(null);
    try {
      await update.mutateAsync({
        prices_include_tax: inclusive, round_to_rupee: round, default_tax_rate: rate || '18',
        estimate_valid_days: Math.min(365, Math.max(1, parseInt(days, 10) || 15)), state_code: state || null,
      });
      setMessage({ text: 'Saved.' });
    } catch (e) {
      setMessage({ text: e instanceof ApiError ? e.message : 'Could not save. Try again.', error: true });
    }
  };

  return (
    <Card style={styles.card}>
      <View style={styles.switchRow}>
        <Text style={styles.label}>Prices already include GST</Text>
        <Switch value={inclusive} onValueChange={canEdit ? setInclusive : () => undefined} />
      </View>
      <View style={styles.switchRow}>
        <Text style={styles.label}>Round the invoice to the nearest rupee</Text>
        <Switch value={round} onValueChange={canEdit ? setRound : () => undefined} />
      </View>
      <View style={styles.row}>
        <View style={styles.field}><Input label="GST rate for new products (%)" value={rate} onChangeText={setRate} keyboardType="decimal-pad" editable={canEdit} /></View>
        <View style={styles.field}><Input label="Estimates valid for (days)" value={days} onChangeText={setDays} keyboardType="number-pad" editable={canEdit} /></View>
        <View style={styles.field}><Input label="Shop's GST state code" value={state} onChangeText={(v) => setState(v.replace(/\D/g, '').slice(0, 2))} keyboardType="number-pad" placeholder="29" editable={canEdit} /></View>
      </View>
      <Text style={styles.sub}>The state code is used only when a branch has no GSTIN; it tells a sale to another state (IGST) from a local one.</Text>
      {message ? <Text style={[styles.sub, message.error ? { color: colors.danger } : null]}>{message.text}</Text> : null}
      {canEdit ? <Button title="Save" onPress={save} loading={update.isPending} /> : <Text style={styles.sub}>Only an owner or manager can change these.</Text>}
    </Card>
  );
};

const styles = StyleSheet.create({
  card: { gap: spacing.md },
  sub: { ...typography.caption, color: colors.textSecondary },
  label: { ...typography.body, color: colors.text, flex: 1 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  field: { flexBasis: 200, flexGrow: 1 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  error: { ...typography.caption, color: colors.danger },
});
