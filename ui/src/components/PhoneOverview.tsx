import type { ReactNode } from 'react';
import type { DiffResponse } from '../../../src/types';
import { FileList } from './FileList';

interface Props {
  diff: DiffResponse;
  totals: { additions: number; deletions: number };
  commentTotal: number;
  commentCounts: Map<string, number>;
  problemCounts: Map<string, [number, number]>;
  onSelect: (path: string | null) => void;
  /** thirdeye's one-line verdict, shown right under the totals. */
  verdict: ReactNode;
  /** The summary cards, shown between the verdict and the file list. */
  children: ReactNode;
}

/** The first page on a phone: totals, thirdeye's findings and the list of files. */
export function PhoneOverview({ diff, totals, commentTotal, commentCounts, problemCounts, onSelect, verdict, children }: Props) {
  return (
    <div className="overview">
      <div className="overview-stats">
        <span>
          <strong>{diff.files.length}</strong> files
        </span>
        <span className="adds">+{totals.additions}</span>
        <span className="dels">−{totals.deletions}</span>
        <span>
          <strong>{commentTotal}</strong> comments
        </span>
      </div>
      {verdict}
      {children}
      <section className="overview-files">
        <h3>Files</h3>
        <FileList files={diff.files} activePath={null} commentCounts={commentCounts} problemCounts={problemCounts} onSelect={onSelect} />
      </section>
      <p className="tip">Swipe left and right to move between files. Tap a line number to comment.</p>
    </div>
  );
}
