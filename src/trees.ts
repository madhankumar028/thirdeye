import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

/**
 * Throwaway copies of the repository, for running project tools (tsc,
 * eslint, a build) without writing anything into the user's checkout.
 * node_modules is linked in from the real repo, never copied or installed.
 */

const MAX_BUFFER = 256 * 1024 * 1024;

export function runGit(cwd: string, args: string[]): Promise<string> {
  return new Promise((ok, fail) =>
    execFile('git', args, { cwd, maxBuffer: MAX_BUFFER, encoding: 'utf8' }, (err, stdout) =>
      err ? fail(err) : ok(stdout),
    ),
  );
}

/** Walk up from `dir` to `root` (inclusive) and return the first `rel` that exists. */
export function findUp(dir: string, root: string, rel: string): string | null {
  let d = dir;
  for (;;) {
    const p = join(d, rel);
    if (existsSync(p)) return p;
    if (d === root || !d.startsWith(root)) return null;
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

const linkType = process.platform === 'win32' ? 'junction' : 'dir';

abstract class Tree {
  private dir: Promise<string> | null = null;
  protected tmp: string | null = null;
  constructor(protected root: string) {}

  /** Path of the copy, created on first use. */
  get(): Promise<string> {
    this.dir ??= (async () => {
      this.tmp = await mkdtemp(join(tmpdir(), 'thirdeye-tree-'));
      const tree = join(this.tmp, 'tree');
      await mkdir(tree);
      await this.populate(tree);
      return tree;
    })();
    return this.dir;
  }

  protected abstract populate(tree: string): Promise<void>;

  /** Link node_modules from the real repo into the tree at every level from `dir` up to the root. */
  async linkModules(dir: string): Promise<void> {
    const tree = await this.get();
    let d = dir;
    for (;;) {
      const real = join(d, 'node_modules');
      const rel = relative(this.root, d);
      const target = join(tree, rel, 'node_modules');
      if (existsSync(real) && existsSync(join(tree, rel)) && !existsSync(target)) {
        await symlink(real, target, linkType).catch(() => {});
      }
      if (d === this.root) break;
      const up = dirname(d);
      if (up === d || !up.startsWith(this.root)) break;
      d = up;
    }
  }

  /** Link every node_modules the real repo has (root and workspace packages), for a full build. */
  async linkAllModules(): Promise<void> {
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (existsSync(join(dir, 'node_modules'))) await this.linkModules(dir);
      if (depth === 0) return;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') {
          await walk(join(dir, e.name), depth - 1);
        }
      }
    };
    await walk(this.root, 3);
  }

  async dispose(): Promise<void> {
    if (this.tmp) await rm(this.tmp, { recursive: true, force: true }).catch(() => {});
  }
}

/** The files of a commit, extracted with `git archive`. */
export class BaseTree extends Tree {
  constructor(
    root: string,
    private commit: string,
  ) {
    super(root);
  }

  protected async populate(tree: string): Promise<void> {
    const tar = join(this.tmp!, 'base.tar');
    await runGit(this.root, ['archive', '--format=tar', '-o', tar, this.commit]);
    await new Promise<void>((ok, fail) =>
      execFile('tar', ['-xf', tar, '-C', tree], { maxBuffer: MAX_BUFFER }, (err) => (err ? fail(err) : ok())),
    );
    await copyEnvFiles(this.root, tree);
  }
}

/** The working tree as it is now: tracked and untracked files, minus ignored ones. */
export class WorkTree extends Tree {
  protected async populate(tree: string): Promise<void> {
    const list = await runGit(this.root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
    const files = [...new Set(list.split('\0').filter(Boolean))];
    for (const f of files) {
      const src = join(this.root, f);
      if (!existsSync(src)) continue; // deleted in the working tree
      await mkdir(dirname(join(tree, f)), { recursive: true });
      await copyFile(src, join(tree, f)).catch(() => {});
    }
    await copyEnvFiles(this.root, tree);
  }
}

/** Builds often need local env files, which are usually git-ignored. Copied, never modified. */
async function copyEnvFiles(root: string, tree: string): Promise<void> {
  const entries = await readdir(root).catch(() => [] as string[]);
  for (const name of entries) {
    if (/^\.env(\..+)?$/.test(name) && !existsSync(join(tree, name))) {
      await copyFile(join(root, name), join(tree, name)).catch(() => {});
    }
  }
}
