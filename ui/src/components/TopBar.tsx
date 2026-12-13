import { useEffect, useRef } from 'react';
import type { DiffResponse } from '../../../src/types';
import { ReviewMenu, type ReviewDraft } from './ReviewMenu';
import type { ViewMode } from './FileView';

interface Props {
  diff: DiffResponse | null;
  compact: boolean;
  totals: { additions: number; deletions: number };
  view: ViewMode;
  onView: (v: ViewMode) => void;
  loading: boolean;
  onRefresh: () => void;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  commentCount: number;
  onSend: () => void;
  onExport: () => void;
  review: ReviewDraft;
  onReview: (r: ReviewDraft) => void;
}

function RepoTitle({ diff }: { diff: DiffResponse }) {
  const { pr } = diff;
  return (
    <span className="repo">
      {diff.repoName}
      {pr ? (
        <a className="base pr-link" href={pr.url} target="_blank" rel="noreferrer" title={`${pr.title} (opens on GitHub)`}>
          #{pr.number}
        </a>
      ) : (
        <span className="base">{diff.base === 'working tree' ? 'working tree' : `vs ${diff.base}`}</span>
      )}
    </span>
  );
}

function ViewToggle({ view, onView }: { view: ViewMode; onView: (v: ViewMode) => void }) {
  return (
    <div className="segmented" role="group" aria-label="Diff view">
      <button type="button" aria-pressed={view === 'unified'} onClick={() => onView('unified')}>
        Unified
      </button>
      <button type="button" aria-pressed={view === 'split'} onClick={() => onView('split')}>
        Split
      </button>
    </div>
  );
}

function RefreshButton({ loading, onRefresh }: { loading: boolean; onRefresh: () => void }) {
  return (
    <button type="button" className="btn" onClick={onRefresh} disabled={loading} title="Re-run git diff" aria-label="Refresh diff">
      <span aria-hidden>↻</span>
      <span className="label-long">{loading ? ' Loading…' : ' Refresh'}</span>
    </button>
  );
}

/** Why the review buttons are greyed out: hover text does not exist on touch screens, so it is also shown inline. */
const NEEDS_COMMENT = 'Add a comment on a line first: tap a line number';

/** The bar across the top: repository, diff totals, view and refresh, and the review actions. */
export function TopBar(p: Props) {
  // Sticky file headers sit below this bar, whose height changes as it wraps.
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--topbar-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { diff } = p;
  const files = diff?.files.length ?? 0;
  return (
    <header className="topbar" ref={ref}>
      <div className="title">
        <span className="logo" aria-hidden>
          ◉
        </span>
        <strong className="brand">Thirdeye</strong>
        {diff && <RepoTitle diff={diff} />}
      </div>
      {p.compact ? (
        <div className="actions">
          <ViewToggle view={p.view} onView={p.onView} />
          <RefreshButton loading={p.loading} onRefresh={p.onRefresh} />
        </div>
      ) : (
        <>
          <div className="totals">
            <span className="adds">+{p.totals.additions}</span>
            <span className="dels">−{p.totals.deletions}</span>
          </div>
          <div className="actions">
            <button type="button" className="btn files-toggle" aria-expanded={p.drawerOpen} aria-controls="sidebar" onClick={p.onToggleDrawer}>
              Files{diff ? ` (${files})` : ''}
            </button>
            <ViewToggle view={p.view} onView={p.onView} />
            <RefreshButton loading={p.loading} onRefresh={p.onRefresh} />
            {!p.commentCount && files > 0 && (
              <span id="send-hint" className="topbar-hint">
                Add a comment to send
              </span>
            )}
            {diff && !diff.pr && (
              <button
                type="button"
                className="btn"
                disabled={!p.commentCount}
                aria-describedby={p.commentCount ? undefined : 'send-hint'}
                title={
                  p.commentCount
                    ? 'Write your comments to .git/thirdeye-review.md for the AI agent in this repository (Claude Code: /thirdeye-review)'
                    : NEEDS_COMMENT
                }
                onClick={p.onSend}
              >
                Send to agent
              </button>
            )}
            <button
              type="button"
              className="btn"
              disabled={!p.commentCount}
              aria-describedby={p.commentCount ? undefined : 'send-hint'}
              title={p.commentCount ? undefined : NEEDS_COMMENT}
              onClick={p.onExport}
            >
              Export<span className="label-long"> prompt</span>
              {p.commentCount ? ` (${p.commentCount})` : ''}
            </button>
            {files > 0 && <ReviewMenu commentCount={p.commentCount} initial={p.review} onSubmit={p.onReview} />}
          </div>
        </>
      )}
    </header>
  );
}
