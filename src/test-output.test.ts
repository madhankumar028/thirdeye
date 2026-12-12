import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTestOutput } from './test-output.js';

// Captured from `node --test` (Node 20) on a file with a failing test, a failing nested test and a skipped test.
const NODE_TAP = `TAP version 13
# Subtest: cart
    # Subtest: adds items
    ok 1 - adds items
      ---
      duration_ms: 0.38
      ...
    # Subtest: total is right
    not ok 2 - total is right
      ---
      duration_ms: 0.63
      failureType: 'testCodeFailure'
      error: |-
        Expected values to be strictly equal:
      ...
    # Subtest: coupons
        # Subtest: applies 10%
        not ok 1 - applies 10%
          ---
          failureType: 'testCodeFailure'
          ...
        1..1
    not ok 3 - coupons
      ---
      type: 'suite'
      failureType: 'subtestsFailed'
      error: '1 subtest failed'
      ...
    1..3
not ok 1 - cart
  ---
  type: 'suite'
  failureType: 'subtestsFailed'
  ...
ok 2 - top level ok
  ---
  ...
ok 3 - skipped one # SKIP
  ---
  ...
1..3
# tests 5
# pass 2
# fail 2
`;

test('reads failed tests from node:test TAP output, leaving out suites that only contain failures', () => {
  const r = parseTestOutput(NODE_TAP);
  assert.equal(r.runner, 'tap');
  assert.deepEqual(r.failed, ['cart > total is right', 'cart > coupons > applies 10%']);
  assert.equal(r.passed, 2);
  assert.equal(r.details?.['cart > total is right'], 'Expected values to be strictly equal:');
});

test('TAP: keeps the assertion message of a failed test, several lines of it, clipped', () => {
  const r = parseTestOutput(
    [
      'not ok 1 - discount',
      '  ---',
      "  failureType: 'testCodeFailure'",
      '  error: |-',
      '    Expected values to be strictly equal:',
      '    ',
      '    10 !== 90',
      '    ',
      "  code: 'ERR_ASSERTION'",
      '  ...',
      "not ok 2 - inline",
      '  ---',
      "  error: 'boom happened'",
      '  ...',
      'not ok 3 - no message',
    ].join('\n'),
  );
  assert.deepEqual(r.details, { discount: 'Expected values to be strictly equal:\n10 !== 90', inline: 'boom happened' });
});

test('TAP: skipped and todo tests do not count, plain TAP from other tools works', () => {
  const r = parseTestOutput('TAP version 13\nok 1 - fine\nnot ok 2 - broken\nnot ok 3 - later # TODO\nnot ok 4 - skipped # SKIP no db\n# pass 1\n# fail 1\n');
  assert.deepEqual(r.failed, ['broken']);
});

test('reads failed tests from node:test spec output, without the repeated summary or parent suites', () => {
  const r = parseTestOutput(
    [
      '▶ cart',
      '  ✔ adds items (0.369ms)',
      '  ✖ total is right (0.645ms)',
      '    AssertionError [ERR_ASSERTION]: Expected values to be strictly equal',
      '  ▶ coupons',
      '    ✖ applies 10% (0.127ms)',
      '  ✖ coupons (0.5ms)',
      '✖ cart (2.5ms)',
      '',
      'ℹ tests 4',
      '✖ failing tests:',
      '',
      'test at a.test.js:5:3',
      '✖ total is right (0.645ms)',
    ].join('\n'),
  );
  assert.equal(r.runner, 'node-spec');
  assert.deepEqual(r.failed, ['cart > total is right', 'cart > coupons > applies 10%']);
});

// Jest and Vitest output below is written from their documented formats, not captured from a real run.
test('reads failed tests from Jest output', () => {
  const r = parseTestOutput(
    [
      'FAIL src/cart.test.js',
      '  cart',
      '    ✕ total is right (4 ms)',
      '',
      '  ● cart › total is right',
      '',
      '    expect(received).toBe(expected)',
      '',
      '  ● Console',
      '',
      'FAIL src/broken.test.js',
      '  ● Test suite failed to run',
      '',
      'Tests:       1 failed, 2 passed, 3 total',
    ].join('\n'),
  );
  assert.equal(r.runner, 'jest');
  assert.deepEqual(r.failed, ['cart › total is right', 'src/broken.test.js: Test suite failed to run']);
  assert.equal(r.passed, 2);
});

test('reads failed tests from Vitest output', () => {
  const r = parseTestOutput(
    [' ❯ src/cart.test.ts (3 tests | 1 failed)', ' FAIL  src/cart.test.ts > cart > total is right', 'AssertionError: expected 4 to be 5', ' Tests  1 failed | 2 passed (3)'].join('\n'),
  );
  assert.equal(r.runner, 'vitest');
  assert.deepEqual(r.failed, ['src/cart.test.ts > cart > total is right']);
  assert.equal(r.passed, 2);
});

test('colour codes are ignored, and output from an unknown runner gives no names', () => {
  const coloured = '\u001b[31mnot ok 1 - broken\u001b[0m\n';
  assert.deepEqual(parseTestOutput(coloured).failed, ['broken']);
  const other = parseTestOutput('Ran 3 tests\nFAILED (failures=1)\n');
  assert.deepEqual(other, { runner: 'unknown', failed: [], passed: null });
});

test('names are de-duplicated, cleaned and capped', () => {
  const many = Array.from({ length: 300 }, (_, i) => `not ok ${i + 1} - t${i}`).join('\n');
  assert.equal(parseTestOutput(many).failed.length, 200);
  assert.deepEqual(parseTestOutput('not ok 1 - same\nnot ok 2 - same\n').failed, ['same']);
  assert.equal(parseTestOutput(`not ok 1 - ${'x'.repeat(1000)}\n`).failed[0]!.length, 300);
});
