import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button } from './Button';
import { colors, radii, spacing, typography } from './theme';

export interface AccessLockScreenProps {
  /** The server's own message: it says as much as this person may know. */
  message: string;
  /** Whom to call, when the server says (owners only). */
  supportContact?: string;
  /** What the last "Try again" found, when the business is still locked or could not be checked. */
  note?: string | null;
  checking?: boolean;
  onTryAgain: () => void;
  /** Left out when there is no one to sign out (a shared device nobody has signed in to). */
  onSignOut?: () => void;
}

/**
 * Shown instead of the whole app while the business is locked (suspended, or its subscription has ended). It only explains: the
 * server is what refuses a locked business.
 */
export const AccessLockScreen: React.FC<AccessLockScreenProps> = ({ message, supportContact, note, checking, onTryAgain, onSignOut }) => (
  <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
    <View style={styles.card} accessibilityRole="alert">
      <Text style={styles.title}>This account is locked</Text>
      <Text style={styles.message}>{message}</Text>
      {supportContact ? (
        <View style={styles.support}>
          <Text style={styles.supportLabel}>Support</Text>
          <Text style={styles.supportContact} selectable>
            {supportContact}
          </Text>
        </View>
      ) : null}
      {note ? (
        <Text style={styles.note} accessibilityLiveRegion="polite">
          {note}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button title="Try again" size="lg" onPress={onTryAgain} loading={checking} />
        {onSignOut ? <Button title="Sign out" variant="ghost" onPress={onSignOut} disabled={checking} /> : null}
      </View>
    </View>
  </ScrollView>
);

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { flexGrow: 1, justifyContent: 'center', padding: spacing.xl },
  card: {
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    padding: spacing.xxl,
  },
  title: { ...typography.h1, color: colors.text },
  message: { ...typography.body, color: colors.text, marginTop: spacing.sm },
  support: { marginTop: spacing.lg, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surfaceLight },
  supportLabel: { ...typography.caption, color: colors.textSecondary },
  supportContact: { ...typography.bodyBold, color: colors.text },
  note: { ...typography.caption, color: colors.textSecondary, marginTop: spacing.lg },
  actions: { marginTop: spacing.xl, gap: spacing.sm },
});
