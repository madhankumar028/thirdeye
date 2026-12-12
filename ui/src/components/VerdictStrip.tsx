import type { DiffResponse } from '../../../src/types';
import { reviewVerdict } from '../../../src/summarize';
import type { ReviewResults } from '../hooks/useReviewResults';

/** One line at the very top: what thirdeye's own checks add up to, before anything the AI said about itself. */
export function VerdictStrip({ diff, results }: { diff: DiffResponse; results: ReviewResults }) {
  const v = reviewVerdict(diff, results.tests, results.checks);
  return (
    <section className={`verdict verdict-${v.tone}`} aria-label="thirdeye's checks">
      <span className="verdict-label">thirdeye's checks</span>
      <strong className="verdict-badge">{v.headline}</strong>
      <span className="verdict-parts">{v.parts.join(' · ')}</span>
    </section>
  );
}
