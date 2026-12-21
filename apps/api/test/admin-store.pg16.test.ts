// Store hours, staff, settings and print agent tokens #50-#53, #67-#72, #78, #79, A-1 to A-4 on live PG16 (Slice 2.14b,
// BD-82, BD-84): API:L209-L212, L219, L220, L226; C1:L467-L471; PRD:L359. Requests go through the real login and guards.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import {
  DateOverrideResponseSchema, DateOverridesResponseSchema, DeviceTokenCreatedSchema, DeviceTokensResponseSchema, ManualOverrideCreatedSchema, ManualOverrideResponseSchema,
  routeByNumber, SettingsResponseSchema, SSE_PAYLOAD_SCHEMAS, StaffDeactivatedSchema, StaffListSchema, StaffMemberSchema, StoreSchedulesSchema, type StoreShift,
} from '@bvr/contracts';
import { sql } from '@bvr/db';
import { ADMIN, AuthHarness, code, COUNTER, reason, RIDER, RIDER2, sha256, type Res } from './support/authHarness.js';
import { jsonHeaders } from './support/app.js';
import { Semaphore } from '../src/plugins/auth.js';
import { dispatch, LUNCH, placedOrder } from './support/checkoutFlow.js';

const h = new AuthHarness();
const published: Array<{ type: keyof typeof SSE_PAYLOAD_SCHEMAS; payload: Record<string, unknown> }> = [];
let admin = '', counter = '', rider = '';
const HOUR = 3_600_000;

beforeAll(async () => {
  h.clock = LUNCH; // Friday 11 December 2026, 13:00 IST
  h.extra = { staffEvents: { publish: (type, payload) => { SSE_PAYLOAD_SCHEMAS[type].parse(payload); published.push({ type, payload: payload as Record<string, unknown> }); } } };
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()');
  counter = (await h.deviceSession(COUNTER)).at;
  rider = (await h.session(RIDER)).at;
  admin = (await h.adminSession()).at;
}, 60_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => { await h.restart(); published.length = 0; h.clock = LUNCH; });

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
const call = (method: Method, url: string, body?: unknown, at = admin): Promise<Res> => h.t.app.inject({
  method, url, cookies: at === '' ? {} : { ngr_staff_at: at }, headers: { 'x-real-ip': h.ip(), ...(method === 'GET' ? {} : jsonHeaders) }, ...(body === undefined ? {} : { payload: body as object }) });
const good = <T>(r: Res, status: number, schema: { parse(v: unknown): T }): T => { expect(r.statusCode, r.body).toBe(status); return schema.parse(r.json()); };
const bad = async (p: Promise<Res>, what: string, why?: string) => { const r = await p; expect([r.statusCode, code(r)], `${what}: ${r.body}`).toEqual([400, 'VALIDATION_ERROR']); if (why) expect(reason(r), what).toBe(why); };
const iso = (ms: number) => new Date(ms).toISOString();

const SCHED = '/api/admin/store/schedules', DAYS = '/api/admin/store/date-overrides', OVER = '/api/admin/store/overrides', STAFF = '/api/admin/staff', SETTINGS = '/api/admin/settings', TOKENS = '/api/admin/device-tokens';

describe('who may use them', () => {
  it('ADMIN only, except the Counter on the open/close override; unknown fields and ids are refused; reads are no-store', async () => {
    const id = randomUUID();
    const all: Array<[Method, string, boolean?]> = [['GET', SCHED], ['PUT', SCHED], ['GET', DAYS], ['PUT', `${DAYS}/2026-12-25`], ['GET', OVER, true], ['POST', OVER, true], ['DELETE', `${OVER}/${id}`, true],
      ['GET', STAFF], ['POST', STAFF], ['PATCH', `${STAFF}/${id}`], ['POST', `${STAFF}/${id}/deactivate`], ['GET', SETTINGS], ['PUT', SETTINGS], ['GET', TOKENS], ['POST', TOKENS], ['DELETE', `${TOKENS}/${id}`]];
    for (const [m, url, counterToo] of all) {
      const body = m === 'GET' || m === 'DELETE' ? undefined : { nope: 1 };
      expect(code(await call(m, url, body, '')), url).toBe('UNAUTHENTICATED');
      expect(code(await call(m, url, body, rider)), url).toBe('FORBIDDEN_ROLE');
      const c = await call(m, url, body, counter);
      if (!counterToo) expect(code(c), url).toBe('FORBIDDEN_ROLE');
      for (const r of counterToo ? [c, await call(m, url, body)] : [await call(m, url, body)]) {
        if (m === 'GET') expect([r.statusCode, r.headers['cache-control']], url).toEqual([200, 'no-store']);
        else expect(code(r), url).toBe(m === 'DELETE' ? 'NOT_FOUND' : 'VALIDATION_ERROR');
      }
    }
    expect(code(await call('PATCH', `${STAFF}/${id}`, { name: 'X' }))).toBe('NOT_FOUND');
    expect(code(await call('POST', `${STAFF}/${id}/deactivate`, {}))).toBe('NOT_FOUND');
    await bad(call('PATCH', `${STAFF}/${id}`, {}), 'nothing to change');
    await bad(call('PUT', SETTINGS, {}), 'nothing to change');
  });
});

const shift = (day_of_week: number, open_time_ist: string, close_time_ist: string, o: Partial<StoreShift> = {}): StoreShift => ({ day_of_week, open_time_ist, close_time_ist, last_order_cutoff_min: 15, is_active: true, ...o });
const week = async () => good(await call('GET', SCHED), 200, StoreSchedulesSchema).shifts;
const storeState = async () => (await h.get(routeByNumber(1).path)).json() as { state: string; checkout_allowed: boolean; next_open_ist?: string };
const FRI = 5;

describe('weekly hours #50, A-1 (C1:L467)', () => {
  it('replaces the whole week at once: what is saved is what is read, removed shifts never come back, and the shop follows', async () => {
    const seeded = await week();
    expect(seeded).toHaveLength(14);
    expect(seeded[0]).toEqual(shift(0, '11:30', '15:30'));

    const small = [shift(FRI, '14:00', '15:00'), shift(6, '22:00', '02:00', { last_order_cutoff_min: 30 }), shift(1, '09:00', '10:00', { is_active: false })];
    const saved = good(await call('PUT', SCHED, { shifts: small }), 200, StoreSchedulesSchema).shifts;
    expect(saved).toEqual([small[2], small[0], small[1]]); // by day and opening time
    expect(await week()).toEqual(saved);
    expect(await storeState()).toMatchObject({ state: 'CLOSED_SCHEDULED', checkout_allowed: false, next_open_ist: '2026-12-11T14:00:00+05:30' });
    expect(published).toEqual([{ type: 'STORE_STATUS_UPDATED', payload: { state: 'CLOSED_SCHEDULED', checkout_allowed: false, next_open_ist: '2026-12-11T14:00:00+05:30' } }]);

    expect(good(await call('PUT', SCHED, { shifts: seeded }), 200, StoreSchedulesSchema).shifts).toEqual(seeded);
    expect(await storeState()).toMatchObject({ state: 'OPEN' });
    expect((await h.q<{ n: number }>('SELECT count(*)::int AS n FROM store_schedules')).rows[0]!.n).toBe(14); // rows are reused, not piled up

    // two Admin screens at once: one whole week wins, never a mix
    const a = [0, 1, 2, 3].map((d) => shift(d, '08:00', '09:00')), b = [2, 3, 4, 5, 6].map((d) => shift(d, '20:00', '21:00'));
    for (const r of await Promise.all([a, b, a, b].map((shifts) => call('PUT', SCHED, { shifts })))) expect(r.statusCode, r.body).toBe(200);
    expect([a, b]).toContainEqual(await week());
    await call('PUT', SCHED, { shifts: seeded });
  });

  it('refuses a week that cannot be followed, and changes nothing', async () => {
    const before = await week();
    const cases: Array<[string, unknown[], string?]> = [
      ['empty', [], 'NO_OPEN_SHIFT'], ['all switched off', [shift(1, '09:00', '10:00', { is_active: false })], 'NO_OPEN_SHIFT'],
      ['same day overlap', [shift(1, '09:00', '12:00'), shift(1, '11:59', '15:00')], 'OVERLAPPING_SHIFTS'],
      ['late shift into the next morning', [shift(1, '18:00', '02:00'), shift(2, '01:00', '05:00')], 'OVERLAPPING_SHIFTS'],
      ['Saturday night into Sunday', [shift(6, '18:00', '02:00'), shift(0, '01:59', '05:00')], 'OVERLAPPING_SHIFTS'],
      ['open = close', [shift(1, '09:00', '09:00')], 'OPEN_EQUALS_CLOSE'], ['cutoff as long as the shift', [shift(1, '09:00', '10:00', { last_order_cutoff_min: 60 })], 'BAD_CUTOFF'],
      ['the same shift twice', [shift(1, '09:00', '10:00'), shift(1, '09:00', '10:00', { is_active: false })], 'DUPLICATE_SHIFT'],
      ['24:00', [shift(1, '09:00', '24:00')]], ['seconds', [shift(1, '09:00:00', '10:00')]], ['day 7', [shift(7, '09:00', '10:00')]],
    ];
    for (const [what, shifts, why] of cases) await bad(call('PUT', SCHED, { shifts }), what, why);
    expect(await week()).toEqual(before);
    expect(good(await call('PUT', SCHED, { shifts: [shift(1, '18:00', '02:00'), shift(2, '02:00', '05:00')] }), 200, StoreSchedulesSchema).shifts).toHaveLength(2); // touching is fine
    await call('PUT', SCHED, { shifts: before });
  });
});

describe('special days #51, A-2 (C1:L468)', () => {
  it('closes a day, gives it its own hours, and puts the normal hours back', async () => {
    const put = (day: string, body: unknown) => call('PUT', `${DAYS}/${day}`, body);
    const closed = good(await put('2026-12-11', { is_closed: true, reason: '  Family \n function ' }), 200, DateOverrideResponseSchema).override;
    expect(closed).toMatchObject({ date_ist: '2026-12-11', is_closed: true, custom_shifts_json: null, reason: 'Family function' });
    expect(await storeState()).toMatchObject({ state: 'CLOSED_HOLIDAY', checkout_allowed: false });
    expect(published.map((p) => [p.type, p.payload['state']])).toEqual([['STORE_STATUS_UPDATED', 'CLOSED_HOLIDAY']]);

    const own = [{ open_time_ist: '12:30', close_time_ist: '14:00', last_order_cutoff_min: 10 }];
    expect(good(await put('2026-12-11', { is_closed: false, custom_shifts_json: own, reason: 'Short day' }), 200, DateOverrideResponseSchema).override.custom_shifts_json).toEqual(own);
    expect((await storeState()).state).toBe('OPEN');
    h.clock = LUNCH + 55 * 60_000; // 13:55, past this day's own cutoff
    expect((await storeState()).state).toBe('CLOSING_SOON');
    h.clock = LUNCH;
    expect(good(await put('2026-12-11', { is_closed: false, reason: 'Back to normal' }), 200, DateOverrideResponseSchema).override.custom_shifts_json).toBeNull();

    await put('2026-12-25', { is_closed: true, reason: 'Christmas' });
    await h.q(`INSERT INTO store_date_overrides (override_date_ist, is_closed, reason) VALUES ('2026-12-01', true, 'old')`);
    const list = async (q = '') => good(await call('GET', `${DAYS}${q}`), 200, DateOverridesResponseSchema).overrides.map((o) => o.date_ist);
    expect(await list()).toEqual(['2026-12-11', '2026-12-25']); // from today
    expect(await list('?from_ist=2026-12-01')).toEqual(['2026-12-01', '2026-12-11', '2026-12-25']);

    const r = { reason: 'x' }, s = own[0]!;
    for (const [what, day, body] of [['yesterday', '2026-12-10', { is_closed: true, ...r }], ['the wrong century', '2126-12-25', { is_closed: true, ...r }], ['no such day', '2026-02-30', { is_closed: true, ...r }],
      ['closed with hours', '2026-12-25', { is_closed: true, custom_shifts_json: own, ...r }], ['no hours', '2026-12-25', { is_closed: false, custom_shifts_json: [], ...r }], ['blank reason', '2026-12-25', { is_closed: true, reason: ' ' }],
      ['overlap', '2026-12-25', { is_closed: false, custom_shifts_json: [s, { ...s, open_time_ist: '13:00', close_time_ist: '15:00' }], ...r }],
      ['cutoff', '2026-12-25', { is_closed: false, custom_shifts_json: [{ ...s, last_order_cutoff_min: 90 }], ...r }]] as const) await bad(put(day, body), what);
    expect((await h.q<{ reason: string }>(`SELECT reason FROM store_date_overrides WHERE override_date_ist = '2026-12-25'`)).rows[0]!.reason).toBe('Christmas');
    await bad(call('GET', `${DAYS}?from_ist=today`), 'bad from_ist');
  });
});

describe('open/close now #52, #53, A-3 (C1:L469, L471; BD-R41)', () => {
  const now = async () => good(await call('GET', OVER, undefined, counter), 200, ManualOverrideResponseSchema).override;
  const post = (mode: string, expires_at: string, at = counter) => call('POST', OVER, { mode, reason: 'Gas finished', expires_at }, at);

  it('the Counter closes the shop, a new one replaces it, clearing goes back to the schedule, and 12 hours is the limit', async () => {
    expect(await now()).toBeNull();
    const a = good(await post('FORCE_CLOSED', iso(LUNCH + HOUR)), 201, ManualOverrideCreatedSchema);
    expect(a).toMatchObject({ mode: 'FORCE_CLOSED', expires_at: iso(LUNCH + HOUR) });
    expect(await now()).toMatchObject({ id: a.id, reason: 'Gas finished', created_at: iso(LUNCH), created_by_name: expect.any(String) });
    expect((await storeState()).state).toBe('FORCE_CLOSED');
    const b = good(await post('FORCE_OPEN', iso(LUNCH + 12 * HOUR), admin), 201, ManualOverrideCreatedSchema); // replaces it; exactly 12 h
    expect((await now())!.id).toBe(b.id);
    expect((await call('DELETE', `${OVER}/${a.id}`, undefined, counter)).statusCode).toBe(204); // already replaced: nothing to do
    expect((await now())!.id).toBe(b.id);
    expect(published.map((p) => p.payload['state'])).toEqual(['FORCE_CLOSED', 'FORCE_OPEN']);
    expect(published[1]!.payload).toMatchObject({ checkout_allowed: true, active_override: { mode: 'FORCE_OPEN', expires_at: iso(LUNCH + 12 * HOUR) } });
    expect((await call('DELETE', `${OVER}/${b.id}`, undefined, counter)).statusCode).toBe(204);
    expect((await call('DELETE', `${OVER}/${b.id}`, undefined, counter)).statusCode).toBe(204);
    expect(await now()).toBeNull();
    expect((await storeState()).state).toBe('OPEN');
    expect(published.map((p) => p.payload['state'])).toEqual(['FORCE_CLOSED', 'FORCE_OPEN', 'OPEN']);

    for (const [what, mode, at] of [['over 12 h', 'FORCE_OPEN', iso(LUNCH + 12 * HOUR + 1)], ['already over', 'FORCE_CLOSED', iso(LUNCH)], ['no offset', 'FORCE_CLOSED', '2026-12-11T14:00:00'], ['mode', 'OPEN', iso(LUNCH + HOUR)]] as const) await bad(post(mode, at), what);
    expect(await now()).toBeNull();

    // one that ran out by itself is replaced too (its row is still uncleared)
    await post('FORCE_CLOSED', iso(LUNCH + HOUR));
    await h.q('UPDATE store_manual_overrides SET created_at = $1, expires_at = $2 WHERE cleared_at IS NULL', [iso(LUNCH - HOUR), iso(LUNCH)]);
    expect(await now()).toBeNull();
    good(await post('FORCE_CLOSED', iso(LUNCH + HOUR)), 201, ManualOverrideCreatedSchema);
  });

  it('six taps at once: all succeed and exactly one is left in force', async () => {
    await h.q('UPDATE store_manual_overrides SET cleared_at = now() WHERE cleared_at IS NULL');
    for (let round = 0; round < 3; round++) {
      const all = await Promise.all(Array.from({ length: 6 }, (_, i) => post(i % 2 ? 'FORCE_CLOSED' : 'FORCE_OPEN', iso(LUNCH + HOUR + i))));
      const ids = all.map((r) => good(r, 201, ManualOverrideCreatedSchema).id);
      const open = (await h.q<{ id: string }>('SELECT id FROM store_manual_overrides WHERE cleared_at IS NULL')).rows;
      expect(open).toHaveLength(1);
      expect(ids).toContain(open[0]!.id);
    }
    await h.q('UPDATE store_manual_overrides SET cleared_at = now() WHERE cleared_at IS NULL');
  });
});

describe('staff #67-#70 (PRD:L359, BD-62, BD-64)', () => {
  const list = async () => good(await call('GET', STAFF), 200, StaffListSchema).staff;
  const add = (o: object) => call('POST', STAFF, { name: 'Ravi', phone: '9812300001', role: 'DELIVERY_BOY', pin: '482913', ...o });
  const patch = (id: string, b: object, at = admin) => call('PATCH', `${STAFF}/${id}`, b, at);
  const off = (id: string, at = admin) => call('POST', `${STAFF}/${id}/deactivate`, {}, at);
  const alive = async (at: string) => (await h.me(at)).statusCode;

  it('a rider from the first day to the last: added, first sign-in, new PIN and phone, deactivated, and taken back', async () => {
    const ravi = good(await add({}), 201, StaffMemberSchema);
    expect(ravi).toMatchObject({ name: 'Ravi', phone_e164: '+919812300001', role: 'DELIVERY_BOY', is_active: true, is_on_duty: false, active_bags: 0, pin_change_required: true });
    const l = await list();
    expect(l.map((s) => s.id)).toContain(ravi.id);
    expect(new Set(l.map((s) => s.role))).toEqual(new Set(['ADMIN', 'DELIVERY_BOY'])); // Counter and Kitchen are devices
    const s1 = await h.session('9812300001', '482913');
    expect(s1.user).toMatchObject({ pin_change_required: true });

    expect(good(await patch(ravi.id, { name: 'Ravi K', phone: '+91 98123 00001' }), 200, StaffMemberSchema).name).toBe('Ravi K');
    expect(await alive(s1.at)).toBe(200); // same phone: not signed out
    good(await patch(ravi.id, { pin: '739152' }), 200, StaffMemberSchema);
    expect(await alive(s1.at)).toBe(401);
    expect(code(await h.refresh(s1.rt))).toBe('UNAUTHENTICATED');
    expect(code(await h.login('9812300001', '482913'))).toBe('INVALID_CREDENTIALS');
    const s2 = await h.session('9812300001', '739152');
    expect(good(await patch(ravi.id, { phone: '9812300002' }), 200, StaffMemberSchema).phone_e164).toBe('+919812300002');
    expect(await alive(s2.at)).toBe(401);
    const s3 = await h.session('9812300002', '739152');

    await h.q('UPDATE staff_users SET is_on_duty = true WHERE id = $1', [ravi.id]);
    published.length = 0;
    expect(good(await off(ravi.id), 200, StaffDeactivatedSchema)).toEqual({ deactivated: true, active_order_ids: [] });
    expect(await alive(s3.at)).toBe(401);
    expect(code(await h.login('9812300002', '739152'))).toBe('INVALID_CREDENTIALS');
    expect(published).toHaveLength(1); // no bags: no red alert, only the rider leaving the list
    expect(published).toMatchObject([{ type: 'RIDER_DUTY_UPDATED', payload: { rider_id: ravi.id, is_on_duty: false, active_bags: 0 } }]);
    expect((await list()).find((s) => s.id === ravi.id)).toMatchObject({ is_active: false, is_on_duty: false });
    expect(code(await patch(ravi.id, { name: 'Z' }))).toBe('NOT_FOUND'); // gone until added again
    expect(good(await off(ravi.id), 200, StaffDeactivatedSchema).active_order_ids).toEqual([]); // a retry is fine

    const back = good(await add({ name: 'Ravi Kumar', phone: '9812300002', pin: '615243' }), 201, StaffMemberSchema);
    expect(back).toMatchObject({ id: ravi.id, name: 'Ravi Kumar', is_active: true, pin_change_required: true }); // the same person, with their history
    expect(await alive(s3.at)).toBe(401);
    expect((await h.session('9812300002', '615243')).user).toMatchObject({ pin_change_required: true });

    await bad(add({ phone: '9812300002' }), 'phone in use');
    await bad(patch(ravi.id, { phone: RIDER }), 'phone in use');
    expect(code(await add({ phone: '12345' }))).toBe('INVALID_PHONE_NUMBER');
    for (const [what, o] of [['weak PIN', { pin: '123456' }], ['no PIN', { pin: undefined }], ['5 digits', { pin: '48291' }], ['a Counter', { role: 'COUNTER' }], ['blank name', { name: ' ' }]] as const) await bad(add({ phone: '9812300009', ...o }), what);
    await bad(patch(ravi.id, { pin: '111111' }), 'weak PIN');
    expect(code(await patch((await h.staffRow(COUNTER)).id, { name: 'X' }))).toBe('NOT_FOUND');
    expect(code(await off((await h.staffRow(COUNTER)).id))).toBe('NOT_FOUND');
    const raced = await Promise.all([add({ phone: '9812300005' }), add({ phone: '9812300005' })]);
    expect(raced.map((r) => r.statusCode).sort()).toEqual([201, 400]);
    expect(h.t.logs.join('')).not.toMatch(/615243|739152|9812300002/);
  });

  it('a rider with bags: the Counter is told which, and whether money was already taken; the role cannot change under them', async () => {
    const one = await placedOrder(h), two = await placedOrder(h);
    await dispatch(h, one.order, RIDER2, COUNTER);
    const aid = await dispatch(h, two.order, RIDER2, COUNTER);
    const { id } = await h.staffRow(RIDER2);
    await bad(patch(id, { role: 'ADMIN' }), 'role with bags', 'RIDER_HAS_OPEN_WORK');
    published.length = 0;
    const r = good(await off(id), 200, StaffDeactivatedSchema);
    expect([...r.active_order_ids].sort()).toEqual([one.order, two.order].sort());
    expect(published.find((p) => p.type === 'RIDER_DEACTIVATED_WITH_BAGS')!.payload).toMatchObject({ rider_id: id, active_order_ids: r.active_order_ids, requires_admin_dispute: false });
    // the same, with cash taken at the door for one of them
    await h.q(`INSERT INTO cod_settlements (order_id, expected_paise, status) VALUES ($1, $2, 'CASH_COLLECTED')`, [two.order, two.total]);
    published.length = 0;
    await off(id);
    expect(published.find((p) => p.type === 'RIDER_DEACTIVATED_WITH_BAGS')!.payload).toMatchObject({ requires_admin_dispute: true });
    // the bags stay with the rider until the Counter moves them
    expect((await h.q<{ status: string }>('SELECT status FROM delivery_assignments WHERE id = $1', [aid])).rows[0]!.status).toBe('ASSIGNED');
    // delivered, but the cash is still in their pocket: the role stays, also when they come back
    await h.q(`UPDATE delivery_assignments SET status = 'COMPLETED', verified_at = now() WHERE rider_id = $1`, [id]);
    await h.q(`INSERT INTO cash_handover_ledger (id, order_id, rider_id, assignment_id, amount_paise, status) VALUES ($1, $2, $3, $4, $5, 'PENDING_HANDOVER')`, [randomUUID(), two.order, id, aid, two.total]);
    await bad(add({ phone: RIDER2, role: 'ADMIN' }), 'back as an Admin with cash', 'RIDER_HAS_OPEN_WORK');
    good(await add({ phone: RIDER2 }), 201, StaffMemberSchema);
    await bad(patch(id, { role: 'ADMIN' }), 'role with cash', 'RIDER_HAS_OPEN_WORK');
    await h.q(`UPDATE cash_handover_ledger SET status = 'DISPUTED' WHERE rider_id = $1`, [id]);
    expect(good(await patch(id, { role: 'ADMIN' }), 200, StaffMemberSchema)).toMatchObject({ role: 'ADMIN', is_on_duty: false });
    expect(good(await patch(id, { role: 'DELIVERY_BOY' }), 200, StaffMemberSchema).role).toBe('DELIVERY_BOY');
  });

  it('a new PIN is hashed in the same Argon2 queue as a sign-in: while it is full the answer is wait, and nothing is saved (RT-09, S8)', async () => {
    const slots = new Semaphore(1, 0, 50);
    h.extra = { ...h.extra, argonSlots: slots };
    await h.restart();
    try {
      const p = good(await add({ phone: '9812300400' }), 201, StaffMemberSchema);
      let release = () => {};
      const held = slots.run(() => new Promise<void>((res) => { release = res; })); // a sign-in is hashing
      const pinOf = async () => (await h.q<{ pin_hash: string }>('SELECT pin_hash FROM staff_users WHERE id = $1', [p.id])).rows[0]!.pin_hash;
      const before = await pinOf();
      for (const r of [await add({ phone: '9812300401' }), await patch(p.id, { pin: '739152' })]) {
        expect([r.statusCode, code(r), r.headers['retry-after']], r.body).toEqual([429, 'RATE_LIMITED', '2']);
      }
      expect([(await h.q('SELECT 1 FROM staff_users WHERE phone_e164 = $1', ['+919812300401'])).rows.length, await pinOf()]).toEqual([0, before]);
      release();
      await held;
      good(await add({ phone: '9812300401' }), 201, StaffMemberSchema);
    } finally {
      const { argonSlots: _gone, ...rest } = h.extra;
      h.extra = rest;
    }
  });

  it('a sign-in with the old PIN that is under way when the PIN or account changes gets nothing', async () => {
    for (const [phone, role] of [['9812300020', 'DELIVERY_BOY'], ['9812300021', 'ADMIN']] as const) {
      const p = good(await add({ phone, role }), 201, StaffMemberSchema);
      for (const change of [`pin_hash = 'changed'`, 'is_active = false']) {
        const sent = h.sends();
        const late = await h.db.transaction().execute(async (trx) => {
          await sql`SELECT 1 FROM staff_users WHERE id = ${p.id}::uuid FOR UPDATE`.execute(trx);
          const going = h.login(phone, '482913'); // the PIN is checked, then it waits for the row
          await expect.poll(async () => (await h.q(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows.length).toBe(1);
          await sql`UPDATE staff_users SET ${sql.raw(change)} WHERE id = ${p.id}::uuid`.execute(trx);
          return { going };
        });
        expect(code(await late.going), `${role} ${change}`).toBe('INVALID_CREDENTIALS');
        expect([await h.liveSessions(p.id), h.sends()]).toEqual([0, sent]);
        await h.q('UPDATE staff_users SET is_active = true, pin_hash = (SELECT pin_hash FROM staff_users WHERE phone_e164 = $2) WHERE id = $1', [p.id, RIDER]);
        good(await patch(p.id, { pin: '482913' }), 200, StaffMemberSchema);
      }
      good(await off(p.id), 200, StaffDeactivatedSchema);
    }
  });

  it('Admins: never your own role, PIN or account, never zero Admins, and a sign-in in progress dies with the change', async () => {
    const me = (await h.staffRow(ADMIN)).id;
    for (const b of [{ role: 'DELIVERY_BOY' }, { pin: '739152' }]) await bad(patch(me, b), JSON.stringify(b), 'OWN_ACCOUNT');
    await bad(off(me), 'self', 'OWN_ACCOUNT');

    const two = good(await add({ name: 'Second', phone: '9812300010', role: 'ADMIN' }), 201, StaffMemberSchema);
    const start = async (pin: string) => ((await h.login('9812300010', pin)).json() as { challenge_id: string }).challenge_id;
    const half = await start('482913'); // PIN accepted, code sent
    const otp = h.lastOtp('+919812300010');
    good(await patch(two.id, { pin: '739152' }), 200, StaffMemberSchema);
    expect(code(await h.verify(half, { otp }))).toBe('INVALID_CREDENTIALS');
    await h.q('UPDATE staff_users SET pin_changed_at = now() WHERE id = $1', [two.id]);
    const signIn = async () => h.toSession(await h.verify(await start('739152'), { otp: h.lastOtp('+919812300010') })).at;
    await h.q(`INSERT INTO staff_recovery_codes (id, staff_user_id, code_hash) VALUES ($1, $2, $3)`, [randomUUID(), two.id, sha256('old paper')]);

    // both remove each other at the same moment: one stays
    for (let i = 0; i < 3; i++) {
      const second = await signIn();
      const rs = await Promise.all([off(two.id), off(me, second)]);
      expect(rs.map((r) => r.statusCode).sort(), rs.map((r) => r.body).join()).toEqual([200, 401]);
      expect((await h.q(`SELECT 1 FROM staff_users WHERE role = 'ADMIN' AND is_active`)).rows).toHaveLength(1);
      await h.q(`UPDATE staff_users SET is_active = true WHERE id = ANY($1::uuid[])`, [[me, two.id]]);
      admin = (await h.adminSession()).at;
    }
    const stale = await start('739152'); // PIN accepted, code sent, then the account is closed
    const staleOtp = h.lastOtp('+919812300010');
    good(await off(two.id), 200, StaffDeactivatedSchema);
    expect((await h.q('SELECT 1 FROM staff_recovery_codes WHERE staff_user_id = $1', [two.id])).rows).toHaveLength(0); // the paper list is void
    // taken back at once (BD-84 (e)): the code sent before the account was closed still opens nothing
    good(await add({ name: 'Second', phone: '9812300010', role: 'ADMIN' }), 201, StaffMemberSchema);
    expect(code(await h.verify(stale, { otp: staleOtp }))).toBe('INVALID_CREDENTIALS');
  });
});

describe('settings #71, #72 (API:L220, PRD §2.1, BD-68, BD-75)', () => {
  const read = async () => good(await call('GET', SETTINGS), 200, SettingsResponseSchema).settings as Record<string, Record<string, unknown>>;
  it('saves only the parts sent, strictly, shows nothing internal, and the next order uses them', async () => {
    await h.q(`INSERT INTO store_settings (key, value_json) VALUES ('WA_BILLING_BLOCKED', '{"blocked": false}') ON CONFLICT (key) DO NOTHING`);
    const s0 = await read();
    expect(Object.keys(s0).sort()).toEqual(['festivals', 'kitchen_mode', 'merchant_legal', 'pricing_defaults', 'print_slip_config', 'tax_config']);
    expect(s0['festivals']).toEqual({});
    expect(s0['print_slip_config']).toEqual({});
    const legal = { ...s0['merchant_legal'], gstin: '36ABCDE1234F1Z5', fssai_number: '12345678901234', support_phone_e164: '+918682222222' };
    const pricing = { ...s0['pricing_defaults'], max_cod_order_value_paise: 90_000, default_free_delivery_above_paise: null };
    const s1 = good(await call('PUT', SETTINGS, { merchant_legal: legal, pricing_defaults: pricing, print_slip_config: { kot: { title: 'KITCHEN' } } }), 200, SettingsResponseSchema).settings;
    expect(s1).toEqual({ ...s0, merchant_legal: legal, pricing_defaults: pricing, print_slip_config: { kot: { title: 'KITCHEN' } } });
    expect(await read()).toEqual(s1);
    const by = async (key: string) => (await h.q<{ by: string | null }>('SELECT updated_by AS by FROM store_settings WHERE key = $1', [key])).rows[0]!.by;
    expect([await by('merchant_legal'), await by('tax_config')]).toEqual([(await h.staffRow(ADMIN)).id, null]);

    const t = s0['tax_config']!, k = s0['kitchen_mode']!;
    for (const [what, body] of [['a GST mode the shop cannot use', { tax_config: { ...t, gst_mode: 'COMPOSITION' } }], ['GST 50%', { tax_config: { ...t, gst_rate_bps: 5000 } }], ['another SAC', { tax_config: { ...t, sac_code: '996332' } }], ['half a part', { tax_config: { gst_rate_bps: 500 } }], ['13-digit FSSAI', { merchant_legal: { ...legal, fssai_number: '1234567890123' } }],
      ['GSTIN', { merchant_legal: { ...legal, gstin: '36ABCDE1234F1Z' } }], ['Telugu on the printer', { merchant_legal: { ...legal, trade_name: 'నాగరాజు' } }], ['COD above the largest order', { pricing_defaults: { ...pricing, max_cod_order_value_paise: 500_001 } }],
      ['an order larger than the payment company takes', { pricing_defaults: { ...pricing, max_order_value_paise: 500_001 } }], ['minimum above the largest order', { pricing_defaults: { ...pricing, default_min_order_value_paise: 500_001 } }], ['part of a paisa', { pricing_defaults: { ...pricing, default_delivery_fee_paise: 10.5 } }],
      ['a time that is fixed', { kitchen_mode: { ...k, kot_print_sla_sec: 30 } }], ['a price on the kitchen slip', { print_slip_config: { kot: { title: 'Rs 100.00' } } }], ['an internal key', { WA_BILLING_BLOCKED: { blocked: true } }],
      ['one good part with one bad', { kitchen_mode: { ...k, mode: 'KDS' }, tax_config: { ...t, gst_rate_bps: -1 } }]] as const) await bad(call('PUT', SETTINGS, body), what);
    expect(await read()).toEqual(s1);

    await call('PUT', SETTINGS, { tax_config: { ...t, gst_rate_bps: 1800 } }); // 18% inside the price of the next order
    const p = await placedOrder(h);
    const o = (await h.q<{ gst: number }>('SELECT cgst_paise + sgst_paise AS gst FROM orders WHERE id = $1', [p.order])).rows[0]!;
    expect(o.gst).toBe(Math.round((p.total * 1800) / 11_800));
    // BD-140 (owner 2026-12-19): the Admin may add GST on top; the next order is priced and labelled that way
    expect((await call('PUT', SETTINGS, { tax_config: { ...t, gst_mode: 'EXCLUSIVE' } })).statusCode).toBe(200);
    const onTop = await placedOrder(h);
    expect((await h.q('SELECT gst_mode, taxable_value_paise + cgst_paise + sgst_paise + round_off_paise AS sum, total_paise FROM orders WHERE id = $1', [onTop.order])).rows[0])
      .toEqual({ gst_mode: 'EXCLUSIVE', sum: onTop.total, total_paise: onTop.total });
    expect((await call('PUT', SETTINGS, s0)).statusCode).toBe(200);
    expect(await read()).toEqual(s0);
    // a damaged value is shown, so it can be repaired
    await h.q(`UPDATE store_settings SET value_json = '{"gst_mode": 7}' WHERE key = 'tax_config'`);
    expect((await read())['tax_config']).toEqual({ gst_mode: 7 });
    expect((await call('PUT', SETTINGS, { tax_config: t })).statusCode).toBe(200);
  });
});

describe('print agent tokens #78, #79, A-4 (API:L226, C2:L477)', () => {
  it('a new token connects, is shown once and stored only as a hash; switching it off cuts the live agent at once', async () => {
    const made = await call('POST', TOKENS, { device_name: ' Counter  ST-13 ' });
    expect(made.headers['cache-control']).toBe('no-store');
    const { id, plaintext_token_once: token } = good(made, 201, DeviceTokenCreatedSchema);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await h.q<{ token_hash: string }>('SELECT token_hash FROM device_api_tokens WHERE id = $1', [id])).rows[0]!.token_hash).toBe(sha256(token));
    const list = async () => {
      const r = await call('GET', TOKENS);
      expect(r.body.includes(token) || r.body.includes(sha256(token))).toBe(false);
      return good(r, 200, DeviceTokensResponseSchema).tokens.find((t) => t.id === id)!;
    };
    expect(await list()).toMatchObject({ device_name: 'Counter ST-13', is_active: true, online: false, last_seen_at: null, expires_at: null });

    await h.t.app.listen({ port: 0, host: '127.0.0.1' });
    const ws = new WebSocket(`ws://127.0.0.1:${(h.t.app.server.address() as AddressInfo).port}/api/wss/print-agent`, { headers: { 'x-real-ip': h.ip(), authorization: `Bearer ${token}` } });
    await new Promise((res, rej) => { ws.on('open', res).on('error', rej); });
    await expect.poll(async () => (await list()).online).toBe(true);
    const closed = new Promise<number>((res) => { ws.on('close', (c) => res(c)); });
    expect((await call('DELETE', `${TOKENS}/${id}`)).statusCode).toBe(204);
    // at once, not at the next 20 s heartbeat
    expect(await Promise.race([closed, new Promise((res) => setTimeout(() => res('still connected'), 2_000).unref())])).toBe(4401);
    expect(await list()).toMatchObject({ is_active: false, online: false });
    expect((await call('DELETE', `${TOKENS}/${id}`)).statusCode).toBe(204);
    expect((await h.t.app.inject({ method: 'GET', url: '/api/wss/print-agent', headers: { authorization: `Bearer ${token}`, 'x-real-ip': h.ip() } })).statusCode).toBe(401);
    expect(h.t.logs.join('')).not.toContain(token);

    good(await call('POST', TOKENS, { device_name: 'Spare', expires_at: iso(Date.now() + HOUR) }), 201, DeviceTokenCreatedSchema);
    await bad(call('POST', TOKENS, { device_name: 'Spare', expires_at: iso(Date.now() - HOUR) }), 'already expired');
    await bad(call('POST', TOKENS, { device_name: ' ' }), 'no name');
  });
});
