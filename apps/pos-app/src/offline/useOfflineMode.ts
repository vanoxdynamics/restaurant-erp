import { useDeviceStore } from '../stores/deviceStore';
import { useSessionStore } from '../stores/sessionStore';
import { useConnection } from './connection';
import { offlineStop, useOfflineStore } from './offlineStore';

/** How the selling screen should behave right now. */
export function useOfflineMode() {
  const branchId = useDeviceStore((s) => s.device?.branchId);
  const online = useConnection((s) => s.online);
  const offlineSession = useSessionStore((s) => s.offline);
  const state = useOfflineStore();
  const enabled = !!state.db && !!state.permission && state.permission.branchId === branchId;
  return {
    online,
    /** Bills are made on the till: the server is away, or whoever is signed in was let in without it. */
    offline: !online || offlineSession,
    /** This till is allowed to bill offline at all. */
    enabled,
    /** Why it cannot make an offline sale at this moment. */
    stop: offlineStop(state, branchId),
    waiting: state.unsent.filter((s) => s.branch_id === branchId).length,
    sending: state.sending,
    sendError: state.sendError,
    savedAt: state.shop?.savedAt,
  };
}
