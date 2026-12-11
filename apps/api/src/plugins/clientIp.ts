// The client IP for rate limits and logs. Production: Cloudflare → Caddy → api; Caddy sets X-Real-IP from the
// client address (C2:L552-L559) and is the only peer that can reach the api (port 3000 is bound to 127.0.0.1 /
// the private Docker bridge, C2:L705). So X-Real-IP is believed only from a loopback or private peer; from any
// other peer it is ignored, and a malformed value falls back to the peer address. No new env var (BD-61).
import { BlockList, isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';

const TRUSTED_PEERS = new BlockList();
TRUSTED_PEERS.addSubnet('127.0.0.0', 8, 'ipv4');
TRUSTED_PEERS.addSubnet('10.0.0.0', 8, 'ipv4');
TRUSTED_PEERS.addSubnet('172.16.0.0', 12, 'ipv4');
TRUSTED_PEERS.addSubnet('192.168.0.0', 16, 'ipv4');
TRUSTED_PEERS.addAddress('::1', 'ipv6');
TRUSTED_PEERS.addSubnet('fc00::', 7, 'ipv6');

const unmap = (a: string) => (a.toLowerCase().startsWith('::ffff:') && isIP(a.slice(7)) === 4 ? a.slice(7) : a);

export function isTrustedPeer(address: string): boolean {
  const a = unmap(address);
  const fam = isIP(a);
  return fam === 4 ? TRUSTED_PEERS.check(a, 'ipv4') : fam === 6 ? TRUSTED_PEERS.check(a, 'ipv6') : false;
}

export function clientIp(req: FastifyRequest): string {
  const peer = unmap(req.socket?.remoteAddress ?? '');
  const real = req.headers['x-real-ip'];
  if (typeof real === 'string' && isTrustedPeer(peer)) {
    const v = real.trim();
    if (isIP(v) !== 0) return unmap(v);
  }
  return peer || 'unknown';
}
