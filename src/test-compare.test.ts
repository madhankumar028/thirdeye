import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareTests, judge } from './test-compare.js';
import type { TestRun } from './types.js';

const run = (exitCode: number | null, failed: string[] = []): TestRun => ({
  exitCode,
  timedOut: false,
  runner: 'tap',
  failed,
  passed: null,
  durationMs: 1,
});
const neverRerun = () => Promise.reject(new Error('should not re-run'));

test('judge: passing change is clean, and lists what it fixed', async () => {
  assert.deepEqual(await judge(run(0), run(0), neverRerun), { verdict: 'clean', newlyFailing: [], flaky: [], fixed: [] });
  assert.deepEqual(await judge(run(1, ['a', 'b']), run(0), neverRerun), { verdict: 'clean', newlyFailing: [], flaky: [], fixed: ['a', 'b'] });
});

test('judge: new failures that fail again are a regression; ones already failing are not blamed', async () => {
  const j = await judge(run(1, ['old']), run(1, ['old', 'new1', 'new2']), async () => run(1, ['old', 'new1']));
  assert.equal(j.verdict, 'regression');
  assert.deepEqual(j.newlyFailing, ['new1']);
  assert.deepEqual(j.flaky, ['new2']); // failed once, passed on the re-run
});

test('judge: a failure that goes away on the re-run is flaky, not a regression', async () => {
  assert.deepEqual(await judge(run(0), run(1, ['x']), async () => run(0)), { verdict: 'flaky', newlyFailing: [], flaky: ['x'], fixed: [] });
  assert.equal((await judge(run(0), run(1, ['x']), async () => run(1, ['y']))).verdict, 'flaky');
});

test('judge: tests already failing on the base, with nothing new, are not re-run', async () => {
  assert.equal((await judge(run(1, ['old']), run(1, ['old']), neverRerun)).verdict, 'already-failing');
  assert.equal((await judge(run(1), run(1), neverRerun)).verdict, 'already-failing'); // names unreadable on both sides
});

test('judge: a suite that fails now but passed before, with unreadable names, is reported as such', async () => {
  const unnamed = await judge(run(0), { ...run(1), runner: 'unknown' }, async () => run(1));
  assert.equal(unnamed.verdict, 'unnamed');
  assert.equal((await judge(run(0), run(1), async () => run(0))).verdict, 'flaky');
});

// ---- end to end, on a throwaway repository with real node:test runs ----

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function makeRepo(files: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'thirdeye-tests-')));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'a@b.c');
  git(dir, 'config', 'user.name', 't');
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  return dir;
}

const CALC = 'exports.add = (a, b) => a + b;\nexports.mul = (a, b) => a * b;\n';
const CALC_TEST = `const { test } = require('node:test');
const assert = require('node:assert/strict');
const { add, mul } = require('./calc.js');
test('adds', () => assert.equal(add(2, 3), 5));
test('multiplies', () => assert.equal(mul(2, 3), 6));
`;

test('end to end: finds the test a change breaks, and leaves the checkout untouched', async () => {
  const dir = makeRepo({ 'calc.js': CALC, 'calc.test.js': CALC_TEST });
  try {
    writeFileSync(join(dir, 'calc.js'), CALC.replace('a * b', 'a + b')); // the bug
    const before = { status: git(dir, 'status', '--porcelain'), files: readdirSync(dir).sort(), calc: readFileSync(join(dir, 'calc.js'), 'utf8') };
    const base = git(dir, 'rev-parse', 'HEAD').trim();
    const r = await compareTests(dir, base, 'node --test');
    assert.equal(r.status, 'ok', r.detail);
    assert.equal(r.verdict, 'regression');
    assert.deepEqual(r.newlyFailing, ['multiplies']);
    assert.equal(r.base?.exitCode, 0);
    assert.notEqual(r.change?.exitCode, 0);
    assert.match(r.log, /multiplies/);
    // nothing written to the user's repository, and nothing left behind in it
    assert.deepEqual({ status: git(dir, 'status', '--porcelain'), files: readdirSync(dir).sort(), calc: readFileSync(join(dir, 'calc.js'), 'utf8') }, before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('end to end: a clean change, a fix, and a failure that was already there', async () => {
  const dir = makeRepo({ 'calc.js': CALC.replace('a * b', 'a + b'), 'calc.test.js': CALC_TEST });
  try {
    const base = git(dir, 'rev-parse', 'HEAD').trim();
    const same = await compareTests(dir, base, 'node --test');
    assert.equal(same.verdict, 'already-failing');
    assert.deepEqual(same.newlyFailing, []);

    writeFileSync(join(dir, 'calc.js'), CALC); // fixes the base's bug
    const fixed = await compareTests(dir, base, 'node --test');
    assert.equal(fixed.verdict, 'clean');
    assert.deepEqual(fixed.fixed, ['multiplies']);
    assert.equal(fixed.log, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('end to end: a test that fails once and passes on the re-run is reported as flaky', async () => {
  const marker = join(mkdtempSync(join(tmpdir(), 'thirdeye-marker-')), 'seen');
  const dir = makeRepo({ 'calc.js': CALC, 'calc.test.js': CALC_TEST });
  try {
    writeFileSync(
      join(dir, 'flaky.test.js'),
      `const { test } = require('node:test');
const { existsSync, writeFileSync } = require('node:fs');
test('sometimes', () => { if (!existsSync(${JSON.stringify(marker)})) { writeFileSync(${JSON.stringify(marker)}, '1'); throw new Error('first time'); } });
`,
    );
    const base = git(dir, 'rev-parse', 'HEAD').trim();
    const r = await compareTests(dir, base, 'node --test');
    assert.equal(r.verdict, 'flaky', r.detail);
    assert.deepEqual(r.flaky, ['sometimes']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(join(marker, '..'), { recursive: true, force: true });
  }
});

test('a command that cannot run, or a missing base, is reported as no result rather than as failing tests', async () => {
  const dir = makeRepo({ 'a.txt': 'x' });
  try {
    const base = git(dir, 'rev-parse', 'HEAD').trim();
    assert.equal((await compareTests(dir, null, 'node --test')).status, 'failed');
    mkdirSync(join(dir, 'sub'));
    const r = await compareTests(dir, base, 'definitely-not-a-real-command-xyz');
    // the shell reports "command not found" as exit 127 on both sides: nothing new, nothing blamed
    assert.equal(r.status, 'ok');
    assert.equal(r.verdict, 'already-failing');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
