import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, spacing, typography } from '@repo/shared-ui';
import { KitchenScreen } from '../screens/KitchenScreen';
import { kitchenOffMessage } from '../kitchenPlan';
import { useKitchenPlan } from '../plan';
import { Icon } from './Icon';
import { TopBar } from './TopBar';

/**
 * Kitchen staff's home in a restaurant or café: the kitchen display, or, when the business's kitchen mode is printed KOTs or
 * none at all, why there is nothing to show (the server refuses their ticket list then). Lock signs them out.
 */
export const KitchenHome: React.FC = () => {
  const plan = useKitchenPlan();
  if (!plan.loaded || plan.screen) return <KitchenScreen />;
  return (
    <View style={styles.container}>
      <TopBar title="Kitchen" />
      <View style={styles.body}>
        <Icon name="monitor" size={40} color={colors.textMuted} />
        <Text style={styles.title}>No kitchen screen</Text>
        <Text style={styles.text}>{kitchenOffMessage(plan.mode)}</Text>
        <Text style={styles.text}>If that is not what you expected, ask the owner. Tap Lock to sign out.</Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, gap: spacing.md },
  title: { ...typography.h2, color: colors.text, textAlign: 'center' },
  text: { ...typography.body, color: colors.textSecondary, textAlign: 'center', maxWidth: 460 },
});
