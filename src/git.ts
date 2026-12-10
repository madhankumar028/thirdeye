import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { parseUnifiedDiff } from './diff-parser.js';
import { analyzeFrontend, isFrontendFile } from './frontend.js';
import { scanSecurity } from './security.js';
import type { DiffResponse, FileDiff } from './types.js';

const run = promisify(execFile);
const MAX_BUFFER = 256 * 1024 * 1024;

// Normalise output regardless of the user's git config (colour, external
// diff tools, mnemonic/no prefixes, quoted non-ASCII paths).
const DIFF_FLAGS = [
  '--no-color',
  '--no-ext-diff',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--find-renames',
];

export class GitError extends Error {}

async function git(cwd: string, args: string[], okCodes: number[] = [0]): Promise<string> {
  try {
    const { stdout } = await run('git', ['-c', 'core.quotePath=false', ...args], {
      cwd,
      maxBuffer: MAX_BUFFER,
      encoding: 'utf8',
    });
    return stdout;
  } catch (err) {
    const e = err as { code?: number | string; stdout?: string; stderr?: string };
    // `git diff --no-index` exits 1 when the files differ; that is success.
    if (typeof e.code === 'number' && okCodes.includes(e.code) && e.stdout !== undefined) {
      return e.stdout;
    }
    if (e.code === 'ENOENT') throw new GitError('git was not found on PATH.');
    throw new GitError((e.stderr || String(err)).trim());
  }
}

export async function repoRoot(cwd: string): Promise<string> {
  try {
    return (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
  } catch {
    throw new GitError(`Not inside a git repository: ${cwd}`);
  }
}

async function hasHead(root: string): Promise<boolean> {
  try {
    await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the commit to diff against.
 * - No base: HEAD (staged + unstaged changes in the working tree).
 * - --base <ref>: the merge-base of <ref> and HEAD, like a pull request,
 *   so commits on the branch *and* uncommitted work are both included.
 */
async function resolveBase(root: string, base: string | undefined): Promise<string | null> {
  if (!base) {
    return (await hasHead(root)) ? (await git(root, ['rev-parse', 'HEAD'])).trim() : null;
  }
  if (!(await hasHead(root))) throw new GitError('This repository has no commits yet.');
  if (base.startsWith('-')) throw new GitError(`Invalid base ref: ${base}`);
  try {
    await git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`]);
  } catch {
    throw new GitError(`Unknown base ref: ${base}`);
  }
  return (await git(root, ['merge-base', '--end-of-options', base, 'HEAD'])).trim();
}

/**
 * Files diffed against /dev/null, i.e. shown as wholly added: untracked (not
 * ignored) files, plus, before the first commit, everything in the index.
 */
async function addedFilesDiff(root: string, includeIndex: boolean): Promise<string> {
  const args = ['ls-files', '--others', '--exclude-standard', '-z'];
  if (includeIndex) args.splice(1, 0, '--cached');
  const list = await git(root, args);
  const paths = list.split('\0').filter(Boolean);
  let out = '';
  for (const p of paths) {
    out += await git(
      root,
      ['diff', ...DIFF_FLAGS, '--no-index', '--', '/dev/null', p],
      [0, 1],
    );
  }
  return out;
}

const SCRIPT_FILE = /\.(jsx|tsx|js|mjs|cjs|ts|mts|cts)$/i;

/**
 * Add React insights to changed JS/JSX/TSX files and security findings to
 * every changed text file.
 */
async function addInsights(root: string, baseCommit: string | null, files: FileDiff[]) {
  await Promise.all(
    files.map(async (f) => {
      if (f.binary) return;
      const frontend = isFrontendFile(f.path);
      const newCode =
        f.newPath && (frontend || SCRIPT_FILE.test(f.path))
          ? await readFile(join(root, f.newPath), 'utf8').catch(() => null)
          : null;
      if (frontend) {
        const oldCode =
          f.oldPath && baseCommit && f.status !== 'added'
            ? await git(root, ['cat-file', 'blob', `${baseCommit}:${f.oldPath}`]).catch(() => null)
            : null;
        const insights = analyzeFrontend(f.path, oldCode, newCode);
        if (insights) f.frontend = insights;
      }
      const findings = scanSecurity(f, newCode);
      if (findings.length) f.security = findings;
    }),
  );
}

/** A file's content at a commit, or null if it didn't exist there. */
export function readBaseFile(root: string, commit: string, path: string): Promise<string | null> {
  return git(root, ['cat-file', 'blob', `${commit}:${path}`]).catch(() => null);
}

export async function getDiff(cwd: string, base: string | undefined): Promise<DiffResponse> {
  const root = await repoRoot(cwd);
  const baseCommit = await resolveBase(root, base);
  // With no commits yet there is nothing to diff against: every file is new.
  const tracked = baseCommit ? await git(root, ['diff', ...DIFF_FLAGS, baseCommit, '--']) : '';
  const added = await addedFilesDiff(root, baseCommit === null);
  const files = parseUnifiedDiff(tracked + added);
  files.sort((a, b) => a.path.localeCompare(b.path));
  await addInsights(root, baseCommit, files);
  return {
    repoName: basename(root),
    repoRoot: root,
    base: base ?? 'working tree',
    baseCommit: baseCommit ?? '',
    generatedAt: new Date().toISOString(),
    files,
  };
}
