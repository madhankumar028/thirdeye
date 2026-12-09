import { useEffect, useRef, type RefObject } from 'react';

interface SwipeOptions {
  enabled: boolean;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
}

/** Ignore gestures that start where a horizontal drag means something else. */
function ignoreTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  if (target.closest('textarea, input, select, .composer, .modal, [data-no-swipe]')) return true;
  // Inside something that scrolls sideways, let it scroll.
  for (let el: Element | null = target; el && el !== document.body; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const ox = getComputedStyle(el).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
  }
  return false;
}

/**
 * Horizontal swipe between pages. Listens on `areaRef` and drags `pageRef`
 * along with the finger; past the threshold it slides the page out and calls
 * onPrev/onNext. Vertical scrolling is left to the browser (touch-action: pan-y).
 */
export function useSwipe(
  areaRef: RefObject<HTMLElement | null>,
  pageRef: RefObject<HTMLElement | null>,
  opts: SwipeOptions,
): void {
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    const area = areaRef.current;
    if (!area || !opts.enabled) return;

    let startX = 0;
    let startY = 0;
    let startT = 0;
    let axis: 'x' | 'y' | null = null;
    let active = false;
    let dx = 0;

    const setX = (x: number, animate: boolean) => {
      const page = pageRef.current;
      if (!page) return;
      page.style.transition = animate ? 'transform 160ms ease-out' : 'none';
      page.style.transform = x ? `translateX(${x}px)` : '';
    };

    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      active = false;
      if (!t || e.touches.length > 1 || ignoreTarget(e.target)) return;
      // Leave the screen edges to the OS back/forward gestures.
      if (t.clientX < 16 || t.clientX > window.innerWidth - 16) return;
      startX = t.clientX;
      startY = t.clientY;
      startT = performance.now();
      axis = null;
      dx = 0;
      active = true;
    };

    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!active || !t) return;
      const mx = t.clientX - startX;
      const my = t.clientY - startY;
      if (!axis) {
        if (Math.abs(mx) < 10 && Math.abs(my) < 10) return;
        axis = Math.abs(mx) > Math.abs(my) * 1.2 ? 'x' : 'y';
        if (axis === 'y' || window.getSelection()?.toString()) {
          active = false;
          return;
        }
      }
      const { canPrev, canNext } = optsRef.current;
      const blocked = (mx > 0 && !canPrev) || (mx < 0 && !canNext);
      dx = blocked ? mx * 0.25 : mx; // rubber-band at the ends
      setX(dx, false);
    };

    const onEnd = () => {
      if (!active || axis !== 'x') return;
      active = false;
      const { canPrev, canNext, onPrev, onNext } = optsRef.current;
      const width = area.clientWidth;
      const velocity = Math.abs(dx) / Math.max(1, performance.now() - startT);
      const far = Math.abs(dx) > Math.min(120, width * 0.25) || (Math.abs(dx) > 40 && velocity > 0.5);
      const go = far && (dx < 0 ? canNext : canPrev);
      if (!go) {
        setX(0, true);
        return;
      }
      setX(dx < 0 ? -width : width, true);
      window.setTimeout(() => {
        if (dx < 0) onNext();
        else onPrev();
        setX(0, false);
      }, 140);
    };

    area.addEventListener('touchstart', onStart, { passive: true });
    area.addEventListener('touchmove', onMove, { passive: true });
    area.addEventListener('touchend', onEnd);
    const onCancel = () => {
      if (active) setX(0, true);
      active = false;
    };
    area.addEventListener('touchcancel', onCancel);
    return () => {
      area.removeEventListener('touchstart', onStart);
      area.removeEventListener('touchmove', onMove);
      area.removeEventListener('touchend', onEnd);
      area.removeEventListener('touchcancel', onCancel);
    };
  }, [areaRef, pageRef, opts.enabled]);
}
