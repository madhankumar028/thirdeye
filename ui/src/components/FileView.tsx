import { Fragment, type ReactNode } from 'react';
import type { CheckProblem, DiffLine, FileDiff, Hunk, ImportCost } from '../../../src/types';
import { FileBundlePanel } from './BundlePanel';
import { FileChecksPanel, type CommentOnProblem, type HasProblemComment } from './ChecksPanel';
import { anchorKey, anchorOf, type ReviewComment, type Side } from '../comments';
import { CommentThread, Composer } from './CommentThread';
import { FileFrontendPanel, type JumpTo } from './FrontendPanel';
import { FileSecurityPanel, type CommentOnFinding, type HasFindingComment } from './SecurityPanel';

export type ViewMode = 'unified' | 'split';

export interface CommentHandlers {
  commentsByAnchor: Map<string, ReviewComment[]>;
  draftKey: string | null;
  openDraft: (path: string, side: Side, line: number, snippet: string) => void;
  saveDraft: (body: string) => void;
  cancelDraft: () => void;
  updateComment: (id: string, body: string) => void;
  deleteComment: (id: string) => void;
}

interface Props extends CommentHandlers {
  file: FileDiff;
  view: ViewMode;
  collapsed: boolean;
  onToggle: () => void;
  commentCount: number;
  onJump: JumpTo;
  onCommentFinding: CommentOnFinding;
  hasFindingComment: HasFindingComment;
  /** New type and lint problems in this file. */
  problems: CheckProblem[];
  onCommentProblem: CommentOnProblem;
  hasProblemComment: HasProblemComment;
  /** Import cost changes that involve this file. */
  imports: ImportCost[];
}

const STATUS_LABEL: Record<FileDiff['status'], string> = {
  added: 'Added',
  deleted: 'Deleted',
  modified: 'Modified',
  renamed: 'Renamed',
};

/** Let long paths wrap after a slash instead of mid-name. */
function breakablePath(path: string): ReactNode {
  return path.split('/').map((part, i, all) => (
    <Fragment key={i}>
      {part}
      {i < all.length - 1 && (
        <>
          /<wbr />
        </>
      )}
    </Fragment>
  ));
}

export function fileDomId(path: string): string {
  return `file-${encodeURIComponent(path)}`;
}

interface SplitRow {
  left?: DiffLine;
  right?: DiffLine;
}

/** Pair each run of deletions with the additions that follow it. */
function toSplitRows(hunk: Hunk): SplitRow[] {
  const rows: SplitRow[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) {
      rows.push({ left: dels[i], right: adds[i] });
    }
    dels = [];
    adds = [];
  };
  for (const line of hunk.lines) {
    if (line.type === 'del') {
      if (adds.length) flush();
      dels.push(line);
    } else if (line.type === 'add') {
      adds.push(line);
    } else {
      flush();
      rows.push({ left: line, right: line });
    }
  }
  flush();
  return rows;
}

/** Space-separated "side:line" tokens, so a jump can find the row for a line. */
function anchorsAttr(...lines: (DiffLine | undefined)[]): string {
  const out = new Set<string>();
  for (const l of lines) {
    if (l?.oldNo !== undefined) out.add(`old:${l.oldNo}`);
    if (l?.newNo !== undefined) out.add(`new:${l.newNo}`);
  }
  return [...out].join(' ');
}

const SIGN: Record<DiffLine['type'], string> = { add: '+', del: '-', context: ' ' };

function Code({ line }: { line: DiffLine }) {
  return (
    <>
      <span className="sign" aria-hidden>
        {SIGN[line.type]}
      </span>
      {line.content || '​'}
      {line.noNewline && <span className="no-eol" title="No newline at end of file">⏎̸</span>}
    </>
  );
}

export function FileView(props: Props) {
  const { file, view, collapsed, onToggle, commentCount } = props;
  const cols = view === 'split' ? 4 : 3;
  // New-side line → most severe finding on it, for the row marker.
  const findingAt = new Map<number, string>();
  for (const f of file.security ?? []) if (!findingAt.has(f.line)) findingAt.set(f.line, f.severity);
  const problemAt = new Map<number, string>();
  for (const p of props.problems) {
    if (problemAt.get(p.line) !== 'error') problemAt.set(p.line, p.severity);
  }
  const markClass = (l?: DiffLine) => {
    const n = l?.newNo !== undefined && l.type !== 'del' ? l.newNo : undefined;
    if (n === undefined) return '';
    const sev = findingAt.get(n);
    if (sev) return ` has-finding sev-${sev}`;
    const prob = problemAt.get(n);
    return prob ? ` has-problem chk-${prob}` : '';
  };

  const lineButton = (line: DiffLine, num: number | undefined, label: string) => {
    if (num === undefined) return <td className="num empty" />;
    const a = anchorOf(line);
    return (
      <td className="num">
        <button
          type="button"
          className="num-btn"
          aria-label={`Comment on ${label} line ${num}`}
          onClick={() => props.openDraft(file.path, a.side, a.line, line.content)}
        >
          {num}
        </button>
      </td>
    );
  };

  /** Comment threads and the open composer for the given lines, as a full-width row. */
  const threadRow = (lines: (DiffLine | undefined)[], key: string): ReactNode => {
    const seen = new Set<string>();
    const blocks: ReactNode[] = [];
    for (const l of lines) {
      if (!l) continue;
      const a = anchorOf(l);
      const k = anchorKey(file.path, a.side, a.line);
      if (seen.has(k)) continue;
      seen.add(k);
      const list = props.commentsByAnchor.get(k);
      if (list?.length) {
        blocks.push(
          <CommentThread
            key={`t${k}`}
            comments={list}
            onUpdate={props.updateComment}
            onDelete={props.deleteComment}
          />,
        );
      }
      if (props.draftKey === k) {
        blocks.push(
          <Composer
            key={`c${k}`}
            submitLabel="Add comment"
            onSubmit={props.saveDraft}
            onCancel={props.cancelDraft}
          />,
        );
      }
    }
    if (!blocks.length) return null;
    return (
      <tr key={key} className="thread-row">
        <td colSpan={cols}>{blocks}</td>
      </tr>
    );
  };

  const renderUnified = (hunk: Hunk) =>
    hunk.lines.map((line, i) => (
      <Fragment key={i}>
        <tr className={`line ${line.type}${markClass(line)}`} data-anchors={anchorsAttr(line)}>
          {lineButton(line, line.oldNo, 'old')}
          {lineButton(line, line.newNo, 'new')}
          <td className="code">
            <Code line={line} />
          </td>
        </tr>
        {threadRow([line], `t${i}`)}
      </Fragment>
    ));

  const renderSplit = (hunk: Hunk) =>
    toSplitRows(hunk).map((row, i) => {
      const { left, right } = row;
      const leftType = left ? (left.type === 'context' ? 'context' : 'del') : 'empty';
      const rightType = right ? (right.type === 'context' ? 'context' : 'add') : 'empty';
      return (
        <Fragment key={i}>
          <tr className={`line split${markClass(right)}`} data-anchors={anchorsAttr(left, right)}>
            {left ? lineButton(left, left.oldNo, 'old') : <td className="num empty" />}
            <td className={`code side-left ${leftType}`}>{left && <Code line={left} />}</td>
            {right ? lineButton(right, right.newNo, 'new') : <td className="num empty" />}
            <td className={`code side-right ${rightType}`}>{right && <Code line={right} />}</td>
          </tr>
          {threadRow([left, right], `t${i}`)}
        </Fragment>
      );
    });

  let body: ReactNode;
  if (file.binary) {
    body = <p className="notice">Binary file not shown.</p>;
  } else if (!file.hunks.length) {
    body = (
      <p className="notice">
        {file.status === 'renamed' ? 'File renamed without content changes.' : 'No content changes.'}
      </p>
    );
  } else {
    body = (
      <div className="table-wrap">
        <table className={`diff ${view}`}>
          <colgroup>
            {view === 'split' ? (
              <>
                <col className="num-col" />
                <col />
                <col className="num-col" />
                <col />
              </>
            ) : (
              <>
                <col className="num-col" />
                <col className="num-col" />
                <col />
              </>
            )}
          </colgroup>
          <tbody>
            {file.hunks.map((hunk, h) => (
              <Fragment key={h}>
                <tr className="hunk-header">
                  <td colSpan={cols}>{hunk.header}</td>
                </tr>
                {view === 'split' ? renderSplit(hunk) : renderUnified(hunk)}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <section className="file" id={fileDomId(file.path)}>
      <header className="file-header">
        <button
          type="button"
          className="collapse-btn"
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand file' : 'Collapse file'}
          onClick={onToggle}
        >
          {collapsed ? '▸' : '▾'}
        </button>
        <span className={`status-badge ${file.status}`}>{STATUS_LABEL[file.status]}</span>
        <span className="file-path" title={file.path}>
          {file.status === 'renamed' && file.oldPath ? (
            <>
              <span className="old-path">{breakablePath(file.oldPath)}</span> →{' '}
              {breakablePath(file.path)}
            </>
          ) : (
            breakablePath(file.path)
          )}
        </span>
        <span className="file-stats">
          {commentCount > 0 && <span className="comment-count">💬 {commentCount}</span>}
          <span className="adds">+{file.additions}</span>
          <span className="dels">−{file.deletions}</span>
        </span>
      </header>
      {!collapsed && file.security && (
        <FileSecurityPanel
          path={file.path}
          findings={file.security}
          onJump={props.onJump}
          onComment={props.onCommentFinding}
          hasComment={props.hasFindingComment}
        />
      )}
      {!collapsed && props.problems.length > 0 && (
        <FileChecksPanel
          problems={props.problems}
          onJump={props.onJump}
          onComment={props.onCommentProblem}
          hasComment={props.hasProblemComment}
        />
      )}
      {!collapsed && props.imports.length > 0 && (
        <FileBundlePanel
          paths={[file.path, ...(file.oldPath ? [file.oldPath] : [])]}
          imports={props.imports}
          onJump={props.onJump}
        />
      )}
      {!collapsed && file.frontend && (
        <FileFrontendPanel path={file.path} insights={file.frontend} onJump={props.onJump} />
      )}
      {!collapsed && body}
    </section>
  );
}
