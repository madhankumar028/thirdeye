import { VerdictStrip } from './VerdictStrip';
import type { ReactNode } from 'react';
import type { DiffResponse, FileDiff } from '../../../src/types';
import type { ReviewComment } from '../comments';
import type { CommentsHandlers } from '../hooks/useReviewComments';
import type { ReviewResults } from '../hooks/useReviewResults';
import { NotesSummary } from './NoteCard';
import { PrHeader } from './PrHeader';
import { SincePanel } from './SincePanel';

type Since = Extract<NonNullable<ReviewResults['since']>, { status: 'ready' }>;

interface Props {
  diff: DiffResponse;
  totals: { additions: number; deletions: number };
  viewedCount: number;
  onCollapseAll: () => void;
  onExpandAll: () => void;
  results: ReviewResults;
  /** The reviewer is looking at "Since last review". */
  showSince: boolean;
  onMode: (m: 'all' | 'since') => void;
  onMarkReviewed: () => void;
  allComments: ReviewComment[];
  commentTotal: number;
  onJumpToComment: (c: ReviewComment) => void;
  onToggleResolved: (id: string) => void;
  sinceHandlers: CommentsHandlers;
  /** thirdeye's summary cards. */
  summaries: ReactNode;
  renderFile: (f: FileDiff, handlers?: CommentsHandlers, inSince?: boolean) => ReactNode;
}

/** The review on tablets and desktops: header, summaries, then every file stacked (or only what changed since). */
export function ReviewBody(p: Props) {
  const { diff, results } = p;
  const since: Since | null = results.since;
  return (
    <>
      <PrHeader
        diff={diff}
        fileCount={diff.files.length}
        additions={p.totals.additions}
        deletions={p.totals.deletions}
        viewedCount={p.viewedCount}
        onCollapseAll={p.onCollapseAll}
        onExpandAll={p.onExpandAll}
        sinceCount={since ? since.files.length : null}
        mode={p.showSince ? 'since' : 'all'}
        onMode={p.onMode}
        onMarkReviewed={p.onMarkReviewed}
      />
      {p.showSince && since ? (
        <>
          <SincePanel since={since} comments={p.allComments} onJump={p.onJumpToComment} onToggleResolved={p.onToggleResolved} />
          {since.files.map((f) => p.renderFile(f, p.sinceHandlers, true))}
        </>
      ) : (
        <>
          <VerdictStrip diff={diff} results={results} />
          <NotesSummary notes={results.notes} files={diff.files} />
          {p.summaries}
          {diff.files.length > 0 && !p.commentTotal && <p className="tip">Tip: tap a line number to leave a comment on that line.</p>}
          {diff.files.map((f) => p.renderFile(f))}
        </>
      )}
    </>
  );
}
