import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseUnifiedDiff, unquotePath } from './diff-parser.js';

const MODIFIED = `diff --git a/src/app.ts b/src/app.ts
index 83db48f..bf269f4 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,4 +1,5 @@ export function main() {
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 
 console.log(a, b);
@@ -10 +11 @@
-old
\\ No newline at end of file
+new
\\ No newline at end of file
`;

test('parses a modified file with two hunks and line numbers', () => {
  const [f] = parseUnifiedDiff(MODIFIED);
  assert.ok(f);
  assert.equal(f.path, 'src/app.ts');
  assert.equal(f.status, 'modified');
  assert.equal(f.additions, 3);
  assert.equal(f.deletions, 2);
  assert.equal(f.hunks.length, 2);
  const h = f.hunks[0]!;
  assert.equal(h.section, 'export function main() {');
  assert.deepEqual(
    h.lines.map((l) => [l.type, l.oldNo, l.newNo, l.content]),
    [
      ['context', 1, 1, 'const a = 1;'],
      ['del', 2, undefined, 'const b = 2;'],
      ['add', undefined, 2, 'const b = 3;'],
      ['add', undefined, 3, 'const c = 4;'],
      ['context', 3, 4, ''],
      ['context', 4, 5, 'console.log(a, b);'],
    ],
  );
  const h2 = f.hunks[1]!;
  assert.equal(h2.oldLines, 1);
  assert.deepEqual(h2.lines.map((l) => [l.type, l.oldNo ?? l.newNo, !!l.noNewline]), [
    ['del', 10, true],
    ['add', 11, true],
  ]);
});

test('parses added, deleted, renamed and binary files', () => {
  const diff = `diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..ce01362
--- /dev/null
+++ b/new.txt
@@ -0,0 +1 @@
+hello
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index ce01362..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/old name.md b/docs/new name.md
similarity 90%
rename from old name.md
rename to docs/new name.md
index 1111111..2222222 100644
--- a/old name.md\t
+++ b/docs/new name.md\t
@@ -1 +1 @@
-# Title
+# Better title
diff --git a/logo.png b/logo.png
new file mode 100644
index 0000000..3333333
Binary files /dev/null and b/logo.png differ
diff --git a/same.md b/moved.md
similarity 100%
rename from same.md
rename to moved.md
`;
  const files = parseUnifiedDiff(diff);
  assert.deepEqual(
    files.map((f) => [f.path, f.status, f.oldPath, f.newPath, f.binary, f.additions, f.deletions]),
    [
      ['new.txt', 'added', null, 'new.txt', false, 1, 0],
      ['gone.txt', 'deleted', 'gone.txt', null, false, 0, 1],
      ['docs/new name.md', 'renamed', 'old name.md', 'docs/new name.md', false, 1, 1],
      ['logo.png', 'added', null, 'logo.png', true, 0, 0],
      ['moved.md', 'renamed', 'same.md', 'moved.md', false, 0, 0],
    ],
  );
});

test('hunk body lines that look like headers are treated as content', () => {
  const diff = `diff --git a/x.md b/x.md
--- a/x.md
+++ b/x.md
@@ -1,2 +1,2 @@
---- a/fake
+++++ b/fake
 diff --git a/not b/real
`;
  const [f] = parseUnifiedDiff(diff);
  assert.ok(f);
  assert.equal(f.path, 'x.md');
  assert.deepEqual(f.hunks[0]!.lines.map((l) => [l.type, l.content]), [
    ['del', '--- a/fake'],
    ['add', '++++ b/fake'],
    ['context', 'diff --git a/not b/real'],
  ]);
});

test('unquotes C-style quoted paths', () => {
  assert.equal(unquotePath('"a/tab\\there"'), 'a/tab\there');
  assert.equal(unquotePath('"caf\\303\\251.txt"'), 'café.txt');
  assert.equal(unquotePath('plain'), 'plain');
});

test('empty input yields no files', () => {
  assert.deepEqual(parseUnifiedDiff(''), []);
});
