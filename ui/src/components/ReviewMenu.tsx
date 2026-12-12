import { useEffect, useRef, useState } from 'react';

export type Verdict = 'comment' | 'approve' | 'request-changes';

export const VERDICT_LABEL: Record<Verdict, string> = {
  comment: 'Comment',
  approve: 'Approve',
  'request-changes': 'Request changes',
};

const VERDICT_HELP: Record<Verdict, string> = {
  comment: 'Submit general feedback without an explicit approval.',
  approve: 'Submit feedback and approve these changes.',
  'request-changes': 'Submit feedback that must be addressed.',
};

export interface ReviewDraft {
  verdict: Verdict;
  summary: string;
}

interface Props {
  commentCount: number;
  initial: ReviewDraft;
  /** Called with the review; the caller opens the export. Nothing is sent to GitHub. */
  onSubmit: (review: ReviewDraft) => void;
}

/** GitHub's "Review changes" popover. The review stays on this machine. */
export function ReviewMenu({ commentCount, initial, onSubmit }: Props) {
  const [open, setOpen] = useState(false);
  const [verdict, setVerdict] = useState<Verdict>(initial.verdict);
  const [summary, setSummary] = useState(initial.summary);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const canSubmit = verdict !== 'comment' || summary.trim().length > 0 || commentCount > 0;

  return (
    <div className="review-menu" ref={rootRef}>
      <button
        type="button"
        className="btn primary"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        Review changes{commentCount ? <span className="btn-count">{commentCount}</span> : null} ▾
      </button>
      {open && (
        <div className="review-popover" role="dialog" aria-label="Finish your review">
          <h3>Finish your review</h3>
          <textarea
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Leave a comment"
            aria-label="Review summary"
            rows={4}
          />
          <fieldset>
            <legend className="sr-only">Review verdict</legend>
            {(Object.keys(VERDICT_LABEL) as Verdict[]).map((v) => (
              <label key={v} className="verdict">
                <input type="radio" name="verdict" checked={verdict === v} onChange={() => setVerdict(v)} />
                <span>
                  <strong>{VERDICT_LABEL[v]}</strong>
                  <small>{VERDICT_HELP[v]}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="review-actions">
            <small className="hint">Stays on this machine. Nothing is posted to GitHub.</small>
            <button
              type="button"
              className="btn primary"
              disabled={!canSubmit}
              onClick={() => {
                setOpen(false);
                onSubmit({ verdict, summary: summary.trim() });
              }}
            >
              Submit review
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
