import { builtinModules } from 'node:module';
import { shapeFlags } from './code-shape.js';
import { maskSecrets } from './security.js';
import { tokenFlags, type TokenSet } from './tokens.js';
import type { FileDiff, RiskFlag, Severity } from './types.js';

// Fixed rules for mistakes AI-written code tends to make. No model is involved:
// every rule is a pattern or a lookup, and each one prefers missing a problem
// over flagging something harmless.

const SCRIPT = /\.(jsx|tsx|js|mjs|cjs|ts|mts|cts)$/i;
const TEST_PATH = /(^|\/)(__tests__|__mocks__|tests?|spec|e2e|cypress)\/|\.(test|spec|e2e)\.[cm]?[jt]sx?$/i;
const NOT_SOURCE = /\.d\.ts$|\.config\.[cm]?[jt]s$|\.stories\.[jt]sx?$|(^|\/)(scripts?|bin|migrations?)\//i;
const CLI_OR_SCRIPT = /(^|\/)(scripts?|bin)\/|(^|\/)cli\.[cm]?[jt]s$|\.config\.[cm]?[jt]s$/i;

export const isTestPath = (path: string) => TEST_PATH.test(path);

export type Reader = (path: string) => Promise<string | null>;

/** Reads each repository file at most once while a diff is analysed. */
export class RepoFiles {
  private cache = new Map<string, Promise<string | null>>();
  constructor(private read: Reader) {}
  get(path: string): Promise<string | null> {
    let hit = this.cache.get(path);
    if (!hit) {
      hit = this.read(path).catch(() => null);
      this.cache.set(path, hit);
    }
    return hit;
  }
}

/** Shorten a code line for display; secrets are masked unless the line is known to hold none (an import). */
const clip = (s: string, mask = true) => {
  const t = mask ? maskSecrets(s.trim()) : s.trim();
  return t.length > 200 ? `${t.slice(0, 197)}...` : t;
};

/**
 * The line with the inside of every string literal blanked out, so a rule never reacts to code that is
 * only quoted (a test fixture, an error message). A comment is left whole: everything after "//" is kept.
 */
export function maskStrings(line: string): string {
  let out = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '/' && (line[i + 1] === '/' || line[i + 1] === '*')) return out + line.slice(i);
    if (ch !== '"' && ch !== "'" && ch !== '`') {
      out += ch;
      continue;
    }
    // Find the closing quote on this line; an unclosed quote is left alone (it is probably prose).
    let j = i + 1;
    while (j < line.length && line[j] !== ch) j += line[j] === '\\' ? 2 : 1;
    if (j >= line.length) {
      out += ch;
      continue;
    }
    out += ch + '_'.repeat(j - i - 1) + ch;
    i = j;
  }
  return out;
}

interface LineRule {
  rule: string;
  title: string;
  severity: Severity;
  advice: string;
  /** Which files the rule applies to. */
  applies: (path: string) => boolean;
  test: (line: string) => boolean;
  /** The rule reads the text of a string (an error message), so it gets the line as written. */
  readsStrings?: boolean;
}

// A comment on its own line, and a comment that may trail code (but never one inside a quoted string).
const COMMENT_START = String.raw`^\s*(?:\/\/|\/\*|\*)`;
const COMMENT_ANYWHERE = String.raw`(?:^\s*\*|(?:^|\s)(?:\/\/|\/\*))`;

const LINE_RULES: LineRule[] = [
  {
    rule: 'elided-code',
    title: 'Placeholder comment where code should be',
    severity: 'high',
    advice: 'The assistant left a "rest of the code" marker instead of the code. Check that nothing was dropped or never written.',
    applies: (p) => SCRIPT.test(p),
    test: (l) =>
      new RegExp(`${COMMENT_START}\\s*(?:\\.\\.\\.|…)\\s*(?:rest of|existing|remaining|unchanged|previous|other)\\b`, 'i').test(l) ||
      new RegExp(`${COMMENT_START}\\s*(?:rest|remainder) of (?:the )?(?:code|implementation|file|component|function|logic)\\b`, 'i').test(l) ||
      new RegExp(`${COMMENT_START}\\s*(?:existing|previous|original) (?:code|implementation|logic) (?:here|unchanged|remains)\\b`, 'i').test(l),
  },
  {
    rule: 'stub-throw',
    title: 'Function left unimplemented',
    severity: 'medium',
    advice: 'This throws "not implemented". Make sure it is not reachable, or write the body.',
    applies: (p) => SCRIPT.test(p) && !isTestPath(p),
    readsStrings: true,
    test: (l) => /^\s*throw\s+new\s+Error\(\s*["'`]\s*(?:not implemented|unimplemented|todo)\b/i.test(l),
  },
  {
    rule: 'ts-suppress',
    title: 'Type check switched off (@ts-ignore / @ts-nocheck)',
    severity: 'medium',
    advice: 'A type error is being hidden instead of fixed. Ask why, or use @ts-expect-error with a reason.',
    applies: (p) => SCRIPT.test(p),
    test: (l) => new RegExp(`${COMMENT_START}\\s*@ts-(?:ignore|nocheck)\\b`).test(l),
  },
  {
    rule: 'lint-suppress',
    title: 'Lint rule switched off',
    severity: 'low',
    advice: 'A lint warning is being silenced. Check the rule is not catching a real bug.',
    applies: (p) => SCRIPT.test(p),
    // A directive with a reason after " -- " is a deliberate, explained choice.
    test: (l) => new RegExp(`${COMMENT_ANYWHERE}\\s*eslint-disable\\b`).test(l) && !/\s--\s+\S/.test(l),
  },
  {
    rule: 'debug-leftover',
    title: 'Debug statement left in',
    severity: 'low',
    advice: 'Remove console.log / debugger before merging, or use the project logger.',
    applies: (p) => SCRIPT.test(p) && !isTestPath(p) && !CLI_OR_SCRIPT.test(p),
    test: (l) => /^\s*console\.(?:log|debug)\s*\(/.test(l) || /^\s*debugger\s*;?\s*$/.test(l),
  },
  {
    rule: 'todo-added',
    title: 'New TODO / FIXME',
    severity: 'low',
    advice: 'Unfinished work is being merged. Resolve it, or track it in an issue.',
    applies: (p) => SCRIPT.test(p),
    test: (l) => new RegExp(`${COMMENT_ANYWHERE}\\s*(?:TODO|FIXME|HACK|XXX)\\b`).test(l),
  },
  {
    rule: 'test-skipped',
    title: 'Test skipped or focused',
    severity: 'medium',
    advice: 'A skipped test checks nothing, and .only silently skips every other test in the file.',
    applies: (p) => isTestPath(p) && SCRIPT.test(p),
    test: (l) =>
      /\b(?:it|test|describe|context)\.(?:skip|only)\s*\(/.test(l) || /^\s*(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/.test(l),
  },
];

const TEST_CASE = /^\s*(?:it|test)(?:\.each\([^)]*\))?\s*\(/;

/** Net number of test cases a change took away from a test file. */
function removedTests(file: FileDiff): number {
  let removed = 0;
  let added = 0;
  for (const h of file.hunks) {
    for (const l of h.lines) {
      if (!TEST_CASE.test(l.content)) continue;
      if (l.type === 'del') removed++;
      else if (l.type === 'add') added++;
    }
  }
  return removed - added;
}

const BUILTINS = new Set(builtinModules.map((m) => m.split('/')[0]!));

const IMPORT_PATTERNS = [
  /\bfrom\s*["']([^"']+)["']/,
  /^\s*import\s*["']([^"']+)["']/,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/,
];

/** "react/jsx-runtime" -> "react", "@scope/pkg/sub" -> "@scope/pkg"; null for anything that is not a package. */
export function packageOf(spec: string): string | null {
  if (!spec || /^[./#~$]/.test(spec) || spec.includes(':')) return null;
  if (spec.startsWith('@')) {
    const [scope, name] = spec.split('/');
    // "@/components" is an alias, not a scope.
    return scope && scope.length > 1 && name ? `${scope}/${name}` : null;
  }
  const first = spec.split('/')[0]!;
  return BUILTINS.has(first) ? null : first;
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const noComments = text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map((l) => l.replace(/(^|[^:"'])\/\/.*$/, '$1'))
      .join('\n')
      .replace(/,(\s*[}\]])/g, '$1');
    const v: unknown = JSON.parse(noComments);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

interface Known {
  names: Set<string>;
  /** Alias prefixes from tsconfig/jsconfig "paths", e.g. "@app/". */
  aliases: string[];
}

/** Everything a file may import: dependencies of every package.json above it, plus path aliases. Null when it cannot be told. */
async function knownPackages(path: string, files: RepoFiles): Promise<Known | null> {
  const parts = path.split('/').slice(0, -1);
  const dirs = ['']; // "" is the repository root
  for (let i = 0; i < parts.length; i++) dirs.push(parts.slice(0, i + 1).join('/'));
  const names = new Set<string>();
  const aliases: string[] = [];
  let sawPackage = false;
  for (const dir of dirs) {
    const prefix = dir ? `${dir}/` : '';
    const pkgText = await files.get(`${prefix}package.json`);
    if (pkgText !== null) {
      const pkg = parseJson(pkgText);
      if (!pkg) return null;
      sawPackage = true;
      if (typeof pkg.name === 'string') names.add(pkg.name);
      for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        const group = pkg[key];
        if (group && typeof group === 'object') for (const n of Object.keys(group)) names.add(n);
      }
    }
    for (const cfg of ['tsconfig.json', 'jsconfig.json']) {
      const text = await files.get(`${prefix}${cfg}`);
      if (text === null) continue;
      const json = parseJson(text);
      if (!json) return null;
      // An inherited config may carry aliases we cannot see here.
      if (typeof json.extends === 'string' && /^\./.test(json.extends)) return null;
      const opts = json.compilerOptions;
      if (opts && typeof opts === 'object') {
        const o = opts as Record<string, unknown>;
        if (typeof o.baseUrl === 'string') return null; // bare imports may resolve to project folders
        if (o.paths && typeof o.paths === 'object') {
          for (const key of Object.keys(o.paths)) aliases.push(key.replace(/\*.*$/, ''));
        }
      }
    }
  }
  return sawPackage ? { names, aliases } : null;
}

async function unknownImports(file: FileDiff, added: Map<number, string>, files: RepoFiles): Promise<RiskFlag[]> {
  const candidates: { line: number; text: string; pkg: string }[] = [];
  for (const [line, text] of added) {
    if (/^\s*(?:\/\/|\/\*|\*)/.test(text)) continue;
    const masked = maskStrings(text);
    for (const re of IMPORT_PATTERNS) {
      const m = re.exec(text);
      // Quoted import-looking text (a test fixture) is blanked in the masked line, so it is not code.
      if (!m || masked[m.index + m[0].length - 1] === '_' || masked[m.index] === '_') continue;
      const pkg = m[1] ? packageOf(m[1]) : null;
      if (pkg) candidates.push({ line, text, pkg });
    }
  }
  if (!candidates.length) return [];
  const known = await knownPackages(file.path, files);
  if (!known) return [];
  const flags: RiskFlag[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (known.names.has(c.pkg) || known.names.has(`@types/${c.pkg.replace(/^@/, '').replace('/', '__')}`)) continue;
    if (known.aliases.some((a) => a && (c.pkg.startsWith(a) || `${c.pkg}/`.startsWith(a)))) continue;
    if (seen.has(c.pkg)) continue;
    seen.add(c.pkg);
    flags.push({
      rule: 'unknown-dependency',
      title: `Imports "${c.pkg}", which package.json does not list`,
      severity: 'high',
      line: c.line,
      snippet: clip(c.text, false),
      advice: 'AI assistants invent package names. Check it exists on npm and is the one you mean, then add it to package.json on purpose.',
    });
  }
  return flags;
}

/** Flags for one changed file. `newCode` is the file after the change; `files` reads other repository files. */
export async function scanRisks(file: FileDiff, newCode: string | null, files: RepoFiles, tokens?: TokenSet): Promise<RiskFlag[]> {
  if (file.binary) return [];
  const flags: RiskFlag[] = [];

  // A test file that was deleted, or that lost test cases, weakens the safety net.
  if (isTestPath(file.path) && SCRIPT.test(file.path)) {
    if (file.status === 'deleted') {
      flags.push({
        rule: 'test-removed',
        title: 'Test file deleted',
        severity: 'high',
        line: 0,
        snippet: file.path,
        advice: 'Check the behaviour it covered is tested elsewhere, and that the tests were not deleted to make the build pass.',
      });
    } else if (file.status !== 'renamed') {
      const net = removedTests(file);
      if (net > 0) {
        const first = file.hunks.flatMap((h) => h.lines).find((l) => l.type === 'add' && l.newNo !== undefined);
        flags.push({
          rule: 'test-removed',
          title: `${net} test case${net === 1 ? '' : 's'} removed`,
          severity: 'medium',
          line: first?.newNo ?? 0,
          snippet: file.path,
          advice: 'More tests were deleted than added. Check each removed test is no longer needed, rather than failing.',
        });
      }
    }
  }
  if (file.status === 'deleted') return flags;

  const added = new Map<number, string>();
  for (const h of file.hunks) for (const l of h.lines) if (l.type === 'add' && l.newNo !== undefined) added.set(l.newNo, l.content);
  if (!added.size) return flags;

  const seen = new Set<string>();
  for (const [line, text] of added) {
    const masked = maskStrings(text);
    for (const r of LINE_RULES) {
      if (!r.applies(file.path) || !r.test(r.readsStrings ? text : masked)) continue;
      const key = `${r.rule}:${line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      flags.push({ rule: r.rule, title: r.title, severity: r.severity, line, snippet: clip(text), advice: r.advice });
    }
  }

  if (SCRIPT.test(file.path)) {
    flags.push(...(await unknownImports(file, added, files)));
    // Most of an existing file rewritten: the change is probably bigger than the task.
    if (file.status === 'modified' && newCode !== null && file.additions >= 40 && file.deletions >= 40) {
      const total = newCode.split('\n').length;
      if (total >= 40 && file.additions / total >= 0.7) {
        flags.push({
          rule: 'large-rewrite',
          title: `${Math.round((file.additions / total) * 100)}% of this file was rewritten`,
          severity: 'low',
          line: Math.min(...added.keys()),
          snippet: file.path,
          advice: 'The change replaces most of the file. Check it did not rewrite working code that the task did not need to touch.',
        });
      }
    }
  }

  // Hand-written colours that are design tokens, and tokens that changed.
  flags.push(...tokenFlags(file, added, tokens));

  // Big files, big functions and nested ternaries, in source files only.
  if (SCRIPT.test(file.path) && newCode !== null && !isTestPath(file.path) && !NOT_SOURCE.test(file.path)) {
    flags.push(...shapeFlags(file, newCode, added));
  }

  const rank: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  return flags.sort((a, b) => rank[a.severity] - rank[b.severity] || a.line - b.line);
}

/** Flags about the change as a whole. */
export function diffRisks(files: FileDiff[]): RiskFlag[] {
  const flags: RiskFlag[] = [];
  if (files.some((f) => isTestPath(f.path) || (f.oldPath && isTestPath(f.oldPath)))) return flags;
  const source = files.filter(
    (f) => !f.binary && f.status !== 'deleted' && SCRIPT.test(f.path) && !NOT_SOURCE.test(f.path),
  );
  const lines = source.reduce((n, f) => n + f.additions, 0);
  if (lines >= 30) {
    flags.push({
      rule: 'no-test-changes',
      title: `${source.length} source file${source.length === 1 ? '' : 's'} changed (+${lines} lines) and no tests`,
      severity: 'low',
      line: 0,
      snippet: '',
      advice: 'AI-written code often comes without tests. Check the new behaviour is covered, or ask for tests.',
    });
  }
  return flags;
}
