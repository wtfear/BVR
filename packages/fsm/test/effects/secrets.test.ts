// Slice 1.10b — BD-24 secret sealing (AES-256-GCM, key id "v1:") and BD-36/BD-48 derived status tokens.
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { parseSecretKey, secretKeys, seal, open, isSealed, issueStatusToken, hashStatusToken, regenerateStatusToken, SecretKeyError, newCode, newSalt, hashCode, verifyCode } from '../../src/effects/secrets.js';

const hex = () => randomBytes(32).toString('hex');
const K1 = `v1:${hex()}`;
const K2 = `v2:${hex()}`;
const keys = secretKeys(K1);

describe('parseSecretKey (env format v<n>:<64 hex>, .env.example)', () => {
  it('accepts v1:<64 hex> and returns the id and 32 key bytes', () => {
    const k = parseSecretKey(K1);
    expect(k.id).toBe('v1');
    expect(k.key.length).toBe(32);
  });
  it.each([
    ['', 'empty'], ['v1:', 'no key'], ['v1:abcd', 'short'], [`v1:${hex()}00`, 'long'], [`${hex()}`, 'no id'],
    [`x1:${hex()}`, 'bad id'], [`v1:${'g'.repeat(64)}`, 'not hex'], ['v1:replace_with_64_hex_chars_from_node_crypto', 'placeholder'],
  ])('refuses %j (%s) without echoing the key material', (raw) => {
    expect(() => parseSecretKey(raw)).toThrow(SecretKeyError);
    try { parseSecretKey(raw); } catch (e) { if (raw.length > 8) expect(String(e)).not.toContain(raw.slice(3)); }
  });
  it('refuses a previous key with the same id as the current one', () => {
    expect(() => secretKeys(K1, `v1:${hex()}`)).toThrow(SecretKeyError);
  });
});

describe('seal / open (BD-24)', () => {
  it('round-trips and produces the documented {"enc":"v1:<b64 iv‖ct‖tag>"} shape', () => {
    const s = seal(keys, '4821', 'bvr:outbox');
    expect(s).toEqual({ enc: expect.stringMatching(/^v1:[A-Za-z0-9+/]+=*$/) });
    expect(Buffer.from(s.enc.slice(3), 'base64').length).toBe(12 + 4 + 16);
    expect(isSealed(s)).toBe(true);
    expect(open(keys, s, 'bvr:outbox')).toBe('4821');
  });
  it('the ciphertext never contains the secret and two seals of the same value differ (random IV)', () => {
    const a = seal(keys, '619204', 'bvr:outbox');
    const b = seal(keys, '619204', 'bvr:outbox');
    expect(a.enc).not.toBe(b.enc);
    expect(JSON.stringify(a)).not.toMatch(/619204/);
  });
  it('a tampered tag, ciphertext or IV throws', () => {
    const s = seal(keys, '4821', 'bvr:outbox');
    const raw = Buffer.from(s.enc.slice(3), 'base64');
    for (const i of [0, 12, raw.length - 1]) {
      const t = Buffer.from(raw); t[i] = (t[i] ?? 0) ^ 1;
      expect(() => open(keys, { enc: `v1:${t.toString('base64')}` }, 'bvr:outbox')).toThrow();
    }
  });
  it('the wrong key, a different purpose (AAD) or an unknown key id throws', () => {
    const s = seal(keys, '4821', 'bvr:outbox');
    expect(() => open(secretKeys(`v1:${hex()}`), s, 'bvr:outbox')).toThrow();
    expect(() => open(keys, s, 'bvr:assignment-otp')).toThrow();
    expect(() => open(secretKeys(K2), s, 'bvr:outbox')).toThrow(SecretKeyError);
  });
  it('rotation: after switching to a new current key, values sealed with the previous key still open', () => {
    const old = seal(keys, '4821', 'bvr:outbox');
    const rotated = secretKeys(K2, K1);
    expect(open(rotated, old, 'bvr:outbox')).toBe('4821');
    expect(seal(rotated, '1', 'bvr:outbox').enc.startsWith('v2:')).toBe(true);
  });
  it('refuses an empty plaintext and malformed envelopes', () => {
    expect(() => seal(keys, '', 'bvr:outbox')).toThrow();
    for (const bad of [{ enc: 'v1:' }, { enc: 'nope' }, { enc: 'v1:AAAA' }]) expect(() => open(keys, bad, 'bvr:outbox')).toThrow();
    expect(isSealed({ enc: 1 })).toBe(false);
    expect(isSealed('v1:x')).toBe(false);
  });
});

describe('status token (BD-36 + BD-48: derived, never stored)', () => {
  const ORDER = '01900000-0000-7000-8000-000000000001';
  it('is 256-bit base64url (C1:L968) and the stored value is its SHA-256, never the token', () => {
    const { token, hash } = issueStatusToken(keys, ORDER);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(token);
    expect(hashStatusToken(token)).toBe(hash);
  });
  it('is deterministic per order (so WA #4 and poll-cashfree can re-issue it) and differs between orders and keys', () => {
    expect(issueStatusToken(keys, ORDER).token).toBe(issueStatusToken(keys, ORDER).token);
    expect(issueStatusToken(keys, ORDER.replace(/1$/, '2')).token).not.toBe(issueStatusToken(keys, ORDER).token);
    expect(issueStatusToken(secretKeys(K2), ORDER).token).not.toBe(issueStatusToken(keys, ORDER).token);
  });
  it('is domain-separated from the encryption key: the token is not an HMAC under the raw key', async () => {
    const { createHmac } = await import('node:crypto');
    const raw = createHmac('sha256', parseSecretKey(K1).key).update(ORDER).digest('base64url');
    expect(issueStatusToken(keys, ORDER).token).not.toBe(raw);
  });
  it('re-issue after a key rotation finds the token that matches the stored hash (previous key), or null', () => {
    const stored = issueStatusToken(keys, ORDER).hash;
    expect(regenerateStatusToken(secretKeys(K2, K1), ORDER, stored)).toBe(issueStatusToken(keys, ORDER).token);
    expect(regenerateStatusToken(secretKeys(K2), ORDER, stored)).toBeNull();
    expect(regenerateStatusToken(keys, ORDER, 'f'.repeat(64))).toBeNull();
  });
  it('refuses a non-UUID order id', () => {
    expect(() => issueStatusToken(keys, 'abc')).toThrow();
  });
});

describe('handover PIN / COD OTP hashing (BD-49 D2; C1:L348 constant-time match, C1:L181 salted)', () => {
  const A = '0190c8a0-0000-7000-8000-000000000001';
  const salt = 'a'.repeat(32);
  it('new codes are 4 (PIN) or 6 (OTP) digits, leading zeros kept, and vary', () => {
    const pins = new Set(Array.from({ length: 200 }, () => newCode('handover_pin')));
    for (const p of pins) expect(p).toMatch(/^\d{4}$/);
    expect(pins.size).toBeGreaterThan(150);
    expect(newCode('cod_otp')).toMatch(/^\d{6}$/);
    expect(newSalt()).toMatch(/^[0-9a-f]{32}$/);
    expect(newSalt()).not.toBe(newSalt());
  });
  it('verifies only the right code for the right row and salt; the stored hash is keyed (not a plain salted SHA-256)', async () => {
    const h = hashCode(keys, 'handover_pin', A, salt, '0042');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyCode(keys, 'handover_pin', A, salt, '0042', h)).toBe(true);
    expect(verifyCode(keys, 'handover_pin', A, salt, '0043', h)).toBe(false);
    expect(verifyCode(keys, 'handover_pin', A.replace(/1$/, '2'), salt, '0042', h)).toBe(false);
    expect(verifyCode(keys, 'handover_pin', A, 'b'.repeat(32), '0042', h)).toBe(false);
    expect(verifyCode(keys, 'cod_otp', A, salt, '0042', h)).toBe(false);
    const { createHash } = await import('node:crypto');
    for (const plain of [salt + '0042', '0042' + salt, `${salt}:${A}:0042`]) expect(createHash('sha256').update(plain).digest('hex')).not.toBe(h);
  });
  it('a stolen hash without the key cannot be checked: another key gives a different hash for every PIN', () => {
    const h = hashCode(keys, 'handover_pin', A, salt, '7777');
    expect(verifyCode(secretKeys(K2), 'handover_pin', A, salt, '7777', h)).toBe(false);
  });
  it('still verifies after a key rotation via the previous key', () => {
    const h = hashCode(keys, 'cod_otp', A, salt, '123456');
    expect(verifyCode(secretKeys(K2, K1), 'cod_otp', A, salt, '123456', h)).toBe(true);
  });
  it('malformed input never matches and never throws', () => {
    const h = hashCode(keys, 'handover_pin', A, salt, '1234');
    for (const bad of ['123', '12345', '12a4', '', ' 1234']) expect(verifyCode(keys, 'handover_pin', A, salt, bad, h)).toBe(false);
    expect(verifyCode(keys, 'handover_pin', A, salt, '1234', 'zz')).toBe(false);
    expect(() => hashCode(keys, 'handover_pin', A, salt, '12345')).toThrow();
  });
});
