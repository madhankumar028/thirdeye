import { Fragment, type ReactNode } from 'react';
import type { CheckProblem, FileDiff, FileNote, ImportCost } from '../../../src/types';
import { AgentNote, AnalysisHeader } from './NoteCard';
import { FileBundlePanel } from './BundlePanel';
import { FileChecksPanel, type CommentOnProblem, type HasProblemComment } from './ChecksPanel';
import { DiffBody, type CommentHandlers, type ViewMode } from './DiffTable';
import { ChevronDown, ChevronRight, CopyIcon } from './icons';
import { FileFrontendPanel, type JumpTo } from './FrontendPanel';
import { FileRiskPanel, type CommentOnRisk, type HasRiskComment } from './RiskPanel';
import { FileSecurityPanel, type CommentOnFinding, type HasFindingComment } from './SecurityPanel';

export type { CommentHandlers, ViewMode };

interface Props extends CommentHandlers {
  file: FileDiff;
  view: ViewMode;
  collapsed: boolean;
  onToggle: () => void;
  viewed: boolean;
  onViewed: () => void;
  /** Showing what changed since the last review: old-side line numbers are the snapshot's, so they take no comments. */
  sinceMode?: boolean;
  /** The AI's note for this file, and whether a notes file exists at all. */
  note?: FileNote;
  notesActive?: boolean;
  commentCount: number;
  onJump: JumpTo;
  onCommentFinding: CommentOnFinding;
  hasFindingComment: HasFindingComment;
  onCommentRisk: CommentOnRisk;
  hasRiskComment: HasRiskComment;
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


function squareClass(i: number, green: number, red: number): string {
  if (i < green) return 'g';
  return i < green + red ? 'r' : '';
}

/** GitHub's five-square diffstat. */
function DiffStat({ adds, dels }: { adds: number; dels: number }) {
  const total = adds + dels;
  const green = total ? Math.round((adds / total) * 5) : 0;
  const red = total ? Math.min(5 - green, Math.round((dels / total) * 5)) : 0;
  return (
    <span className="diffstat" aria-hidden>
      {Array.from({ length: 5 }, (_, i) => (
        <i key={i} className={squareClass(i, green, red)} />
      ))}
    </span>
  );
}

interface HeaderProps {
  file: FileDiff;
  collapsed: boolean;
  onToggle: () => void;
  commentCount: number;
  viewed: boolean;
  onViewed: () => void;
}

/** The bar above a file: fold button, path, comment count, change size and the Viewed tick. */
function FileHeader({ file, collapsed, onToggle, commentCount, viewed, onViewed }: HeaderProps) {
  return (
    <header className="file-header">
      <button
        type="button"
        className="collapse-btn"
        aria-expanded={!collapsed}
        aria-label={collapsed ? 'Expand file' : 'Collapse file'}
        onClick={onToggle}
      >
        {collapsed ? <ChevronRight /> : <ChevronDown />}
      </button>
      {file.status !== 'modified' && <span className={`status-badge ${file.status}`}>{STATUS_LABEL[file.status]}</span>}
      <span className="file-path" title={file.path}>
        {file.status === 'renamed' && file.oldPath ? (
          <>
            <span className="old-path">{breakablePath(file.oldPath)}</span> → {breakablePath(file.path)}
          </>
        ) : (
          breakablePath(file.path)
        )}
      </span>
      <button
        type="button"
        className="copy-btn"
        title="Copy file path"
        aria-label="Copy file path"
        onClick={() => void navigator.clipboard?.writeText(file.path).catch(() => undefined)}
      >
        <CopyIcon />
      </button>
      <span className="file-stats">
        {commentCount > 0 && <span className="comment-count">💬 {commentCount}</span>}
        <span className="adds">+{file.additions}</span>
        <span className="dels">−{file.deletions}</span>
        <DiffStat adds={file.additions} dels={file.deletions} />
      </span>
      <label className="viewed-check" title="Mark as viewed and fold this file">
        <input type="checkbox" checked={viewed} onChange={onViewed} />
        Viewed
      </label>
    </header>
  );
}

/** thirdeye's findings for the file, then the AI's note, above the diff. */
function FileInsights(props: Props) {
  const { file } = props;
  return (
    <>
      {!props.sinceMode && <AnalysisHeader file={file} problemCount={props.problems.length} />}
      {file.security && (
        <FileSecurityPanel
          path={file.path}
          findings={file.security}
          onJump={props.onJump}
          onComment={props.onCommentFinding}
          hasComment={props.hasFindingComment}
        />
      )}
      {file.risks && (
        <FileRiskPanel path={file.path} flags={file.risks} onJump={props.onJump} onComment={props.onCommentRisk} hasComment={props.hasRiskComment} />
      )}
      {props.problems.length > 0 && (
        <FileChecksPanel problems={props.problems} onJump={props.onJump} onComment={props.onCommentProblem} hasComment={props.hasProblemComment} />
      )}
      {props.imports.length > 0 && (
        <FileBundlePanel paths={[file.path, ...(file.oldPath ? [file.oldPath] : [])]} imports={props.imports} onJump={props.onJump} />
      )}
      {file.frontend && <FileFrontendPanel path={file.path} insights={file.frontend} onJump={props.onJump} />}
      {!props.sinceMode && <AgentNote file={file} note={props.note} notesActive={props.notesActive ?? false} onJump={props.onJump} />}
    </>
  );
}

export function FileView(props: Props) {
  const { file, collapsed } = props;
  return (
    <section className="file" id={fileDomId(file.path)}>
      <FileHeader
        file={file}
        collapsed={collapsed}
        onToggle={props.onToggle}
        commentCount={props.commentCount}
        viewed={props.viewed}
        onViewed={props.onViewed}
      />
      {!collapsed && <FileInsights {...props} />}
      {!collapsed && <DiffBody {...props} />}
    </section>
  );
}
