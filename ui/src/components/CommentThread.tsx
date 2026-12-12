import { Fragment, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ReviewComment } from '../comments';
import { CheckIcon, PencilIcon, TrashIcon } from './icons';

/** Backtick code and line breaks only: enough for a preview, no markdown library. */
function renderPreview(text: string): ReactNode {
  return text.split('\n').map((line, i) => (
    <Fragment key={i}>
      {i > 0 && <br />}
      {line.split(/(`[^`]+`)/g).map((part, j) =>
        part.length > 2 && part.startsWith('`') && part.endsWith('`') ? <code key={j}>{part.slice(1, -1)}</code> : part,
      )}
    </Fragment>
  ));
}

function Avatar() {
  return (
    <span className="avatar" aria-hidden>
      you
    </span>
  );
}

function timeAgo(iso: string): string {
  const secs = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (secs < 60) return 'just now';
  if (secs < 3600) return `${Math.floor(secs / 60)} minutes ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)} hours ago`;
  return new Date(iso).toLocaleDateString();
}

interface ComposerProps {
  initial?: string;
  submitLabel: string;
  onSubmit: (body: string) => void;
  onCancel: () => void;
}

export function Composer({ initial = '', submitLabel, onSubmit, onCancel }: ComposerProps) {
  const [body, setBody] = useState(initial);
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const submit = () => {
    if (body.trim()) onSubmit(body.trim());
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  };
  return (
    <div className="composer">
      <div className="composer-box">
        <div className="composer-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'write'} onClick={() => setTab('write')}>
            Write
          </button>
          <button type="button" role="tab" aria-selected={tab === 'preview'} onClick={() => setTab('preview')}>
            Preview
          </button>
        </div>
        {tab === 'write' ? (
          <textarea
            autoFocus
            value={body}
            rows={4}
            placeholder="Leave a comment: what should the agent change here?"
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={onKeyDown}
          />
        ) : (
          <div className="composer-preview">{body.trim() ? renderPreview(body) : 'Nothing to preview'}</div>
        )}
      </div>
      <div className="composer-actions">
        <span className="hint">⌘/Ctrl + Enter to save</span>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={!body.trim()} onClick={submit}>
          {submitLabel}
        </button>
      </div>
    </div>
  );
}

interface ThreadProps {
  comments: ReviewComment[];
  onUpdate: (id: string, body: string) => void;
  onDelete: (id: string) => void;
  onToggleResolved: (id: string) => void;
}

export function CommentThread({ comments, onUpdate, onDelete, onToggleResolved }: ThreadProps) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <div className="thread">
      {comments.map((c) =>
        editing === c.id ? (
          <Composer
            key={c.id}
            initial={c.body}
            submitLabel="Update comment"
            onSubmit={(body) => {
              onUpdate(c.id, body);
              setEditing(null);
            }}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <div key={c.id} className={`comment ${c.resolved ? 'is-resolved' : ''}`}>
            <div className="comment-head">
              <Avatar />
              <strong>you</strong>
              <span className="comment-time">commented {timeAgo(c.createdAt)}</span>
              {c.resolved ? (
                <span className="resolved-label">Resolved</span>
              ) : (
                <span className="pending-label">Pending</span>
              )}
              {c.touched && !c.resolved && <span className="changed-label">Code changed since review</span>}
              <span className="spacer" />
              <button
                type="button"
                className="icon-action"
                title={c.resolved ? 'Reopen' : 'Resolve'}
                aria-label={c.resolved ? 'Reopen comment' : 'Resolve comment'}
                onClick={() => onToggleResolved(c.id)}
              >
                <CheckIcon />
              </button>
              <button type="button" className="icon-action" title="Edit" aria-label="Edit comment" onClick={() => setEditing(c.id)}>
                <PencilIcon />
              </button>
              <button type="button" className="icon-action danger" title="Delete" aria-label="Delete comment" onClick={() => onDelete(c.id)}>
                <TrashIcon />
              </button>
            </div>
            <div className="comment-body">{renderPreview(c.body)}</div>
          </div>
        ),
      )}
    </div>
  );
}
