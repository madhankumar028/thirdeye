import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { importCosts } from './bundle.js';
import { compareBuilds } from './build-compare.js';
import { runChecks } from './checks.js';
import { getDiff, GitError, readBaseFile } from './git.js';
import type { BuildResult, ChecksResult, DiffResponse, ImportsResult } from './types.js';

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
  cwd: string;
  base?: string;
  uiDir: string;
  /** Run the project's TypeScript and ESLint on the change (default true). */
  checks?: boolean;
  /** Opt-in build comparison: the command to build the project, and where it writes. */
  build?: { command: string; outDir?: string };
}

/** Identifies a diff's content, so checks re-run only when the change does. */
function fingerprint(d: DiffResponse): string {
  const shape = d.files.map((f) => [f.oldPath, f.newPath, f.hunks]);
  return createHash('sha1').update(d.baseCommit).update(JSON.stringify(shape)).digest('hex');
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

export function createThirdeyeServer(opts: ServerOptions): Server {
  // Background results (checks, import costs, builds) are computed for the diff
  // the UI last loaded, and cached until that diff changes.
  let lastDiff: DiffResponse | null = null;
  const currentDiff = async () => lastDiff ?? (lastDiff = await getDiff(opts.cwd, opts.base));

  function job<T>(start: (diff: DiffResponse) => { pending: T; work: Promise<T>; fallback: (err: string) => T }) {
    let entry: { key: string; result: T } | null = null;
    return async (): Promise<T> => {
      const diff = await currentDiff();
      const key = fingerprint(diff);
      if (entry?.key === key) return entry.result;
      const { pending, work, fallback } = start(diff);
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

  const now = () => new Date().toISOString();

  const checksJob = job<ChecksResult>((diff) => {
    const startedAt = now();
    return {
      pending: { status: 'running', startedAt },
      work: runChecks(diff.repoRoot, diff.baseCommit || null, diff.files),
      fallback: (detail) => ({
        status: 'done',
        startedAt,
        finishedAt: now(),
        tools: (['typescript', 'eslint'] as const).map((tool) => ({
          tool,
          status: 'failed' as const,
          detail,
          durationMs: 0,
          newCount: 0,
        })),
        problems: [],
      }),
    };
  });

  const importsJob = job<ImportsResult>((diff) => {
    const startedAt = now();
    const root = diff.repoRoot;
    return {
      pending: { status: 'running', startedAt },
      work: importCosts(
        root,
        diff.files,
        (p) => (diff.baseCommit ? readBaseFile(root, diff.baseCommit, p) : Promise.resolve(null)),
        (p) => readFile(join(root, p), 'utf8').catch(() => null),
      ).then((imports) => ({ status: 'done' as const, startedAt, finishedAt: now(), imports })),
      fallback: (error) => ({ status: 'done', startedAt, finishedAt: now(), imports: [], error }),
    };
  });

  const buildJob = job<BuildResult>((diff) => {
    const startedAt = now();
    const { command, outDir } = opts.build!;
    return {
      pending: { status: 'running', startedAt, command },
      work: compareBuilds(diff.repoRoot, diff.baseCommit || null, command, outDir).then((build) => ({
        status: 'done' as const,
        startedAt,
        finishedAt: now(),
        build,
      })),
      fallback: (detail) => ({
        status: 'done',
        startedAt,
        finishedAt: now(),
        build: { status: 'failed', command, outDir: outDir ?? '', detail, durationMs: 0, totals: null, files: [] },
      }),
    };
  });

  const api: Record<string, () => Promise<unknown>> = {
    '/api/checks': () => (opts.checks === false ? Promise.resolve({ status: 'disabled' }) : checksJob()),
    '/api/imports': importsJob,
    '/api/build': () => (opts.build ? buildJob() : Promise.resolve({ status: 'disabled' })),
  };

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
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    if (url.pathname === '/api/diff') {
      getDiff(opts.cwd, opts.base).then(
        (diff) => {
          lastDiff = diff;
          sendJson(res, 200, diff);
        },
        (err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, err instanceof GitError ? 400 : 500, { error: message });
        },
      );
      return;
    }
    const handler = api[url.pathname];
    if (handler) {
      handler().then(
        (result) => sendJson(res, 200, result),
        (err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, err instanceof GitError ? 400 : 500, { error: message });
        },
      );
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    serveStatic(opts.uiDir, url.pathname, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
}
