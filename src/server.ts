import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { importCosts } from './bundle.js';
import { compareBuilds } from './build-compare.js';
import { compareTests } from './test-compare.js';
import { runChecks } from './checks.js';
import { GitError, loadLocal, loadPr, localFingerprint, type DiffSource, type Loaded } from './git.js';
import { HandoffError, MAX_REVIEW_BYTES, writeReview } from './handoff.js';
import { loadNotes } from './notes.js';
import { sinceCheckpoint, takeCheckpoint, type Checkpoint } from './since.js';
import { GitHubError, type PrRef } from './github.js';
import type { BuildResult, CheckpointResponse, ChecksResult, DiffResponse, ImportCost, ImportsResult, SinceResponse, TestsResult } from './types.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

// Suffixes under which this machine's own hostname is reachable on a LAN or tailnet.
const LOCAL_SUFFIXES = ['.local', '.lan', '.home.arpa', '.ts.net'];

/**
 * DNS rebinding guard. A malicious site can point its own domain at
 * 127.0.0.1 and then read this server as "same origin", so only accept Host
 * headers that name this machine: localhost, an IP address (an attacker's
 * page cannot send a bare IP as its own origin), or this machine's hostname,
 * optionally under a local or Tailscale MagicDNS suffix.
 */
export function isAllowedHost(header: string | undefined, machine: string = hostname()): boolean {
  if (!header) return false;
  let name = header.trim().toLowerCase();
  if (name.startsWith('[')) name = name.slice(1, name.indexOf(']')); // [::1]:4317
  else name = name.replace(/:\d+$/, '');
  name = name.replace(/\.$/, ''); // trailing dot in FQDNs
  if (!name) return false;
  if (isIP(name)) return true;
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  const me = machine.toLowerCase().split('.')[0];
  if (!me) return false;
  if (name === me) return true;
  return name.startsWith(`${me}.`) && LOCAL_SUFFIXES.some((s) => name.endsWith(s));
}

export interface ServerOptions {
  /** The repository to review, or for a pull request, where to look for a local clone (may be null). */
  cwd: string | null;
  base?: string;
  /** Review this GitHub pull request instead of the working tree. */
  pr?: PrRef;
  uiDir: string;
  /** Run the project's TypeScript and ESLint on the change (default true). */
  checks?: boolean;
  /** Opt-in build comparison: the command to build the project, and where it writes. */
  build?: { command: string; outDir?: string };
  /** Opt-in test comparison: the command that runs the project's tests. */
  test?: { command: string };
}

/** Identifies a diff's content, so checks re-run only when the change does. */
function fingerprint(d: DiffResponse): string {
  const shape = d.files.map((f) => [f.oldPath, f.newPath, f.hunks]);
  return createHash('sha1').update(d.baseCommit).update(JSON.stringify(shape)).digest('hex');
}

/** The request body as text, or null once it is larger than `limit` bytes. */
function readBody(req: IncomingMessage, limit: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        // Stop keeping the data and let the rest drain, so the 413 can still be sent.
        chunks.length = 0;
        req.removeAllListeners('data');
        req.resume();
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(data);
}

async function serveStatic(uiDir: string, urlPath: string, res: ServerResponse): Promise<void> {
  let rel: string;
  try {
    rel = decodeURIComponent(urlPath);
  } catch {
    res.writeHead(400).end('Bad request');
    return;
  }
  const root = normalize(uiDir + sep);
  let file = normalize(join(root, rel));
  if (!file.startsWith(root)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  let info = await stat(file).catch(() => null);
  if (!info || info.isDirectory()) {
    // Single-page app: unknown paths fall back to index.html.
    file = join(root, 'index.html');
    info = await stat(file).catch(() => null);
    if (!info) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('UI not built. Run `npm run build` first.');
      return;
    }
  }
  const isAsset = file.includes(`${sep}assets${sep}`);
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'content-length': info.size,
    'cache-control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(res);
}

type ErrorKind = new (...args: never[]) => Error;
const GIT_ERRORS: ErrorKind[] = [GitError, GitHubError];

/** Send an error as JSON: 400 for the expected kinds (a bad repository state, a bad request), 500 for anything else. */
function sendFailure(res: ServerResponse, err: unknown, expected: ErrorKind[]): void {
  const status = expected.some((kind) => err instanceof kind) ? 400 : 500;
  sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
}

const now = () => new Date().toISOString();

/** For a pull request read through the API there are no files on disk and no packages. */
const needsClone = (diff: DiffResponse, what: string) =>
  `${what} needs the code and its installed packages: run thirdeye inside a clone of ${diff.pr?.repo ?? 'the repository'}.`;

/**
 * Background results (checks, import costs, builds) are computed for the diff the UI last loaded,
 * and cached until that diff changes.
 */
function createJobs(opts: ServerOptions, current: () => Promise<Loaded>) {
  function job<T>(
    start: (diff: DiffResponse, source: DiffSource) => { pending: T; work: Promise<T>; fallback: (err: string) => T },
  ) {
    let entry: { key: string; result: T } | null = null;
    return async (): Promise<T> => {
      const { diff, source } = await current();
      const key = fingerprint(diff);
      if (entry?.key === key) return entry.result;
      const { pending, work, fallback } = start(diff, source);
      const mine = { key, result: pending };
      entry = mine;
      work.then(
        (r) => {
          mine.result = r;
        },
        (err: unknown) => {
          mine.result = fallback(err instanceof Error ? err.message : String(err));
        },
      );
      return mine.result;
    };
  }

  const checks = job<ChecksResult>((diff, source) => {
    const startedAt = now();
    const failed = (detail: string, status: 'failed' | 'skipped' = 'failed'): ChecksResult => ({
      status: 'done',
      startedAt,
      finishedAt: now(),
      tools: (['typescript', 'eslint'] as const).map((tool) => ({ tool, status, detail, durationMs: 0, newCount: 0 })),
      problems: [],
    });
    return {
      pending: { status: 'running', startedAt },
      work: source.root
        ? runChecks(source.root, source.baseCommit, diff.files, source.headCommit)
        : Promise.resolve(failed(needsClone(diff, 'Checking types and lint'), 'skipped')),
      fallback: (detail) => failed(detail),
    };
  });

  const imports = job<ImportsResult>((diff, source) => {
    const startedAt = now();
    const done = (found: ImportCost[], error?: string): ImportsResult => ({
      status: 'done',
      startedAt,
      finishedAt: now(),
      imports: found,
      ...(error ? { error } : {}),
    });
    return {
      pending: { status: 'running', startedAt },
      work: source.root
        ? importCosts(source.root, diff.files, source.readOld, source.readNew, source.headCommit).then((i) => done(i))
        : Promise.resolve(done([], needsClone(diff, 'Measuring bundle size'))),
      fallback: (error) => done([], error),
    };
  });

  const build = job<BuildResult>((diff, source) => {
    const startedAt = now();
    const { command, outDir } = opts.build!;
    const failed = (detail: string): BuildResult => ({
      status: 'done',
      startedAt,
      finishedAt: now(),
      build: { status: 'failed', command, outDir: outDir ?? '', detail, durationMs: 0, totals: null, files: [] },
    });
    return {
      pending: { status: 'running', startedAt, command },
      work: source.root
        ? compareBuilds(source.root, source.baseCommit, command, outDir, source.headCommit).then((result) => ({
            status: 'done' as const,
            startedAt,
            finishedAt: now(),
            build: result,
          }))
        : Promise.resolve(failed(needsClone(diff, 'Comparing builds'))),
      fallback: failed,
    };
  });

  const tests = job<TestsResult>((diff, source) => {
    const startedAt = now();
    const { command } = opts.test!;
    const failed = (detail: string): TestsResult => ({
      status: 'done',
      startedAt,
      finishedAt: now(),
      tests: { status: 'failed', command, detail, durationMs: 0, verdict: null, base: null, change: null, newlyFailing: [], flaky: [], fixed: [], details: {}, log: '' },
    });
    return {
      pending: { status: 'running', startedAt, command },
      work: source.root
        ? compareTests(source.root, source.baseCommit, command, source.headCommit).then((result) => ({
            status: 'done' as const,
            startedAt,
            finishedAt: now(),
            tests: result,
          }))
        : Promise.resolve(failed(needsClone(diff, 'Running the tests'))),
      fallback: failed,
    };
  });

  return { checks, imports, build, tests };
}

/** What the server remembers about the review: the diff the UI last loaded, background results, and the checkpoint. */
function createReviewState(opts: ServerOptions) {
  const load = (): Promise<Loaded> =>
    opts.pr ? loadPr(opts.pr, opts.cwd) : loadLocal(opts.cwd ?? process.cwd(), opts.base);
  let last: Loaded | null = null;
  const current = async () => last ?? (last = await load());
  const jobs = createJobs(opts, current);

  // The last "mark reviewed" snapshot, and the comparison with it for the diff on screen.
  let checkpoint: Checkpoint | null = null;
  let sinceCache: { key: string; result: SinceResponse } | null = null;
  const since = async (): Promise<SinceResponse> => {
    if (!checkpoint) return { status: 'none' };
    const { diff, source } = await current();
    const key = `${checkpoint.id}:${fingerprint(diff)}`;
    if (sinceCache?.key === key) return sinceCache.result;
    const result = await sinceCheckpoint(checkpoint, diff, source);
    sinceCache = { key, result };
    return result;
  };
  /** Snapshot the code, unless it changed since the UI last loaded it: the comments would not line up. */
  const markReviewed = async (): Promise<CheckpointResponse> => {
    const fresh = await load();
    if (last && fingerprint(last.diff) !== fingerprint(fresh.diff)) return { stale: true };
    checkpoint = await takeCheckpoint(fresh.diff, fresh.source);
    sinceCache = null;
    last = fresh;
    return { stale: false, id: checkpoint.id, takenAt: checkpoint.takenAt, files: checkpoint.files.size };
  };

  const api: Record<string, () => Promise<unknown>> = {
    '/api/since': since,
    // Has the code changed since the UI loaded it? Local reviews only; a pull request does not move under you.
    '/api/fingerprint': async () => ({ fingerprint: opts.pr ? null : await localFingerprint(opts.cwd ?? process.cwd(), opts.base) }),
    // Change notes belong to the working tree; a pull request has none.
    '/api/notes': async () => {
      const { diff, source } = await current();
      return loadNotes(source.root, source.headCommit === null && !diff.pr, diff.files.map((f) => f.path));
    },
    '/api/checks': () => (opts.checks === false ? Promise.resolve({ status: 'disabled' }) : jobs.checks()),
    '/api/imports': jobs.imports,
    '/api/build': () => (opts.build ? jobs.build() : Promise.resolve({ status: 'disabled' })),
    '/api/tests': () => (opts.test ? jobs.tests() : Promise.resolve({ status: 'disabled' })),
  };

  return {
    load,
    current,
    /** The diff the UI has just loaded; background results and checkpoints are matched against it. */
    remember: (loaded: Loaded) => {
      last = loaded;
    },
    markReviewed,
    api,
  };
}
type ReviewState = ReturnType<typeof createReviewState>;

/** The custom header makes a cross-site page ask permission first (a preflight we never grant). */
function hasThirdeyeHeader(req: IncomingMessage, res: ServerResponse): boolean {
  if (req.headers['x-thirdeye'] === '1') return true;
  sendJson(res, 403, { error: 'Missing X-Thirdeye header' });
  return false;
}

function handleCheckpoint(req: IncomingMessage, res: ServerResponse, state: ReviewState): void {
  if (!hasThirdeyeHeader(req, res)) return;
  state.markReviewed().then(
    (result) => sendJson(res, 200, result),
    (err: unknown) => sendFailure(res, err, GIT_ERRORS),
  );
}

function handleReview(req: IncomingMessage, res: ServerResponse, state: ReviewState): void {
  if (!hasThirdeyeHeader(req, res)) return;
  (async () => {
    const { diff, source } = await state.current();
    // Only a review of the working tree has an agent session to hand back to.
    if (!source.root || source.headCommit !== null || diff.pr) {
      sendJson(res, 400, { error: 'Send to agent works for reviews of your own working tree, not pull requests.' });
      return;
    }
    const body = await readBody(req, MAX_REVIEW_BYTES + 4096);
    if (body === null) {
      sendJson(res, 413, { error: 'The review is larger than 512 KB.' });
      return;
    }
    let prompt: unknown;
    try {
      prompt = (JSON.parse(body) as { prompt?: unknown }).prompt;
    } catch {
      sendJson(res, 400, { error: 'Expected JSON with a "prompt" field.' });
      return;
    }
    const { path, bytes } = await writeReview(source.root, prompt);
    sendJson(res, 200, { path, bytes });
  })().catch((err: unknown) => sendFailure(res, err, [HandoffError, GitError]));
}

function handleGet(pathname: string, res: ServerResponse, state: ReviewState, uiDir: string): void {
  if (pathname === '/api/diff') {
    state.load().then(
      (loaded) => {
        state.remember(loaded);
        sendJson(res, 200, loaded.diff);
      },
      (err: unknown) => sendFailure(res, err, GIT_ERRORS),
    );
    return;
  }
  const handler = state.api[pathname];
  if (handler) {
    handler().then(
      (result) => sendJson(res, 200, result),
      (err: unknown) => sendFailure(res, err, GIT_ERRORS),
    );
    return;
  }
  if (pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }
  serveStatic(uiDir, pathname, res).catch(() => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
}

export function createThirdeyeServer(opts: ServerOptions): Server {
  const state = createReviewState(opts);
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    if (!isAllowedHost(req.headers.host)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(
        'thirdeye: refused a request for an unrecognised host name (DNS rebinding protection).\n' +
          'Open thirdeye via localhost, its IP address, or this machine\'s name.\n',
      );
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/api/checkpoint') return handleCheckpoint(req, res, state);
    if (req.method === 'POST' && url.pathname === '/api/review') return handleReview(req, res, state);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    handleGet(url.pathname, res, state, opts.uiDir);
  });
}
