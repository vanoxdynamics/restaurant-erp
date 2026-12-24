import { create } from 'zustand';
import {
  AccessBlockedError, ApiError, apiClient, Category, CartLine, Entitlements, isUnreachable, OfflineLease, OfflineSaleResult, StaffUser,
} from '@repo/api-client';
import { StaffRole } from '@repo/shared-utils';
import { queryClient } from '../queryClient';
import type { DeviceConfig } from '../stores/deviceStore';
import { billNumber, billTotals, financialYear, linesFromCart, seriesOf } from './bill';
import { useConnection } from './connection';
import { OfflineDatabase, openDatabase } from './database';
import { hashPin, PinHash, pinMatches } from './pin';
import { STOP_TEXT, toRequest, whyStopped } from './rules';
import type { OfflinePack, OfflineSale } from './types';

/** Small batches: a weak connection loses little when it drops, and the server takes a repeat without harm. */
const BATCH = 20;
const KEEP_SENT_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_WRONG_PINS = 5;

/** What the device last heard from the server, all from one conversation. */
interface Permission {
  branchId: string;
  lease: OfflineLease;
  pack: OfflinePack;
  aheadMs: number;
}
interface SavedCashier {
  branchId: string;
  user: StaffUser;
  pin: PinHash;
  wrong: number;
}
interface SavedShop {
  branchId: string;
  catalog: Category[];
  entitlements: Entitlements;
  savedAt: string;
}

const PERMISSION = 'permission';
const CASHIER = 'cashier';
const SHOP = 'shop';
const LAST_SEEN = 'lastSeen';

/** Offline billing is for shops with one counter and no kitchen: a KOT or a token cannot reach anyone without the server. */
export const canBillOffline = (e?: Entitlements) =>
  !!e && e.access === 'full' && e.modules.includes('offline_billing') && (e.category === 'grocery' || e.category === 'retail')
  && !e.settings.kitchen_tickets && !e.settings.tokens;

export class OfflineError extends Error {}
const NOT_SENT = 'Some offline sales could not be sent. They are kept here, and the till will keep trying.';

interface OfflineState {
  /** Null until the device's database is open, and for good where there is none (the Android apps). */
  db: OfflineDatabase | null;
  permission: Permission | null;
  /** The saved items this device sells from, and when they were saved. */
  shop: SavedShop | null;
  cashier: { id: string; name: string } | null;
  lastSeenAt: number;
  unsent: OfflineSale[];
  /** Kept for reprints, newest first. */
  sent: OfflineSale[];
  sending: boolean;
  sendError: string | null;

  load: () => Promise<void>;
  /** Signed in and online: keep what is needed to sell without the server, or forget it if the shop may not. */
  keepShop: (device: DeviceConfig, entitlements: Entitlements, catalog: Category[]) => Promise<void>;
  /** Ask for a fresh permission. Quiet when the server is away; a refusal ends offline billing on this device. */
  renew: (device: DeviceConfig) => Promise<void>;
  rememberCashier: (device: DeviceConfig, user: StaffUser, pin: string) => Promise<void>;
  signIn: (device: DeviceConfig, staffId: string, pin: string) => Promise<StaffUser>;
  sell: (input: {
    id: string; device: DeviceConfig; cashier: StaffUser; cart: CartLine[]; payment: OfflineSale['payment'];
  }) => Promise<OfflineSale>;
  send: (device: DeviceConfig) => Promise<void>;
}

/** Why this till cannot make an offline sale now, in words, or null when it can. */
export function offlineStop(state: OfflineState, branchId: string | undefined, cashPaise = 0): string | null {
  const { db, permission, shop, lastSeenAt, unsent } = state;
  const ready = !!db && !!permission && !!shop && permission.branchId === branchId && shop.branchId === branchId;
  const stop = whyStopped({ lease: ready ? permission.lease : null, lastSeenAt, aheadMs: permission?.aheadMs, unsent }, Date.now(), cashPaise);
  return stop && STOP_TEXT[stop];
}

export const useOfflineStore = create<OfflineState>((set, get) => {
  const seen = async (at: number) => {
    set({ lastSeenAt: at });
    await get().db?.put(LAST_SEEN, at);
  };
  const refreshSales = async () => {
    const db = get().db;
    if (db) set({ unsent: await db.unsent(), sent: await db.sent() });
  };
  const forget = async () => {
    set({ permission: null, shop: null, cashier: null });
    await get().db?.remove(PERMISSION, SHOP, CASHIER);
  };
  let renewing: Promise<void> | null = null;
  /** Signed in before the first permission arrived: kept in memory, and saved with it. */
  let newCashier: SavedCashier | null = null;

  return {
    db: null,
    permission: null,
    shop: null,
    cashier: null,
    lastSeenAt: 0,
    unsent: [],
    sent: [],
    sending: false,
    sendError: null,

    load: async () => {
      if (get().db) return;
      const db = await openDatabase();
      if (!db) return;
      await db.forgetSent(new Date(Date.now() - KEEP_SENT_MS).toISOString());
      const cashier = await db.get<SavedCashier>(CASHIER);
      set({
        permission: (await db.get<Permission>(PERMISSION)) ?? null,
        shop: (await db.get<SavedShop>(SHOP)) ?? null,
        cashier: cashier ? { id: cashier.user.id, name: cashier.user.full_name } : null,
        lastSeenAt: (await db.get<number>(LAST_SEEN)) ?? 0,
        unsent: await db.unsent(),
        sent: await db.sent(),
        db,
      });
    },

    keepShop: async (device, entitlements, catalog) => {
      const db = get().db;
      if (!db) return;
      if (!canBillOffline(entitlements)) {
        if (get().permission || get().shop) await forget();
        return;
      }
      const shop: SavedShop = { branchId: device.branchId, catalog, entitlements, savedAt: new Date().toISOString() };
      const first = get().shop?.branchId !== device.branchId;
      await db.put(SHOP, shop);
      set({ shop });
      if (first || !get().permission) await get().renew(device);
    },

    renew: (device) => {
      renewing ??= (async () => {
        const db = get().db;
        if (!db || get().shop?.branchId !== device.branchId) return;
        try {
          const lease = await apiClient.getOfflineLease(device.deviceToken);
          const aheadMs = Date.now() - Date.parse(lease.server_time);
          const pack = await apiClient.getOfflinePack(device.deviceToken);
          const permission: Permission = { branchId: device.branchId, lease, pack, aheadMs };
          await db.put(PERMISSION, permission);
          set({ permission });
          await seen(Date.now());
          const cashier = newCashier?.branchId === device.branchId ? newCashier : await db.get<SavedCashier>(CASHIER);
          if (cashier && (cashier === newCashier || cashier.wrong)) {
            await db.put(CASHIER, { ...cashier, wrong: 0 });
            set({ cashier: { id: cashier.user.id, name: cashier.user.full_name } });
          }
          newCashier = null;
        } catch (error) {
          if (isUnreachable(error)) return;
          // Refused (a switch is off, or the device was cut off): what it holds is still sent, but it makes no new offline sale.
          if (error instanceof AccessBlockedError || (error instanceof ApiError && (error.status === 401 || error.status === 403))) {
            set({ permission: null, cashier: null });
            await db.remove(PERMISSION, CASHIER);
          }
        }
      })().finally(() => {
        renewing = null;
      });
      return renewing;
    },

    rememberCashier: async (device, user, pin) => {
      const db = get().db;
      if (!db || user.role !== StaffRole.CASHIER) return;
      const cashier: SavedCashier = { branchId: device.branchId, user, pin: await hashPin(pin), wrong: 0 };
      if (get().permission?.branchId !== device.branchId) {
        newCashier = cashier;
        return;
      }
      await db.put(CASHIER, cashier);
      set({ cashier: { id: user.id, name: user.full_name } });
    },

    signIn: async (device, staffId, pin) => {
      const { db, shop } = get();
      const stop = offlineStop(get(), device.branchId);
      // A till that has only reached a limit of sales may still be opened: the cashier sees why on the selling screen.
      if (!db || !shop || !get().permission) throw new OfflineError('No internet connection. Check the connection and try again.');
      if (stop === STOP_TEXT.expired || stop === STOP_TEXT.clock || stop === STOP_TEXT.no_permission) throw new OfflineError(stop);
      const saved = await db.get<SavedCashier>(CASHIER);
      if (!saved || saved.branchId !== device.branchId || saved.user.id !== staffId) {
        throw new OfflineError(
          saved ? `No internet connection. Until it is back, only ${saved.user.full_name} can sign in on this till.`
            : 'No internet connection. Check the connection and try again.');
      }
      if (saved.wrong >= MAX_WRONG_PINS) throw new OfflineError('Too many wrong PINs. Connect to the internet to sign in.');
      // Counted before the check, so closing the page in between does not give a free try.
      await db.put(CASHIER, { ...saved, wrong: saved.wrong + 1 });
      if (!(await pinMatches(pin, saved.pin))) {
        const left = MAX_WRONG_PINS - saved.wrong - 1;
        throw new OfflineError(left > 0 ? `Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong PINs. Connect to the internet to sign in.');
      }
      await db.put(CASHIER, { ...saved, wrong: 0 });
      queryClient.setQueryData(['entitlements'], shop.entitlements);
      queryClient.setQueryData(['catalog'], shop.catalog);
      return saved.user;
    },

    sell: async ({ id, device, cashier, cart, payment }) => {
      const { db, permission, shop } = get();
      const refused = offlineStop(get(), device.branchId);
      if (refused || !db || !permission || !shop) throw new OfflineError(refused ?? STOP_TEXT.no_permission);
      const made = linesFromCart(cart, shop.catalog.flatMap((c) => c.items));
      if ('missing' in made) throw new OfflineError(`${made.missing} is not in the items saved on this till. Remove it to continue.`);
      const totals = billTotals(made.lines);
      const { lease, pack } = permission;
      const now = Date.now();
      const year = financialYear(new Date(now), pack.timezone);
      const series = seriesOf(pack.branch_code, lease.series_letter, year);
      // The logo is large and the same on every bill: a reprint takes the one in the permission.
      const { logo_data_url: _logo, ...details } = pack;
      const sale = await db.saveSale(id, series, pack.financial_year === year ? pack.last_number : 0, (n, waiting) => {
        const stop = whyStopped({ lease, lastSeenAt: get().lastSeenAt, aheadMs: permission.aheadMs, unsent: waiting }, now,
          payment.mode === 'cash' ? totals.grand_total_paise : 0);
        if (stop) throw new OfflineError(STOP_TEXT[stop]);
        return {
          client_sale_id: id,
          bill_number: billNumber(series, n),
          branch_id: device.branchId,
          sold_at: new Date(now).toISOString(),
          cashier_id: cashier.id,
          cashier_name: cashier.full_name,
          lease: lease.lease,
          lines: made.lines,
          ...totals,
          payment,
          pack: details,
        };
      });
      await seen(Math.max(get().lastSeenAt, now));
      await refreshSales();
      if (useConnection.getState().online) void get().send(device);
      return sale;
    },

    send: async (device) => {
      const db = get().db;
      if (!db || get().sending) return;
      set({ sending: true });
      let moved = false;
      let size = BATCH;
      const held = new Set<string>();
      try {
        for (;;) {
          // Only this branch's: a device moved to another business must not hand it someone else's sales.
          const batch = (await db.unsent()).filter((s) => s.branch_id === device.branchId && !held.has(s.client_sale_id)).slice(0, size);
          if (!batch.length) break;
          let results: OfflineSaleResult[];
          try {
            results = await apiClient.sendOfflineSales(device.deviceToken, batch.map(toRequest));
          } catch (error) {
            if (isUnreachable(error) || (error instanceof ApiError && error.status === 401)) throw error;
            // One sale the server trips over must not hold back the others: go one by one and leave that one for later.
            if (size === 1) held.add(batch[0].client_sale_id);
            size = 1;
            continue;
          }
          const at = new Date().toISOString();
          const done = batch.flatMap((sale) => {
            const result = results.find((r) => r.client_sale_id === sale.client_sale_id)?.result;
            return result ? [{ ...sale, sent: { at, result } }] : [];
          });
          batch.filter((sale) => !done.some((d) => d.client_sale_id === sale.client_sale_id)).forEach((sale) => held.add(sale.client_sale_id));
          if (!done.length) continue;
          await db.markSent(done);
          moved = true;
          await refreshSales();
        }
        set({ sendError: held.size ? NOT_SENT : null });
      } catch (error) {
        if (isUnreachable(error)) set({ sendError: null });
        else if (error instanceof ApiError && error.status === 401) {
          set({ sendError: 'This till was unlinked, so its offline sales cannot be sent. They are kept here. Ask a manager to link it again.' });
        } else set({ sendError: NOT_SENT });
      } finally {
        set({ sending: false });
        if (moved) void queryClient.invalidateQueries();
      }
    },
  };
});

/** The bill as printed: the logo is kept once with the permission, not with every sale. */
export const withLogo = (sale: OfflineSale): OfflineSale => ({
  ...sale,
  pack: { ...sale.pack, logo_data_url: useOfflineStore.getState().permission?.pack.logo_data_url },
});
