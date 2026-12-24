import { useEffect } from 'react';
import { useCatalog, useEntitlements } from '@repo/api-client';
import { useDeviceStore } from '../stores/deviceStore';
import { useSessionStore } from '../stores/sessionStore';
import { useConnection } from './connection';
import { canBillOffline, useOfflineStore } from './offlineStore';

/** The permission is renewed well before it runs out, and a switch the owner turns off reaches the till in this time. */
const RENEW_MS = 10 * 60 * 1000;
const RESEND_MS = 60 * 1000;

/**
 * Works in the background of a linked till: sends what was sold offline as soon as the server answers, whoever is signed in
 * (or nobody), and keeps the permission to sell offline fresh. A shop without offline billing causes no calls here.
 */
export function OfflineKeeper({ locked }: { locked: boolean }): null {
  const device = useDeviceStore((s) => s.device);
  const online = useConnection((s) => s.online);
  const { db, load, send, renew } = useOfflineStore();
  const waiting = useOfflineStore((s) => s.unsent.filter((sale) => sale.branch_id === device?.branchId).length);
  const mayRenew = useOfflineStore((s) => !!s.shop && s.shop.branchId === device?.branchId) && !locked;

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!db || !device || !online || !waiting) return;
    void send(device);
    const timer = setInterval(() => void send(device), RESEND_MS);
    return () => clearInterval(timer);
    // `waiting` only as yes or no: sending already goes on until nothing is left.
  }, [db, device, online, waiting > 0, send]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!db || !device || !online || !mayRenew) return;
    void renew(device);
    const timer = setInterval(() => void renew(device), RENEW_MS);
    return () => clearInterval(timer);
  }, [db, device, online, mayRenew, renew]);

  return null;
}

/** On the selling screen: save the items and the shop's settings each time they load, for the day the connection drops. */
export function useKeepShop(): void {
  const device = useDeviceStore((s) => s.device);
  const offlineSession = useSessionStore((s) => s.offline);
  const db = useOfflineStore((s) => s.db);
  const keepShop = useOfflineStore((s) => s.keepShop);
  const catalog = useCatalog();
  const entitlements = useEntitlements();
  const mayBill = canBillOffline(entitlements.data);

  useEffect(() => {
    if (!db || !device || offlineSession || !catalog.data || !entitlements.data) return;
    void keepShop(device, entitlements.data, catalog.data);
  }, [db, device, offlineSession, catalog.data, catalog.dataUpdatedAt, mayBill, keepShop]); // eslint-disable-line react-hooks/exhaustive-deps
}
