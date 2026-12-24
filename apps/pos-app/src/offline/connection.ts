import { create } from 'zustand';
import { apiClient } from '@repo/api-client';

/** While the server cannot be reached, ask again this often. */
const RETRY_MS = 5000;

interface ConnectionState {
  /** Decided by whether our server answers, not by the Wi-Fi icon: a router with no internet behind it is offline too. */
  online: boolean;
  /** Ask the server now; answers whether it is there. */
  check: () => Promise<boolean>;
}

let asking: Promise<boolean> | null = null;
let timer: ReturnType<typeof setInterval> | undefined;

/**
 * Whether the till can reach the server. There is no button for it: a cashier cannot choose to work offline. One failed request
 * is not enough, since a single request can fail for its own reasons, so the server is asked once more before going offline.
 */
export const useConnection = create<ConnectionState>((set, get) => {
  const change = (online: boolean) => {
    if (get().online !== online) set({ online });
    if (online && timer) {
      clearInterval(timer);
      timer = undefined;
    } else if (!online && !timer) {
      timer = setInterval(() => void get().check(), RETRY_MS);
    }
  };
  return {
    online: true,
    check: () => {
      asking ??= apiClient.ping().then((reached) => {
        asking = null;
        change(reached);
        return reached;
      });
      return asking;
    },
  };
});

apiClient.configure({
  onReach: (reached) => {
    const { online, check } = useConnection.getState();
    if (reached !== online) void check();
  },
});

// The browser notices a lost network first; it is still the server's answer that counts.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const ask = () => void useConnection.getState().check();
  window.addEventListener('offline', ask);
  window.addEventListener('online', ask);
}
