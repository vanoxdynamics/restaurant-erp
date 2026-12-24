import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, radii, spacing, typography, fontFace } from '@repo/shared-ui';
import { Icon } from '../components/Icon';
import { Place, toHash } from './address';
import type { NavGroup } from './navigation';

export const SIDE_NAV_WIDTH = 248;

interface SideNavProps {
  groups: NavGroup[];
  current: Place;
  onOpen: (place: Place) => void;
  branchName: string;
  /** Set only when there is another branch to change to. */
  onChangeBranch?: () => void;
  userName: string;
  initials: string;
  pendingApprovals: number;
}

type PressState = { pressed: boolean; hovered?: boolean };

/** The portal's menu down the left side on a computer, in place of the phone's top bar and tab bar. */
export const SideNav: React.FC<SideNavProps> = ({
  groups, current, onOpen, branchName, onChangeBranch, userName, initials, pendingApprovals,
}) => {
  const here = toHash(current);
  return (
    <View style={styles.nav} role="navigation">
      <Pressable
        style={(state) => [styles.branch, onChangeBranch && (state as PressState).hovered ? styles.hover : null]}
        onPress={onChangeBranch}
        disabled={!onChangeBranch}
        accessibilityRole="button"
        accessibilityLabel={onChangeBranch ? `Branch: ${branchName}. Change branch` : `Branch: ${branchName}`}
      >
        <View style={{ flex: 1 }}>
          <Text style={styles.branchLabel}>Branch</Text>
          <Text style={styles.branchName} numberOfLines={2}>{branchName}</Text>
        </View>
        {onChangeBranch ? <Icon name="chevron-down" size={18} color={colors.textSecondary} /> : null}
      </Pressable>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.groups}>
        {groups.map((group) => (
          <View key={group.title} style={styles.group}>
            <Text style={styles.groupTitle}>{group.title}</Text>
            {group.items.map((item) => {
              const active = toHash(item.place) === here;
              const count = item.place.screen === 'VoidApprovals' ? pendingApprovals : 0;
              return (
                <Pressable
                  key={item.label}
                  onPress={() => onOpen(item.place)}
                  accessibilityRole="link"
                  aria-current={active ? 'page' : undefined}
                  accessibilityLabel={count ? `${item.label}, ${count} pending` : item.label}
                  style={(state) => [styles.item, active ? styles.itemActive : (state as PressState).hovered ? styles.hover : null]}
                >
                  <Icon name={item.icon} size={18} color={active ? colors.primary : colors.textSecondary} />
                  <Text style={[styles.itemText, active ? styles.itemTextActive : null]}>{item.label}</Text>
                  {count ? <Text style={styles.count}>{count}</Text> : null}
                </Pressable>
              );
            })}
          </View>
        ))}
      </ScrollView>

      <Pressable
        onPress={() => onOpen({ screen: 'Profile' })}
        accessibilityRole="link"
        aria-current={current.screen === 'Profile' ? 'page' : undefined}
        accessibilityLabel={`Your profile (signed in as ${userName})`}
        style={(state) => [styles.user, current.screen === 'Profile' || (state as PressState).hovered ? styles.hover : null]}
      >
        <View style={styles.avatar}><Text style={styles.avatarText}>{initials}</Text></View>
        <Text style={styles.userName} numberOfLines={1}>{userName}</Text>
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  nav: {
    width: SIDE_NAV_WIDTH,
    backgroundColor: colors.surface,
    borderRightWidth: 1,
    borderRightColor: colors.surfaceBorder,
  },
  hover: { backgroundColor: colors.surfaceLight },
  branch: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.surfaceBorderLight,
  },
  branchLabel: { ...typography.label, color: colors.textMuted },
  branchName: { ...typography.h3, color: colors.text },
  groups: { paddingHorizontal: spacing.md, paddingVertical: spacing.md, gap: spacing.lg },
  group: { gap: 2 },
  groupTitle: { ...typography.label, color: colors.textMuted, paddingHorizontal: spacing.sm, paddingBottom: spacing.xs },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 38,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
  },
  itemActive: { backgroundColor: colors.primaryGlow },
  itemText: { flex: 1, fontSize: 14, ...fontFace.medium, color: colors.textSecondary },
  itemTextActive: { color: colors.primaryDark, ...fontFace.semibold },
  count: {
    minWidth: 22,
    textAlign: 'center',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 11,
    overflow: 'hidden',
    backgroundColor: colors.billedBg,
    color: colors.billed,
    fontSize: 12,
    ...fontFace.semibold,
  },
  user: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.surfaceBorderLight,
  },
  avatar: {
    width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary,
  },
  avatarText: { color: colors.textInverse, fontSize: 12, ...fontFace.bold },
  userName: { flex: 1, fontSize: 14, ...fontFace.medium, color: colors.text },
});
