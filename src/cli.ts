#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { repoRoot, GitError } from './git.js';
import { externalIPv4, tailscaleAddress } from './network.js';
import { createThirdeyeServer } from './server.js';

const here = dirname(fileURLToPath(import.meta.url));

const HELP = `thirdeye — review a git diff in your browser

Usage:
  thirdeye [options] [path]

Arguments:
  path              Repository to review (default: current directory)

Options:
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
      'no-checks': { type: 'boolean' },
      build: { type: 'string' },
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
  if (positionals.length > 1) throw new Error('Expected at most one path argument.');

  if (values['build-dir'] && !values.build) throw new Error('--build-dir needs --build "<command>".');
  const cwd = await repoRoot(resolve(positionals[0] ?? '.'));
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
    base: values.base,
    uiDir: join(here, 'ui'),
    checks: !values['no-checks'],
    build: values.build ? { command: values.build, outDir: values['build-dir'] } : undefined,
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
  console.log(`thirdeye: reviewing ${cwd}`);
  console.log(`  diff:   ${values.base ? `merge-base with ${values.base} → working tree` : 'HEAD → working tree'}`);
  if (values.build) console.log(`  build:  "${values.build}" on base and change (in temporary copies)`);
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
  const msg = err instanceof GitError || err instanceof Error ? err.message : String(err);
  console.error(`thirdeye: ${msg}`);
  process.exit(1);
});
