import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, colors, Modal, spacing, typography } from '@repo/shared-ui';
import { formatPaiseToRupees } from '@repo/shared-utils';
import { useDeviceStore } from '../stores/deviceStore';
import { useOfflineStore } from './offlineStore';
import { printSale } from './printSale';
import type { OfflineSale } from './types';

const STATUS = { stored: 'Sent', review: 'Sent. The owner has to check it.', unreadable: 'The server could not read it. Kept here; tell support.' };
const TENDER = { cash: 'Cash', upi: 'UPI', card: 'Card' };

const time = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The sales this till made without the internet: what is still waiting, then the last week's, each with a reprint. */
export const OfflineSalesSheet: React.FC<{ visible: boolean; onClose: () => void }> = ({ visible, onClose }) => {
  const branchId = useDeviceStore((s) => s.device?.branchId);
  const unsent = useOfflineStore((s) => s.unsent);
  const sent = useOfflineStore((s) => s.sent);
  const [error, setError] = useState<string | null>(null);
  const rows = [...unsent, ...sent].filter((s) => s.branch_id === branchId);

  const print = async (sale: OfflineSale) => {
    setError(null);
    try {
      await printSale(sale);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not print.');
    }
  };

  return (
    <Modal visible={visible} onClose={onClose} title="Offline sales" subtitle="Sales billed on this till while there was no internet.">
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {rows.length === 0 ? <Text style={styles.meta}>None yet.</Text> : null}
      {rows.slice(0, 100).map((sale) => (
        <View key={sale.client_sale_id} style={styles.row}>
          <View style={{ flex: 1 }}>
            <Text style={styles.number}>{sale.bill_number}</Text>
            <Text style={styles.meta}>
              {time(sale.sold_at)} · {TENDER[sale.payment.mode]} {formatPaiseToRupees(sale.grand_total_paise)}
            </Text>
            <Text style={[styles.meta, { color: !sale.sent ? colors.warning : sale.sent.result === 'stored' ? colors.success : colors.danger }]}>
              {sale.sent ? STATUS[sale.sent.result] : 'Waiting to be sent'}
            </Text>
          </View>
          <Button title="Reprint" variant="secondary" size="sm" onPress={() => void print(sale)} accessibilityLabel={`Reprint ${sale.bill_number}`} />
        </View>
      ))}
    </Modal>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md,
    borderBottomWidth: 1, borderBottomColor: colors.surfaceBorder,
  },
  number: { ...typography.bodyBold, color: colors.text },
  meta: { ...typography.caption, color: colors.textSecondary },
  error: { ...typography.caption, color: colors.danger },
});
