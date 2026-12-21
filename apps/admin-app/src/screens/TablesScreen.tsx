import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, colors, fontFace, Input, Modal, radii, spacing, typography } from '@repo/shared-ui';
import { ApiError, DiningTable, Floor, FloorPlanChange, useChangeFloorPlan, useFloorPlan } from '@repo/api-client';
import { Icon } from '../components/Icon';
import { QueryState } from '../components/QueryState';
import { useAuthStore } from '../stores/authStore';
import { BOTTOM_BAR_CLEARANCE } from '../layout';
import { nextTableNumber, parseSeats, tableRange } from './tablesLogic';

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');

type Dialog =
  | null
  | { kind: 'floor'; floor?: Floor }
  | { kind: 'table'; floor: Floor; table?: DiningTable }
  | { kind: 'bulk'; floor: Floor }
  | { kind: 'removeFloor'; floor: Floor }
  | { kind: 'removeTable'; table: DiningTable };

/**
 * The floor plan the waiters and the counter pick tables from: floors (Ground floor, Terrace) and their tables with seats.
 * Owners and managers set it up here; a table with guests or an open order can be renamed but not removed.
 */
export const TablesScreen: React.FC = () => {
  const branchId = useAuthStore((s) => s.activeBranchId);
  const query = useFloorPlan(branchId);
  const change = useChangeFloorPlan();
  const floors = query.data ?? [];
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<string | null>(null);
  const tableCount = floors.reduce((n, f) => n + f.tables.length, 0);

  const open = (d: Dialog) => {
    setError(null);
    setDialog(d);
  };

  /** Runs one change or several in order; the dialog closes once they all went through. */
  const run = async (changes: FloorPlanChange[]) => {
    setError(null);
    try {
      for (const c of changes) await change.mutateAsync(c);
      setDialog(null);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} tintColor={colors.primary} />}
    >
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={[typography.h1, { color: colors.text }]}>Tables</Text>
          <Text style={styles.subtitle}>
            {floors.length ? `${tableCount} table${tableCount === 1 ? '' : 's'} on ${floors.length} floor${floors.length === 1 ? '' : 's'}` : 'What your waiters pick from when they take an order'}
          </Text>
        </View>
        {floors.length ? <Button title="Add floor" size="sm" variant="secondary" onPress={() => open({ kind: 'floor' })} /> : null}
      </View>

      <QueryState query={query}>
        {floors.length === 0 ? (
          <View style={styles.empty}>
            <Icon name="grid" size={28} color={colors.textMuted} />
            <Text style={styles.emptyTitle}>No tables yet</Text>
            <Text style={styles.emptyText}>
              Start with a floor or area, such as Ground floor or Terrace, then add its tables. Waiters see them on the till right away.
            </Text>
            <Button title="Add your first floor" onPress={() => open({ kind: 'floor' })} />
          </View>
        ) : (
          floors.map((floor) => (
            <View key={floor.id} style={styles.floorCard}>
              <View style={styles.floorHead}>
                <Text style={styles.floorName} numberOfLines={1}>{floor.name}</Text>
                <Text style={styles.floorCount}>{floor.tables.length} table{floor.tables.length === 1 ? '' : 's'}</Text>
                <IconButton name="edit-2" label={`Rename ${floor.name}`} onPress={() => open({ kind: 'floor', floor })} />
                <IconButton name="trash-2" label={`Remove ${floor.name}`} onPress={() => open({ kind: 'removeFloor', floor })} danger />
              </View>

              <View style={styles.tableGrid}>
                {floor.tables.map((table) => (
                  <Pressable
                    key={table.id}
                    style={({ pressed }) => [styles.tableChip, pressed ? styles.pressed : null]}
                    onPress={() => open({ kind: 'table', floor, table })}
                    accessibilityRole="button"
                    accessibilityLabel={`Table ${table.table_number}, ${table.capacity} seats. Edit`}
                  >
                    <Text style={styles.tableNumber} numberOfLines={1}>{table.table_number}</Text>
                    <Text style={styles.tableSeats}>{table.capacity} seats</Text>
                  </Pressable>
                ))}
                <Pressable
                  style={({ pressed }) => [styles.tableChip, styles.addChip, pressed ? styles.pressed : null]}
                  onPress={() => open({ kind: 'table', floor })}
                  accessibilityRole="button"
                  accessibilityLabel={`Add a table to ${floor.name}`}
                >
                  <Icon name="plus" size={18} color={colors.primary} />
                  <Text style={styles.addText}>Table</Text>
                </Pressable>
              </View>
              <Pressable onPress={() => open({ kind: 'bulk', floor })} accessibilityRole="button" hitSlop={6}>
                <Text style={styles.link}>Add several at once</Text>
              </Pressable>
            </View>
          ))
        )}
      </QueryState>

      {dialog?.kind === 'floor' && (
        <FloorDialog
          floor={dialog.floor}
          busy={change.isPending}
          error={error}
          onClose={() => setDialog(null)}
          onSave={(name) => {
            if (!branchId) return;
            void run([dialog.floor
              ? { kind: 'renameFloor', floorId: dialog.floor.id, name }
              : { kind: 'addFloor', branchId, name, sortOrder: floors.length }]);
          }}
        />
      )}

      {dialog?.kind === 'table' && (
        <TableDialog
          floor={dialog.floor}
          table={dialog.table}
          busy={change.isPending}
          error={error}
          onClose={() => setDialog(null)}
          onRemove={dialog.table ? () => open({ kind: 'removeTable', table: dialog.table as DiningTable }) : undefined}
          onSave={(tableNumber, capacity) => void run([dialog.table
            ? { kind: 'editTable', tableId: dialog.table.id, tableNumber, capacity }
            : { kind: 'addTable', floorId: dialog.floor.id, tableNumber, capacity }])}
        />
      )}

      {dialog?.kind === 'bulk' && (
        <BulkDialog
          floor={dialog.floor}
          busy={change.isPending}
          error={error}
          onClose={() => setDialog(null)}
          onSave={(numbers, capacity) => void run(numbers.map((tableNumber) => ({ kind: 'addTable' as const, floorId: dialog.floor.id, tableNumber, capacity })))}
        />
      )}

      {dialog?.kind === 'removeFloor' && (
        <Modal
          centered
          visible
          onClose={() => setDialog(null)}
          title={`Remove ${dialog.floor.name}?`}
          footer={
            <>
              <Button title="Keep" variant="secondary" onPress={() => setDialog(null)} />
              <Button title="Remove" variant="danger" loading={change.isPending} onPress={() => void run([{ kind: 'deleteFloor', floorId: dialog.floor.id }])} />
            </>
          }
        >
          <Text style={styles.body}>
            {dialog.floor.tables.length
              ? `Its ${dialog.floor.tables.length} table${dialog.floor.tables.length === 1 ? '' : 's'} go too. Past bills keep their table numbers. Not possible while a table has guests.`
              : 'It has no tables.'}
          </Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </Modal>
      )}

      {dialog?.kind === 'removeTable' && (
        <Modal
          centered
          visible
          onClose={() => setDialog(null)}
          title={`Remove table ${dialog.table.table_number}?`}
          footer={
            <>
              <Button title="Keep" variant="secondary" onPress={() => setDialog(null)} />
              <Button title="Remove" variant="danger" loading={change.isPending} onPress={() => void run([{ kind: 'deleteTable', tableId: dialog.table.id }])} />
            </>
          }
        >
          <Text style={styles.body}>Past bills keep its number. Adding the same number to this floor again brings it back.</Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </Modal>
      )}
    </ScrollView>
  );
};

const IconButton: React.FC<{ name: React.ComponentProps<typeof Icon>['name']; label: string; onPress: () => void; danger?: boolean }> = ({ name, label, onPress, danger }) => (
  <Pressable
    onPress={onPress}
    accessibilityRole="button"
    accessibilityLabel={label}
    hitSlop={8}
    style={({ pressed }) => [styles.iconBtn, pressed ? { backgroundColor: colors.surfaceLight } : null]}
  >
    <Icon name={name} size={17} color={danger ? colors.danger : colors.textSecondary} />
  </Pressable>
);

const FloorDialog: React.FC<{ floor?: Floor; busy: boolean; error: string | null; onClose: () => void; onSave: (name: string) => void }> = ({ floor, busy, error, onClose, onSave }) => {
  const [name, setName] = useState(floor?.name ?? (floor ? '' : 'Ground floor'));
  const ok = name.trim().length > 0;
  return (
    <Modal
      visible
      onClose={onClose}
      title={floor ? 'Rename floor' : 'Add a floor'}
      subtitle={floor ? undefined : 'A floor or area of the restaurant, such as Ground floor, Terrace or AC hall.'}
      footer={
        <>
          <Button title="Cancel" variant="secondary" onPress={onClose} />
          <Button title={floor ? 'Save' : 'Add floor'} onPress={() => onSave(name)} disabled={!ok} loading={busy} />
        </>
      }
    >
      <Input label="Name" value={name} onChangeText={setName} maxLength={100} autoFocus selectTextOnFocus onSubmitEditing={() => ok && onSave(name)} />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </Modal>
  );
};

const TableDialog: React.FC<{
  floor: Floor; table?: DiningTable; busy: boolean; error: string | null;
  onClose: () => void; onRemove?: () => void; onSave: (tableNumber: string, capacity: number) => void;
}> = ({ floor, table, busy, error, onClose, onRemove, onSave }) => {
  const [number, setNumber] = useState(table?.table_number ?? nextTableNumber(floor.tables.map((t) => t.table_number)));
  const [seats, setSeats] = useState(String(table?.capacity ?? 4));
  const capacity = parseSeats(seats);
  const ok = number.trim().length > 0 && number.trim().length <= 20 && capacity !== null;
  const save = () => ok && capacity !== null && onSave(number, capacity);
  return (
    <Modal
      visible
      onClose={onClose}
      title={table ? `Table ${table.table_number}` : 'Add a table'}
      subtitle={floor.name}
      footer={
        <>
          {onRemove ? <Button title="Remove" variant="ghost" textStyle={{ color: colors.danger }} onPress={onRemove} /> : <Button title="Cancel" variant="secondary" onPress={onClose} />}
          <Button title={table ? 'Save' : 'Add table'} onPress={save} disabled={!ok} loading={busy} />
        </>
      }
    >
      <Input label="Table number or name" helper="Shown on the till and printed on the bill, such as 5, T5 or Patio 2" value={number} onChangeText={setNumber} maxLength={20} autoFocus selectTextOnFocus />
      <Input label="Seats" value={seats} onChangeText={setSeats} keyboardType="number-pad" maxLength={2} error={seats && capacity === null ? 'Between 1 and 50' : undefined} onSubmitEditing={save} />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </Modal>
  );
};

const BulkDialog: React.FC<{ floor: Floor; busy: boolean; error: string | null; onClose: () => void; onSave: (numbers: string[], capacity: number) => void }> = ({ floor, busy, error, onClose, onSave }) => {
  const first = nextTableNumber(floor.tables.map((t) => t.table_number));
  const [prefix, setPrefix] = useState(first.replace(/\d+$/, ''));
  const [from, setFrom] = useState(first.match(/\d+$/)?.[0] ?? '1');
  const [to, setTo] = useState(String(Number(from) + 9));
  const [seats, setSeats] = useState('4');
  const numbers = tableRange(prefix, from, to);
  const capacity = parseSeats(seats);
  const taken = new Set(floor.tables.map((t) => t.table_number.toLowerCase()));
  const clash = numbers?.find((n) => taken.has(n.toLowerCase()));
  const ok = !!numbers && capacity !== null && !clash;
  return (
    <Modal
      visible
      onClose={onClose}
      title="Add several tables"
      subtitle={floor.name}
      footer={
        <>
          <Button title="Cancel" variant="secondary" onPress={onClose} />
          <Button title={numbers ? `Add ${numbers.length}` : 'Add'} onPress={() => ok && capacity !== null && numbers && onSave(numbers, capacity)} disabled={!ok} loading={busy} />
        </>
      }
    >
      <Input label="Prefix (optional)" helper="Such as T, for T1, T2, T3" value={prefix} onChangeText={setPrefix} maxLength={10} autoCapitalize="characters" />
      <View style={{ flexDirection: 'row', gap: spacing.md }}>
        <Input label="From" value={from} onChangeText={setFrom} keyboardType="number-pad" maxLength={3} containerStyle={{ flex: 1 }} />
        <Input label="To" value={to} onChangeText={setTo} keyboardType="number-pad" maxLength={3} containerStyle={{ flex: 1 }} />
        <Input label="Seats each" value={seats} onChangeText={setSeats} keyboardType="number-pad" maxLength={2} containerStyle={{ flex: 1 }} />
      </View>
      <Text style={[styles.body, clash || !numbers ? { color: colors.danger } : null]}>
        {!numbers ? 'From must be a number no bigger than To, at most 50 tables at a time.'
          : clash ? `${clash} is already on this floor.`
          : `Adds ${numbers[0]} to ${numbers[numbers.length - 1]}.`}
      </Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, paddingBottom: BOTTOM_BAR_CLEARANCE, gap: spacing.md },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  subtitle: { ...typography.caption, color: colors.textSecondary, marginTop: 2 },
  empty: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xl * 2, paddingHorizontal: spacing.lg },
  emptyTitle: { ...typography.h2, color: colors.text },
  emptyText: { ...typography.body, color: colors.textSecondary, textAlign: 'center', maxWidth: 360 },
  floorCard: { backgroundColor: colors.surface, borderRadius: radii.lg, padding: spacing.lg, gap: spacing.md, borderWidth: 1, borderColor: colors.surfaceBorder },
  floorHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  floorName: { ...typography.h2, color: colors.text, flexShrink: 1 },
  floorCount: { ...typography.caption, color: colors.textMuted, flex: 1 },
  iconBtn: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  tableGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  tableChip: {
    width: 76, height: 64, borderRadius: radii.md, backgroundColor: colors.surfaceLight,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xs,
  },
  addChip: { backgroundColor: 'transparent', borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.primary },
  pressed: { opacity: 0.7 },
  tableNumber: { fontSize: 17, ...fontFace.semibold, color: colors.text },
  tableSeats: { fontSize: 11, ...fontFace.medium, color: colors.textSecondary, marginTop: 2 },
  addText: { fontSize: 12, ...fontFace.semibold, color: colors.primary, marginTop: 2 },
  link: { fontSize: 13, ...fontFace.semibold, color: colors.primary },
  body: { ...typography.body, color: colors.textSecondary, marginTop: spacing.sm },
  error: { ...typography.caption, color: colors.danger, marginTop: spacing.sm },
});
