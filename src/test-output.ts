import { stripAnsi } from './run-command.js';
import type { TestRunner } from './types.js';

// Reads the names of failed tests out of a test runner's printed output. Fixed patterns for the output of
// node:test (TAP and spec), Jest and Vitest; no model. Anything else is "unknown", and thirdeye falls back to the
// exit code. Names are only used to tell failures that are new from failures that were already there.

export interface ParsedTests {
  runner: TestRunner;
  failed: string[];
  passed: number | null;
  /** The runner's own message for a failed test (the assertion), where the output has one. */
  details?: Record<string, string>;
}

const MAX_NAMES = 200;
const MAX_NAME = 300;
const MAX_DETAIL = 400;
const DETAIL_LINES = 6;

// eslint-disable-next-line no-control-regex -- strips control characters on purpose
const CONTROL = /[\u0000-\u001f\u007f]/g;
const clean = (s: string) => s.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
const dropDuration = (s: string) => s.replace(/\s*\(\d+(?:\.\d+)?\s*m?s\)\s*$/, '');
const indentOf = (line: string) => line.length - line.trimStart().length;

/** The `error:` message in a TAP test's YAML block (`error: |-` followed by indented lines, or a one-line value). */
function tapError(lines: string[], from: number, indent: number): string | null {
  for (let j = from; j < lines.length && j < from + 60; j++) {
    const line = lines[j]!;
    if (line.trim() === '...' || (line.trim() && indentOf(line) <= indent)) return null;
    const m = /^(\s*)error:\s*(.*)$/.exec(line);
    if (!m) continue;
    const inline = m[2]!.trim();
    if (!/^[|>][+-]?$/.test(inline)) return clean(inline.replace(/^'(.*)'$/, '$1')).slice(0, MAX_DETAIL) || null;
    const body: string[] = [];
    for (let k = j + 1; k < lines.length; k++) {
      const l = lines[k]!;
      if (l.trim() && indentOf(l) <= m[1]!.length) break;
      if (l.trim()) body.push(l.trim());
      if (body.length >= DETAIL_LINES) break;
    }
    return body.join('\n').slice(0, MAX_DETAIL) || null;
  }
  return null;
}

/** TAP, as printed by node:test when it is not writing to a terminal (and by tap, tape and others). */
function parseTap(lines: string[]): ParsedTests {
  const failed: string[] = [];
  const details: Record<string, string> = {};
  const stack: string[] = [];
  let passed: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const sub = /^(\s*)# Subtest: (.*)$/.exec(line);
    if (sub) {
      const depth = Math.floor(sub[1]!.length / 4);
      stack.length = depth;
      stack[depth] = clean(sub[2]!);
      continue;
    }
    const pass = /^# pass (\d+)\s*$/.exec(line);
    if (pass) passed = Number(pass[1]);
    const m = /^(\s*)not ok \d+(?: -)? (.*)$/.exec(line);
    if (!m) continue;
    let name = m[2]!;
    if (/\s#\s*(skip|todo)\b/i.test(name)) continue;
    name = clean(name.replace(/\s+#\s.*$/, ''));
    // A suite that fails only because something inside it failed is not a failure of its own.
    const indent = m[1]!.length;
    let parentOnly = false;
    for (let j = i + 1; j < lines.length && j < i + 40; j++) {
      const next = lines[j]!;
      if (next.trim() === '...') break;
      if (next.trim() && indentOf(next) <= indent) break;
      if (/failureType:\s*'subtestsFailed'/.test(next)) parentOnly = true;
    }
    if (parentOnly) continue;
    const ancestors = stack.slice(0, Math.floor(indent / 4)).filter(Boolean);
    const full = [...ancestors, name].join(' > ');
    failed.push(full);
    const why = tapError(lines, i + 1, indent);
    if (why) details[full] = why;
  }
  return { runner: 'tap', failed, passed, details };
}

/** node:test's "spec" reporter: "✖ name (1.2ms)" under "▶ suite" headings, with a summary list at the end. */
function parseSpec(lines: string[]): ParsedTests {
  const entries: { depth: number; name: string }[] = [];
  const stack: string[] = [];
  for (const line of lines) {
    if (/^\s*✖ failing tests:/.test(line)) break; // the summary repeats every failure
    const m = /^(\s*)([▶✖✔ℹ])\s+(.+)$/.exec(line);
    if (!m) continue;
    const depth = Math.floor(m[1]!.length / 2);
    const name = clean(dropDuration(m[3]!));
    if (m[2] === '▶') {
      stack.length = depth;
      stack[depth] = name;
    } else if (m[2] === '✖') {
      // A suite is reported after its tests: if tests just failed inside it, it is not a failure of its own.
      if (entries.length && entries[entries.length - 1]!.depth > depth) continue;
      entries.push({ depth, name: [...stack.slice(0, depth).filter(Boolean), name].join(' > ') });
    }
  }
  return { runner: 'node-spec', failed: entries.map((e) => e.name), passed: null };
}

function parseJest(lines: string[]): ParsedTests {
  const failed: string[] = [];
  let file = '';
  let passed: number | null = null;
  for (const line of lines) {
    const f = /^\s*(?:PASS|FAIL)\s+(\S+)/.exec(line);
    if (f) file = f[1]!;
    const m = /^\s{1,4}● (.+)$/.exec(line);
    if (m && !/^Console\b/.test(m[1]!)) {
      const name = clean(m[1]!);
      failed.push(/^Test suite failed to run$/i.test(name) ? `${file}: ${name}` : name);
    }
    const t = /^Tests:\s+(.*)$/.exec(line);
    if (t) passed = Number(/(\d+) passed/.exec(t[1]!)?.[1] ?? 0);
  }
  return { runner: 'jest', failed, passed };
}

function parseVitest(lines: string[]): ParsedTests {
  const failed: string[] = [];
  let passed: number | null = null;
  for (const line of lines) {
    const m = /^\s*FAIL\s+(.+ > .+)$/.exec(line);
    if (m) failed.push(clean(m[1]!));
    const t = /^\s*Tests\s+(.*)$/.exec(line);
    if (t && /\d+ (passed|failed)/.test(t[1]!)) passed = Number(/(\d+) passed/.exec(t[1]!)?.[1] ?? 0);
  }
  return { runner: 'vitest', failed, passed };
}

export function parseTestOutput(output: string): ParsedTests {
  const lines = stripAnsi(output).split(/\r?\n/);
  const has = (re: RegExp) => lines.some((l) => re.test(l));
  let parsed: ParsedTests = { runner: 'unknown', failed: [], passed: null };
  if (has(/^\s*(not )?ok \d+(?: -)? /)) parsed = parseTap(lines);
  else if (has(/^\s{1,4}● /) || has(/^Tests:\s+.*\d+ total/)) parsed = parseJest(lines);
  else if (has(/^\s*FAIL\s+.+ > .+/) || has(/^\s*Tests\s+.*\d+ (passed|failed)/)) parsed = parseVitest(lines);
  else if (has(/^\s*[▶✖✔] /)) parsed = parseSpec(lines);
  return { ...parsed, failed: [...new Set(parsed.failed)].slice(0, MAX_NAMES) };
}
