import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseColor, tokenFlags, tokensFromCss, tokensFromTailwindConfig, type TokenSet } from './tokens.js';
import type { DiffLine, FileDiff } from './types.js';

function file(path: string, lines: DiffLine[], status: FileDiff['status'] = 'modified'): FileDiff {
  return {
    path,
    oldPath: status === 'added' ? null : path,
    newPath: path,
    status,
    binary: false,
    additions: lines.filter((l) => l.type === 'add').length,
    deletions: lines.filter((l) => l.type === 'del').length,
    hunks: [{ header: '', oldStart: 1, oldLines: 0, newStart: 1, newLines: 0, section: '', lines }],
  };
}
const add = (content: string, n: number): DiffLine => ({ type: 'add', content, newNo: n });
const del = (content: string, n: number): DiffLine => ({ type: 'del', content, oldNo: n });

const tokens: TokenSet = {
  colors: [
    ...tokensFromCss(':root {\n  --color-brand: #3b82f6;\n  --color-danger: rgb(220, 38, 38);\n}', 'src/theme.css'),
    ...tokensFromTailwindConfig("module.exports = { theme: { extend: { colors: { accent: { DEFAULT: '#f59e0b', 700: '#b45309' } } } } };", 'tailwind.config.js'),
  ],
};

function flagsFor(path: string, contents: string[], t: TokenSet | null = tokens) {
  const lines = contents.map((c, i) => add(c, i + 1));
  const added = new Map(lines.map((l) => [l.newNo!, l.content]));
  return tokenFlags(file(path, lines), added, t ?? undefined);
}

test('parses hex, rgb and hsl colours and rejects the rest', () => {
  assert.deepEqual(parseColor('#3B82F6'), { r: 59, g: 130, b: 246, a: 1 });
  assert.deepEqual(parseColor('#fff'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor('rgb(220 38 38 / 50%)'), { r: 220, g: 38, b: 38, a: 0.5 });
  assert.deepEqual(parseColor('hsl(0, 100%, 50%)'), { r: 255, g: 0, b: 0, a: 1 });
  for (const bad of ['#12345', '#zzz', 'red', 'var(--x)', 'rgb(10%, 20%, 30%)', 'oklch(0.5 0.2 200)', 'rgb(1, 2)']) {
    assert.equal(parseColor(bad), null, bad);
  }
});

test('reads tokens from css custom properties and tailwind colours', () => {
  const names = tokens.colors.map((t) => t.name).sort();
  assert.deepEqual(names, ['--color-brand', '--color-danger', 'accent', 'accent-700']);
});

test('ignores tokens that are not plain colours, white or black', () => {
  const css = tokensFromCss('--color-x: var(--y);\n--color-w: #fff;\n--color-k: #000000;\n--gap: 4px;\n--c: oklch(0.5 0.2 200);', 'a.css');
  assert.deepEqual(css, []);
  assert.deepEqual(tokensFromTailwindConfig('this is not ( valid', 'tailwind.config.js'), []);
});

test('flags a hand-written colour that is already a token', () => {
  const [f, ...rest] = flagsFor('src/Button.tsx', ['const style = { color: "#3B82F6" };']);
  assert.equal(rest.length, 0);
  assert.equal(f!.rule, 'token-drift');
  assert.match(f!.title, /already the design token --color-brand/);
  assert.equal(f!.line, 1);
});

test('finds a token behind a class, rgb() or a tailwind config colour', () => {
  assert.match(flagsFor('src/A.tsx', ['<div className="bg-[#3b82f6] p-2" />'])[0]!.title, /--color-brand/);
  assert.match(flagsFor('src/a.css', ['  border-color: rgb(220, 38, 38);'])[0]!.title, /--color-danger/);
  assert.match(flagsFor('src/A.tsx', ["const c = '#f59e0b';"])[0]!.title, /accent/);
});

test('flags a colour that is almost a token, not one that is far away', () => {
  const near = flagsFor('src/A.tsx', ["const c = '#3b82f8';"]);
  assert.match(near[0]!.title, /almost the design token --color-brand \(#3b82f6\)/);
  assert.deepEqual(flagsFor('src/A.tsx', ["const c = '#3b9af6';"]), []);
  assert.deepEqual(flagsFor('src/A.tsx', ["const c = '#10b981';"]), []);
});

test('leaves safe look-alikes alone', () => {
  const quiet: [string, string][] = [
    ['src/A.tsx', "const c = '#ffffff';"], // white is everywhere
    ['src/A.tsx', "const c = '#000000';"],
    ['src/a.css', '  color: var(--color-brand, #3b82f6);'], // a fallback inside var()
    ['src/a.css', '#add { margin: 0 }'], // an id selector that happens to be valid hex
    ['src/A.tsx', '<a href="#add">top</a>'], // an anchor
    ['src/a.css', '  --color-brand-copy: #3b82f6;'], // a definition, not a use
    ['src/A.tsx', '// the brand colour is #3b82f6'], // a comment
    ['src/A.test.tsx', "expect(c).toBe('#3b82f6');"], // tests
    ['src/A.stories.tsx', "const c = '#3b82f6';"],
    ['tailwind.config.js', "colors: { brand: '#3b82f6' }"],
    ['README.md', 'brand is #3b82f6'],
    ['src/A.tsx', "const c = '#3b82f6'.length;".replace('#3b82f6', 'plain')],
  ];
  for (const [path, line] of quiet) assert.deepEqual(flagsFor(path, [line]), [], `${path}: ${line}`);
});

test('without project tokens a colour is never flagged', () => {
  assert.deepEqual(flagsFor('src/A.tsx', ["const c = '#3b82f6';"], null), []);
  assert.deepEqual(flagsFor('src/A.tsx', ["const c = '#3b82f6';"], { colors: [] }), []);
});

test('reports a token whose value changed, and one that was removed', () => {
  const changed = tokenFlags(
    file('src/theme.css', [del('  --color-brand: #3b82f6;', 2), add('  --color-brand: #2563eb;', 2)]),
    new Map([[2, '  --color-brand: #2563eb;']]),
    undefined,
  );
  assert.equal(changed.length, 1);
  assert.equal(changed[0]!.rule, 'token-changed');
  assert.match(changed[0]!.title, /--color-brand changed: #3b82f6 → #2563eb/);
  assert.equal(changed[0]!.line, 2);

  const removed = tokenFlags(file('src/theme.css', [del('  --color-danger: #dc2626;', 3), add('  --color-ok: #16a34a;', 3)]), new Map(), undefined);
  assert.equal(removed.length, 1);
  assert.match(removed[0]!.title, /--color-danger removed/);
});

test('a renamed token, a new token and an unrelated variable are not flagged', () => {
  const renamed = tokenFlags(file('a.css', [del('--color-primary: #3b82f6;', 1), add('--color-brand: #3b82f6;', 1)]), new Map(), undefined);
  assert.deepEqual(renamed, []);
  assert.deepEqual(tokenFlags(file('a.css', [add('--color-new: #123456;', 1)]), new Map(), undefined), []);
  assert.deepEqual(tokenFlags(file('a.css', [del('--tw-ring: 1px;', 1), add('--tw-ring: 2px;', 1)]), new Map(), undefined), []);
  assert.deepEqual(tokenFlags(file('a.tsx', [del('--color-a: #111111;', 1), add('--color-a: #222222;', 1)]), new Map(), undefined), []);
});
