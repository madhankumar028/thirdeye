import { execFile } from 'node:child_process';

/**
 * Read-only access to GitHub pull requests through the GitHub CLI (`gh`),
 * which the user has already signed in to. thirdeye never writes to GitHub.
 */

export class GitHubError extends Error {}

export interface PrRef {
  host: string;
  owner: string;
  repo: string;
  number: number;
}

export interface RepoRef {
  host: string;
  owner: string;
  repo: string;
}

export interface PrInfo {
  number: number;
  title: string;
  url: string;
  author: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  baseRef: string;
  baseSha: string;
  headRef: string;
  headSha: string;
}

const NAME = '[A-Za-z0-9_.-]+';

/**
 * A pull request given as a URL ("https://github.com/o/r/pull/42/files"),
 * as "o/r#42", or as "42" / "#42" when `current` names the repository.
 */
export function parsePrRef(input: string, current?: RepoRef | null): PrRef | null {
  const s = input.trim();
  const url = new RegExp(`^https?://([^/\\s]+)/(${NAME})/(${NAME})/pull/(\\d+)(?:[/?#].*)?$`).exec(s);
  if (url) return { host: url[1]!.toLowerCase(), owner: url[2]!, repo: url[3]!, number: Number(url[4]) };
  const short = new RegExp(`^(${NAME})/(${NAME})#(\\d+)$`).exec(s);
  if (short) return { host: 'github.com', owner: short[1]!, repo: short[2]!, number: Number(short[3]) };
  const num = /^#?(\d+)$/.exec(s);
  if (num && current) return { ...current, number: Number(num[1]) };
  return null;
}

/** "git@github.com:o/r.git", "https://github.com/o/r", "ssh://git@host/o/r.git" → host/owner/repo. */
export function parseRemoteUrl(url: string): RepoRef | null {
  const m =
    new RegExp(`^(?:https?|ssh|git)://(?:[^@/]+@)?([^/:]+)(?::\\d+)?/(${NAME})/(${NAME}?)(?:\\.git)?/?$`).exec(url) ??
    new RegExp(`^(?:[^@/]+@)?([^/:]+):(${NAME})/(${NAME}?)(?:\\.git)?/?$`).exec(url);
  if (!m) return null;
  return { host: m[1]!.toLowerCase(), owner: m[2]!, repo: m[3]!.replace(/\.git$/, '') };
}

const sameRepo = (a: RepoRef, b: RepoRef) =>
  a.host === b.host && a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();

/**
 * Remotes of a local repository, from `git config --get-regexp '^remote\..*\.url$'`.
 * Configured URLs, not `git remote -v`, which shows URLs after insteadOf rewriting.
 */
export function parseRemotes(output: string): { name: string; repo: RepoRef }[] {
  const out: { name: string; repo: RepoRef }[] = [];
  for (const line of output.split('\n')) {
    const m = /^remote\.(.+)\.url\s+(\S+)$/.exec(line.trim());
    const repo = m ? parseRemoteUrl(m[2]!) : null;
    if (m && repo) out.push({ name: m[1]!, repo });
  }
  return out;
}

/** The remote pointing at `repo`, preferring "upstream" then "origin" when several do. */
export function findRemote(remotes: { name: string; repo: RepoRef }[], repo: RepoRef): string | null {
  const matching = remotes.filter((r) => sameRepo(r.repo, repo)).map((r) => r.name);
  return matching.find((n) => n === 'upstream') ?? matching.find((n) => n === 'origin') ?? matching[0] ?? null;
}

/** The GitHub repository a local clone belongs to: "upstream" (for forks), then "origin". */
export function currentRepo(remotes: { name: string; repo: RepoRef }[]): RepoRef | null {
  return (
    remotes.find((r) => r.name === 'upstream')?.repo ?? remotes.find((r) => r.name === 'origin')?.repo ?? remotes[0]?.repo ?? null
  );
}

// ─── gh ─────────────────────────────────────────────────────────────────────

/** `gh api` with the repo's host. THIRDEYE_GH overrides the binary (used by tests). */
export function ghApi(host: string, args: string[]): Promise<string> {
  const bin = process.env.THIRDEYE_GH || 'gh';
  const full = ['api', ...(host === 'github.com' ? [] : ['--hostname', host]), ...args];
  return new Promise((ok, fail) =>
    execFile(bin, full, { maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (!err) return ok(stdout);
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        fail(
          new GitHubError(
            'Reviewing a pull request needs the GitHub CLI. Install it from https://cli.github.com, then run `gh auth login`.',
          ),
        );
        return;
      }
      const text = `${stderr}\n${stdout}`;
      if (/gh auth login|not logged in|HTTP 401/i.test(text)) {
        fail(new GitHubError(`GitHub CLI isn't signed in to ${host}. Run \`gh auth login${host === 'github.com' ? '' : ` --hostname ${host}`}\`.`));
      } else if (/HTTP 404/.test(text)) {
        fail(new GitHubError('Not found on GitHub, or your account can\'t see it. Check the URL and `gh auth status`.'));
      } else if (/HTTP 406|too_large|diff is taking too long|maximum number of (lines|files)/i.test(text)) {
        fail(new GitHubError('GitHub won\'t send a diff this large. Run thirdeye inside a clone of the repository instead.'));
      } else {
        fail(new GitHubError(`GitHub request failed: ${text.trim().split('\n')[0]}`));
      }
    }),
  );
}

const repoPath = (r: RepoRef) => `repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}`;

/** merged_at wins: GitHub reports a merged pull request as closed. */
function prState(raw: { state: string; merged_at?: string | null }): PrInfo['state'] {
  if (raw.merged_at) return 'merged';
  return raw.state === 'closed' ? 'closed' : 'open';
}

export async function fetchPr(ref: PrRef): Promise<PrInfo> {
  const raw = JSON.parse(await ghApi(ref.host, [`${repoPath(ref)}/pulls/${ref.number}`])) as {
    number: number;
    title: string;
    html_url: string;
    user?: { login: string };
    state: string;
    merged_at?: string | null;
    draft?: boolean;
    base: { ref: string; sha: string };
    head: { ref: string; sha: string };
  };
  return {
    number: raw.number,
    title: raw.title,
    url: raw.html_url,
    author: raw.user?.login ?? '',
    state: prState(raw),
    draft: !!raw.draft,
    baseRef: raw.base.ref,
    baseSha: raw.base.sha,
    headRef: raw.head.ref,
    headSha: raw.head.sha,
  };
}

/** The pull request's diff, as GitHub shows it under "Files changed". */
export function fetchPrDiff(ref: PrRef): Promise<string> {
  return ghApi(ref.host, ['-H', 'Accept: application/vnd.github.diff', `${repoPath(ref)}/pulls/${ref.number}`]);
}

/** The commit GitHub diffs a pull request against. */
export async function fetchMergeBase(ref: PrRef, baseSha: string, headSha: string): Promise<string> {
  const out = await ghApi(ref.host, [`${repoPath(ref)}/compare/${baseSha}...${headSha}?per_page=1`, '--jq', '.merge_base_commit.sha']);
  return out.trim() || baseSha;
}

/** A file's content at a commit, or null if it isn't there (or is a directory). */
export async function fetchFile(ref: PrRef, path: string, sha: string): Promise<string | null> {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  try {
    return await ghApi(ref.host, ['-H', 'Accept: application/vnd.github.raw', `${repoPath(ref)}/contents/${encoded}?ref=${sha}`]);
  } catch {
    return null;
  }
}
