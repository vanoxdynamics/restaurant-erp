import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radii, spacing, fontFace } from '@repo/shared-ui';
import { useEntitlements } from '@repo/api-client';
import { LabelsScreen as ApparelLabelsScreen } from './apparel/LabelsScreen';
import { ProductsScreen as ApparelProductsScreen } from './apparel/ProductsScreen';
import { StockScreen as ApparelStockScreen } from './apparel/StockScreen';
import { ProductsScreen as HardwareProductsScreen } from './hardware/ProductsScreen';
import { StockScreen as HardwareStockScreen } from './hardware/StockScreen';
import { MenuBuilderScreen } from './MenuBuilder';
import { StockScreen } from './StockScreen';

export type CatalogView = 'items' | 'stock' | 'labels';

/**
 * The Menu tab. A business with the `inventory` module gets a switch between its items and their stock; everyone else sees the
 * item editor alone, as before. In the web portal the side menu is the switch.
 */
export const CatalogHub: React.FC<{ view: CatalogView; onChangeView: (view: CatalogView) => void; hideSwitch?: boolean }> = ({
  view, onChangeView: setView, hideSwitch = false,
}) => {
  const entitlements = useEntitlements().data;
  // Dress and hardware shops keep their catalogue and stock in their own modules (stock needs no `inventory` module there).
  const apparel = entitlements?.category === 'apparel';
  const hardware = entitlements?.category === 'hardware';
  if (!apparel && !hardware && !entitlements?.modules.includes('inventory')) return <MenuBuilderScreen />;
  const shop = entitlements?.category !== 'restaurant' && !entitlements?.settings.kitchen_tickets;

  return (
    <View style={styles.container}>
      {hideSwitch ? null : <View style={styles.segmentWrapper}>
        <View style={styles.segmented} accessibilityRole="tablist">
          {([
            ['items', apparel || hardware ? 'Products' : shop ? 'Items' : 'Menu'],
            ['stock', 'Stock'],
            ...(apparel ? ([['labels', 'Labels']] as const) : []),
          ] as const).map(([key, label]) => (
            <Pressable
              key={key}
              onPress={() => setView(key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: view === key }}
              style={[styles.segment, view === key ? styles.segmentActive : null]}
            >
              <Text style={[styles.segmentText, view === key ? styles.segmentTextActive : null]}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>}
      <View style={{ flex: 1 }}>
        {hardware
          ? view === 'stock' ? <HardwareStockScreen /> : <HardwareProductsScreen />
          : apparel
            ? view === 'items' ? <ApparelProductsScreen /> : view === 'stock' ? <ApparelStockScreen /> : <ApparelLabelsScreen />
            : view === 'items' ? <MenuBuilderScreen /> : <StockScreen />}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  segmentWrapper: { paddingHorizontal: spacing.xl, paddingTop: spacing.md },
  segmented: { flexDirection: 'row', backgroundColor: colors.surfaceLight, borderRadius: radii.md, padding: 3 },
  segment: { flex: 1, minHeight: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radii.sm },
  segmentActive: { backgroundColor: colors.surface },
  segmentText: { fontSize: 13, ...fontFace.medium, color: colors.textSecondary },
  segmentTextActive: { color: colors.text, ...fontFace.semibold },
});
