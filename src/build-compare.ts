import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { BaseTree, WorkTree } from './trees.js';
import type { BuildCompare, BuildFile, Size } from './types.js';

/**
 * Opt-in (`--build "<command>"`): run the project's own build on a copy of
 * the base and on a copy of the working tree, and compare the output. Never
 * builds inside the user's checkout. This runs project code (the build
 * scripts), which is why it is off unless the user asks for it.
 */

const BUILD_TIMEOUT_MS = 15 * 60_000;
const OUT_CANDIDATES = ['.next/static', 'dist', 'build', 'out'];
const ASSET = /\.(m?js|cjs|css)$/i;

/**
 * Stable name for a hashed output file, so builds can be compared:
 * "assets/index-BmcHdVYs.js" → "assets/index.js", "chunks/main-1a2b3c4d5e.js" →
 * "chunks/main.js", and pure-id chunks "chunks/123-ab12cd34.js" → "chunks/[id].js".
 * The first part of a name is never treated as a hash.
 */
export function stableName(path: string): string {
  const slash = path.lastIndexOf('/');
  const dir = path.slice(0, slash + 1);
  const file = path.slice(slash + 1);
  const m = /^(.*?)((?:\.[a-z]+)+)$/i.exec(file);
  const ext = m?.[2]?.match(/\.(m?js|cjs|css)$/i)?.[0] ?? '';
  let stem = ext ? file.slice(0, -ext.length) : file;
  // Hashes may contain "-" or "_" themselves (Vite: "Cd7IB-Zc"), so try suffixes
  // from the right: the first one of 6+ characters that looks like a hash goes.
  const isHash = (seg: string) =>
    seg.length >= 6 &&
    seg.length <= 32 &&
    /^[A-Za-z0-9_-]+$/.test(seg) &&
    (/\d/.test(seg) || (/[a-z]/.test(seg) && /[A-Z]/.test(seg)));
  for (let i = stem.length - 1; i > 0; i--) {
    if (stem[i] !== '-' && stem[i] !== '.') continue;
    const suffix = stem.slice(i + 1);
    if (suffix.length < 6) continue;
    if (isHash(suffix)) stem = stem.slice(0, i);
    break;
  }
  if (/^\d+$/.test(stem)) stem = '[id]';
  return `${dir}${stem}${ext}`;
}

async function listOutput(dir: string): Promise<Map<string, { size: Size; count: number }>> {
  const groups = new Map<string, { size: Size; count: number }>();
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (ASSET.test(e.name)) {
        const buf = await readFile(p);
        const name = stableName(relative(dir, p).split(sep).join('/'));
        const g = groups.get(name) ?? { size: { min: 0, gzip: 0 }, count: 0 };
        g.size.min += buf.byteLength;
        g.size.gzip += gzipSync(buf, { level: 9 }).byteLength;
        g.count++;
        groups.set(name, g);
      }
    }
  };
  await walk(dir);
  return groups;
}

function runBuild(command: string, cwd: string): Promise<{ ok: boolean; log: string }> {
  return new Promise((done) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      env: { ...process.env, CI: '1', FORCE_COLOR: '0', NEXT_TELEMETRY_DISABLED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    const keep = (b: Buffer) => {
      log = (log + b.toString()).slice(-20_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      log += `\nthirdeye: build timed out after ${BUILD_TIMEOUT_MS / 60_000} minutes.`;
      child.kill('SIGTERM');
    }, BUILD_TIMEOUT_MS);
    child.on('error', (e) => {
      clearTimeout(timer);
      done({ ok: false, log: `${log}\n${e.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ ok: code === 0, log });
    });
  });
}

const tail = (log: string, lines = 15) => log.trim().split(/\r?\n/).slice(-lines).join('\n');

const sum = (groups: Map<string, { size: Size }>, re: RegExp): Size => {
  const s = { min: 0, gzip: 0 };
  for (const [name, g] of groups) {
    if (re.test(name)) {
      s.min += g.size.min;
      s.gzip += g.size.gzip;
    }
  }
  return s;
};

export async function compareBuilds(
  root: string,
  baseCommit: string | null,
  command: string,
  outDir: string | undefined,
  /** Build this commit as "the change" instead of the working tree (pull requests). */
  headCommit: string | null = null,
): Promise<BuildCompare> {
  const started = Date.now();
  const result = (status: BuildCompare['status'], detail: string, rest: Partial<BuildCompare> = {}): BuildCompare => ({
    status,
    command,
    outDir: outDir ?? '',
    detail,
    durationMs: Date.now() - started,
    totals: null,
    files: [],
    ...rest,
  });
  if (!baseCommit) return result('failed', 'There is no base commit to build yet.');

  const base = new BaseTree(root, baseCommit);
  const work = headCommit ? new BaseTree(root, headCommit) : new WorkTree(root);
  try {
    const outputs: Map<string, { size: Size; count: number }>[] = [];
    let dir = outDir;
    for (const [label, tree] of [['change', work], ['base', base]] as const) {
      const path = await tree.get();
      await tree.linkAllModules();
      const built = await runBuild(command, path);
      if (!built.ok) return result('failed', `The build failed on the ${label}:\n${tail(built.log)}`);
      dir ??= OUT_CANDIDATES.find((c) => existsSync(join(path, c)));
      if (!dir || !existsSync(join(path, dir))) {
        return result(
          'failed',
          `Couldn't find the build output on the ${label}${dir ? ` in ${dir}` : ` (looked for ${OUT_CANDIDATES.join(', ')})`}. Set it with --build-dir.`,
        );
      }
      outputs.push(await listOutput(join(path, dir)));
    }
    const [after, before] = outputs as [Map<string, { size: Size; count: number }>, Map<string, { size: Size; count: number }>];
    const names = new Set([...before.keys(), ...after.keys()]);
    const files: BuildFile[] = [...names].map((name) => ({
      name,
      count: Math.max(before.get(name)?.count ?? 0, after.get(name)?.count ?? 0),
      before: before.get(name)?.size ?? null,
      after: after.get(name)?.size ?? null,
    }));
    const delta = (f: BuildFile) => (f.after?.gzip ?? 0) - (f.before?.gzip ?? 0);
    files.sort((a, b) => Math.abs(delta(b)) - Math.abs(delta(a)) || a.name.localeCompare(b.name));
    const js = /\.(m?js|cjs)$/i;
    const css = /\.css$/i;
    return result('ok', `Built with \`${command}\`, output in ${dir}.`, {
      outDir: dir!,
      totals: { js: [sum(before, js), sum(after, js)], css: [sum(before, css), sum(after, css)] },
      files,
    });
  } catch (e) {
    return result('failed', e instanceof Error ? e.message : String(e));
  } finally {
    await Promise.all([base.dispose(), work.dispose()]);
  }
}
