import type { DiffResponse, SinceResponse } from '../../../src/types';
import { FileList } from './FileList';
import { FileTree } from './FileTree';

interface Props {
  diff: DiffResponse | null;
  compact: boolean;
  pageIndex: number;
  activePath: string | null;
  /** Files of the since-last-review view, when it is showing. */
  sinceFiles: Extract<SinceResponse, { status: 'ready' }>['files'] | null;
  commentCounts: Map<string, number>;
  problemCounts: Map<string, [number, number]>;
  viewed: Set<string>;
  onSelect: (path: string | null) => void;
}

/** The file tree on larger screens; on phones, the overview entry and a flat file list in the drawer. */
export function Sidebar({ diff, compact, pageIndex, activePath, sinceFiles, commentCounts, problemCounts, viewed, onSelect }: Props) {
  if (!diff) return <aside id="sidebar" className="sidebar" />;
  return (
    <aside id="sidebar" className="sidebar">
      {compact ? (
        <>
          <button type="button" className={`file-item overview-item ${pageIndex === 0 ? 'active' : ''}`} onClick={() => onSelect(null)}>
            Overview
          </button>
          <FileList
            files={diff.files}
            activePath={pageIndex === 0 ? null : activePath}
            commentCounts={commentCounts}
            problemCounts={problemCounts}
            onSelect={onSelect}
          />
        </>
      ) : (
        <FileTree
          files={sinceFiles ?? diff.files}
          activePath={activePath}
          commentCounts={commentCounts}
          problemCounts={problemCounts}
          viewed={viewed}
          onSelect={onSelect}
        />
      )}
    </aside>
  );
}
