import React, { useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, colors, fonts, Input, Modal, radii, spacing, typography } from '@repo/shared-ui';
import { ApiError, HardwareImportResult, useHardwareImport } from '@repo/api-client';

const TEMPLATE = `name,category,brand,size,price,wholesale_price,min_price,mrp,gst_rate,hsn,unit,allow_fraction,barcode,sku,alt_unit,alt_factor,alt_price,alt_barcode,opening_stock
Copper Wire,Cable,Finolex,2.5 sq mm,42,38,36,,18,8544,m,,,,coil,90,3500,,270
PVC Elbow,Pipe fittings,Supreme,1/2 inch,12,10,,,18,3917,pcs,,,,box,50,,,200
Wood Screw,Fasteners,,1 inch,1.5,1.2,,,18,7318,pcs,,,,box,100,,,1000
`;

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');

function pickCsvFile(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => resolve(null);
      reader.readAsText(file);
    };
    input.click();
  });
}

function downloadTemplate() {
  const url = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'hardware-shop-template.csv';
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Load a hardware shop's catalogue from a CSV: one row per product (each size is its own product), with one alternate unit per
 * row (more units are added on the product). "Check" validates without saving; "Import" saves the good rows and lists the rest.
 */
export const ImportSheet: React.FC<{ visible: boolean; onClose: () => void; branchId?: string }> = ({ visible, onClose, branchId }) => {
  const run = useHardwareImport();
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState<HardwareImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const web = Platform.OS === 'web';

  const go = async (dryRun: boolean) => {
    setError(null);
    try {
      setResult(await run.mutateAsync({ csv, dryRun, branchId }));
    } catch (e) {
      setResult(null);
      setError(errorText(e));
    }
  };

  const close = () => {
    setResult(null);
    setError(null);
    onClose();
  };

  return (
    <Modal
      visible={visible}
      onClose={close}
      title="Import products"
      subtitle="One row per product, from a spreadsheet saved as CSV"
      footer={
        <>
          <Button title="Close" variant="secondary" onPress={close} />
          <View style={{ flex: 1 }} />
          <Button title="Check" variant="outline" onPress={() => go(true)} disabled={!csv.trim()} loading={run.isPending && run.variables?.dryRun} />
          <Button title="Import" onPress={() => go(false)} disabled={!csv.trim()} loading={run.isPending && !run.variables?.dryRun} />
        </>
      }
    >
      <Text style={styles.help}>
        Required: name, category, price (per base unit). unit is the base unit (pcs when blank: m, kg, l and the like allow cut
        lengths). alt_unit and alt_factor add another way to sell it (coil = 90 m), with its own alt_price and alt_barcode. A row
        matches an existing product by SKU, then barcode, then category, name and size. opening_stock (base units) is counted into this branch for new products only.
      </Text>
      {web ? (
        <View style={styles.row}>
          <Button title="Choose file" variant="secondary" size="sm" onPress={async () => { const text = await pickCsvFile(); if (text !== null) { setCsv(text); setResult(null); } }} />
          <Button title="Download template" variant="ghost" size="sm" onPress={downloadTemplate} />
        </View>
      ) : null}
      <Input label={web ? 'Or paste the CSV' : 'Paste the CSV'} value={csv} onChangeText={(v) => { setCsv(v); setResult(null); }} multiline
        placeholder={TEMPLATE} style={styles.textarea} autoCapitalize="none" autoCorrect={false} />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {result ? (
        <View style={styles.result}>
          <Text style={styles.resultHead}>
            {result.dry_run ? 'Check: ' : 'Imported: '}
            {result.products_created} new, {result.products_updated} updated products, {result.units_created + result.units_updated} units
            {result.categories_created ? `, ${result.categories_created} new categories` : ''}
            {result.errors.length ? `, ${result.errors.length} skipped` : ''}
          </Text>
          {result.dry_run && !result.errors.length ? <Text style={styles.ok}>No problems found. Tap Import to save.</Text> : null}
          <ScrollView style={{ maxHeight: 220 }}>
            {result.errors.map((e) => <Text key={e.row} style={styles.rowError}>Line {e.row}: {e.errors.join('; ')}</Text>)}
          </ScrollView>
        </View>
      ) : null}
    </Modal>
  );
};

const styles = StyleSheet.create({
  help: { ...typography.caption, color: colors.textSecondary, marginBottom: spacing.md },
  row: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md },
  textarea: { minHeight: 140, fontFamily: Platform.OS === 'web' ? 'monospace' : undefined, fontSize: 12 },
  error: { ...typography.caption, color: colors.danger },
  result: { padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surfaceLight, gap: spacing.xs },
  resultHead: { ...typography.bodyBold, color: colors.text },
  ok: { ...typography.caption, color: colors.success, fontFamily: fonts.semibold },
  rowError: { ...typography.caption, color: colors.danger, marginTop: 2 },
});
