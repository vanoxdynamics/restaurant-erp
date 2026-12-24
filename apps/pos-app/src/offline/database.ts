import type { OfflineSale } from './types';

/**
 * Where the till keeps what it needs to bill alone, and the sales it has not sent yet. This is the version for phones and
 * terminals, which do not have it yet: `openDatabase` answers null and the app stays online-only. The browser's is in
 * database.web.ts.
 */
export interface OfflineDatabase {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  remove(...keys: string[]): Promise<void>;
  /** Sales waiting to be sent, oldest first. */
  unsent(): Promise<OfflineSale[]>;
  /** Sales already sent, newest first, kept a while for reprints. */
  sent(): Promise<OfflineSale[]>;
  /**
   * Take the series' next number and save the sale with it, in one step: either both happen or neither. `make` gets the number
   * and the sales waiting; what it throws cancels everything. A sale id already saved gives back that sale.
   */
  saveSale(id: string, series: string, atLeast: number, make: (n: number, waiting: OfflineSale[]) => OfflineSale): Promise<OfflineSale>;
  markSent(sales: OfflineSale[]): Promise<void>;
  /** Forget sales the server has kept, once they are older than `before`. */
  forgetSent(before: string): Promise<void>;
}

export async function openDatabase(): Promise<OfflineDatabase | null> {
  return null;
}
