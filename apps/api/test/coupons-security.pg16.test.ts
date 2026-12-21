// Red-team pass on the coupon routes (BD-159, BD-08.17; SECURITY_AUDIT_LOG checklist S1–S8, 2026-12-21). Local
// throwaway PG16 and mock adapters only: no printer, Counter PC or live server is reached.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AuthHarness, COUNTER, type Res } from './support/authHarness.js';
import { LUNCH, NEAR, newPhone, post } from './support/checkoutFlow.js';
import { jsonHeaders } from './support/app.js';

const h = new AuthHarness();
let admin = '';
let counter = '';
let full = '';
const COUPON = {
  code: 'SAFE100', kind: 'FLAT', amount_paise: 10000, percent_bps: null, max_discount_paise: null, min_subtotal_paise: 0,
  starts_at: '2026-12-01T00:00:00+05:30', ends_at: '2027-01-01T00:00:00+05:30', total_limit: null, per_phone_limit: 1, first_order_only: false, enabled: true,
};

beforeAll(async () => {
  h.clock = LUNCH;
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()');
  counter = (await h.deviceSession(COUNTER)).at; // pairs with its own Admin sign-in, so the Admin signs in after
  admin = (await h.adminSession()).at;
  full = (await h.q<{ id: string }>(`SELECT v.id FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id WHERE i.name = 'Chicken Dum Biryani' AND v.label = 'Full'`)).rows[0]!.id;
  const r = await call('POST', '/api/admin/coupons', COUPON);
  expect(r.statusCode, r.body).toBe(201);
}, 120_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => { h.clock = LUNCH; await h.restart(); });

function call(method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown, o: { at?: string | null; headers?: Record<string, string>; ip?: string } = {}): Promise<Res> {
  const at = o.at === undefined ? admin : o.at;
  return h.t.app.inject({ method, url, ...(at ? { cookies: { ngr_staff_at: at } } : {}), headers: { ...jsonHeaders, 'x-real-ip': o.ip ?? h.ip(), ...o.headers },
    ...(body === undefined ? {} : { payload: typeof body === 'string' ? body : (body as object) }) });
}
const code = (r: Res) => (r.json() as { error?: { code: string } }).error?.code;
async function paymentStep(): Promise<{ sid: string; mv: number }> {
  const sid = ((await post(h, 'POST', '/api/checkout/sessions', {})).json() as { session_id: string }).session_id;
  const c = await post(h, 'PATCH', `/api/checkout/sessions/${sid}/cart`, { items: [{ variant_id: full, qty: 1 }] });
  const d = await post(h, 'POST', `/api/checkout/sessions/${sid}/details`, {
    customer_name: 'Lakshmi Devi', phone: newPhone(), dpdp_consent: true, dpdp_consent_version: 'v1.0',
    address: { label: 'Home', house_no: '4-2', colony_or_street: 'Prakasham Bazar', landmark: 'SBI Main Branch', area_tag: 'Ramagiri', ...NEAR },
  });
  expect(d.statusCode, d.body).toBe(200);
  return { sid, mv: (c.json() as { menu_version: number }).menu_version };
}

describe('coupon routes under attack (BD-159)', () => {
  it('S1 RBAC: no cookie 401, a garbage or alg:none token 401, a Counter terminal 403 on every Admin coupon route', async () => {
    const none = Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url') + '.' + Buffer.from('{"role":"ADMIN"}').toString('base64url') + '.';
    for (const [m, url, body] of [['GET', '/api/admin/coupons'], ['POST', '/api/admin/coupons', COUPON], ['PATCH', `/api/admin/coupons/${randomUUID()}`, COUPON]] as const) {
      expect((await call(m, url, body, { at: null })).statusCode, `${m} ${url} anon`).toBe(401);
      expect((await call(m, url, body, { at: 'garbage' })).statusCode, `${m} ${url} garbage`).toBe(401);
      expect((await call(m, url, body, { at: none })).statusCode, `${m} ${url} alg:none`).toBe(401);
      const c = await call(m, url, body, { at: counter });
      expect(c.statusCode, `${m} ${url} counter`).toBe(403);
      expect(code(c)).toBe('FORBIDDEN_ROLE');
    }
  });

  it('S3 CSRF: a write from another origin is refused before the body is read (Admin and checkout)', async () => {
    const evil = { origin: 'https://evil.example' };
    expect(code(await call('POST', '/api/admin/coupons', COUPON, { headers: evil }))).toBe('CSRF_ORIGIN_MISMATCH');
    expect(code(await call('PATCH', `/api/admin/coupons/${randomUUID()}`, COUPON, { headers: evil }))).toBe('CSRF_ORIGIN_MISMATCH');
    const s = await paymentStep();
    expect(code(await call('POST', `/api/checkout/sessions/${s.sid}/coupon`, { code: 'SAFE100' }, { at: null, headers: evil }))).toBe('CSRF_ORIGIN_MISMATCH');
  });

  it('S4 inputs: SQL-like, control bytes, prototype keys, extra fields, huge or negative numbers and wrong types are 400, never 500', async () => {
    const s = await paymentStep();
    const bad: unknown[] = [
      { code: "SAFE100'; DROP TABLE coupons;--" }, { code: 'SAFE\u0000100' }, { code: 'SAFE\u001b100' }, { code: 'A'.repeat(5000) }, { code: 12345678 },
      { code: ['SAFE100'] }, { code: 'SAFE100', extra: 1 }, {}, JSON.parse('{"code":"SAFE100","__proto__":{"admin":true}}'), '[]', 'null',
    ];
    for (const b of bad) {
      const r = await call('POST', `/api/checkout/sessions/${s.sid}/coupon`, b, { at: null });
      expect(r.statusCode, JSON.stringify(b)).toBeGreaterThanOrEqual(400);
      expect(r.statusCode, JSON.stringify(b)).toBeLessThan(500);
    }
    for (const over of [{ amount_paise: 1e308 }, { amount_paise: -100 }, { amount_paise: 100.5 }, { amount_paise: '10000' }, { min_subtotal_paise: -1 },
      { total_limit: 0 }, { per_phone_limit: 1e9 }, { starts_at: 'yesterday' }, { kind: 'FREE' }, { code: 'X; --' }, { enabled: 'yes' }, { created_by: randomUUID() }]) {
      const r = await call('POST', '/api/admin/coupons', { ...COUPON, code: 'OTHER100', ...over });
      expect(r.statusCode, JSON.stringify(over)).toBe(400);
    }
    expect((await h.q('SELECT count(*)::int AS n FROM coupons')).rows[0]).toEqual({ n: 1 }); // nothing slipped in
    expect((await call('POST', '/api/checkout/sessions/not-a-uuid/coupon', { code: 'SAFE100' }, { at: null })).statusCode).toBe(400);
    expect((await call('POST', `/api/checkout/sessions/${randomUUID()}/coupon`, { code: 'SAFE100' }, { at: null })).statusCode).toBe(404);
    expect((await call('PATCH', '/api/admin/coupons/../../admin/sql', COUPON)).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('S2 + money: A-31 answers no personal data; the price cannot be pushed from the browser', async () => {
    const s = await paymentStep();
    const r = await call('POST', `/api/checkout/sessions/${s.sid}/coupon`, { code: 'SAFE100' }, { at: null });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.body).not.toMatch(/\+91|Lakshmi|Prakasham|phone|address|customer/i);
    // #7 takes only menu_version and a code: a discount, a total or a pricing object from the browser is refused
    for (const extra of [{ discount_paise: 59_900 }, { total_paise: 100 }, { pricing: { total_paise: 100 } }]) {
      const p = await post(h, 'POST', `/api/checkout/sessions/${s.sid}/prepaid`, { menu_version: s.mv, coupon_code: 'SAFE100', ...extra }, { key: true });
      expect(p.statusCode, JSON.stringify(extra)).toBe(400);
    }
    expect(await h.q('SELECT 1 FROM payment_attempts WHERE checkout_session_id = $1', [s.sid])).toMatchObject({ rowCount: 0 });
  });

  it('S8 guessing codes is slow: A-31 allows 10 a minute from one address, then 429', async () => {
    const s = await paymentStep();
    const ip = '203.0.113.77';
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await call('POST', `/api/checkout/sessions/${s.sid}/coupon`, { code: `GUESS${1000 + i}` }, { at: null, ip })).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 422)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });
});
