#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { repoRoot, GitError } from './git.js';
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
      --host <h>    Interface to bind (default: 127.0.0.1). Use 0.0.0.0 to
                    open it from a phone on your network — this exposes your
                    diff to anyone who can reach that port.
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

  const cwd = await repoRoot(resolve(positionals[0] ?? '.'));
  const host = values.host ?? '127.0.0.1';
  const explicitPort = values.port !== undefined;
  let port = explicitPort ? Number(values.port) : 4317;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${values.port}`);
  }

  const server = createThirdeyeServer({ cwd, base: values.base, uiDir: join(here, 'ui') });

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
  const shownHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
  console.log(`thirdeye: reviewing ${cwd}`);
  console.log(`  diff:   ${values.base ? `merge-base with ${values.base} → working tree` : 'HEAD → working tree'}`);
  console.log(`  open:   http://${shownHost}:${actualPort}/`);
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    console.log(`  warning: listening on ${host}; anyone on your network can read this diff.`);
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
