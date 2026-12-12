import { useState } from 'react';
import type { CheckProblem, ChecksResult, ToolRun } from '../../../src/types';
import type { JumpTo } from './FrontendPanel';

export type CommentOnProblem = (p: CheckProblem) => void;
export type HasProblemComment = (p: CheckProblem) => boolean;

const TOOL_LABEL: Record<CheckProblem['tool'], string> = { typescript: 'TypeScript', eslint: 'ESLint' };

export function problemCommentBody(p: CheckProblem): string {
  const what = p.tool === 'typescript' ? `Type error ${p.code}` : `ESLint ${p.severity} (${p.code})`;
  return `${what}, new in this change: ${p.message.split('\n')[0]}`;
}

interface RowProps {
  p: CheckProblem;
  showPath?: boolean;
  onJump: JumpTo;
  onComment: CommentOnProblem;
  hasComment: HasProblemComment;
}

function ProblemRow({ p, showPath, onJump, onComment, hasComment }: RowProps) {
  const commented = hasComment(p);
  const where = `${showPath ? `${p.file}:` : 'L'}${p.line}`;
  const [first, ...rest] = p.message.split('\n');
  return (
    <li className={`chk-row chk-${p.severity}`}>
      <span className={`chk-tool chk-${p.severity}`}>{p.tool === 'typescript' ? 'TS' : 'Lint'}</span>
      {p.inDiff ? (
        <button type="button" className="fe-jump chk-jump" onClick={() => onJump(p.file, 'new', p.line)}>
          <strong className="chk-msg">{first}</strong>
          <span className="fe-line">{where}</span>
        </button>
      ) : (
        <span className="chk-jump chk-static" title="This line isn't part of the diff">
          <strong className="chk-msg">{first}</strong>
          <span className="fe-line">{where} · outside the diff</span>
        </span>
      )}
      {p.inDiff && (
        <button
          type="button"
          className="btn chk-comment"
          disabled={commented}
          onClick={() => onComment(p)}
          title="Add this problem as a review comment on the line, so it goes into the agent prompt"
        >
          {commented ? 'Commented' : 'Comment'}
        </button>
      )}
      <p className="chk-detail">
        <code>{p.code}</code>
        {rest.length > 0 && <span className="chk-chain">{rest.join(' ')}</span>}
      </p>
    </li>
  );
}

interface PanelProps {
  problems: CheckProblem[];
  onJump: JumpTo;
  onComment: CommentOnProblem;
  hasComment: HasProblemComment;
}

export function FileChecksPanel({ problems, ...rest }: PanelProps) {
  return (
    <div className="fe-panel chk-panel">
      <section>
        <h4>New type and lint problems</h4>
        <ul>
          {problems.map((p) => (
            <ProblemRow key={`${p.tool}:${p.code}:${p.line}:${p.column}`} p={p} {...rest} />
          ))}
        </ul>
      </section>
    </div>
  );
}

function seconds(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function toolSummary(t: ToolRun): string {
  if (t.status === 'skipped') return 'skipped';
  if (t.status !== 'ok') return 'could not run';
  if (!t.newCount) return 'no new problems';
  return `${t.newCount} new problem${t.newCount === 1 ? '' : 's'}`;
}

function ToolLine({ t }: { t: ToolRun }) {
  const summary = toolSummary(t);
  return (
    <li className={`chk-toolline chk-${t.status}${t.status === 'ok' && !t.newCount ? ' chk-clean' : ''}`}>
      <strong>{TOOL_LABEL[t.tool]}</strong> <span>{summary}</span>
      {t.status === 'ok' && <span className="chk-time"> · {seconds(t.durationMs)}</span>}
      {t.status !== 'ok' && <span className="chk-why">{t.detail}</span>}
    </li>
  );
}

interface SummaryProps extends Omit<PanelProps, 'problems'> {
  checks: ChecksResult | null;
}

/** Tool status and every new problem across the change. */
export function ChecksSummary({ checks, ...rest }: SummaryProps) {
  // Open by default only when there is something to look at.
  const [userOpen, setOpen] = useState<boolean | null>(null);
  if (!checks || checks.status === 'disabled') return null;
  if (checks.status === 'running') {
    return (
      <section className="fe-summary chk-summary" aria-busy="true">
        <div className="fe-summary-head chk-running">
          <span className="chk-spinner" aria-hidden />
          <strong>Type and lint checks</strong>
          <span className="fe-counts">running TypeScript and ESLint…</span>
        </div>
      </section>
    );
  }
  const open = userOpen ?? checks.problems.length > 0;
  // Nothing ran (no tools installed, or no code on disk): stay out of the way.
  if (checks.tools.every((t) => t.status === 'skipped')) return null;
  const errors = checks.problems.filter((p) => p.severity === 'error').length;
  const warnings = checks.problems.length - errors;
  const counts =
    [errors && `${errors} error${errors === 1 ? '' : 's'}`, warnings && `${warnings} warning${warnings === 1 ? '' : 's'}`]
      .filter(Boolean)
      .join(' · ') || 'nothing new';

  return (
    <section className="fe-summary chk-summary">
      <button type="button" className="fe-summary-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        <strong>Type and lint checks</strong>
        <span className="fe-counts">{counts}</span>
      </button>
      {open && (
        <>
          <ul className="chk-tools">
            {checks.tools.map((t) => (
              <ToolLine key={t.tool} t={t} />
            ))}
          </ul>
          {checks.problems.length > 0 && (
            <ul>
              {checks.problems.map((p) => (
                <ProblemRow key={`${p.file}:${p.tool}:${p.code}:${p.line}:${p.column}`} p={p} showPath {...rest} />
              ))}
            </ul>
          )}
          <p className="sec-note">
            Your project's own TypeScript and ESLint, run on the base and on this change. Only problems the change
            introduced are listed.
          </p>
        </>
      )}
    </section>
  );
}
