import type { SinceResponse } from '../../../src/types';
import type { ReviewComment } from '../comments';

type Ready = Extract<SinceResponse, { status: 'ready' }>;

interface Props {
  since: Ready;
  /** Every comment, with lines already followed through the changes. */
  comments: ReviewComment[];
  onJump: (c: ReviewComment) => void;
  onToggleResolved: (id: string) => void;
}

function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  return hours < 24 ? `${hours} h ago` : new Date(iso).toLocaleDateString();
}

/** What changed since the reviewer last marked the code reviewed, and what became of each comment from that round. */
function chipOf(c: ReviewComment): { tone: 'resolved' | 'changed' | 'same'; label: string } {
  if (c.resolved) return { tone: 'resolved', label: 'Resolved' };
  if (c.touched) return { tone: 'changed', label: 'Code changed' };
  return { tone: 'same', label: 'Not changed' };
}

export function SincePanel({ since, comments, onJump, onToggleResolved }: Props) {
  const round = comments.filter((c) => c.round === since.checkpointId);
  const open = round.filter((c) => !c.resolved);
  const changed = open.filter((c) => c.touched).length;
  return (
    <section className="fe-summary since-panel">
      <div className="fe-summary-head since-head">
        <strong>Since your last review</strong>
        <span className="fe-counts">
          marked reviewed {ago(since.takenAt)} · {since.files.length} file{since.files.length === 1 ? '' : 's'} changed
          {since.unchangedFiles > 0 && ` · ${since.unchangedFiles} untouched`}
          {since.skipped > 0 && ` · ${since.skipped} skipped (binary or very large)`}
        </span>
      </div>
      {since.files.length === 0 && <p className="since-empty">Nothing has changed since you marked this reviewed.</p>}
      {round.length > 0 && (
        <>
          <h4 className="since-sub">
            Your comments from that review: {changed} of {open.length} open {open.length === 1 ? 'has' : 'have'} code that changed
          </h4>
          <ul className="since-comments">
            {round.map((c) => (
              <li key={c.id} className={`since-row ${c.resolved ? 'is-resolved' : ''}`}>
                <span className={`since-chip ${chipOf(c).tone}`}>{chipOf(c).label}</span>
                <button type="button" className="fe-jump" onClick={() => onJump(c)}>
                  <span className="fe-path">
                    {c.path}:{c.line}
                  </span>
                  <span className="since-body">{c.body}</span>
                </button>
                <button type="button" className="btn small" onClick={() => onToggleResolved(c.id)}>
                  {c.resolved ? 'Reopen' : 'Resolve'}
                </button>
              </li>
            ))}
          </ul>
          <p className="sec-note">
            "Code changed" only means the commented line was edited or removed. Read the change to see whether it
            fixed what you asked, then resolve the comment. Resolved comments are left out of the next exported prompt.
          </p>
        </>
      )}
    </section>
  );
}
