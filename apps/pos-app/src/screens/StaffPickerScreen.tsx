import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, colors, fonts, radii, spacing, typography } from '@repo/shared-ui';
import { ApiError, RosterEntry, useSignInRoster } from '@repo/api-client';
import { roleLabel } from '@repo/shared-utils';
import { OwnerSignInLink } from '../components/OwnerSignInLink';
import { rememberCategory, useBusiness } from '../business';
import { OfflineBanner } from '../offline/OfflineBanner';
import { useConnection } from '../offline/connection';
import { useOfflineStore } from '../offline/offlineStore';
import { rosterCacheKey, useDeviceStore } from '../stores/deviceStore';
import { useSessionStore } from '../stores/sessionStore';
import { storage } from '../stores/storage';

/** After this long without an answer the screen offers a retry instead of only spinning. */
const SLOW_MS = 6000;

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('');

export interface StaffPickerScreenProps {
  onSelect: (staff: RosterEntry) => void;
}

/** Shared-tablet sign-in, step one: tap your name. */
export const StaffPickerScreen: React.FC<StaffPickerScreenProps> = ({ onSelect }) => {
  const business = useBusiness();
  const device = useDeviceStore((s) => s.device)!;
  const unregister = useDeviceStore((s) => s.unregister);
  const refreshBranch = useDeviceStore((s) => s.refreshBranch);
  const roster = useSignInRoster(device.deviceToken);
  // Before anyone signs in, the roster is the only place that knows what kind of business this is.
  const category = roster.data?.[0]?.category ?? business.category;
  useEffect(() => rememberCategory(roster.data?.[0]?.category), [roster.data]);
  // The last list this tablet loaded: shown at once while the fresh one loads, and if the network is down.
  const [cached, setCached] = useState<RosterEntry[] | null>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    void storage.get<RosterEntry[]>(rosterCacheKey(device.branchId)).then(setCached);
  }, [device.branchId]);

  // Each time the list is loaded (this screen opens, or after a sign-out), pick up a branch rename made in the admin app.
  useEffect(() => {
    if (roster.dataUpdatedAt) void refreshBranch();
  }, [roster.dataUpdatedAt, refreshBranch]);

  useEffect(() => {
    if (roster.data) void storage.trySet(rosterCacheKey(device.branchId), roster.data);
  }, [roster.data, device.branchId]);

  useEffect(() => {
    if (!roster.isFetching) return setSlow(false);
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [roster.isFetching]);

  // The token is rejected when it has expired or the link was revoked; linking again fixes it.
  const unlinked = roster.error instanceof ApiError && roster.error.status === 401;
  const online = useConnection((s) => s.online);
  const permitted = useOfflineStore((s) => s.permission?.branchId === device.branchId);
  const offlineCashier = useOfflineStore((s) => s.cashier);
  const note = useSessionStore((s) => s.note);
  // Without the server only the last cashier can get in, so the others are shown as out of reach.
  const reachable = (id: string) => online || !permitted || id === offlineCashier?.id;

  // The connection came back while this list was on the screen.
  const { refetch } = roster;
  useEffect(() => {
    if (online) void refetch();
  }, [online, refetch]);
  const people = unlinked ? [] : roster.data ?? cached ?? [];
  const waiting = !roster.data && roster.isFetching;

  return (
    <View style={styles.container}>
      <Text style={styles.branch}>{device.branchName}</Text>
      <Text style={styles.title}>Who's working?</Text>
      <OfflineBanner />
      {note ? <Text style={[styles.empty, { marginTop: spacing.md }]}>{note}</Text> : null}
      {!online && permitted ? (
        <Text style={[styles.empty, { marginVertical: spacing.md }]}>
          {offlineCashier
            ? `Until the internet is back, only ${offlineCashier.name} can sign in.`
            : 'Nobody can sign in until the internet is back. A cashier has to have signed in on this till before.'}
        </Text>
      ) : null}

      {waiting && !people.length ? <ActivityIndicator color={colors.primary} style={{ marginTop: spacing.xl }} /> : null}

      {waiting && slow ? (
        <View style={styles.message}>
          <Text style={styles.empty}>
            {people.length ? 'Showing the last saved list; still checking for changes…' : 'The server is slow to answer…'}
          </Text>
          <Button title="Retry" variant="secondary" onPress={() => void roster.refetch()} />
        </View>
      ) : null}

      {roster.isError && !roster.isFetching && (online || !permitted) ? (
        <View style={styles.message}>
          <Text style={styles.error}>
            {unlinked
              ? 'This tablet needs to be linked again by a manager.'
              : people.length
                ? 'Could not refresh the staff list; showing the last saved one.'
                : 'Could not load the staff list. Check the internet connection.'}
          </Text>
          {unlinked ? (
            <Button title="Set up this device" variant="secondary" onPress={() => void unregister()} />
          ) : (
            <Button title="Retry" variant="secondary" onPress={() => void roster.refetch()} />
          )}
        </View>
      ) : null}

      {roster.data && roster.data.length === 0 ? (
        <Text style={styles.empty}>No staff have a PIN yet. Ask a manager to add you.</Text>
      ) : null}

      <ScrollView contentContainerStyle={styles.grid}>
        {people.map((person) => (
          <Pressable
            key={person.id}
            onPress={() => onSelect(person)}
            disabled={!reachable(person.id)}
            accessibilityRole="button"
            accessibilityLabel={`${person.full_name}, ${roleLabel(person.role, category)}`}
            style={({ pressed }) => [styles.tile, pressed ? styles.tilePressed : null, reachable(person.id) ? null : { opacity: 0.4 }]}
          >
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{initials(person.full_name)}</Text>
            </View>
            <Text style={styles.name} numberOfLines={1}>
              {person.full_name}
            </Text>
            <Text style={styles.role}>{roleLabel(person.role, category)}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <OwnerSignInLink />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: colors.background,
    paddingTop: spacing.xxl,
    paddingHorizontal: spacing.xl,
  },
  branch: { ...typography.caption, color: colors.textMuted },
  title: { ...typography.h1, color: colors.text, marginTop: spacing.xs, marginBottom: spacing.xl },
  message: { alignItems: 'center', gap: spacing.md },
  error: { ...typography.body, color: colors.danger, textAlign: 'center' },
  empty: { ...typography.body, color: colors.textSecondary, textAlign: 'center' },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: spacing.md,
    maxWidth: 760,
    paddingBottom: spacing.xl,
  },
  tile: {
    width: 150,
    alignItems: 'center',
    gap: spacing.xs,
    padding: spacing.lg,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    backgroundColor: colors.surface,
  },
  tilePressed: { backgroundColor: colors.primaryGlow, borderColor: colors.primary },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primaryGlow,
    marginBottom: spacing.xs,
  },
  avatarText: { ...typography.bodyBold, color: colors.primary, fontFamily: fonts.bold },
  name: { ...typography.bodyBold, color: colors.text, maxWidth: '100%' },
  role: { ...typography.caption, color: colors.textSecondary },
});
