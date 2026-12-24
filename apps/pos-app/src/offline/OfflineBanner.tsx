import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, fonts, radii, spacing, typography } from '@repo/shared-ui';
import { Icon } from '../components/Icon';
import { OfflineSalesSheet } from './OfflineSalesSheet';
import { useOfflineMode } from './useOfflineMode';

const sales = (n: number) => `${n} offline ${n === 1 ? 'sale' : 'sales'}`;

/** Whether the till is offline and what it still holds. Nothing at all while everything is normal. Tapping lists the sales. */
export const OfflineBanner: React.FC = () => {
  const { offline, online, enabled, stop, waiting, sending, sendError } = useOfflineMode();
  const [open, setOpen] = useState(false);
  if (!offline && !waiting) return null;

  let text: string;
  let bad = false;
  if (offline && !online) {
    if (!enabled) text = 'No internet connection. Sales cannot be billed until it is back.';
    else if (stop) text = stop;
    else text = 'No internet. Bills are saved on this till and sent when it is back.';
    bad = !enabled || !!stop;
    if (waiting) text += ` ${sales(waiting)} waiting.`;
  } else if (sendError) {
    text = sendError;
    bad = true;
  } else if (waiting) {
    text = sending ? `Sending ${sales(waiting)}…` : `${sales(waiting)} waiting to be sent.`;
  } else {
    text = 'The internet is back. Finish this sale; then sign in again.';
  }
  const color = bad ? colors.danger : colors.warning;

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`${text} Show offline sales`}
        style={[styles.banner, bad ? { backgroundColor: colors.dangerBg } : null]}
      >
        <Icon name={bad ? 'alert-triangle' : 'wifi-off'} size={16} color={color} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.text, { color }]}>{text}</Text>
        </View>
      </Pressable>
      <OfflineSalesSheet visible={open} onClose={() => setOpen(false)} />
    </>
  );
};

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginHorizontal: spacing.lg, marginTop: spacing.md,
    padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.warningBg,
  },
  text: { ...typography.caption, fontFamily: fonts.semibold },
});
