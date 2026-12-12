import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RepoFiles, scanRisks } from './ai-risks.js';
import type { DiffLine, FileDiff } from './types.js';

/** A modified file whose new text is `lines`, where only the 1-based line numbers in `added` are new. */
function scan(path: string, lines: string[], added: number[] | 'all', status: FileDiff['status'] = 'modified') {
  const set = new Set(added === 'all' ? lines.map((_, i) => i + 1) : added);
  const diffLines: DiffLine[] = lines.flatMap((c, i) => (set.has(i + 1) ? [{ type: 'add' as const, content: c, newNo: i + 1 }] : []));
  const file: FileDiff = {
    path,
    oldPath: status === 'added' ? null : path,
    newPath: path,
    status,
    binary: false,
    additions: diffLines.length,
    deletions: 0,
    hunks: [{ header: '', oldStart: 1, oldLines: 0, newStart: 1, newLines: diffLines.length, section: '', lines: diffLines }],
  };
  return scanRisks(file, lines.join('\n'), new RepoFiles(async () => null));
}
const rules = async (...args: Parameters<typeof scan>) => (await scan(...args)).map((f) => f.rule);

test('flags a ternary nested in another ternary, on one line or many, once per chain', async () => {
  assert.deepEqual(await rules('a.ts', ["const x = a ? 'one' : b ? 'two' : 'three';"], 'all'), ['nested-ternary']);
  assert.deepEqual(
    await rules('a.tsx', ['const el = (', '  loading ? <Spinner /> :', '  error ? <Oops /> :', '  empty ? <Empty /> : <List />', ');'], 'all'),
    ['nested-ternary'],
  );
  assert.deepEqual(await rules('a.ts', ["const x = a ? (b ? 1 : 2) : 3;"], 'all'), ['nested-ternary']);
});

test('leaves single ternaries, ternaries in templates and conditional types alone', async () => {
  const safe = [
    "const x = a ? 'one' : 'two';",
    'const y = a ? `${b ? 1 : 2} items` : "none";',
    'const z = f(a ? 1 : 2, b ? 3 : 4);',
    'const w = (a ? 1 : 2) + (b ? 3 : 4);',
    "type T<U> = U extends string ? 'a' : U extends number ? 'b' : never;",
    'const v = a ?? (b ? 1 : 2);',
  ];
  for (const line of safe) assert.deepEqual(await rules('a.ts', [line], 'all'), [], line);
});

test('does not flag a nested ternary the change did not touch', async () => {
  const lines = ['const keep = a ? 1 : b ? 2 : 3;', '', 'const added = 1;'];
  assert.deepEqual(await rules('a.ts', lines, [3]), []);
  assert.deepEqual(await rules('a.ts', lines, [1]), ['nested-ternary']);
});

const longFunction = (n: number, head = 'export function App() {') => [head, ...Array.from({ length: n - 2 }, (_, i) => `  const v${i} = ${i};`), '}'];

test('flags a function or component that is 150+ lines long and was touched', async () => {
  const lines = longFunction(160);
  const flags = await scan('ui/App.tsx', lines, [5]);
  assert.deepEqual(flags.map((f) => [f.rule, f.title, f.line]), [['long-function', 'App is 160 lines long', 1]]);
  assert.deepEqual(await rules('ui/App.tsx', longFunction(149), [5]), []);
  assert.deepEqual(await rules('ui/App.tsx', [...lines, '', 'const other = 1;'], [162]), []); // added elsewhere
  assert.deepEqual((await scan('a.tsx', longFunction(200, 'export const Card = () => {'), [10])).map((f) => f.title), ['Card is 200 lines long']);
});

test('flags a file that is over 800 lines and grew, not one that merely is big', async () => {
  const big = Array.from({ length: 850 }, (_, i) => `export const c${i} = ${i};`);
  assert.deepEqual(await rules('src/big.ts', big, Array.from({ length: 40 }, (_, i) => i + 1)), ['long-file']);
  assert.deepEqual(await rules('src/big.ts', big, [1, 2, 3]), []);
  assert.deepEqual(await rules('src/small.ts', big.slice(0, 500), 'all'), []);
  assert.deepEqual((await scan('src/big.ts', big, 'all', 'added')).map((f) => f.title), ['File is now 850 lines long']);
});

test('shape rules skip tests, config files and unparsable code', async () => {
  const nested = "const x = a ? 'one' : b ? 'two' : 'three';";
  assert.deepEqual(await rules('src/a.test.ts', [nested], 'all'), []);
  assert.deepEqual(await rules('vite.config.ts', [nested], 'all'), []);
  assert.deepEqual(await rules('src/a.ts', ['const = = ;; (((', '}}} a ? b : c;'], 'all'), []); // cannot be parsed: no crash, no guess
});

test('still finds nested ternaries inside a function that is itself flagged as too long', async () => {
  const lines = longFunction(160);
  lines[10] = "  const x = a ? 'one' : b ? 'two' : 'three';";
  assert.deepEqual(await rules('ui/App.tsx', lines, 'all'), ['long-function', 'nested-ternary']);
});
