import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupFlags, type Placed } from './risk-groups.js';
import type { RiskFlag, Severity } from './types.js';

const flag = (rule: string, line: number, severity: Severity = 'medium', advice = 'same advice'): RiskFlag => ({
  rule,
  title: `${rule} at ${line}`,
  severity,
  line,
  snippet: '',
  advice,
});
const at = (path: string, f: RiskFlag): Placed => ({ path, flag: f });

test('three or more flags of one rule in one file become one group, in line order', () => {
  const items = [at('a.css', flag('token-changed', 9)), at('a.css', flag('token-changed', 3)), at('a.css', flag('token-changed', 5))];
  const out = groupFlags(items);
  assert.equal(out.length, 1);
  const g = out[0]!;
  assert.equal(g.kind, 'group');
  if (g.kind !== 'group') return;
  assert.equal(g.title, '3 design tokens changed');
  assert.deepEqual(g.items.map((i) => i.flag.line), [3, 5, 9]);
  assert.equal(g.advice, 'same advice');
});

test('two flags, other files and other rules stay separate rows', () => {
  const items = [
    at('a.css', flag('token-changed', 1)),
    at('a.css', flag('token-changed', 2)),
    at('b.css', flag('token-changed', 3)),
    at('a.css', flag('todo-added', 4)),
  ];
  const out = groupFlags(items);
  assert.equal(out.length, 4);
  assert.ok(out.every((e) => e.kind === 'one'));
});

test('a group takes the worst severity and sorts ahead of milder single rows', () => {
  const items = [
    at('x.ts', flag('todo-added', 1, 'low')),
    at('y.ts', flag('debug-leftover', 1, 'low')),
    at('y.ts', flag('debug-leftover', 2, 'high')),
    at('y.ts', flag('debug-leftover', 3, 'low')),
  ];
  const out = groupFlags(items);
  assert.equal(out[0]!.kind, 'group');
  if (out[0]!.kind === 'group') assert.equal(out[0]!.severity, 'high');
  assert.equal(out[1]!.kind, 'one');
});

test('advice is shared only when every flag in the group has the same text', () => {
  const same = groupFlags([1, 2, 3].map((n) => at('a.ts', flag('r', n))));
  const mixed = groupFlags([1, 2, 3].map((n) => at('a.ts', flag('r', n, 'low', `advice ${n}`))));
  assert.equal(same[0]!.kind === 'group' && same[0]!.advice, 'same advice');
  assert.equal(mixed[0]!.kind === 'group' && mixed[0]!.advice, null);
});

test('an unknown rule falls back to the first title, and nothing is lost or duplicated', () => {
  const items = [1, 2, 3, 4].map((n) => at('a.ts', flag('brand-new-rule', n)));
  const out = groupFlags(items);
  assert.equal(out.length, 1);
  if (out[0]!.kind === 'group') {
    assert.match(out[0]!.title, /\(\+3 more like it\)/);
    assert.equal(out[0]!.items.length, 4);
  }
  assert.deepEqual(groupFlags([]), []);
});
