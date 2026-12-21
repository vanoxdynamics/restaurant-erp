import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, View, Text, Pressable, StyleSheet, Platform } from 'react-native';
import { colors, spacing, fontFace } from '@repo/shared-ui';
import { catalogLabel, staffLabel } from '@repo/shared-utils';
import { BlurView } from 'expo-blur';
import * as Haptics from 'expo-haptics';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { Icon, IconName } from './Icon';
import { BAR_HEIGHT, BAR_OFFSET } from '../layout';

// Near-black for resting tabs and a vivid green for the selected one, so both read clearly through the glass.
const INACTIVE_TINT = '#1f2937';
const ACTIVE_TINT = '#00875a';

// iOS 26 and later draw Apple's own Liquid Glass; elsewhere a blur plus a bright rim and sheen stand in for it.
const NATIVE_GLASS = Platform.OS === 'ios' && isLiquidGlassAvailable();

export type AppStoreTabKey = 'Dashboard' | 'Tables' | 'Menu' | 'Staff' | 'Approvals';

export interface AppStoreBottomBarProps {
  currentTab: string; // the active screen, e.g. 'LivePulse', 'Insights', 'StaffPINs', 'VoidApprovals'
  onSelectTab: (tab: AppStoreTabKey) => void;
  pendingApprovalsCount?: number;
  /**
   * Only businesses with the kitchen display get cancel requests to approve (without it a KOT is cancelled at the till with a
   * manager's PIN), so only they get the Approvals tab.
   */
  showApprovals?: boolean;
  /** The kind of business, so the Menu tab reads Products in a dress shop. */
  category?: string | null;
  /** Restaurants and cafés set up their floors and tables, so only they get the Tables tab. */
  showTables?: boolean;
}

type Tab = { key: AppStoreTabKey; label: string; icon: IconName; matches: string[] };

// Settings and Profile open from the top bar (gear and avatar); the live floor from the dashboard's tables card.
const TABS: Tab[] = [
  { key: 'Dashboard', label: 'Dashboard', icon: 'home', matches: ['LivePulse', 'Insights', 'FloorObserver'] },
  { key: 'Tables', label: 'Tables', icon: 'grid', matches: ['Tables'] },
  { key: 'Menu', label: 'Menu', icon: 'book-open', matches: ['MenuBuilder'] },
  { key: 'Staff', label: 'Staff', icon: 'users', matches: ['StaffPINs'] },
  { key: 'Approvals', label: 'Approvals', icon: 'check-circle', matches: ['VoidApprovals'] },
];

const labelOf = (tab: Tab, category?: string | null) =>
  tab.key === 'Menu' ? catalogLabel(category) : tab.key === 'Staff' ? staffLabel(category) : tab.label;

const tabsFor = (showApprovals: boolean, showTables: boolean) =>
  TABS.filter((t) => (t.key !== 'Approvals' || showApprovals) && (t.key !== 'Tables' || showTables));

/** The glass the bar is made of, filling the capsule behind the tabs. */
const GlassSurface: React.FC = () => {
  if (NATIVE_GLASS) return <GlassView glassEffectStyle="regular" isInteractive style={styles.fill} />;
  if (Platform.OS === 'web') return <View style={[styles.fill, styles.webGlass]} />;
  return (
    <View style={[styles.fill, styles.clip]}>
      <BlurView
        intensity={Platform.OS === 'ios' ? 80 : 60}
        tint={Platform.OS === 'ios' ? 'systemChromeMaterialLight' : 'light'}
        blurMethod="dimezisBlurViewSdk31Plus"
        style={StyleSheet.absoluteFill}
      />
      <View style={[StyleSheet.absoluteFill, styles.nativeTint]} />
      <View style={styles.sheen} />
    </View>
  );
};

const BAR_PADDING = 6;

/** The light tick an iPhone gives when a tab bar selection changes. */
const tick = () => {
  if (Platform.OS === 'ios') Haptics.selectionAsync().catch(() => undefined);
};
const NATIVE_DRIVER = Platform.OS !== 'web';

/**
 * A glass capsule floating above the bottom edge, like the App Store's tab bar. Tap a tab, or press and slide along the bar: the
 * selection pill follows the finger and the tab under it opens on release.
 */
export const AppStoreBottomBar: React.FC<AppStoreBottomBarProps> = ({
  currentTab,
  onSelectTab,
  pendingApprovalsCount = 0,
  showApprovals = true,
  category,
  showTables = false,
}) => {
  const tabs = tabsFor(showApprovals, showTables);
  const activeIndex = tabs.findIndex((t) => t.matches.includes(currentTab));

  const barRef = useRef<React.ComponentRef<typeof View>>(null);
  const barX = useRef(0);
  const [tabWidth, setTabWidth] = useState(0);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const hovered = useRef<number | null>(null);
  const pillX = useRef(new Animated.Value(0)).current;
  const lift = useRef(new Animated.Value(1)).current;

  // The latest values, for the gesture handlers created once below.
  const live = useRef({ tabs, tabWidth, activeIndex, onSelectTab });
  live.current = { tabs, tabWidth, activeIndex, onSelectTab };

  const settle = (index: number) => {
    Animated.spring(pillX, { toValue: index * live.current.tabWidth, useNativeDriver: NATIVE_DRIVER, speed: 18, bounciness: 6 }).start();
    Animated.spring(lift, { toValue: 1, useNativeDriver: NATIVE_DRIVER, speed: 18, bounciness: 4 }).start();
  };

  // Keep the pill on the open tab when it changes from elsewhere (or the bar is resized).
  useEffect(() => {
    if (dragIndex === null && activeIndex >= 0 && tabWidth > 0) settle(activeIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, tabWidth]);

  const measure = () => barRef.current?.measureInWindow((x: number) => { barX.current = x; });

  const pan = useMemo(() => {
    const track = (pageX: number) => {
      const { tabs: list, tabWidth: w } = live.current;
      if (!w) return 0;
      const x = pageX - barX.current - BAR_PADDING;
      pillX.setValue(Math.min(Math.max(x - w / 2, 0), (list.length - 1) * w));
      const index = Math.min(Math.max(Math.floor(x / w), 0), list.length - 1);
      if (hovered.current !== index) {
        if (hovered.current !== null) tick();
        hovered.current = index;
        setDragIndex(index);
      }
      return index;
    };
    const finish = (pageX: number) => {
      const index = track(pageX);
      hovered.current = null;
      setDragIndex(null);
      settle(index);
      const tab = live.current.tabs[index];
      if (tab && index !== live.current.activeIndex) live.current.onSelectTab(tab.key);
    };
    // Only a sideways slide takes over from the tabs, so a plain tap still opens a tab.
    const sideways = (_: unknown, g: { dx: number; dy: number }) => Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy);
    return PanResponder.create({
      onMoveShouldSetPanResponder: sideways,
      onMoveShouldSetPanResponderCapture: sideways,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        measure();
        hovered.current = null;
        Animated.spring(lift, { toValue: 1.12, useNativeDriver: NATIVE_DRIVER, speed: 24, bounciness: 6 }).start();
        track(e.nativeEvent.pageX);
      },
      onPanResponderMove: (e) => { track(e.nativeEvent.pageX); },
      onPanResponderRelease: (e) => finish(e.nativeEvent.pageX),
      onPanResponderTerminate: (e) => finish(e.nativeEvent.pageX),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const highlighted = dragIndex ?? activeIndex;

  return (
    <View style={styles.dock} pointerEvents="box-none">
      <View
        ref={barRef}
        style={[styles.bar, NATIVE_GLASS ? null : styles.rim]}
        accessibilityRole="tablist"
        onLayout={(e) => {
          setTabWidth((e.nativeEvent.layout.width - BAR_PADDING * 2) / tabs.length);
          measure();
        }}
        {...pan.panHandlers}
      >
        <GlassSurface />
        {tabWidth > 0 && highlighted >= 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.pill,
              dragIndex !== null ? styles.pillLifted : null,
              { width: tabWidth, transform: [{ translateX: pillX }, { scale: lift }] },
            ]}
          />
        ) : null}
        {tabs.map((tab, index) => {
          const active = index === highlighted;
          const showBadge = tab.key === 'Approvals' && pendingApprovalsCount > 0;
          const tint = active ? ACTIVE_TINT : INACTIVE_TINT;

          return (
            <Pressable
              key={tab.key}
              style={styles.tab}
              onPress={() => {
                if (index !== activeIndex) tick();
                onSelectTab(tab.key);
              }}
              accessibilityRole="tab"
              accessibilityState={{ selected: index === activeIndex }}
              accessibilityLabel={showBadge ? `${tab.label}, ${pendingApprovalsCount} waiting` : labelOf(tab, category)}
            >
              {({ pressed }) => (
                <View style={[styles.tabInner, pressed && dragIndex === null ? styles.tabPressed : null]}>
                  <View style={styles.iconWrap}>
                    <Icon name={tab.icon} size={22} color={tint} />
                    {showBadge ? (
                      <View style={styles.badge}>
                        <Text style={styles.badgeText}>{pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={[styles.label, { color: tint, ...(active ? fontFace.semibold : fontFace.medium) }]}>{labelOf(tab, category)}</Text>
                </View>
              )}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  dock: {
    position: 'absolute',
    bottom: BAR_OFFSET,
    left: 0,
    right: 0,
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
  },
  bar: {
    width: '100%',
    maxWidth: 480,
    height: BAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: BAR_PADDING,
    borderRadius: BAR_HEIGHT / 2,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 10 },
    // Sliding along the bar must not select the tab labels in a browser.
    ...(Platform.OS === 'web' ? ({ userSelect: 'none', touchAction: 'none' } as object) : null),
  },
  // A bright edge where light catches the glass, over a faint dark outline so it still reads on white screens.
  rim: {
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.75)',
  },
  fill: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    borderRadius: BAR_HEIGHT / 2,
  },
  clip: {
    overflow: 'hidden',
  },
  nativeTint: {
    backgroundColor: 'rgba(255, 255, 255, 0.35)',
  },
  // The light falling on the top half of the glass.
  sheen: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: BAR_HEIGHT / 2,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
  },
  webGlass: {
    backgroundColor: 'rgba(255, 255, 255, 0.42)',
    ...(Platform.OS === 'web'
      ? ({
          backdropFilter: 'blur(14px) saturate(190%) brightness(1.06)',
          WebkitBackdropFilter: 'blur(14px) saturate(190%) brightness(1.06)',
          backgroundImage:
            'linear-gradient(180deg, rgba(255,255,255,0.55) 0%, rgba(255,255,255,0.12) 55%, rgba(255,255,255,0.28) 100%)',
          boxShadow:
            'inset 0 1px 1px rgba(255,255,255,0.95), inset 0 -1px 1px rgba(255,255,255,0.5), inset 0 0 12px rgba(255,255,255,0.35)',
        } as object)
      : null),
  },
  tab: {
    flex: 1,
    height: BAR_HEIGHT - 12,
  },
  tabInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: (BAR_HEIGHT - 12) / 2,
  },
  // The selection: a soft green lozenge that slides between tabs and swells a little while dragged.
  pill: {
    position: 'absolute',
    top: 6,
    left: BAR_PADDING,
    height: BAR_HEIGHT - 12,
    borderRadius: (BAR_HEIGHT - 12) / 2,
    backgroundColor: 'rgba(0, 135, 90, 0.12)',
    ...(Platform.OS === 'web' ? ({ boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.6)' } as object) : null),
  },
  pillLifted: {
    backgroundColor: 'rgba(0, 135, 90, 0.18)',
    ...(Platform.OS === 'web'
      ? ({ boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.8), 0 4px 14px rgba(0,0,0,0.12)' } as object)
      : null),
  },
  // Glass gives a little under the finger.
  tabPressed: {
    transform: [{ scale: 0.94 }],
    opacity: 0.75,
  },
  iconWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    ...fontFace.regular,
    fontSize: 10,
    marginTop: 3,
  },
  badge: {
    position: 'absolute',
    top: -6,
    right: -12,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: spacing.xs,
    backgroundColor: colors.occupied,
    borderWidth: 2,
    borderColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: colors.textInverse,
    fontSize: 10,
    ...fontFace.bold,
    lineHeight: 12,
  },
});
