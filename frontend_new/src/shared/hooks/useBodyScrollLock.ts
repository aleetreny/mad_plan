import { useEffect } from 'react';

let activeLocks = 0;

/**
 * Reference-counted body scroll lock so transitioning between overlays
 * (e.g. closing AgendaDrawer while opening EventModal) never unlocks early.
 */
export function useBodyScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return undefined;
    activeLocks += 1;
    if (activeLocks === 1) {
      document.body.style.overflow = 'hidden';
    }
    return () => {
      activeLocks = Math.max(0, activeLocks - 1);
      if (activeLocks === 0) {
        document.body.style.overflow = '';
      }
    };
  }, [locked]);
}
