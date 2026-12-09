interface Props {
  index: number;
  total: number;
  label: string;
  commentCount: number;
  onPrev: () => void;
  onNext: () => void;
  onFiles: () => void;
  onExport: () => void;
}

/** Phone navigation: previous / current file (opens the file drawer) / export / next. */
export function BottomBar({ index, total, label, commentCount, onPrev, onNext, onFiles, onExport }: Props) {
  return (
    <nav className="bottombar" aria-label="Review navigation">
      <button type="button" className="bb-btn" aria-label="Previous file" disabled={index <= 0} onClick={onPrev}>
        ‹
      </button>
      <button type="button" className="bb-current" aria-label="Show all files" onClick={onFiles}>
        <span className="bb-label">{label}</span>
        <span className="bb-count">{index === 0 ? `${total - 1} files` : `${index} / ${total - 1}`}</span>
      </button>
      <button type="button" className="bb-btn bb-export" disabled={!commentCount} onClick={onExport}>
        Export{commentCount ? ` (${commentCount})` : ''}
      </button>
      <button type="button" className="bb-btn" aria-label="Next file" disabled={index >= total - 1} onClick={onNext}>
        ›
      </button>
    </nav>
  );
}
