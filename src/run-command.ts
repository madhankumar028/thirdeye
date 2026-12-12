import { spawn } from 'node:child_process';

/**
 * Run a command the user chose (--build, --test) through their shell in a temporary copy of the repository.
 * Never called with anything but a command line the user typed; the server cannot be asked to run one.
 */

export interface RunResult {
  /** The exit code, or null when the command could not start or was killed. */
  code: number | null;
  timedOut: boolean;
  /** Combined output; when it is longer than `maxLog`, the end of it. */
  log: string;
}

export function runCommand(command: string, cwd: string, opts: { timeoutMs: number; maxLog: number }): Promise<RunResult> {
  return new Promise((done) => {
    // When thirdeye itself runs under `node --test`, this variable would make a nested `node --test` run nothing.
    const { NODE_TEST_CONTEXT: _inherited, ...parentEnv } = process.env;
    const child = spawn(command, {
      cwd,
      shell: true,
      env: { ...parentEnv, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1', NEXT_TELEMETRY_DISABLED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    let timedOut = false;
    const keep = (b: Buffer) => {
      log = (log + b.toString()).slice(-opts.maxLog);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, opts.timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      done({ code: null, timedOut: false, log: `${log}\n${e.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, timedOut, log });
    });
  });
}

/** Colour codes and other terminal escapes, which some tools print even when told not to. */
// eslint-disable-next-line no-control-regex -- matches the ESC character on purpose
export const stripAnsi = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

export const tailLines = (log: string, lines = 15): string => stripAnsi(log).trim().split(/\r?\n/).slice(-lines).join('\n');
