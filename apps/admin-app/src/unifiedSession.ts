import { apiClient } from '@repo/api-client';
import { useAuthStore } from './stores/authStore';
import { useEntryStore } from '../../pos-app/src/entry';
import { useSessionStore } from '../../pos-app/src/stores/sessionStore';
import { useLockStore } from '../../pos-app/src/stores/lockStore';

/**
 * The admin screens and the till each register their own handler for "the session ended" and "the business is locked" on the
 * one shared API client, and the last to load would win. This one decides by who is signed in, and replaces both.
 */
const adminActive = () => useEntryStore.getState().mode === 'owner' || useAuthStore.getState().status !== 'signed_out';

apiClient.configure({
  onUnauthorized: () => {
    if (adminActive()) void useAuthStore.getState().logout();
    else useSessionStore.getState().lock();
  },
  onAccessBlocked: (error) => {
    if (adminActive()) void useAuthStore.getState().block(error);
    else useLockStore.getState().block(error);
  },
});
