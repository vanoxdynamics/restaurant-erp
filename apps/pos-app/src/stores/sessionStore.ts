import { create } from 'zustand';
import { apiClient, isUnreachable, StaffUser } from '@repo/api-client';
import { useConnection } from '../offline/connection';
import { useOfflineStore } from '../offline/offlineStore';
import type { DeviceConfig } from './deviceStore';

/** Lock the till after this long without a touch. */
export const IDLE_LOCK_MS = 2 * 60 * 1000;

interface SessionState {
  user: StaffUser | null;
  /** Let in by the till itself while the server was away: this session can only sell offline. */
  offline: boolean;
  /** A PIN is being checked. */
  signingIn: boolean;
  lastActivity: number;
  /** Shown on the sign-in list: why the till went back to it. */
  note: string | null;
  signIn: (device: DeviceConfig, staffId: string, pin: string) => Promise<void>;
  lock: (note?: string) => void;
  touch: () => void;
}

/**
 * The signed-in waiter. Kept in memory only: a shared tablet always returns to the PIN pad
 * after a restart, a lock, or two minutes idle.
 */
export const useSessionStore = create<SessionState>((set) => ({
  user: null,
  offline: false,
  note: null,
  signingIn: false,
  lastActivity: Date.now(),

  signIn: async (device, staffId, pin) => {
    set({ signingIn: true });
    try {
      try {
        if (!useConnection.getState().online && !(await useConnection.getState().check())) throw null;
        const session = await apiClient.pinLogin(device.deviceToken, staffId, pin);
        set({ user: session.user, offline: false, note: null, lastActivity: Date.now() });
        void useOfflineStore.getState().rememberCashier(device, session.user, pin).catch(() => undefined);
      } catch (error) {
        if (error !== null && !isUnreachable(error)) throw error;
        // The server is away. Only the till itself can let someone in now, and only to sell.
        apiClient.setToken(undefined);
        const user = await useOfflineStore.getState().signIn(device, staffId, pin);
        set({ user, offline: true, note: null, lastActivity: Date.now() });
      }
    } finally {
      set({ signingIn: false });
    }
  },

  lock: (note) => {
    apiClient.logout(); // ends the session on the server too, without waiting: the till locks at once, even offline
    set({ user: null, offline: false, note: note ?? null });
  },

  touch: () => set({ lastActivity: Date.now() }),
}));

// An expired or revoked token anywhere locks the till.
apiClient.configure({ onUnauthorized: () => useSessionStore.getState().lock() });
