import type { OfflineDatabase } from './database';
import type { OfflineSale } from './types';

const NAME = 'till-offline';
const VALUES = 'values';
const WAITING = 'waiting';
const SENT = 'sent';

const answer = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** Settles only when the browser says the whole step is on disk (or none of it is). */
const finished = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Could not save on this device.'));
    tx.onerror = () => undefined; // an abort follows
  });

const oldestFirst = (a: OfflineSale, b: OfflineSale) => a.sold_at.localeCompare(b.sold_at) || a.bill_number.localeCompare(b.bill_number);

/** The browser's own database. It needs a secure page (https or localhost), as does checking a PIN on the device. */
export async function openDatabase(): Promise<OfflineDatabase | null> {
  if (typeof indexedDB === 'undefined' || !globalThis.crypto?.subtle) return null;
  let db: IDBDatabase;
  try {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(VALUES);
      request.result.createObjectStore(WAITING, { keyPath: 'client_sale_id' });
      request.result.createObjectStore(SENT, { keyPath: 'client_sale_id' });
    };
    db = await answer(request);
  } catch {
    return null; // private windows of some browsers
  }
  // Ask the browser not to clear this site's data when the disk is short.
  void navigator.storage?.persist?.().catch(() => undefined);

  const write = (stores: string[]) => db.transaction(stores, 'readwrite', { durability: 'strict' });
  const readAll = async (store: string) => (await answer(db.transaction(store).objectStore(store).getAll())) as OfflineSale[];

  return {
    get: (key) => answer(db.transaction(VALUES).objectStore(VALUES).get(key)),
    put: (key, value) => {
      const tx = write([VALUES]);
      const done = finished(tx);
      tx.objectStore(VALUES).put(value, key);
      return done;
    },
    remove: (...keys) => {
      const tx = write([VALUES]);
      const done = finished(tx);
      keys.forEach((key) => tx.objectStore(VALUES).delete(key));
      return done;
    },
    unsent: async () => (await readAll(WAITING)).sort(oldestFirst),
    sent: async () => (await readAll(SENT)).sort((a, b) => oldestFirst(b, a)),

    saveSale: async (id, series, atLeast, make) => {
      const tx = write([VALUES, WAITING, SENT]);
      const done = finished(tx);
      done.catch(() => undefined); // reported below
      try {
        const existing = ((await answer(tx.objectStore(WAITING).get(id))) ?? (await answer(tx.objectStore(SENT).get(id)))) as OfflineSale | undefined;
        if (existing) return existing;
        const waiting = ((await answer(tx.objectStore(WAITING).getAll())) as OfflineSale[]).sort(oldestFirst);
        const last = ((await answer(tx.objectStore(VALUES).get(`number:${series}`))) as number | undefined) ?? 0;
        const next = Math.max(last, atLeast) + 1;
        const sale = make(next, waiting);
        tx.objectStore(VALUES).put(next, `number:${series}`);
        tx.objectStore(WAITING).add(sale);
        await done;
        return sale;
      } catch (error) {
        try {
          tx.abort();
        } catch {
          // already over
        }
        throw error;
      }
    },

    markSent: (sales) => {
      const tx = write([WAITING, SENT]);
      const done = finished(tx);
      for (const sale of sales) {
        tx.objectStore(SENT).put(sale);
        tx.objectStore(WAITING).delete(sale.client_sale_id);
      }
      return done;
    },
    forgetSent: async (before) => {
      const old = (await readAll(SENT)).filter((s) => s.sent!.result !== 'unreadable' && s.sent!.at < before);
      if (!old.length) return;
      const tx = write([SENT]);
      const done = finished(tx);
      old.forEach((s) => tx.objectStore(SENT).delete(s.client_sale_id));
      await done;
    },
  };
}
