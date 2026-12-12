import { useState } from 'react';
import type { FileDiff, RiskFlag, Severity } from '../../../src/types';
import type { JumpTo } from './FrontendPanel';

export type CommentOnRisk = (path: string, f: RiskFlag) => void;
export type HasRiskComment = (path: string, f: RiskFlag) => boolean;

const SEVERITY_LABEL: Record<Severity, string> = { high: 'High', medium: 'Medium', low: 'Low' };
const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

export function riskCommentBody(f: RiskFlag): string {
  return `Review flag (${f.severity}): ${f.title}. ${f.advice}`;
}

interface RowProps {
  f: RiskFlag;
  path: string;
  showPath?: boolean;
  onJump: JumpTo;
  onComment: CommentOnRisk;
  hasComment: HasRiskComment;
}

function RiskRow({ f, path, showPath, onJump, onComment, hasComment }: RowProps) {
  const commented = f.line > 0 && hasComment(path, f);
  return (
    <li className={`sec-row sev-${f.severity}`}>
      <span className={`sec-sev sev-${f.severity}`}>{SEVERITY_LABEL[f.severity]}</span>
      {f.line > 0 ? (
        <button type="button" className="fe-jump sec-jump" onClick={() => onJump(path, 'new', f.line)}>
          <strong className="sec-title">{f.title}</strong>
          <span className="fe-line">
            {showPath ? `${path}:` : 'L'}
            {f.line}
          </span>
        </button>
      ) : (
        <span className="fe-jump sec-jump">
          <strong className="sec-title">{f.title}</strong>
        </span>
      )}
      {f.line > 0 ? (
        <button
          type="button"
          className="btn sec-comment"
          disabled={commented}
          onClick={() => onComment(path, f)}
          title="Add this flag as a review comment on the line, so it goes into the agent prompt"
        >
          {commented ? 'Commented' : 'Comment'}
        </button>
      ) : (
        <span />
      )}
      {f.snippet && <code className="sec-snippet">{f.snippet}</code>}
      <p className="sec-advice">{f.advice}</p>
    </li>
  );
}

interface PanelProps {
  path: string;
  flags: RiskFlag[];
  onJump: JumpTo;
  onComment: CommentOnRisk;
  hasComment: HasRiskComment;
}

export function FileRiskPanel({ path, flags, ...rest }: PanelProps) {
  return (
    <div className="fe-panel risk-panel">
      <section>
        <h4>AI review flags</h4>
        <ul>
          {flags.map((f) => (
            <RiskRow key={`${f.rule}:${f.line}:${f.title}`} f={f} path={path} {...rest} />
          ))}
        </ul>
      </section>
    </div>
  );
}

interface SummaryProps {
  files: FileDiff[];
  /** Flags about the change as a whole. */
  diffFlags: RiskFlag[];
  onJump: JumpTo;
  onComment: CommentOnRisk;
  hasComment: HasRiskComment;
}

/** Every AI review flag across the diff, most severe first. */
export function RiskSummary({ files, diffFlags, ...rest }: SummaryProps) {
  const [open, setOpen] = useState(true);
  const all = [
    ...diffFlags.map((flag) => ({ flag, path: '' })),
    ...files.flatMap((f) => (f.risks ?? []).map((flag) => ({ flag, path: f.path }))),
  ];
  if (!all.length) return null;
  all.sort((a, b) => RANK[a.flag.severity] - RANK[b.flag.severity]);
  const count = (s: Severity) => all.filter((x) => x.flag.severity === s).length;
  const counts = (['high', 'medium', 'low'] as Severity[])
    .filter((s) => count(s))
    .map((s) => `${count(s)} ${s}`)
    .join(' · ');

  return (
    <section className="fe-summary risk-summary">
      <button type="button" className="fe-summary-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        <strong>AI review flags</strong>
        <span className="fe-counts">{counts}</span>
      </button>
      {open && (
        <>
          <ul>
            {all.map(({ flag, path }) => (
              <RiskRow key={`${path}:${flag.rule}:${flag.line}:${flag.title}`} f={flag} path={path} showPath {...rest} />
            ))}
          </ul>
          <p className="sec-note">
            Fixed rules for mistakes AI-written code tends to make: invented packages, dropped or skipped tests,
            placeholders, silenced checks. They point at where to look, and none of them proves a bug.
          </p>
        </>
      )}
    </section>
  );
}
