import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { stableName } from './build-compare.js';
import { entryFor, extractImports, importCosts, isPackageSpecifier, packageName } from './bundle.js';
import { getDiff, readBaseFile } from './git.js';

test('package specifiers exclude relative paths, aliases and Node built-ins', () => {
  for (const s of ['react', 'lodash/debounce', '@tanstack/react-query', 'date-fns/locale', 'next/link']) {
    assert.ok(isPackageSpecifier(s), s);
  }
  for (const s of ['./a', '../b', '/abs', '@/components/x', '~/lib', 'node:fs', 'fs', 'path/posix', 'virtual:pwa']) {
    assert.ok(!isPackageSpecifier(s), s);
  }
  assert.equal(packageName('@scope/pkg/sub/x'), '@scope/pkg');
  assert.equal(packageName('lodash/debounce'), 'lodash');
});

test('extracts imports, re-exports, require and import(); skips type-only imports', () => {
  const code = `
import React, { useState } from 'react';
import * as R from 'ramda';
import 'normalize.css';
import type { Foo } from 'types-only';
import { type Bar } from 'also-types';
import { type Baz, real } from 'mixed';
import { thing } from './local';
export { format } from 'date-fns';
export * from 'utils-pkg';
const fs = require('fs');
const lo = require('lodash');
const Chart = () => import('chart.js');
`;
  const got = extractImports(code, 'a.tsx').map((u) => [u.specifier, u.names.join(','), u.lazy, u.line]);
  assert.deepEqual(got, [
    ['react', 'default,useState', false, 2],
    ['ramda', '*', false, 3],
    ['normalize.css', '', false, 4],
    ['mixed', 'real', false, 7],
    ['date-fns', 'format', false, 9],
    ['utils-pkg', '*', false, 10],
    ['lodash', '*', false, 12],
    ['chart.js', '*', true, 13],
  ]);
});

test('entry code keeps only the imported names alive', () => {
  assert.equal(entryFor('x', []), 'import "x";');
  assert.match(entryFor('x', ['*']), /export \{ m \}/);
  assert.match(entryFor('x', ['a', 'default']), /\[m\["a"\], m\["default"\]\]/);
});

test('stable names strip build hashes but keep real names', () => {
  assert.equal(stableName('assets/index-BmcHdVYs.js'), 'assets/index.js');
  assert.equal(stableName('assets/index-DDvH7RSp.css'), 'assets/index.css');
  assert.equal(stableName('assets/index-Cd7IB-Zc.js'), 'assets/index.js');
  assert.equal(stableName('assets/react-dom-AbC12_45.js'), 'assets/react-dom.js');
  assert.equal(stableName('assets/auto-B_PBFtT_.js'), 'assets/auto.js');
  assert.equal(stableName('chunks/main-1a2b3c4d5e6f.js'), 'chunks/main.js');
  assert.equal(stableName('chunks/pages/_app-0f3e9a1b2c.js'), 'chunks/pages/_app.js');
  assert.equal(stableName('chunks/123-ab12cd34ef.js'), 'chunks/[id].js');
  assert.equal(stableName('chunks/framework.a1b2c3d4.js'), 'chunks/framework.js');
  assert.equal(stableName('assets/Settings.js'), 'assets/Settings.js');
  assert.equal(stableName('assets/index-legacy.js'), 'assets/index-legacy.js');
  assert.equal(stableName('vendor.mjs'), 'vendor.mjs');
});

// ─── Real esbuild on fake packages ──────────────────────────────────────────

function write(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const filler = (name: string, n: number) =>
  `export function ${name}(x) { return [${Array.from({ length: n }, (_, i) => `"${name}-${i}-${(i * 7919) % 104729}"`).join(',')}].indexOf(x); }\n`;

function git(cwd: string, ...args: string[]) {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

test('measures added, removed and changed imports; tree-shakes; suggests subpaths; externalises peers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'thirdeye-bundle-'));
  try {
    const nm = join(dir, 'node_modules');
    // ESM, tree-shakable: tiny `small`, huge `huge`.
    write(join(nm, 'shaky/package.json'), JSON.stringify({ name: 'shaky', type: 'module', main: 'index.js', sideEffects: false }));
    write(join(nm, 'shaky/index.js'), filler('small', 3) + filler('huge', 4000));
    // CommonJS: every import pulls the whole thing, but each function has its own file.
    write(join(nm, 'monolith/package.json'), JSON.stringify({ name: 'monolith', main: 'index.js' }));
    const fns = ['debounce', 'throttle', 'chunk'];
    for (const f of fns) write(join(nm, `monolith/${f}.js`), `module.exports = function ${f}(x) { return x; };\n`);
    write(
      join(nm, 'monolith/index.js'),
      fns.map((f) => `exports.${f} = require('./${f}.js');`).join('\n') +
        `\nexports.data = ${JSON.stringify(Array.from({ length: 6000 }, (_, i) => `entry-${i}-${(i * 104729) % 7919}`))};\n`,
    );
    // A component library with React as a peer: React must not count.
    write(join(nm, 'react/package.json'), JSON.stringify({ name: 'react', main: 'index.js' }));
    write(join(nm, 'react/index.js'), `module.exports = { big: ${JSON.stringify('r'.repeat(50000))}, createElement() {} };\n`);
    write(join(nm, 'ui-kit/package.json'), JSON.stringify({ name: 'ui-kit', type: 'module', main: 'index.js', peerDependencies: { react: '*' } }));
    write(join(nm, 'ui-kit/index.js'), `import React from 'react';\nexport const Button = () => React.createElement('button');\n`);
    write(join(nm, 'server-only/package.json'), JSON.stringify({ name: 'server-only', main: 'index.js' }));
    write(join(nm, 'server-only/index.js'), `const net = require('net'); module.exports = net.createServer;\n`);

    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.email', 't@example.com');
    git(dir, 'config', 'user.name', 'T');
    write(join(dir, '.gitignore'), 'node_modules\n');
    write(join(dir, 'src/app.ts'), `import { small } from 'shaky';\nimport { Button } from 'ui-kit';\nexport const a = [small, Button];\n`);
    write(join(dir, 'src/other.ts'), `import { Button } from 'ui-kit';\nexport const b = Button;\n`);
    write(join(dir, 'src/app.test.ts'), `import { huge } from 'shaky';\n`);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'base');

    // The change: `huge` joins `small`, monolith is new, ui-kit is dropped here, a lazy import, a server package.
    write(
      join(dir, 'src/app.ts'),
      `import { small, huge } from 'shaky';\nimport { debounce } from 'monolith';\nimport { createServer } from 'server-only';\nexport const a = [small, huge, debounce, createServer, () => import('shaky')];\n`,
    );
    write(join(dir, 'src/app.test.ts'), `import { huge, small } from 'shaky';\nimport 'monolith';\n`);

    const diff = await getDiff(dir, undefined);
    const costs = await importCosts(
      dir,
      diff.files,
      (p) => readBaseFile(dir, diff.baseCommit, p),
      async (p) => readFileSync(join(dir, p), 'utf8'),
    );
    const by = Object.fromEntries(costs.map((c) => [c.specifier, c]));

    // shaky: eager import grows from {small} to {huge, small}. The import() of a module that is
    // already loaded eagerly adds nothing, so it is not counted.
    const shaky = by.shaky!;
    assert.equal(shaky.status, 'changed');
    assert.equal(shaky.lazy, false);
    assert.deepEqual(shaky.namesBefore, ['small']);
    assert.deepEqual(shaky.namesAfter, ['huge', 'small']);
    assert.ok(shaky.before!.gzip < 200, `small alone is tiny: ${shaky.before!.gzip}`);
    assert.ok(shaky.delta > 5000, `huge adds a lot: ${shaky.delta}`);

    const mono = by.monolith!;
    assert.equal(mono.status, 'added');
    assert.ok(mono.after!.gzip > 10000, `CommonJS pulls in everything: ${mono.after!.gzip}`);
    assert.match(mono.hint ?? '', /Import monolith\/debounce instead/);

    const kit = by['ui-kit']!;
    assert.equal(kit.status, 'removed');
    assert.ok(kit.before!.gzip < 200, `React is a peer and not counted: ${kit.before!.gzip}`);
    assert.equal(kit.usedElsewhere, 1, 'still imported by src/other.ts');

    assert.match(by['server-only']!.error ?? '', /Can't be bundled for the browser/);
    // Test files don't ship, so their imports are ignored.
    assert.ok(!costs.some((c) => c.sites.some((s) => s.file.endsWith('.test.ts'))));
    // Biggest increase first, unmeasurable last.
    assert.equal(costs[0]!.specifier, 'monolith');
    assert.equal(costs.at(-1)!.specifier, 'server-only');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
