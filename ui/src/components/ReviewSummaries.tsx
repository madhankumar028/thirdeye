import type { DiffResponse } from '../../../src/types';
import type { useFindingComments } from '../hooks/useFindingComments';
import type { ReviewResults } from '../hooks/useReviewResults';
import type { JumpTo } from './FrontendPanel';
import { BundleSummary } from './BundlePanel';
import { ChecksSummary } from './ChecksPanel';
import { FrontendSummary } from './FrontendPanel';
import { RiskSummary } from './RiskPanel';
import { SecuritySummary } from './SecurityPanel';
import { TestsSummary } from './TestsPanel';

interface Props {
  diff: DiffResponse;
  results: ReviewResults;
  found: ReturnType<typeof useFindingComments>;
  onJump: JumpTo;
}

/** thirdeye's own findings for the whole change, in the order a reviewer should read them. */
export function ReviewSummaries({ diff, results, found, onJump }: Props) {
  return (
    <>
      <RiskSummary files={diff.files} diffFlags={diff.risks ?? []} onJump={onJump} onComment={found.commentOnRisk} hasComment={found.hasRiskComment} />
      <SecuritySummary files={diff.files} onJump={onJump} onComment={found.commentOnFinding} hasComment={found.hasFindingComment} />
      <TestsSummary tests={results.tests} />
      <BundleSummary imports={results.imports} build={results.build} onJump={onJump} />
      <ChecksSummary checks={results.checks} onJump={onJump} onComment={found.commentOnProblem} hasComment={found.hasProblemComment} />
      <FrontendSummary files={diff.files} notes={results.notes} onJump={onJump} />
    </>
  );
}
