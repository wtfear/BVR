// UUIDv5 (RFC 4122 §4.3, SHA-1) for deterministic ids: dev seed rows and rows created by a menu import (BD-51).
// node:crypto only, no dependency (CLAUDE.md §5: UUIDv5 for seeds).
import { createHash } from 'node:crypto';

/** DX:L220 namespace for seed and import ids. */
export const SEED_NAMESPACE = 'b9a7f310-7c4d-5e1a-9a11-000000000001';

/** RFC 4122 §4.3 name-based UUID (SHA-1, version 5). */
export function uuidv5(name: string, namespace: string = SEED_NAMESPACE): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  if (ns.length !== 16) throw new Error('uuidv5: bad namespace');
  const d = createHash('sha1').update(Buffer.concat([ns, Buffer.from(name, 'utf8')])).digest().subarray(0, 16);
  d[6] = (d[6]! & 0x0f) | 0x50;
  d[8] = (d[8]! & 0x3f) | 0x80;
  const h = d.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
