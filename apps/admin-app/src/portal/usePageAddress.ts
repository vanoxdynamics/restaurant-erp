import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { fromHash, Place, toHash } from './address';

const web = Platform.OS === 'web' && typeof window !== 'undefined';

/** The page named in the browser's address when the app opens; null on phones. */
export const openingPlace = (): Place | null => (web ? fromHash(window.location.hash) : null);

/** Web only: keep the browser's address on the open page, and follow the back and forward buttons. */
export function usePageAddress(place: Place, open: (place: Place) => void): void {
  const hash = toHash(place);
  const latest = useRef(open);
  latest.current = open;

  useEffect(() => {
    if (!web || window.location.hash === hash) return;
    // The first page replaces the bare address, so Back leaves the portal instead of landing on it again.
    if (fromHash(window.location.hash)) window.history.pushState(null, '', hash);
    else window.history.replaceState(null, '', hash);
  }, [hash]);

  useEffect(() => {
    if (!web) return;
    const follow = () => {
      const next = fromHash(window.location.hash);
      if (next) latest.current(next);
    };
    window.addEventListener('popstate', follow);
    return () => window.removeEventListener('popstate', follow);
  }, []);
}
