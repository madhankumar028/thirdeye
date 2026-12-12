import type { DiffLine, Hunk } from '../../src/types';

/** A run of text in a diff line: optional syntax class, and whether it is part of the changed words. */
export interface Seg {
  text: string;
  cls?: string;
  mark?: boolean;
}

type Lang = 'js' | 'css' | null;

export function langOf(path: string): Lang {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  if (['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'json', 'mts', 'cts'].includes(ext)) return 'js';
  if (['css', 'scss', 'less'].includes(ext)) return 'css';
  return null;
}

const KEYWORDS = new Set(
  (
    'const let var function return if else for while do switch case break continue new class extends import export from default ' +
    'async await try catch finally throw typeof instanceof in of this super null undefined true false void delete type interface ' +
    'enum as implements public private protected readonly static yield satisfies keyof'
  ).split(' '),
);

const JS_TOKEN = /\/\/.*|\/\*.*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d[\d_]*(?:\.\d+)?\b|[A-Za-z_$][\w$]*/g;
const CSS_TOKEN = /\/\*.*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|#[0-9a-fA-F]{3,8}\b|\b\d[\d.]*(?:px|rem|em|%|vh|vw|s|ms)?/g;

/** Lines are tokenized one at a time, so multi-line comments and strings are not tracked. */
function tokenize(text: string, lang: Lang): Seg[] {
  if (!lang) return [{ text }];
  const re = lang === 'js' ? JS_TOKEN : CSS_TOKEN;
  const out: Seg[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    const tok = m[0];
    const i = m.index ?? 0;
    let cls: string | undefined;
    if (tok.startsWith('//') || tok.startsWith('/*')) cls = 'tok-com';
    else if (/^["'`]/.test(tok)) cls = 'tok-str';
    else if (/^[#\d]/.test(tok)) cls = 'tok-num';
    else if (lang === 'js' && KEYWORDS.has(tok)) cls = 'tok-kw';
    if (!cls) continue;
    if (i > at) out.push({ text: text.slice(at, i) });
    out.push({ text: tok, cls });
    at = i + tok.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out.length ? out : [{ text }];
}

/** Split tokens so the characters in [from, to) carry `mark`. */
function applyMark(segs: Seg[], range: [number, number]): Seg[] {
  const [from, to] = range;
  const out: Seg[] = [];
  let pos = 0;
  for (const s of segs) {
    const end = pos + s.text.length;
    const a = Math.max(from, pos);
    const b = Math.min(to, end);
    if (a >= b) {
      out.push(s);
    } else {
      if (a > pos) out.push({ ...s, text: s.text.slice(0, a - pos) });
      out.push({ ...s, text: s.text.slice(a - pos, b - pos), mark: true });
      if (b < end) out.push({ ...s, text: s.text.slice(b - pos) });
    }
    pos = end;
  }
  return out;
}

export function segments(text: string, lang: Lang, range?: [number, number]): Seg[] {
  const segs = tokenize(text, lang);
  return range ? applyMark(segs, range) : segs;
}

/** Changed span of a replaced line: what is left after trimming the shared start and end. */
function changedRange(a: string, b: string): { a: [number, number]; b: [number, number] } | null {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const ra: [number, number] = [p, a.length - s];
  const rb: [number, number] = [p, b.length - s];
  // A line that is changed end to end, or only trimmed to nothing, gets no marks.
  if ((ra[0] === 0 && ra[1] === a.length) || (rb[0] === 0 && rb[1] === b.length)) return null;
  return { a: ra, b: rb };
}

/** Word-level changed ranges for each line of a hunk that replaces another line. */
export function hunkMarks(hunk: Hunk): Map<DiffLine, [number, number]> {
  const marks = new Map<DiffLine, [number, number]>();
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.min(dels.length, adds.length); i++) {
      const d = dels[i]!;
      const a = adds[i]!;
      const r = changedRange(d.content, a.content);
      if (!r) continue;
      if (r.a[1] > r.a[0]) marks.set(d, r.a);
      if (r.b[1] > r.b[0]) marks.set(a, r.b);
    }
    dels = [];
    adds = [];
  };
  for (const line of hunk.lines) {
    if (line.type === 'del') {
      if (adds.length) flush();
      dels.push(line);
    } else if (line.type === 'add') {
      adds.push(line);
    } else {
      flush();
    }
  }
  flush();
  return marks;
}
