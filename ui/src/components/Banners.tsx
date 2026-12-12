import type { DiffResponse } from '../../../src/types';
import { PrBanner } from './PrBanner';

function emptyMessage(diff: DiffResponse): string {
  if (diff.pr) return `Pull request #${diff.pr.number} has no file changes.`;
  if (diff.base === 'working tree') return 'The working tree matches HEAD. Make some changes, or run thirdeye --base main.';
  return `Nothing differs from ${diff.base}.`;
}

interface Props {
  diff: DiffResponse | null;
  compact: boolean;
  notice: string | null;
  onDismiss: () => void;
  error: string | null;
  /** Comments on files that are no longer in the diff. */
  orphaned: number;
}

/** Messages above the diff: what just happened, what went wrong, and the empty state. */
export function Banners({ diff, compact, notice, onDismiss, error, orphaned }: Props) {
  return (
    <>
      {notice && (
        <div className="banner" role="status">
          {notice}{' '}
          <button type="button" className="link" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      )}
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      {orphaned > 0 && (
        <div className="banner">
          {orphaned} comment{orphaned === 1 ? ' is' : 's are'} on files no longer in this diff. They are still included in the exported prompt.
        </div>
      )}
      {diff?.pr && compact && <PrBanner pr={diff.pr} />}
      {diff && !diff.files.length && (
        <div className="empty-state">
          <h2>No changes</h2>
          <p>{emptyMessage(diff)}</p>
        </div>
      )}
    </>
  );
}
