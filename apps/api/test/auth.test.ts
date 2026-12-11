// Staff-auth building blocks (Slice 2.3): the RT-09 Semaphore(2) (C2:L576), Argon2id PIN hashing on Node's
// built-in crypto.argon2 (BD-30 as amended), the HS256 access JWT with an explicit algorithm allow-list and key
// rotation (BD-55), and the new-PIN policy (BD-62).
import { describe, it, expect } from 'vitest';
import { argon2, createHmac, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { SignJWT } from 'jose';
import { hashPin as seedHashPin, verifyPinPhc as seedVerifyPinPhc } from '../../../packages/db/src/seed.js';
import { Semaphore, SemaphoreBusyError, hashPin, verifyPin, signAccessToken, verifyAccessToken, isWeakPin, type AccessClaims } from '../src/plugins/auth.js';

const argon2Async = promisify(argon2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Semaphore(2), maxQueue 4, acquireTimeoutMs 1500 (RT-09, C2:L576)', () => {
  it('runs at most 2 at once, queues 4, refuses the 7th immediately', async () => {
    const s = new Semaphore(2, 4, 1500);
    let running = 0, peak = 0;
    const job = () => s.run(async () => { running++; peak = Math.max(peak, running); await sleep(40); running--; return 'ok'; });
    const started = Date.now();
    const all = Array.from({ length: 7 }, job).map((p) => p.then((v) => v, (e: unknown) => e));
    const out = await Promise.all(all);
    expect(peak).toBe(2);
    expect(out.filter((v) => v === 'ok')).toHaveLength(6);
    expect(out.filter((v) => v instanceof SemaphoreBusyError)).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('a queued caller that waits longer than acquireTimeoutMs gives up with SemaphoreBusyError', async () => {
    const s = new Semaphore(1, 4, 50);
    const long = s.run(() => sleep(200));
    await expect(s.run(async () => 'late')).rejects.toBeInstanceOf(SemaphoreBusyError);
    await long;
    await expect(s.run(async () => 'free again')).resolves.toBe('free again');
  });

  it('a throwing task releases its slot', async () => {
    const s = new Semaphore(1, 0, 50);
    await expect(s.run(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await expect(s.run(async () => 1)).resolves.toBe(1);
  });

  it('serves the queue in arrival order', async () => {
    const s = new Semaphore(1, 4, 1500);
    const order: number[] = [];
    await Promise.all([0, 1, 2, 3].map((i) => s.run(async () => { order.push(i); await sleep(5); })));
    expect(order).toEqual([0, 1, 2, 3]);
  });
});

describe('Argon2id PIN hashing (BD-30 as amended)', () => {
  it("Node's crypto.argon2 matches the RFC 9106 §5.3 Argon2id test vector", async () => {
    const tag = await argon2Async('argon2id', {
      message: Buffer.alloc(32, 0x01), nonce: Buffer.alloc(16, 0x02), secret: Buffer.alloc(8, 0x03), associatedData: Buffer.alloc(12, 0x04),
      memory: 32, passes: 3, parallelism: 4, tagLength: 32,
    });
    expect(Buffer.from(tag).toString('hex')).toBe('0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659');
  });

  it('the api hash and the seed hash are the same format, each verifies the other', async () => {
    const api = await hashPin('482915');
    expect(api).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(seedVerifyPinPhc('482915', api)).toBe(true);
    expect(await verifyPin('482915', seedHashPin('482915'))).toBe(true);
    expect(await verifyPin('482916', api)).toBe(false);
  });

  it('refuses a stored hash with other parameters or a malformed string, without computing', async () => {
    const good = await hashPin('482915');
    for (const bad of [good.replace('m=19456', 'm=4194304'), good.replace('t=2', 't=1'), good.replace('argon2id', 'argon2i'), 'plain', '']) {
      const t0 = performance.now();
      expect(await verifyPin('482915', bad), bad).toBe(false);
      expect(performance.now() - t0).toBeLessThan(10);
    }
  });
});

describe('access JWT (BD-55)', () => {
  const k1 = randomBytes(32), k2 = randomBytes(32);
  const claims: AccessClaims = { sub: '019b0000-0000-7000-8000-000000000001', role: 'COUNTER', tv: 3, sid: '019b0000-0000-7000-8000-0000000000aa' };
  const now = Date.UTC(2026, 11, 11, 6, 0, 0);

  it('round-trips and lasts exactly 15 minutes', async () => {
    const tok = await signAccessToken(k1, claims, now);
    expect(await verifyAccessToken({ current: k1 }, tok, now)).toEqual(claims);
    expect(await verifyAccessToken({ current: k1 }, tok, now + 15 * 60_000 - 1000)).toEqual(claims);
    expect(await verifyAccessToken({ current: k1 }, tok, now + 15 * 60_000)).toBeNull();
  });

  it('accepts the previous key during rotation, and only while it is configured', async () => {
    const old = await signAccessToken(k1, claims, now);
    expect(await verifyAccessToken({ current: k2, previous: k1 }, old, now)).toEqual(claims);
    expect(await verifyAccessToken({ current: k2 }, old, now)).toBeNull();
  });

  it('refuses alg "none", another HMAC alg with the same key, a tampered payload and missing claims', async () => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const body = { ...claims, iat: now / 1000, exp: now / 1000 + 900 };
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64(body)}.`;
    expect(await verifyAccessToken({ current: k1 }, none, now)).toBeNull();
    const hs512 = await new SignJWT({ role: 'ADMIN', tv: 3, sid: claims.sid }).setProtectedHeader({ alg: 'HS512' }).setSubject(claims.sub)
      .setIssuedAt(now / 1000).setExpirationTime(now / 1000 + 900).sign(k1);
    expect(await verifyAccessToken({ current: k1 }, hs512, now)).toBeNull();
    const good = await signAccessToken(k1, claims, now);
    const [h, , s] = good.split('.');
    expect(await verifyAccessToken({ current: k1 }, `${h}.${b64({ ...body, role: 'ADMIN' })}.${s}`, now)).toBeNull();
    const head = b64({ alg: 'HS256', typ: 'JWT' });
    const sign = (p: unknown) => { const x = `${head}.${b64(p)}`; return `${x}.${createHmac('sha256', k1).update(x).digest('base64url')}`; };
    expect(await verifyAccessToken({ current: k1 }, sign(body), now)).toEqual(claims);
    for (const drop of ['sub', 'role', 'tv', 'sid', 'exp', 'iat']) {
      const p: Record<string, unknown> = { ...body };
      delete p[drop];
      expect(await verifyAccessToken({ current: k1 }, sign(p), now), drop).toBeNull();
    }
    expect(await verifyAccessToken({ current: k1 }, sign({ ...body, role: 'OWNER' }), now)).toBeNull();
    expect(await verifyAccessToken({ current: k1 }, sign({ ...body, tv: '3' }), now)).toBeNull();
    expect(await verifyAccessToken({ current: k1 }, 'garbage', now)).toBeNull();
  });
});

describe('new-PIN policy (BD-62)', () => {
  it.each(['123456', '000000', '111111', '999999', '012345', '654321', '987654', '234567'])('%s is weak', (p) => expect(isWeakPin(p)).toBe(true));
  it.each(['482915', '102938', '774411', '135790'])('%s is fine', (p) => expect(isWeakPin(p)).toBe(false));
});
