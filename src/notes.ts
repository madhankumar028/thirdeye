import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { git } from './git.js';
import type { FileNote, NotesResponse } from './types.js';

// Change notes: plain-language descriptions of a change, written by the AI that
// made it and read here. thirdeye adds no model; it only displays the file.
// The file lives inside .git (never committed, never in the working tree):
//
//   { "version": 1, "writtenAt": "<ISO time>", "summary": "...",
//     "files": { "src/a.ts": { "what": "...", "why": "...", "unsure": "...",
//                              "lines": [{ "line": 12, "note": "..." }],
//                              "components": { "Button": "What a user sees differently." } } } }

export const NOTES_FILE = 'thirdeye-notes.json';
const MAX_BYTES = 1024 * 1024;
const MAX_LINES_PER_FILE = 20;
// A note written in the same breath as the code can trail the file's mtime slightly.
const STALE_GRACE_MS = 2000;

const clip = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex -- the point is to strip control characters; tab, newline and carriage return are kept
  const t = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

const normalise = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '');

type Parsed = Extract<NotesResponse, { status: 'ready' | 'invalid' }>;

/** Check the notes file's shape and keep only what is usable. Strings are clipped; nothing is trusted. */
export function parseNotes(text: string): Parsed {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { status: 'invalid', error: 'The notes file is not valid JSON.' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { status: 'invalid', error: 'The notes file must be a JSON object.' };
  const o = raw as Record<string, unknown>;
  if (o.version !== 1) return { status: 'invalid', error: 'The notes file needs "version": 1.' };
  const writtenAt = typeof o.writtenAt === 'string' && !Number.isNaN(Date.parse(o.writtenAt)) ? o.writtenAt : null;
  if (!writtenAt) return { status: 'invalid', error: 'The notes file needs "writtenAt" as an ISO date-time.' };
  if (!o.files || typeof o.files !== 'object' || Array.isArray(o.files)) {
    return { status: 'invalid', error: 'The notes file needs a "files" object.' };
  }

  const files: Record<string, FileNote> = {};
  let dropped = 0;
  for (const [key, value] of Object.entries(o.files as Record<string, unknown>)) {
    const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
    const what = clip(v?.what, 400);
    if (!v || !what) {
      dropped++;
      continue;
    }
    const note: FileNote = { what, stale: false };
    const why = clip(v.why, 400);
    const unsure = clip(v.unsure, 400);
    if (why) note.why = why;
    if (unsure) note.unsure = unsure;
    if (Array.isArray(v.lines)) {
      const lines: { line: number; note: string }[] = [];
      for (const l of v.lines.slice(0, MAX_LINES_PER_FILE)) {
        const e = l && typeof l === 'object' ? (l as Record<string, unknown>) : null;
        const text = clip(e?.note, 300);
        if (e && text && Number.isInteger(e.line) && (e.line as number) > 0) lines.push({ line: e.line as number, note: text });
      }
      if (lines.length) note.lines = lines.sort((a, b) => a.line - b.line);
    }
    if (v.components && typeof v.components === 'object' && !Array.isArray(v.components)) {
      const components: Record<string, string> = {};
      for (const [name, impact] of Object.entries(v.components as Record<string, unknown>).slice(0, 40)) {
        const text = clip(impact, 300);
        if (text && /^[A-Za-z_$][\w$.]*$/.test(name)) components[name] = text;
      }
      if (Object.keys(components).length) note.components = components;
    }
    files[normalise(key)] = note;
  }
  const summary = clip(o.summary, 800);
  const base = typeof o.base === 'string' && /^[\w][\w./-]{0,99}$/.test(o.base) ? o.base : undefined;
  const head = typeof o.head === 'string' && /^[0-9a-f]{40}$/i.test(o.head) ? o.head.toLowerCase() : undefined;
  return { status: 'ready', writtenAt, ...(head ? { head } : {}), ...(base ? { base } : {}), ...(summary ? { summary } : {}), files, unknownPaths: [], dropped };
}

/** Mark notes stale when their file changed after the note was written, and list notes for files outside the change. */
export function reconcileNotes(parsed: Parsed, diffPaths: string[], mtimeOf: (path: string) => number | null): NotesResponse {
  if (parsed.status !== 'ready') return parsed;
  const written = Date.parse(parsed.writtenAt);
  const inDiff = new Set(diffPaths);
  const files: Record<string, FileNote> = {};
  const unknownPaths: string[] = [];
  for (const [path, note] of Object.entries(parsed.files)) {
    if (!inDiff.has(path)) {
      unknownPaths.push(path);
      continue;
    }
    const m = mtimeOf(path);
    files[path] = { ...note, stale: m !== null && m > written + STALE_GRACE_MS };
  }
  // Mostly about other files: written for an earlier change, so its summary and notes do not describe this one.
  const covered = Object.keys(files).length;
  if (unknownPaths.length > covered) {
    return { status: 'outdated', writtenAt: parsed.writtenAt, entries: covered + unknownPaths.length, covered };
  }
  return { ...parsed, files, unknownPaths: unknownPaths.sort() };
}

/**
 * A review of uncommitted changes lasts until the next commit: notes written on another commit belong to a session
 * that ended. A branch review (notes name a `base`) is not closed by commits: they are the work being reviewed.
 */
export function sessionClosed(noteHead: string | undefined, currentHead: string | null, base?: string): boolean {
  if (base) return false;
  return Boolean(noteHead && currentHead && noteHead !== currentHead);
}

/** Read the notes for a working-tree review. Other kinds of review (pull requests) have none. */
export async function loadNotes(root: string | null, workingTree: boolean, diffPaths: string[]): Promise<NotesResponse> {
  if (!root || !workingTree) return { status: 'none' };
  const rel = (await git(root, ['rev-parse', '--git-path', NOTES_FILE]).catch(() => '')).trim();
  if (!rel) return { status: 'none' };
  const path = isAbsolute(rel) ? rel : join(root, rel);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return { status: 'none' };
  if (info.size > MAX_BYTES) return { status: 'invalid', error: 'The notes file is larger than 1 MB.' };
  const parsed = parseNotes(await readFile(path, 'utf8'));
  if (parsed.status === 'ready' && sessionClosed(parsed.head, (await git(root, ['rev-parse', 'HEAD']).catch(() => '')).trim() || null, parsed.base)) {
    return { status: 'none' };
  }
  const mtimes = new Map<string, number | null>();
  if (parsed.status === 'ready') {
    await Promise.all(
      diffPaths.map(async (p) => {
        mtimes.set(p, (await stat(join(root, p)).catch(() => null))?.mtimeMs ?? null);
      }),
    );
  }
  return reconcileNotes(parsed, diffPaths, (p) => mtimes.get(p) ?? null);
}
