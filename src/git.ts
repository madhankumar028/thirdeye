import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { parseUnifiedDiff } from './diff-parser.js';
import { analyzeFrontend, isFrontendFile } from './frontend.js';
import { currentRepo, fetchFile, fetchMergeBase, fetchPr, fetchPrDiff, findRemote, parseRemotes, type PrRef, type RepoRef } from './github.js';
import { diffRisks, RepoFiles, scanRisks } from './ai-risks.js';
import { scanSecurity } from './security.js';
import { tokensFromCss, tokensFromTailwindConfig, type Token, type TokenSet } from './tokens.js';
import type { DiffResponse, FileDiff, PullRequestInfo } from './types.js';

const run = promisify(execFile);
const MAX_BUFFER = 256 * 1024 * 1024;

// Normalise output regardless of the user's git config (colour, external
// diff tools, mnemonic/no prefixes, quoted non-ASCII paths).
export const DIFF_FLAGS = [
  '--no-color',
  '--no-ext-diff',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--find-renames',
];

export class GitError extends Error {}

export async function git(cwd: string, args: string[], okCodes: number[] = [0]): Promise<string> {
  try {
    const { stdout } = await run('git', ['-c', 'core.quotePath=false', ...args], {
      cwd,
      maxBuffer: MAX_BUFFER,
      encoding: 'utf8',
      // Never wait on a password prompt (e.g. fetching a PR over HTTPS without saved credentials).
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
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

type Reader = (path: string) => Promise<string | null>;

/**
 * Where a diff's files come from, for analysis and for background jobs.
 * `root` is the local repository (null when reading a PR through the GitHub
 * API); `headCommit` is null when the "after" side is the working tree.
 */
export interface DiffSource {
  root: string | null;
  baseCommit: string | null;
  headCommit: string | null;
  readOld: Reader;
  readNew: Reader;
}

export interface Loaded {
  diff: DiffResponse;
  source: DiffSource;
}

/**
 * Add React insights to changed JS/JSX/TSX files and security findings to
 * every changed text file.
 */
async function addInsights(files: FileDiff[], readOld: Reader, readNew: Reader, tokens?: TokenSet) {
  const repoFiles = new RepoFiles(readNew);
  await limit(files, 8, async (f) => {
    if (f.binary) return;
    const frontend = isFrontendFile(f.path);
    const newCode = f.newPath && f.status !== 'deleted' && (frontend || SCRIPT_FILE.test(f.path)) ? await readNew(f.newPath) : null;
    if (frontend) {
      const oldCode = f.oldPath && f.status !== 'added' ? await readOld(f.oldPath) : null;
      const insights = analyzeFrontend(f.path, oldCode, newCode);
      if (insights) f.frontend = insights;
    }
    const findings = scanSecurity(f, newCode);
    if (findings.length) f.security = findings;
    const risks = await scanRisks(f, newCode, repoFiles, tokens);
    if (risks.length) f.risks = risks;
  });
}

/**
 * How far a change reaches: for each changed or removed component, count the other source files that mention its
 * name (a plain word search over tracked and new files, no build). Local reviews only; a pull request's files are
 * not what is checked out.
 */
async function addUsage(root: string, files: FileDiff[]) {
  const targets = files
    .flatMap((f) => (f.frontend?.components ?? []).filter((c) => c.status !== 'added').map((c) => ({ f, c })))
    .slice(0, 40);
  await limit(targets, 6, async ({ f, c }) => {
    const out = await git(root, ['grep', '--untracked', '-l', '-w', '-F', '-e', c.name, '--', '*.tsx', '*.jsx', '*.ts', '*.js'], [0, 1]).catch(() => null);
    if (out === null) return;
    const own = new Set([f.path, f.oldPath ?? '']);
    c.usedIn = out.split('\n').filter((p) => p && !own.has(p)).length;
  });
}

const TOKEN_FILE_LIMIT = 40;
const TOKEN_FILE_BYTES = 300_000;
const NOT_TOKEN_SOURCE = /(^|\/)(node_modules|dist|build|out|vendor|\.next|coverage)\/|\.min\.css$/;

/**
 * The design tokens the project defines: colour custom properties in its stylesheets and the colours in
 * tailwind.config. Read from the working tree (tracked and new files) in a local review; a pull request's
 * files are not what is checked out, so a PR gets none.
 */
async function loadTokens(root: string): Promise<TokenSet> {
  const out = await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '*.css', '*.scss', '*.sass', '*.less', '*tailwind.config.*']).catch(() => '');
  const paths = out.split('\0').filter((p) => p && !NOT_TOKEN_SOURCE.test(p)).slice(0, TOKEN_FILE_LIMIT);
  const colors: Token[] = [];
  await limit(paths, 8, async (p) => {
    const text = await readFile(join(root, p), 'utf8').catch(() => null);
    if (text === null || text.length > TOKEN_FILE_BYTES) return;
    colors.push(...(/tailwind\.config\./.test(p) ? tokensFromTailwindConfig(text, p) : tokensFromCss(text, p)));
  });
  colors.sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name));
  return { colors };
}

async function limit<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]!);
    }),
  );
}

/** A file's content at a commit, or null if it didn't exist there. */
export function readBaseFile(root: string, commit: string, path: string): Promise<string | null> {
  return git(root, ['cat-file', 'blob', `${commit}:${path}`]).catch(() => null);
}

async function finish(
  meta: Omit<DiffResponse, 'files' | 'generatedAt'>,
  text: string,
  source: DiffSource,
): Promise<Loaded> {
  const files = parseUnifiedDiff(text);
  files.sort((a, b) => a.path.localeCompare(b.path));
  const tokens = meta.pr ? undefined : await loadTokens(meta.repoRoot);
  await addInsights(files, source.readOld, source.readNew, tokens);
  if (!meta.pr) await addUsage(meta.repoRoot, files);
  const risks = diffRisks(files);
  return { diff: { ...meta, generatedAt: new Date().toISOString(), files, ...(risks.length ? { risks } : {}) }, source };
}

const hashText = (text: string) => createHash('sha1').update(text).digest('hex');

/** The whole change as unified diff text: tracked changes plus new files. With no commits yet, every file is new. */
async function localDiffText(root: string, baseCommit: string | null): Promise<string> {
  const tracked = baseCommit ? await git(root, ['diff', ...DIFF_FLAGS, baseCommit, '--']) : '';
  return tracked + (await addedFilesDiff(root, baseCommit === null));
}

/** What `loadLocal` would put in `fingerprint` now, without the analysis: cheap enough to poll. */
export async function localFingerprint(cwd: string, base: string | undefined): Promise<string> {
  const root = await repoRoot(cwd);
  return hashText(await localDiffText(root, await resolveBase(root, base)));
}

/** The working tree against HEAD, or against the merge-base with `base`. */
export async function loadLocal(cwd: string, base: string | undefined): Promise<Loaded> {
  const root = await repoRoot(cwd);
  const baseCommit = await resolveBase(root, base);
  const text = await localDiffText(root, baseCommit);
  return finish(
    {
      repoName: basename(root),
      repoRoot: root,
      base: base ?? 'working tree',
      baseCommit: baseCommit ?? '',
      fingerprint: hashText(text),
    },
    text,
    {
      root,
      baseCommit,
      headCommit: null,
      readOld: (p) => (baseCommit ? readBaseFile(root, baseCommit, p) : Promise.resolve(null)),
      readNew: (p) => readFile(join(root, p), 'utf8').catch(() => null),
    },
  );
}

export async function getDiff(cwd: string, base: string | undefined): Promise<DiffResponse> {
  return (await loadLocal(cwd, base)).diff;
}

async function hasCommit(root: string, sha: string): Promise<boolean> {
  return git(root, ['cat-file', '-e', `${sha}^{commit}`]).then(
    () => true,
    () => false,
  );
}

/**
 * A pull request, read-only. Inside a clone of its repository, the PR's
 * commits are fetched (objects only: no checkout, no branch, no FETCH_HEAD)
 * and everything runs locally. Elsewhere, the diff and files come from the
 * GitHub API.
 */
export async function loadPr(ref: PrRef, cwd: string | null): Promise<Loaded> {
  const info = await fetchPr(ref);
  const pr = (mode: 'local' | 'api'): PullRequestInfo => ({
    number: info.number,
    title: info.title,
    url: info.url,
    author: info.author,
    state: info.state,
    draft: info.draft,
    baseRef: info.baseRef,
    headRef: info.headRef,
    headSha: info.headSha,
    repo: `${ref.owner}/${ref.repo}`,
    mode,
  });
  const base = `PR #${info.number}`;

  const root = cwd ? await repoRoot(cwd).catch(() => null) : null;
  const remote = root ? findRemote(parseRemotes(await remotesOf(root)), ref) : null;
  if (root && remote) {
    const fetch = (refspecs: string[]) =>
      // --refmap= stops git from also moving remote-tracking branches such as origin/main.
      git(root, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--refmap=', remote, ...refspecs]).catch(() => '');
    await fetch([`refs/pull/${info.number}/head`, `refs/heads/${info.baseRef}`]);
    if (!(await hasCommit(root, info.baseSha))) await fetch([info.baseSha]);
    if ((await hasCommit(root, info.headSha)) && (await hasCommit(root, info.baseSha))) {
      const mergeBase = (await git(root, ['merge-base', info.baseSha, info.headSha])).trim();
      const text = await git(root, ['diff', ...DIFF_FLAGS, mergeBase, info.headSha, '--']);
      return finish({ repoName: ref.repo, repoRoot: root, base, baseCommit: mergeBase, pr: pr('local') }, text, {
        root,
        baseCommit: mergeBase,
        headCommit: info.headSha,
        readOld: (p) => readBaseFile(root, mergeBase, p),
        readNew: (p) => readBaseFile(root, info.headSha, p),
      });
    }
    // Couldn't fetch (offline, no access through this remote): fall back to the API.
  }

  const [text, mergeBase] = await Promise.all([
    fetchPrDiff(ref),
    fetchMergeBase(ref, info.baseSha, info.headSha).catch(() => info.baseSha),
  ]);
  return finish(
    { repoName: ref.repo, repoRoot: `${ref.host}/${ref.owner}/${ref.repo}`, base, baseCommit: mergeBase, pr: pr('api') },
    text,
    {
      root: null,
      baseCommit: mergeBase,
      headCommit: info.headSha,
      readOld: (p) => fetchFile(ref, p, mergeBase),
      readNew: (p) => fetchFile(ref, p, info.headSha),
    },
  );
}

function remotesOf(root: string): Promise<string> {
  // Exit code 1 means no remotes at all.
  return git(root, ['config', '--get-regexp', '^remote\\..*\\.url$'], [0, 1]).catch(() => '');
}

/** The GitHub repository of a local clone, for `--pr 42`. */
export async function repoOfClone(cwd: string): Promise<RepoRef | null> {
  const root = await repoRoot(cwd);
  return currentRepo(parseRemotes(await remotesOf(root)));
}
