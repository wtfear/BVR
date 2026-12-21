// Coupon codes (BD-159, BD-08.17; owner 2026-12-21) on live PG16: the Admin makes codes (A-32..A-34), the checkout
// checks one (A-31, nothing held), #7 freezes the discounted price and reserves the use with the coupon row locked
// (rank 2c), and the order copies the discount and code. A use counts while its session is live or its order stands;
// a Counter reject (full refund due) gives it back. Coupons are online only: #11 refuses a session priced with one.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AdminCouponListSchema, AdminCouponSchema, CouponCheckResponseSchema, ReceiptSchema } from '@bvr/contracts';
import { issueStatusToken } from '@bvr/fsm';
import { AuthHarness, COUNTER, type Res } from './support/authHarness.js';
import { LUNCH, NEAR, custSess, newPhone, post, runCmd } from './support/checkoutFlow.js';
import { jsonHeaders } from './support/app.js';

const h = new AuthHarness();
let admin = '';
let full = '';
let fullPrice = 0;
const IST = (s: string) => `${s}+05:30`;
const NOON = '2026-12-11T13:00:00';
const coupon = (over: Record<string, unknown> = {}) => ({
  code: 'FEAST100', kind: 'FLAT', amount_paise: 10000, percent_bps: null, max_discount_paise: null, min_subtotal_paise: 0,
  starts_at: IST('2026-12-01T00:00:00'), ends_at: IST('2027-01-01T00:00:00'), total_limit: null, per_phone_limit: 1, first_order_only: false, enabled: true, ...over,
});

beforeAll(async () => {
  h.clock = LUNCH;
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()');
  admin = (await h.adminSession()).at;
  const v = (await h.q<{ id: string; price_paise: number }>(`SELECT v.id, v.price_paise FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id
                                                             WHERE i.name = 'Chicken Dum Biryani' AND v.label = 'Full'`)).rows[0]!;
  [full, fullPrice] = [v.id, v.price_paise];
}, 90_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => { h.clock = LUNCH; await h.restart(); });

const adminCall = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown): Promise<Res> => h.t.app.inject({
  method, url, cookies: { ngr_staff_at: admin }, headers: { ...jsonHeaders, 'x-real-ip': h.ip() }, ...(body === undefined ? {} : { payload: body as object }) });
async function make(over: Record<string, unknown> = {}): Promise<string> {
  const r = await adminCall('POST', '/api/admin/coupons', coupon(over));
  expect(r.statusCode, r.body).toBe(201);
  return AdminCouponSchema.parse(r.json()).id;
}

interface Sess { sid: string; mv: number; phone: string }
/** #4 → #5 → #6: a session in PAYMENT_METHOD. */
async function toPayment(phone = newPhone(), qty = 1): Promise<Sess> {
  const sid = ((await post(h, 'POST', '/api/checkout/sessions', {})).json() as { session_id: string }).session_id;
  const c = await post(h, 'PATCH', `/api/checkout/sessions/${sid}/cart`, { items: [{ variant_id: full, qty }] });
  expect(c.statusCode, c.body).toBe(200);
  const d = await post(h, 'POST', `/api/checkout/sessions/${sid}/details`, {
    customer_name: 'Lakshmi Devi', phone, dpdp_consent: true, dpdp_consent_version: 'v1.0',
    address: { label: 'Home', house_no: '4-2', colony_or_street: 'Prakasham Bazar', landmark: 'SBI Main Branch', area_tag: 'Ramagiri', ...NEAR },
  });
  expect(d.statusCode, d.body).toBe(200);
  return { sid, mv: (c.json() as { menu_version: number }).menu_version, phone };
}
const check = (sid: string, code: string) => post(h, 'POST', `/api/checkout/sessions/${sid}/coupon`, { code });
const prepaid = (s: Sess, code?: string) => post(h, 'POST', `/api/checkout/sessions/${s.sid}/prepaid`, { menu_version: s.mv, ...(code === undefined ? {} : { coupon_code: code }) }, { key: true });
const reason = (r: Res) => (r.json() as { error: { code: string; details?: { reason?: string } } }).error;
async function capture(aid: string, total: number): Promise<string> {
  const cap = await runCmd(h, { machine: 'payment', id: aid, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', facts: { store: 'OPEN', stockValid: true, gstMode: 'INCLUSIVE' },
    data: { webhook: { amountPaise: total, cfPaymentId: `cfp_${aid.slice(-12)}`, utr: '512398765432', rail: 'UPI' } } });
  return cap.transitions.find((t) => t.machine === 'order' && t.from === null)!.id;
}

describe('coupon codes through checkout (BD-159)', () => {
  beforeEach(async () => { await h.q('DELETE FROM coupon_redemptions'); await h.q('UPDATE checkout_sessions SET coupon_id = NULL'); await h.q('UPDATE orders SET coupon_code = NULL'); await h.q('DELETE FROM coupons'); });

  it('A-31 shows the discounted price; #7 charges exactly that; the order keeps the discount and the code, and its GST adds up', async () => {
    await make();
    const s = await toPayment();
    const r = await check(s.sid, ' feast100 ');
    expect(r.statusCode, r.body).toBe(200);
    const preview = CouponCheckResponseSchema.parse(r.json());
    expect(preview).toMatchObject({ code: 'FEAST100', discount_paise: 10000 });
    expect(preview.pricing.subtotal_paise).toBe(fullPrice);
    expect(preview.pricing.discount_paise).toBe(10000);
    expect(await h.q('SELECT 1 FROM coupon_redemptions')).toMatchObject({ rowCount: 0 }); // a check holds nothing

    const p = await prepaid(s, 'feast100');
    expect(p.statusCode, p.body).toBe(201);
    const b = p.json() as { attempt_id: string; amount_paise: number };
    expect(b.amount_paise).toBe(preview.pricing.total_paise);
    const order = await capture(b.attempt_id, b.amount_paise);
    const o = (await h.q<{ discount_paise: number; coupon_code: string; subtotal_paise: number; total_paise: number; taxable_value_paise: number; cgst_paise: number; sgst_paise: number; round_off_paise: number }>(
      'SELECT discount_paise, coupon_code, subtotal_paise, total_paise, taxable_value_paise, cgst_paise, sgst_paise, round_off_paise FROM orders WHERE id = $1', [order])).rows[0]!;
    expect(o).toMatchObject({ discount_paise: 10000, coupon_code: 'FEAST100', subtotal_paise: fullPrice, total_paise: b.amount_paise });
    expect(o.taxable_value_paise + o.cgst_paise + o.sgst_paise + o.round_off_paise).toBe(o.total_paise);
    // #16: the bill shows the discount and the code, so food - discount + fees = total (Counter bill and print, BD-159 j)
    const t = issueStatusToken(h.t.app.commandDeps.exec.keys, order).token;
    const rc = await h.t.app.inject({ method: 'GET', url: `/api/orders/${order}/receipt?t=${encodeURIComponent(t)}`, headers: { 'x-real-ip': h.ip() } });
    expect(rc.statusCode, rc.body).toBe(200);
    const bill = ReceiptSchema.parse(rc.json());
    expect(bill).toMatchObject({ discount_paise: 10000, coupon_code: 'FEAST100' });
    expect(bill.subtotal_paise - bill.discount_paise! + bill.packaging_fee_paise + bill.delivery_fee_paise).toBe(bill.total_paise - bill.round_off_paise);
    const list = AdminCouponListSchema.parse((await adminCall('GET', '/api/admin/coupons')).json());
    expect(list.coupons[0]).toMatchObject({ code: 'FEAST100', used_count: 1 });
  });

  it('says why a code cannot be used: unknown, switched off, not started, ended, below the minimum (with the shortfall), details first', async () => {
    const s = await toPayment();
    expect(reason(await check(s.sid, 'NOPE1234'))).toMatchObject({ code: 'COUPON_NOT_VALID', details: { reason: 'NOT_FOUND' } });
    expect(reason(await check(s.sid, 'no way'))).toMatchObject({ code: 'VALIDATION_ERROR' }); // not a code at all: 400, the field is named
    const id = await make({ enabled: false });
    expect(reason(await check(s.sid, 'FEAST100')).details?.reason).toBe('NOT_FOUND');
    await adminCall('PATCH', `/api/admin/coupons/${id}`, coupon({ starts_at: IST('2026-12-12T00:00:00') }));
    expect(reason(await check(s.sid, 'FEAST100')).details?.reason).toBe('NOT_STARTED');
    await adminCall('PATCH', `/api/admin/coupons/${id}`, coupon({ starts_at: IST('2026-12-01T00:00:00'), ends_at: IST(NOON) }));
    expect(reason(await check(s.sid, 'FEAST100')).details?.reason).toBe('ENDED'); // the end is exclusive: 13:00 IST is LUNCH
    await adminCall('PATCH', `/api/admin/coupons/${id}`, coupon({ min_subtotal_paise: fullPrice + 5000 }));
    expect(reason(await check(s.sid, 'FEAST100'))).toMatchObject({ details: { reason: 'BELOW_MINIMUM', minimum_paise: fullPrice + 5000, shortfall_paise: 5000 } });
    const p = await prepaid(s, 'FEAST100'); // #7 refuses the same way and nothing is charged or held
    expect(p.statusCode).toBe(422);
    expect(await h.q('SELECT 1 FROM payment_attempts WHERE checkout_session_id = $1', [s.sid])).toMatchObject({ rowCount: 0 });

    const early = ((await post(h, 'POST', '/api/checkout/sessions', {})).json() as { session_id: string }).session_id;
    expect(reason(await check(early, 'FEAST100')).details?.reason).toBe('DETAILS_FIRST');
  });

  it('one use per phone; a Counter reject (full refund due) gives the use back', async () => {
    await make();
    const phone = newPhone();
    const a = await toPayment(phone);
    const pa = await prepaid(a, 'FEAST100');
    expect(pa.statusCode, pa.body).toBe(201);
    const pb = pa.json() as { attempt_id: string; amount_paise: number };
    const order = await capture(pb.attempt_id, pb.amount_paise);

    const b = await toPayment(phone);
    expect(reason(await check(b.sid, 'FEAST100')).details?.reason).toBe('ALREADY_USED');
    expect(reason(await prepaid(b, 'FEAST100')).details?.reason).toBe('ALREADY_USED');
    expect((await check((await toPayment()).sid, 'FEAST100')).statusCode).toBe(200); // another phone still may

    await runCmd(h, { machine: 'order', id: order, event: 'COUNTER_REJECT', actor: 'COUNTER', actorId: (await h.staffRow(COUNTER)).id, facts: { reason: 'Closed' } });
    expect((await check(b.sid, 'FEAST100')).statusCode).toBe(200);
  });

  it('first-order-only codes refuse a phone with a delivered order', async () => {
    await make({ code: 'WELCOME50', amount_paise: 5000, first_order_only: true });
    const s = await toPayment();
    expect((await check(s.sid, 'WELCOME50')).statusCode).toBe(200);
    await h.q('UPDATE customers SET delivered_orders_count = 1 WHERE phone_e164 = $1', [s.phone]);
    expect(reason(await check(s.sid, 'WELCOME50')).details?.reason).toBe('FIRST_ORDER_ONLY');
  });

  // Mutation pass 2026-12-21 (Stryker pg16): the locked #7 path, exact edges, limits above one, and the payment retry.
  it('#7 with an unknown code: NOT_FOUND, no payment attempt, nothing reserved', async () => {
    const s = await toPayment();
    expect(reason(await prepaid(s, 'NOPE1234'))).toMatchObject({ code: 'COUPON_NOT_VALID', details: { reason: 'NOT_FOUND' } });
    expect(await h.q('SELECT 1 FROM payment_attempts WHERE checkout_session_id = $1', [s.sid])).toMatchObject({ rowCount: 0 });
    expect(await h.q('SELECT 1 FROM coupon_redemptions')).toMatchObject({ rowCount: 0 });
  });

  it('a code works from its start time exactly, and not one millisecond before', async () => {
    await make({ starts_at: IST(NOON) }); // LUNCH is 13:00 IST
    const s = await toPayment();
    expect((await check(s.sid, 'FEAST100')).statusCode).toBe(200);
    h.clock = LUNCH - 1;
    expect(reason(await check(s.sid, 'FEAST100')).details?.reason).toBe('NOT_STARTED');
    h.clock = LUNCH;
    const p = await prepaid(s, 'FEAST100');
    expect(p.statusCode, p.body).toBe(201);
  });

  it('an ordinary code still works for a returning customer (only first-order codes look at past orders)', async () => {
    await make();
    const s = await toPayment();
    await h.q('UPDATE customers SET delivered_orders_count = 5 WHERE phone_e164 = $1', [s.phone]);
    expect((await check(s.sid, 'FEAST100')).statusCode).toBe(200);
    expect((await prepaid(s, 'FEAST100')).statusCode).toBe(201);
  });

  it('two uses per phone: the second is allowed, the third is ALREADY_USED', async () => {
    await make({ per_phone_limit: 2 });
    const phone = newPhone();
    for (let i = 0; i < 2; i++) { const s = await toPayment(phone); const p = await prepaid(s, 'FEAST100'); expect(p.statusCode, p.body).toBe(201); }
    const third = await toPayment(phone);
    expect(reason(await prepaid(third, 'FEAST100'))).toMatchObject({ details: { reason: 'ALREADY_USED' } });
  });

  it('a failed payment retried (#8) is charged the same discounted price and keeps one reserved use', async () => {
    await make();
    const s = await toPayment();
    const first = (await prepaid(s, 'FEAST100')).json() as { attempt_id: string; amount_paise: number };
    expect(first.amount_paise).toBe(fullPrice - 10000 + (await h.q<{ d: number }>('SELECT delivery_fee_paise + packaging_fee_paise AS d FROM checkout_sessions WHERE id = $1', [s.sid])).rows[0]!.d);
    await runCmd(h, { machine: 'payment', id: first.attempt_id, event: 'PAYMENT_FAILED_WEBHOOK', actor: 'CASHFREE', data: { webhook: { amountPaise: first.amount_paise, failureReason: 'UPI timeout' } } });
    const r = await post(h, 'POST', `/api/checkout/sessions/${s.sid}/prepaid/retry`, { menu_version: s.mv }, { key: true });
    expect(r.statusCode, r.body).toBe(201);
    expect((r.json() as { attempt_no: number }).attempt_no).toBe(2);
    const a = await h.q<{ amount_paise: number }>('SELECT amount_paise FROM payment_attempts WHERE checkout_session_id = $1 ORDER BY created_at', [s.sid]);
    expect(a.rows).toEqual([{ amount_paise: first.amount_paise }, { amount_paise: first.amount_paise }]);
    expect((await h.q('SELECT discount_paise FROM coupon_redemptions')).rows).toEqual([{ discount_paise: 10000 }]);
  });

  it('race: six phones pay at once for the last use: exactly one gets it, the rest are told USED_UP and charged nothing', async () => {
    await make({ total_limit: 1 });
    const sessions = await Promise.all(Array.from({ length: 6 }, () => toPayment()));
    const res = await Promise.all(sessions.map((s) => prepaid(s, 'FEAST100')));
    expect(res.filter((r) => r.statusCode === 201)).toHaveLength(1);
    for (const r of res.filter((x) => x.statusCode !== 201)) expect(reason(r)).toMatchObject({ code: 'COUPON_NOT_VALID', details: { reason: 'USED_UP' } });
    expect(await h.q('SELECT 1 FROM coupon_redemptions')).toMatchObject({ rowCount: 1 });
    expect((await h.q('SELECT 1 FROM payment_attempts WHERE checkout_session_id = ANY($1::uuid[])', [sessions.map((s) => s.sid)])).rowCount).toBe(1);
  });

  it('an expired, unpaid session no longer holds the use', async () => {
    await make({ total_limit: 1 });
    const a = await toPayment();
    expect((await prepaid(a, 'FEAST100')).statusCode).toBe(201);
    const b = await toPayment();
    expect(reason(await check(b.sid, 'FEAST100')).details?.reason).toBe('USED_UP');
    await h.q(`UPDATE checkout_sessions SET expires_at = now() - interval '1 second' WHERE id = $1`, [a.sid]);
    expect((await check(b.sid, 'FEAST100')).statusCode).toBe(200);
  });

  it('coupons are online only: switching a coupon order to cash (#11) is refused and nothing changes', async () => {
    await make();
    const s = await toPayment();
    expect((await prepaid(s, 'FEAST100')).statusCode).toBe(201);
    const token = await custSess(h, s.phone);
    const r = await post(h, 'POST', `/api/checkout/sessions/${s.sid}/switch-cod`, { menu_version: s.mv }, { key: true, cookies: { ngr_cust_sess: token } });
    expect(reason(r)).toMatchObject({ code: 'COUPON_NOT_VALID', details: { reason: 'ONLINE_ONLY' } });
    expect((await h.q<{ status: string }>('SELECT status FROM checkout_sessions WHERE id = $1', [s.sid])).rows[0]!.status).toBe('AWAITING_PAYMENT');
  });

  it('A-33/A-34: Admin only; a code is taken once; the code itself cannot change', async () => {
    const anon = await h.t.app.inject({ method: 'GET', url: '/api/admin/coupons', headers: { 'x-real-ip': h.ip() } });
    expect(anon.statusCode).toBe(401);
    const id = await make();
    const dup = await adminCall('POST', '/api/admin/coupons', coupon());
    expect(dup.statusCode).toBe(400);
    expect(reason(dup).details).toEqual({ fields: ['code'], reason: 'CODE_TAKEN' });
    expect((await adminCall('PATCH', `/api/admin/coupons/${id}`, coupon({ code: 'OTHER100' }))).statusCode).toBe(404);
    expect((await adminCall('PATCH', `/api/admin/coupons/${randomUUID()}`, coupon())).statusCode).toBe(404);
    const off = await adminCall('PATCH', `/api/admin/coupons/${id}`, coupon({ enabled: false }));
    expect(AdminCouponSchema.parse(off.json())).toMatchObject({ code: 'FEAST100', enabled: false, used_count: 0 });
  });
});
