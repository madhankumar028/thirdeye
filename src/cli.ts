#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { repoRoot, repoOfClone, GitError } from './git.js';
import { fetchPr, GitHubError, parsePrRef, type PrRef } from './github.js';
import { externalIPv4, tailscaleAddress } from './network.js';
import { createThirdeyeServer } from './server.js';

const here = dirname(fileURLToPath(import.meta.url));

const HELP = `thirdeye — review a git diff in your browser

Usage:
  thirdeye [options] [path]
  thirdeye [options] <pull request>

Arguments:
  path              Repository to review (default: current directory)
  pull request      A GitHub pull request to review, read-only:
                    https://github.com/owner/repo/pull/42 or owner/repo#42.
                    Run it inside a clone of that repo to also get bundle size
                    and --build; anywhere else it reads the PR through the
                    GitHub API. Needs the GitHub CLI (gh), signed in.

Options:
      --pr <n>      Review pull request <n> of this clone's GitHub repo.
  -b, --base <ref>  Diff against the merge-base with <ref> (e.g. main),
                    including uncommitted changes. Default: working tree vs HEAD.
  -p, --port <n>    Port to listen on (default: 4317, next free port if taken)
      --host <h>    Interface to bind (default: 127.0.0.1).
                    "tailscale": bind to this machine's Tailscale address, to
                    review from your phone over your tailnet only.
                    "0.0.0.0": every interface — anyone who can reach the
                    port can read your diff.
      --build <cmd> Also build the project on the base and on the change, in
                    temporary copies, and compare output sizes. Runs <cmd>
                    (e.g. "npm run build") through your shell; off by default.
      --build-dir <dir>
                    Where the build writes (default: first of .next/static,
                    dist, build, out).
      --test <cmd>  Also run the project's tests on the base and on the change,
                    in temporary copies, and show the tests that fail now but
                    did not before. Runs <cmd> (e.g. "npm test") through your
                    shell; off by default. A passing run only means the tests
                    you have still pass.
      --no-checks   Don't run the project's TypeScript and ESLint. By default
                    thirdeye runs them (from node_modules, never downloaded) on
                    the base and the working tree, and shows only new problems.
  -v, --version     Print version
  -h, --help        Show this help
`;

function version(): string {
  const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as {
    version: string;
  };
  return pkg.version;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      base: { type: 'string', short: 'b' },
      port: { type: 'string', short: 'p' },
      host: { type: 'string' },
      pr: { type: 'string' },
      'no-checks': { type: 'boolean' },
      build: { type: 'string' },
      test: { type: 'string' },
      'build-dir': { type: 'string' },
      version: { type: 'boolean', short: 'v' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  if (values.version) {
    process.stdout.write(`${version()}\n`);
    return;
  }
  if (positionals.length > 1) throw new Error('Expected at most one path or pull request.');
  if (values['build-dir'] && !values.build) throw new Error('--build-dir needs --build "<command>".');

  // A pull request: as the argument (URL or owner/repo#n), or --pr with a URL or a number in this clone's repo.
  const arg = positionals[0];
  let pr: PrRef | null = arg ? parsePrRef(arg) : null;
  if (values.pr !== undefined) {
    if (pr) throw new Error('Give the pull request once: as the argument or with --pr.');
    pr = parsePrRef(values.pr) ?? parsePrRef(values.pr, await repoOfClone(resolve(arg ?? '.')).catch(() => null));
    if (!pr) {
      throw new Error(`Can't tell which pull request "${values.pr}" is. Use a URL, owner/repo#n, or a number inside a clone.`);
    }
  }
  if (pr && values.base) throw new Error("--base doesn't apply to a pull request: its own base branch is used.");

  // For a PR, the path (default: here) is only where to look for a local clone; it may be any folder.
  const cwd = pr
    ? await repoRoot(resolve(values.pr !== undefined && arg ? arg : '.')).catch(() => null)
    : await repoRoot(resolve(arg ?? '.'));
  const prInfo = pr ? await fetchPr(pr) : null;
  let host = values.host ?? '127.0.0.1';
  const viaTailscale = host === 'tailscale';
  if (viaTailscale) {
    const ts = tailscaleAddress();
    if (!ts) throw new Error('No Tailscale address found. Is Tailscale running and connected?');
    host = ts;
  }
  const explicitPort = values.port !== undefined;
  let port = explicitPort ? Number(values.port) : 4317;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${values.port}`);
  }

  const server = createThirdeyeServer({
    cwd,
    pr: pr ?? undefined,
    base: values.base,
    uiDir: join(here, 'ui'),
    checks: !values['no-checks'],
    build: values.build ? { command: values.build, outDir: values['build-dir'] } : undefined,
    test: values.test ? { command: values.test } : undefined,
  });

  // Try successive ports when the default is busy; an explicit --port must be free.
  for (let attempt = 0; ; attempt++) {
    try {
      await new Promise<void>((ok, fail) => {
        server.once('error', fail);
        server.listen(port, host, () => {
          server.off('error', fail);
          ok();
        });
      });
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE' && !explicitPort && attempt < 20) {
        port++;
        continue;
      }
      throw err;
    }
  }

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const everywhere = host === '0.0.0.0' || host === '::';
  if (pr && prInfo) {
    console.log(`thirdeye: reviewing ${pr.owner}/${pr.repo}#${prInfo.number} "${prInfo.title}" (read-only)`);
    console.log(`  diff:   ${prInfo.baseRef} ← ${prInfo.headRef} by ${prInfo.author || 'unknown'}`);
    console.log(
      cwd
        ? `  code:   fetched into ${cwd} if it is a clone of this repo (no checkout), else read from GitHub`
        : '  code:   read from GitHub. Run inside a clone of the repo for bundle size and --build.',
    );
  } else {
    console.log(`thirdeye: reviewing ${cwd}`);
    console.log(`  diff:   ${values.base ? `merge-base with ${values.base} → working tree` : 'HEAD → working tree'}`);
  }
  if (values.build) console.log(`  build:  "${values.build}" on base and change (in temporary copies)`);
  if (values.test) console.log(`  tests:  "${values.test}" on base and change (in temporary copies)`);
  console.log(`  open:   http://${everywhere ? 'localhost' : host}:${actualPort}/`);
  if (viaTailscale) {
    console.log('  Tailscale only: open that URL on any device in your tailnet.');
  } else if (everywhere) {
    for (const a of externalIPv4()) {
      console.log(`          http://${a.address}:${actualPort}/  (${a.tailscale ? 'Tailscale' : a.iface})`);
    }
    console.log('  warning: listening on every interface; anyone who can reach this port can read the diff.');
    console.log('           Prefer --host tailscale to review from your phone.');
  } else if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    console.log(`  warning: listening on ${host}; anyone who can reach it can read this diff.`);
  }
  console.log('Press Ctrl+C to stop.');

  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err: unknown) => {
  const msg = err instanceof GitError || err instanceof GitHubError || err instanceof Error ? err.message : String(err);
  console.error(`thirdeye: ${msg}`);
  process.exit(1);
});
