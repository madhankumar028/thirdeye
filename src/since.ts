import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseUnifiedDiff } from './diff-parser.js';
import { git, type DiffSource } from './git.js';
import type { DiffResponse, FileDiff, SinceResponse } from './types.js';

// "Since last review": a checkpoint remembers the text of every changed file at
// the moment the reviewer marked the diff reviewed. Later, comparing it with the
// files as they are now shows only what the author (or the agent) changed in
// response. Checkpoints live in memory; nothing is written to the repository.

const MAX_BYTES = 1024 * 1024;

interface Snapshot {
  /** Path of the file in the base, when it had one. */
  oldPath: string | null;
  /** The file's text then; null when it did not exist (deleted). */
  content: string | null;
}

export interface Checkpoint {
  id: string;
  takenAt: string;
  files: Map<string, Snapshot>;
}

const usable = (text: string | null) => text === null || text.length <= MAX_BYTES;

export async function takeCheckpoint(diff: DiffResponse, source: DiffSource): Promise<Checkpoint> {
  const files = new Map<string, Snapshot>();
  for (const f of diff.files) {
    if (f.binary) continue;
    const content = f.status === 'deleted' || !f.newPath ? null : await source.readNew(f.newPath);
    if (content === null && f.status !== 'deleted') continue; // unreadable: leave it out rather than guess
    if (!usable(content)) continue;
    files.set(f.path, { oldPath: f.oldPath, content });
  }
  return { id: randomUUID().slice(0, 8), takenAt: new Date().toISOString(), files };
}

/** A unified diff between two texts, as a FileDiff for `path`. Null when they are the same. */
async function compare(dir: string, path: string, before: string | null, after: string | null): Promise<FileDiff | null> {
  if (before === after) return null;
  await writeFile(join(dir, 'a'), before ?? '');
  await writeFile(join(dir, 'b'), after ?? '');
  // --no-index exits 1 when the files differ.
  const out = await git(dir, ['diff', '--no-index', '--no-color', '--no-ext-diff', '-U3', '--', 'a', 'b'], [0, 1]);
  const parsed = parseUnifiedDiff(out)[0];
  const status = statusOf(before, after);
  const base: FileDiff = parsed ?? {
    path,
    oldPath: null,
    newPath: null,
    status,
    binary: false,
    additions: 0,
    deletions: 0,
    hunks: [],
  };
  return {
    ...base,
    path,
    oldPath: before === null ? null : path,
    newPath: after === null ? null : path,
    status,
  };
}

function statusOf(before: string | null, after: string | null): FileDiff['status'] {
  if (before === null) return 'added';
  if (after === null) return 'deleted';
  return 'modified';
}

/** The file as the reviewer last saw it. Not in the checkpoint means it matched the base back then. */
async function contentBefore(then: Snapshot | undefined, cur: FileDiff | undefined, path: string, source: DiffSource): Promise<string | null> {
  if (then) return then.content;
  if (cur) return source.readOld(cur.oldPath ?? path);
  return null;
}

/** The file now. Not in the diff means it matches the base again. */
async function contentAfter(then: Snapshot | undefined, cur: FileDiff | undefined, path: string, source: DiffSource): Promise<string | null> {
  if (!cur) return source.readOld(then?.oldPath ?? path);
  if (cur.status === 'deleted' || !cur.newPath) return null;
  return source.readNew(cur.newPath);
}

export async function sinceCheckpoint(cp: Checkpoint, diff: DiffResponse, source: DiffSource): Promise<SinceResponse> {
  const now = new Map(diff.files.map((f) => [f.path, f]));
  const paths = new Set([...cp.files.keys(), ...now.keys()]);
  const dir = await mkdtemp(join(tmpdir(), 'thirdeye-since-'));
  const changed: FileDiff[] = [];
  let unchanged = 0;
  let skipped = 0;
  try {
    for (const path of [...paths].sort()) {
      const then = cp.files.get(path);
      const cur = now.get(path);
      if (cur?.binary) {
        skipped++;
        continue;
      }
      // Not in the checkpoint means the file matched the base back then.
      const before = await contentBefore(then, cur, path, source);
      // Not in the diff now means the file matches the base again.
      const after = await contentAfter(then, cur, path, source);
      if ((cur && cur.status !== 'deleted' && after === null) || !usable(before) || !usable(after)) {
        skipped++;
        continue;
      }
      const f = await compare(dir, path, before, after);
      if (f) changed.push(f);
      else unchanged++;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return {
    status: 'ready',
    checkpointId: cp.id,
    takenAt: cp.takenAt,
    files: changed,
    unchangedFiles: unchanged,
    skipped,
  };
}
