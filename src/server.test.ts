import assert from 'node:assert/strict';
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
