import assert from 'node:assert/strict';
import { test } from 'node:test';
import { externalIPv4, isTailscaleIPv4, tailscaleAddress } from './network.js';

const info = (address: string, internal = false) => ({
  address,
  netmask: '255.255.255.0',
  family: 'IPv4' as const,
  mac: '00:00:00:00:00:00',
  internal,
  cidr: null,
});

test('recognises the Tailscale CGNAT range only', () => {
  assert.equal(isTailscaleIPv4('100.64.0.1'), true);
  assert.equal(isTailscaleIPv4('100.101.102.103'), true);
  assert.equal(isTailscaleIPv4('100.127.255.255'), true);
  assert.equal(isTailscaleIPv4('100.63.0.1'), false);
  assert.equal(isTailscaleIPv4('100.128.0.1'), false);
  assert.equal(isTailscaleIPv4('192.168.1.20'), false);
});

test('lists external IPv4 addresses with Tailscale first', () => {
  const ifaces = {
    lo: [info('127.0.0.1', true)],
    en0: [info('192.168.1.20')],
    tailscale0: [info('100.101.102.103')],
  };
  assert.deepEqual(externalIPv4(ifaces).map((a) => [a.iface, a.tailscale]), [
    ['tailscale0', true],
    ['en0', false],
  ]);
  assert.equal(tailscaleAddress(ifaces), '100.101.102.103');
  assert.equal(tailscaleAddress({ en0: [info('192.168.1.20')] }), null);
});
