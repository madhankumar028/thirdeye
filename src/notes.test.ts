import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseNotes, reconcileNotes, sessionClosed } from './notes.js';

const base = { version: 1, writtenAt: '2026-12-12T10:00:00Z' };
const text = (o: unknown) => JSON.stringify(o);

test('reads a good notes file and clips and cleans what it keeps', () => {
  const r = parseNotes(
    text({
      ...base,
      summary: 'Adds a review loop.',
      files: {
        './src/a.ts': {
          what: '  Adds a retry.  ',
          why: 'The API times out.',
          unsure: 'Not tried on a slow network.',
          lines: [{ line: 9, note: 'later' }, { line: 3, note: 'earlier' }, { line: 0, note: 'bad' }, { line: 2.5, note: 'bad' }, { line: 4 }],
        },
      },
    }),
  );
  assert.equal(r.status, 'ready');
  if (r.status !== 'ready') return;
  assert.equal(r.summary, 'Adds a review loop.');
  const n = r.files['src/a.ts']!; // "./" is dropped
  assert.equal(n.what, 'Adds a retry.');
  assert.equal(n.why, 'The API times out.');
  assert.deepEqual(n.lines, [{ line: 3, note: 'earlier' }, { line: 9, note: 'later' }]);
  assert.equal(n.stale, false);
});

test('rejects files it cannot trust, with a reason a person can act on', () => {
  const cases: [string, RegExp][] = [
    ['not json', /not valid JSON/],
    ['[]', /JSON object/],
    [text({ ...base, version: 2, files: {} }), /"version": 1/],
    [text({ version: 1, files: {} }), /writtenAt/],
    [text({ version: 1, writtenAt: 'yesterday', files: {} }), /writtenAt/],
    [text({ ...base }), /"files"/],
    [text({ ...base, files: [] }), /"files"/],
  ];
  for (const [input, error] of cases) {
    const r = parseNotes(input);
    assert.equal(r.status, 'invalid', input);
    assert.match(r.status === 'invalid' ? r.error : '', error);
  }
});

test('drops entries without a usable "what", and clips long text', () => {
  const long = 'x'.repeat(1000);
  const r = parseNotes(text({ ...base, summary: long, files: { a: { what: '' }, b: 'text', c: null, d: { what: long }, e: { what: 'ok' } } }));
  assert.equal(r.status, 'ready');
  if (r.status !== 'ready') return;
  assert.equal(r.dropped, 3);
  assert.deepEqual(Object.keys(r.files).sort(), ['d', 'e']);
  assert.equal(r.files.d!.what.length, 400);
  assert.equal(r.summary!.length, 800);
});

test('control characters and markup in a note stay plain text', () => {
  const r = parseNotes(text({ ...base, files: { a: { what: 'Fine\u0000<img src=x onerror=alert(1)>\u0007' } } }));
  assert.equal(r.status, 'ready');
  // The UI renders text nodes, so markup is shown as typed; control characters are removed.
  if (r.status === 'ready') assert.equal(r.files.a!.what, 'Fine<img src=x onerror=alert(1)>');
});

test('a note is stale only when its file was edited after the note, and notes for other files are set aside', () => {
  const parsed = parseNotes(text({ ...base, files: { 'a.ts': { what: 'A' }, 'b.ts': { what: 'B' }, 'c.ts': { what: 'C' }, 'gone.ts': { what: 'G' } } }));
  const t = Date.parse(base.writtenAt);
  const mtimes: Record<string, number> = {
    'a.ts': t + 60_000, // edited a minute after the note
    'b.ts': t - 60_000, // untouched since
    'c.ts': t + 1_000, // within the grace period
  };
  const r = reconcileNotes(parsed, ['a.ts', 'b.ts', 'c.ts', 'd.ts'], (p) => mtimes[p] ?? null);
  assert.equal(r.status, 'ready');
  if (r.status !== 'ready') return;
  assert.deepEqual(Object.fromEntries(Object.entries(r.files).map(([k, v]) => [k, v.stale])), { 'a.ts': true, 'b.ts': false, 'c.ts': false });
  assert.deepEqual(r.unknownPaths, ['gone.ts']); // d.ts has no note, which is fine
});

test('an invalid file passes through reconcile unchanged', () => {
  const bad = parseNotes('nope');
  assert.deepEqual(reconcileNotes(bad, ['a'], () => null), bad);
});

test('keeps per-component notes with sensible names and clipped text, and drops the rest', () => {
  const r = parseNotes(
    text({
      ...base,
      files: {
        'a.tsx': { what: 'ok', components: { Button: 'Users can now see a disabled state.', 'bad name': 'x', Card: '', Icon: 42, Long: 'y'.repeat(500) } },
        'b.tsx': { what: 'ok', components: ['Button'] },
        'c.tsx': { what: 'ok', components: {} },
      },
    }),
  );
  assert.equal(r.status, 'ready');
  if (r.status !== 'ready') return;
  assert.deepEqual(Object.keys(r.files['a.tsx']!.components!), ['Button', 'Long']);
  assert.equal(r.files['a.tsx']!.components!.Long!.length, 300);
  assert.equal(r.files['b.tsx']!.components, undefined);
  assert.equal(r.files['c.tsx']!.components, undefined);
});

test('notes mostly about other files are reported as outdated, not shown as this change', () => {
  const files: Record<string, { what: string }> = {};
  for (let i = 0; i < 8; i++) files[`old${i}.ts`] = { what: 'from an earlier change' };
  files['a.ts'] = { what: 'A' };
  files['b.ts'] = { what: 'B' };
  const r = reconcileNotes(parseNotes(text({ ...base, summary: 'An older summary', files })), ['a.ts', 'b.ts', 'c.ts'], () => null);
  assert.deepEqual(r, { status: 'outdated', writtenAt: base.writtenAt, entries: 10, covered: 2 });
});

test('notes that fit the change are kept, even with a few extra entries', () => {
  const files = { 'a.ts': { what: 'A' }, 'b.ts': { what: 'B' }, 'c.ts': { what: 'C' }, 'gone.ts': { what: 'G' } };
  const r = reconcileNotes(parseNotes(text({ ...base, files })), ['a.ts', 'b.ts', 'c.ts'], () => null);
  assert.equal(r.status, 'ready');
  // Exactly half outside is still treated as this change's notes only when covered outnumber the rest.
  const half = reconcileNotes(parseNotes(text({ ...base, files: { 'a.ts': { what: 'A' }, 'x.ts': { what: 'X' } } })), ['a.ts'], () => null);
  assert.equal(half.status, 'ready');
});

test('the commit a note was written on ends the session once HEAD moves', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const ok = parseNotes(text({ ...base, head: a.toUpperCase(), files: { 'a.ts': { what: 'A' } } }));
  assert.equal(ok.status === 'ready' && ok.head, a);
  // Not a commit id: ignored, so such notes behave as before.
  const bad = parseNotes(text({ ...base, head: 'main', files: { 'a.ts': { what: 'A' } } }));
  assert.equal(bad.status === 'ready' && bad.head, undefined);
  assert.equal(sessionClosed(a, a), false);
  assert.equal(sessionClosed(a, b), true); // committed since: the review is over
  assert.equal(sessionClosed(undefined, b), false); // old notes without a head keep working
  assert.equal(sessionClosed(a, null), false); // no commits yet, cannot tell
});

test('a branch review is not closed by commits on the branch', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const r = parseNotes(text({ ...base, head: a, base: 'main', files: { 'a.ts': { what: 'A' } } }));
  assert.equal(r.status === 'ready' && r.base, 'main');
  assert.equal(sessionClosed(a, b, 'main'), false);
  assert.equal(sessionClosed(a, b), true);
  // A base that is not a plain ref name is ignored.
  const bad = parseNotes(text({ ...base, base: 'main; rm -rf /', files: { 'a.ts': { what: 'A' } } }));
  assert.equal(bad.status === 'ready' && bad.base, undefined);
});
