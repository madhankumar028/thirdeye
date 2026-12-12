import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { loadPr, GitError } from './git.js';
import { currentRepo, findRemote, GitHubError, parsePrRef, parseRemotes, parseRemoteUrl } from './github.js';

test('parses pull request references', () => {
  const pr = (host: string, owner: string, repo: string, number: number) => ({ host, owner, repo, number });
  assert.deepEqual(parsePrRef('https://github.com/acme/shop/pull/42'), pr('github.com', 'acme', 'shop', 42));
  assert.deepEqual(parsePrRef('https://github.com/acme/shop/pull/42/files?w=1'), pr('github.com', 'acme', 'shop', 42));
  assert.deepEqual(parsePrRef('https://GHE.example.com/acme/shop.js/pull/7#discussion'), pr('ghe.example.com', 'acme', 'shop.js', 7));
  assert.deepEqual(parsePrRef('acme/shop#9'), pr('github.com', 'acme', 'shop', 9));
  assert.equal(parsePrRef('42'), null, 'a bare number needs a repository');
  assert.deepEqual(parsePrRef('#42', { host: 'github.com', owner: 'a', repo: 'b' }), pr('github.com', 'a', 'b', 42));
  for (const s of ['./src', 'main', 'https://github.com/acme/shop', 'https://github.com/acme/shop/issues/3']) {
    assert.equal(parsePrRef(s), null, s);
  }
});

test('parses remotes and picks the one for the repository', () => {
  assert.deepEqual(parseRemoteUrl('git@github.com:acme/shop.git'), { host: 'github.com', owner: 'acme', repo: 'shop' });
  assert.deepEqual(parseRemoteUrl('https://github.com/acme/shop'), { host: 'github.com', owner: 'acme', repo: 'shop' });
  assert.deepEqual(parseRemoteUrl('ssh://git@github.com:22/acme/shop.git'), { host: 'github.com', owner: 'acme', repo: 'shop' });
  assert.deepEqual(parseRemoteUrl('https://user@ghe.corp/acme/my.repo.git'), { host: 'ghe.corp', owner: 'acme', repo: 'my.repo' });
  assert.equal(parseRemoteUrl('/srv/git/shop.git'), null);

  const remotes = parseRemotes(
    ['remote.origin.url git@github.com:me/shop.git', 'remote.upstream.url https://github.com/acme/shop.git', 'remote.local.url /srv/x.git'].join('\n'),
  );
  assert.deepEqual(
    remotes.map((r) => r.name),
    ['origin', 'upstream'],
  );
  assert.equal(findRemote(remotes, { host: 'github.com', owner: 'ACME', repo: 'Shop' }), 'upstream');
  assert.equal(findRemote(remotes, { host: 'github.com', owner: 'me', repo: 'shop' }), 'origin');
  assert.equal(findRemote(remotes, { host: 'github.com', owner: 'other', repo: 'shop' }), null);
  assert.deepEqual(currentRepo(remotes), { host: 'github.com', owner: 'acme', repo: 'shop' });
});

// ─── A stand-in for GitHub: a bare repo with a PR ref, and a fake `gh` ────────

/** Answers the read-only `gh api` calls thirdeye makes, from a bare repository. Logs every call. */
const FAKE_GH = `#!/usr/bin/env node
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const repo = process.env.FAKE_GH_REPO;
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + '\\n');
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' });
const fail = (msg) => { process.stderr.write(msg + '\\n'); process.exit(1); };
let accept = '', jq = '', path = '';
for (let i = 1; i < args.length; i++) {
  if (args[i] === '-H') accept = args[++i];
  else if (args[i] === '--jq') jq = args[++i];
  else if (args[i] === '--hostname') i++;
  else if (args[i].startsWith('-')) fail('fake gh: unexpected flag ' + args[i]);
  else path = args[i];
}
if (args[0] !== 'api') fail('fake gh: only api');
const prs = JSON.parse(process.env.FAKE_GH_PRS);
let m;
if ((m = /^repos\\/acme\\/shop\\/pulls\\/(\\d+)$/.exec(path))) {
  const pr = prs[m[1]];
  if (!pr) fail('gh: Not Found (HTTP 404)');
  const head = git('rev-parse', 'refs/pull/' + m[1] + '/head').trim();
  const base = git('rev-parse', 'refs/heads/' + pr.baseRef).trim();
  if (accept.includes('diff')) {
    const mb = git('merge-base', base, head).trim();
    process.stdout.write(git('diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '--find-renames', mb, head));
  } else {
    process.stdout.write(JSON.stringify({ number: Number(m[1]), title: pr.title, html_url: 'https://github.com/acme/shop/pull/' + m[1],
      user: { login: 'agent-bot' }, state: 'open', draft: false, merged_at: null,
      base: { ref: pr.baseRef, sha: base }, head: { ref: pr.headRef, sha: head } }));
  }
} else if ((m = /^repos\\/acme\\/shop\\/compare\\/(\\w+)\\.\\.\\.(\\w+)/.exec(path))) {
  const mb = git('merge-base', m[1], m[2]).trim();
  process.stdout.write(jq === '.merge_base_commit.sha' ? mb + '\\n' : JSON.stringify({ merge_base_commit: { sha: mb } }));
} else if ((m = /^repos\\/acme\\/shop\\/contents\\/(.+)\\?ref=(\\w+)$/.exec(path))) {
  const file = m[1].split('/').map(decodeURIComponent).join('/');
  try { process.stdout.write(execFileSync('git', ['show', m[2] + ':' + file], { cwd: repo })); }
  catch { fail('gh: Not Found (HTTP 404)'); }
} else fail('gh: Not Found (HTTP 404)');
`;

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function write(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function setup() {
  // realpath: on macOS tmpdir() is under /var, a symlink to /private/var, and git reports the real path.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'thirdeye-pr-')));
  const remote = join(dir, 'remote.git');
  const author = join(dir, 'author');
  const clone = join(dir, 'clone');
  sh(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  sh(dir, 'init', '-q', '-b', 'main', author);
  sh(author, 'config', 'user.email', 'a@example.com');
  sh(author, 'config', 'user.name', 'A');
  write(join(author, 'src/Button.tsx'), `export function Button({ label }: { label: string }) {\n  return <button className="p-2">{label}</button>;\n}\n`);
  write(join(author, 'README.md'), '# shop\n');
  sh(author, 'add', '-A');
  sh(author, 'commit', '-qm', 'base');
  sh(author, 'push', '-q', remote, 'main');

  // The user's clone, made before the PR exists. Its remote is the GitHub URL, routed to the bare repo.
  sh(dir, 'clone', '-q', remote, clone);
  sh(clone, 'remote', 'set-url', 'origin', 'https://github.com/acme/shop.git');
  sh(clone, 'config', `url.${remote}.insteadOf`, 'https://github.com/acme/shop.git');
  write(join(clone, 'notes.txt'), 'my uncommitted work\n');

  // The agent's PR: a new prop and class change, plus a risky line. Main moves on meanwhile.
  sh(author, 'checkout', '-qb', 'agent/variant');
  write(
    join(author, 'src/Button.tsx'),
    `export function Button({ label, html }: { label: string; html: string }) {\n  return <button className="p-4" dangerouslySetInnerHTML={{ __html: html }} />;\n}\n`,
  );
  sh(author, 'commit', '-qam', 'variant');
  sh(author, 'push', '-q', remote, 'HEAD:refs/pull/7/head');
  sh(author, 'checkout', '-q', 'main');
  write(join(author, 'CHANGELOG.md'), 'later on main\n');
  sh(author, 'add', '-A');
  sh(author, 'commit', '-qm', 'main moves on');
  sh(author, 'push', '-q', remote, 'main');

  const gh = join(dir, 'gh');
  writeFileSync(gh, FAKE_GH);
  chmodSync(gh, 0o755);
  const log = join(dir, 'gh.log');
  process.env.THIRDEYE_GH = gh;
  process.env.FAKE_GH_REPO = remote;
  process.env.FAKE_GH_LOG = log;
  process.env.FAKE_GH_PRS = JSON.stringify({ 7: { title: 'Add HTML label variant', baseRef: 'main', headRef: 'agent/variant' } });
  return { dir, clone, log, ref: { host: 'github.com', owner: 'acme', repo: 'shop', number: 7 } };
}

function checkPrDiff(diff: Awaited<ReturnType<typeof loadPr>>['diff']) {
  // Only the PR's change: main's later CHANGELOG commit is not part of it.
  assert.deepEqual(
    diff.files.map((f) => f.path),
    ['src/Button.tsx'],
  );
  const f = diff.files[0]!;
  assert.deepEqual(f.frontend?.components[0]?.propsAdded, ['html']);
  assert.ok(f.frontend?.classChanges.some((c) => c.replaced.some((r) => r.from === 'p-2' && r.to === 'p-4')));
  assert.ok(f.security?.some((s) => s.rule === 'dangerously-set-inner-html'));
  assert.equal(diff.pr?.number, 7);
  assert.equal(diff.pr?.title, 'Add HTML label variant');
  assert.equal(diff.base, 'PR #7');
}

test('reviews a PR inside a clone: fetches objects only and leaves the clone as it was', async () => {
  const { dir, clone, log, ref } = setup();
  try {
    const before = {
      head: sh(clone, 'rev-parse', 'HEAD'),
      refs: sh(clone, 'for-each-ref'),
      status: sh(clone, 'status', '--porcelain'),
    };
    const { diff, source } = await loadPr(ref, clone);
    checkPrDiff(diff);
    assert.equal(diff.pr?.mode, 'local');
    assert.equal(source.root, clone);
    assert.ok(source.headCommit);
    assert.match((await source.readNew('src/Button.tsx')) ?? '', /dangerouslySetInnerHTML/);

    assert.equal(sh(clone, 'rev-parse', 'HEAD'), before.head, 'HEAD unchanged');
    assert.equal(sh(clone, 'for-each-ref'), before.refs, 'no branches or refs created');
    assert.equal(sh(clone, 'status', '--porcelain'), before.status, 'working tree untouched');
    assert.ok(!existsSync(join(clone, '.git', 'FETCH_HEAD')), 'FETCH_HEAD not written');
    // Only GET requests went to GitHub.
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    assert.ok(calls.every((c) => c[0] === 'api' && !c.includes('-X') && !c.includes('--method') && !c.includes('-f')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reviews a PR without a clone through the GitHub API', async () => {
  const { dir, ref } = setup();
  try {
    const { diff, source } = await loadPr(ref, null);
    checkPrDiff(diff);
    assert.equal(diff.pr?.mode, 'api');
    assert.equal(source.root, null);
    assert.equal(diff.repoRoot, 'github.com/acme/shop');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('falls back to the API from a folder that is not a clone of the repo', async () => {
  const { dir, ref } = setup();
  const other = join(dir, 'other');
  sh(dir, 'init', '-q', other);
  try {
    const { diff } = await loadPr(ref, other);
    assert.equal(diff.pr?.mode, 'api');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('explains a missing GitHub CLI and an unknown PR', async () => {
  const { dir, ref } = setup();
  try {
    await assert.rejects(loadPr({ ...ref, number: 999 }, null), (e: unknown) => e instanceof GitHubError && /Not found/.test(e.message));
    process.env.THIRDEYE_GH = join(dir, 'no-such-gh');
    await assert.rejects(loadPr(ref, null), (e: unknown) => e instanceof GitHubError && /needs the GitHub CLI/.test(e.message));
    assert.ok(!(GitError.prototype instanceof GitHubError));
  } finally {
    delete process.env.THIRDEYE_GH;
    rmSync(dir, { recursive: true, force: true });
  }
});
