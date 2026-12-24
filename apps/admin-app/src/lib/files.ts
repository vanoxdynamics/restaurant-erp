/**
 * Printing and CSV files on every platform the admin app runs on. On the web these use the browser (a print window, a file
 * input, a download); on iPhone and Android they use the system print sheet (AirPrint or the Android print service), the
 * Files picker, and the share sheet.
 */
import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { File, Paths } from 'expo-file-system';

const web = Platform.OS === 'web';

/** Print an HTML page (labels, statements). Resolves false when nothing could be opened, such as a blocked pop-up. */
export async function printHtml(html: string): Promise<boolean> {
  if (web) {
    if (typeof window === 'undefined') return false;
    const win = window.open('', '_blank');
    if (!win) return false;
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 400);
    return true;
  }
  // Closing the print sheet without printing also resolves; it isn't an error.
  await Print.printAsync({ html });
  return true;
}

/** Let the user choose a .csv file and read it as text. Resolves null when they cancel or the file can't be read. */
export async function pickCsvFile(): Promise<string | null> {
  if (web) {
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
  const picked = await DocumentPicker.getDocumentAsync({
    // CSV files arrive under several MIME types depending on the app that saved them; plain text covers the rest.
    type: ['text/csv', 'text/comma-separated-values', 'application/csv', 'text/plain', 'application/vnd.ms-excel'],
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  try {
    return await new File(picked.assets[0].uri).text();
  } catch {
    return null;
  }
}

/** Hand a CSV to the user: a download on the web, the share sheet (Save to Files, mail, WhatsApp) on a phone. */
export async function saveCsv(fileName: string, text: string): Promise<void> {
  if (web) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    return;
  }
  const file = new File(Paths.cache, fileName);
  file.create({ overwrite: true });
  await file.write(text);
  await Sharing.shareAsync(file.uri, { mimeType: 'text/csv', UTI: 'public.comma-separated-values-text', dialogTitle: fileName });
}
