import { Fragment, type ReactNode } from 'react';
import type { CheckProblem, DiffLine, FileDiff, Hunk } from '../../../src/types';
import { anchorKey, anchorOf, type ReviewComment, type Side } from '../comments';
import { hunkMarks, langOf, segments } from '../highlight';
import { CommentThread, Composer } from './CommentThread';

export type ViewMode = 'unified' | 'split';

export interface CommentHandlers {
  commentsByAnchor: Map<string, ReviewComment[]>;
  draftKey: string | null;
  openDraft: (path: string, side: Side, line: number, snippet: string) => void;
  saveDraft: (body: string) => void;
  cancelDraft: () => void;
  updateComment: (id: string, body: string) => void;
  deleteComment: (id: string) => void;
  toggleResolved: (id: string) => void;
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
// The class that marks a changed word: green on added lines, red on removed ones.
const WORD_MARK: Record<DiffLine['type'], string> = { add: ' word-add', del: ' word-del', context: '' };

function Code({ line, lang, range }: { line: DiffLine; lang: ReturnType<typeof langOf>; range?: [number, number] }) {
  return (
    <>
      <span className="sign" aria-hidden>
        {SIGN[line.type]}
      </span>
      {line.content
        ? segments(line.content, lang, range).map((seg, i) =>
            seg.cls || seg.mark ? (
              <span key={i} className={`${seg.cls ?? ''}${seg.mark ? WORD_MARK[line.type] : ''}`}>
                {seg.text}
              </span>
            ) : (
              seg.text
            ),
          )
        : '​'}
      {line.noNewline && <span className="no-eol" title="No newline at end of file">⏎̸</span>}
    </>
  );
}

/** A split row's side is empty, an unchanged line, or the changed line of its column. */
function sideType(line: DiffLine | null | undefined, changed: 'add' | 'del'): 'empty' | 'context' | 'add' | 'del' {
  if (!line) return 'empty';
  return line.type === 'context' ? 'context' : changed;
}

interface Props extends CommentHandlers {
  file: FileDiff;
  view: ViewMode;
  /** Showing what changed since the last review: old-side line numbers are the snapshot's, so they take no comments. */
  sinceMode?: boolean;
  /** New type and lint problems in this file, marked on their lines. */
  problems: CheckProblem[];
}

/** The hunks of one file as a table, with comment threads and the open composer under their lines. */
function DiffTable(props: Props) {
  const { file, view } = props;
  const cols = view === 'split' ? 4 : 3;
  const lang = langOf(file.path);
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
    if (props.sinceMode && a.side === 'old') return <td className="num">{num}</td>;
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
            onToggleResolved={props.toggleResolved}
          />,
        );
      }
      if (props.draftKey === k) {
        blocks.push(
          <Composer
            key={`c${k}`}
            submitLabel="Add review comment"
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

  const renderUnified = (hunk: Hunk) => {
    const marks = hunkMarks(hunk);
    return hunk.lines.map((line, i) => (
      <Fragment key={i}>
        <tr className={`line ${line.type}${markClass(line)}`} data-anchors={anchorsAttr(line)}>
          {lineButton(line, line.oldNo, 'old')}
          {lineButton(line, line.newNo, 'new')}
          <td className="code">
            <Code line={line} lang={lang} range={marks.get(line)} />
          </td>
        </tr>
        {threadRow([line], `t${i}`)}
      </Fragment>
    ));
  };

  const renderSplit = (hunk: Hunk) => {
    const marks = hunkMarks(hunk);
    return toSplitRows(hunk).map((row, i) => {
      const { left, right } = row;
      const leftType = sideType(left, 'del');
      const rightType = sideType(right, 'add');
      return (
        <Fragment key={i}>
          <tr className={`line split${markClass(right)}`} data-anchors={anchorsAttr(left, right)}>
            {left ? lineButton(left, left.oldNo, 'old') : <td className="num empty" />}
            <td className={`code side-left ${leftType}`}>{left && <Code line={left} lang={lang} range={marks.get(left)} />}</td>
            {right ? lineButton(right, right.newNo, 'new') : <td className="num empty" />}
            <td className={`code side-right ${rightType}`}>{right && <Code line={right} lang={lang} range={marks.get(right)} />}</td>
          </tr>
          {threadRow([left, right], `t${i}`)}
        </Fragment>
      );
    });
  };

  return (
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

/** What sits under a file's header: the diff, or a line saying why there is none. */
export function DiffBody(props: Props) {
  const { file } = props;
  if (file.binary) return <p className="notice">Binary file not shown.</p>;
  if (!file.hunks.length) {
    return <p className="notice">{file.status === 'renamed' ? 'File renamed without content changes.' : 'No content changes.'}</p>;
  }
  return <DiffTable {...props} />;
}
