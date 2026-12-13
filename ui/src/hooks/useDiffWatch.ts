import { useEffect, useState } from 'react';
import type { DiffResponse } from '../../../src/types';
import { fetchFingerprint } from '../api';

const POLL_MS = 20_000;

/**
 * True once the code on disk differs from the diff on screen. It looks when the tab regains focus and every
 * 20 seconds while the tab is visible, and never reloads anything itself. Pull requests and servers that
 * cannot say (the demo) never report a change.
 */
export function useDiffWatch(diff: DiffResponse | null): boolean {
  const [latest, setLatest] = useState<string | null>(null);
  const shown = diff?.fingerprint;

  useEffect(() => {
    if (!shown) return;
    let stopped = false;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      fetchFingerprint().then(
        (print) => {
          if (!stopped && print) setLatest(print);
        },
        () => undefined, // a failed check is not a change
      );
    };
    const timer = window.setInterval(check, POLL_MS);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [shown]);

  return Boolean(shown && latest && latest !== shown);
}
