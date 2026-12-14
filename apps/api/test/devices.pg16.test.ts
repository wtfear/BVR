// Device pairing (BD-64(4), A-15…A-20), Admin recovery codes (BD-64(3), A-13/A-21/A-22) and `pnpm admin:reset-2fa`
// against live PG16 as app_runtime. COUNTER/KOT accounts are terminals: created by the Admin, paired with a
// one-time code, never a phone login.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { AuthHarness, ADMIN, COUNTER, RIDER, DEV_PIN, MIN, DAY, cookie, code, reason, type Res } from './support/authHarness.js';
import { jsonHeaders } from './support/app.js';
import { resetAdmin2fa } from '../src/cli/resetAdmin2fa.js';
import { staffSecretKeys } from '../src/plugins/staffSecrets.js';

const h = new AuthHarness();
beforeAll(async () => {
  await h.setup();
  // The Admin here has already changed the seeded PIN (BD-62), so the device routes are not held behind #24.
  await h.q("UPDATE staff_users SET pin_changed_at = now() WHERE role = 'ADMIN'");
}, 60_000);
afterAll(async () => { await h.teardown(); });
// Past lockouts and the 24 h Admin OTP send budget; a fresh app because A-19's 10/h/user limit runs on wall-clock time.
beforeEach(async () => { h.clock += DAY + MIN; await h.restart(); });

type Device = { id: string; name: string; role: string; is_active: boolean; paired: boolean; last_seen_at: string | null; pairing_code_expires_at: string | null; created_at: string };
const admin = (method: 'GET' | 'POST' | 'PATCH', url: string, at: string, payload?: unknown): Promise<Res> =>
  h.t.app.inject({ method, url, headers: method === 'GET' ? { 'x-real-ip': h.ip() } : { ...jsonHeaders, 'x-real-ip': h.ip() }, cookies: { ngr_staff_at: at }, ...(payload !== undefined ? { payload: payload as object } : {}) });
const kot = (at: string) => h.get('/api/orders', at); // #26: COUNTER|KOT|ADMIN

async function newDevice(at: string, name = 'Counter Tab 1', role = 'COUNTER'): Promise<Device> {
  const r = await admin('POST', '/api/admin/devices', at, { name, role });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as Device;
}
async function pairingCode(at: string, id: string): Promise<string> {
  const r = await admin('POST', `/api/admin/devices/${id}/pairing-code`, at, {});
  expect(r.statusCode, r.body).toBe(200);
  return (r.json() as { code: string }).code;
}

describe('A-16/A-17/A-18 device accounts (ADMIN only)', () => {
  it('creates a COUNTER/KOT account with a placeholder phone and an unusable PIN; the DTO never shows either', async () => {
    const a = await h.adminSession();
    const d = await newDevice(a.at, 'Counter Tab 1');
    expect(d).toEqual({ id: d.id, name: 'Counter Tab 1', role: 'COUNTER', is_active: true, paired: false, last_seen_at: null, pairing_code_expires_at: null, created_at: new Date(h.clock).toISOString() });
    const row = (await h.q<{ phone_e164: string; pin_hash: string; pin_changed_at: Date | null }>('SELECT phone_e164, pin_hash, pin_changed_at FROM staff_users WHERE id = $1', [d.id])).rows[0]!;
    expect(row.phone_e164).toMatch(/^\+910000\d{6}$/); // fails /^[6-9]\d{9}$/: no phone login can ever reach it
    expect(row.pin_hash).toMatch(/^\$argon2id\$/);
    expect(code(await h.login(row.phone_e164.slice(3), DEV_PIN))).toBe('INVALID_CREDENTIALS');
    expect(Object.keys(d)).not.toContain('phone_e164');
  });

  it('lists only device accounts (seeded ones included), never riders or the Admin', async () => {
    const a = await h.adminSession();
    await newDevice(a.at, 'Kitchen Tab', 'KOT');
    const r = await admin('GET', '/api/admin/devices', a.at);
    expect(r.statusCode).toBe(200);
    const list = (r.json() as { devices: Device[] }).devices;
    expect(list.map((d) => d.role).every((x) => x === 'COUNTER' || x === 'KOT')).toBe(true);
    expect(list.map((d) => d.name)).toEqual(expect.arrayContaining(['Counter ST-13', 'Kitchen ST-A18', 'Kitchen Tab']));
    expect(JSON.stringify(list)).not.toMatch(/\+91|argon2/);
  });

  it('renames; an unknown id, a rider id or a bad name is refused', async () => {
    const a = await h.adminSession();
    const d = await newDevice(a.at);
    const r = await admin('PATCH', `/api/admin/devices/${d.id}`, a.at, { name: 'Backup Phone' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: d.id, name: 'Backup Phone' });
    expect(code(await admin('PATCH', `/api/admin/devices/019b0000-0000-7000-8000-00000000dead`, a.at, { name: 'x1' }))).toBe('NOT_FOUND');
    expect(code(await admin('PATCH', `/api/admin/devices/${(await h.staffRow(RIDER)).id}`, a.at, { name: 'x1' }))).toBe('NOT_FOUND');
    expect(code(await admin('PATCH', `/api/admin/devices/not-a-uuid`, a.at, { name: 'x1' }))).toBe('VALIDATION_ERROR');
    expect(code(await admin('PATCH', `/api/admin/devices/${d.id}`, a.at, { name: '' }))).toBe('VALIDATION_ERROR');
    expect(code(await admin('POST', '/api/admin/devices', a.at, { name: 'Boss 2', role: 'ADMIN' }))).toBe('VALIDATION_ERROR');
  });

  it('riders cannot reach the device routes (403), nor can an anonymous caller (401)', async () => {
    const r = await h.session(RIDER);
    expect(code(await admin('GET', '/api/admin/devices', r.at))).toBe('FORBIDDEN_ROLE');
    expect((await h.get('/api/admin/devices')).statusCode).toBe(401);
  });
});

describe('A-19 pairing code + A-15 pair', () => {
  it('the code is 8 Crockford characters for 10 minutes; only its HMAC is stored', async () => {
    const a = await h.adminSession();
    const d = await newDevice(a.at);
    const r = await admin('POST', `/api/admin/devices/${d.id}/pairing-code`, a.at, {});
    const { code: c, expires_at } = r.json() as { code: string; expires_at: string };
    expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(expires_at).toBe(new Date(h.clock + 10 * MIN).toISOString());
    const rows = (await h.q<Record<string, unknown>>("SELECT * FROM staff_auth_challenges WHERE staff_user_id = $1 AND kind = 'DEVICE_PAIRING'", [d.id])).rows;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(c);
    const listed = ((await admin('GET', '/api/admin/devices', a.at)).json() as { devices: Device[] }).devices.find((x) => x.id === d.id)!;
    expect(listed.pairing_code_expires_at).toBe(expires_at);
  });

  it('pairs: a normal staff session, 30 d idle cookie, no forced PIN change; typed loosely (lower case, dash, O for 0)', async () => {
    const a = await h.adminSession();
    const d = await newDevice(a.at);
    const c = await pairingCode(a.at, d.id);
    const typed = `${c.slice(0, 4)}-${c.slice(4)}`.toLowerCase().replace(/0/g, 'o').replace(/1/g, 'l');
    const r = await h.pair(typed, 'Lenovo M10');
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ user: { id: d.id, role: 'COUNTER', name: 'Counter Tab 1', pin_change_required: false } });
    expect(cookie(r, 'ngr_staff_rt')!.maxAge).toBe(30 * 24 * 3600);
    const rt = cookie(r, 'ngr_staff_rt')!.value;
    const row = await h.rtRow(rt);
    expect(row!.expires_at.getTime()).toBe(h.clock + 30 * DAY);
    expect((await kot(cookie(r, 'ngr_staff_at')!.value)).statusCode).toBe(200);
    const listed = ((await admin('GET', '/api/admin/devices', a.at)).json() as { devices: Device[] }).devices.find((x) => x.id === d.id)!;
    expect(listed).toMatchObject({ paired: true, last_seen_at: new Date(h.clock).toISOString(), pairing_code_expires_at: null });
  });

  it('a counter stays paired indefinitely while used at least every 30 days (no absolute limit)', async () => {
    const a = await h.adminSession();
    const d = await newDevice(a.at);
    let rt = cookie(await h.pair(await pairingCode(a.at, d.id)), 'ngr_staff_rt')!.value;
    for (let i = 0; i < 5; i++) {
      h.clock += 29 * DAY;
      const r = await h.refresh(rt);
      expect(r.statusCode, `refresh ${i}`).toBe(200);
      rt = cookie(r, 'ngr_staff_rt')!.value;
    }
    h.clock += 30 * DAY;
    expect((await h.refresh(rt)).statusCode).toBe(401); // 30 days unused: pair again
  });

  it('a code works once; an expired code, a superseded code and a code for a deactivated device are refused alike', async () => {
    const a = await h.adminSession();
    const d = await newDevice(a.at);
    const c1 = await pairingCode(a.at, d.id);
    const c2 = await pairingCode(a.at, d.id); // supersedes c1
    expect(code(await h.pair(c1))).toBe('INVALID_CREDENTIALS');
    expect((await h.pair(c2)).statusCode).toBe(200);
    expect(code(await h.pair(c2))).toBe('INVALID_CREDENTIALS');
    const c3 = await pairingCode(a.at, d.id);
    h.clock += 10 * MIN + 1000;
    expect(code(await h.pair(c3))).toBe('INVALID_CREDENTIALS');
    const c4 = await pairingCode(a.at, d.id);
    await h.q('UPDATE staff_users SET is_active = false WHERE id = $1', [d.id]);
    expect(code(await h.pair(c4))).toBe('INVALID_CREDENTIALS');
    expect(code(await admin('POST', `/api/admin/devices/${d.id}/pairing-code`, a.at, {}))).toBe('NOT_FOUND');
  });

  it('5 wrong codes from one address lock that address for 5 minutes (even a right code); other addresses unaffected', async () => {
    const a = await h.adminSession();
    const d = await newDevice(a.at);
    const c = await pairingCode(a.at, d.id);
    const from = (ip: string, body: string) => h.t.app.inject({ method: 'POST', url: '/api/auth/device/pair', headers: { ...jsonHeaders, 'x-real-ip': ip }, payload: { code: body } });
    for (let i = 0; i < 5; i++) expect(code(await from('203.0.113.9', `ZZZZZZZ${i}`))).toBe('INVALID_CREDENTIALS');
    const locked = await from('203.0.113.9', c);
    expect(locked.statusCode).toBe(429);
    expect(code(locked)).toBe('AUTH_LOCKED_COOLDOWN');
    expect((await from('203.0.113.10', c)).statusCode).toBe(200);
  });

  it('two devices racing with one code: exactly one pairs', async () => {
    const a = await h.adminSession();
    const d = await newDevice(a.at);
    const c = await pairingCode(a.at, d.id);
    const rs = await Promise.all([h.pair(c), h.pair(c)]);
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 401]);
    expect(await h.liveSessions(d.id)).toBe(1);
  });

  it('re-pairing on a new tablet kicks the old one (SESSION_REPLACED); a seeded device is not forced to change a PIN', async () => {
    const a = await h.adminSession();
    const seeded = await h.staffRow(COUNTER);
    const s1 = h.toSession(await h.pair(await pairingCode(a.at, seeded.id)));
    expect((await kot(s1.at)).statusCode).toBe(200);
    const s2 = h.toSession(await h.pair(await pairingCode(a.at, seeded.id)));
    expect((await kot(s1.at)).statusCode).toBe(401);
    expect(reason(await h.refresh(s1.rt))).toBe('SESSION_REPLACED');
    expect((await kot(s2.at)).statusCode).toBe(200);
  });

  it('a device may not set a PIN (#24 is 403 for COUNTER/KOT)', async () => {
    const a = await h.adminSession();
    const s = h.toSession(await h.pair(await pairingCode(a.at, (await h.staffRow(COUNTER)).id)));
    const r = await h.post('/api/auth/staff/change-pin', { current_pin: DEV_PIN, new_pin: '482915' }, { ngr_staff_at: s.at });
    expect(code(r)).toBe('FORBIDDEN_ROLE');
  });
});

describe('A-20 revoke', () => {
  it('signs the device out at once, burns its live code, keeps the account for re-pairing', async () => {
    const a = await h.adminSession();
    const d = await newDevice(a.at);
    const s = h.toSession(await h.pair(await pairingCode(a.at, d.id)));
    const pending = await pairingCode(a.at, d.id);
    const r = await admin('POST', `/api/admin/devices/${d.id}/revoke`, a.at, {});
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: d.id, paired: false, is_active: true, pairing_code_expires_at: null });
    expect((await kot(s.at)).statusCode).toBe(401);
    expect((await h.refresh(s.rt)).statusCode).toBe(401);
    expect(code(await h.pair(pending))).toBe('INVALID_CREDENTIALS');
    expect((await h.pair(await pairingCode(a.at, d.id))).statusCode).toBe(200);
  });

  it('the revoke signal fires for the SSE hub', async () => {
    const a = await h.adminSession();
    const d = await newDevice(a.at);
    await h.pair(await pairingCode(a.at, d.id));
    const seen: string[] = [];
    const off = h.t.app.staffAuth.onSessionsRevoked((id) => seen.push(id));
    await admin('POST', `/api/admin/devices/${d.id}/revoke`, a.at, {});
    off();
    expect(seen).toEqual([d.id]);
  });
});

describe('Admin recovery codes (A-21/A-22, A-13 recovery_code)', () => {
  async function codes(): Promise<string[]> {
    const a = await h.adminSession();
    const r = await admin('POST', '/api/admin/security/recovery-codes', a.at, {});
    expect(r.statusCode, r.body).toBe(200);
    const { challenge_id } = r.json() as { challenge_id: string };
    expect(r.json()).toEqual({ next: 'OTP', challenge_id });
    const c = await admin('POST', '/api/admin/security/recovery-codes/confirm', a.at, { challenge_id, otp: h.lastOtp() });
    expect(c.statusCode, c.body).toBe(200);
    return (c.json() as { codes: string[] }).codes;
  }

  it('10 codes after an OTP step-up, shown once and stored only hashed; regenerating replaces the whole set', async () => {
    const first = await codes();
    expect(first).toHaveLength(10);
    for (const c of first) expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(new Set(first).size).toBe(10);
    const stored = (await h.q<{ code_hash: string }>('SELECT code_hash FROM staff_recovery_codes')).rows;
    expect(stored).toHaveLength(10);
    expect(JSON.stringify(stored)).not.toContain(first[0]!.replace('-', ''));
    const second = await codes();
    expect((await h.q('SELECT 1 FROM staff_recovery_codes')).rows).toHaveLength(10);
    expect(code(await h.verify(await h.adminChallenge(), { recovery_code: first[0]! }))).toBe('INVALID_CREDENTIALS');
    expect((await h.verify(await h.adminChallenge(), { recovery_code: second[0]! })).statusCode).toBe(200);
  });

  it('a recovery code finishes a login once (typed loosely); another code still works afterwards', async () => {
    const set = await codes();
    const id = await h.adminChallenge();
    expect((await h.verify(id, { recovery_code: set[1]!.toLowerCase().replace('-', ' ') })).statusCode).toBe(200);
    expect(code(await h.verify(await h.adminChallenge(), { recovery_code: set[1]! }))).toBe('INVALID_CREDENTIALS');
    expect((await h.verify(await h.adminChallenge(), { recovery_code: set[2]! })).statusCode).toBe(200);
  });

  it('when WhatsApp is down the 503 challenge can still be finished with a recovery code', async () => {
    const set = await codes();
    h.wa.simulate131042();
    const r = await h.login(ADMIN);
    expect(r.statusCode).toBe(503);
    const id = (r.json() as { error: { details: { challenge_id: string } } }).error.details.challenge_id;
    expect((await h.verify(id, { recovery_code: set[3]! })).statusCode).toBe(200);
  });

  it('the step-up needs its own challenge: a login OTP challenge or a wrong OTP is refused and changes nothing', async () => {
    const before = await codes();
    const a = await h.adminSession();
    const login = await h.adminChallenge();
    expect(code(await admin('POST', '/api/admin/security/recovery-codes/confirm', a.at, { challenge_id: login, otp: h.lastOtp() }))).toBe('INVALID_CREDENTIALS');
    const r = await admin('POST', '/api/admin/security/recovery-codes', a.at, {});
    const { challenge_id } = r.json() as { challenge_id: string };
    const otp = h.lastOtp();
    expect(code(await admin('POST', '/api/admin/security/recovery-codes/confirm', a.at, { challenge_id, otp: otp === '000000' ? '000001' : '000000' }))).toBe('INVALID_CREDENTIALS');
    expect((await h.verify(await h.adminChallenge(), { recovery_code: before[4]! })).statusCode).toBe(200);
  });
});

describe('pnpm admin:reset-2fa (BD-64(3))', () => {
  it('signs the Admin out everywhere, replaces the recovery set, prints 10 new codes', async () => {
    const s = await h.adminSession();
    const out = await resetAdmin2fa(h.db, staffSecretKeys(h.config), new Date(h.clock));
    expect(out.codes).toHaveLength(10);
    expect((await h.me(s.at)).statusCode).toBe(401);
    expect(reason(await h.refresh(s.rt))).toBe('SESSION_REPLACED');
    expect((await h.verify(await h.adminChallenge(), { recovery_code: out.codes[0]! })).statusCode).toBe(200);

    // a second Admin (#68): say which one, or nothing happens (BD-84)
    await h.q(`INSERT INTO staff_users (id, name, phone_e164, role, pin_hash) SELECT $1, 'Second', '+919812300099', 'ADMIN', pin_hash FROM staff_users WHERE phone_e164 = $2`, [crypto.randomUUID(), ADMIN]);
    const reset = (phone?: string) => resetAdmin2fa(h.db, staffSecretKeys(h.config), new Date(h.clock), phone);
    await expect(reset()).rejects.toThrow(/found 2/);
    for (const p of ['9812300098', 'nonsense']) await expect(reset(p)).rejects.toThrow(/no active ADMIN/);
    expect((await reset('9812300099')).adminId).toBe((await h.staffRow('+919812300099')).id);
  });
});
