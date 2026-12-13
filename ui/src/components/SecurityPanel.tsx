import { useState } from 'react';
import type { FileDiff, SecurityFinding, Severity } from '../../../src/types';
import type { JumpTo } from './FrontendPanel';

export type CommentOnFinding = (path: string, f: SecurityFinding) => void;
export type HasFindingComment = (path: string, f: SecurityFinding) => boolean;

const SEVERITY_LABEL: Record<Severity, string> = { high: 'High', medium: 'Medium', low: 'Low' };

export function findingCommentBody(f: SecurityFinding): string {
  return `Security (${f.owasp}, ${f.severity} severity): ${f.title}. ${f.advice}`;
}

interface RowProps {
  f: SecurityFinding;
  path: string;
  showPath?: boolean;
  onJump: JumpTo;
  onComment: CommentOnFinding;
  hasComment: HasFindingComment;
}

function FindingRow({ f, path, showPath, onJump, onComment, hasComment }: RowProps) {
  const commented = hasComment(path, f);
  return (
    <li className={`sec-row sev-${f.severity}`}>
      <span className={`sec-sev sev-${f.severity}`}>{SEVERITY_LABEL[f.severity]}</span>
      <button type="button" className="fe-jump sec-jump" onClick={() => onJump(path, 'new', f.line)}>
        <strong className="sec-title">{f.title}</strong>
        <span className="fe-line">
          {showPath ? `${path}:` : 'L'}
          {f.line}
        </span>
      </button>
      <button
          type="button"
          className="btn sec-comment"
          disabled={commented}
          onClick={() => onComment(path, f)}
          title="Add this finding as a review comment on the line, so it goes into the agent prompt"
        >
          {commented ? 'Commented' : 'Comment'}
        </button>
      <code className="sec-snippet">{f.snippet}</code>
      <p className="sec-advice">
        {f.advice} <span className="sec-owasp">{f.owasp}</span>
      </p>
    </li>
  );
}

interface PanelProps {
  path: string;
  findings: SecurityFinding[];
  onJump: JumpTo;
  onComment: CommentOnFinding;
  hasComment: HasFindingComment;
}

export function FileSecurityPanel({ path, findings, ...rest }: PanelProps) {
  return (
    <div className="fe-panel sec-panel">
      <section>
        <h4>Security</h4>
        <ul>
          {findings.map((f) => (
            <FindingRow key={`${f.rule}:${f.line}`} f={f} path={path} {...rest} />
          ))}
        </ul>
      </section>
    </div>
  );
}

interface SummaryProps {
  files: FileDiff[];
  onJump: JumpTo;
  onComment: CommentOnFinding;
  hasComment: HasFindingComment;
}

/** Every finding across the diff, most severe first. */
export function SecuritySummary({ files, ...rest }: SummaryProps) {
  const [open, setOpen] = useState(false);
  const all = files.flatMap((f) => (f.security ?? []).map((finding) => ({ finding, path: f.path })));
  if (!all.length) return null;
  const rank: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  all.sort((a, b) => rank[a.finding.severity] - rank[b.finding.severity]);
  const count = (s: Severity) => all.filter((x) => x.finding.severity === s).length;
  const counts = (['high', 'medium', 'low'] as Severity[])
    .filter((s) => count(s))
    .map((s) => `${count(s)} ${s}`)
    .join(' · ');

  return (
    <section className="fe-summary sec-summary">
      <button type="button" className="fe-summary-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        <strong>Security</strong>
        <span className="fe-counts">{counts}</span>
      </button>
      {open && (
        <>
          <ul>
            {all.map(({ finding, path }) => (
              <FindingRow key={`${path}:${finding.rule}:${finding.line}`} f={finding} path={path} showPath {...rest} />
            ))}
          </ul>
          <p className="sec-note">
            Rule-based checks for common OWASP Top 10 issues on added lines. A starting point for your review, not a
            full security audit.
          </p>
        </>
      )}
    </section>
  );
}
