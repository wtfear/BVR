// Staff auth #21-#25 against live PG16 as app_runtime (AT-08; RT-08, RT-09; C2:L576; API:L165-L169; BD-55, BD-62).
// The dev seed provides the accounts (DX:L223-L228, PIN 123456, pin_changed_at NULL). Time is injected: the
// app clock drives JWT expiry, refresh grace/expiry and the login lockout.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import { migrate, createKysely, type DB, type Kysely } from '@bvr/db';
import { createTestDb, adminQuery, type TestDb } from '../../../packages/db/test/support/pg16.js';
import { seedDev, DEV_PIN } from '../../../packages/db/src/seed.js';
import { testApp, devConfig, jsonHeaders, type TestApp } from './support/app.js';
import type { LightMyRequestResponse } from 'fastify';

const ADMIN = '+919000000001', COUNTER = '+919000000002', KOT = '+919000000003', RIDER = '+919000000004';
const MIN = 60_000;

let tdb: TestDb;
let db: Kysely<DB>;
let t: TestApp;
let clock = Date.UTC(2026, 11, 11, 6, 0, 0);
const delays: number[] = [];
let ipSeq = 0;
const ip = () => `198.18.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;

async function makeApp(over: Record<string, string> = {}) {
  const a = await testApp({ db, now: () => clock, config: devConfig({ LOG_LEVEL: 'debug', ...over }), authDelay: async (ms) => { delays.push(ms); } });
  a.app.bvrRoutes.register(26, { handler: async (req) => ({ ok: true, role: req.staff?.role }) }); // a COUNTER|KOT|ADMIN route
  await a.app.ready();
  return a;
}

beforeAll(async () => {
  tdb = await createTestDb();
  await migrate({ connectionString: tdb.url('app_migrator') });
  const mig = createKysely<DB>('migrator', tdb.url('app_migrator'));
  await seedDev(mig);
  await mig.destroy();
  db = createKysely<DB>('api', tdb.url('app_runtime'));
  t = await makeApp({ JWT_SECRET: 'a'.repeat(64) });
}, 60_000);
afterAll(async () => { await t?.app.close(); await db?.destroy(); await tdb?.drop(); });
beforeEach(() => { clock += 60 * MIN; delays.length = 0; }); // each test starts past every lockout and grace window

const cookie = (r: LightMyRequestResponse, name: string) => r.cookies.find((c) => c.name === name);
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const login = (phone: string, pin: string, app = t) =>
  app.app.inject({ method: 'POST', url: '/api/auth/staff/login', headers: { ...jsonHeaders, 'x-real-ip': ip() }, payload: { phone, pin } });
const refresh = (rt: string | undefined, app = t) =>
  app.app.inject({ method: 'POST', url: '/api/auth/staff/refresh', headers: { ...jsonHeaders, 'x-real-ip': ip() }, payload: {}, ...(rt ? { cookies: { ngr_staff_rt: rt } } : {}) });
const me = (at: string | undefined, app = t) =>
  app.app.inject({ method: 'GET', url: '/api/auth/staff/me', headers: { 'x-real-ip': ip() }, ...(at ? { cookies: { ngr_staff_at: at } } : {}) });
const orders = (at: string) => t.app.inject({ method: 'GET', url: '/api/orders', headers: { 'x-real-ip': ip() }, cookies: { ngr_staff_at: at } });
const changePin = (at: string, current_pin: string, new_pin: string) =>
  t.app.inject({ method: 'POST', url: '/api/auth/staff/change-pin', headers: { ...jsonHeaders, 'x-real-ip': ip() }, cookies: { ngr_staff_at: at }, payload: { current_pin, new_pin } });
const code = (r: LightMyRequestResponse) => (r.json() as { error: { code: string } }).error.code;

async function session(phone: string, pin = DEV_PIN) {
  const r = await login(phone, pin);
  expect(r.statusCode, r.body).toBe(200);
  return { at: cookie(r, 'ngr_staff_at')!.value, rt: cookie(r, 'ngr_staff_rt')!.value, user: (r.json() as { user: Record<string, unknown> }).user };
}
async function staffRow(phone: string) {
  return (await adminQuery(tdb, 'SELECT id, token_version, pin_changed_at, pin_hash FROM staff_users WHERE phone_e164 = $1', [phone])).rows[0] as
    { id: string; token_version: number; pin_changed_at: Date | null; pin_hash: string };
}
async function rtRow(rt: string) {
  return (await adminQuery(tdb, 'SELECT * FROM staff_refresh_tokens WHERE token_hash = $1', [sha256(rt)])).rows[0] as
    { id: string; revoked_at: Date | null; replaced_by_id: string | null; expires_at: Date; token_version: number; device_label: string | null } | undefined;
}

describe('#21 login', () => {
  it('the seeded PHC hash verifies; profile + cookies exactly per C2:L576; the RT is stored only as its SHA-256', async () => {
    const r = await login('09000000002', DEV_PIN);
    expect(r.statusCode).toBe(200);
    const row = await staffRow(COUNTER);
    expect(r.json()).toEqual({ user: { id: row.id, name: 'Counter ST-13', role: 'COUNTER', is_on_duty: false, phone_e164: COUNTER, pin_change_required: true } });
    expect(cookie(r, 'ngr_staff_at')).toMatchObject({ path: '/api', httpOnly: true, secure: true, sameSite: 'Lax', maxAge: 900 });
    expect(cookie(r, 'ngr_staff_rt')).toMatchObject({ path: '/api/auth/staff/refresh', httpOnly: true, secure: true, sameSite: 'Strict', maxAge: 7 * 24 * 3600 });
    const rt = cookie(r, 'ngr_staff_rt')!.value;
    expect(rt).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await rtRow(rt);
    expect(stored).toMatchObject({ revoked_at: null, replaced_by_id: null, token_version: row.token_version });
    expect(stored!.expires_at.getTime()).toBe(clock + 7 * 24 * 3600_000);
    expect((await adminQuery(tdb, 'SELECT count(*)::int AS n FROM staff_refresh_tokens WHERE token_hash = $1', [rt])).rows[0].n).toBe(0);
  });

  it('wrong PIN, unknown phone, malformed phone, malformed PIN and an inactive account all answer the same 401', async () => {
    await adminQuery(tdb, "UPDATE staff_users SET is_active = false WHERE phone_e164 = '+919000000005'");
    const bodies = new Set<string>();
    for (const [phone, pin] of [[KOT, '654987'], ['+919876543210', DEV_PIN], ['12345', DEV_PIN], [KOT, '12a456'], ['+919000000005', DEV_PIN]] as const) {
      const r = await login(phone, pin);
      expect(r.statusCode, `${phone}/${pin}`).toBe(401);
      const e = (r.json() as { error: Record<string, unknown> }).error;
      bodies.add(JSON.stringify({ ...e, request_id: undefined }));
    }
    expect([...bodies]).toEqual([JSON.stringify({ code: 'INVALID_CREDENTIALS', message: 'Incorrect phone number or PIN.', retryable: false })]);
  });

  it('paths that skip Argon2 wait the estimated verify time + U(0,15) ms; a real verify does not wait', async () => {
    await adminQuery(tdb, "UPDATE staff_users SET is_active = false WHERE phone_e164 = '+919000000005'");
    await login(ADMIN, '000001'); // a real verify: no added wait
    expect(delays).toEqual([]);
    for (const [phone, pin] of [['+919876543210', DEV_PIN], ['garbage', DEV_PIN], [ADMIN, 'abc'], ['+919000000005', DEV_PIN]] as const) await login(phone, pin);
    expect(delays).toHaveLength(4);
    const est = t.app.staffAuth.verifyEstimateMs();
    for (const d of delays) { expect(d).toBeGreaterThanOrEqual(est); expect(d).toBeLessThanOrEqual(est + 15); }
  });

  it('5 failures lock the phone for 5 minutes (even the right PIN), other phones unaffected, then it opens', async () => {
    for (let i = 0; i < 5; i++) expect(code(await login(RIDER, '482910'))).toBe('INVALID_CREDENTIALS');
    const locked = await login(RIDER, DEV_PIN);
    expect(locked.statusCode).toBe(429);
    expect(code(locked)).toBe('AUTH_LOCKED_COOLDOWN');
    expect(Number(locked.headers['retry-after'])).toBe(300);
    expect((await login(KOT, DEV_PIN)).statusCode).toBe(200);
    clock += 4 * MIN;
    expect(Number((await login(RIDER, DEV_PIN)).headers['retry-after'])).toBe(60);
    clock += MIN + 1000;
    expect((await login(RIDER, DEV_PIN)).statusCode).toBe(200);
  });

  it('a success resets the count; an unknown phone locks the same way (no existence oracle)', async () => {
    for (let i = 0; i < 4; i++) await login(KOT, '482910');
    expect((await login(KOT, DEV_PIN)).statusCode).toBe(200);
    for (let i = 0; i < 4; i++) await login(KOT, '482910');
    expect((await login(KOT, DEV_PIN)).statusCode).toBe(200);
    for (let i = 0; i < 5; i++) await login('+919111111111', DEV_PIN);
    expect(code(await login('+919111111111', DEV_PIN))).toBe('AUTH_LOCKED_COOLDOWN');
  });

  it('failures older than the 5-minute window do not add up', async () => {
    for (let i = 0; i < 4; i++) await login(KOT, '482910');
    clock += 5 * MIN + 1000;
    for (let i = 0; i < 4; i++) await login(KOT, '482910');
    expect((await login(KOT, DEV_PIN)).statusCode).toBe(200);
  });

  // The exact 2-running/4-queued bound is proven in auth.test.ts; here arrivals trickle through the DB lookup, so
  // the invariant is: every reply is a verdict or a fast 429, the bound engages, and a good login is never stalled.
  it('a flood of 40 concurrent bad logins cannot stall a good one: busy → 429 Retry-After 2, the good one < 2 s', async () => {
    const flood = Array.from({ length: 40 }, (_, i) => login(i % 2 ? KOT : RIDER, '482910'));
    const t0 = performance.now();
    const good = await login(ADMIN, DEV_PIN);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect([200, 429]).toContain(good.statusCode);
    const res = await Promise.all(flood);
    const busy = res.filter((r) => r.statusCode === 429 && code(r) === 'RATE_LIMITED');
    expect(busy.length).toBeGreaterThanOrEqual(1);
    for (const r of busy) expect(r.headers['retry-after']).toBe('2');
    for (const r of res) expect(['401:INVALID_CREDENTIALS', '429:RATE_LIMITED', '429:AUTH_LOCKED_COOLDOWN']).toContain(`${r.statusCode}:${code(r)}`);
    clock += 6 * MIN;
    expect((await login(ADMIN, DEV_PIN)).statusCode).toBe(200);
  });
});

describe('access token + #25 me', () => {
  it('me returns exactly the documented shape', async () => {
    const s = await session(ADMIN);
    const r = await me(s.at);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ id: (await staffRow(ADMIN)).id, name: 'Owner Admin', role: 'ADMIN', is_on_duty: false, phone_e164: ADMIN });
  });

  it('no cookie, a tampered token, another secret or an expired token → 401 UNAUTHENTICATED', async () => {
    const s = await session(ADMIN);
    expect(code(await me(undefined))).toBe('UNAUTHENTICATED');
    expect((await me(`${s.at.slice(0, -2)}xx`)).statusCode).toBe(401);
    const other = await makeApp({ JWT_SECRET: 'b'.repeat(64) });
    expect((await me(s.at, other)).statusCode).toBe(401);
    const rotated = await makeApp({ JWT_SECRET: 'b'.repeat(64), JWT_SECRET_PREV: 'a'.repeat(64) });
    expect((await me(s.at, rotated)).statusCode).toBe(200);
    await other.app.close(); await rotated.app.close();
    clock += 15 * MIN;
    expect((await me(s.at)).statusCode).toBe(401);
  });

  it('deactivation (token_version++) kills the access and the refresh token at once', async () => {
    const s = await session(RIDER);
    expect((await me(s.at)).statusCode).toBe(200);
    await adminQuery(tdb, 'UPDATE staff_users SET is_active = false, token_version = token_version + 1 WHERE phone_e164 = $1', [RIDER]);
    expect((await me(s.at)).statusCode).toBe(401);
    expect((await refresh(s.rt)).statusCode).toBe(401);
    await adminQuery(tdb, 'UPDATE staff_users SET is_active = true WHERE phone_e164 = $1', [RIDER]);
    expect((await me(s.at)).statusCode).toBe(401); // the old version stays dead
    expect((await refresh(s.rt)).statusCode).toBe(401);
  });
});

describe('#22 refresh (RT-08: rotation, 10 s grace, family revoke)', () => {
  it('rotates: a new RT and AT, the old row revoked and linked to its replacement', async () => {
    const s = await session(KOT);
    const r = await refresh(s.rt);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ refreshed: true });
    const rt2 = cookie(r, 'ngr_staff_rt')!.value;
    expect(rt2).not.toBe(s.rt);
    expect(cookie(r, 'ngr_staff_rt')).toMatchObject({ path: '/api/auth/staff/refresh', sameSite: 'Strict', httpOnly: true, secure: true });
    const old = await rtRow(s.rt), neu = await rtRow(rt2);
    expect(old!.revoked_at!.getTime()).toBe(clock);
    expect(old!.replaced_by_id).toBe(neu!.id);
    expect((await me(cookie(r, 'ngr_staff_at')!.value)).statusCode).toBe(200);
  });

  it('two concurrent refreshes with the same RT both succeed inside the grace; the new RT stays valid', async () => {
    const s = await session(KOT);
    const [a, b] = await Promise.all([refresh(s.rt), refresh(s.rt)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    const rotated = [a, b].filter((r) => cookie(r, 'ngr_staff_rt'));
    expect(rotated).toHaveLength(1);
    for (const r of [a, b]) expect((await me(cookie(r, 'ngr_staff_at')!.value)).statusCode).toBe(200);
    const rt2 = cookie(rotated[0]!, 'ngr_staff_rt')!.value;
    expect((await rtRow(rt2))!.revoked_at).toBeNull();
    expect((await refresh(rt2)).statusCode).toBe(200);
  });

  it('a replay at +9 s is still grace; at +11 s it revokes the whole family', async () => {
    const s = await session(COUNTER);
    const rt2 = cookie(await refresh(s.rt), 'ngr_staff_rt')!.value;
    clock += 9_000;
    expect((await refresh(s.rt)).statusCode).toBe(200);
    clock += 2_000;
    const replay = await refresh(s.rt);
    expect(replay.statusCode).toBe(401);
    expect(code(replay)).toBe('UNAUTHENTICATED');
    expect((await rtRow(rt2))!.revoked_at).not.toBeNull();
    expect((await refresh(rt2)).statusCode).toBe(401);
  });

  it('a replay deep in a chain revokes every later token', async () => {
    const s = await session(COUNTER);
    const rt2 = cookie(await refresh(s.rt), 'ngr_staff_rt')!.value;
    clock += 1000;
    const rt3 = cookie(await refresh(rt2), 'ngr_staff_rt')!.value;
    clock += 11_000;
    expect((await refresh(s.rt)).statusCode).toBe(401);
    expect((await rtRow(rt3))!.revoked_at).not.toBeNull();
  });

  it('no grace once the replacement itself is revoked (logout inside the window)', async () => {
    const s = await session(COUNTER);
    const r = await refresh(s.rt);
    const at2 = cookie(r, 'ngr_staff_at')!.value;
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/staff/logout', headers: jsonHeaders, cookies: { ngr_staff_at: at2 }, payload: {} })).statusCode).toBe(204);
    clock += 2000;
    expect((await refresh(s.rt)).statusCode).toBe(401);
  });

  it('missing, unknown and expired refresh tokens → 401', async () => {
    expect(code(await refresh(undefined))).toBe('UNAUTHENTICATED');
    expect((await refresh('x'.repeat(43))).statusCode).toBe(401);
    const s = await session(KOT);
    clock += 7 * 24 * 3600_000;
    expect((await refresh(s.rt)).statusCode).toBe(401);
  });
});

describe('#23 logout', () => {
  it('204, revokes the session RT, clears both cookies on their own paths', async () => {
    const s = await session(KOT);
    const r = await t.app.inject({ method: 'POST', url: '/api/auth/staff/logout', headers: jsonHeaders, cookies: { ngr_staff_at: s.at }, payload: {} });
    expect(r.statusCode).toBe(204);
    expect(cookie(r, 'ngr_staff_at')).toMatchObject({ value: '', path: '/api', maxAge: 0 });
    expect(cookie(r, 'ngr_staff_rt')).toMatchObject({ value: '', path: '/api/auth/staff/refresh', maxAge: 0 });
    expect((await rtRow(s.rt))!.revoked_at).not.toBeNull();
    expect((await refresh(s.rt)).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/staff/logout', headers: jsonHeaders, payload: {} })).statusCode).toBe(401);
  });

  it('logging out one device leaves another device signed in', async () => {
    const a = await session(ADMIN), b = await session(ADMIN);
    await t.app.inject({ method: 'POST', url: '/api/auth/staff/logout', headers: jsonHeaders, cookies: { ngr_staff_at: a.at }, payload: {} });
    expect((await refresh(b.rt)).statusCode).toBe(200);
  });
});

describe('#24 change-pin and the forced first change (BD-62)', () => {
  it('a seeded account (pin_changed_at NULL) may only use #23-#25 until it changes its PIN', async () => {
    const s = await session(COUNTER);
    expect(s.user.pin_change_required).toBe(true);
    const blocked = await orders(s.at);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json()).toMatchObject({ error: { code: 'FORBIDDEN_ROLE', details: { reason: 'PIN_CHANGE_REQUIRED' } } });
    expect((await me(s.at)).statusCode).toBe(200);
  });

  it.each([
    ['too short', DEV_PIN, '48291'], ['letters', DEV_PIN, '48291a'], ['same as current', DEV_PIN, DEV_PIN], ['sequential', DEV_PIN, '234567'], ['repeated', DEV_PIN, '777777'],
  ])('refuses a new PIN that is %s (400 VALIDATION_ERROR)', async (_, cur, next) => {
    const s = await session(ADMIN);
    const r = await changePin(s.at, cur, next);
    expect(r.statusCode).toBe(400);
    expect(code(r)).toBe('VALIDATION_ERROR');
  });

  it('a wrong current PIN is 401 INVALID_CREDENTIALS and changes nothing', async () => {
    const s = await session(KOT); // a different user from the cases above: #24 is 5/h/user
    const before = await staffRow(KOT);
    expect(code(await changePin(s.at, '482910', '482915'))).toBe('INVALID_CREDENTIALS');
    expect(await staffRow(KOT)).toEqual(before);
  });

  it('changes the PIN, bumps token_version, revokes every other session, issues a fresh one', async () => {
    const s = await session(COUNTER), other = await session(COUNTER);
    const before = await staffRow(COUNTER);
    const r = await changePin(s.at, DEV_PIN, '482915');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ pin_changed_at: new Date(clock).toISOString() });
    const after = await staffRow(COUNTER);
    expect(after.token_version).toBe(before.token_version + 1);
    expect(after.pin_changed_at!.getTime()).toBe(clock);
    expect(after.pin_hash).not.toBe(before.pin_hash);
    expect((await me(s.at)).statusCode).toBe(401);
    expect((await rtRow(other.rt))!.revoked_at!.getTime()).toBe(clock); // revoked, not only outdated by token_version
    expect((await refresh(other.rt)).statusCode).toBe(401);
    const at2 = cookie(r, 'ngr_staff_at')!.value;
    expect((await orders(at2)).json()).toEqual({ ok: true, role: 'COUNTER' });
    expect((await refresh(cookie(r, 'ngr_staff_rt')!.value)).statusCode).toBe(200);
    expect((await login(COUNTER, DEV_PIN)).statusCode).toBe(401);
    const again = await login(COUNTER, '482915');
    expect(again.json()).toMatchObject({ user: { pin_change_required: false } });
  });
});
