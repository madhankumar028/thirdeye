import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sinceCheckpoint, takeCheckpoint } from './since.js';
import type { DiffSource } from './git.js';
import type { DiffResponse, FileDiff } from './types.js';

/** A diff over these files; hunks are irrelevant to the checkpoint, which reads file text. */
function diffOf(files: { path: string; status?: FileDiff['status']; oldPath?: string | null }[]): DiffResponse {
  return {
    repoName: 'r',
    repoRoot: '/r',
    base: 'working tree',
    baseCommit: 'abc',
    generatedAt: '',
    files: files.map((f) => ({
      path: f.path,
      oldPath: f.oldPath === undefined ? f.path : f.oldPath,
      newPath: f.status === 'deleted' ? null : f.path,
      status: f.status ?? 'modified',
      binary: false,
      additions: 1,
      deletions: 0,
      hunks: [],
    })),
  };
}

function sourceOf(base: Record<string, string>, work: { current: Record<string, string> }): DiffSource {
  return {
    root: null,
    baseCommit: 'abc',
    headCommit: null,
    readOld: async (p) => base[p] ?? null,
    readNew: async (p) => work.current[p] ?? null,
  };
}

test('shows only what changed after the checkpoint, with line numbers in the new file', async () => {
  const work = { current: { 'a.ts': 'one\ntwo\nthree\n', 'b.ts': 'same\n' } };
  const source = sourceOf({ 'a.ts': 'one\n', 'b.ts': 'old\n' }, work);
  const diff = diffOf([{ path: 'a.ts' }, { path: 'b.ts' }]);
  const cp = await takeCheckpoint(diff, source);

  work.current = { 'a.ts': 'one\nTWO\nthree\nfour\n', 'b.ts': 'same\n' };
  const r = await sinceCheckpoint(cp, diff, source);
  assert.equal(r.status, 'ready');
  if (r.status !== 'ready') return;
  assert.deepEqual(r.files.map((f) => f.path), ['a.ts']);
  assert.equal(r.unchangedFiles, 1);
  const f = r.files[0]!;
  assert.equal(f.status, 'modified');
  assert.equal(f.oldPath, 'a.ts');
  assert.equal(f.newPath, 'a.ts');
  assert.equal(f.additions, 2);
  assert.equal(f.deletions, 1);
  const added = f.hunks.flatMap((h) => h.lines).filter((l) => l.type === 'add');
  assert.deepEqual(added.map((l) => [l.newNo, l.content]), [[2, 'TWO'], [4, 'four']]);
});

test('nothing changed since the checkpoint', async () => {
  const work = { current: { 'a.ts': 'x\n' } };
  const source = sourceOf({}, work);
  const diff = diffOf([{ path: 'a.ts', status: 'added', oldPath: null }]);
  const cp = await takeCheckpoint(diff, source);
  const r = await sinceCheckpoint(cp, diff, source);
  assert.deepEqual(r.status === 'ready' && [r.files.length, r.unchangedFiles], [0, 1]);
});

test('a file the author reverted to the base, and a file created after the review', async () => {
  const work = { current: { 'a.ts': 'changed\n' } as Record<string, string> };
  const source = sourceOf({ 'a.ts': 'original\n' }, work);
  const cp = await takeCheckpoint(diffOf([{ path: 'a.ts' }]), source);

  // a.ts is back to the base (so it left the diff); n.ts is brand new (so it joined it).
  work.current = { 'a.ts': 'original\n', 'n.ts': 'fresh\n' };
  const now = diffOf([{ path: 'n.ts', status: 'added', oldPath: null }]);
  const r = await sinceCheckpoint(cp, now, source);
  if (r.status !== 'ready') throw new Error('expected ready');
  const by = new Map(r.files.map((f) => [f.path, f]));
  assert.equal(by.get('a.ts')?.status, 'modified');
  assert.deepEqual(by.get('a.ts')?.hunks.flatMap((h) => h.lines).map((l) => [l.type, l.content]), [['del', 'changed'], ['add', 'original']]);
  assert.equal(by.get('n.ts')?.status, 'added');
  assert.equal(by.get('n.ts')?.additions, 1);
});

test('a file deleted after the review, and one that was already deleted', async () => {
  const work = { current: { 'gone.ts': 'bye\n' } as Record<string, string> };
  const source = sourceOf({ 'gone.ts': 'bye\n', 'old.ts': 'x\n' }, work);
  const cp = await takeCheckpoint(diffOf([{ path: 'gone.ts' }, { path: 'old.ts', status: 'deleted' }]), source);
  work.current = {};
  const now = diffOf([{ path: 'gone.ts', status: 'deleted' }, { path: 'old.ts', status: 'deleted' }]);
  const r = await sinceCheckpoint(cp, now, source);
  if (r.status !== 'ready') throw new Error('expected ready');
  assert.deepEqual(r.files.map((f) => [f.path, f.status]), [['gone.ts', 'deleted']]);
  assert.equal(r.unchangedFiles, 1);
});

test('binary and oversized files are skipped, not compared', async () => {
  const big = 'x'.repeat(1024 * 1024 + 1);
  const work = { current: { 'big.ts': big } as Record<string, string> };
  const source = sourceOf({}, work);
  const diff = diffOf([{ path: 'big.ts', status: 'added', oldPath: null }]);
  diff.files.push({ ...diff.files[0]!, path: 'img.png', binary: true });
  const cp = await takeCheckpoint(diff, source);
  assert.equal(cp.files.size, 0);
  const r = await sinceCheckpoint(cp, diff, source);
  if (r.status !== 'ready') throw new Error('expected ready');
  assert.equal(r.files.length, 0);
  assert.equal(r.skipped, 2);
});
