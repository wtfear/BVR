// Group A payment routes #7–#12 over HTTP on live PG16 (Slice 2.6b; API §4.1 L141–L146, C1 SM1 L176–L183, BD-68).
// Prepaid is Class B with the BD-26 extension before Cashfree and the G1 return URL; COD is Class A behind a bound
// ngr_cust_sess or Turnstile with three rate tiers (RT-07); ngr_cust_sess only after phone proof (BD-28);
// ngr_order_sess on SELECT_PREPAID; the poll answers only to its own ngr_order_sess or staff.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { MockAgent } from 'undici';
import { executeCommand, issueStatusToken, isSealed, open, OUTBOX_SEAL_PURPOSE, computePricing } from '@bvr/fsm';
import { AuthHarness, RIDER, code, cookie, sha256, MIN, type Res } from './support/authHarness.js';
import { jsonHeaders } from './support/app.js';
import { MockCashfree, createCashfree, type CreateOrderInput } from '../src/adapters/cashfree.js';
import type { ExternalOutcome } from '@bvr/fsm';
import type { CfOrder } from '../src/adapters/cashfree.js';

class SpyCashfree extends MockCashfree {
  creates: CreateOrderInput[] = [];
  terminates: string[] = [];
  override async createOrder(i: CreateOrderInput): Promise<ExternalOutcome<CfOrder>> { this.creates.push(i); return super.createOrder(i); }
  override async terminateOrder(id: string): Promise<ExternalOutcome<CfOrder>> { this.terminates.push(id); return super.terminateOrder(id); }
}
const turnstileCalls: string[] = [];
const turnstile = { verify: async (t: string) => { turnstileCalls.push(t); return t === 'ok-token'; } };

const h = new AuthHarness();
let cf: SpyCashfree;
let full = '';
let family = '';
let ipSeq = 0;
const ip = () => `203.0.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
const LUNCH = Date.UTC(2026, 11, 11, 7, 30); // 13:00 IST, seeded lunch shift
const NEAR = { lat: 17.0665, lng: 79.2684 };

interface O { ip?: string; cookies?: Record<string, string>; key?: string | null }
function post(url: string, payload: unknown, o: O = {}): Promise<Res> {
  const key = o.key === undefined ? randomUUID() : o.key;
  return h.t.app.inject({
    method: url.endsWith('/cart') ? 'PATCH' : 'POST', url, payload: payload as object, ...(o.cookies ? { cookies: o.cookies } : {}),
    headers: { ...jsonHeaders, 'x-real-ip': o.ip ?? ip(), ...(key === null ? {} : { 'idempotency-key': key }) },
  });
}
const q1 = async <R extends Record<string, unknown>>(sql: string, v: unknown[] = []) => (await h.q<R>(sql, v)).rows[0]!;
let phoneSeq = 0;
const newPhone = () => `+919${String(720_000_000 + ++phoneSeq * 7907).padStart(9, '0')}`;
const keys = () => h.t.app.commandDeps.exec.keys;

/** #4 → #5 → #6 over HTTP; returns the session in PAYMENT_METHOD and the total the customer saw. */
async function toPaymentMethod(phone: string, variant = full, qty = 1): Promise<{ sid: string; total: number; mv: number }> {
  const s = await post('/api/checkout/sessions', {}, { key: null });
  const sid = (s.json() as { session_id: string }).session_id;
  const c = await post(`/api/checkout/sessions/${sid}/cart`, { items: [{ variant_id: variant, qty }] }, { key: null });
  expect(c.statusCode).toBe(200);
  const d = await post(`/api/checkout/sessions/${sid}/details`, {
    customer_name: 'Ravi', phone, dpdp_consent: true, dpdp_consent_version: 'v1.0',
    address: { label: 'Home', house_no: '4-2', colony_or_street: 'Prakasham Bazar', landmark: 'SBI Main Branch', area_tag: 'Ramagiri', ...NEAR },
  }, { key: null });
  expect(d.statusCode).toBe(200);
  return { sid, total: (d.json() as { pricing: { total_paise: number } }).pricing.total_paise, mv: (c.json() as { menu_version: number }).menu_version };
}
const returning = async (phone: string, delivered = 2) => {
  await h.q(`INSERT INTO customers (id, phone_e164, name, delivered_orders_count) VALUES ($1, $2, 'Old', $3)
             ON CONFLICT (phone_e164) DO UPDATE SET delivered_orders_count = EXCLUDED.delivered_orders_count`, [randomUUID(), phone, delivered]);
};
const custCookie = async (phone: string): Promise<string> => {
  const id = (await q1<{ id: string }>('SELECT id FROM customers WHERE phone_e164 = $1', [phone])).id;
  const token = randomBytes(32).toString('base64url');
  await h.q(`INSERT INTO customer_sessions (id, customer_id, phone_e164, token_hash, expires_at) VALUES ($1, $2, $3, $4, now() + interval '90 days')`, [randomUUID(), id, phone, sha256(token)]);
  return token;
};
const prepaid = (sid: string, mv: number, o: O = {}) => post(`/api/checkout/sessions/${sid}/prepaid`, { menu_version: mv }, o);
const retry = (sid: string, mv: number, o: O = {}) => post(`/api/checkout/sessions/${sid}/prepaid/retry`, { menu_version: mv }, o);
const cod = (sid: string, mv: number, body: Record<string, unknown> = {}, o: O = {}) => post(`/api/checkout/sessions/${sid}/cod`, { menu_version: mv, ...body }, o);
const switchCod = (sid: string, mv: number, body: Record<string, unknown> = {}, o: O = {}) => post(`/api/checkout/sessions/${sid}/switch-cod`, { menu_version: mv, ...body }, o);
const verifyOtp = (sid: string, otp: string, o: O = {}) => post(`/api/checkout/sessions/${sid}/cod/verify-otp`, { otp }, o);
const poll = (aid: string, o: O = {}) => post(`/api/payments/${aid}/poll-cashfree`, {}, { ...o, key: null });
const status = async (sid: string) => (await q1<{ status: string }>('SELECT status FROM checkout_sessions WHERE id = $1', [sid])).status;
const attempts = async (sid: string) => (await h.q<{ id: string; status: string; gateway_order_id: string }>(
  'SELECT id, status, gateway_order_id FROM payment_attempts WHERE checkout_session_id = $1 ORDER BY created_at, id', [sid])).rows;
const runCmd = (cmd: Parameters<typeof executeCommand>[3]) => executeCommand(h.db, h.t.app.commandDeps.ports, h.t.app.commandDeps.exec, cmd);
const failAttempt = async (aid: string, total: number) =>
  runCmd({ machine: 'payment', id: aid, event: 'PAYMENT_FAILED_WEBHOOK', actor: 'CASHFREE', data: { webhook: { amountPaise: total, failureReason: 'UPI timeout' } } });
const otpFor = async (phone: string): Promise<string> => {
  const row = await q1<{ v: { body: unknown[] } }>(`SELECT template_vars_json AS v FROM notification_outbox WHERE template_name = 'returning_cod_otp' AND recipient_phone = $1 ORDER BY created_at DESC LIMIT 1`, [phone]);
  const p = row.v.body[0];
  if (!isSealed(p)) throw new Error('OTP not sealed');
  return open(keys(), p, OUTBOX_SEAL_PURPOSE);
};
const waRows = async (phone: string) => Number((await q1<{ n: string }>('SELECT count(*)::text AS n FROM notification_outbox WHERE recipient_phone = $1', [phone])).n);

beforeAll(async () => {
  await h.setup();
  const v = (await h.q<{ id: string; label: string }>(`SELECT v.id, v.label FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id WHERE i.name = 'Chicken Dum Biryani'`)).rows;
  full = v.find((x) => x.label === 'Full')!.id;
  family = v.find((x) => x.label === 'Family Pack')!.id;
  await h.q("UPDATE staff_users SET pin_changed_at = now() WHERE role = 'DELIVERY_BOY'");
}, 120_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => {
  h.clock = LUNCH;
  cf = new SpyCashfree();
  h.adapters = { cashfree: cf, turnstile };
  turnstileCalls.length = 0;
  await h.q('UPDATE store_manual_overrides SET cleared_at = now() WHERE cleared_at IS NULL');
  await h.restart();
});

// ------------------------------------------------------------------------------------------------ #7 / #8

describe('#7 POST …/prepaid (Class B, API:L141, C1:L176)', () => {
  it('creates the attempt, calls Cashfree once, answers 201 and sets ngr_order_sess (24 h, HttpOnly, Secure, Lax, /api)', async () => {
    const { sid, total, mv } = await toPaymentMethod(newPhone());
    const key = randomUUID();
    const r = await prepaid(sid, mv, { key });
    expect(r.statusCode).toBe(201);
    const b = r.json() as { attempt_id: string; gateway_order_id: string; payment_session_id: string; amount_paise: number };
    expect(b).toEqual({ attempt_id: expect.any(String), gateway_order_id: `CS-${sid.replaceAll('-', '').slice(-12)}-ATT1`, payment_session_id: expect.stringMatching(/^session_mock_/), amount_paise: total });
    expect(cf.creates).toHaveLength(1);
    expect(cf.creates[0]).toMatchObject({ gatewayOrderId: b.gateway_order_id, amountPaise: total, checkoutSessionId: sid, attemptId: b.attempt_id });
    expect(await status(sid)).toBe('AWAITING_PAYMENT');
    expect((await attempts(sid)).map((a) => a.status)).toEqual(['PENDING']);
    const c = cookie(r, 'ngr_order_sess')!;
    expect(c).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/api', maxAge: 86_400 });
    expect(await q1('SELECT checkout_session_id::text AS s, order_id FROM order_view_sessions WHERE token_hash = $1', [sha256(c.value)])).toEqual({ s: sid, order_id: null });
    // the frozen pricing is the one the customer saw
    expect(await q1('SELECT total_paise FROM checkout_sessions WHERE id = $1', [sid])).toEqual({ total_paise: total });
    // the same key replays: same body, a fresh cookie for the same session, no second Cashfree call
    const again = await prepaid(sid, mv, { key });
    expect(again.statusCode).toBe(201);
    expect(again.json()).toEqual(b);
    const c2 = cookie(again, 'ngr_order_sess')!;
    expect(c2.value).not.toBe(c.value);
    expect(await q1('SELECT checkout_session_id::text AS s FROM order_view_sessions WHERE token_hash = $1', [sha256(c2.value)])).toEqual({ s: sid });
    expect(cf.creates).toHaveLength(1);
    expect(code(await post(`/api/checkout/sessions/${sid}/prepaid`, { menu_version: mv + 1 }, { key }))).toBe('IDEMPOTENCY_HASH_MISMATCH');
  });

  it('G1: the real adapter sends return_url = ${APP_ORIGIN}/order/return?sid={sid}&aid={attempt_id} and a 10 min expiry, while the attempt keeps 22 min', async () => {
    const agent = new MockAgent();
    agent.disableNetConnect();
    let body = '';
    agent.get('https://sandbox.cashfree.com').intercept({ path: '/pg/orders', method: 'POST' }).reply((o) => {
      body = String(o.body);
      const sent = JSON.parse(body) as { order_id: string };
      return { statusCode: 200, data: { cf_order_id: '1', order_id: sent.order_id, order_status: 'ACTIVE', payment_session_id: 'session_real' } };
    });
    h.adapters = { turnstile, cashfree: createCashfree({ env: 'sandbox', apiVersion: '2026-01-01', clientId: 'cid', clientSecret: 'cs', appOrigin: h.config.APP_ORIGIN }, { dispatcher: agent, timeoutMs: 2000 }) };
    await h.restart();
    try {
      const { sid, mv } = await toPaymentMethod(newPhone());
      const before = Date.now();
      const r = await prepaid(sid, mv);
      expect(r.statusCode).toBe(201);
      const aid = (r.json() as { attempt_id: string }).attempt_id;
      const meta = (JSON.parse(body) as { order_meta: { return_url: string } }).order_meta;
      expect(meta.return_url).toBe(`${h.config.APP_ORIGIN}/order/return?sid=${sid}&aid=${aid}`);
      // BD-109 (amends C1:L225): Cashfree stops taking payments after 16 min (it refuses <= 15); our attempt stays open 28 min
      const sentFor = Date.parse((JSON.parse(body) as { order_expiry_time: string }).order_expiry_time) - before;
      expect(sentFor).toBeGreaterThanOrEqual(960_000);
      expect(sentFor).toBeLessThan(963_000);
      const own = (await q1<{ s: number }>('SELECT extract(epoch FROM expires_at - now())::float8 AS s FROM payment_attempts WHERE id = $1', [aid])).s;
      expect(own).toBeGreaterThan(27.9 * 60);
      expect(own).toBeLessThanOrEqual(28 * 60);
    } finally { await agent.close(); }
  });

  it('BD-26: an expired session is 410 SESSION_EXPIRED and Cashfree is never called', async () => {
    const { sid, mv } = await toPaymentMethod(newPhone());
    await h.q("UPDATE checkout_sessions SET expires_at = now() - interval '1 second' WHERE id = $1", [sid]);
    expect(code(await prepaid(sid, mv))).toBe('SESSION_EXPIRED');
    expect(cf.creates).toHaveLength(0);
    expect(await attempts(sid)).toEqual([]);
  });

  it('BD-26: the session is extended to outlive the attempt (≥ 27 min left)', async () => {
    const { sid, mv } = await toPaymentMethod(newPhone());
    await h.q("UPDATE checkout_sessions SET expires_at = now() + interval '2 minutes' WHERE id = $1", [sid]);
    expect((await prepaid(sid, mv)).statusCode).toBe(201);
    const left = Number((await q1<{ s: string }>('SELECT extract(epoch FROM expires_at - now())::int::text AS s FROM checkout_sessions WHERE id = $1', [sid])).s);
    expect(left).toBeGreaterThanOrEqual(26 * 60);
  });

  it('PRICE_OR_ZONE_CHANGED (409, C1:L187): a stale body version, a menu change since the cart, a zone edit since the check', async () => {
    const a = await toPaymentMethod(newPhone());
    expect(code(await prepaid(a.sid, a.mv - 1))).toBe('PRICE_OR_ZONE_CHANGED');
    const b = await toPaymentMethod(newPhone());
    await h.q('UPDATE menu_items SET menu_version = menu_version + 1 WHERE id = (SELECT menu_item_id FROM menu_item_variants WHERE id = $1)', [family]);
    expect(code(await prepaid(b.sid, b.mv))).toBe('PRICE_OR_ZONE_CHANGED');
    const c = await toPaymentMethod(newPhone());
    await h.q("UPDATE delivery_zones SET delivery_fee_paise = 3000, updated_at = now() + interval '1 second'");
    try { expect(code(await prepaid(c.sid, c.mv))).toBe('PRICE_OR_ZONE_CHANGED'); }
    finally { await h.q("UPDATE delivery_zones SET delivery_fee_paise = 2500, updated_at = now() - interval '1 hour'"); }
    for (const s of [a.sid, b.sid, c.sid]) expect(await status(s)).toBe('PAYMENT_METHOD');
    expect(cf.creates).toHaveLength(0);
  });

  it('store closed: 409 STORE_CLOSED, no attempt, no call', async () => {
    const { sid, mv } = await toPaymentMethod(newPhone());
    const admin = (await q1<{ id: string }>("SELECT id FROM staff_users WHERE role = 'ADMIN' LIMIT 1")).id;
    await h.q(`INSERT INTO store_manual_overrides (id, mode, reason, created_by, created_at, expires_at) VALUES ($1, 'FORCE_CLOSED', 't', $2, $3, $4)`,
      [randomUUID(), admin, new Date(h.clock), new Date(h.clock + 60 * MIN)]);
    expect(code(await prepaid(sid, mv))).toBe('STORE_CLOSED');
    expect(await attempts(sid)).toEqual([]);
    expect(cf.creates).toHaveLength(0);
  });

  it('an ambiguous Cashfree answer is 503 GATEWAY_TIMEOUT_RETRY; the identical retry reuses the same attempt', async () => {
    const { sid, mv } = await toPaymentMethod(newPhone());
    const key = randomUUID();
    cf.next('createOrder', { kind: 'unknown' });
    const r = await prepaid(sid, mv, { key });
    expect(r.statusCode).toBe(503);
    expect(code(r)).toBe('GATEWAY_TIMEOUT_RETRY');
    expect((await attempts(sid)).map((a) => a.status)).toEqual(['INITIATED']);
    const again = await prepaid(sid, mv, { key });
    expect(again.statusCode).toBe(201);
    const rows = await attempts(sid);
    expect(rows.map((a) => a.status)).toEqual(['PENDING']);
    expect((again.json() as { attempt_id: string }).attempt_id).toBe(rows[0]!.id);
    expect(cf.creates.map((c) => c.attemptId)).toEqual([rows[0]!.id, rows[0]!.id]);
    expect(cookie(again, 'ngr_order_sess')).toBeDefined();
  });

  it('AT-03 (SELECT_PREPAID): a Cashfree create that answers after the adapter timeout is 503 GATEWAY_TIMEOUT_RETRY; retries and a second key never add a second INITIATED attempt', async () => {
    // The adapter's own limit is 5 s (cashfree.test: timeout → unknown); here 300 ms against a 600 ms answer, the same
    // shape as AT-03's 5.5 s against 5 s, through the real adapter and the real #7.
    const agent = new MockAgent();
    agent.disableNetConnect();
    agent.get('https://sandbox.cashfree.com').intercept({ path: '/pg/orders', method: 'POST' })
      .reply(200, { cf_order_id: '1', order_id: 'late', order_status: 'ACTIVE', payment_session_id: 'late' }).delay(600).persist();
    h.adapters = { turnstile, cashfree: createCashfree({ env: 'sandbox', apiVersion: '2026-01-01', clientId: 'cid', clientSecret: 'cs', appOrigin: h.config.APP_ORIGIN }, { dispatcher: agent, timeoutMs: 300 }) };
    await h.restart();
    try {
      const { sid, mv } = await toPaymentMethod(newPhone());
      const key = randomUUID();
      const first = await prepaid(sid, mv, { key });
      expect([first.statusCode, code(first)]).toEqual([503, 'GATEWAY_TIMEOUT_RETRY']);
      const [again, other] = await Promise.all([prepaid(sid, mv, { key }), prepaid(sid, mv, { key: randomUUID() })]);
      for (const r of [again, other]) expect([409, 503], r.body).toContain(r.statusCode);
      expect((await attempts(sid)).map((a) => a.status)).toEqual(['INITIATED']); // uq_one_inflight_*: never two
      expect(await status(sid)).not.toBe('LOCKED');
    } finally { await agent.close(); h.adapters = { cashfree: cf, turnstile }; await h.restart(); }
  });
  it('a definite Cashfree refusal fails the attempt (C1:L226) and frees the key', async () => {
    const { sid, mv } = await toPaymentMethod(newPhone());
    const key = randomUUID();
    cf.next('createOrder', { kind: 'failed', value: { status: 400, code: 'order_amount_invalid' } });
    const r = await prepaid(sid, mv, { key });
    expect(code(r)).toBe('GATEWAY_TIMEOUT_RETRY');
    expect((await attempts(sid)).map((a) => a.status)).toEqual(['FAILED']);
    expect((await h.q('SELECT 1 FROM idempotency_keys WHERE key = $1', [key])).rows).toHaveLength(0);
  });

  it('needs an Idempotency-Key (API:L43)', async () => {
    const { sid, mv } = await toPaymentMethod(newPhone());
    expect(code(await prepaid(sid, mv, { key: null }))).toBe('VALIDATION_ERROR');
  });

  it('GST added on top (owner, BD-140 amends BD-68): the payment asks for the EXCLUSIVE total and the session freezes the mode', async () => {
    await h.q(`UPDATE store_settings SET value_json = jsonb_set(value_json, '{gst_mode}', '"EXCLUSIVE"') WHERE key = 'tax_config'`);
    try {
      const { sid, mv } = await toPaymentMethod(newPhone());
      const r = await prepaid(sid, mv);
      expect(r.statusCode).toBe(201);
      const onTop = computePricing({ lines: [{ unitPricePaise: 34000, qty: 1, packagingFeePaise: 0 }], zone: { deliveryFeePaise: 2500, minOrderValuePaise: 14900, freeDeliveryAbovePaise: 39900 },
        limits: { maxOrderValuePaise: 500_000, maxCodOrderValuePaise: 150_000 }, tax: { gstMode: 'EXCLUSIVE', gstRateBps: 500 } });
      if (!onTop.ok) throw new Error('pricing');
      expect((r.json() as { amount_paise: number }).amount_paise).toBe(onTop.breakdown.total_paise);
      expect(await q1('SELECT total_paise, gst_paise, gst_mode FROM checkout_sessions WHERE id = $1', [sid]))
        .toEqual({ total_paise: onTop.breakdown.total_paise, gst_paise: onTop.breakdown.cgst_paise + onTop.breakdown.sgst_paise, gst_mode: 'EXCLUSIVE' });
    } finally { await h.q(`UPDATE store_settings SET value_json = jsonb_set(value_json, '{gst_mode}', '"INCLUSIVE"') WHERE key = 'tax_config'`); }
  });
});

describe('#8 POST …/prepaid/retry (Class B, API:L142, C1:L177)', () => {
  it('after a failed attempt: a second attempt ATT2 with attempt_no 2; while one is pending: 409 VERSION_CONFLICT', async () => {
    const { sid, total, mv } = await toPaymentMethod(newPhone());
    const first = (await prepaid(sid, mv)).json() as { attempt_id: string };
    expect(code(await retry(sid, mv))).toBe('VERSION_CONFLICT');
    await failAttempt(first.attempt_id, total);
    const r = await retry(sid, mv);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ gateway_order_id: `CS-${sid.replaceAll('-', '').slice(-12)}-ATT2`, attempt_no: 2, payment_session_id: expect.any(String) });
    expect(cf.creates).toHaveLength(2);
  });
  it('a session not awaiting payment is refused before Cashfree (BD-26)', async () => {
    const { sid, mv } = await toPaymentMethod(newPhone());
    expect(code(await retry(sid, mv))).toBe('VERSION_CONFLICT');
    expect(cf.creates).toHaveLength(0);
  });
});

describe('an unconfirmed create never strands the checkout (P2 audit, BD-73; C1:L177, L226)', () => {
  /** #7 whose Cashfree call timed out: 503, attempt INITIATED, and the page (with its Idempotency-Key) is lost. */
  async function lost() {
    const s = await toPaymentMethod(newPhone());
    h.jobs.length = 0;
    cf.next('createOrder', { kind: 'unknown' });
    expect(code(await prepaid(s.sid, s.mv))).toBe('GATEWAY_TIMEOUT_RETRY');
    const [a] = await attempts(s.sid);
    expect(a!.status).toBe('INITIATED');
    return { ...s, aid: a!.id, gid: a!.gateway_order_id };
  }

  it('#8 with a new key resumes the same attempt and hands over the ngr_order_sess the 503 never delivered', async () => {
    const s = await lost();
    expect(code(await prepaid(s.sid, s.mv))).toBe('VERSION_CONFLICT'); // #7 is over: the session is AWAITING_PAYMENT
    const r = await retry(s.sid, s.mv);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ attempt_id: s.aid, gateway_order_id: s.gid, payment_session_id: expect.any(String), attempt_no: 1 });
    expect((await attempts(s.sid)).map((x) => x.status)).toEqual(['PENDING']);
    expect(new Set(cf.creates.map((c) => `${c.gatewayOrderId}:${c.amountPaise}`))).toEqual(new Set([`${s.gid}:${s.total}`]));
    const p = await poll(s.aid, { cookies: { ngr_order_sess: cookie(r, 'ngr_order_sess')!.value } });
    expect(p.json()).toEqual({ attempt_status: 'PENDING' });
  });

  it('queues the +15 s recon (C1:L226)', async () => {
    const s = await lost();
    expect(h.jobs.filter((j) => j.queue === 'cf-recon')).toEqual([{ queue: 'cf-recon', data: { attemptId: s.aid, step: 0 }, opts: { singletonKey: `recon:${s.aid}:0`, startAfter: 15 } }]);
  });

  it('still resumes after recon has found the order ACTIVE at Cashfree (the answer was lost, not the order)', async () => {
    const s = await lost();
    await cf.createOrder(cf.creates[0]!); // the order did land
    await h.t.app.reconcileAttempt(s.aid);
    const r = await retry(s.sid, s.mv);
    expect(r.statusCode).toBe(201);
    expect((r.json() as { attempt_id: string }).attempt_id).toBe(s.aid);
  });

  it('two resumes at once answer the same attempt and payment session, never a 500 or a second attempt', async () => {
    const s = await lost();
    const rs = await Promise.all([retry(s.sid, s.mv), retry(s.sid, s.mv), retry(s.sid, s.mv)]);
    for (const r of rs) expect([201, 409]).toContain(r.statusCode);
    const ok = rs.filter((r) => r.statusCode === 201).map((r) => r.json());
    expect(ok.length).toBeGreaterThan(0);
    for (const b of ok) expect(b).toEqual(ok[0]);
    expect((await attempts(s.sid)).map((x) => [x.id, x.status])).toEqual([[s.aid, 'PENDING']]);
  });

  it('a resume whose Cashfree answer arrives after another one confirmed the attempt still gets the payment session', async () => {
    const s = await lost();
    let inner: Res | undefined;
    const real = cf.createOrder.bind(cf);
    cf.createOrder = async (i) => { cf.createOrder = real; inner = await retry(s.sid, s.mv); return real(i); };
    const outer = await retry(s.sid, s.mv);
    expect([inner!.statusCode, outer.statusCode]).toEqual([201, 201]);
    expect(outer.json()).toEqual(inner!.json());
  });

  it('a resume re-checks store hours: closed is 409 STORE_CLOSED and Cashfree is not called', async () => {
    const s = await lost();
    h.clock = LUNCH + 4 * 60 * MIN; // 17:00 IST, between shifts
    expect(code(await retry(s.sid, s.mv))).toBe('STORE_CLOSED');
    expect(cf.creates).toHaveLength(1);
  });

  it('an order Cashfree already expired is not handed out: the attempt fails and the next #8 opens ATT2', async () => {
    const s = await lost();
    await cf.createOrder(cf.creates[0]!);
    cf.setStatus(s.gid, 'EXPIRED');
    expect(code(await retry(s.sid, s.mv))).toBe('GATEWAY_TIMEOUT_RETRY');
    expect((await attempts(s.sid)).map((x) => x.status)).toEqual(['FAILED']);
    expect((await retry(s.sid, s.mv)).json()).toMatchObject({ attempt_no: 2 });
  });

  it('after a refused first create, #8 delivers the ngr_order_sess; once a payment session was handed out it never does again', async () => {
    const s = await toPaymentMethod(newPhone());
    cf.next('createOrder', { kind: 'failed', value: { status: 400, code: 'x' } });
    expect((await prepaid(s.sid, s.mv)).statusCode).toBe(503);
    const r = await retry(s.sid, s.mv);
    const aid = (r.json() as { attempt_id: string }).attempt_id;
    expect((await poll(aid, { cookies: { ngr_order_sess: cookie(r, 'ngr_order_sess')!.value } })).statusCode).toBe(200);
    await failAttempt(aid, s.total);
    const again = await retry(s.sid, s.mv); // the sid is in the G1 return URL by now: it must not buy a session
    expect(again.statusCode).toBe(201);
    expect(cookie(again, 'ngr_order_sess')).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------------ #9 / #10

describe('#9 POST …/cod (Class A, API:L143, RT-07)', () => {
  it('a first-time phone gets 200 UPI_REQUIRED_FIRST_ORDER and 0 WhatsApp rows (C1:L181)', async () => {
    const phone = newPhone();
    const { sid, mv } = await toPaymentMethod(phone);
    const r = await cod(sid, mv, { turnstile_token: 'ok-token' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: 'UPI_REQUIRED_FIRST_ORDER' });
    expect(await waRows(phone)).toBe(0);
    expect(await status(sid)).toBe('PAYMENT_METHOD');
  });

  it('without a bound cookie Turnstile is required: missing or bad token → 403 TURNSTILE_FAILED, nothing sent', async () => {
    const phone = newPhone();
    await returning(phone);
    const { sid, mv } = await toPaymentMethod(phone);
    expect(code(await cod(sid, mv))).toBe('TURNSTILE_FAILED');
    expect(code(await cod(sid, mv, { turnstile_token: 'bad' }))).toBe('TURNSTILE_FAILED');
    expect(await waRows(phone)).toBe(0);
  });

  it('an unreachable Turnstile fails closed: 403 TURNSTILE_FAILED, not 500', async () => {
    h.adapters = { cashfree: cf, turnstile: { verify: async () => { throw new Error('ECONNRESET'); } } };
    await h.restart();
    const phone = newPhone();
    await returning(phone);
    const { sid, mv } = await toPaymentMethod(phone);
    expect(code(await cod(sid, mv, { turnstile_token: 'ok-token' }))).toBe('TURNSTILE_FAILED');
    expect(await waRows(phone)).toBe(0);
  });

  it('a returning phone with Turnstile: 202 COD_OTP_PENDING, one OTP message; the replay does not verify or send again', async () => {
    const phone = newPhone();
    await returning(phone);
    const { sid, mv } = await toPaymentMethod(phone);
    const key = randomUUID();
    const r = await cod(sid, mv, { turnstile_token: 'ok-token' }, { key });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ status: 'COD_OTP_PENDING' });
    expect(await waRows(phone)).toBe(1);
    expect(turnstileCalls).toEqual(['ok-token']);
    const again = await cod(sid, mv, { turnstile_token: 'ok-token' }, { key });
    expect(again.statusCode).toBe(202);
    expect(turnstileCalls).toHaveLength(1);
    expect(await waRows(phone)).toBe(1);
    expect(r.cookies.map((c) => c.name)).not.toContain('ngr_cust_sess');
  });

  it('AT-02: two returning_cod_otp messages to one phone in a row are two outbox rows with their own dedup keys, never a 23505', async () => {
    const phone = newPhone();
    await returning(phone);
    for (let i = 0; i < 2; i++) {
      const { sid, mv } = await toPaymentMethod(phone);
      const r = await cod(sid, mv, { turnstile_token: 'ok-token' });
      expect([r.statusCode, r.body]).toEqual([202, JSON.stringify({ status: 'COD_OTP_PENDING' })]);
    }
    const rows = (await h.q<{ k: string }>(`SELECT dedup_key AS k FROM notification_outbox WHERE recipient_phone = $1 AND template_name = 'returning_cod_otp'`, [phone])).rows;
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((x) => x.k)).size).toBe(2);
  });
  it('a bound ngr_cust_sess places the COD order at once (201) without Turnstile; the status token works', async () => {
    const phone = newPhone();
    await returning(phone);
    const { sid, mv, total } = await toPaymentMethod(phone);
    const r = await cod(sid, mv, {}, { cookies: { ngr_cust_sess: await custCookie(phone) } });
    expect(r.statusCode).toBe(201);
    const b = r.json() as { order_id: string; display_code: string; status_token: string };
    expect(b.display_code).toMatch(/^NLG-\d{6}-\d{3}$/);
    expect(await q1('SELECT payment_mode, status, total_paise, gst_mode, status_token FROM orders WHERE id = $1', [b.order_id]))
      .toEqual({ payment_mode: 'COD', status: 'ORDER_PLACED', total_paise: total, gst_mode: 'INCLUSIVE', status_token: issueStatusToken(keys(), b.order_id).hash });
    expect(b.status_token).toBe(issueStatusToken(keys(), b.order_id).token);
    expect(turnstileCalls).toHaveLength(0);
    expect(await status(sid)).toBe('LOCKED');
  });

  it('a revoked or expired ngr_cust_sess does not bind: Turnstile is still required', async () => {
    const phone = newPhone();
    await returning(phone);
    const { sid, mv } = await toPaymentMethod(phone);
    const revoked = await custCookie(phone);
    await h.q('UPDATE customer_sessions SET revoked_at = now() WHERE token_hash = $1', [sha256(revoked)]);
    expect(code(await cod(sid, mv, {}, { cookies: { ngr_cust_sess: revoked } }))).toBe('TURNSTILE_FAILED');
    const expired = await custCookie(phone);
    await h.q("UPDATE customer_sessions SET expires_at = created_at + interval '1 millisecond' WHERE token_hash = $1", [sha256(expired)]);
    expect(code(await cod(sid, mv, {}, { cookies: { ngr_cust_sess: expired } }))).toBe('TURNSTILE_FAILED');
  });

  it('a cookie for another phone does not bind: Turnstile is still required', async () => {
    const phone = newPhone(), other = newPhone();
    await returning(phone); await returning(other);
    const { sid, mv } = await toPaymentMethod(phone);
    expect(code(await cod(sid, mv, {}, { cookies: { ngr_cust_sess: await custCookie(other) } }))).toBe('TURNSTILE_FAILED');
  });

  it('caps: above max_cod_order_value 422 COD_VALUE_CAP_EXCEEDED; a second open COD order 409 OPEN_COD_LIMIT_REACHED', async () => {
    const phone = newPhone();
    await returning(phone);
    const tok = await custCookie(phone);
    const big = await toPaymentMethod(phone, family, 3); // 3 × ₹620 > ₹1,500
    const refused = await cod(big.sid, big.mv, {}, { cookies: { ngr_cust_sess: tok } });
    expect(code(refused)).toBe('COD_VALUE_CAP_EXCEEDED');
    expect((refused.json() as { error: { details?: unknown } }).error.details).toEqual({ maximum_paise: 150_000 }); // the Admin's limit, for the sentence (BD-133)
    const one = await toPaymentMethod(phone);
    expect((await cod(one.sid, one.mv, {}, { cookies: { ngr_cust_sess: tok } })).statusCode).toBe(201);
    const two = await toPaymentMethod(phone);
    expect(code(await cod(two.sid, two.mv, {}, { cookies: { ngr_cust_sess: tok } }))).toBe('OPEN_COD_LIMIT_REACHED');
  });

  describe('the open-COD cap holds when two checkouts of one phone are submitted together (P2 audit, BD-73)', () => {
    const openCod = async (phone: string) => Number((await q1<{ n: string }>("SELECT count(*)::text AS n FROM orders WHERE customer_phone_e164 = $1 AND payment_mode = 'COD'", [phone])).n);
    const onlyOne = async (phone: string, rs: Res[]) => {
      expect(rs.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      expect(code(rs.find((r) => r.statusCode === 409)!)).toBe('OPEN_COD_LIMIT_REACHED');
      expect(await openCod(phone)).toBe(1);
    };
    for (let i = 1; i <= 4; i++) {
      it(`#9 against #9, round ${i}`, async () => {
        const phone = newPhone(); await returning(phone);
        const [a, b] = [await toPaymentMethod(phone), await toPaymentMethod(phone)];
        const c = { cookies: { ngr_cust_sess: await custCookie(phone) } };
        await onlyOne(phone, await Promise.all([cod(a.sid, a.mv, {}, c), cod(b.sid, b.mv, {}, c)]));
      });
      it(`#10 OTP against #11 switch, round ${i}`, async () => {
        const phone = newPhone(); await returning(phone);
        const [a, b] = [await toPaymentMethod(phone), await toPaymentMethod(phone)];
        expect((await cod(a.sid, a.mv, { turnstile_token: 'ok-token' })).statusCode).toBe(202);
        await failAttempt(((await prepaid(b.sid, b.mv)).json() as { attempt_id: string }).attempt_id, b.total);
        const otp = await otpFor(phone);
        const c = { cookies: { ngr_cust_sess: await custCookie(phone) } };
        await onlyOne(phone, await Promise.all([verifyOtp(a.sid, otp), switchCod(b.sid, b.mv, {}, c)]));
      });
    }
  });

  it('a stale menu version: 409 PRICE_OR_ZONE_CHANGED', async () => {
    const phone = newPhone();
    await returning(phone);
    const { sid, mv } = await toPaymentMethod(phone);
    expect(code(await cod(sid, mv - 1, {}, { cookies: { ngr_cust_sess: await custCookie(phone) } }))).toBe('PRICE_OR_ZONE_CHANGED');
  });

  it('rate tiers (RT-07): the 6th from one IP in an hour, the 4th for one phone, the 81st overall → 429', async () => {
    const one = ip(); // unknown sessions name no phone, so only the IP tier counts here
    for (let i = 0; i < 5; i++) expect((await cod(randomUUID(), 1, { turnstile_token: 'bad' }, { ip: one })).statusCode).toBe(404);
    expect((await cod(randomUUID(), 1, { turnstile_token: 'bad' }, { ip: one })).statusCode).toBe(429);
    const b = await toPaymentMethod(newPhone());
    for (let i = 0; i < 3; i++) expect((await cod(b.sid, b.mv, { turnstile_token: 'bad' })).statusCode).toBe(403);
    expect((await cod(b.sid, b.mv, { turnstile_token: 'bad' })).statusCode).toBe(429);
    await h.restart();
    for (let i = 0; i < 80; i++) await cod(randomUUID(), 1, { turnstile_token: 'bad' });
    expect((await cod(randomUUID(), 1, { turnstile_token: 'bad' })).statusCode).toBe(429);
  });
});

describe('#10 POST …/cod/verify-otp (Class A, API:L144, C1:L183, BD-28)', () => {
  async function pending(): Promise<{ sid: string; phone: string; total: number }> {
    const phone = newPhone();
    await returning(phone);
    const { sid, mv, total } = await toPaymentMethod(phone);
    expect((await cod(sid, mv, { turnstile_token: 'ok-token' })).statusCode).toBe(202);
    return { sid, phone, total };
  }

  it('the right OTP places the COD order (201) and only now issues ngr_cust_sess (90 d)', async () => {
    const { sid, phone } = await pending();
    const r = await verifyOtp(sid, await otpFor(phone));
    expect(r.statusCode).toBe(201);
    const b = r.json() as { order_id: string; display_code: string; status_token: string };
    expect(await q1('SELECT payment_mode FROM orders WHERE id = $1', [b.order_id])).toEqual({ payment_mode: 'COD' });
    const c = cookie(r, 'ngr_cust_sess')!;
    expect(c).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/api', maxAge: 90 * 86_400 });
    expect(await q1('SELECT phone_e164, revoked_at FROM customer_sessions WHERE token_hash = $1', [sha256(c.value)])).toEqual({ phone_e164: phone, revoked_at: null });
    const days = Number((await q1<{ d: string }>("SELECT round(extract(epoch FROM expires_at - now()) / 86400)::text AS d FROM customer_sessions WHERE token_hash = $1", [sha256(c.value)])).d);
    expect(days).toBe(90); // fixed 90 d (C2:L577)
    // the new cookie unlocks COD on the next checkout without Turnstile (custSessionBound)
    const next = await toPaymentMethod(phone);
    // bound: past Turnstile to the cap check (one COD order is already open), never TURNSTILE_FAILED
    expect(code(await cod(next.sid, next.mv, {}, { cookies: { ngr_cust_sess: c.value } }))).toBe('OPEN_COD_LIMIT_REACHED');
    expect(turnstileCalls).toEqual(['ok-token']);
  });

  it('PRICE_OR_ZONE_CHANGED (409, C1:L187): a menu or zone change after the OTP was sent places no order at a price never shown', async () => {
    const a = await pending();
    await h.q('UPDATE menu_items SET menu_version = menu_version + 1 WHERE id = (SELECT menu_item_id FROM menu_item_variants WHERE id = $1)', [family]);
    const ra = await verifyOtp(a.sid, await otpFor(a.phone));
    expect([ra.statusCode, code(ra)]).toEqual([409, 'PRICE_OR_ZONE_CHANGED']);
    const b = await pending();
    await h.q("UPDATE delivery_zones SET delivery_fee_paise = 3000, updated_at = now() + interval '1 second'");
    try { expect(code(await verifyOtp(b.sid, await otpFor(b.phone)))).toBe('PRICE_OR_ZONE_CHANGED'); }
    finally { await h.q("UPDATE delivery_zones SET delivery_fee_paise = 2500, updated_at = now() - interval '1 hour'"); }
    for (const s of [a.sid, b.sid]) {
      expect(await status(s)).toBe('COD_OTP_PENDING');
      expect(await q1('SELECT count(*)::int AS n FROM orders WHERE checkout_session_id = $1', [s])).toEqual({ n: 0 });
    }
    const c = await pending(); // nothing changed: the same flow still places the order
    expect((await verifyOtp(c.sid, await otpFor(c.phone))).statusCode).toBe(201);
  });
  it('a wrong OTP is 422 INVALID_OTP and counted; after 3 the right one fails too', async () => {
    const { sid, phone } = await pending();
    const otp = await otpFor(phone);
    const bad = otp === '000000' ? '000001' : '000000';
    for (let i = 0; i < 3; i++) expect(code(await verifyOtp(sid, bad))).toBe('INVALID_OTP');
    expect(code(await verifyOtp(sid, otp))).toBe('INVALID_OTP');
    expect(await status(sid)).toBe('COD_OTP_PENDING');
    expect(await q1('SELECT attempts FROM cod_verification_otps WHERE phone_e164 = $1 ORDER BY created_at DESC LIMIT 1', [phone])).toEqual({ attempts: 3 });
  });

  it('the OTP body is exactly 6 digits; an expired session is 410', async () => {
    const { sid, phone } = await pending();
    expect(code(await verifyOtp(sid, '12345'))).toBe('VALIDATION_ERROR');
    await h.q("UPDATE checkout_sessions SET expires_at = now() - interval '1 second' WHERE id = $1", [sid]);
    expect(code(await verifyOtp(sid, await otpFor(phone)))).toBe('SESSION_EXPIRED');
  });

  it('a replayed verify returns the same order and a fresh cookie, never a second order', async () => {
    const { sid, phone } = await pending();
    const key = randomUUID();
    const otp = await otpFor(phone);
    const a = await verifyOtp(sid, otp, { key });
    const b = await verifyOtp(sid, otp, { key });
    expect(b.statusCode).toBe(201);
    expect(b.json()).toEqual(a.json());
    expect(cookie(b, 'ngr_cust_sess')!.value).not.toBe(cookie(a, 'ngr_cust_sess')!.value);
    expect((await h.q('SELECT 1 FROM orders WHERE checkout_session_id = $1', [sid])).rows).toHaveLength(1);
  });
});

// ------------------------------------------------------------------------------------------------ #11

describe('#11 POST …/switch-cod (Class B, API:L145, C1:L180/L182)', () => {
  async function failedPrepaid(phone: string) {
    const { sid, mv, total } = await toPaymentMethod(phone);
    const aid = ((await prepaid(sid, mv)).json() as { attempt_id: string }).attempt_id;
    await failAttempt(aid, total);
    return { sid, mv, aid };
  }
  it('after a failed UPI payment, a bound cookie switches to a COD order (201)', async () => {
    const phone = newPhone();
    await returning(phone);
    const { sid, mv } = await failedPrepaid(phone);
    const r = await switchCod(sid, mv, {}, { cookies: { ngr_cust_sess: await custCookie(phone) } });
    expect(r.statusCode).toBe(201);
    expect(await q1('SELECT payment_mode FROM orders WHERE id = $1', [(r.json() as { order_id: string }).order_id])).toEqual({ payment_mode: 'COD' });
  });
  it('with Turnstile: a returning phone gets 202 COD_OTP_PENDING, a first-time phone 200 UPI_REQUIRED_FIRST_ORDER', async () => {
    const back = newPhone();
    await returning(back);
    const x = await failedPrepaid(back);
    expect((await switchCod(x.sid, x.mv, { turnstile_token: 'ok-token' })).statusCode).toBe(202);
    const first = newPhone();
    const y = await failedPrepaid(first);
    const r = await switchCod(y.sid, y.mv, { turnstile_token: 'ok-token' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: 'UPI_REQUIRED_FIRST_ORDER' });
    expect(await waRows(first)).toBe(0);
  });
  it('while the latest attempt is still pending: 409 VERSION_CONFLICT; no Turnstile → 403', async () => {
    const phone = newPhone();
    await returning(phone);
    const { sid, mv } = await toPaymentMethod(phone);
    expect((await prepaid(sid, mv)).statusCode).toBe(201);
    expect(code(await switchCod(sid, mv, {}, { cookies: { ngr_cust_sess: await custCookie(phone) } }))).toBe('VERSION_CONFLICT');
    expect(code(await switchCod(sid, mv))).toBe('TURNSTILE_FAILED');
  });
});

// ------------------------------------------------------------------------------------------------ #12

describe('#12 POST /api/payments/:attemptId/poll-cashfree (API:L146; live sync lands in 2.7, BD-68)', () => {
  it('answers only to its own ngr_order_sess (401 without, 404 for another session) or to staff', async () => {
    const { sid, mv, total } = await toPaymentMethod(newPhone());
    const r = await prepaid(sid, mv);
    const aid = (r.json() as { attempt_id: string }).attempt_id;
    const mine = cookie(r, 'ngr_order_sess')!.value;
    const other = await toPaymentMethod(newPhone());
    const theirs = cookie(await prepaid(other.sid, other.mv), 'ngr_order_sess')!.value;

    expect(code(await poll(aid))).toBe('UNAUTHENTICATED');
    expect(code(await poll(aid, { cookies: { ngr_order_sess: theirs } }))).toBe('NOT_FOUND');
    expect(code(await poll(aid, { cookies: { ngr_order_sess: 'forged' } }))).toBe('UNAUTHENTICATED');
    expect(code(await poll(randomUUID(), { cookies: { ngr_order_sess: mine } }))).toBe('NOT_FOUND');
    const p = await poll(aid, { cookies: { ngr_order_sess: mine } });
    expect(p.statusCode).toBe(200);
    expect(p.json()).toEqual({ attempt_status: 'PENDING' });

    // captured (webhook path, 2.7): the poll now names the order and its status token
    const cap = await runCmd({ machine: 'payment', id: aid, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', facts: { store: 'OPEN', stockValid: true, gstMode: 'INCLUSIVE' },
      data: { webhook: { amountPaise: total, cfPaymentId: `cfp_${aid.slice(-8)}`, utr: '123456789012', rail: 'UPI' } } });
    const orderId = cap.transitions.find((t) => t.machine === 'order')!.id;
    expect((await poll(aid, { cookies: { ngr_order_sess: mine } })).json()).toEqual({ attempt_status: 'CAPTURED', order_id: orderId, status_token: issueStatusToken(keys(), orderId).token });

    const rider = await h.session(RIDER);
    const s = await h.t.app.inject({ method: 'POST', url: `/api/payments/${aid}/poll-cashfree`, headers: { ...jsonHeaders, 'x-real-ip': ip() }, cookies: { ngr_staff_at: rider.at }, payload: {} });
    expect(s.statusCode).toBe(200);
    expect((s.json() as { attempt_status: string }).attempt_status).toBe('CAPTURED');
  });
  it('an expired ngr_order_sess is 401', async () => {
    const { sid, mv } = await toPaymentMethod(newPhone());
    const r = await prepaid(sid, mv);
    const mine = cookie(r, 'ngr_order_sess')!.value;
    await h.q("UPDATE order_view_sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [sha256(mine)]);
    expect(code(await poll((r.json() as { attempt_id: string }).attempt_id, { cookies: { ngr_order_sess: mine } }))).toBe('UNAUTHENTICATED');
  });
});
