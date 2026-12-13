import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createThirdeyeServer, isAllowedHost } from './server.js';

test('isAllowedHost accepts this machine and rejects other names', () => {
  const ok = [
    'localhost:4317',
    'LOCALHOST',
    'app.localhost:4317',
    '127.0.0.1:4317',
    '[::1]:4317',
    '192.168.1.20:4317',
    '100.101.102.103:4317',
    'devbox:4317',
    'devbox.local:4317',
    'devbox.tail1234.ts.net:4317',
    'devbox.tail1234.ts.net.:4317',
  ];
  const bad = [
    undefined,
    '',
    'evil.example.com',
    'evil.example.com:4317',
    'localhost.evil.com',
    '127.0.0.1.nip.io',
    'devbox.evil.com',
    'notdevbox.local',
    'other.tail1234.ts.net',
  ];
  for (const h of ok) assert.equal(isAllowedHost(h, 'devbox.example.org'), true, `${h} should be allowed`);
  for (const h of bad) assert.equal(isAllowedHost(h, 'devbox.example.org'), false, `${h} should be refused`);
});

function get(port: number, host: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('server refuses rebound host names before touching git or files', async () => {
  const server = createThirdeyeServer({ cwd: '/nonexistent', uiDir: '/nonexistent' });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as AddressInfo;
  try {
    const evil = await get(port, `attacker.example:${port}`, '/api/diff');
    assert.equal(evil.status, 403);
    assert.match(evil.body, /DNS rebinding/);
    const evilUi = await get(port, 'attacker.example', '/');
    assert.equal(evilUi.status, 403);
    // Allowed host reaches the API (404 for an unknown route proves it got through).
    const ok = await get(port, `localhost:${port}`, '/api/nope');
    assert.equal(ok.status, 404);
  } finally {
    server.close();
  }
});

function post(port: number, host: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'POST', headers: { host, ...headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('marking reviewed needs the custom header and a known host; other POSTs are refused', async () => {
  const server = createThirdeyeServer({ cwd: '/nonexistent', uiDir: '/nonexistent' });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as AddressInfo;
  try {
    // A cross-site form post cannot add this header, so it never reaches git.
    assert.equal((await post(port, `localhost:${port}`, '/api/checkpoint')).status, 403);
    assert.equal((await post(port, `attacker.example:${port}`, '/api/checkpoint', { 'x-thirdeye': '1' })).status, 403);
    // POST is allowed for nothing else.
    assert.equal((await post(port, `localhost:${port}`, '/api/diff', { 'x-thirdeye': '1' })).status, 405);
    // Before anything is marked, there is nothing to compare with.
    // (The diff cannot load from /nonexistent, so the request fails cleanly instead of hanging.)
    const none = await get(port, `localhost:${port}`, '/api/since');
    assert.equal(JSON.parse(none.body).status, 'none');
  } finally {
    server.close();
  }
});

test('/api/tests is off unless --test was given, and never runs anything then', async () => {
  const server = createThirdeyeServer({ cwd: '/nonexistent', uiDir: '/nonexistent' });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as AddressInfo;
  try {
    const res = await get(port, `localhost:${port}`, '/api/tests');
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { status: 'disabled' });
  } finally {
    server.close();
  }
});

test('/api/tests runs the given command on the base and on the change and reports what broke', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'thirdeye-srv-tests-')));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'a@b.c');
  git('config', 'user.name', 't');
  writeFileSync(join(dir, 'v.js'), 'exports.v = 1;\n');
  writeFileSync(
    join(dir, 'v.test.js'),
    "const { test } = require('node:test');\nconst assert = require('node:assert/strict');\ntest('v is one', () => assert.equal(require('./v.js').v, 1));\n",
  );
  git('add', '-A');
  git('commit', '-qm', 'base');
  writeFileSync(join(dir, 'v.js'), 'exports.v = 2;\n');
  const server = createThirdeyeServer({ cwd: dir, uiDir: '/nonexistent', checks: false, test: { command: 'node --test' } });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as AddressInfo;
  try {
    await get(port, `localhost:${port}`, '/api/diff');
    let body: { status: string; tests?: { verdict: string; newlyFailing: string[] } } = { status: 'running' };
    for (let i = 0; i < 100 && body.status !== 'done'; i++) {
      body = JSON.parse((await get(port, `localhost:${port}`, '/api/tests')).body);
      if (body.status !== 'done') await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(body.status, 'done');
    assert.equal(body.tests?.verdict, 'regression');
    assert.deepEqual(body.tests?.newlyFailing, ['v is one']);
    assert.equal(git('status', '--porcelain').trim(), 'M v.js');
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the diff carries a fingerprint that /api/fingerprint tracks as the code changes', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'thirdeye-fp-')));
  const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 't@example.com');
  run('config', 'user.name', 't');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  run('add', '-A');
  run('commit', '-q', '-m', 'base');
  writeFileSync(join(dir, 'a.txt'), 'two\n');

  const server = createThirdeyeServer({ cwd: dir, uiDir: '/nonexistent', checks: false });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as AddressInfo;
  const host = `localhost:${port}`;
  const print = async () => (JSON.parse((await get(port, host, '/api/fingerprint')).body) as { fingerprint: string | null }).fingerprint;
  try {
    const diff = JSON.parse((await get(port, host, '/api/diff')).body) as { fingerprint?: string };
    assert.match(diff.fingerprint ?? '', /^[0-9a-f]{40}$/);
    // Nothing changed: the same print, so no banner.
    assert.equal(await print(), diff.fingerprint);
    // Editing an already-modified file changes it.
    writeFileSync(join(dir, 'a.txt'), 'three\n');
    const edited = await print();
    assert.notEqual(edited, diff.fingerprint);
    // So does a new, untracked file.
    writeFileSync(join(dir, 'b.txt'), 'new\n');
    assert.notEqual(await print(), edited);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
