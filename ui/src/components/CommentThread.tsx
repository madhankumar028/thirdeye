import { useState, type KeyboardEvent } from 'react';
import type { ReviewComment } from '../comments';

interface ComposerProps {
  initial?: string;
  submitLabel: string;
  onSubmit: (body: string) => void;
  onCancel: () => void;
}

export function Composer({ initial = '', submitLabel, onSubmit, onCancel }: ComposerProps) {
  const [body, setBody] = useState(initial);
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
      <textarea
        autoFocus
        value={body}
        rows={3}
        placeholder="What should the agent change here?"
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={onKeyDown}
      />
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
}

export function CommentThread({ comments, onUpdate, onDelete }: ThreadProps) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <div className="thread">
      {comments.map((c) =>
        editing === c.id ? (
          <Composer
            key={c.id}
            initial={c.body}
            submitLabel="Update"
            onSubmit={(body) => {
              onUpdate(c.id, body);
              setEditing(null);
            }}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <div key={c.id} className="comment">
            <p className="comment-body">{c.body}</p>
            <div className="comment-actions">
              <button type="button" className="link" onClick={() => setEditing(c.id)}>
                Edit
              </button>
              <button type="button" className="link danger" onClick={() => onDelete(c.id)}>
                Delete
              </button>
            </div>
          </div>
        ),
      )}
    </div>
  );
}
