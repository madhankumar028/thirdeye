import type { FileDiff, ImportCost } from '../../../src/types';
import { FileView, type ViewMode } from '../components/FileView';
import type { useFindingComments } from './useFindingComments';
import type { useFolding } from './useFolding';
import type { Navigation } from './useNavigation';
import type { CommentsHandlers, useReviewComments } from './useReviewComments';
import type { ReviewResults } from './useReviewResults';

/** Import costs for a file; a renamed file keeps the ones recorded under its old name. */
function importsFor(byPath: Map<string, ImportCost[]>, f: FileDiff): ImportCost[] {
  const own = byPath.get(f.path);
  if (own) return own;
  return (f.oldPath ? byPath.get(f.oldPath) : undefined) ?? [];
}

interface Parts {
  view: ViewMode;
  folding: ReturnType<typeof useFolding>;
  results: ReviewResults;
  rc: ReturnType<typeof useReviewComments>;
  found: ReturnType<typeof useFindingComments>;
  nav: Navigation;
}

/** Turns a changed file into its on-screen section, wired to everything the review keeps track of. */
export function useFileRenderer({ view, folding, results, rc, found, nav }: Parts) {
  const { notesReady } = results;
  return (f: FileDiff, handlers: CommentsHandlers = rc.handlers, inSince = false) => (
    <FileView
      key={f.path}
      file={f}
      view={view}
      collapsed={folding.collapsed.has(f.path)}
      onToggle={() => folding.toggleCollapsed(f.path)}
      viewed={folding.viewed.has(f.path)}
      onViewed={() => folding.toggleViewed(f.path)}
      commentCount={rc.commentCounts.get(f.path) ?? 0}
      onJump={nav.jumpTo}
      onCommentFinding={found.commentOnFinding}
      hasFindingComment={found.hasFindingComment}
      sinceMode={inSince}
      note={notesReady?.files[f.path]}
      notesActive={notesReady !== null}
      problems={inSince ? [] : (results.problemsByPath.get(f.path) ?? [])}
      imports={inSince ? [] : importsFor(results.importsByPath, f)}
      onCommentProblem={found.commentOnProblem}
      hasProblemComment={found.hasProblemComment}
      onCommentRisk={found.commentOnRisk}
      hasRiskComment={found.hasRiskComment}
      {...handlers}
    />
  );
}
