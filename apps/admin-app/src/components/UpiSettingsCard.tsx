import React, { useEffect, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { Button, Card, colors, Input, spacing, typography } from '@repo/shared-ui';
import { ApiError, useBranches, useUpdateBranchUpi } from '@repo/api-client';

const UPI_ID = /^[\w.-]+@[\w.-]+$/;

/** The UPI ID customers pay into when they scan the QR at the counter. One per branch; only the owner changes it. */
export const UpiSettingsCard: React.FC<{ branchId: string; canEdit: boolean }> = ({ branchId, canEdit }) => {
  const query = useBranches();
  const update = useUpdateBranchUpi();
  const branch = query.data?.find((b) => b.id === branchId);
  const savedVpa = branch?.upi_vpa ?? '';
  const savedName = branch?.upi_payee_name ?? '';
  const [vpa, setVpa] = useState('');
  const [payeeName, setPayeeName] = useState('');
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    setVpa(savedVpa);
    setPayeeName(savedName);
  }, [branchId, savedVpa, savedName]);

  if (!branch) return query.isError ? <Text style={styles.error}>Could not load the UPI ID.</Text> : null;

  const typed = vpa.trim();
  const invalid = typed !== '' && !UPI_ID.test(typed);
  const changed = typed !== savedVpa || payeeName.trim() !== savedName;

  const save = async () => {
    setMessage(null);
    try {
      await update.mutateAsync({ branchId, vpa: typed, payeeName });
      setMessage({ text: typed ? 'Saved. Pay ₹1 with the QR at the counter to check the money reaches you.' : 'Saved. The QR is switched off.' });
    } catch (e) {
      setMessage({ text: e instanceof ApiError ? e.message : 'Could not save. Try again.', error: true });
    }
  };

  return (
    <Card style={styles.card}>
      <Input label="UPI ID" value={vpa} onChangeText={(v) => { setVpa(v); setMessage(null); }} placeholder="yourshop@bank" autoCapitalize="none" autoCorrect={false}
        editable={canEdit} error={invalid ? 'A UPI ID looks like yourshop@bank' : undefined} />
      <Input label="Name shown to the customer" value={payeeName} onChangeText={(v) => { setPayeeName(v); setMessage(null); }} placeholder={branch.name} editable={canEdit} />
      {canEdit ? (
        <Button title="Save" onPress={() => void save()} disabled={!changed || invalid} loading={update.isPending} />
      ) : (
        <Text style={styles.sub}>Only the owner can change the UPI ID.</Text>
      )}
      {message ? <Text style={message.error ? styles.error : styles.sub}>{message.text}</Text> : null}
    </Card>
  );
};

const styles = StyleSheet.create({
  card: { marginBottom: spacing.xl, gap: spacing.md },
  sub: { ...typography.caption, color: colors.textSecondary },
  error: { ...typography.caption, color: colors.danger },
});
