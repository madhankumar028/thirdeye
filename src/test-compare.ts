import { runCommand, tailLines } from './run-command.js';
import { parseTestOutput } from './test-output.js';
import { BaseTree, WorkTree } from './trees.js';
import type { TestRun, TestsCompare, TestVerdict } from './types.js';

/**
 * Opt-in (`--test "<command>"`): run the project's own tests on a copy of the base and on a copy of the working
 * tree, and report the tests that fail now but did not before. Never runs inside the user's checkout. It runs
 * project code (the test scripts), which is why it is off unless the user asks for it.
 *
 * It finds a regression only if a test covers it: a passing run is not proof that the change is right.
 */

const TEST_TIMEOUT_MS = 15 * 60_000;
const MAX_LOG = 8 * 1024 * 1024;

export interface Ran extends TestRun {
  /** The end of what the run printed. */
  log: string;
  details: Record<string, string>;
}

export async function runOnce(command: string, cwd: string): Promise<Ran> {
  const started = Date.now();
  const r = await runCommand(command, cwd, { timeoutMs: TEST_TIMEOUT_MS, maxLog: MAX_LOG });
  const parsed = parseTestOutput(r.log);
  return {
    exitCode: r.code,
    timedOut: r.timedOut,
    runner: parsed.runner,
    failed: parsed.failed,
    passed: parsed.passed,
    durationMs: Date.now() - started,
    log: r.log,
    details: parsed.details ?? {},
  };
}

export interface Judgement {
  verdict: TestVerdict;
  newlyFailing: string[];
  flaky: string[];
  fixed: string[];
}

const minus = (a: string[], b: string[]) => a.filter((x) => !b.includes(x));

/**
 * Decide what the two runs mean. A test that fails on the change but not on the base is run again once, to tell a
 * real regression from a flaky test. `rerun` is called at most once, and only then.
 */
export async function judge(base: TestRun, change: TestRun, rerun: () => Promise<TestRun>): Promise<Judgement> {
  const fixed = base.exitCode === 0 ? [] : minus(base.failed, change.failed);
  if (change.exitCode === 0) return { verdict: 'clean', newlyFailing: [], flaky: [], fixed };

  const fresh = minus(change.failed, base.failed);
  const unnamedRegression = fresh.length === 0 && base.exitCode === 0;
  if (!fresh.length && !unnamedRegression) return { verdict: 'already-failing', newlyFailing: [], flaky: [], fixed };

  const again = await rerun();
  if (again.exitCode === 0) return { verdict: 'flaky', newlyFailing: [], flaky: fresh, fixed };
  if (unnamedRegression) return { verdict: 'unnamed', newlyFailing: [], flaky: [], fixed };
  const confirmed = fresh.filter((n) => again.failed.includes(n));
  if (!confirmed.length) return { verdict: 'flaky', newlyFailing: [], flaky: fresh, fixed };
  return { verdict: 'regression', newlyFailing: confirmed, flaky: minus(fresh, confirmed), fixed };
}

const summary = (r: Ran): TestRun => ({
  exitCode: r.exitCode,
  timedOut: r.timedOut,
  runner: r.runner,
  failed: r.failed,
  passed: r.passed,
  durationMs: r.durationMs,
});

export async function compareTests(
  root: string,
  baseCommit: string | null,
  command: string,
  /** Test this commit as "the change" instead of the working tree (pull requests). */
  headCommit: string | null = null,
): Promise<TestsCompare> {
  const started = Date.now();
  const result = (status: TestsCompare['status'], detail: string, rest: Partial<TestsCompare> = {}): TestsCompare => ({
    status,
    command,
    detail,
    durationMs: Date.now() - started,
    verdict: null,
    base: null,
    change: null,
    newlyFailing: [],
    flaky: [],
    fixed: [],
    details: {},
    log: '',
    ...rest,
  });
  if (!baseCommit) return result('failed', 'There is no base commit to compare the tests against yet.');

  const base = new BaseTree(root, baseCommit);
  const work = headCommit ? new BaseTree(root, headCommit) : new WorkTree(root);
  try {
    const basePath = await base.get();
    await base.linkAllModules();
    const baseRun = await runOnce(command, basePath);
    if (baseRun.timedOut) return result('failed', `The tests timed out on the base after ${TEST_TIMEOUT_MS / 60_000} minutes.`);
    if (baseRun.exitCode === null) return result('failed', `The test command could not run on the base:\n${tailLines(baseRun.log)}`);

    const workPath = await work.get();
    await work.linkAllModules();
    const changeRun = await runOnce(command, workPath);
    if (changeRun.timedOut) return result('failed', `The tests timed out on your change after ${TEST_TIMEOUT_MS / 60_000} minutes.`);
    if (changeRun.exitCode === null) return result('failed', `The test command could not run:\n${tailLines(changeRun.log)}`);

    const j = await judge(summary(baseRun), summary(changeRun), () => runOnce(command, workPath));
    return result('ok', `Ran \`${command}\` on a copy of the base and on a copy of your changes.`, {
      verdict: j.verdict,
      base: summary(baseRun),
      change: summary(changeRun),
      newlyFailing: j.newlyFailing,
      flaky: j.flaky,
      fixed: j.fixed,
      details: Object.fromEntries(Object.entries(changeRun.details).filter(([n]) => j.newlyFailing.includes(n) || j.flaky.includes(n))),
      log: j.verdict === 'clean' ? '' : tailLines(changeRun.log, 40),
    });
  } catch (e) {
    return result('failed', e instanceof Error ? e.message : String(e));
  } finally {
    await Promise.all([base.dispose(), work.dispose()]);
  }
}
