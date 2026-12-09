import { useEffect, useRef, useState } from 'react';

interface Props {
  prompt: string;
  count: number;
  onClose: () => void;
  onClearAll: () => void;
}

async function copyText(text: string, fallbackEl: HTMLTextAreaElement | null): Promise<boolean> {
  try {
    // Only available in secure contexts (https or localhost).
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (!fallbackEl) return false;
    fallbackEl.focus();
    fallbackEl.select();
    return document.execCommand('copy');
  }
}

export function ExportDialog({ prompt, count, onClose, onClearAll }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [status, setStatus] = useState<string | null>(null);
  // Two-step clear instead of confirm(), which sandboxed frames block.
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-header">
          <h2 id="export-title">Prompt for your coding agent</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </header>
        <p className="modal-sub">
          {count} comment{count === 1 ? '' : 's'}. Paste this into Claude Code, Cursor or any other
          agent working in this repository.
        </p>
        <textarea ref={ref} className="prompt-box" readOnly value={prompt} />
        <footer className="modal-actions">
          <button
            type="button"
            className="btn danger"
            onClick={() => (confirmClear ? onClearAll() : setConfirmClear(true))}
            onBlur={() => setConfirmClear(false)}
          >
            {confirmClear ? 'Tap again to delete all' : 'Clear all comments'}
          </button>
          <span className="spacer" />
          {status && <span className="hint" role="status">{status}</span>}
          <button
            type="button"
            className="btn primary"
            onClick={async () => {
              const ok = await copyText(prompt, ref.current);
              setStatus(ok ? 'Copied' : 'Select the text and copy it manually');
            }}
          >
            Copy prompt
          </button>
        </footer>
      </div>
    </div>
  );
}
