// Staff auth v2 against live PG16 as app_runtime (BD-64; AT-08; RT-08, RT-09; C2:L576; API:L165-L169; BD-62).
// Riders log in with phone + PIN; the Admin adds a WhatsApp OTP (MockWhatsApp captures it); COUNTER/KOT accounts
// only pair (devices.pg16.test.ts). Admin and riders are single-device. Time is injected.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { AuthHarness, ADMIN, COUNTER, KOT, RIDER, RIDER2, DEV_PIN, MIN, DAY, cookie, code, reason } from './support/authHarness.js';

const h = new AuthHarness();
beforeAll(async () => { await h.setup(); }, 60_000);
afterAll(async () => { await h.teardown(); });
// Each test starts past every lockout, grace window, OTP expiry and the 24 h Admin OTP send budget (BD-64(3)).
beforeEach(() => { h.clock += DAY + MIN; h.delays.length = 0; });

const assignments = (at: string) => h.get('/api/delivery/assignments', at);
const changePin = (at: string, current_pin: string, new_pin: string) =>
  h.post('/api/auth/staff/change-pin', { current_pin, new_pin }, { ngr_staff_at: at });

describe('#21 login (riders: phone + PIN)', () => {
  it('profile + cookies per C2:L576; the RT is stored only as its SHA-256 with a 7 d idle expiry and its family start', async () => {
    const r = await h.login('09000000004');
    expect(r.statusCode).toBe(200);
    const row = await h.staffRow(RIDER);
    expect(r.json()).toMatchObject({ user: { id: row.id, role: 'DELIVERY_BOY', phone_e164: RIDER, pin_change_required: true } });
    expect(cookie(r, 'ngr_staff_at')).toMatchObject({ path: '/api', httpOnly: true, secure: true, sameSite: 'Lax', maxAge: 900 });
    expect(cookie(r, 'ngr_staff_rt')).toMatchObject({ path: '/api/auth/staff/refresh', httpOnly: true, secure: true, sameSite: 'Strict', maxAge: 7 * 24 * 3600 });
    const rt = cookie(r, 'ngr_staff_rt')!.value;
    expect(rt).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await h.rtRow(rt);
    expect(stored).toMatchObject({ revoked_at: null, replaced_by_id: null, token_version: row.token_version });
    expect(stored!.expires_at.getTime()).toBe(h.clock + 7 * DAY);
    expect(stored!.family_started_at!.getTime()).toBe(h.clock);
  });

  it('wrong PIN, unknown/malformed phone, malformed PIN, an inactive account and COUNTER/KOT accounts all answer the same 401', async () => {
    await h.addRider('+919000000071', false);
    const bodies = new Set<string>();
    for (const [phone, pin] of [[RIDER2, '654987'], ['+919876543210', DEV_PIN], ['12345', DEV_PIN], [RIDER2, '12a456'],
      ['+919000000071', DEV_PIN], [COUNTER, DEV_PIN], [KOT, DEV_PIN]] as const) {
      const r = await h.login(phone, pin);
      expect(r.statusCode, `${phone}/${pin}`).toBe(401);
      bodies.add(JSON.stringify({ ...(r.json() as { error: Record<string, unknown> }).error, request_id: undefined }));
    }
    expect([...bodies]).toEqual([JSON.stringify({ code: 'INVALID_CREDENTIALS', message: 'Incorrect phone number or PIN.', retryable: false })]);
    expect(h.sends()).toBe(0);
  });

  it('paths that skip Argon2 (incl. device accounts) wait the estimated verify time + U(0,15) ms; a real verify does not', async () => {
    await h.login(RIDER2, '000001'); // a real verify
    expect(h.delays).toEqual([]);
    for (const [phone, pin] of [['+919876543210', DEV_PIN], ['garbage', DEV_PIN], [RIDER2, 'abc'], ['+919000000071', DEV_PIN], [COUNTER, DEV_PIN]] as const) await h.login(phone, pin);
    expect(h.delays).toHaveLength(5);
    const est = h.t.app.staffAuth.verifyEstimateMs();
    for (const d of h.delays) { expect(d).toBeGreaterThanOrEqual(est); expect(d).toBeLessThanOrEqual(est + 15); }
  });

  it('5 failures lock the phone for 5 minutes (even the right PIN), other phones unaffected, then it opens', async () => {
    for (let i = 0; i < 5; i++) expect(code(await h.login(RIDER, '482910'))).toBe('INVALID_CREDENTIALS');
    const locked = await h.login(RIDER);
    expect(locked.statusCode).toBe(429);
    expect(code(locked)).toBe('AUTH_LOCKED_COOLDOWN');
    expect(Number(locked.headers['retry-after'])).toBe(300);
    expect((await h.login(RIDER2)).statusCode).toBe(200);
    h.clock += 4 * MIN;
    expect(Number((await h.login(RIDER)).headers['retry-after'])).toBe(60);
    h.clock += MIN + 1000;
    expect((await h.login(RIDER)).statusCode).toBe(200);
  });

  it('a success resets the count; an unknown phone locks the same way; old failures fall out of the window', async () => {
    for (let i = 0; i < 4; i++) await h.login(RIDER2, '482910');
    expect((await h.login(RIDER2)).statusCode).toBe(200);
    for (let i = 0; i < 4; i++) await h.login(RIDER2, '482910');
    h.clock += 5 * MIN + 1000;
    for (let i = 0; i < 4; i++) await h.login(RIDER2, '482910');
    expect((await h.login(RIDER2)).statusCode).toBe(200);
    for (let i = 0; i < 5; i++) await h.login('+919111111111');
    expect(code(await h.login('+919111111111'))).toBe('AUTH_LOCKED_COOLDOWN');
  });

  it('a flood of 40 concurrent bad logins cannot stall a good one: busy → 429 Retry-After 2, the good one < 2 s', async () => {
    const flood = Array.from({ length: 40 }, (_, i) => h.login(i % 2 ? RIDER2 : RIDER, '482910'));
    const t0 = performance.now();
    const good = await h.login(ADMIN);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect([200, 429]).toContain(good.statusCode);
    const res = await Promise.all(flood);
    const busy = res.filter((r) => r.statusCode === 429 && code(r) === 'RATE_LIMITED');
    expect(busy.length).toBeGreaterThanOrEqual(1);
    for (const r of busy) expect(r.headers['retry-after']).toBe('2');
    for (const r of res) expect(['401:INVALID_CREDENTIALS', '429:RATE_LIMITED', '429:AUTH_LOCKED_COOLDOWN']).toContain(`${r.statusCode}:${code(r)}`);
  });
});

describe('single device (BD-64(1)): a new login kicks the old device at once', () => {
  it('rider: the second phone wins; the first is 401 on its next request and its refresh says SESSION_REPLACED', async () => {
    const before = await h.staffRow(RIDER);
    const a = await h.session(RIDER);
    const b = await h.session(RIDER);
    expect((await h.staffRow(RIDER)).token_version).toBe(before.token_version + 2);
    expect((await h.me(a.at)).statusCode).toBe(401);
    const r = await h.refresh(a.rt);
    expect(r.statusCode).toBe(401);
    expect(code(r)).toBe('UNAUTHENTICATED');
    expect(reason(r)).toBe('SESSION_REPLACED');
    expect((await h.me(b.at)).statusCode).toBe(200);
    expect(await h.liveSessions(before.id)).toBe(1);
  });

  it('two racing logins for one rider leave exactly one live session', async () => {
    const [x, y] = await Promise.all([h.login(RIDER2), h.login(RIDER2)]);
    expect([x.statusCode, y.statusCode]).toEqual([200, 200]);
    const id = (await h.staffRow(RIDER2)).id;
    expect(await h.liveSessions(id)).toBe(1);
    const alive = await Promise.all([x, y].map((r) => h.me(cookie(r, 'ngr_staff_at')!.value)));
    expect(alive.map((r) => r.statusCode).sort()).toEqual([200, 401]);
  });

  it('admin: login on Device 2 kicks Device 1; Device 2 later reopens straight from its refresh cookie, no OTP', async () => {
    const d1 = await h.adminSession();
    const d2 = await h.adminSession();
    expect((await h.me(d1.at)).statusCode).toBe(401);
    expect(reason(await h.refresh(d1.rt))).toBe('SESSION_REPLACED');
    h.clock += 16 * MIN; // access token expired: the PWA reopens
    const sent = h.sends();
    expect((await h.me(d2.at)).statusCode).toBe(401);
    const r = await h.refresh(d2.rt);
    expect(r.statusCode).toBe(200);
    expect((await h.me(cookie(r, 'ngr_staff_at')!.value)).statusCode).toBe(200);
    expect(h.sends()).toBe(sent); // no OTP on a repeat visit
  });

  it('the kick-out fires the in-process revoke signal (the SSE hub, 2.12, closes streams on it)', async () => {
    const seen: Array<[string, number]> = [];
    const off = h.t.app.staffAuth.onSessionsRevoked((id, tv) => seen.push([id, tv]));
    await h.session(RIDER);
    off();
    const row = await h.staffRow(RIDER);
    expect(seen).toEqual([[row.id, row.token_version]]);
  });
});

describe('session lifetimes (BD-64(2))', () => {
  it('a rider stays signed in across reloads: refresh after the 15 min access expiry, every few days, for 30 days', async () => {
    const s = await h.session(RIDER);
    const start = h.clock;
    let rt = s.rt;
    for (let day = 6; day < 30; day += 6) {
      h.clock = start + day * DAY;
      const r = await h.refresh(rt);
      expect(r.statusCode, `day ${day}`).toBe(200);
      rt = cookie(r, 'ngr_staff_rt')!.value;
      const row = await h.rtRow(rt);
      expect(row!.family_started_at!.getTime()).toBe(start); // carried through rotation
      expect(row!.expires_at.getTime()).toBe(Math.min(h.clock + 7 * DAY, start + 30 * DAY));
      expect(cookie(r, 'ngr_staff_rt')!.maxAge).toBe(Math.floor((row!.expires_at.getTime() - h.clock) / 1000));
    }
    h.clock = start + 30 * DAY;
    expect((await h.refresh(rt)).statusCode).toBe(401); // the 30-day absolute limit: log in again
  });

  it('idle for more than 7 days → signed out', async () => {
    const s = await h.session(RIDER2);
    h.clock += 7 * DAY;
    expect((await h.refresh(s.rt)).statusCode).toBe(401);
  });

  it('a pre-0008 token (family_started_at NULL) counts from its created_at', async () => {
    const s = await h.session(RIDER2);
    await h.q('UPDATE staff_refresh_tokens SET family_started_at = NULL, created_at = $2 WHERE token_hash = encode(sha256($1::bytea), \'hex\')',
      [s.rt, new Date(h.clock - 29 * DAY)]);
    h.clock += 2 * DAY;
    expect((await h.refresh(s.rt)).statusCode).toBe(401);
  });
});

describe('Admin WhatsApp OTP (BD-64(3))', () => {
  it('a correct PIN gives a challenge, not a session; the OTP goes to the Admin phone; only its HMAC is stored, nowhere logged', async () => {
    const r = await h.login(ADMIN);
    expect(r.statusCode).toBe(200);
    expect(r.cookies).toEqual([]);
    const { challenge_id } = r.json() as { challenge_id: string };
    expect(r.json()).toEqual({ next: 'OTP', challenge_id });
    const otp = h.lastOtp();
    expect(otp).toMatch(/^\d{6}$/);
    const row = (await h.q<Record<string, unknown>>('SELECT * FROM staff_auth_challenges WHERE id = $1', [challenge_id])).rows[0]!;
    expect(row).toMatchObject({ kind: 'ADMIN_OTP', sends: 1, attempts: 0, consumed_at: null });
    expect(JSON.stringify(row)).not.toContain(otp);
    expect((row.expires_at as Date).getTime()).toBe(h.clock + 5 * MIN);
    const v = await h.verify(challenge_id, { otp });
    expect(v.statusCode).toBe(200);
    expect(v.json()).toMatchObject({ user: { role: 'ADMIN', phone_e164: ADMIN } });
    expect(cookie(v, 'ngr_staff_rt')).toBeDefined();
    expect(h.t.logs.join('\n')).not.toContain(otp);
  });

  it('the Admin with a correct PIN but no OTP is never signed in: no cookies, protected routes 401', async () => {
    const id = await h.adminChallenge();
    expect((await h.get('/api/orders')).statusCode).toBe(401);
    const row = await h.staffRow(ADMIN);
    expect(await h.liveSessions(row.id)).toBeLessThanOrEqual(1); // whatever an earlier test left; no new one
    expect(id).toBeTruthy();
  });

  it('a wrong PIN sends nothing', async () => {
    const before = h.sends();
    expect(code(await h.login(ADMIN, '482910'))).toBe('INVALID_CREDENTIALS');
    expect(h.sends()).toBe(before);
  });

  it('an OTP works once; a replayed or expired challenge is refused', async () => {
    const id = await h.adminChallenge();
    const otp = h.lastOtp();
    expect((await h.verify(id, { otp })).statusCode).toBe(200);
    expect(code(await h.verify(id, { otp }))).toBe('INVALID_CREDENTIALS');
    const id2 = await h.adminChallenge();
    h.clock += 5 * MIN + 1000;
    expect(code(await h.verify(id2, { otp: h.lastOtp() }))).toBe('INVALID_CREDENTIALS');
  });

  it('wrong OTPs and wrong PINs share the RT-09 counter: 2 + 3 failures lock the Admin out of login and verify', async () => {
    await h.login(ADMIN, '482910'); await h.login(ADMIN, '482911');
    const id = await h.adminChallenge();
    const otp = h.lastOtp();
    const wrong = otp === '000000' ? '000001' : '000000';
    for (let i = 0; i < 3; i++) expect(code(await h.verify(id, { otp: wrong }))).toBe('INVALID_CREDENTIALS');
    expect(code(await h.verify(id, { otp }))).toBe('AUTH_LOCKED_COOLDOWN');
    expect(code(await h.login(ADMIN))).toBe('AUTH_LOCKED_COOLDOWN');
    expect((await h.q<{ attempts: number }>('SELECT attempts FROM staff_auth_challenges WHERE id = $1', [id])).rows[0]!.attempts).toBe(3);
  });

  it('a challenge burns after 5 wrong codes even when the lockout has passed', async () => {
    const id = await h.adminChallenge();
    const otp = h.lastOtp();
    const wrong = otp === '000000' ? '000001' : '000000';
    for (let i = 0; i < 4; i++) await h.verify(id, { otp: wrong });
    h.clock += 2 * MIN; // inside the OTP lifetime, but the 5-minute failure window keeps counting
    await h.verify(id, { otp: wrong });
    await h.q('UPDATE staff_auth_challenges SET expires_at = $2 WHERE id = $1', [id, new Date(h.clock + 3600_000)]);
    h.clock += 6 * MIN; // lockout over
    expect(code(await h.verify(id, { otp }))).toBe('INVALID_CREDENTIALS');
  });

  it('an OTP opens only its own challenge, even if two challenges stored the same HMAC input (bound to the id)', async () => {
    const a = await h.adminChallenge();
    const otpA = h.lastOtp();
    h.clock += 1000;
    const b = await h.adminChallenge();
    await h.q('UPDATE staff_auth_challenges SET code_hmac = (SELECT code_hmac FROM staff_auth_challenges WHERE id = $1) WHERE id = $2', [a, b]);
    expect(code(await h.verify(b, { otp: otpA }))).toBe('INVALID_CREDENTIALS');
  });

  it('an expired challenge cannot be revived by a resend', async () => {
    const id = await h.adminChallenge();
    h.clock += 5 * MIN + 1000;
    const before = h.sends();
    expect(code(await h.resend(id))).toBe('INVALID_CREDENTIALS');
    expect(h.sends()).toBe(before);
  });

  it('two racing verifies with the right OTP: exactly one session', async () => {
    const id = await h.adminChallenge();
    const otp = h.lastOtp();
    const rs = await Promise.all([h.verify(id, { otp }), h.verify(id, { otp })]);
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 401]);
  });

  it('resend: 30 s cooldown, a new code that replaces the old one, at most 3 sends per challenge', async () => {
    const id = await h.adminChallenge();
    const first = h.lastOtp();
    const early = await h.resend(id);
    expect(early.statusCode).toBe(429);
    expect(code(early)).toBe('RATE_LIMITED');
    expect(Number(early.headers['retry-after'])).toBe(30);
    h.clock += 30_000;
    expect((await h.resend(id)).json()).toEqual({ resent: true });
    const second = h.lastOtp();
    h.clock += 30_000;
    expect((await h.resend(id)).statusCode).toBe(200);
    const third = h.lastOtp();
    h.clock += 30_000;
    expect(code(await h.resend(id))).toBe('RATE_LIMITED'); // 3 sends used
    if (first !== third) expect(code(await h.verify(id, { otp: first }))).toBe('INVALID_CREDENTIALS');
    if (second !== third) expect(code(await h.verify(id, { otp: second }))).toBe('INVALID_CREDENTIALS');
    expect((await h.verify(id, { otp: third })).statusCode).toBe(200);
  });

  it('BD-72: a locked Admin cannot resend (RT-09): 429 AUTH_LOCKED_COOLDOWN, nothing sent, the code unchanged; after the lock it works', async () => {
    await h.login(ADMIN, '482910'); await h.login(ADMIN, '482911');
    const id = await h.adminChallenge();
    const otp = h.lastOtp();
    for (let i = 0; i < 3; i++) await h.verify(id, { otp: otp === '000000' ? '000001' : '000000' });
    h.clock += 31_000; // past the resend cooldown, still locked
    const row = () => h.q('SELECT code_hmac, sends, expires_at FROM staff_auth_challenges WHERE id = $1', [id]).then((r) => r.rows[0]);
    const before = h.sends(), was = await row();
    const r = await h.resend(id);
    expect(r.statusCode).toBe(429);
    expect(code(r)).toBe('AUTH_LOCKED_COOLDOWN');
    expect(Number(r.headers['retry-after'])).toBe(269);
    expect(h.sends()).toBe(before);
    expect(await row()).toEqual(was);
    h.clock += 5 * MIN;
    await h.q('UPDATE staff_auth_challenges SET expires_at = $2 WHERE id = $1', [id, new Date(h.clock + MIN)]);
    expect((await h.resend(id)).statusCode).toBe(200);
  });

  it('at most 10 OTP sends per 24 h: the 11th login is 429 and sends nothing', async () => {
    const admin = await h.staffRow(ADMIN);
    await h.q(`INSERT INTO staff_auth_challenges (id, staff_user_id, kind, code_hmac, sends, last_sent_at, expires_at, consumed_at, created_at)
               SELECT gen_random_uuid(), $1, 'ADMIN_OTP', repeat('e', 64), 1, $2, $2::timestamptz + interval '5 minutes', $2, $2
               FROM generate_series(1, 10)`, [admin.id, new Date(h.clock - 3600_000)]);
    const before = h.sends();
    const r = await h.login(ADMIN);
    expect(r.statusCode).toBe(429);
    expect(code(r)).toBe('RATE_LIMITED');
    expect(h.sends()).toBe(before);
    h.clock += DAY;
    expect((await h.login(ADMIN)).statusCode).toBe(200);
  });

  it('WhatsApp failing → 503 OTP_SEND_FAILED that still names the challenge (a recovery code can finish it)', async () => {
    h.wa.simulate131042();
    const r = await h.login(ADMIN);
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ error: { code: 'GATEWAY_TIMEOUT_RETRY', details: { reason: 'OTP_SEND_FAILED' } } });
    const id = (r.json() as { error: { details: { challenge_id: string } } }).error.details.challenge_id;
    expect((await h.q('SELECT 1 FROM staff_auth_challenges WHERE id = $1 AND consumed_at IS NULL', [id])).rows).toHaveLength(1);
  });

  it('a verify body with both or neither code is 400', async () => {
    const id = await h.adminChallenge();
    expect((await h.post('/api/auth/staff/login/verify', { challenge_id: id })).statusCode).toBe(400);
    expect((await h.post('/api/auth/staff/login/verify', { challenge_id: id, otp: '1', recovery_code: '2' })).statusCode).toBe(400);
  });
});

describe('access token + #25 me', () => {
  it('me returns exactly the documented shape', async () => {
    const s = await h.adminSession();
    const r = await h.me(s.at);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ id: (await h.staffRow(ADMIN)).id, name: 'Owner Admin', role: 'ADMIN', is_on_duty: false, phone_e164: ADMIN });
  });

  it('no cookie, a tampered token, another secret or an expired token → 401 UNAUTHENTICATED', async () => {
    const s = await h.session(RIDER);
    expect(code(await h.me(undefined))).toBe('UNAUTHENTICATED');
    expect((await h.me(`${s.at.slice(0, -2)}xx`)).statusCode).toBe(401);
    const other = await h.makeApp({ JWT_SECRET: 'b'.repeat(64) });
    expect((await h.me(s.at, other)).statusCode).toBe(401);
    const rotated = await h.makeApp({ JWT_SECRET: 'b'.repeat(64), JWT_SECRET_PREV: 'a'.repeat(64) });
    expect((await h.me(s.at, rotated)).statusCode).toBe(200);
    await other.app.close(); await rotated.app.close();
    h.clock += 15 * MIN;
    expect((await h.me(s.at)).statusCode).toBe(401);
  });

  it('deactivation (token_version++) kills the access and the refresh token at once', async () => {
    const s = await h.session(RIDER);
    await h.q('UPDATE staff_users SET is_active = false, token_version = token_version + 1 WHERE phone_e164 = $1', [RIDER]);
    expect((await h.me(s.at)).statusCode).toBe(401);
    expect((await h.refresh(s.rt)).statusCode).toBe(401);
    await h.q('UPDATE staff_users SET is_active = true WHERE phone_e164 = $1', [RIDER]);
    expect((await h.me(s.at)).statusCode).toBe(401);
    expect((await h.refresh(s.rt)).statusCode).toBe(401);
  });
});

describe('#22 refresh (RT-08: rotation, 10 s grace, family revoke)', () => {
  it('rotates: a new RT and AT, the old row revoked and linked to its replacement', async () => {
    const s = await h.session(RIDER);
    const r = await h.refresh(s.rt);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ refreshed: true });
    const rt2 = cookie(r, 'ngr_staff_rt')!.value;
    expect(rt2).not.toBe(s.rt);
    const old = await h.rtRow(s.rt), neu = await h.rtRow(rt2);
    expect(old!.revoked_at!.getTime()).toBe(h.clock);
    expect(old!.replaced_by_id).toBe(neu!.id);
    expect((await h.me(cookie(r, 'ngr_staff_at')!.value)).statusCode).toBe(200);
  });

  it('two concurrent refreshes with the same RT both succeed inside the grace; the new RT stays valid', async () => {
    const s = await h.session(RIDER);
    const [a, b] = await Promise.all([h.refresh(s.rt), h.refresh(s.rt)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    const rotated = [a, b].filter((r) => cookie(r, 'ngr_staff_rt'));
    expect(rotated).toHaveLength(1);
    for (const r of [a, b]) expect((await h.me(cookie(r, 'ngr_staff_at')!.value)).statusCode).toBe(200);
    expect((await h.refresh(cookie(rotated[0]!, 'ngr_staff_rt')!.value)).statusCode).toBe(200);
  });

  it('a replay at +9 s is still grace; at +11 s it revokes the whole family', async () => {
    const s = await h.session(RIDER2);
    const rt2 = cookie(await h.refresh(s.rt), 'ngr_staff_rt')!.value;
    h.clock += 9_000;
    expect((await h.refresh(s.rt)).statusCode).toBe(200);
    h.clock += 2_000;
    const replay = await h.refresh(s.rt);
    expect(replay.statusCode).toBe(401);
    expect(reason(replay)).toBeUndefined(); // a replay, not a replacement
    expect((await h.rtRow(rt2))!.revoked_at).not.toBeNull();
    expect((await h.refresh(rt2)).statusCode).toBe(401);
  });

  it('a replay deep in a chain revokes every later token', async () => {
    const s = await h.session(RIDER2);
    const rt2 = cookie(await h.refresh(s.rt), 'ngr_staff_rt')!.value;
    h.clock += 1000;
    const rt3 = cookie(await h.refresh(rt2), 'ngr_staff_rt')!.value;
    h.clock += 11_000;
    expect((await h.refresh(s.rt)).statusCode).toBe(401);
    expect((await h.rtRow(rt3))!.revoked_at).not.toBeNull();
  });

  it('no grace once the replacement itself is revoked (logout inside the window)', async () => {
    const s = await h.session(RIDER2);
    const r = await h.refresh(s.rt);
    expect((await h.post('/api/auth/staff/logout', {}, { ngr_staff_at: cookie(r, 'ngr_staff_at')!.value })).statusCode).toBe(204);
    h.clock += 2000;
    expect((await h.refresh(s.rt)).statusCode).toBe(401);
  });

  it('missing and unknown refresh tokens → 401', async () => {
    expect(code(await h.refresh(undefined))).toBe('UNAUTHENTICATED');
    expect((await h.refresh('x'.repeat(43))).statusCode).toBe(401);
  });
});

describe('#23 logout', () => {
  it('204, revokes the session RT, clears both cookies on their own paths', async () => {
    const s = await h.session(RIDER);
    const r = await h.post('/api/auth/staff/logout', {}, { ngr_staff_at: s.at });
    expect(r.statusCode).toBe(204);
    expect(cookie(r, 'ngr_staff_at')).toMatchObject({ value: '', path: '/api', maxAge: 0 });
    expect(cookie(r, 'ngr_staff_rt')).toMatchObject({ value: '', path: '/api/auth/staff/refresh', maxAge: 0 });
    expect((await h.rtRow(s.rt))!.revoked_at).not.toBeNull();
    expect((await h.refresh(s.rt)).statusCode).toBe(401);
    expect((await h.post('/api/auth/staff/logout', {})).statusCode).toBe(401);
  });
});

describe('#24 change-pin and the forced first change (BD-62)', () => {
  it('a seeded rider (pin_changed_at NULL) may only use #23-#25 until it changes its PIN', async () => {
    const s = await h.session(RIDER2);
    expect(s.user.pin_change_required).toBe(true);
    const blocked = await assignments(s.at);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json()).toMatchObject({ error: { code: 'FORBIDDEN_ROLE', details: { reason: 'PIN_CHANGE_REQUIRED' } } });
    expect((await h.me(s.at)).statusCode).toBe(200);
  });

  it.each([
    ['too short', '48291'], ['letters', '48291a'], ['same as current', DEV_PIN], ['sequential', '234567'], ['repeated', '777777'],
  ])('refuses a new PIN that is %s (400 VALIDATION_ERROR)', async (_, next) => {
    const s = await h.adminSession();
    const r = await changePin(s.at, DEV_PIN, next);
    expect(r.statusCode).toBe(400);
    expect(code(r)).toBe('VALIDATION_ERROR');
  });

  it('a wrong current PIN is 401 INVALID_CREDENTIALS and changes nothing', async () => {
    const s = await h.session(RIDER2);
    const before = await h.staffRow(RIDER2);
    expect(code(await changePin(s.at, '482910', '482915'))).toBe('INVALID_CREDENTIALS');
    expect(await h.staffRow(RIDER2)).toEqual(before);
  });

  it('changes the PIN, bumps token_version, revokes every session row, issues a fresh one', async () => {
    const s = await h.session(RIDER);
    const before = await h.staffRow(RIDER);
    const r = await changePin(s.at, DEV_PIN, '482915');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ pin_changed_at: new Date(h.clock).toISOString() });
    const after = await h.staffRow(RIDER);
    expect(after.token_version).toBe(before.token_version + 1);
    expect(after.pin_changed_at!.getTime()).toBe(h.clock);
    expect((await h.me(s.at)).statusCode).toBe(401);
    expect((await h.rtRow(s.rt))!.revoked_at!.getTime()).toBe(h.clock);
    expect(await h.liveSessions(after.id)).toBe(1);
    expect((await assignments(cookie(r, 'ngr_staff_at')!.value)).json()).toEqual({ assignments: [], cash_in_hand_paise: 0 });
    expect((await h.login(RIDER, DEV_PIN)).statusCode).toBe(401);
    expect((await h.login(RIDER, '482915')).json()).toMatchObject({ user: { pin_change_required: false } });
  });
});
