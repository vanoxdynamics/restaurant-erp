import { create } from 'zustand';
import { AccessBlockedError, ApiError, apiClient } from '@repo/api-client';
import { StaffRole } from '@repo/shared-utils';
import { rosterCacheKey, useDeviceStore } from './deviceStore';
import { useSessionStore } from './sessionStore';
import { storage } from './storage';

interface LockState {
  /** The business is locked: the lock screen replaces the whole app until the server lets this device in again. */
  blocked: AccessBlockedError | null;
  /** Someone was signed in (or signing in) when it locked, so there is someone to sign out. */
  hasSession: boolean;
  checking: boolean;
  note: string | null;
  block: (error: AccessBlockedError) => void;
  /** Ask the server again, with the device's own link: the session is gone. */
  tryAgain: () => Promise<void>;
  /** Leave the lock screen for the sign-in list, which checks again and locks again if need be. */
  dismiss: () => void;
}

const OPEN = { blocked: null, hasSession: false, checking: false, note: null };

/** A device call only hears the general "inactive" answer: it must not replace what the owner was told a moment ago. */
const saysLess = (next: AccessBlockedError, current: AccessBlockedError) =>
  next.code === current.code && next.reason === 'inactive' && current.reason !== 'inactive';

/**
 * Whether the business is locked. Nothing here enforces it (the server refuses every request); it ends the session and says why.
 * The device stays linked, so a business that is let back in does not have to link its tablets again.
 */
export const useLockStore = create<LockState>((set, get) => ({
  ...OPEN,

  block: (error) => {
    const { blocked, hasSession } = get();
    const session = useSessionStore.getState();
    const device = useDeviceStore.getState().device;
    set({
      blocked: blocked && saysLess(error, blocked) ? blocked : error,
      hasSession: hasSession || !!session.user || session.signingIn,
    });
    // The print station's device call often hears of the lock first, and only in general terms. An owner who is signed in is told
    // why: one last question with their session, sent before it is dropped on the next line.
    if (session.user?.role === StaffRole.OWNER && error.reason === 'inactive') {
      apiClient.getMe().catch((answer: unknown) => {
        if (answer instanceof AccessBlockedError && get().blocked && get().hasSession) set({ blocked: answer });
      });
    }
    session.lock();
    // The server no longer lists the staff of a locked business, so neither does the saved copy.
    if (device) void storage.remove(rosterCacheKey(device.branchId)).catch(() => undefined);
  },

  tryAgain: async () => {
    if (get().checking) return;
    const device = useDeviceStore.getState().device;
    if (!device) return set(OPEN);
    set({ checking: true, note: null });
    try {
      await apiClient.getDeviceBranch(device.deviceToken);
      set(OPEN);
    } catch (error) {
      if (error instanceof AccessBlockedError) set({ checking: false, note: 'Checked just now: still locked.' });
      // The device was cut off meanwhile: the sign-in list says so and offers to link it again.
      else if (error instanceof ApiError && error.status === 401) set(OPEN);
      else set({ checking: false, note: error instanceof ApiError ? error.message : 'Could not check. Try again.' });
    }
  },

  dismiss: () => set(OPEN),
}));

// Any refusal because of a lock, at sign-in, mid-session or on a device call.
apiClient.configure({ onAccessBlocked: (error) => useLockStore.getState().block(error) });
