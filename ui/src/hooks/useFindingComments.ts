import type { CheckProblem, DiffResponse, RiskFlag, SecurityFinding } from '../../../src/types';
import { newId, type ReviewComment } from '../comments';
import { problemCommentBody } from '../components/ChecksPanel';
import { riskCommentBody } from '../components/RiskPanel';
import { findingCommentBody } from '../components/SecurityPanel';

type SetComments = (update: (prev: ReviewComment[]) => ReviewComment[]) => void;

/**
 * A security finding, an AI review flag or a type/lint problem becomes an ordinary line comment, so it reaches
 * the agent prompt. Asking twice does not add a second copy.
 */
export function useFindingComments(diff: DiffResponse | null, comments: ReviewComment[], setComments: SetComments) {
  const has = (path: string, line: number, body: string) =>
    comments.some((c) => c.path === path && c.side === 'new' && c.line === line && c.body === body);
  const add = (path: string, line: number, snippet: string, body: string) =>
    setComments((prev) => [...prev, { id: newId(), path, side: 'new', line, snippet, body, createdAt: new Date().toISOString() }]);
  const codeAt = (path: string, line: number) =>
    diff?.files
      .find((f) => f.path === path)
      ?.hunks.flatMap((h) => h.lines)
      .find((l) => l.newNo === line && l.type !== 'del')?.content;

  const hasFindingComment = (path: string, f: SecurityFinding) => has(path, f.line, findingCommentBody(f));
  const commentOnFinding = (path: string, f: SecurityFinding) => {
    if (hasFindingComment(path, f)) return;
    add(path, f.line, f.snippet, findingCommentBody(f)); // the snippet is already masked for secrets
  };

  const hasRiskComment = (path: string, f: RiskFlag) => has(path, f.line, riskCommentBody(f));
  const commentOnRisk = (path: string, f: RiskFlag) => {
    if (f.line <= 0 || hasRiskComment(path, f)) return;
    add(path, f.line, codeAt(path, f.line) ?? f.snippet, riskCommentBody(f));
  };

  const hasProblemComment = (p: CheckProblem) => has(p.file, p.line, problemCommentBody(p));
  const commentOnProblem = (p: CheckProblem) => {
    if (hasProblemComment(p)) return;
    add(p.file, p.line, codeAt(p.file, p.line) ?? '', problemCommentBody(p));
  };

  return { hasFindingComment, commentOnFinding, hasRiskComment, commentOnRisk, hasProblemComment, commentOnProblem };
}
