import { create } from 'zustand';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { AccessBlockedError, ApiError, apiClient, AuthSession, BranchSummary, StaffUser } from '@repo/api-client';
import { StaffRole } from '@repo/shared-utils';

const SESSION_KEY = 'restaurant_admin_session';

interface StoredSession {
  token: string;
  expiresAt: number;
  user: StaffUser;
  branchId: string;
  branchName: string;
}

// SecureStore keeps the token in the iOS Keychain / Android Keystore. It is unavailable on
// web, where the preview build falls back to localStorage.
const storage = {
  async get(): Promise<StoredSession | null> {
    try {
      const raw =
        Platform.OS === 'web' ? globalThis.localStorage?.getItem(SESSION_KEY) ?? null : await SecureStore.getItemAsync(SESSION_KEY);
      return raw ? (JSON.parse(raw) as StoredSession) : null;
    } catch {
      return null;
    }
  },
  async set(session: StoredSession): Promise<void> {
    const raw = JSON.stringify(session);
    if (Platform.OS === 'web') globalThis.localStorage?.setItem(SESSION_KEY, raw);
    else await SecureStore.setItemAsync(SESSION_KEY, raw);
  },
  async clear(): Promise<void> {
    if (Platform.OS === 'web') globalThis.localStorage?.removeItem(SESSION_KEY);
    else await SecureStore.deleteItemAsync(SESSION_KEY);
  },
};

// 'password_change': signed in with a temporary password, held on the choose-a-password screen.
type AuthStatus = 'restoring' | 'signed_out' | 'password_change' | 'signed_in';

interface AuthState {
  status: AuthStatus;
  currentUser: StaffUser | null;
  activeBranchId: string;
  activeBranchName: string;
  branches: BranchSummary[];
  /** The business is locked: the lock screen replaces the app. Always together with `signed_out`, so nothing is left running. */
  blocked: AccessBlockedError | null;
  /** Who was signed in when the business locked, to fill in the sign-in form when they try again. */
  blockedUsername: string;
  restore: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  /** Replace the temporary password and finish signing in. */
  changePassword: (newPassword: string) => Promise<void>;
  logout: () => Promise<void>;
  /** The server refused because the business is locked: drop the session and show why. */
  block: (error: AccessBlockedError) => Promise<void>;
  /** Leave the lock screen for the sign-in form: signing in is what checks again, as the session is gone. */
  dismissBlocked: () => void;
  switchBranch: (branchId: string, branchName: string) => Promise<void>;
  /** Renames a branch on the server and everywhere it shows in the app (the header, the branch list, the saved session). */
  renameBranch: (branchId: string, name: string) => Promise<void>;
}

const ADMIN_ROLES = new Set<string>([StaffRole.OWNER, StaffRole.MANAGER]);

async function pickBranches(user: StaffUser): Promise<{ branches: BranchSummary[]; branch: BranchSummary | undefined }> {
  const branches = (await apiClient.getBranches()).filter((b) => b.is_active);
  const branch = branches.find((b) => b.id === user.branch_id) ?? branches[0];
  return { branches, branch };
}

// The password the person just signed in with while it is still temporary; kept only in memory, only until it is replaced.
let temporaryPassword = '';

/** Load the person's branches, save the session and show the app. */
async function finishSignIn(session: AuthSession): Promise<void> {
  const { branches, branch } = await pickBranches(session.user);
  if (!branch) {
    apiClient.setToken(undefined);
    throw new ApiError(403, 'no_branch', 'Your account is not linked to an active branch.');
  }
  await storage.set({
    token: session.access_token,
    expiresAt: session.expires_at,
    user: session.user,
    branchId: branch.id,
    branchName: branch.name,
  });
  useAuthStore.setState({
    status: 'signed_in',
    currentUser: session.user,
    branches,
    activeBranchId: branch.id,
    activeBranchName: branch.name,
    blocked: null,
    blockedUsername: '',
  });
}

const NO_SESSION = {
  status: 'signed_out' as const,
  currentUser: null,
  activeBranchId: '',
  activeBranchName: '',
  branches: [],
  blockedUsername: '',
};

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'restoring',
  currentUser: null,
  activeBranchId: '',
  activeBranchName: '',
  branches: [],
  blocked: null,
  blockedUsername: '',

  restore: async () => {
    const saved = await storage.get();
    if (!saved || saved.expiresAt <= Date.now()) {
      await storage.clear();
      set({ status: 'signed_out' });
      return;
    }
    apiClient.setToken(saved.token);
    set({ blockedUsername: saved.user.username });
    try {
      const user = await apiClient.getMe();
      const { branches } = await pickBranches(user);
      set({
        status: 'signed_in',
        currentUser: user,
        branches,
        activeBranchId: saved.branchId,
        // The name as the server has it now: it may have been renamed on another device.
        activeBranchName: branches.find((b) => b.id === saved.branchId)?.name ?? saved.branchName,
      });
    } catch (error) {
      // Offline at launch: keep the saved session rather than signing the user out.
      if (error instanceof ApiError && error.status === 0) {
        set({
          status: 'signed_in',
          currentUser: saved.user,
          activeBranchId: saved.branchId,
          activeBranchName: saved.branchName,
        });
        return;
      }
      apiClient.setToken(undefined);
      await storage.clear();
      set({ status: 'signed_out' });
    }
  },

  login: async (username, password) => {
    const session = await apiClient.login(username.trim(), password);
    if (!ADMIN_ROLES.has(session.user.role)) {
      apiClient.setToken(undefined);
      throw new ApiError(403, 'forbidden', 'This app is for owners and managers.');
    }
    if (session.user.must_change_password) {
      // A temporary password: nothing is saved and no data is loaded until the person has chosen their own.
      temporaryPassword = password;
      set({ status: 'password_change', currentUser: session.user });
      return;
    }
    await finishSignIn(session);
  },

  changePassword: async (newPassword) => {
    const session = await apiClient.changePassword(temporaryPassword, newPassword);
    temporaryPassword = '';
    await finishSignIn(session);
  },

  logout: async () => {
    temporaryPassword = '';
    apiClient.logout(); // ends the session on the server too, without waiting
    await storage.clear();
    set(NO_SESSION);
  },

  block: async (error) => {
    const { currentUser, blockedUsername } = get();
    apiClient.setToken(undefined);
    set({ ...NO_SESSION, blocked: error, blockedUsername: currentUser?.username ?? blockedUsername });
    // A copy that cannot be removed is refused by the server at the next launch anyway.
    await storage.clear().catch(() => undefined);
  },

  dismissBlocked: () => set({ blocked: null }),

  switchBranch: async (branchId, branchName) => {
    const saved = await storage.get();
    if (saved) await storage.set({ ...saved, branchId, branchName });
    set({ activeBranchId: branchId, activeBranchName: branchName });
  },

  renameBranch: async (branchId, name) => {
    const renamed = await apiClient.renameBranch(branchId, name);
    const { activeBranchId, branches } = useAuthStore.getState();
    const active = activeBranchId === branchId;
    if (active) {
      const saved = await storage.get();
      if (saved) await storage.set({ ...saved, branchName: renamed.name });
    }
    set({
      branches: branches.map((b) => (b.id === branchId ? { ...b, name: renamed.name } : b)),
      ...(active ? { activeBranchName: renamed.name } : {}),
    });
  },
}));

// A rejected token (expired or revoked) anywhere in the app signs the user out; a locked business also shows the lock screen.
apiClient.configure({
  onUnauthorized: () => void useAuthStore.getState().logout(),
  onAccessBlocked: (error) => void useAuthStore.getState().block(error),
});
