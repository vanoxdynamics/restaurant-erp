import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, colors, radii, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import { ApiError, apiClient, type PaymentScope, type UpiQr } from '@repo/api-client';
import { qrRuns } from '../retailkit/qrRuns';

/** Whole pixels per module: fractions would leave hairline gaps that a camera can trip over. */
const TARGET_WIDTH = 240;
const QUIET_ZONE = 4;

export const QrCode: React.FC<{ rows: string[] }> = ({ rows }) => {
  const cell = Math.max(3, Math.floor(TARGET_WIDTH / (rows.length + QUIET_ZONE * 2)));
  const lines = useMemo(() => rows.map(qrRuns), [rows]);
  return (
    <View style={[styles.qr, { padding: cell * QUIET_ZONE }]} accessibilityRole="image" accessibilityLabel="UPI QR code">
      {lines.map((runs, y) => (
        <View key={y} style={styles.qrRow}>
          {runs.map((run, x) => (
            <View key={x} style={{ width: run.length * cell, height: cell, backgroundColor: run.dark ? '#000000' : '#FFFFFF' }} />
          ))}
        </View>
      ))}
    </View>
  );
};

/**
 * The QR a customer scans to pay the shop's own UPI ID, for a payment keyed in by hand. It takes no part in recording the
 * payment: the cashier checks the money arrived and types the UTR.
 */
export const UpiQrCard: React.FC<{ scope: PaymentScope; id: string; amountPaise: number; disabled?: boolean }> = ({ scope, id, amountPaise, disabled }) => {
  const [qr, setQr] = useState<UpiQr | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A code for another amount must never stay on the screen.
  useEffect(() => {
    setQr(null);
    setError(null);
  }, [scope, id, amountPaise]);

  const show = async () => {
    setError(null);
    setLoading(true);
    try {
      setQr(await apiClient.getUpiQr(scope, id, amountPaise));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not make the QR. Try again.');
    } finally {
      setLoading(false);
    }
  };

  if (qr && qr.amount_paise === amountPaise) {
    return (
      <View style={styles.box}>
        <QrCode rows={qr.qr_rows} />
        <Text style={styles.amount}>{formatPaiseToRupees(qr.amount_paise)}</Text>
        <Text style={styles.hint}>Paying {qr.payee}. Check that the money has arrived, then enter its UTR below.</Text>
      </View>
    );
  }
  return (
    <>
      <Button title="Show UPI QR" variant="secondary" onPress={() => void show()} loading={loading} disabled={disabled || amountPaise <= 0} />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </>
  );
};

const styles = StyleSheet.create({
  box: { alignItems: 'center', gap: spacing.sm },
  qr: { backgroundColor: '#FFFFFF', borderRadius: radii.md, overflow: 'hidden' },
  qrRow: { flexDirection: 'row' },
  amount: { ...typography.bodyBold, color: colors.text },
  hint: { ...typography.caption, color: colors.textMuted, textAlign: 'center' },
  error: { ...typography.caption, color: colors.danger },
});
