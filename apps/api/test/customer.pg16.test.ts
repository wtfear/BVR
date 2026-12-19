// WhatsApp re-login and customer account routes on live PG16 (Slice 2.8b, BD-71): #15 reauth-wa, #18-#20 saved
// addresses, A-10 me, A-11 orders, A-12 logout. API:L154, L157-L159; BD-08.1-3; C1:L552 (lost WebView re-auth);
// PRD §4.1 (≤ 3 saved addresses, LRU); BD-28; owner 2026-12-11: #15 code kept in memory.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AddressesResponseSchema, CustomerMeResponseSchema, CustomerOrdersResponseSchema } from '@bvr/contracts';
import { AuthHarness, COUNTER, RIDER, MIN, code, cookie, reason, type Res } from './support/authHarness.js';
import { LUNCH, NEAR, custSess, dispatch, newPhone, nextIp, placedOrder, post, runCmd, type Placed } from './support/checkoutFlow.js';
import { jsonHeaders } from './support/app.js';

const h = new AuthHarness();
const turnstileCalls: string[] = [];
const ADDR = { label: 'Home', house_no: '4-2', colony_or_street: 'Prakasham Bazar', landmark: 'SBI Main Branch', area_tag: 'Ramagiri', ...NEAR };

const reauth = (p: Placed, body: Record<string, unknown>, t = p.token) =>
  post(h, 'POST', `/api/orders/${p.order}/reauth-wa?t=${encodeURIComponent(t)}`, { turnstile_token: 'ok-token', ...body });
const get = (url: string, cookies: Record<string, string> = {}) => h.t.app.inject({ method: 'GET', url, headers: { 'x-real-ip': nextIp() }, cookies });
const del = (url: string, cookies: Record<string, string> = {}) =>
  h.t.app.inject({ method: 'DELETE', url, headers: { ...jsonHeaders, 'x-real-ip': nextIp() }, cookies, payload: {} });
const me = (c: string) => get('/api/customer/me', { ngr_cust_sess: c });
const addrs = (c: string) => get('/api/customer/addresses', { ngr_cust_sess: c });
const addAddr = (c: string, a: Record<string, unknown> = ADDR) => post(h, 'POST', '/api/customer/addresses', a, { cookies: { ngr_cust_sess: c } });
const waTo = (phone: string) => h.wa.list().filter((m) => m.to === phone && m.template === 'returning_cod_otp').length;

beforeAll(async () => {
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()');
  h.clock = LUNCH;
  h.adapters = { turnstile: { verify: async (t: string) => { turnstileCalls.push(t); return t === 'ok-token'; } } };
  await h.restart();
}, 120_000);
afterAll(async () => { await h.teardown(); });
beforeEach(() => { h.clock = LUNCH; });

describe('#15 WhatsApp re-login (C1:L552; ?t= + Turnstile; code in memory, owner)', () => {
  it('the order\'s phone gets a 6-digit code; the code mints an ngr_order_sess for this order that opens #14', async () => {
    const p = await placedOrder(h);
    const sent = await reauth(p, { phone: p.phone.slice(3) }); // a 10-digit number normalises (PRD §4.2)
    expect(sent.statusCode).toBe(202);
    expect(sent.json()).toEqual({ status: 'OTP_SENT' });
    const otp = h.lastOtp(p.phone);
    expect(otp).toMatch(/^\d{6}$/);
    const ok = await reauth(p, { phone: p.phone, otp });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ verified: true });
    const c = cookie(ok, 'ngr_order_sess')!;
    expect(c).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/api', maxAge: 86400 });
    expect((await h.q('SELECT order_id::text AS o, checkout_session_id::text AS s FROM order_view_sessions WHERE token_hash = encode(sha256(convert_to($1, \'UTF8\')), \'hex\')', [c.value])).rows[0])
      .toEqual({ o: p.order, s: p.sid });
    await dispatch(h, p.order, RIDER, COUNTER);
    expect((await get(`/api/orders/${p.order}/pin`, { ngr_order_sess: c.value })).statusCode).toBe(200);
    // single use
    expect(code(await reauth(p, { phone: p.phone, otp }))).toBe('INVALID_OTP');
  });

  it('another phone gets the same 202 but no message, and no code it could use (no phone oracle)', async () => {
    const p = await placedOrder(h);
    const stranger = newPhone();
    const r = await reauth(p, { phone: stranger });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ status: 'OTP_SENT' });
    expect(waTo(stranger)).toBe(0);
    expect(code(await reauth(p, { phone: stranger, otp: '123456' }))).toBe('INVALID_OTP');
  });

  const wrongOf = (otp: string) => (otp === '000000' ? '000001' : '000000');
  it('BD-72: 1 send + 4 wrong codes + the right one succeeds; sends stay at 3/h, so the 4th send is 429 and unsent', async () => {
    const p = await placedOrder(h);
    const before = waTo(p.phone);
    expect((await reauth(p, { phone: p.phone })).statusCode).toBe(202);
    const otp = h.lastOtp(p.phone);
    for (let i = 0; i < 4; i++) expect(code(await reauth(p, { phone: p.phone, otp: wrongOf(otp) }))).toBe('INVALID_OTP');
    const ok = await reauth(p, { phone: p.phone, otp });
    expect(ok.statusCode).toBe(200);
    expect(cookie(ok, 'ngr_order_sess')).toBeDefined();
    for (let i = 0; i < 2; i++) expect((await reauth(p, { phone: p.phone })).statusCode).toBe(202);
    const fourth = await reauth(p, { phone: p.phone });
    expect(fourth.statusCode).toBe(429);
    expect(code(fourth)).toBe('RATE_LIMITED');
    expect(Number(fourth.headers['retry-after'])).toBeGreaterThan(0);
    expect(waTo(p.phone) - before).toBe(3);
    // the send cap does not take the last code's checks away
    expect((await reauth(p, { phone: p.phone, otp: h.lastOtp(p.phone) })).statusCode).toBe(200);
  });

  it('BD-72: the 5th wrong code burns the challenge, so the right code is then INVALID_OTP', async () => {
    const p = await placedOrder(h);
    await reauth(p, { phone: p.phone });
    const otp = h.lastOtp(p.phone);
    for (let i = 0; i < 5; i++) expect(code(await reauth(p, { phone: p.phone, otp: wrongOf(otp) }))).toBe('INVALID_OTP');
    const late = await reauth(p, { phone: p.phone, otp });
    expect(code(late)).toBe('INVALID_OTP');
    expect(cookie(late, 'ngr_order_sess')).toBeUndefined();
  });

  it('BD-72: code checks have their own 10/h bucket per phone: the 11th is 429 even with the right code', async () => {
    const p = await placedOrder(h);
    for (let round = 0; round < 2; round++) {
      await reauth(p, { phone: p.phone });
      const otp = h.lastOtp(p.phone);
      for (let i = 0; i < 5; i++) expect(code(await reauth(p, { phone: p.phone, otp: wrongOf(otp) }))).toBe('INVALID_OTP');
    }
    expect((await reauth(p, { phone: p.phone })).statusCode).toBe(202); // the 3rd send is still allowed
    const r = await reauth(p, { phone: p.phone.slice(3), otp: h.lastOtp(p.phone) }); // same phone, other spelling
    expect(code(r)).toBe('RATE_LIMITED');
    expect(cookie(r, 'ngr_order_sess')).toBeUndefined();
  });

  it('BD-72: a null or malformed otp never sends, so it cannot dodge the send cap', async () => {
    const p = await placedOrder(h);
    const before = waTo(p.phone);
    for (const otp of [null, '', 0, [], '12345']) expect(code(await reauth(p, { phone: p.phone, otp }))).toBe('VALIDATION_ERROR');
    expect(waTo(p.phone)).toBe(before);
  });

  it('a code expires at 5 minutes', async () => {
    const p = await placedOrder(h);
    await reauth(p, { phone: p.phone });
    h.clock += 5 * MIN;
    expect(code(await reauth(p, { phone: p.phone, otp: h.lastOtp(p.phone) }))).toBe('INVALID_OTP');
  });

  it('a code is still good 1 ms before 5 minutes', async () => {
    const p = await placedOrder(h);
    await reauth(p, { phone: p.phone });
    h.clock += 5 * MIN - 1;
    expect((await reauth(p, { phone: p.phone, otp: h.lastOtp(p.phone) })).statusCode).toBe(200);
  });

  it('a newer code replaces the older one', async () => {
    const p = await placedOrder(h);
    await reauth(p, { phone: p.phone });
    const first = h.lastOtp(p.phone);
    await reauth(p, { phone: p.phone });
    const second = h.lastOtp(p.phone);
    expect(code(await reauth(p, { phone: p.phone, otp: first === second ? String((Number(first) + 1) % 1e6).padStart(6, '0') : first }))).toBe('INVALID_OTP');
  });

  it('a code is bound to its order: it does not open another order of the same phone', async () => {
    const phone = newPhone();
    const a = await placedOrder(h, phone);
    await runCmd(h, { machine: 'order', id: a.order, event: 'COUNTER_REJECT', actor: 'COUNTER', actorId: (await h.staffRow(COUNTER)).id, facts: { reason: 'Closed' } });
    const b = await placedOrder(h, phone);
    await reauth(a, { phone });
    expect(code(await reauth(b, { phone, otp: h.lastOtp(phone) }))).toBe('INVALID_OTP');
  });

  it('Turnstile is checked first (fail closed); a wrong ?t= is NOT_FOUND; neither sends anything', async () => {
    const p = await placedOrder(h);
    const before = waTo(p.phone);
    expect(code(await reauth(p, { phone: p.phone, turnstile_token: 'bad' }))).toBe('TURNSTILE_FAILED');
    const q = await placedOrder(h);
    expect(code(await reauth(p, { phone: p.phone }, q.token))).toBe('NOT_FOUND');
    expect(code(await reauth(p, { phone: p.phone, otp: '12345' }))).toBe('VALIDATION_ERROR');
    expect(code(await reauth(p, { phone: '12345' }))).toBe('INVALID_PHONE_NUMBER');
    expect(waTo(p.phone)).toBe(before);
  });

  it('3 sends per hour per phone (API:L154), counted by the normalised phone', async () => {
    const p = await placedOrder(h);
    for (const ph of [p.phone, p.phone.slice(3), `0${p.phone.slice(3)}`]) expect((await reauth(p, { phone: ph })).statusCode).toBe(202);
    const r = await reauth(p, { phone: p.phone });
    expect(r.statusCode).toBe(429);
    expect(code(r)).toBe('RATE_LIMITED');
  });

  it('WhatsApp failing answers 503 GATEWAY_TIMEOUT_RETRY (OTP_SEND_FAILED) and leaves no usable code', async () => {
    const p = await placedOrder(h);
    const real = h.wa.send.bind(h.wa);
    let attempted = '';
    h.wa.send = async (m) => { attempted = m.params[0]!; return { kind: 'failed', value: { status: 400, metaCode: 131042 } }; };
    try {
      const r = await reauth(p, { phone: p.phone });
      expect(r.statusCode).toBe(503);
      expect(code(r)).toBe('GATEWAY_TIMEOUT_RETRY');
      expect(reason(r)).toBe('OTP_SEND_FAILED');
    } finally {
      h.wa.send = real;
    }
    expect(attempted).toMatch(/^\d{6}$/);
    expect(code(await reauth(p, { phone: p.phone, otp: attempted }))).toBe('INVALID_OTP'); // the unsent code was never kept
  });
});

describe('A-10 /api/customer/me (BD-08.1)', () => {
  it('masked phone, name, saved addresses and COD eligibility; never the full number', async () => {
    const p = await placedOrder(h);
    const c = await custSess(h, p.phone);
    const r = await me(c);
    expect([r.statusCode, r.headers['cache-control']]).toEqual([200, 'no-store']);
    const b = CustomerMeResponseSchema.parse(r.json());
    expect(b).toMatchObject({ name: 'Lakshmi Devi', phone_masked: `+91******${p.phone.slice(-4)}`, saved_addresses: [], cod_eligible: false });
    expect(r.body).not.toContain(p.phone.slice(3));
    await h.q('UPDATE customers SET delivered_orders_count = 1 WHERE phone_e164 = $1', [p.phone]);
    expect((await me(c)).json()).toMatchObject({ cod_eligible: true });
    await h.q('UPDATE customers SET is_blocked = true WHERE phone_e164 = $1', [p.phone]);
    expect((await me(c)).json()).toMatchObject({ cod_eligible: false });
  });

  it('no, forged, revoked or expired cookie: 401 UNAUTHENTICATED', async () => {
    const p = await placedOrder(h);
    const expired = await custSess(h, p.phone);
    await h.q("UPDATE customer_sessions SET expires_at = now() - interval '1 second' WHERE token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')", [expired]);
    for (const r of [await get('/api/customer/me'), await me('forged'), await me(await custSess(h, p.phone, { revoked: true })), await me(expired)]) {
      expect(r.statusCode).toBe(401);
      expect(code(r)).toBe('UNAUTHENTICATED');
    }
  });
});

describe('A-11 /api/customer/orders (BD-08.2: own orders only, keyset pages)', () => {
  it('lists only the cookie owner\'s orders, newest first, paged by cursor; no address or PIN', async () => {
    const phone = newPhone();
    const mine = [await placedOrder(h, phone), await placedOrder(h, phone), await placedOrder(h, phone)];
    const other = await placedOrder(h);
    const c = await custSess(h, phone);
    const res = await get('/api/customer/orders', { ngr_cust_sess: c });
    expect(res.headers['cache-control']).toBe('no-store');
    const all = CustomerOrdersResponseSchema.parse(res.json());
    expect(all.items.map((i) => i.order_id)).toEqual(mine.map((m) => m.order).reverse());
    expect(all.next_cursor).toBeNull();
    expect(all.items[0]).toMatchObject({ public_stage: 'ORDER_RECEIVED', payment_mode: 'PREPAID', total_paise: mine[2]!.total });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const r = (await get(`/api/customer/orders?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { ngr_cust_sess: c })).json() as { items: Array<{ order_id: string }>; next_cursor: string | null };
      seen.push(...r.items.map((i) => i.order_id));
      cursor = r.next_cursor;
    } while (cursor);
    expect(seen).toEqual(all.items.map((i) => i.order_id));
    expect(JSON.stringify(all)).not.toContain(other.order);
    expect(JSON.stringify(all)).not.toContain('Prakasham');
  });

  it('a malformed cursor or limit is 400; no cookie is 401', async () => {
    const p = await placedOrder(h);
    const c = await custSess(h, p.phone);
    for (const q of ['cursor=@@@', 'cursor=' + Buffer.from('not|a-uuid').toString('base64url'), 'limit=0', 'limit=21', 'limit=x', 'other=1']) {
      expect(code(await get(`/api/customer/orders?${q}`, { ngr_cust_sess: c })), q).toBe('VALIDATION_ERROR');
    }
    expect(code(await get('/api/customer/orders'))).toBe('UNAUTHENTICATED');
  });
});

describe('A-12 /api/customer/logout (BD-08.3)', () => {
  it('revokes the customer session and expires both cookies; idempotent 204 without one', async () => {
    const p = await placedOrder(h);
    const c = await custSess(h, p.phone);
    const out = await post(h, 'POST', '/api/customer/logout', {}, { cookies: { ngr_cust_sess: c, ngr_order_sess: p.orderSess } });
    expect(out.statusCode).toBe(204);
    for (const n of ['ngr_cust_sess', 'ngr_order_sess']) expect(cookie(out, n)).toMatchObject({ value: '', maxAge: 0, path: '/api' });
    expect(code(await me(c))).toBe('UNAUTHENTICATED');
    expect((await h.q("SELECT revoked_at IS NOT NULL AS r FROM customer_sessions WHERE token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')", [c])).rows[0]).toEqual({ r: true });
    await dispatch(h, p.order, RIDER, COUNTER);
    expect(code(await get(`/api/orders/${p.order}/pin`, { ngr_order_sess: p.orderSess }))).toBe('PIN_ACCESS_DENIED'); // the order cookie is dead too
    expect((await post(h, 'POST', '/api/customer/logout', {})).statusCode).toBe(204);
  });

  it('is a POST with the CSRF Origin check', async () => {
    const r = await h.t.app.inject({ method: 'POST', url: '/api/customer/logout', headers: { 'content-type': 'application/json', 'x-real-ip': nextIp() }, payload: {} });
    expect(r.statusCode).toBe(403);
  });
});

describe('#18-#20 saved addresses (PRD §4.1: ≤ 3, LRU, 1-tap delete)', () => {
  async function customer(): Promise<{ p: Placed; c: string }> { const p = await placedOrder(h); return { p, c: await custSess(h, p.phone) }; }
  const labels = (r: Res) => (r.json() as { addresses: Array<{ house_no: string }> }).addresses.map((a) => a.house_no);

  it('a saved address gets an id and the zone the pin falls in; the 4th save drops the oldest', async () => {
    const { c } = await customer();
    const first = await addAddr(c, { ...ADDR, house_no: '1' });
    expect(first.statusCode).toBe(201);
    const rec = (first.json() as { address: { id: string; zone_id: string } }).address;
    expect(rec).toMatchObject({ house_no: '1', label: 'Home', area_tag: 'Ramagiri', lat: NEAR.lat, lng: NEAR.lng });
    expect(rec.zone_id).toBe((await h.q<{ id: string }>("SELECT id::text AS id FROM delivery_zones WHERE is_active AND zone_type = 'RADIUS' LIMIT 1")).rows[0]!.id);
    for (const n of ['2', '3', '4']) expect((await addAddr(c, { ...ADDR, house_no: n })).statusCode).toBe(201);
    const list = await addrs(c);
    AddressesResponseSchema.parse(list.json());
    expect(labels(list)).toEqual(['4', '3', '2']);
    expect((await h.q<{ n: number }>("SELECT jsonb_array_length(c.saved_addresses_json) AS n FROM customers c JOIN customer_sessions s ON s.customer_id = c.id WHERE s.token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')", [c])).rows[0]).toEqual({ n: 3 }); // stored, not just shown
    expect((await me(c)).json()).toMatchObject({ saved_addresses: [expect.objectContaining({ house_no: '4' }), expect.anything(), expect.anything()] });
  });

  it('free text is sanitised; a pin outside every zone is 400 OUT_OF_DELIVERY_ZONE; bad input is 400', async () => {
    const { c } = await customer();
    const r = await addAddr(c, { ...ADDR, landmark: '  Near\tSBI  ' });
    expect((r.json() as { address: { landmark: string } }).address.landmark).toBe('Near SBI');
    const far = await addAddr(c, { ...ADDR, lat: 17.5, lng: 78.5 });
    expect(far.statusCode).toBe(400);
    expect(code(far)).toBe('VALIDATION_ERROR');
    expect(reason(far)).toBe('OUT_OF_DELIVERY_ZONE');
    for (const bad of [{ ...ADDR, label: 'Office' }, { ...ADDR, landmark: 'x'.repeat(81) } /* a short landmark is fine with a pin (BD-138 f) */, { ...ADDR, lat: undefined }, { ...ADDR, extra: 1 }, { ...ADDR, house_no: 'a\u0000' }]) {
      expect(code(await addAddr(c, bad)), JSON.stringify(bad)).toBe('VALIDATION_ERROR');
    }
    expect(labels(await addrs(c))).toEqual(['4-2']);
  });

  it('no GPS: accepted only when a zone allows manual verification (BD-67)', async () => {
    const { c } = await customer();
    const { lat: _lat, lng: _lng, ...noGps } = ADDR;
    expect(reason(await addAddr(c, noGps))).toBe('OUT_OF_DELIVERY_ZONE');
    const z = (await h.q<{ id: string }>('SELECT id::text AS id FROM delivery_zones WHERE is_active ORDER BY name, id LIMIT 1')).rows[0]!.id;
    await h.q('UPDATE delivery_zones SET allow_manual_verify = true WHERE id = $1', [z]);
    try {
      const r = await addAddr(c, noGps);
      expect(r.statusCode).toBe(201);
      expect((r.json() as { address: Record<string, unknown> }).address).toMatchObject({ zone_id: z });
      expect((r.json() as { address: Record<string, unknown> }).address).not.toHaveProperty('lat');
    } finally {
      await h.q('UPDATE delivery_zones SET allow_manual_verify = false WHERE id = $1', [z]);
    }
  });

  it('delete removes only the owner\'s address: 204, then 404; another customer\'s id is 404', async () => {
    const [a, b] = [await customer(), await customer()];
    const id = ((await addAddr(a.c)).json() as { address: { id: string } }).address.id;
    expect(code(await del(`/api/customer/addresses/${id}`, { ngr_cust_sess: b.c }))).toBe('NOT_FOUND');
    expect(labels(await addrs(a.c))).toHaveLength(1);
    const d = await del(`/api/customer/addresses/${id}`, { ngr_cust_sess: a.c });
    expect(d.statusCode).toBe(204);
    expect(d.body).toBe('');
    expect(labels(await addrs(a.c))).toEqual([]);
    expect(code(await del(`/api/customer/addresses/${id}`, { ngr_cust_sess: a.c }))).toBe('NOT_FOUND');
    expect(code(await del(`/api/customer/addresses/${randomUUID()}`))).toBe('UNAUTHENTICATED');
  });

  it('six saves at once keep exactly 3 distinct addresses (row lock, no lost update)', async () => {
    const { c } = await customer();
    const rs = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((n) => addAddr(c, { ...ADDR, house_no: n })));
    expect(rs.every((r) => r.statusCode === 201)).toBe(true);
    const kept = labels(await addrs(c));
    expect(kept).toHaveLength(3);
    expect(new Set(kept).size).toBe(3);
  });

  it('every address route needs the customer cookie (401)', async () => {
    expect(code(await get('/api/customer/addresses'))).toBe('UNAUTHENTICATED');
    expect(code(await post(h, 'POST', '/api/customer/addresses', ADDR))).toBe('UNAUTHENTICATED');
    expect(turnstileCalls.length).toBeGreaterThan(0);
  });
});
