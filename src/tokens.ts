import { children, parseSource } from './frontend.js';
import type { FileDiff, RiskFlag } from './types.js';

// Design-token drift, by fixed rules (no model). A "token" is a named colour the project defines once:
// a CSS custom property (`--color-brand: #3b82f6`) or a colour in tailwind.config's `colors`. Two flags:
//   token-drift    added code writes a colour by hand that is, or is almost, one of those tokens
//   token-changed  a token's value changed or the token was removed, so everything using it moves too
// Both prefer silence: unknown colours are never flagged, and neither are white, black or transparent.

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface Token {
  /** The name a developer would use, e.g. "--color-brand" or "brand-500". */
  name: string;
  value: string;
  color: Rgba;
  /** Where it is defined. */
  source: string;
}

export interface TokenSet {
  colors: Token[];
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function hexToRgba(hex: string): Rgba | null {
  if (![3, 4, 6, 8].includes(hex.length) || !/^[0-9a-f]+$/i.test(hex)) return null;
  const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex;
  const n = (i: number) => parseInt(full.slice(i, i + 2), 16);
  return { r: n(0), g: n(2), b: n(4), a: full.length === 8 ? Math.round((n(6) / 255) * 100) / 100 : 1 };
}

function hslToRgba(h: number, s: number, l: number, a: number): Rgba {
  const sat = clamp(s, 0, 100) / 100;
  const lig = clamp(l, 0, 100) / 100;
  const k = (n: number) => (n + (((h % 360) + 360) % 360) / 30) % 12;
  const f = (n: number) => lig - sat * Math.min(lig, 1 - lig) * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return { r: Math.round(f(0) * 255), g: Math.round(f(8) * 255), b: Math.round(f(4) * 255), a };
}

/** A colour literal as RGBA: #hex, rgb()/rgba() and hsl()/hsla() with plain numbers. Anything else is null. */
export function parseColor(text: string): Rgba | null {
  const t = text.trim();
  if (t.startsWith('#')) return hexToRgba(t.slice(1));
  const m = t.match(/^(rgba?|hsla?)\(\s*([^)]*)\)$/i);
  if (!m) return null;
  const parts = m[2]!.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;
  const nums = parts.map((p) => (/^-?\d*\.?\d+(%|deg)?$/.test(p) ? parseFloat(p) : NaN));
  if (nums.some(Number.isNaN)) return null;
  let alpha = nums[3] ?? 1;
  if (parts[3]?.endsWith('%')) alpha /= 100;
  if (/^rgb/i.test(m[1]!)) {
    if (parts.some((p, i) => i < 3 && p.endsWith('%'))) return null;
    return { r: clamp(Math.round(nums[0]!), 0, 255), g: clamp(Math.round(nums[1]!), 0, 255), b: clamp(Math.round(nums[2]!), 0, 255), a: alpha };
  }
  return hslToRgba(nums[0]!, nums[1]!, nums[2]!, alpha);
}

const distance = (x: Rgba, y: Rgba) => Math.hypot(x.r - y.r, x.g - y.g, x.b - y.b);
const sameAlpha = (x: Rgba, y: Rgba) => Math.abs(x.a - y.a) <= 0.02;
const exact = (x: Rgba, y: Rgba) => distance(x, y) === 0 && sameAlpha(x, y);
/** Close enough to be a typo or a hand-picked neighbour of the token, not a different colour. */
const NEAR = 8;

/** White, black and fully transparent are everywhere; matching them says nothing about the design system. */
function isNeutral(c: Rgba): boolean {
  if (c.a === 0) return true;
  return (c.r === 255 && c.g === 255 && c.b === 255) || (c.r === 0 && c.g === 0 && c.b === 0);
}

const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\([^)]*\)/g;
const CUSTOM_PROPERTY = /^\s*(--[\w-]+)\s*:\s*([^;}]+?)\s*(?:;|$)/;
const TOKEN_NAMESPACE = /^--(?:color|spacing|space|radius|font|text|shadow|size)(?:-|$)/;

// ---- reading tokens ---------------------------------------------------------------------------------------

/** Colour tokens in a stylesheet: every custom property whose value is a plain colour literal. */
export function tokensFromCss(text: string, source: string): Token[] {
  const out: Token[] = [];
  for (const line of text.split('\n')) {
    const m = line.match(CUSTOM_PROPERTY);
    if (!m) continue;
    const color = parseColor(m[2]!);
    if (color && !isNeutral(color)) out.push({ name: m[1]!, value: m[2]!, color, source });
  }
  return out;
}

type N = ReturnType<typeof parseSource>;
type Loose = Record<string, unknown> & { type?: string };
const asNode = (v: unknown): Loose | null => (v && typeof v === 'object' ? (v as Loose) : null);

function keyName(prop: Loose): string | null {
  const key = asNode(prop.key);
  if (!key || prop.computed) return null;
  if (key.type === 'Identifier') return String(key.name);
  if (key.type === 'StringLiteral' || key.type === 'NumericLiteral') return String(key.value);
  return null;
}

/** "brand" + "500" → "brand-500"; a DEFAULT key is the group itself. */
function tokenName(prefix: string, key: string): string {
  if (key === 'DEFAULT') return prefix;
  return prefix ? `${prefix}-${key}` : key;
}

function flatten(obj: Loose, prefix: string, source: string, out: Token[]) {
  for (const raw of (obj.properties as unknown[]) ?? []) {
    const prop = asNode(raw);
    if (!prop || prop.type !== 'ObjectProperty') continue;
    const key = keyName(prop);
    const value = asNode(prop.value);
    if (key === null || !value) continue;
    const name = tokenName(prefix, key);
    if (value.type === 'StringLiteral') {
      const color = parseColor(String(value.value));
      if (color && !isNeutral(color)) out.push({ name, value: String(value.value), color, source });
    } else if (value.type === 'ObjectExpression') flatten(value, name, source, out);
  }
}

/** Colour tokens from tailwind.config's `colors` (and `extend.colors`). Values that are not plain literals are ignored. */
export function tokensFromTailwindConfig(code: string, source: string): Token[] {
  const out: Token[] = [];
  let root: N;
  try {
    root = parseSource(code, source);
  } catch {
    return out;
  }
  const visit = (node: N) => {
    const n = node as unknown as Loose;
    if (n.type === 'ObjectProperty' && keyName(n) === 'colors') {
      const value = asNode(n.value);
      if (value?.type === 'ObjectExpression') flatten(value, '', source, out);
    }
    for (const c of children(node)) visit(c);
  };
  visit(root);
  return out;
}

// ---- flags ------------------------------------------------------------------------------------------------

const STYLE_OR_SCRIPT = /\.(css|scss|sass|less|jsx|tsx|js|mjs|cjs|ts|mts|cts|vue|svelte)$/i;
const CSS_LIKE = /\.(css|scss|sass|less)$/i;
const SKIP_PATH =
  /\.d\.ts$|(^|\/)tailwind\.config\.|(^|\/)(__tests__|__mocks__|tests?|spec|e2e|cypress)\/|\.(test|spec|e2e|stories)\.[cm]?[jt]sx?$/i;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/;

/** The colour literals on a line that a developer wrote by hand: not a token definition, a comment or a var() fallback. */
function handWrittenColors(path: string, line: string): { text: string; color: Rgba }[] {
  if (COMMENT_LINE.test(line) || CUSTOM_PROPERTY.test(line)) return [];
  const bare = line.replace(/var\([^)]*\)/g, '');
  const css = CSS_LIKE.test(path);
  // In a stylesheet only a declaration holds a colour (`#add {` is a selector); in code, a short #abc is as
  // likely an anchor as a colour, so only 6- and 8-digit hex counts there.
  if (css && !bare.includes(':')) return [];
  const afterColon = css ? bare.slice(bare.indexOf(':') + 1) : bare;
  const out: { text: string; color: Rgba }[] = [];
  for (const m of afterColon.matchAll(COLOR_LITERAL)) {
    const text = m[0];
    if (!css && text.startsWith('#') && text.length !== 7 && text.length !== 9) continue;
    const color = parseColor(text);
    if (color && !isNeutral(color)) out.push({ text, color });
  }
  return out;
}

function driftFlags(file: FileDiff, added: Map<number, string>, tokens: TokenSet): RiskFlag[] {
  const flags: RiskFlag[] = [];
  if (!tokens.colors.length) return flags;
  const seen = new Set<string>();
  for (const [line, text] of added) {
    for (const { text: literal, color } of handWrittenColors(file.path, text)) {
      const key = `${line}:${literal.toLowerCase()}`;
      if (seen.has(key)) continue;
      const same = tokens.colors.filter((t) => exact(t.color, color));
      const near = same.length ? [] : tokens.colors.filter((t) => sameAlpha(t.color, color) && distance(t.color, color) <= NEAR);
      const hits = same.length ? same : near;
      if (!hits.length) continue;
      seen.add(key);
      const names = [...new Set(hits.map((t) => t.name))].slice(0, 2).join(' or ');
      flags.push({
        rule: 'token-drift',
        title: same.length
          ? `${literal} is already the design token ${names}`
          : `${literal} is almost the design token ${names} (${hits[0]!.value})`,
        severity: 'medium',
        line,
        snippet: text.trim().length > 200 ? `${text.trim().slice(0, 197)}...` : text.trim(),
        advice: same.length
          ? `Use the token instead of the raw value (defined in ${hits[0]!.source}), so a later change to the token reaches this code.`
          : `Probably a typo or a hand-picked shade of the token (defined in ${hits[0]!.source}). Use the token, or add a new one on purpose.`,
      });
    }
  }
  return flags;
}

interface Decl {
  value: string;
  line: number;
}

/** Token changes inside one stylesheet's diff: values that changed and tokens that went away. */
function changeFlags(file: FileDiff): RiskFlag[] {
  const removed = new Map<string, Decl>();
  const added = new Map<string, Decl>();
  for (const h of file.hunks) {
    for (const l of h.lines) {
      if (l.type === 'context') continue;
      const m = l.content.match(CUSTOM_PROPERTY);
      if (!m) continue;
      const [, name, value] = m as unknown as [string, string, string];
      const isToken = TOKEN_NAMESPACE.test(name) || parseColor(value) !== null;
      if (!isToken) continue;
      if (l.type === 'del') removed.set(name, { value, line: 0 });
      else if (l.newNo !== undefined) added.set(name, { value, line: l.newNo });
    }
  }
  const flags: RiskFlag[] = [];
  const addedValues = new Set([...added.values()].map((d) => d.value));
  for (const [name, before] of removed) {
    const after = added.get(name);
    if (after && after.value !== before.value) {
      flags.push({
        rule: 'token-changed',
        title: `Design token ${name} changed: ${before.value} → ${after.value}`,
        severity: 'medium',
        line: after.line,
        snippet: `${name}: ${after.value};`,
        advice: 'Everything that uses this token changes with it. Check the screens it appears on, not just this file.',
      });
    } else if (!after && !addedValues.has(before.value)) {
      // A removed token whose value reappears under another name is a rename, which is not worth a flag.
      const first = file.hunks.flatMap((h) => h.lines).find((l) => l.type !== 'del' && l.newNo !== undefined);
      flags.push({
        rule: 'token-changed',
        title: `Design token ${name} removed`,
        severity: 'medium',
        line: first?.newNo ?? 0,
        snippet: `${name}: ${before.value};`,
        advice: `Search for var(${name}) (and its Tailwind class): anything still using it silently loses its value.`,
      });
    }
  }
  return flags;
}

/** Token flags for one changed file. `tokens` is what the project defines; without it only token changes are found. */
export function tokenFlags(file: FileDiff, added: Map<number, string>, tokens: TokenSet | undefined): RiskFlag[] {
  if (file.binary || file.status === 'deleted' || SKIP_PATH.test(file.path) || !STYLE_OR_SCRIPT.test(file.path)) return [];
  const flags = CSS_LIKE.test(file.path) ? changeFlags(file) : [];
  if (tokens) flags.push(...driftFlags(file, added, tokens));
  return flags;
}
