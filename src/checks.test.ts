import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { newProblems, parseEslintJson, parseTscOutput, runChecks, type RawProblem } from './checks.js';
import { getDiff } from './git.js';

const root = '/repo';

test('parses tsc output, including message chains and files outside the repo', () => {
  const out = [
    "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
    "src/b.tsx(10,1): error TS2345: Argument of type '{ x: number; }' is not assignable to parameter of type 'Props'.",
    "  Property 'y' is missing in type '{ x: number; }' but required in type 'Props'.",
    "../../node_modules/@types/foo/index.d.ts(1,1): error TS1005: ';' expected.",
    'Found 3 errors.',
  ].join('\n');
  const got = parseTscOutput(out, root, '/repo/packages/web');
  assert.equal(got.length, 2);
  assert.deepEqual(
    { file: got[0]!.file, line: got[0]!.line, column: got[0]!.column, code: got[0]!.code },
    { file: 'packages/web/src/a.ts', line: 3, column: 7, code: 'TS2322' },
  );
  assert.match(got[1]!.message, /\nProperty 'y' is missing/);
});

test('parses eslint JSON and drops "file ignored" notices', () => {
  const json = JSON.stringify([
    {
      filePath: '/repo/src/App.tsx',
      messages: [
        { ruleId: 'no-unused-vars', severity: 2, message: "'x' is assigned a value but never used.", line: 4, column: 7 },
        { ruleId: 'react-hooks/exhaustive-deps', severity: 1, message: 'Missing dependency', line: 9, column: 6 },
      ],
    },
    { filePath: '/repo/dist/out.js', messages: [{ ruleId: null, severity: 1, message: 'File ignored because of a matching ignore pattern.' }] },
    { filePath: '/repo/src/broken.ts', messages: [{ ruleId: null, severity: 2, message: 'Parsing error: Unexpected token', line: 2, column: 1 }] },
  ]);
  const got = parseEslintJson(json, root, root);
  assert.deepEqual(
    got.map((p) => [p.file, p.code, p.severity]),
    [
      ['src/App.tsx', 'no-unused-vars', 'error'],
      ['src/App.tsx', 'react-hooks/exhaustive-deps', 'warning'],
      ['src/broken.ts', 'parse-error', 'error'],
    ],
  );
});

const p = (file: string, line: number, code: string, message = 'msg'): RawProblem => ({
  tool: 'typescript',
  file,
  line,
  column: 1,
  code,
  message,
  severity: 'error',
});

test('reports only new problems, ignoring ones that moved', () => {
  const before = [p('a.ts', 10, 'TS1'), p('a.ts', 20, 'TS2')];
  // TS1 moved from line 10 to 15 (lines inserted above): not new. TS3 is new.
  const after = [p('a.ts', 15, 'TS1'), p('a.ts', 25, 'TS2'), p('a.ts', 3, 'TS3')];
  const added = new Map([['a.ts', new Set([1, 2, 3, 4, 5])]]);
  const visible = new Map([['a.ts', new Set([1, 2, 3, 4, 5, 6, 7, 8])]]);
  const got = newProblems(before, after, added, visible);
  assert.deepEqual(
    got.map((x) => [x.code, x.line, x.inDiff]),
    [['TS3', 3, true]],
  );
});

test('when a problem gains a copy, the copy on a changed line is the one reported', () => {
  const before = [p('a.ts', 40, 'TS1')];
  const after = [p('a.ts', 2, 'TS1'), p('a.ts', 41, 'TS1')];
  const got = newProblems(before, after, new Map([['a.ts', new Set([2])]]), new Map([['a.ts', new Set([1, 2, 3])]]));
  assert.deepEqual(
    got.map((x) => x.line),
    [2],
  );
});

test('new problems in files outside the diff are kept, marked not in diff', () => {
  const got = newProblems([], [p('other.ts', 5, 'TS2554')], new Map(), new Map());
  assert.equal(got.length, 1);
  assert.equal(got[0]!.inDiff, false);
});

// ─── Real tsc against a throwaway repo ──────────────────────────────────────

const here = dirname(fileURLToPath(import.meta.url));
const ourModules = join(here, '..', 'node_modules');

function git(cwd: string, ...args: string[]) {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

test('runs the project TypeScript on base and working tree; reports only what the change broke', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'thirdeye-checks-'));
  try {
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.email', 't@example.com');
    git(dir, 'config', 'user.name', 'T');
    mkdirSync(join(dir, 'node_modules'));
    symlinkSync(join(ourModules, 'typescript'), join(dir, 'node_modules', 'typescript'), 'dir');
    writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: true, noEmit: true, skipLibCheck: true }, include: ['src'] }),
    );
    mkdirSync(join(dir, 'src'));
    // An existing error that the change does not touch: must not be reported.
    writeFileSync(join(dir, 'src', 'legacy.ts'), 'export const old: number = "already broken";\n');
    writeFileSync(join(dir, 'src', 'math.ts'), 'export function add(a: number, b: number) {\n  return a + b;\n}\n');
    writeFileSync(join(dir, 'src', 'use.ts'), "import { add } from './math';\nexport const three = add(1, 2);\n");
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'base');

    // The change: add() gains a parameter, which breaks use.ts (not edited), and adds a type error.
    writeFileSync(
      join(dir, 'src', 'math.ts'),
      '\n\nexport function add(a: number, b: number, c: number) {\n  return a + b + c;\n}\nexport const bad: string = 42;\n',
    );

    const diff = await getDiff(dir, undefined);
    const result = await runChecks(diff.repoRoot, diff.baseCommit, diff.files);
    assert.equal(result.status, 'done');
    if (result.status !== 'done') return;
    const ts = result.tools.find((t) => t.tool === 'typescript')!;
    assert.equal(ts.status, 'ok', ts.detail);
    assert.equal(result.tools.find((t) => t.tool === 'eslint')!.status, 'skipped');
    const got = result.problems.map((x) => [x.file, x.line, x.code, x.inDiff]);
    assert.deepEqual(got, [
      ['src/math.ts', 6, 'TS2322', true],
      ['src/use.ts', 2, 'TS2554', false],
    ]);
    // Nothing was written into the repository.
    const status = execFileSync('git', ['status', '--porcelain', '--ignored'], { cwd: dir, encoding: 'utf8' });
    assert.deepEqual(status.split('\n').filter(Boolean).sort(), [' M src/math.ts', '!! node_modules/']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
