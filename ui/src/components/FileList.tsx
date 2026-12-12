import type { FileDiff } from '../../../src/types';

interface Props {
  files: FileDiff[];
  activePath: string | null;
  commentCounts: Map<string, number>;
  /** New type and lint problems per file: [total, errors]. */
  problemCounts?: Map<string, [number, number]>;
  onSelect: (path: string) => void;
}

const STATUS_CHAR: Record<FileDiff['status'], string> = {
  added: 'A',
  deleted: 'D',
  modified: 'M',
  renamed: 'R',
};

function splitPath(path: string): [string, string] {
  const i = path.lastIndexOf('/');
  return i < 0 ? ['', path] : [path.slice(0, i), path.slice(i + 1)];
}

export function FileList({ files, activePath, commentCounts, problemCounts, onSelect }: Props) {
  return (
    <ul className="file-list">
      {files.map((f) => {
        const [dir, name] = splitPath(f.path);
        const count = commentCounts.get(f.path) ?? 0;
        const reactCount = f.frontend?.components.length ?? 0;
        const secCount = f.security?.length ?? 0;
        const riskCount = f.risks?.length ?? 0;
        const secHigh = f.security?.some((x) => x.severity === 'high');
        const [probCount, probErrors] = problemCounts?.get(f.path) ?? [0, 0];
        return (
          <li key={f.path}>
            <button
              type="button"
              className={`file-item ${activePath === f.path ? 'active' : ''}`}
              onClick={() => onSelect(f.path)}
              title={f.path}
            >
              <span className={`status-char ${f.status}`} aria-label={f.status}>
                {STATUS_CHAR[f.status]}
              </span>
              <span className="file-name">
                <span className="name">{name}</span>
                {dir && <span className="dir">{dir}</span>}
              </span>
              <span className="file-item-meta">
                {secCount > 0 && (
                  <span className={`sec-count ${secHigh ? 'high' : ''}`} title={`${secCount} security finding(s)`}>
                    ⚠ {secCount}
                  </span>
                )}
                {riskCount > 0 && (
                  <span className="risk-count" title={`${riskCount} AI review flag(s)`}>
                    ⚑ {riskCount}
                  </span>
                )}
                {probCount > 0 && (
                  <span
                    className={`chk-count ${probErrors ? 'error' : ''}`}
                    title={`${probCount} new type/lint problem(s)`}
                  >
                    ✕ {probCount}
                  </span>
                )}
                {reactCount > 0 && (
                  <span className="react-count" title={`${reactCount} React component change(s)`}>
                    ⚛ {reactCount}
                  </span>
                )}
                {count > 0 && <span className="comment-count">💬 {count}</span>}
                <span className="adds">+{f.additions}</span>
                <span className="dels">−{f.deletions}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
