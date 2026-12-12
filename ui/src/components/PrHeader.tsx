import type { DiffResponse } from '../../../src/types';

interface Props {
  diff: DiffResponse;
  fileCount: number;
  additions: number;
  deletions: number;
  viewedCount: number;
  onCollapseAll: () => void;
  onExpandAll: () => void;
  /** Files changed since the last "mark reviewed", or null when there is no snapshot yet. */
  sinceCount: number | null;
  mode: 'all' | 'since';
  onMode: (m: 'all' | 'since') => void;
  onMarkReviewed: () => void;
}

function prState(pr: NonNullable<DiffResponse['pr']>): 'open' | 'closed' | 'merged' | 'draft' {
  return pr.draft && pr.state === 'open' ? 'draft' : pr.state;
}

/** GitHub-style title row and "Files changed" tab for a pull request or a local diff. */
export function PrHeader({ diff, fileCount, additions, deletions, viewedCount, onCollapseAll, onExpandAll, sinceCount, mode, onMode, onMarkReviewed }: Props) {
  const pr = diff.pr;
  const state = pr ? prState(pr) : null;
  const stateLabel = { open: 'Open', closed: 'Closed', merged: 'Merged', draft: 'Draft' };
  return (
    <div className="gh-head">
      <h1 className="gh-title">
        {pr ? (
          <>
            <a href={pr.url} target="_blank" rel="noreferrer">
              {pr.title}
            </a>{' '}
            <span className="gh-num">#{pr.number}</span>
          </>
        ) : (
          <>
            Local changes <span className="gh-num">{diff.base === 'working tree' ? 'in working tree' : `vs ${diff.base}`}</span>
          </>
        )}
      </h1>
      <div className="gh-sub">
        {state && <span className={`pr-state pr-${state}`}>{stateLabel[state]}</span>}
        {pr ? (
          <span>
            {pr.author ? <strong>{pr.author}</strong> : 'Someone'} wants to merge <code>{pr.headRef}</code> into{' '}
            <code>{pr.baseRef}</code>
            {pr.mode === 'api' && ' · read through the GitHub API (no bundle size)'}
          </span>
        ) : (
          <span>
            {diff.repoName}
            {diff.baseCommit ? <> · merge-base <code>{diff.baseCommit.slice(0, 7)}</code></> : null}
          </span>
        )}
      </div>
      <div className="gh-tabs" role="tablist">
        <button type="button" className="gh-tab" role="tab" aria-selected={mode === 'all'} onClick={() => onMode('all')}>
          Files changed <span className="counter">{fileCount}</span>
        </button>
        {sinceCount !== null && (
          <button type="button" className="gh-tab" role="tab" aria-selected={mode === 'since'} onClick={() => onMode('since')}>
            Since last review <span className="counter">{sinceCount}</span>
          </button>
        )}
        <span className="gh-tab-stats">
          <span className="adds">+{additions}</span> <span className="dels">−{deletions}</span>
          <button
            type="button"
            className="btn small"
            onClick={onMarkReviewed}
            title="Snapshot the code as you have reviewed it. After it changes, 'Since last review' shows only the difference."
          >
            Mark reviewed
          </button>
          <button type="button" className="btn small" onClick={onCollapseAll}>
            Collapse all
          </button>
          <button type="button" className="btn small" onClick={onExpandAll}>
            Expand all
          </button>
          <span className="viewed-progress">
            {viewedCount} / {fileCount} viewed
          </span>
        </span>
      </div>
    </div>
  );
}
