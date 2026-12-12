import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseUnifiedDiff } from './diff-parser.js';
import { mapLine } from './line-map.js';

const diffOf = (before: string[], after: string[]) => {
  // Build the same unified text git would, for a single hunk covering the whole file.
  const lines: string[] = ['diff --git a/f b/f', '--- a/f', '+++ b/f', `@@ -1,${before.length} +1,${after.length} @@`];
  // Longest-common-subsequence is overkill here: tests use simple edits, so walk both lists.
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) lines.push(` ${before[i++]}`), j++;
    else if (i < before.length && !after.includes(before[i]!)) lines.push(`-${before[i++]}`);
    else lines.push(`+${after[j++]}`);
  }
  return parseUnifiedDiff(lines.join('\n') + '\n')[0]!;
};

test('untouched lines move with the code above them', () => {
  const d = diffOf(['a', 'b', 'c', 'd'], ['a', 'new1', 'new2', 'b', 'c', 'd']);
  assert.deepEqual(mapLine(d, 1), { line: 1, touched: false });
  assert.deepEqual(mapLine(d, 2), { line: 4, touched: false });
  assert.deepEqual(mapLine(d, 4), { line: 6, touched: false });
});

test('a removed or replaced line is touched and maps to the line that took its place', () => {
  const d = diffOf(['a', 'b', 'c'], ['a', 'B!', 'c']);
  assert.deepEqual(mapLine(d, 2), { line: 2, touched: true });
  assert.deepEqual(mapLine(d, 3), { line: 3, touched: false });
  const gone = diffOf(['a', 'b', 'c'], ['a', 'c']);
  assert.deepEqual(mapLine(gone, 2), { line: 2, touched: true });
  assert.deepEqual(mapLine(gone, 3), { line: 2, touched: false });
});

test('lines after several hunks and in files the change did not touch', () => {
  const text = [
    'diff --git a/f b/f', '--- a/f', '+++ b/f',
    '@@ -2,1 +2,3 @@', '-two', '+2a', '+2b', '+2c',
    '@@ -10,2 +12,1 @@', ' ten', '-eleven',
  ].join('\n') + '\n';
  const d = parseUnifiedDiff(text)[0]!;
  assert.deepEqual(mapLine(d, 1), { line: 1, touched: false });
  assert.deepEqual(mapLine(d, 2), { line: 2, touched: true });
  assert.deepEqual(mapLine(d, 5), { line: 7, touched: false }); // between the hunks: +2
  assert.deepEqual(mapLine(d, 10), { line: 12, touched: false });
  assert.deepEqual(mapLine(d, 11), { line: 12, touched: true });
  assert.deepEqual(mapLine(d, 40), { line: 41, touched: false }); // after both: +2 -1
  assert.deepEqual(mapLine(undefined, 7), { line: 7, touched: false });
});

test('an insertion-only hunk shifts the lines after it, not the line it follows', () => {
  const text = ['diff --git a/f b/f', '--- a/f', '+++ b/f', '@@ -5,0 +6,2 @@', '+x', '+y'].join('\n') + '\n';
  const d = parseUnifiedDiff(text)[0]!;
  assert.deepEqual(mapLine(d, 5), { line: 5, touched: false });
  assert.deepEqual(mapLine(d, 6), { line: 8, touched: false });
});

test('every line of a deleted file is touched', () => {
  const d = { ...diffOf(['a'], ['a']), status: 'deleted' as const };
  assert.equal(mapLine(d, 1).touched, true);
});
