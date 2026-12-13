import { useState } from 'react';
import type { FileDiff, FileNote, NotesResponse } from '../../../src/types';
import { describeFile } from '../../../src/summarize';
import type { JumpTo } from './FrontendPanel';

interface HeaderProps {
  file: FileDiff;
  /** New type and lint problems found in this file. */
  problemCount: number;
}

function verdictOf(total: number, high: number): { tone: 'ok' | 'warn' | 'bad'; label: string } {
  if (!total) return { tone: 'ok', label: 'Nothing flagged' };
  return { tone: high ? 'bad' : 'warn', label: `${total} to check${high ? `, ${high} high` : ''}` };
}

/** thirdeye's own result for a file: what changed, and what its rules found. Always shown, clean files included. */
export function AnalysisHeader({ file, problemCount }: HeaderProps) {
  const security = file.security ?? [];
  const risks = file.risks ?? [];
  const high = [...security, ...risks].filter((f) => f.severity === 'high').length;
  const parts = [
    security.length ? `${security.length} security` : '',
    risks.length ? `${risks.length} AI-mistake flag${risks.length === 1 ? '' : 's'}` : '',
    problemCount ? `${problemCount} type or lint` : '',
  ].filter(Boolean);
  const total = security.length + risks.length + problemCount;
  const verdict = verdictOf(total, high);
  return (
    <div className="analysis-head">
      <span className="note-label">thirdeye</span>
      <span className={`verdict ${verdict.tone}`}>{verdict.label}</span>
      <span className="analysis-text">
        {describeFile(file)}
        {parts.length > 0 && ` Found: ${parts.join(', ')}.`}
      </span>
    </div>
  );
}

interface NoteProps {
  file: FileDiff;
  /** The AI's note for this file, if it wrote one. */
  note?: FileNote;
  /** A notes file exists for this change, so a missing note is worth pointing out. */
  notesActive: boolean;
  onJump: JumpTo;
}

/** The AI's own account of a file: one collapsed line until opened, since thirdeye has not checked it. */
export function AgentNote({ file, note, notesActive, onJump }: NoteProps) {
  const [open, setOpen] = useState(false);
  if (!note) {
    return notesActive ? <p className="agent-row agent-missing">AI note: none for this file. Read it with extra care.</p> : null;
  }
  return (
    <div className={`agent-note ${note.stale ? 'is-stale' : ''}`}>
      <button type="button" className="agent-row" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden>{open ? '\u25be' : '\u25b8'}</span>
        <span className="note-label">What the AI says</span>
        {note.stale && <span className="note-stale">edited after this note</span>}
        {!open && <span className="agent-preview">{note.what}</span>}
      </button>
      {open && (
        <div className="agent-body">
          <p className="note-what">{note.what}</p>
          {note.why && (
            <p>
              <strong>Why:</strong> {note.why}
            </p>
          )}
          {note.unsure && (
            <p className="note-unsure">
              <strong>Not sure about:</strong> {note.unsure}
            </p>
          )}
          {note.lines && (
            <ul className="note-lines">
              {note.lines.map((l) => (
                <li key={l.line}>
                  <button type="button" className="fe-jump" onClick={() => onJump(file.path, 'new', l.line)}>
                    <span className="fe-line">L{l.line}</span> <span>{l.note}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="note-caveat">Written by the AI that made this change. thirdeye has not checked it.</p>
        </div>
      )}
    </div>
  );
}

interface SummaryProps {
  notes: NotesResponse | null;
  files: FileDiff[];
}

/** The AI's overall account of the change, and how much of the change its notes cover. */
export function NotesSummary({ notes, files }: SummaryProps) {
  if (!notes || notes.status === 'none') return null;
  if (notes.status === 'invalid') {
    return (
      <div className="banner error" role="alert">
        Change notes could not be read: {notes.error}
      </div>
    );
  }
  if (notes.status === 'outdated') {
    return (
      <section className="fe-summary notes-summary">
        <div className="fe-summary-head since-head">
          <strong>The AI's notes are for an earlier change</strong>
        </div>
        <p className="notes-text">
          {notes.entries - notes.covered} of the {notes.entries} notes name files that are not in this change, so thirdeye is not
          showing them. In Claude Code, run <code>/thirdeye-review</code> to write notes for what changed now.
        </p>
      </section>
    );
  }
  const covered = files.filter((f) => notes.files[f.path]).length;
  const stale = files.filter((f) => notes.files[f.path]?.stale).length;
  const missing = files.filter((f) => !notes.files[f.path]);
  return (
    <section className="fe-summary notes-summary">
      <div className="fe-summary-head since-head">
        <strong>What the AI says it did</strong>
        <span className="fe-counts">
          notes cover {covered} of {files.length} changed files
          {stale > 0 && ` · ${stale} out of date`}
        </span>
      </div>
      {notes.summary && <p className="notes-text">{notes.summary}</p>}
      {missing.length > 0 && (
        <p className="notes-text notes-gap">
          No note for: {missing.slice(0, 6).map((f) => f.path).join(', ')}
          {missing.length > 6 && ` and ${missing.length - 6} more`}.
        </p>
      )}
      {(notes.unknownPaths.length > 0 || notes.dropped > 0) && (
        <p className="sec-note">
          {notes.unknownPaths.length > 0 && `${notes.unknownPaths.length} note(s) name files that are not in this change. `}
          {notes.dropped > 0 && `${notes.dropped} entr${notes.dropped === 1 ? 'y' : 'ies'} in the notes file could not be used.`}
        </p>
      )}
      <p className="sec-note">
        Written by the AI that made the change. thirdeye does not check it: use it as a guide, and the flags and the diff
        as the evidence.
      </p>
    </section>
  );
}
