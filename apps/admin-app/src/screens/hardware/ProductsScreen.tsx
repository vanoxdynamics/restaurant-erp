import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { Button, colors, Input, Modal, radii, spacing, Switch, typography, fontFace } from '@repo/shared-ui';
import {
  ApiError, HARDWARE_UNITS, HardwareProduct, HardwareProductInput, HardwareUnitInput, hardwareApi, useHardwareCategories,
  useHardwareProducts, useHardwareSettings,
} from '@repo/api-client';
import { QueryState } from '../../components/QueryState';
import { useAuthStore } from '../../stores/authStore';
import { ImportSheet } from './ImportSheet';
import { BOTTOM_BAR_CLEARANCE } from '../../layout';

const MEASURED = ['kg', 'g', 'm', 'ft', 'sqft', 'l', 'ml'];
const rupees = (n?: number) => (n === undefined ? '' : String(n));
const fmt = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 4 })}`;
const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');

type Draft = Required<Pick<HardwareProductInput, 'category_id' | 'name' | 'base_unit' | 'price'>> & {
  brand: string; size_spec: string; sku: string; barcode: string; hsn_code: string; tax_rate: string; allow_fraction: boolean;
  wholesale_price: string; min_price: string; mrp: string; is_active: boolean;
};

const emptyDraft = (categoryId: string, taxRate: number): Draft => ({
  category_id: categoryId, name: '', base_unit: 'pcs', price: '', brand: '', size_spec: '', sku: '', barcode: '', hsn_code: '',
  tax_rate: String(taxRate), allow_fraction: false, wholesale_price: '', min_price: '', mrp: '', is_active: true,
});

const draftOf = (p: HardwareProduct): Draft => ({
  category_id: p.category_id, name: p.name, base_unit: p.base_unit, price: String(p.price), brand: p.brand ?? '', size_spec: p.size_spec ?? '',
  sku: p.sku ?? '', barcode: p.barcode ?? '', hsn_code: p.hsn_code ?? '', tax_rate: String(p.tax_rate), allow_fraction: p.allow_fraction,
  wholesale_price: rupees(p.wholesale_price), min_price: rupees(p.min_price), mrp: rupees(p.mrp), is_active: p.is_active,
});

const UnitChips: React.FC<{ value: string; onChange: (u: string) => void; exclude?: string }> = ({ value, onChange, exclude }) => (
  <View style={styles.chips}>
    {HARDWARE_UNITS.filter((u) => u !== exclude).map((u) => (
      <Pressable key={u} onPress={() => onChange(u)} accessibilityRole="radio" accessibilityState={{ selected: value === u }}
        style={[styles.chip, value === u ? styles.chipOn : null]}>
        <Text style={[styles.chipText, value === u ? styles.chipTextOn : null]}>{u}</Text>
      </Pressable>
    ))}
  </View>
);

/**
 * Hardware products: each size is its own product, priced per its base unit (metre, piece), with alternate units it is also sold
 * or bought in (coil = 90 m, box = 100 pcs). Retail, wholesale, lowest and MRP prices; CSV import for a whole catalogue.
 */
export const ProductsScreen: React.FC = () => {
  const branchId = useAuthStore((s) => s.activeBranchId) ?? undefined;
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [categoryId, setCategoryId] = useState<string | undefined>();
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<HardwareProduct | 'new' | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [units, setUnits] = useState<HardwareUnitInput[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [newCategory, setNewCategory] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);
  const categories = useHardwareCategories(true);
  const settings = useHardwareSettings();
  const products = useHardwareProducts({ search: term || undefined, category_id: categoryId, include_inactive: showInactive, branch_id: branchId });
  const cats = categories.data ?? [];

  const open = (p: HardwareProduct | 'new') => {
    setError(null);
    setEditing(p);
    if (p === 'new') {
      setDraft(emptyDraft(categoryId ?? cats.find((c) => c.is_active)?.id ?? '', settings.data?.default_tax_rate ?? 18));
      setUnits([]);
    } else {
      setDraft(draftOf(p));
      setUnits(p.units.map((u) => ({
        unit: u.unit, factor: String(u.factor), price: rupees(u.price), wholesale_price: rupees(u.wholesale_price),
        min_price: rupees(u.min_price), barcode: u.barcode ?? '',
      })));
    }
  };

  const set = (changes: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...changes } : d));

  const save = async () => {
    if (!draft || !editing) return;
    setError(null);
    setSaving(true);
    try {
      const body: HardwareProductInput = { ...draft };
      const cleanUnits = units.filter((u) => u.unit && u.factor.trim());
      if (editing === 'new') {
        await hardwareApi.createProduct({ ...body, units: cleanUnits });
      } else {
        await hardwareApi.updateProduct(editing.id, body);
        await hardwareApi.replaceUnits(editing.id, cleanUnits);
      }
      await queryClient.invalidateQueries({ queryKey: ['hardware'] });
      setEditing(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const addCategory = async () => {
    if (!newCategory.trim()) return;
    try {
      const c = await hardwareApi.createCategory(newCategory);
      setNewCategory('');
      await queryClient.invalidateQueries({ queryKey: ['hardware', 'categories'] });
      if (draft) set({ category_id: c.id });
    } catch (e) {
      setError(errorText(e));
    }
  };

  const list = products.data?.items ?? [];

  return (
    <View style={styles.container}>
      <View style={styles.toolbar}>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Input label="Search" value={search} onChangeText={setSearch} placeholder="Name, brand, size or code" containerStyle={{ marginBottom: 0 }} />
        </View>
        <View style={[styles.switchRow, styles.toolbarItem]}>
          <Text style={styles.meta}>Show switched off</Text>
          <Switch value={showInactive} onValueChange={setShowInactive} />
        </View>
        <Button title="Import CSV" variant="secondary" onPress={() => setImportOpen(true)} style={styles.toolbarItem} />
        <Button title="Add product" onPress={() => open('new')} disabled={!cats.length && !categories.isLoading} style={styles.toolbarItem} />
      </View>
      <ScrollView horizontal style={styles.chipBar} contentContainerStyle={styles.chipsRow} showsHorizontalScrollIndicator={false}>
        <Pressable onPress={() => setCategoryId(undefined)} style={[styles.chip, !categoryId ? styles.chipOn : null]}>
          <Text style={[styles.chipText, !categoryId ? styles.chipTextOn : null]}>All</Text>
        </Pressable>
        {cats.map((c) => (
          <Pressable key={c.id} onPress={() => setCategoryId(c.id)} style={[styles.chip, categoryId === c.id ? styles.chipOn : null]}>
            <Text style={[styles.chipText, categoryId === c.id ? styles.chipTextOn : null]}>{c.name}{c.is_active ? '' : ' (off)'}</Text>
          </Pressable>
        ))}
      </ScrollView>
      {!cats.length && !categories.isLoading ? (
        <View style={styles.inlineAdd}>
          <Text style={styles.meta}>Start with a category (Cable, Pipe fittings, Fasteners...).</Text>
          <Input label="New category" value={newCategory} onChangeText={setNewCategory} />
          <Button title="Add category" variant="secondary" onPress={addCategory} />
        </View>
      ) : null}
      <QueryState query={products} isEmpty={list.length === 0} emptyText={term ? 'No products match.' : 'No products yet.'}>
        <ScrollView contentContainerStyle={styles.list}>
          {list.map((p) => (
            <Pressable key={p.id} onPress={() => open(p)} accessibilityRole="button" style={[styles.row, !p.is_active ? { opacity: 0.55 } : null]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.name}>{p.name}{p.size_spec ? ` · ${p.size_spec}` : ''}</Text>
                <Text style={styles.meta}>
                  {[p.category_name, p.brand, `GST ${p.tax_rate}%`, p.hsn_code ? `HSN ${p.hsn_code}` : null,
                    p.units.length ? `also ${p.units.map((u) => `${u.unit} (${u.factor} ${p.base_unit})`).join(', ')}` : null].filter(Boolean).join(' · ')}
                </Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={styles.name}>{fmt(p.price)}/{p.base_unit}</Text>
                <Text style={styles.meta}>
                  {p.wholesale_price !== undefined ? `Wholesale ${fmt(p.wholesale_price)}` : 'No wholesale price'}
                  {p.on_hand !== undefined ? ` · ${p.on_hand} ${p.base_unit} in stock` : ''}
                </Text>
              </View>
            </Pressable>
          ))}
        </ScrollView>
      </QueryState>

      <Modal
        visible={!!editing && !!draft}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'New product' : 'Edit product'}
        footer={
          <>
            <Button title="Cancel" variant="secondary" onPress={() => setEditing(null)} />
            <Button title="Save" onPress={save} loading={saving} disabled={!draft?.name.trim() || !draft?.price || !draft?.category_id} />
          </>
        }
      >
        {draft ? (
          <View style={{ gap: spacing.sm }}>
            <Text style={styles.label}>Category</Text>
            <View style={styles.chips}>
              {cats.filter((c) => c.is_active || c.id === draft.category_id).map((c) => (
                <Pressable key={c.id} onPress={() => set({ category_id: c.id })} style={[styles.chip, draft.category_id === c.id ? styles.chipOn : null]}>
                  <Text style={[styles.chipText, draft.category_id === c.id ? styles.chipTextOn : null]}>{c.name}</Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.inlineAdd}>
              <Input label="Or add a category" value={newCategory} onChangeText={setNewCategory} />
              <Button title="Add" variant="ghost" size="sm" onPress={addCategory} />
            </View>
            <View style={styles.grid}>
              <View style={styles.cell}><Input label="Name" value={draft.name} onChangeText={(v) => set({ name: v })} placeholder="Copper Wire" /></View>
              <View style={styles.cell}><Input label="Size" value={draft.size_spec} onChangeText={(v) => set({ size_spec: v })} placeholder="2.5 sq mm" /></View>
              <View style={styles.cell}><Input label="Brand" value={draft.brand} onChangeText={(v) => set({ brand: v })} /></View>
              <View style={styles.cell}><Input label="HSN" value={draft.hsn_code} onChangeText={(v) => set({ hsn_code: v.replace(/\D/g, '') })} keyboardType="number-pad" /></View>
              <View style={styles.cell}><Input label="GST rate (%)" value={draft.tax_rate} onChangeText={(v) => set({ tax_rate: v })} keyboardType="decimal-pad" /></View>
              <View style={styles.cell}><Input label="SKU" value={draft.sku} onChangeText={(v) => set({ sku: v })} /></View>
              <View style={styles.cell}><Input label="Barcode (one base unit)" value={draft.barcode} onChangeText={(v) => set({ barcode: v })} /></View>
            </View>
            <Text style={styles.label}>Base unit (stock is counted and priced in it)</Text>
            <UnitChips value={draft.base_unit} onChange={(u) => set({ base_unit: u, allow_fraction: MEASURED.includes(u) })} />
            <View style={styles.switchRow}>
              <Text style={styles.meta}>Sold in cut lengths or loose quantities (2.5 {draft.base_unit})</Text>
              <Switch value={draft.allow_fraction} onValueChange={(v) => set({ allow_fraction: v })} />
            </View>
            <View style={styles.grid}>
              <View style={styles.cell}><Input label={`Retail price per ${draft.base_unit} (₹)`} value={draft.price} onChangeText={(v) => set({ price: v })} keyboardType="decimal-pad" /></View>
              <View style={styles.cell}><Input label="Wholesale price (₹)" value={draft.wholesale_price} onChangeText={(v) => set({ wholesale_price: v })} keyboardType="decimal-pad" /></View>
              <View style={styles.cell}><Input label="Lowest price without a PIN (₹)" value={draft.min_price} onChangeText={(v) => set({ min_price: v })} keyboardType="decimal-pad" /></View>
              <View style={styles.cell}><Input label="MRP, tax included (₹)" value={draft.mrp} onChangeText={(v) => set({ mrp: v })} keyboardType="decimal-pad" /></View>
            </View>
            <Text style={styles.label}>Other units</Text>
            <Text style={styles.meta}>A coil of 90 m, a box of 100 pcs. Leave prices blank to follow the base price.</Text>
            {units.map((u, i) => (
              <View key={i} style={styles.unitCard}>
                <UnitChips value={u.unit} exclude={draft.base_unit} onChange={(v) => setUnits((list) => list.map((x, j) => (j === i ? { ...x, unit: v } : x)))} />
                <View style={styles.grid}>
                  {(['factor', 'price', 'wholesale_price', 'min_price', 'barcode'] as const).map((field) => (
                    <View key={field} style={styles.cellSmall}>
                      <Input
                        label={field === 'factor' ? `${draft.base_unit} in one` : field === 'price' ? 'Price (₹)' : field === 'wholesale_price' ? 'Wholesale (₹)' : field === 'min_price' ? 'Lowest (₹)' : 'Barcode'}
                        value={u[field] ?? ''}
                        onChangeText={(v) => setUnits((list) => list.map((x, j) => (j === i ? { ...x, [field]: v } : x)))}
                        keyboardType={field === 'barcode' ? 'default' : 'decimal-pad'}
                      />
                    </View>
                  ))}
                </View>
                <Button title="Remove unit" variant="ghost" size="sm" onPress={() => setUnits((list) => list.filter((_, j) => j !== i))} />
              </View>
            ))}
            <Button title="Add a unit" variant="secondary" size="sm" onPress={() => setUnits((list) => [...list, { unit: draft.base_unit === 'box' ? 'pcs' : 'box', factor: '' }])} />
            {editing !== 'new' ? (
              <View style={styles.switchRow}>
                <Text style={styles.meta}>Sold (switch off to stop selling; history is kept)</Text>
                <Switch value={draft.is_active} onValueChange={(v) => set({ is_active: v })} />
              </View>
            ) : null}
            {error ? <Text style={styles.error}>{error}</Text> : null}
          </View>
        ) : null}
      </Modal>
      <ImportSheet visible={importOpen} onClose={() => setImportOpen(false)} branchId={branchId} />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  toolbar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: spacing.md, paddingHorizontal: spacing.xl, paddingTop: spacing.md },
  // The same height as the search box, so everything beside it lines up with the box rather than with its label.
  toolbarItem: { minHeight: 48 },
  // Without this the product list squeezes the category chips out of sight.
  chipBar: { flexGrow: 0, flexShrink: 0 },
  chipsRow: { gap: spacing.sm, paddingHorizontal: spacing.xl, paddingVertical: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  chip: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radii.full, borderWidth: 1, borderColor: colors.surfaceBorder },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.primaryGlow },
  chipText: { ...typography.caption, color: colors.textSecondary },
  chipTextOn: { color: colors.primary, ...fontFace.semibold },
  list: { paddingHorizontal: spacing.xl, gap: spacing.xs, paddingBottom: BOTTOM_BAR_CLEARANCE },
  row: {
    flexDirection: 'row', gap: spacing.md, alignItems: 'center', padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.surfaceBorder,
  },
  name: { ...typography.bodyBold, color: colors.text },
  meta: { ...typography.caption, color: colors.textSecondary },
  label: { ...typography.bodyBold, color: colors.text, marginTop: spacing.sm },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, justifyContent: 'space-between' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  cell: { flexBasis: 200, flexGrow: 1 },
  cellSmall: { flexBasis: 120, flexGrow: 1 },
  unitCard: { gap: spacing.xs, padding: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.surfaceBorder },
  inlineAdd: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, flexWrap: 'wrap', paddingHorizontal: spacing.xl },
  error: { ...typography.caption, color: colors.danger, ...fontFace.semibold },
});
