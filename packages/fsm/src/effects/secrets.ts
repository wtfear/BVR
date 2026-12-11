// Secret handling for effects (Slice 1.10b). fsm reads no env vars: the api passes OTP_ENC_KEY / OTP_ENC_KEY_PREV
// strings in, and these helpers turn them into keys.
//  - BD-24: secret WhatsApp params are sealed with AES-256-GCM under OTP_ENC_KEY: {"enc":"v1:<b64 iv‖ct‖tag>"}.
//    The key id prefix selects the key on open, so rotation keeps old ciphertexts readable via the previous key.
//    A purpose string is bound as AAD, so a value sealed for one use cannot be opened as another.
//  - BD-36 + BD-48: orders.status_token stores SHA-256(token). The token itself is HMAC-SHA256(order id) under a
//    sub-key derived with HKDF from OTP_ENC_KEY, so the server can re-issue it (WA #4 rating link, poll-cashfree)
//    without ever storing it. 256 bits, base64url (C1:L968).
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

export class SecretKeyError extends Error {
  override readonly name = 'SecretKeyError';
}

export interface SecretKey { readonly id: string; readonly key: Buffer }
export interface SecretKeys { readonly current: SecretKey; readonly previous: SecretKey | null }
export interface Sealed { readonly enc: string }

const KEY_RE = /^(v[1-9]\d{0,2}):([0-9a-f]{64})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Parses "v<n>:<64 hex>". Errors never include the key material. */
export function parseSecretKey(raw: string): SecretKey {
  const m = KEY_RE.exec(raw.trim());
  if (!m) throw new SecretKeyError('secret key must look like v1:<64 hex chars> (32 random bytes)');
  return { id: m[1] as string, key: Buffer.from(m[2] as string, 'hex') };
}

export function secretKeys(current: string, previous?: string | null): SecretKeys {
  const cur = parseSecretKey(current);
  const prev = previous ? parseSecretKey(previous) : null;
  if (prev && prev.id === cur.id) throw new SecretKeyError('previous key must have a different key id than the current key');
  return { current: cur, previous: prev };
}

export function isSealed(v: unknown): v is Sealed {
  return typeof v === 'object' && v !== null && typeof (v as { enc?: unknown }).enc === 'string';
}

export function seal(keys: SecretKeys, plaintext: string, purpose: string): Sealed {
  if (plaintext.length === 0) throw new Error('refusing to seal an empty value');
  const iv = randomBytes(IV_BYTES);
  const c = createCipheriv('aes-256-gcm', keys.current.key, iv);
  c.setAAD(Buffer.from(purpose, 'utf8'));
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return { enc: `${keys.current.id}:${Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64')}` };
}

export function open(keys: SecretKeys, sealed: Sealed, purpose: string): string {
  const i = sealed.enc.indexOf(':');
  if (i < 1) throw new Error('malformed sealed value');
  const id = sealed.enc.slice(0, i);
  const k = [keys.current, keys.previous].find((x) => x?.id === id);
  if (!k) throw new SecretKeyError(`no key with id ${id} (rotated out?)`);
  const raw = Buffer.from(sealed.enc.slice(i + 1), 'base64');
  if (raw.length < IV_BYTES + 1 + TAG_BYTES) throw new Error('malformed sealed value');
  const d = createDecipheriv('aes-256-gcm', k.key, raw.subarray(0, IV_BYTES));
  d.setAAD(Buffer.from(purpose, 'utf8'));
  d.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
  return Buffer.concat([d.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)), d.final()]).toString('utf8');
}

const statusSubkey = (k: SecretKey): Buffer => Buffer.from(hkdfSync('sha256', k.key, Buffer.alloc(0), 'bvr:status_token:v1', 32));
const tokenFor = (k: SecretKey, orderId: string): string => createHmac('sha256', statusSubkey(k)).update(orderId.toLowerCase()).digest('base64url');

export const hashStatusToken = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

/** Token for the customer + the hash to store in orders.status_token (BD-36). */
export function issueStatusToken(keys: SecretKeys, orderId: string): { token: string; hash: string } {
  if (!UUID_RE.test(orderId)) throw new Error('order id must be a UUID');
  const token = tokenFor(keys.current, orderId);
  return { token, hash: hashStatusToken(token) };
}

/** Re-issues the token whose hash is stored, trying the current then the previous key; null if neither matches. */
export function regenerateStatusToken(keys: SecretKeys, orderId: string, storedHash: string): string | null {
  const want = Buffer.from(storedHash, 'hex');
  for (const k of [keys.current, keys.previous]) {
    if (!k) continue;
    const token = tokenFor(k, orderId);
    const got = Buffer.from(hashStatusToken(token), 'hex');
    if (want.length === got.length && timingSafeEqual(want, got)) return token;
  }
  return null;
}
