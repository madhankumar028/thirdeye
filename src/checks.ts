import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { CheckProblem, CheckTool, ChecksResult, FileDiff, ToolRun } from './types.js';

/**
 * Type and lint checks: run the project's own TypeScript and ESLint on the
 * base version and on the working tree, and report only the problems this
 * change introduced. Never installs or downloads anything, and never calls a
 * model: if a tool is not in the project's node_modules, it is skipped.
 */

const TIMEOUT_MS = 180_000;
const MAX_BUFFER = 256 * 1024 * 1024;

const TS_FILE = /\.(ts|tsx|mts|cts)$/i;
const LINT_FILE = /\.(js|jsx|mjs|cjs|ts|tsx|mts|cts)$/i;
/** ESLint runs JavaScript from these files, so a change to one is code nobody has reviewed yet. */
const ESLINT_CONFIG = /(^|\/)(eslint\.config\.[cm]?[jt]s|\.eslintrc(\.[a-z]+)?)$/i;

/** A problem as a tool reported it, before comparing with the base. */
export interface RawProblem {
  tool: CheckTool;
  /** Repo-relative path with forward slashes. */
  file: string;
  line: number;
  column: number;
  code: string;
  message: string;
  severity: 'error' | 'warning';
}

// ─── Parsing ────────────────────────────────────────────────────────────────

const toPosix = (p: string) => p.split(sep).join('/');

/** Repo-relative path, or null for files outside the tree (e.g. node_modules types). */
function repoPath(root: string, cwd: string, file: string): string | null {
  const rel = toPosix(relative(root, isAbsolute(file) ? file : resolve(cwd, file)));
  if (!rel || rel.startsWith('../') || rel.split('/').includes('node_modules')) return null;
  return rel;
}

/**
 * Parse `tsc --pretty false` output: `path(line,col): error TS1234: message`,
 * with indented continuation lines for message chains.
 */
export function parseTscOutput(text: string, root: string, cwd: string): RawProblem[] {
  const out: RawProblem[] = [];
  let last: RawProblem | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/.exec(line);
    if (m) {
      const file = repoPath(root, cwd, m[1]!);
      last = file
        ? {
            tool: 'typescript',
            file,
            line: Number(m[2]),
            column: Number(m[3]),
            code: m[5]!,
            message: m[6]!,
            severity: m[4] === 'warning' ? 'warning' : 'error',
          }
        : null;
      if (last) out.push(last);
    } else if (last && /^\s+\S/.test(line)) {
      last.message += `\n${line.trim()}`;
    } else {
      last = null;
    }
  }
  return out;
}

interface EslintMessage {
  ruleId: string | null;
  severity: number;
  message: string;
  line?: number;
  column?: number;
}

/** Parse `eslint --format json` output. */
export function parseEslintJson(text: string, root: string, cwd: string): RawProblem[] {
  const results = JSON.parse(text) as { filePath: string; messages: EslintMessage[] }[];
  const out: RawProblem[] = [];
  for (const r of results) {
    const file = repoPath(root, cwd, r.filePath);
    if (!file) continue;
    for (const m of r.messages) {
      // "File ignored because of a matching ignore pattern" is not a problem with the code.
      if (!m.ruleId && /^File ignored/i.test(m.message)) continue;
      out.push({
        tool: 'eslint',
        file,
        line: m.line ?? 1,
        column: m.column ?? 1,
        code: m.ruleId ?? 'parse-error',
        message: m.message,
        severity: m.severity === 2 ? 'error' : 'warning',
      });
    }
  }
  return out;
}

// ─── Comparing ──────────────────────────────────────────────────────────────

const keyOf = (p: RawProblem) => `${p.tool}\0${p.file}\0${p.code}\0${p.message}`;

/**
 * Problems in `after` that `before` did not have. Problems are matched by
 * file, tool, code and message, not line, so code that merely moved is not
 * reported. When a file has more copies of a problem than before, the copies
 * on changed lines are the ones reported.
 *
 * `before` paths must already be in new-file terms (renames mapped).
 */
export function newProblems(
  before: RawProblem[],
  after: RawProblem[],
  addedLines: Map<string, Set<number>>,
  visibleLines: Map<string, Set<number>>,
): CheckProblem[] {
  const remaining = new Map<string, number>();
  for (const p of before) remaining.set(keyOf(p), (remaining.get(keyOf(p)) ?? 0) + 1);
  const onAdded = (p: RawProblem) => addedLines.get(p.file)?.has(p.line) ?? false;
  // Let old problems absorb the copies on unchanged lines first.
  const ordered = [...after].sort((a, b) => Number(onAdded(a)) - Number(onAdded(b)));
  const out: CheckProblem[] = [];
  for (const p of ordered) {
    const n = remaining.get(keyOf(p)) ?? 0;
    if (n > 0) {
      remaining.set(keyOf(p), n - 1);
      continue;
    }
    out.push({ ...p, inDiff: visibleLines.get(p.file)?.has(p.line) ?? false });
  }
  const rank = (p: CheckProblem) => (p.severity === 'error' ? 0 : 1);
  return out.sort(
    (a, b) => rank(a) - rank(b) || a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column,
  );
}

function dedupe(list: RawProblem[]): RawProblem[] {
  const seen = new Set<string>();
  return list.filter((p) => {
    const k = `${keyOf(p)}\0${p.line}\0${p.column}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ─── Running tools ──────────────────────────────────────────────────────────

interface Exec {
  code: number;
  stdout: string;
  stderr: string;
}

function runNode(script: string, args: string[], cwd: string): Promise<Exec> {
  return new Promise((ok, fail) => {
    execFile(
      process.execPath,
      [script, ...args],
      { cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' } },
      (err, stdout, stderr) => {
        if (err && (err as { killed?: boolean }).killed) {
          fail(new Error(`timed out after ${TIMEOUT_MS / 1000}s`));
          return;
        }
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        ok({ code, stdout, stderr });
      },
    );
  });
}

function runGit(cwd: string, args: string[]): Promise<void> {
  return new Promise((ok, fail) =>
    execFile('git', args, { cwd, maxBuffer: MAX_BUFFER }, (err) => (err ? fail(err) : ok())),
  );
}

/** Walk up from `dir` to `root` (inclusive) and return the first `rel` that exists. */
function findUp(dir: string, root: string, rel: string): string | null {
  let d = dir;
  for (;;) {
    const p = join(d, rel);
    if (existsSync(p)) return p;
    if (d === root || !d.startsWith(root)) return null;
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

const firstLine = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) ?? '';

/**
 * The base commit's files, extracted to a temp dir, with the project's
 * node_modules linked in so the same tool versions and plugins resolve.
 * Nothing in the user's repository is touched.
 */
class BaseTree {
  private dir: Promise<string> | null = null;
  private tmp: string | null = null;
  constructor(
    private root: string,
    private commit: string,
  ) {}

  get(): Promise<string> {
    this.dir ??= this.extract();
    return this.dir;
  }

  private async extract(): Promise<string> {
    this.tmp = await mkdtemp(join(tmpdir(), 'thirdeye-base-'));
    const tree = join(this.tmp, 'tree');
    await mkdir(tree);
    const tar = join(this.tmp, 'base.tar');
    await runGit(this.root, ['archive', '--format=tar', '-o', tar, this.commit]);
    await new Promise<void>((ok, fail) =>
      execFile('tar', ['-xf', tar, '-C', tree], { maxBuffer: MAX_BUFFER }, (err) => (err ? fail(err) : ok())),
    );
    return tree;
  }

  /** Link node_modules from the real repo into the tree at every level from `dir` up to the root. */
  async linkModules(dir: string): Promise<void> {
    const tree = await this.get();
    let d = dir;
    for (;;) {
      const real = join(d, 'node_modules');
      const rel = relative(this.root, d);
      const target = join(tree, rel, 'node_modules');
      if (existsSync(real) && existsSync(join(tree, rel)) && !existsSync(target)) {
        await symlink(real, target, process.platform === 'win32' ? 'junction' : 'dir').catch(() => {});
      }
      if (d === this.root) break;
      const up = dirname(d);
      if (up === d || !up.startsWith(this.root)) break;
      d = up;
    }
  }

  async dispose(): Promise<void> {
    if (this.tmp) await rm(this.tmp, { recursive: true, force: true }).catch(() => {});
  }
}

/** Nearest tsconfig.json to each changed TypeScript file. */
function tsProjects(root: string, files: FileDiff[]): string[] {
  const projects = new Set<string>();
  for (const f of files) {
    if (!f.newPath || !TS_FILE.test(f.newPath)) continue;
    const cfg = findUp(dirname(join(root, f.newPath)), root, 'tsconfig.json');
    if (cfg) projects.add(cfg);
  }
  return [...projects];
}

async function runTsc(tsc: string, project: string, root: string, scratch: string): Promise<RawProblem[]> {
  const cwd = dirname(project);
  // --noEmit keeps tsc from writing output; build info goes to a temp file, never into the repo.
  const base = ['-p', project, '--noEmit', '--pretty', 'false'];
  let res = await runNode(tsc, [...base, '--incremental', 'false'], cwd);
  if (/TS6379|TS6304|TS5069/.test(res.stdout)) {
    res = await runNode(tsc, [...base, '--tsBuildInfoFile', join(scratch, `${Date.now()}.tsbuildinfo`)], cwd);
  }
  const problems = parseTscOutput(res.stdout, root, cwd);
  if (res.code !== 0 && !problems.length) {
    throw new Error(firstLine(res.stdout) || firstLine(res.stderr) || `tsc exited with code ${res.code}`);
  }
  return problems;
}

async function typescriptCheck(ctx: Context): Promise<{ run: ToolRun; problems: CheckProblem[] }> {
  const started = Date.now();
  const done = (status: ToolRun['status'], detail: string, problems: CheckProblem[] = []) => ({
    run: { tool: 'typescript' as const, status, detail, durationMs: Date.now() - started, newCount: problems.length },
    problems,
  });

  const projects = tsProjects(ctx.root, ctx.files);
  if (!projects.length) {
    const anyTs = ctx.files.some((f) => f.newPath && TS_FILE.test(f.newPath));
    return done('skipped', anyTs ? 'No tsconfig.json found for the changed files.' : 'No TypeScript files changed.');
  }

  const before: RawProblem[] = [];
  const after: RawProblem[] = [];
  let checked = 0;
  for (const project of projects) {
    const tsc = findUp(dirname(project), ctx.root, join('node_modules', 'typescript', 'bin', 'tsc'));
    if (!tsc) continue;
    checked++;
    const rel = relative(ctx.root, project);
    const scratch = await ctx.scratch();
    try {
      const work: Promise<void>[] = [runTsc(tsc, project, ctx.root, scratch).then((p) => void after.push(...p))];
      if (ctx.base) {
        const base = ctx.base;
        work.push(
          (async () => {
            const tree = await base.get();
            const baseProject = join(tree, rel);
            if (!existsSync(baseProject)) return; // project is new in this change
            await base.linkModules(dirname(project));
            const baseTsc = join(tree, relative(ctx.root, tsc));
            const problems = await runTsc(existsSync(baseTsc) ? baseTsc : tsc, baseProject, tree, scratch);
            before.push(...problems.map((p) => ({ ...p, file: ctx.renamed.get(p.file) ?? p.file })));
          })(),
        );
      }
      await Promise.all(work);
    } catch (e) {
      return done('failed', `${toPosix(rel)}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (!checked) return done('skipped', 'TypeScript is not installed in this project (node_modules/typescript).');

  const problems = newProblems(dedupe(before), dedupe(after), ctx.addedLines, ctx.visibleLines);
  const where = projects.map((p) => toPosix(relative(ctx.root, p))).join(', ');
  return done('ok', `tsc --noEmit on ${where}`, problems);
}

async function eslintCheck(ctx: Context): Promise<{ run: ToolRun; problems: CheckProblem[] }> {
  const started = Date.now();
  const done = (status: ToolRun['status'], detail: string, problems: CheckProblem[] = []) => ({
    run: { tool: 'eslint' as const, status, detail, durationMs: Date.now() - started, newCount: problems.length },
    problems,
  });

  const targets = ctx.files.filter((f) => f.newPath && LINT_FILE.test(f.newPath) && !f.binary);
  if (!targets.length) return done('skipped', 'No JavaScript or TypeScript files changed.');

  const configChange = ctx.files.find((f) => ESLINT_CONFIG.test(f.path) || (f.oldPath && ESLINT_CONFIG.test(f.oldPath)));
  if (configChange) {
    return done(
      'skipped',
      `This change edits ${configChange.path}. ESLint runs that file as code, so thirdeye won't run it before you've reviewed it.`,
    );
  }

  const eslint =
    findUp(ctx.root, ctx.root, join('node_modules', 'eslint', 'bin', 'eslint.js')) ??
    findUp(dirname(join(ctx.root, targets[0]!.newPath!)), ctx.root, join('node_modules', 'eslint', 'bin', 'eslint.js'));
  if (!eslint) return done('skipped', 'ESLint is not installed in this project (node_modules/eslint).');

  const lint = async (paths: string[], cwd: string, root: string): Promise<RawProblem[]> => {
    const out: RawProblem[] = [];
    for (let i = 0; i < paths.length; i += 100) {
      const res = await runNode(eslint, ['--format', 'json', '--', ...paths.slice(i, i + 100)], cwd);
      if (res.code === 2 || !res.stdout.trim().startsWith('[')) {
        const msg = firstLine(res.stderr) || firstLine(res.stdout) || `eslint exited with code ${res.code}`;
        throw new Error(msg);
      }
      out.push(...parseEslintJson(res.stdout, root, cwd));
    }
    return out;
  };

  try {
    const afterWork = lint(
      targets.map((f) => f.newPath!).filter((p) => existsSync(join(ctx.root, p))),
      ctx.root,
      ctx.root,
    );
    let beforeWork: Promise<RawProblem[]> = Promise.resolve([]);
    const baseFiles = targets.filter((f) => f.status !== 'added' && f.oldPath).map((f) => f.oldPath!);
    if (ctx.base && baseFiles.length) {
      const base = ctx.base;
      beforeWork = (async () => {
        const tree = await base.get();
        await base.linkModules(ctx.root);
        const present = baseFiles.filter((p) => existsSync(join(tree, p)));
        if (!present.length) return [];
        try {
          const problems = await lint(present, tree, tree);
          return problems.map((p) => ({ ...p, file: ctx.renamed.get(p.file) ?? p.file }));
        } catch {
          // The base may predate the ESLint setup; then every problem counts as new.
          return [];
        }
      })();
    }
    const [before, after] = await Promise.all([beforeWork, afterWork]);
    const problems = newProblems(dedupe(before), dedupe(after), ctx.addedLines, ctx.visibleLines);
    return done('ok', `eslint on ${targets.length} changed file${targets.length === 1 ? '' : 's'}`, problems);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/couldn't find (a|the) config|no eslint configuration|could not find config file/i.test(msg)) {
      return done('skipped', 'No ESLint configuration found.');
    }
    return done('failed', msg);
  }
}

interface Context {
  root: string;
  files: FileDiff[];
  base: BaseTree | null;
  /** Base path → new path, for renamed files. */
  renamed: Map<string, string>;
  addedLines: Map<string, Set<number>>;
  visibleLines: Map<string, Set<number>>;
  scratch: () => Promise<string>;
}

/** New-side line numbers per file: added lines, and every line shown in the diff. */
export function diffLines(files: FileDiff[]): {
  addedLines: Map<string, Set<number>>;
  visibleLines: Map<string, Set<number>>;
} {
  const addedLines = new Map<string, Set<number>>();
  const visibleLines = new Map<string, Set<number>>();
  for (const f of files) {
    if (!f.newPath) continue;
    const added = new Set<number>();
    const visible = new Set<number>();
    for (const h of f.hunks) {
      for (const l of h.lines) {
        if (l.newNo === undefined) continue;
        visible.add(l.newNo);
        if (l.type === 'add') added.add(l.newNo);
      }
    }
    addedLines.set(f.newPath, added);
    visibleLines.set(f.newPath, visible);
  }
  return { addedLines, visibleLines };
}

/**
 * Run TypeScript and ESLint, as installed in the project, on the base commit
 * and the working tree, and return the problems this change introduced.
 * `baseCommit` is null before the first commit: then every problem is new.
 */
export async function runChecks(root: string, baseCommit: string | null, files: FileDiff[]): Promise<ChecksResult> {
  const startedAt = new Date().toISOString();
  const live = files.filter((f) => f.newPath && f.status !== 'deleted' && !f.binary);
  const base = baseCommit ? new BaseTree(root, baseCommit) : null;
  let scratchDir: Promise<string> | null = null;
  const ctx: Context = {
    root,
    files: live,
    base,
    renamed: new Map(live.filter((f) => f.oldPath && f.oldPath !== f.newPath).map((f) => [f.oldPath!, f.newPath!])),
    ...diffLines(live),
    scratch: () => (scratchDir ??= mkdtemp(join(tmpdir(), 'thirdeye-tsc-'))),
  };
  try {
    const [ts, lint] = await Promise.all([typescriptCheck(ctx), eslintCheck(ctx)]);
    return {
      status: 'done',
      startedAt,
      finishedAt: new Date().toISOString(),
      tools: [ts.run, lint.run],
      problems: [...ts.problems, ...lint.problems],
    };
  } finally {
    await base?.dispose();
    if (scratchDir) await rm(await scratchDir, { recursive: true, force: true }).catch(() => {});
  }
}
