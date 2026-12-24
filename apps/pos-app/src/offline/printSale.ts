import { printHtml } from '../printing/printHtml';
import { usePrinterSettings } from '../stores/printerStore';
import { withLogo } from './offlineStore';
import { receiptHtml } from './receipt';
import type { OfflineSale } from './types';

/** Print a sale made on this till, laid out as the server would. It says OFFLINE at its foot until the server has it. */
export async function printSale(sale: OfflineSale): Promise<void> {
  const paperMm = usePrinterSettings.getState().paperMm;
  await printHtml(receiptHtml(withLogo(sale), paperMm, !sale.sent), paperMm);
}
