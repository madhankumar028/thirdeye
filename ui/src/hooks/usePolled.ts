import { useEffect, useState } from 'react';

/**
 * Fetch a background result for the current diff and keep polling while the
 * server reports it as still running. Errors leave it null: these results
 * are extras, and the diff works without them.
 */
export function usePolled<T extends { status: string }>(load: () => Promise<T>, stamp: string | undefined, intervalMs = 1500): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    if (!stamp) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await load();
        if (stop) return;
        setValue(result);
        if (result.status === 'running') timer = setTimeout(() => void poll(), intervalMs);
      } catch {
        if (!stop) setValue(null);
      }
    };
    void poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // `load` is a stable module-level function.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, intervalMs]);
  return value;
}
