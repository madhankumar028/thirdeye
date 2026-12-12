import { useEffect, useMemo, useState } from 'react';
import type { DiffResponse } from '../../../src/types';

/** Which files are folded away and which are marked Viewed. Viewed marks are remembered per diff, like on GitHub. */
export function useFolding(diff: DiffResponse | null) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [viewed, setViewed] = useState<Set<string>>(new Set());

  const viewedKey = diff ? `thirdeye:viewed:${diff.repoRoot}:${diff.base}` : null;
  useEffect(() => {
    if (!viewedKey) return;
    try {
      const raw = localStorage.getItem(viewedKey);
      setViewed(new Set(raw ? (JSON.parse(raw) as string[]) : []));
    } catch {
      setViewed(new Set());
    }
  }, [viewedKey]);

  const toggleViewed = (path: string) => {
    setViewed((prev) => {
      const next = new Set(prev);
      const nowViewed = !next.has(path);
      if (nowViewed) next.add(path);
      else next.delete(path);
      // Viewing a file folds it away, as on GitHub; un-viewing opens it again.
      setCollapsed((c) => {
        const n = new Set(c);
        if (nowViewed) n.add(path);
        else n.delete(path);
        return n;
      });
      try {
        if (viewedKey) localStorage.setItem(viewedKey, JSON.stringify([...next]));
      } catch {
        /* storage blocked: marks last for this visit only */
      }
      return next;
    });
  };

  const toggleCollapsed = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  /** Open a file that was folded away. */
  const reveal = (path: string) =>
    setCollapsed((prev) => {
      if (!prev.has(path)) return prev;
      const next = new Set(prev);
      next.delete(path);
      return next;
    });

  const viewedCount = useMemo(() => (diff?.files ?? []).filter((f) => viewed.has(f.path)).length, [diff, viewed]);

  return {
    collapsed,
    viewed,
    viewedCount,
    toggleViewed,
    toggleCollapsed,
    reveal,
    collapseAll: () => setCollapsed(new Set((diff?.files ?? []).map((f) => f.path))),
    expandAll: () => setCollapsed(new Set()),
  };
}
