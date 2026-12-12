import { useEffect, useState } from 'react';
import type { ViewMode } from '../components/FileView';

const VIEW_KEY = 'thirdeye:view';

function initialView(): ViewMode {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(VIEW_KEY);
  } catch {
    /* storage blocked (sandboxed frame, private mode): use the default */
  }
  if (saved === 'unified' || saved === 'split') return saved;
  return window.matchMedia('(min-width: 1100px)').matches ? 'split' : 'unified';
}

/** Unified or split diff, remembered between visits. */
export function useViewMode() {
  const [view, setView] = useState<ViewMode>(initialView);
  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      /* storage blocked: the choice lasts for this visit only */
    }
  }, [view]);
  return [view, setView] as const;
}
