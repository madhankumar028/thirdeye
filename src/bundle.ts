import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build, type Loader } from 'esbuild';
import { children, parseSource, type AstNode } from './frontend.js';
import { findUp } from './trees.js';
import type { FileDiff, ImportCost, ImportSite, Size } from './types.js';

/**
 * Import cost: for every module the change imports differently, bundle what
 * the changed files take from it (minified, tree-shaken, gzipped), before and
 * after, and report the difference. Deterministic: esbuild on the project's
 * installed packages, no network and no model.
 */

const SCRIPT = /\.(jsx?|tsx?|mjs|cjs|mts|cts)$/i;
/** Tests, stories, configs and type declarations don't ship to users. */
const NOT_SHIPPED =
  /(\.(test|spec|stories|story)\.[^/]+$)|(^|\/)(__tests__|__mocks__|tests?|e2e|cypress|playwright|scripts?)\/|\.config\.[^/]+$|\.d\.[mc]?ts$/i;

const BUILTINS = new Set(builtinModules);

/** A package import such as "react", "lodash/debounce" or "@scope/pkg/sub"; not a relative path or alias. */
export function isPackageSpecifier(spec: string): boolean {
  if (spec.startsWith('node:') || BUILTINS.has(spec) || BUILTINS.has(spec.split('/')[0]!)) return false;
  return /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(\/[^\s]*)?$/i.test(spec);
}

export function packageName(spec: string): string {
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
}

export interface ImportUse {
  specifier: string;
  /** "default", a named export, or "*" for the whole module. Empty for `import 'x'`. */
  names: string[];
  lazy: boolean;
  line: number;
}

function nameOf(n: AstNode | undefined): string {
  if (!n) return 'default';
  return n.type === 'StringLiteral' ? String(n.value) : String(n.name);
}

function stringArg(n: AstNode | undefined): string | null {
  if (!n) return null;
  if (n.type === 'StringLiteral') return String(n.value);
  if (n.type === 'TemplateLiteral' && (n.expressions as AstNode[]).length === 0) {
    return String(((n.quasis as AstNode[])[0]!.value as { cooked: string }).cooked);
  }
  return null;
}

function statusOf(inBefore: boolean, inAfter: boolean): ImportCost['status'] {
  if (!inBefore) return 'added';
  return inAfter ? 'changed' : 'removed';
}

/** The name an import specifier brings in: "default", "*" for a namespace, or the named export. */
function importedName(s: AstNode): string {
  if (s.type === 'ImportDefaultSpecifier') return 'default';
  if (s.type === 'ImportNamespaceSpecifier') return '*';
  return nameOf(s.imported as AstNode);
}

/** Package imports in a file: static, re-exports, require() and import(). Type-only imports cost nothing and are skipped. */
export function extractImports(code: string, path: string): ImportUse[] {
  let program: AstNode;
  try {
    program = parseSource(code, path);
  } catch {
    return [];
  }
  const out: ImportUse[] = [];
  const add = (specifier: string, names: string[], lazy: boolean, node: AstNode) => {
    if (!isPackageSpecifier(specifier)) return;
    const loc = node.loc as { start: { line: number } } | undefined;
    out.push({ specifier, names, lazy, line: loc?.start.line ?? 1 });
  };
  const visit = (n: AstNode) => {
    switch (n.type) {
      case 'ImportDeclaration': {
        if (n.importKind === 'type' || n.importKind === 'typeof') return;
        const specs = (n.specifiers as AstNode[]).filter((s) => s.importKind !== 'type' && s.importKind !== 'typeof');
        if ((n.specifiers as AstNode[]).length && !specs.length) return; // only types
        const names = specs.map(importedName);
        add(String((n.source as AstNode).value), names, false, n);
        return;
      }
      case 'ExportNamedDeclaration':
        if (n.source && n.exportKind !== 'type') {
          const specs = (n.specifiers as AstNode[]).filter((s) => s.exportKind !== 'type');
          const names = specs.map((s) => (s.type === 'ExportNamespaceSpecifier' ? '*' : nameOf(s.local as AstNode)));
          if (names.length) add(String((n.source as AstNode).value), names, false, n);
          return;
        }
        break;
      case 'ExportAllDeclaration':
        if (n.exportKind !== 'type') add(String((n.source as AstNode).value), ['*'], false, n);
        return;
      case 'ImportExpression': {
        const s = stringArg(n.source as AstNode);
        if (s) add(s, ['*'], true, n);
        break;
      }
      case 'CallExpression': {
        const callee = n.callee as AstNode;
        const args = n.arguments as AstNode[];
        if (callee.type === 'Import') {
          const s = stringArg(args[0]);
          if (s) add(s, ['*'], true, n);
        } else if (callee.type === 'Identifier' && callee.name === 'require' && args.length === 1) {
          const s = stringArg(args[0]);
          if (s) add(s, ['*'], false, n);
        }
        break;
      }
    }
    for (const c of children(n)) visit(c);
  };
  visit(program);
  return out;
}

// ─── Measuring ──────────────────────────────────────────────────────────────

const ASSET_LOADERS: Record<string, Loader> = Object.fromEntries(
  ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.mp4', '.webm', '.wasm'].map(
    (e) => [e, 'file' as Loader],
  ),
);

/** Peer dependencies (React for a component library) are the app's cost, not this import's. */
function peerExternals(spec: string, resolveDir: string, root: string): string[] {
  const pkgJson = findUp(resolveDir, root, join('node_modules', packageName(spec), 'package.json'));
  if (!pkgJson) return [];
  try {
    const pkg = JSON.parse(readFileSync(pkgJson, 'utf8')) as { peerDependencies?: Record<string, string> };
    return Object.keys(pkg.peerDependencies ?? {}).flatMap((p) => [p, `${p}/*`]);
  } catch {
    return [];
  }
}

/** Entry code that keeps exactly `names` of `spec` alive, so tree-shaking drops the rest. */
export function entryFor(spec: string, names: string[]): string {
  const s = JSON.stringify(spec);
  if (!names.length) return `import ${s};`;
  if (names.includes('*')) return `import * as m from ${s};\nexport { m };`;
  const keep = names.map((n) => `m[${JSON.stringify(n)}]`).join(', ');
  return `import * as m from ${s};\nexport const keep = [${keep}];`;
}

export class Measurer {
  private cache = new Map<string, Promise<Size>>();
  constructor(private root: string) {}

  /** Bundled size of `names` from `spec`, resolved from `resolveDir` as the app would. */
  measure(spec: string, names: string[], resolveDir: string): Promise<Size> {
    const sorted = [...new Set(names)].sort();
    const pkgDir = findUp(resolveDir, this.root, join('node_modules', packageName(spec))) ?? resolveDir;
    const key = `${pkgDir}\0${spec}\0${sorted.join(',')}`;
    let hit = this.cache.get(key);
    if (!hit) {
      hit = this.bundle(spec, sorted, resolveDir);
      this.cache.set(key, hit);
    }
    return hit;
  }

  private async bundle(spec: string, names: string[], resolveDir: string): Promise<Size> {
    const result = await build({
      stdin: { contents: entryFor(spec, names), resolveDir, loader: 'js', sourcefile: 'thirdeye-entry.js' },
      bundle: true,
      minify: true,
      treeShaking: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2020',
      write: false,
      outdir: join(resolveDir, '.thirdeye-out'), // never written: write is false
      define: { 'process.env.NODE_ENV': '"production"' },
      loader: ASSET_LOADERS,
      external: peerExternals(spec, resolveDir, this.root),
      logLevel: 'silent',
      metafile: false,
    });
    let min = 0;
    let gzip = 0;
    for (const f of result.outputFiles) {
      if (!/\.(js|css)$/.test(f.path)) continue;
      min += f.contents.byteLength;
      gzip += gzipSync(f.contents, { level: 9 }).byteLength;
    }
    return { min, gzip };
  }
}

function describeError(e: unknown, spec: string): string {
  const errors = (e as { errors?: { text: string }[] }).errors;
  const text = errors?.[0]?.text ?? (e instanceof Error ? e.message : String(e));
  if (text.includes(`Could not resolve "${spec}"`)) return `${spec} is not installed (run your package manager's install).`;
  return `Can't be bundled for the browser (a Node-only package?): ${text}`;
}

export const formatBytes = (n: number) =>
  Math.abs(n) < 1024 ? `${n} B` : `${(n / 1024).toFixed(Math.abs(n) < 10240 ? 1 : 0)} KB`;

// ─── Comparing a change ─────────────────────────────────────────────────────

interface Side {
  eagerNames: Set<string>;
  lazyNames: Set<string>;
  eager: boolean;
  any: boolean;
  dirs: Set<string>;
}

const emptySide = (): Side => ({ eagerNames: new Set(), lazyNames: new Set(), eager: false, any: false, dirs: new Set() });

/** What ends up loaded: eager imports, or for a module only ever loaded with import(), the lazy chunk. */
const namesOf = (s: Side) => [...(s.eager ? s.eagerNames : s.lazyNames)].sort();

function run(cmd: string, args: string[], cwd: string): Promise<string> {
  return new Promise((ok) =>
    execFile(cmd, args, { cwd, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (_err, stdout) => ok(stdout ?? '')),
  );
}

/** How many files other than the changed ones import `spec` (a plain-text search, so approximate). */
async function countElsewhere(root: string, spec: string, changed: Set<string>, commit: string | null): Promise<number> {
  // In the working tree, or (for a pull request) in the PR's head commit, where paths come back as "sha:path".
  const where = commit ? [commit] : ['--untracked'];
  const out = await run(
    'git',
    ['grep', '-l', ...where, '-F', '-e', `'${spec}'`, '-e', `"${spec}"`, '--', '*.js', '*.jsx', '*.ts', '*.tsx', '*.mjs', '*.cjs', '*.mts', '*.cts', '*.vue', '*.svelte'],
    root,
  );
  return out
    .split('\n')
    .map((f) => (commit && f.startsWith(`${commit}:`) ? f.slice(commit.length + 1) : f))
    .filter((f) => f && !changed.has(f) && !NOT_SHIPPED.test(f)).length;
}

async function limit<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]!);
    }),
  );
}

/**
 * Import costs for a change. `readOld` returns a file's base version (null
 * when it didn't exist). Old versions are measured against the packages
 * installed now, which is what the change is compared against in practice.
 */
export async function importCosts(
  root: string,
  files: FileDiff[],
  readOld: (path: string) => Promise<string | null>,
  readNew: (path: string) => Promise<string | null>,
  /** For a pull request: its head commit, where "used elsewhere" is looked up. Null for the working tree. */
  headCommit: string | null = null,
): Promise<ImportCost[]> {
  const before = new Map<string, Side>();
  const after = new Map<string, Side>();
  const sites = new Map<string, ImportSite[]>();
  const changed = new Set<string>();

  const collect = (into: Map<string, Side>, uses: ImportUse[], file: string, side: 'old' | 'new') => {
    for (const u of uses) {
      const s = into.get(u.specifier) ?? emptySide();
      for (const n of u.names) (u.lazy ? s.lazyNames : s.eagerNames).add(n);
      s.eager ||= !u.lazy;
      s.any = true;
      s.dirs.add(dirname(join(root, file)));
      into.set(u.specifier, s);
      sites.set(u.specifier, [...(sites.get(u.specifier) ?? []), { file, line: u.line, side }]);
    }
  };

  await Promise.all(
    files.map(async (f) => {
      if (f.binary || !SCRIPT.test(f.path) || NOT_SHIPPED.test(f.path)) return;
      if (f.newPath) changed.add(f.newPath);
      if (f.oldPath) changed.add(f.oldPath);
      const [oldCode, newCode] = await Promise.all([
        f.oldPath && f.status !== 'added' ? readOld(f.oldPath) : Promise.resolve(null),
        f.newPath && f.status !== 'deleted' ? readNew(f.newPath) : Promise.resolve(null),
      ]);
      if (oldCode !== null) collect(before, extractImports(oldCode, f.oldPath!), f.oldPath!, 'old');
      if (newCode !== null) collect(after, extractImports(newCode, f.newPath!), f.newPath!, 'new');
    }),
  );

  const same = (a: Side, b: Side) => a.eager === b.eager && namesOf(a).join() === namesOf(b).join();
  const specs = [...new Set([...before.keys(), ...after.keys()])].filter((s) => {
    const a = before.get(s);
    const b = after.get(s);
    return !a || !b || !same(a, b);
  });

  const measurer = new Measurer(root);
  const out: ImportCost[] = [];
  await limit(specs, 4, async (spec) => {
    const a = before.get(spec) ?? emptySide();
    const b = after.get(spec) ?? emptySide();
    const cost: ImportCost = {
      specifier: spec,
      status: statusOf(a.any, b.any),
      lazy: b.any ? !b.eager : !a.eager,
      namesBefore: namesOf(a),
      namesAfter: namesOf(b),
      before: null,
      after: null,
      delta: 0,
      sites: (sites.get(spec) ?? []).sort((x, y) => x.file.localeCompare(y.file) || x.line - y.line),
      usedElsewhere: await countElsewhere(root, spec, changed, headCommit),
    };
    const dirOf = (s: Side) => [...s.dirs][0] ?? root;
    try {
      if (a.any) cost.before = await measurer.measure(spec, cost.namesBefore, dirOf(a));
      if (b.any) cost.after = await measurer.measure(spec, cost.namesAfter, dirOf(b));
    } catch (e) {
      cost.error = describeError(e, spec);
    }
    cost.delta = (cost.after?.gzip ?? 0) - (cost.before?.gzip ?? 0);
    if (!cost.error && cost.after) cost.hint = await subpathHint(measurer, spec, cost.namesAfter, cost.after, dirOf(b));
    out.push(cost);
  });

  // Biggest increase first; removals (savings) after additions of the same size.
  return out.sort((x, y) => Number(!!x.error) - Number(!!y.error) || y.delta - x.delta || x.specifier.localeCompare(y.specifier));
}

/**
 * When named imports pull in a large module, check whether the package
 * offers each one as its own file ("lodash/debounce") and whether that is
 * much smaller. Purely measured; no list of known packages.
 */
async function subpathHint(
  measurer: Measurer,
  spec: string,
  names: string[],
  size: Size,
  dir: string,
): Promise<string | undefined> {
  if (spec !== packageName(spec) || size.gzip < 4096) return undefined;
  const named = names.filter((n) => n !== 'default' && n !== '*');
  if (!named.length || named.length !== names.length || named.length > 5) return undefined;
  try {
    let total = 0;
    for (const n of named) total += (await measurer.measure(`${spec}/${n}`, ['default'], dir)).gzip;
    if (total > size.gzip / 2) return undefined;
    const paths = named.map((n) => `${spec}/${n}`).join(', ');
    return `Import ${paths} instead: ${formatBytes(total)} gzipped instead of ${formatBytes(size.gzip)}.`;
  } catch {
    return undefined;
  }
}
