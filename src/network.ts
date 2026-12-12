import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

export interface Address {
  iface: string;
  address: string;
  tailscale: boolean;
}

/** Tailscale hands out IPv4 addresses from the CGNAT range 100.64.0.0/10. */
export function isTailscaleIPv4(address: string): boolean {
  const m = address.match(/^100\.(\d+)\.\d+\.\d+$/);
  if (!m) return false;
  const second = Number(m[1]);
  return second >= 64 && second <= 127;
}

/** Non-loopback IPv4 addresses, Tailscale ones first. */
export function externalIPv4(ifaces: Interfaces = networkInterfaces()): Address[] {
  const out: Address[] = [];
  for (const [iface, infos] of Object.entries(ifaces)) {
    for (const info of infos ?? []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      out.push({ iface, address: info.address, tailscale: isTailscaleIPv4(info.address) });
    }
  }
  // A CGNAT address on an interface named like Tailscale's is the surest match.
  return out.sort((a, b) => rank(a) - rank(b));
}

/** Lower sorts first: a Tailscale address on an interface named like Tailscale's, then any Tailscale address, then the rest. */
function rank(a: Address): number {
  if (!a.tailscale) return 2;
  return /tailscale|utun/i.test(a.iface) ? 0 : 1;
}

/** The address to bind for `--host tailscale`, or null when Tailscale is not up. */
export function tailscaleAddress(ifaces?: Interfaces): string | null {
  return externalIPv4(ifaces).find((a) => a.tailscale)?.address ?? null;
}
