import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, Card, colors, Input, Modal, RoleBadge, spacing, typography, fontFace } from '@repo/shared-ui';
import { StaffRole, businessTypeName, businessTypeSummary, catalogLabel, erpFeatures } from '@repo/shared-utils';
import { ApiError, useEntitlements } from '@repo/api-client';
import { BranchPicker } from '../components/BranchPicker';
import { Icon } from '../components/Icon';
import { useAuthStore } from '../stores/authStore';
import { BOTTOM_BAR_CLEARANCE } from '../layout';

/** What each role can do in this app, in plain words (the server enforces it). */
const CAN_DO: Partial<Record<StaffRole, string[]>> = {
  [StaffRole.OWNER]: [
    'See every branch, and all branches together in Insights',
    'Add branches',
    'Add and manage all staff, including managers',
    'Menu, insights, daily reports and business settings',
  ],
  [StaffRole.MANAGER]: [
    'Work in your own branch',
    'Add and manage your branch staff',
    'Menu, insights, daily reports and business settings',
  ],
};

/** You: who is signed in, what you can do, which branch you are looking at, and signing out. */
export const ProfileScreen: React.FC = () => {
  const { currentUser, activeBranchId, activeBranchName, branches, logout, renameBranch } = useAuthStore();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState('');
  const [saving, setSaving] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const canRename = currentUser?.role === StaffRole.OWNER && !!activeBranchId;
  const trimmed = newName.trim();

  const openRename = () => {
    setNewName(activeBranchName);
    setRenameError(null);
    setRenaming(true);
  };

  const saveName = async () => {
    if (!trimmed || trimmed === activeBranchName) {
      setRenaming(false);
      return;
    }
    setSaving(true);
    setRenameError(null);
    try {
      await renameBranch(activeBranchId, trimmed);
      setRenaming(false);
    } catch (e) {
      setRenameError(e instanceof ApiError ? e.message : 'Could not rename the branch. Try again.');
    } finally {
      setSaving(false);
    }
  };
  const canSwitch = branches.length > 1;
  const initials = (currentUser?.full_name ?? '?').split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  const entitlements = useEntitlements().data;
  const category = entitlements?.category;
  const features = entitlements ? erpFeatures(entitlements.category, entitlements.modules) : null;
  const abilities = currentUser ? CAN_DO[currentUser.role] : undefined;

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>{initials}</Text>
        </View>
        <Text style={styles.name}>{currentUser?.full_name}</Text>
        <Text style={styles.sub}>@{currentUser?.username}</Text>
        {currentUser ? <RoleBadge role={currentUser.role} category={category} /> : null}
      </View>

      {entitlements && features ? (
        <>
          <Text style={styles.sectionTitle}>Your ERP</Text>
          <Card style={styles.card}>
            <Text style={styles.label}>{businessTypeName(entitlements.category)} ERP</Text>
            <Text style={styles.sub}>{businessTypeSummary(entitlements.category)}</Text>
            {entitlements.access !== 'full' ? (
              <Text style={styles.notice}>
                {entitlements.access === 'read_only'
                  ? 'Read only: you can see everything but not make changes until the plan is renewed.'
                  : 'Access is paused. Contact support to restore it.'}
              </Text>
            ) : null}
            <Text style={styles.groupTitle}>Included in your plan</Text>
            {features.included.map((f) => (
              <View key={f.key} style={styles.ability}>
                <Icon name="check" size={16} color={colors.primary} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.abilityText}>{f.name}</Text>
                  <Text style={styles.sub}>{f.description}</Text>
                </View>
              </View>
            ))}
            {features.notIncluded.length ? (
              <>
                <Text style={styles.groupTitle}>Available to add</Text>
                <Text style={styles.sub}>{features.notIncluded.map((f) => f.name).join(' · ')}</Text>
              </>
            ) : null}
          </Card>
        </>
      ) : null}

      {abilities ? (
        <>
          <Text style={styles.sectionTitle}>What you can do</Text>
          <Card style={styles.card}>
            {abilities.map((line) => (
              <View key={line} style={styles.ability}>
                <Icon name="check" size={16} color={colors.primary} />
                <Text style={styles.abilityText}>{line.replace(/^Menu/, catalogLabel(category))}</Text>
              </View>
            ))}
          </Card>
        </>
      ) : null}

      <Text style={styles.sectionTitle}>Branch</Text>
      <Card style={styles.card} padded={false}>
        <View style={styles.branchRow}>
        <Pressable
          onPress={() => canSwitch && setPickerOpen(true)}
          disabled={!canSwitch}
          accessibilityRole="button"
          accessibilityLabel={canSwitch ? `Branch ${activeBranchName}. Change branch` : `Branch ${activeBranchName}`}
          style={({ pressed }) => [styles.row, { flex: 1 }, pressed ? { opacity: 0.7 } : null]}
        >
          <View style={{ flex: 1 }}>
            <Text style={styles.label}>{activeBranchName}</Text>
            {canSwitch ? <Text style={styles.sub}>{branches.length} branches · tap to switch</Text> : null}
          </View>
          {canSwitch ? <Icon name="chevron-right" size={20} color={colors.textMuted} /> : null}
        </Pressable>
        {canRename ? (
          <View style={styles.rename}>
            <Button title="Rename" variant="secondary" size="sm" onPress={openRename} accessibilityLabel={`Rename ${activeBranchName}`} />
          </View>
        ) : null}
        </View>
      </Card>

      <Button title="Sign out" variant="outline" onPress={() => void logout()} />
      <BranchPicker visible={pickerOpen} onClose={() => setPickerOpen(false)} />
      <Modal
        centered
        visible={renaming}
        onClose={() => setRenaming(false)}
        title="Rename branch"
        subtitle="Shown in the apps and printed on bills. Bill numbers keep the branch code."
        footer={
          <>
            <Button title="Cancel" variant="secondary" onPress={() => setRenaming(false)} />
            <Button title="Save" onPress={saveName} loading={saving} disabled={!trimmed || trimmed.length > 100} />
          </>
        }
      >
        <Input
          label="Branch name"
          value={newName}
          onChangeText={setNewName}
          autoCapitalize="words"
          autoFocus
          maxLength={100}
          onSubmitEditing={saveName}
          returnKeyType="done"
          error={renameError ?? undefined}
        />
      </Modal>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.lg, paddingBottom: BOTTOM_BAR_CLEARANCE },
  header: { alignItems: 'center', gap: spacing.xs, marginBottom: spacing.xl },
  avatar: {
    width: 72, height: 72, borderRadius: 36, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center',
    marginBottom: spacing.sm,
  },
  avatarText: { ...typography.h2, color: colors.textInverse, ...fontFace.bold },
  name: { ...typography.h2, color: colors.text },
  sectionTitle: { ...typography.caption, color: colors.textMuted, ...fontFace.semibold, marginBottom: spacing.sm },
  card: { marginBottom: spacing.xl, gap: spacing.sm },
  ability: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  abilityText: { ...typography.body, color: colors.text, flex: 1 },
  groupTitle: { ...typography.caption, color: colors.textSecondary, ...fontFace.semibold, marginTop: spacing.sm },
  notice: { ...typography.caption, color: colors.warning, backgroundColor: colors.warningBg, padding: spacing.sm, borderRadius: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 56, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  label: { ...typography.bodyBold, color: colors.text },
  branchRow: { flexDirection: 'row', alignItems: 'center' },
  rename: { paddingRight: spacing.lg },
  sub: { ...typography.caption, color: colors.textMuted },
});
