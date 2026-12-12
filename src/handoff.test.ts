import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HandoffError, MAX_REVIEW_BYTES, writeReview } from './handoff.js';
import { createThirdeyeServer } from './server.js';

function repo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'thirdeye-handoff-')));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n'); // an uncommitted change to review
  return dir;
}

const status = (dir: string) => execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' });

test('the review lands inside .git, and the working tree and refs are left alone', async () => {
  const dir = repo();
  try {
    const before = status(dir);
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' });
    const { path, bytes } = await writeReview(dir, '  Line 2: rename this.  ', new Date('2026-12-12T10:00:00Z'));
    assert.equal(path, join(dir, '.git', 'thirdeye-review.md'));
    const text = readFileSync(path, 'utf8');
    assert.equal(text, '<!-- thirdeye review, written 2026-12-12T10:00:00.000Z -->\nLine 2: rename this.\n');
    assert.equal(bytes, Buffer.byteLength(text));
    assert.equal(status(dir), before); // nothing new or changed in the working tree
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }), head);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses an empty, non-text or oversized review, and writes nothing', async () => {
  const dir = repo();
  try {
    for (const bad of ['', '   ', undefined, null, 42, { a: 1 }]) {
      await assert.rejects(writeReview(dir, bad), HandoffError);
    }
    await assert.rejects(writeReview(dir, 'x'.repeat(MAX_REVIEW_BYTES + 1)), /512 KB/);
    assert.equal(existsSync(join(dir, '.git', 'thirdeye-review.md')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function post(port: number, body: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/api/review', method: 'POST', headers: { host: `localhost:${port}`, ...headers } }, (res) => {
      let out = '';
      res.on('data', (c) => (out += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: out }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('POST /api/review needs the header, valid JSON and a size within the limit', async () => {
  const dir = repo();
  const server = createThirdeyeServer({ cwd: dir, uiDir: '/nonexistent', checks: false });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as AddressInfo;
  const file = join(dir, '.git', 'thirdeye-review.md');
  const json = { 'x-thirdeye': '1', 'content-type': 'application/json' };
  try {
    // A cross-site page cannot send the header, so it cannot write the file.
    assert.equal((await post(port, '{"prompt":"hi"}', { 'content-type': 'text/plain' })).status, 403);
    assert.equal(existsSync(file), false);

    assert.equal((await post(port, 'not json', json)).status, 400);
    assert.equal((await post(port, '{"prompt":""}', json)).status, 400);
    assert.equal((await post(port, JSON.stringify({ prompt: 'x'.repeat(MAX_REVIEW_BYTES + 10_000) }), json)).status, 413);
    assert.equal(existsSync(file), false);

    const ok = await post(port, JSON.stringify({ prompt: 'Line 2: rename this.' }), json);
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).path, file);
    assert.match(readFileSync(file, 'utf8'), /Line 2: rename this\./);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
