import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffRisks, packageOf, RepoFiles, scanRisks } from './ai-risks.js';
import type { DiffLine, FileDiff } from './types.js';

function file(path: string, lines: DiffLine[], status: FileDiff['status'] = 'modified'): FileDiff {
  const additions = lines.filter((l) => l.type === 'add').length;
  return {
    path,
    oldPath: status === 'added' ? null : path,
    newPath: status === 'deleted' ? null : path,
    status,
    binary: false,
    additions,
    deletions: lines.filter((l) => l.type === 'del').length,
    hunks: [{ header: '', oldStart: 1, oldLines: 0, newStart: 1, newLines: additions, section: '', lines }],
  };
}
const add = (content: string, n: number): DiffLine => ({ type: 'add', content, newNo: n });
const del = (content: string, n: number): DiffLine => ({ type: 'del', content, oldNo: n });
const addedLines = (path: string, contents: string[], status: FileDiff['status'] = 'modified') =>
  file(path, contents.map((c, i) => add(c, i + 1)), status);

const noFiles = new RepoFiles(async () => null);
const rulesOf = async (path: string, contents: string[], repo: RepoFiles = noFiles) =>
  (await scanRisks(addedLines(path, contents), contents.join('\n'), repo)).map((f) => f.rule);

test('flags AI placeholder comments and leaves ordinary comments alone', async () => {
  const cases: [string, string | null][] = [
    ['  // ... rest of the code', 'elided-code'],
    ['  // ... existing code ...', 'elided-code'],
    ['  /* rest of the implementation */', 'elided-code'],
    ['  // existing code here', 'elided-code'],
    ['  // the rest of this function handles errors', null],
    ['  // existing users keep their old plan', null],
    ['  const rest = existing.slice(1);', null],
    ['  throw new Error("Not implemented");', 'stub-throw'],
    ['  throw new Error("Not found");', null],
  ];
  for (const [line, want] of cases) {
    assert.deepEqual(await rulesOf('src/a.ts', [line]), want ? [want] : [], line);
  }
});

test('flags suppressed checks, debug leftovers and new TODOs', async () => {
  const cases: [string, string, string | null][] = [
    ['src/a.ts', '// @ts-ignore', 'ts-suppress'],
    ['src/a.ts', '  // @ts-nocheck', 'ts-suppress'],
    ['src/a.ts', '// @ts-expect-error legacy typing', null],
    ['src/a.ts', 'const s = "// @ts-ignore";', null],
    ['src/a.ts', '// eslint-disable-next-line no-console', 'lint-suppress'],
    ['src/a.ts', '// eslint-disable-next-line no-console -- logged on purpose', null],
    ['src/a.ts', '  console.log("here", x);', 'debug-leftover'],
    ['src/a.ts', '  debugger;', 'debug-leftover'],
    ['src/a.ts', '  console.error(err);', null],
    ['src/a.ts', '  logger.console.log(x);', null],
    ['src/a.test.ts', '  console.log(x);', null],
    ['scripts/build.ts', '  console.log("done");', null],
    ['src/cli.ts', '  console.log("usage");', null],
    ['src/a.ts', '// TODO: handle errors', 'todo-added'],
    ['src/a.ts', '/* FIXME later */', 'todo-added'],
    ['src/a.ts', 'const todo = items.filter((i) => !i.done);', null],
    ['src/a.ts', '// todo lists are stored per user', null],
    ['README.md', '// TODO later', null],
  ];
  for (const [path, line, want] of cases) {
    assert.deepEqual(await rulesOf(path, [line]), want ? [want] : [], `${path}: ${line}`);
  }
});

test('flags skipped and focused tests only in test files', async () => {
  const cases: [string, string, string | null][] = [
    ['src/a.test.ts', "  it.skip('works', () => {});", 'test-skipped'],
    ['src/a.test.ts', "describe.only('suite', () => {});", 'test-skipped'],
    ['src/a.spec.tsx', "  xit('works', () => {});", 'test-skipped'],
    ['src/a.test.ts', "  it('works', () => {});", null],
    ['src/a.test.ts', "  const x = 'skipped';", null],
    ['src/stream.ts', '  stream.skip(10);', null],
    ['src/a.ts', "  it.skip('x', () => {});", null],
  ];
  for (const [path, line, want] of cases) {
    assert.deepEqual(await rulesOf(path, [line]), want ? [want] : [], `${path}: ${line}`);
  }
});

test('flags deleted tests and net test removals, not moved or replaced ones', async () => {
  const gone = await scanRisks(file('src/a.test.ts', [del("it('a', () => {});", 1)], 'deleted'), null, noFiles);
  assert.deepEqual(gone.map((f) => f.rule), ['test-removed']);
  assert.equal(gone[0]!.severity, 'high');

  const lost = file('src/a.test.ts', [del("it('a', () => {});", 1), del("test('b', () => {});", 5), add('// gone', 1)]);
  const r = await scanRisks(lost, '// gone', noFiles);
  assert.deepEqual(r.map((f) => f.title), ['2 test cases removed']);

  const rewritten = file('src/a.test.ts', [del("it('a', () => {});", 1), add("it('a renamed', () => {});", 1)]);
  assert.deepEqual(await scanRisks(rewritten, "it('a renamed', () => {});", noFiles), []);

  const moved = file('src/b.test.ts', [del("it('a', () => {});", 1)], 'renamed');
  assert.deepEqual(await scanRisks(moved, '', noFiles), []);

  const deletedSource = await scanRisks(file('src/a.ts', [del('export const a = 1;', 1)], 'deleted'), null, noFiles);
  assert.deepEqual(deletedSource, []);
});

test('packageOf picks the package out of an import and ignores non-packages', () => {
  assert.equal(packageOf('react'), 'react');
  assert.equal(packageOf('react/jsx-runtime'), 'react');
  assert.equal(packageOf('@scope/pkg/sub/path'), '@scope/pkg');
  for (const spec of ['./a', '../a', '/abs', 'node:fs', 'fs', 'fs/promises', 'path', '@/components/Button', '~/lib/x', '#internal', 'virtual:foo', '$lib/x', '@scope', '']) {
    assert.equal(packageOf(spec), null, spec);
  }
});

const repo = (files: Record<string, string>) => new RepoFiles(async (p) => files[p] ?? null);
const PKG = JSON.stringify({ name: 'shop', dependencies: { react: '^19', clsx: '^2' }, devDependencies: { vitest: '^3', '@types/lodash': '^4' } });

test('flags imports of packages package.json does not list', async () => {
  const files = repo({ 'package.json': PKG });
  const cases: [string, string | null][] = [
    ["import { x } from 'react-super-hooks';", 'react-super-hooks'],
    ["import x from '@acme/made-up/sub';", '@acme/made-up'],
    ["const x = require('left-pad');", 'left-pad'],
    ["const m = await import('ghost-lib');", 'ghost-lib'],
    ["import 'unlisted-polyfill';", 'unlisted-polyfill'],
    ["import { useState } from 'react';", null],
    ["import clsx from 'clsx';", null],
    ["import { describe } from 'vitest';", null],
    ["import type { Dictionary } from 'lodash';", null],
    ["import fs from 'node:fs';", null],
    ["import { join } from 'path';", null],
    ["import { Button } from './Button';", null],
    ["import { Button } from '@/components/Button';", null],
    ["import me from 'shop';", null],
    ["// import x from 'react-super-hooks';", null],
  ];
  for (const [line, pkg] of cases) {
    const flags = (await scanRisks(addedLines('src/a.ts', [line]), line, files)).filter((f) => f.rule === 'unknown-dependency');
    assert.deepEqual(flags.map((f) => f.title), pkg ? [`Imports "${pkg}", which package.json does not list`] : [], line);
  }
});

test('ignores flaggable code that is only quoted, as in a test fixture or a message', async () => {
  const files = repo({ 'package.json': PKG });
  const quoted = [
    `const a = "import x from 'ghost-lib';";`,
    `const b = ['const x = require(\\'left-pad\\');', 1];`,
    `cases.push(["  // TODO: later", 'todo-added']);`,
    `cases.push(['  // ... rest of the code', 'elided-code']);`,
    `cases.push(['// @ts-ignore', 'ts-suppress']);`,
    `cases.push(["  it.skip('x', () => {});", 'test-skipped']);`,
    `const c = "console.log(x)";`,
    `const d = 'debugger;';`,
  ];
  for (const line of quoted) {
    for (const path of ['src/a.ts', 'src/a.test.ts']) {
      assert.deepEqual((await scanRisks(addedLines(path, [line]), line, files)).map((f) => f.rule), [], `${path}: ${line}`);
    }
  }
  // Real code on the same lines still counts, including a quote later in a comment.
  assert.deepEqual(await rulesOf('src/a.ts', ["  // TODO: don't forget \"x\""]), ['todo-added']);
  assert.deepEqual(await rulesOf('src/a.ts', ['  throw new Error("Not implemented");']), ['stub-throw']);
  const real = await scanRisks(addedLines('src/a.ts', ["import { y } from 'ghost-lib'; // ok"]), '', files);
  assert.deepEqual(real.map((f) => f.rule), ['unknown-dependency']);
});

test('shows the import line intact but still masks secrets in other flagged lines', async () => {
  const files = repo({ 'package.json': PKG });
  const imp = await scanRisks(addedLines('src/a.ts', ['import { x } from "react-cart-sync";']), '', files);
  assert.equal(imp[0]!.snippet, 'import { x } from "react-cart-sync";');
  const dbg = await scanRisks(addedLines('src/a.ts', ['console.log("token", "sk_live_abcdefghijklmnop");']), '', noFiles);
  assert.ok(!dbg[0]!.snippet.includes('abcdefghijklmnop'), dbg[0]!.snippet);
});

test('knows workspace dependencies and tsconfig aliases, and stays quiet when it cannot tell', async () => {
  const line = "import { Card } from '@app/ui';";
  const flagged = async (files: Record<string, string>, path = 'src/a.ts') =>
    (await scanRisks(addedLines(path, [line]), line, repo(files))).some((f) => f.rule === 'unknown-dependency');

  assert.equal(await flagged({ 'package.json': PKG }), true);
  // Listed by the package that owns the file, or by the workspace root.
  assert.equal(await flagged({ 'package.json': PKG, 'apps/web/package.json': '{"dependencies":{"@app/ui":"workspace:*"}}' }, 'apps/web/src/a.ts'), false);
  assert.equal(await flagged({ 'package.json': '{"devDependencies":{"@app/ui":"*"}}' }), false);
  // tsconfig path alias, with comments and trailing commas as tsconfig allows.
  const alias = '{\n // aliases\n "compilerOptions": { "paths": { "@app/*": ["./packages/*"], }, },\n}';
  assert.equal(await flagged({ 'package.json': PKG, 'tsconfig.json': alias }), false);
  // baseUrl, an inherited config, or no package.json at all: cannot tell, so no flag.
  assert.equal(await flagged({ 'package.json': PKG, 'tsconfig.json': '{"compilerOptions":{"baseUrl":"."}}' }), false);
  assert.equal(await flagged({ 'package.json': PKG, 'tsconfig.json': '{"extends":"../../tsconfig.base.json"}' }), false);
  assert.equal(await flagged({}), false);
  assert.equal(await flagged({ 'package.json': '{ not json' }), false);
});

test('flags a file that was mostly rewritten, not a big file with a small edit', async () => {
  const body = Array.from({ length: 100 }, (_, i) => `const v${i} = ${i};`);
  const rewrite = (n: number) => {
    const f = file('src/big.ts', body.slice(0, n).map((c, i) => add(c, i + 1)).concat(body.slice(0, n).map((c, i) => del(c, i + 1))));
    return scanRisks(f, body.join('\n'), noFiles);
  };
  assert.deepEqual((await rewrite(90)).map((f) => f.rule), ['large-rewrite']);
  assert.deepEqual(await rewrite(50), []);
  assert.deepEqual(await rewrite(10), []);
  // A new file is not a rewrite.
  const fresh = addedLines('src/new.ts', body, 'added');
  assert.deepEqual(await scanRisks(fresh, body.join('\n'), noFiles), []);
});

test('flags a change with plenty of source and no tests, but not docs, config or tested changes', () => {
  const src = (path: string, n: number, status: FileDiff['status'] = 'modified') =>
    addedLines(path, Array.from({ length: n }, (_, i) => `const x${i} = ${i};`), status);
  assert.deepEqual(diffRisks([src('src/a.ts', 20), src('src/b.tsx', 20)]).map((f) => f.rule), ['no-test-changes']);
  assert.deepEqual(diffRisks([src('src/a.ts', 29)]), []); // small
  assert.deepEqual(diffRisks([src('src/a.ts', 50), src('src/a.test.ts', 3)]), []); // tests touched
  assert.deepEqual(diffRisks([src('src/a.ts', 50), src('tests/e2e.ts', 3)]), []);
  assert.deepEqual(diffRisks([src('README.md', 80), src('vite.config.ts', 80), src('src/types.d.ts', 80)]), []);
  assert.deepEqual(diffRisks([src('src/a.ts', 50, 'deleted')]), []);
});
