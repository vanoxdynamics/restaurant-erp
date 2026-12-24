import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, colors, Input, Modal, radii, spacing, typography } from '@repo/shared-ui';
import type { ReversalWay } from '../retailkit/reversal';

/** Reason and manager PIN for reversing a card/UPI payment, on this terminal or after voiding it on the card machine. */
export const ReverseSheet: React.FC<{
  payment: { id: string } | null;
  way: ReversalWay;
  subtitle: string;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (reason: string, pin: string) => void;
}> = ({ payment, way, subtitle, loading, error, onClose, onSubmit }) => {
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  useEffect(() => {
    setReason('');
    setPin('');
  }, [payment?.id]);
  const record = way === 'record';
  return (
    <Modal
      visible={payment !== null}
      onClose={onClose}
      title="Reverse payment"
      subtitle={subtitle}
      footer={
        <>
          <Button title="Back" variant="secondary" onPress={onClose} />
          <Button title={record ? 'It is voided, record it' : 'Void on terminal'} variant="danger" onPress={() => onSubmit(reason.trim(), pin)}
            disabled={reason.trim().length < 3} loading={loading} />
        </>
      }
    >
      {record ? (
        <Text style={styles.steps}>
          First void this payment on the card machine and keep the void slip. Recording it here does not return the money: it only
          takes the payment off the bill so it can be collected again.
        </Text>
      ) : null}
      <Input label="Reason" value={reason} onChangeText={setReason} placeholder="e.g. charged the wrong amount" />
      <View style={{ marginTop: spacing.md }}>
        <Input
          label="Manager PIN"
          value={pin}
          onChangeText={(v) => setPin(v.replace(/\D/g, '').slice(0, 6))}
          keyboardType="number-pad"
          secureTextEntry
          helper="Same day only, before the day-end settlement."
        />
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </Modal>
  );
};

const styles = StyleSheet.create({
  steps: { ...typography.caption, color: colors.warning, backgroundColor: colors.warningBg, padding: spacing.md, borderRadius: radii.md, marginBottom: spacing.md },
  error: { ...typography.caption, color: colors.danger, backgroundColor: colors.dangerBg, padding: spacing.md, borderRadius: radii.md, marginTop: spacing.md },
});
