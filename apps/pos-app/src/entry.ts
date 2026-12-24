import { create } from 'zustand';

/**
 * When the POS screens run inside the combined Vanox app (apps/admin-app), which half is showing.
 * `owner`: the owner and manager sign-in (username and password), and the admin screens after it.
 * `staff`: the tablet's PIN sign-in, and the till screens after it.
 * The standalone POS app is always `staff` and shows no link to the owner sign-in.
 */
interface EntryState {
  mode: 'owner' | 'staff';
  /** Set only by the combined app: leave the staff sign-in for the owner sign-in. */
  toOwner?: () => void;
  setMode: (mode: 'owner' | 'staff') => void;
  setToOwner: (toOwner: () => void) => void;
}

export const useEntryStore = create<EntryState>((set) => ({
  mode: 'staff',
  setMode: (mode) => set({ mode }),
  setToOwner: (toOwner) => set({ toOwner }),
}));
