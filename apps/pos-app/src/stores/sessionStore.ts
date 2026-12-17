import { create } from 'zustand';
import { apiClient, StaffUser } from '@repo/api-client';

/** Lock the till after this long without a touch. */
export const IDLE_LOCK_MS = 2 * 60 * 1000;

interface SessionState {
  user: StaffUser | null;
  /** A PIN is being checked. */
  signingIn: boolean;
  lastActivity: number;
  signIn: (deviceToken: string, staffId: string, pin: string) => Promise<void>;
  lock: () => void;
  touch: () => void;
}

/**
 * The signed-in waiter. Kept in memory only: a shared tablet always returns to the PIN pad
 * after a restart, a lock, or two minutes idle.
 */
export const useSessionStore = create<SessionState>((set) => ({
  user: null,
  signingIn: false,
  lastActivity: Date.now(),

  signIn: async (deviceToken, staffId, pin) => {
    set({ signingIn: true });
    try {
      const session = await apiClient.pinLogin(deviceToken, staffId, pin);
      set({ user: session.user, lastActivity: Date.now() });
    } finally {
      set({ signingIn: false });
    }
  },

  lock: () => {
    apiClient.logout(); // ends the session on the server too, without waiting: the till locks at once, even offline
    set({ user: null });
  },

  touch: () => set({ lastActivity: Date.now() }),
}));

// An expired or revoked token anywhere locks the till.
apiClient.configure({ onUnauthorized: () => useSessionStore.getState().lock() });
