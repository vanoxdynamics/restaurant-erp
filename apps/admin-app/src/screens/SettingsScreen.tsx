import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Card, colors, spacing, typography, fontFace } from '@repo/shared-ui';
import { useEntitlements, type BusinessSettings, type KitchenMode } from '@repo/api-client';
import { StaffRole } from '@repo/shared-utils';
import { BusinessProfileCard } from '../components/BusinessProfileCard';
import { OfflineBillingCard } from '../components/OfflineBillingCard';
import { UpiSettingsCard } from '../components/UpiSettingsCard';
import { SettingsCard as ApparelSettingsCard } from './apparel/SettingsCard';
import { SettingsCard as HardwareSettingsCard } from './hardware/SettingsCard';
import { Icon } from '../components/Icon';
import { useAuthStore } from '../stores/authStore';
import { BOTTOM_BAR_CLEARANCE } from '../layout';

const CATEGORY_NAMES: Record<string, string> = {
  restaurant: 'Restaurant',
  cafe: 'Café / QSR / Bakery',
  grocery: 'Grocery / Kirana',
  retail: 'General retail',
  apparel: 'Dress shop / Clothing',
  hardware: 'Hardware store',
};

/** What each switched-on feature means, in plain words. */
const FEATURES: { key: keyof BusinessSettings; title: string; text: string }[] = [
  { key: 'table_service', title: 'Tables', text: 'Take orders for customers seated at tables' },
  { key: 'kitchen_tickets', title: 'Kitchen tickets', text: 'Send orders to the kitchen to prepare' },
  { key: 'quick_sale', title: 'Quick sale', text: 'Bill a customer at the counter in a few taps' },
  { key: 'barcode', title: 'Barcodes', text: 'Scan item barcodes to add them to a bill' },
  { key: 'weighed_items', title: 'Loose items', text: 'Sell items by weight or quantity' },
  { key: 'tokens', title: 'Tokens', text: 'Give customers a token number for pickup' },
];

/** How a restaurant's or café's orders reach its kitchen; Vanox sets this from the platform console. */
const KITCHEN_CATEGORIES = ['restaurant', 'cafe'];
const KITCHEN: Record<KitchenMode, { icon: 'printer' | 'monitor' | 'shopping-bag'; title: string; text: string }> = {
  none: { icon: 'shopping-bag', title: 'POS only, no KOT', text: 'Orders are billed at the counter; nothing is sent to the kitchen' },
  print: { icon: 'printer', title: 'Printed KOTs', text: 'Each order prints a kitchen ticket (KOT) at the counter' },
  screen: { icon: 'monitor', title: 'Kitchen screen', text: 'Orders appear on the kitchen display; the kitchen marks them ready' },
};

/** Shops with one counter and no kitchen: the only ones whose tills can bill by themselves. */
const OFFLINE_CATEGORIES = ['grocery', 'retail'];

/** The business's settings. Your own account (name, branch, signing out) is in Profile, behind the avatar. */
export const SettingsScreen: React.FC = () => {
  const { currentUser, activeBranchId, activeBranchName } = useAuthStore();
  const business = useEntitlements().data;
  const canEdit = currentUser?.role === StaffRole.OWNER || currentUser?.role === StaffRole.MANAGER;
  const kitchenType = !!business && KITCHEN_CATEGORIES.includes(business.category);
  const kitchen = kitchenType ? KITCHEN[business.kitchen_mode] : null;
  const enabled = business ? FEATURES.filter((f) => business.settings[f.key] && !(kitchenType && f.key === 'kitchen_tickets')) : [];

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={[typography.h1, { color: colors.text, marginBottom: spacing.xl }]}>Settings</Text>

      <Text style={styles.sectionTitle}>Bill header</Text>
      <Text style={styles.sectionHelp}>The logo and name customers see at the top of every printed bill.</Text>
      <View style={styles.block}>
        <BusinessProfileCard canEdit={canEdit} />
      </View>

      {activeBranchId ? (
        <>
          <Text style={styles.sectionTitle}>UPI payments</Text>
          <Text style={styles.sectionHelp}>
            Where the money goes when a customer scans the QR at the counter{activeBranchName ? ` (${activeBranchName})` : ''}.
          </Text>
          <UpiSettingsCard branchId={activeBranchId} canEdit={currentUser?.role === StaffRole.OWNER} />
        </>
      ) : null}

      {activeBranchId && canEdit && business?.modules.includes('offline_billing') && OFFLINE_CATEGORIES.includes(business.category) ? (
        <>
          <Text style={styles.sectionTitle}>Offline billing</Text>
          <Text style={styles.sectionHelp}>For when the shop&apos;s internet is down.</Text>
          <OfflineBillingCard branchId={activeBranchId} isOwner={currentUser?.role === StaffRole.OWNER} />
        </>
      ) : null}

      {business?.category === 'apparel' ? (
        <>
          <Text style={styles.sectionTitle}>Dress shop</Text>
          <ApparelSettingsCard canEdit={currentUser?.role === StaffRole.OWNER || currentUser?.role === StaffRole.MANAGER} />
        </>
      ) : null}

      {business?.category === 'hardware' ? (
        <>
          <Text style={styles.sectionTitle}>Hardware shop</Text>
          <HardwareSettingsCard canEdit={currentUser?.role === StaffRole.OWNER || currentUser?.role === StaffRole.MANAGER} />
        </>
      ) : null}

      {business ? (
        <>
          <Text style={styles.sectionTitle}>Your business</Text>
          <Text style={styles.sectionHelp}>{CATEGORY_NAMES[business.category] ?? business.category}</Text>
          <Card style={styles.card}>
            {kitchen ? (
              <View style={styles.feature} accessibilityLabel={`Kitchen orders: ${kitchen.title}`}>
                <Icon name={kitchen.icon} size={16} color={colors.primary} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.label}>Kitchen orders: {kitchen.title}</Text>
                  <Text style={styles.sub}>{kitchen.text}</Text>
                </View>
              </View>
            ) : null}
            {enabled.length > 0 ? (
              enabled.map((f) => (
                <View key={f.key} style={styles.feature}>
                  <Icon name="check" size={16} color={colors.primary} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.label}>{f.title}</Text>
                    <Text style={styles.sub}>{f.text}</Text>
                  </View>
                </View>
              ))
            ) : kitchen ? null : (
              <Text style={styles.sub}>No extra features are switched on.</Text>
            )}
            <Text style={[styles.sub, styles.note]}>These are set for your plan. Contact Vanox support to change them.</Text>
          </Card>
        </>
      ) : null}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: BOTTOM_BAR_CLEARANCE,
  },
  sectionTitle: {
    ...typography.bodyBold,
    color: colors.text,
    ...fontFace.semibold,
  },
  sectionHelp: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 2,
    marginBottom: spacing.sm,
  },
  block: {
    marginBottom: spacing.xl,
  },
  card: {
    marginBottom: spacing.xl,
    gap: spacing.md,
  },
  feature: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  label: {
    ...typography.bodyBold,
    color: colors.text,
  },
  sub: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  note: {
    marginTop: spacing.xs,
    color: colors.textMuted,
  },
});
