import { useEffect, useMemo, useRef, useState } from 'react';
import type { DiffResponse } from '../../../src/types';
import type { Side } from '../comments';
import { fileDomId } from '../components/FileView';
import { useSwipe } from './useSwipe';

type Slide = 'left' | 'right' | null;

function slideDirection(target: number, current: number): Slide {
  if (target > current) return 'right';
  if (target < current) return 'left';
  return null;
}

interface Options {
  diff: DiffResponse | null;
  compact: boolean;
  exportOpen: boolean;
  /** Open a file that was folded away. */
  reveal: (path: string) => void;
  closeDrawer: () => void;
}

/** Which file is on screen: paging with swipe on phones, scrolling to a file or line on larger screens. */
export function useNavigation({ diff, compact, exportOpen, reveal, closeDrawer }: Options) {
  const [activePath, setActivePath] = useState<string | null>(null);
  // Phones show one page at a time: the overview (null) or a single file.
  const [pagePath, setPagePath] = useState<string | null>(null);
  const [slideFrom, setSlideFrom] = useState<Slide>(null);
  const mainRef = useRef<HTMLElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  const pages: (string | null)[] = useMemo(() => [null, ...(diff?.files.map((f) => f.path) ?? [])], [diff]);
  // A refresh can drop the file on screen; fall back to the overview.
  const pageIndex = Math.max(0, pages.indexOf(pagePath));
  const currentFile = compact && pageIndex > 0 ? diff?.files[pageIndex - 1] : undefined;

  const goToPage = (index: number, from: Slide = null) => {
    const target = pages[Math.min(Math.max(index, 0), pages.length - 1)] ?? null;
    setSlideFrom(from);
    setPagePath(target);
    if (target) setActivePath(target);
    window.scrollTo(0, 0);
  };
  const prevPage = () => goToPage(pageIndex - 1, 'left');
  const nextPage = () => goToPage(pageIndex + 1, 'right');

  useSwipe(mainRef, pageRef, {
    enabled: compact,
    canPrev: pageIndex > 0,
    canNext: pageIndex < pages.length - 1,
    onPrev: prevPage,
    onNext: nextPage,
  });

  // Arrow keys page through files on phones with keyboards (and when testing).
  useEffect(() => {
    if (!compact) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('textarea, input') || exportOpen) return;
      if (e.key === 'ArrowLeft' && pageIndex > 0) prevPage();
      if (e.key === 'ArrowRight' && pageIndex < pages.length - 1) nextPage();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const selectFile = (path: string | null) => {
    closeDrawer();
    if (compact) {
      const i = pages.indexOf(path);
      goToPage(i, slideDirection(i, pageIndex));
      return;
    }
    if (!path) return;
    setActivePath(path);
    reveal(path);
    requestAnimationFrame(() => document.getElementById(fileDomId(path))?.scrollIntoView({ block: 'start' }));
  };

  /** Scroll to a line of a file and flash it; falls back to the file header. */
  const jumpTo = (path: string, side: Side, line: number) => {
    selectFile(path);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const section = document.getElementById(fileDomId(path));
        const row = section?.querySelector<HTMLElement>(`tr[data-anchors~="${side}:${line}"]`);
        if (!row) return;
        row.scrollIntoView({ block: 'center' });
        row.classList.remove('flash');
        void row.offsetWidth; // restart the animation
        row.classList.add('flash');
      }),
    );
  };

  return { activePath, pagePath, slideFrom, mainRef, pageRef, pages, pageIndex, currentFile, prevPage, nextPage, selectFile, jumpTo };
}

export type Navigation = ReturnType<typeof useNavigation>;
