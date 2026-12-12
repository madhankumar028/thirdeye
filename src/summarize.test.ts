import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeFile, uiChanges, uiOverview } from './summarize.js';
import type { FileDiff } from './types.js';

const file = (over: Partial<FileDiff>): FileDiff => ({
  path: 'src/a.tsx',
  oldPath: 'src/a.tsx',
  newPath: 'src/a.tsx',
  status: 'modified',
  binary: false,
  additions: 2,
  deletions: 1,
  hunks: [],
  ...over,
});

test('describes the size of a change in plain words', () => {
  assert.equal(describeFile(file({})), '2 lines added, 1 line removed.');
  assert.equal(describeFile(file({ status: 'added', additions: 1, deletions: 0 })), 'New file, 1 line.');
  assert.equal(describeFile(file({ status: 'deleted', additions: 0, deletions: 9 })), 'File deleted, 9 lines removed.');
  assert.equal(describeFile(file({ binary: true })), 'A binary file changed.');
  assert.equal(describeFile(file({ status: 'renamed', oldPath: 'src/old.tsx', additions: 0, deletions: 0 })), 'Renamed from src/old.tsx, content unchanged.');
  assert.equal(describeFile(file({ status: 'renamed', oldPath: 'src/old.tsx' })), 'Renamed from src/old.tsx, with 2 lines added and 1 line removed.');
});

test('adds what thirdeye knows about React and Tailwind, and nothing it does not', () => {
  const f = file({
    frontend: {
      components: [
        { name: 'Button', status: 'modified', line: 3, props: [], propsAdded: ['disabled'], propsRemoved: ['loading', 'size'] },
        { name: 'Icon', status: 'added', line: 20, props: [], propsAdded: [], propsRemoved: [] },
        { name: 'Card', status: 'modified', line: 30, props: [], propsAdded: [], propsRemoved: [] },
      ],
      classChanges: [
        { component: 'Button', element: 'button', kind: 'changed', line: 5, side: 'new', added: ['p-4', 'flex'], removed: ['p-2'], replaced: [], conflicts: [], arbitrary: [] },
      ],
    },
    security: [{ rule: 'r', title: 't', owasp: 'o', severity: 'high', line: 1, snippet: '', advice: '' }],
    risks: [{ rule: 'r', title: 't', severity: 'low', line: 1, snippet: '', advice: '' }],
  });
  assert.equal(
    describeFile(f),
    '2 lines added, 1 line removed. Button: new prop disabled; removed props loading, size. New component Icon. Component Card changed. Styling: 2 Tailwind classes added, 1 removed.',
  );
  // No analysis, no claims.
  assert.equal(describeFile(file({ path: 'README.md' })), '2 lines added, 1 line removed.');
});

test('a long component list is cut short', () => {
  const components = ['A', 'B', 'C', 'D', 'E'].map((name) => ({ name, status: 'added' as const, line: 1, props: [], propsAdded: [], propsRemoved: [] }));
  const out = describeFile(file({ frontend: { components, classChanges: [] } }));
  assert.match(out, /New component C\. 2 more components changed\./);
  assert.doesNotMatch(out, /New component D/);
});

test('summarises each changed component in plain words, without guessing what it means for users', () => {
  const f = file({
    path: 'ui/Button.tsx',
    frontend: {
      components: [
        { name: 'Button', status: 'modified', line: 3, props: [], propsAdded: ['disabled'], propsRemoved: ['size'] },
        { name: 'Icon', status: 'added', line: 20, props: ['name', 'size?'], propsAdded: [], propsRemoved: [] },
        { name: 'Old', status: 'removed', line: 9, props: [], propsAdded: [], propsRemoved: [] },
        { name: 'Card', status: 'modified', line: 30, props: [], propsAdded: [], propsRemoved: [] },
      ],
      classChanges: [
        { component: 'Button', element: 'button', kind: 'changed', line: 5, side: 'new', added: ['p-4', 'flex'], removed: ['p-2'], replaced: [], conflicts: [], arbitrary: [] },
        { component: 'Button', element: 'span', kind: 'changed', line: 7, side: 'new', added: ['gap-1'], removed: [], replaced: [], conflicts: [], arbitrary: [] },
        { component: 'Badge', element: 'span', kind: 'changed', line: 40, side: 'new', added: ['rounded'], removed: ['rounded-sm'], replaced: [], conflicts: [], arbitrary: [] },
        { component: null, element: 'div', kind: 'changed', line: 50, side: 'new', added: ['mt-2'], removed: [], replaced: [], conflicts: [], arbitrary: [] },
        { component: 'Quiet', element: 'div', kind: 'changed', line: 60, side: 'new', added: [], removed: [], replaced: [], conflicts: [], arbitrary: [] },
      ],
    },
  });
  const by = Object.fromEntries(uiChanges([f, file({ path: 'README.md' })]).map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(by), ['Button', 'Icon', 'Old', 'Card', 'Badge']);
  assert.equal(by.Button!.facts, 'New prop disabled; removed prop size; restyled: 3 classes added, 1 removed.');
  assert.equal(by.Icon!.facts, 'New component with 2 props: name, size?.');
  assert.equal(by.Old!.facts, 'Component removed.');
  assert.equal(by.Old!.side, 'old');
  assert.equal(by.Card!.facts, 'Code inside it changed.');
  assert.equal(by.Badge!.facts, 'Restyled: 1 class added, 1 removed.'); // styling-only change to a component not otherwise listed
  assert.equal(by.Badge!.line, 40);
});

test('overview says what the change does to components and what could break, from usage counts', () => {
  const comp = (name: string, status: 'added' | 'removed' | 'modified', extra: object = {}) => ({
    name, status, line: 1, props: [], propsAdded: [], propsRemoved: [], ...extra,
  });
  const ov = uiOverview([
    file({ path: 'a/Button.tsx', frontend: { classChanges: [], components: [
      comp('Button', 'modified', { propsAdded: ['label', 'tone?'], propsRemoved: ['size'], usedIn: 4 }),
      comp('Spinner', 'added'),
    ] } }),
    file({ path: 'a/Card.tsx', frontend: { classChanges: [], components: [
      comp('Card', 'modified', { propsAdded: ['dense'], usedIn: 0 }),
      comp('Modal', 'removed', { usedIn: 2 }),
      comp('CardBody', 'added'),
    ] } }),
    file({ path: 'a/Plain.tsx', frontend: { classChanges: [], components: [comp('Plain', 'modified', { usedIn: 9 })] } }),
  ]);
  assert.equal(ov.headline, 'Adds 2 new components in 2 files, changes 3 existing components (2 with new or removed props), removes 1 component.');
  assert.deepEqual(ov.checks.map((c) => [c.severity, c.text]), [
    ['high', 'Modal was removed but 2 other files still mention it.'],
    ['medium', 'Button now requires prop label; 4 other files use it. Check each one passes it.'],
    ['medium', 'Button lost prop size; 4 other files use it. Check none still pass it.'],
  ]); // Card is used nowhere, Plain has no prop change: nothing to check
  assert.deepEqual(ov.changed.map((c) => c.name), ['Button', 'Card', 'Plain']);
  assert.deepEqual(ov.added, [{ path: 'a/Button.tsx', names: ['Spinner'] }, { path: 'a/Card.tsx', names: ['CardBody'] }]);
});

test('overview of a change with no React components is empty', () => {
  const ov = uiOverview([file({ path: 'README.md' })]);
  assert.equal(ov.checks.length + ov.changed.length + ov.added.length + ov.removed.length, 0);
});

import { reviewVerdict } from './summarize.js';
import type { DiffResponse, RiskFlag, TestsResult } from './types.js';

const riskFlag = (severity: RiskFlag['severity']): RiskFlag => ({ rule: 'r', title: 't', severity, line: 1, snippet: '', advice: 'a' });
const diffWith = (flags: RiskFlag[], security: { severity: 'high' | 'medium' | 'low' }[] = []): DiffResponse =>
  ({
    files: [{ path: 'a.ts', risks: flags, security: security.map((s) => ({ ...s, rule: 's', title: 's', owasp: '', line: 1, snippet: '', advice: '' })) }],
  }) as unknown as DiffResponse;
const testsDone = (verdict: string, extra: object = {}): TestsResult =>
  ({ status: 'done', startedAt: '', finishedAt: '', tests: { status: 'ok', verdict, newlyFailing: ['x', 'y'], flaky: ['z'], ...extra } }) as unknown as TestsResult;

test('verdict: nothing flagged says so without claiming the change is correct', () => {
  const v = reviewVerdict(diffWith([]), null, null);
  assert.equal(v.tone, 'quiet');
  assert.equal(v.headline, 'Nothing flagged');
  assert.match(v.parts.join(' '), /not a proof/);
});

test('verdict: medium and low flags are worth a look, high ones need attention', () => {
  assert.equal(reviewVerdict(diffWith([riskFlag('medium'), riskFlag('low')]), null, null).tone, 'look');
  const v = reviewVerdict(diffWith([riskFlag('high'), riskFlag('medium'), riskFlag('medium')]), null, null);
  assert.equal(v.tone, 'attention');
  assert.deepEqual(v.parts, ['1 high flag', '2 medium flags']);
});

test('verdict: a high security finding needs attention, a low one does not', () => {
  assert.equal(reviewVerdict(diffWith([], [{ severity: 'high' }]), null, null).tone, 'attention');
  const low = reviewVerdict(diffWith([], [{ severity: 'low' }]), null, null);
  assert.equal(low.tone, 'look');
  assert.deepEqual(low.parts, ['1 security finding']);
});

test('verdict: tests that newly fail lead the list and need attention; flaky and running do not', () => {
  const bad = reviewVerdict(diffWith([riskFlag('low')]), testsDone('regression'), null);
  assert.equal(bad.tone, 'attention');
  assert.deepEqual(bad.parts, ['2 tests newly failing', '1 low flag']);
  assert.equal(reviewVerdict(diffWith([]), testsDone('flaky'), null).tone, 'look');
  assert.equal(reviewVerdict(diffWith([]), { status: 'running', startedAt: '', command: 'x' }, null).tone, 'look');
  assert.equal(reviewVerdict(diffWith([]), { status: 'disabled' }, null).tone, 'quiet');
  const pass = reviewVerdict(diffWith([]), testsDone('clean'), null);
  assert.equal(pass.tone, 'look');
  assert.deepEqual(pass.parts, ['tests pass']);
});

test('verdict: new type or lint problems need attention', () => {
  const checks = { status: 'done', startedAt: '', finishedAt: '', tools: [], problems: [{}, {}] } as never;
  const v = reviewVerdict(diffWith([]), null, checks);
  assert.equal(v.tone, 'attention');
  assert.deepEqual(v.parts, ['2 new type/lint problems']);
});
