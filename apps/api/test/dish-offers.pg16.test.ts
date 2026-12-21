// Dish offers phase 1 (BD-160, BD-08.18; owner 2026-12-21) on live PG16: the Admin sets a price cut on a dish
// (A-35..A-37), the menu shows the online price, the cart and details show the online total next to the cash one,
// #7 works the cuts out again and freezes them (and on each line), the order and bill carry one "Dish offers" line.
// Cash never gets the cut (#11 refuses), and a chosen-dishes code takes money off each of its plates after the cut.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  AdminCouponSchema, AdminDishOfferListSchema, AdminDishOfferSchema, CheckoutSummarySchema, CouponCheckResponseSchema, DetailsResponseSchema, MenuResponseSchema, ReceiptSchema,
} from '@bvr/contracts';
import { issueStatusToken } from '@bvr/fsm';
import { AuthHarness, COUNTER, type Res } from './support/authHarness.js';
import { LUNCH, NEAR, custSess, newPhone, post, runCmd } from './support/checkoutFlow.js';
import { jsonHeaders } from './support/app.js';

const h = new AuthHarness();
let admin = '';
let counter = '';
let biryani = '';  // menu item id
let full = '';     // its Full plate
let fullPrice = 0;
let half = '';     // its other plate (any portion that is not Full)
let other = '';    // a plate of another dish
let otherPrice = 0;
const IST = (s: string) => `${s}+05:30`;
const offer = (over: Record<string, unknown> = {}) => ({
  menu_item_id: biryani, variant_id: null, kind: 'FLAT', amount_paise: 5000, percent_bps: null, max_plates: null,
  starts_at: IST('2026-12-01T00:00:00'), ends_at: IST('2027-01-01T00:00:00'), enabled: true, ...over,
});
const coupon = (over: Record<string, unknown> = {}) => ({
  code: 'DISH30', kind: 'FLAT', amount_paise: 3000, percent_bps: null, max_discount_paise: null, min_subtotal_paise: 0,
  starts_at: IST('2026-12-01T00:00:00'), ends_at: IST('2027-01-01T00:00:00'), total_limit: null, per_phone_limit: 5, first_order_only: false, enabled: true, ...over,
});

beforeAll(async () => {
  h.clock = LUNCH;
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()');
  counter = (await h.deviceSession(COUNTER)).at;
  admin = (await h.adminSession()).at;
  const b = (await h.q<{ item: string; id: string; price_paise: number }>(`SELECT i.id AS item, v.id, v.price_paise FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id
                                                                          WHERE i.name = 'Chicken Dum Biryani' AND v.label = 'Full'`)).rows[0]!;
  [biryani, full, fullPrice] = [b.item, b.id, b.price_paise];
  half = (await h.q<{ id: string }>(`SELECT id FROM menu_item_variants WHERE menu_item_id = $1 AND id <> $2 AND is_available AND archived_at IS NULL ORDER BY price_paise LIMIT 1`, [biryani, full])).rows[0]!.id;
  const o = (await h.q<{ id: string; price_paise: number }>(`
    SELECT v.id, v.price_paise FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id JOIN menu_categories c ON c.id = i.category_id
     WHERE i.id <> $1 AND v.is_available AND v.archived_at IS NULL AND i.is_available AND i.archived_at IS NULL AND c.is_available AND c.archived_at IS NULL
     ORDER BY v.price_paise DESC LIMIT 1`, [biryani])).rows[0]!;
  [other, otherPrice] = [o.id, o.price_paise];
}, 120_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => {
  h.clock = LUNCH;
  await h.restart();
  await h.q('DELETE FROM coupon_redemptions'); await h.q('UPDATE checkout_sessions SET coupon_id = NULL'); await h.q('DELETE FROM coupon_dishes'); await h.q('DELETE FROM coupons');
  await h.q('DELETE FROM dish_offers');
});

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown, at: string | null = admin): Promise<Res> => h.t.app.inject({
  method, url, ...(at ? { cookies: { ngr_staff_at: at } } : {}), headers: { ...jsonHeaders, 'x-real-ip': h.ip() }, ...(body === undefined ? {} : { payload: body as object }) });
async function makeOffer(over: Record<string, unknown> = {}): Promise<string> {
  const r = await call('POST', '/api/admin/dish-offers', offer(over));
  expect(r.statusCode, r.body).toBe(201);
  return AdminDishOfferSchema.parse(r.json()).id;
}
const err = (r: Res) => (r.json() as { error: { code: string; details?: Record<string, unknown> } }).error;

interface Sess { sid: string; mv: number; phone: string; cart: ReturnType<typeof CheckoutSummarySchema.parse>; details: ReturnType<typeof DetailsResponseSchema.parse> }
async function toPayment(items: Array<{ variant_id: string; qty: number }> = [{ variant_id: full, qty: 1 }], phone = newPhone()): Promise<Sess> {
  const sid = ((await post(h, 'POST', '/api/checkout/sessions', {})).json() as { session_id: string }).session_id;
  const c = await post(h, 'PATCH', `/api/checkout/sessions/${sid}/cart`, { items });
  expect(c.statusCode, c.body).toBe(200);
  const d = await post(h, 'POST', `/api/checkout/sessions/${sid}/details`, {
    customer_name: 'Lakshmi Devi', phone, dpdp_consent: true, dpdp_consent_version: 'v1.0',
    address: { label: 'Home', house_no: '4-2', colony_or_street: 'Prakasham Bazar', landmark: 'SBI Main Branch', area_tag: 'Ramagiri', ...NEAR },
  });
  expect(d.statusCode, d.body).toBe(200);
  const cart = CheckoutSummarySchema.parse(c.json());
  return { sid, mv: cart.menu_version, phone, cart, details: DetailsResponseSchema.parse(d.json()) };
}
const prepaid = (s: Sess, code?: string) => post(h, 'POST', `/api/checkout/sessions/${s.sid}/prepaid`, { menu_version: s.mv, ...(code === undefined ? {} : { coupon_code: code }) }, { key: true });
async function capture(aid: string, total: number): Promise<string> {
  const cap = await runCmd(h, { machine: 'payment', id: aid, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', facts: { store: 'OPEN', stockValid: true, gstMode: 'INCLUSIVE' },
    data: { webhook: { amountPaise: total, cfPaymentId: `cfp_${aid.slice(-12)}`, utr: '512398765432', rail: 'UPI' } } });
  return cap.transitions.find((t) => t.machine === 'order' && t.from === null)!.id;
}
const fees = async (sid: string) => (await h.q<{ d: number }>('SELECT delivery_fee_paise + packaging_fee_paise AS d FROM checkout_sessions WHERE id = $1', [sid])).rows[0]!.d;

describe('dish price cuts through checkout (BD-160)', () => {
  it('menu shows the online price; cart and details show both totals; #7 charges the cut; order, lines and bill carry it and GST adds up', async () => {
    const id = await makeOffer();
    const menu = MenuResponseSchema.parse((await h.t.app.inject({ method: 'GET', url: '/api/menu', headers: { 'x-real-ip': h.ip() } })).json());
    const plates = menu.categories.flatMap((c) => c.items).flatMap((i) => i.variants);
    expect(plates.find((v) => v.id === full)!.offer).toEqual({ price_after_paise: fullPrice - 5000, ends_at: '2026-12-31T18:30:00.000Z' });
    expect(plates.find((v) => v.id === other)!.offer).toBeUndefined();

    const s = await toPayment([{ variant_id: full, qty: 2 }]);
    expect(s.cart.pricing.offer_discount_paise ?? 0).toBe(0); // the cash price is the menu price
    expect(s.cart.online_pricing).toMatchObject({ subtotal_paise: 2 * fullPrice, offer_discount_paise: 10000 });
    expect(s.cart.online_pricing!.total_paise).toBe(s.cart.pricing.total_paise - 10000);
    expect(s.details.online_pricing!.total_paise).toBe(s.details.pricing.total_paise - 10000);

    const p = await prepaid(s);
    expect(p.statusCode, p.body).toBe(201);
    const b = p.json() as { attempt_id: string; amount_paise: number };
    expect(b.amount_paise).toBe(2 * fullPrice - 10000 + (await fees(s.sid)));
    const order = await capture(b.attempt_id, b.amount_paise);
    const o = (await h.q<{ offer_discount_paise: number; discount_paise: number; total_paise: number; taxable_value_paise: number; cgst_paise: number; sgst_paise: number; round_off_paise: number; items: Array<Record<string, unknown>> }>(
      'SELECT offer_discount_paise, discount_paise, total_paise, taxable_value_paise, cgst_paise, sgst_paise, round_off_paise, items_snapshot_json AS items FROM orders WHERE id = $1', [order])).rows[0]!;
    expect(o).toMatchObject({ offer_discount_paise: 10000, discount_paise: 0, total_paise: b.amount_paise });
    expect(o.taxable_value_paise + o.cgst_paise + o.sgst_paise + o.round_off_paise).toBe(o.total_paise);
    expect(o.items[0]).toMatchObject({ variant_id: full, qty: 2, unit_price_paise: fullPrice, offer_id: id, offer_cut_paise: 10000 });

    const t = issueStatusToken(h.t.app.commandDeps.exec.keys, order).token;
    const bill = ReceiptSchema.parse((await h.t.app.inject({ method: 'GET', url: `/api/orders/${order}/receipt?t=${encodeURIComponent(t)}`, headers: { 'x-real-ip': h.ip() } })).json());
    expect(bill.offer_discount_paise).toBe(10000);
    expect(bill.subtotal_paise - bill.offer_discount_paise! + bill.packaging_fee_paise + bill.delivery_fee_paise).toBe(bill.total_paise - bill.round_off_paise);
    expect(AdminDishOfferListSchema.parse((await call('GET', '/api/admin/dish-offers')).json()).offers[0]).toMatchObject({ id, used_count: 1, dish_name: 'Chicken Dum Biryani' });
  });

  it('"at most N plates": 3 plates with a 2-plate offer cut 2; % rounds half up per plate; a portion offer leaves other portions alone', async () => {
    await makeOffer({ max_plates: 2 });
    expect((await toPayment([{ variant_id: full, qty: 3 }])).cart.online_pricing!.offer_discount_paise).toBe(10000);
    await h.q('DELETE FROM dish_offers');
    await makeOffer({ kind: 'PERCENT', amount_paise: null, percent_bps: 1250, variant_id: full });
    const s = await toPayment([{ variant_id: full, qty: 1 }, { variant_id: half, qty: 1 }]);
    expect(s.cart.online_pricing!.offer_discount_paise).toBe(Math.floor((fullPrice * 1250 + 5000) / 10000));
  });

  it('no live offer, no online price: switched off, not started, ended (end is exclusive)', async () => {
    const id = await makeOffer({ enabled: false });
    expect((await toPayment()).cart.online_pricing).toBeUndefined();
    await call('PATCH', `/api/admin/dish-offers/${id}`, offer({ starts_at: IST('2026-12-11T13:00:00.001') }));
    expect((await toPayment()).cart.online_pricing).toBeUndefined();
    await call('PATCH', `/api/admin/dish-offers/${id}`, offer({ ends_at: IST('2026-12-11T13:00:00') })); // LUNCH is 13:00 IST
    expect((await toPayment()).cart.online_pricing).toBeUndefined();
    await call('PATCH', `/api/admin/dish-offers/${id}`, offer());
    expect((await toPayment()).cart.online_pricing?.offer_discount_paise).toBe(5000);
  });

  it('an offer that ends between the price shown and Pay: #7 charges what is live then (no cut), and the order records none', async () => {
    const id = await makeOffer();
    const s = await toPayment();
    expect(s.details.online_pricing!.offer_discount_paise).toBe(5000);
    await call('PATCH', `/api/admin/dish-offers/${id}`, offer({ enabled: false }));
    const p = await prepaid(s);
    expect(p.statusCode, p.body).toBe(201);
    expect((p.json() as { amount_paise: number }).amount_paise).toBe(s.details.pricing.total_paise);
    expect((await h.q('SELECT offer_discount_paise, cart_snapshot_json->0 ? \'offer_id\' AS tagged FROM checkout_sessions WHERE id = $1', [s.sid])).rows[0]).toEqual({ offer_discount_paise: 0, tagged: false });
  });

  it('online only: a session paid with a cut cannot switch to cash (#11), and nothing changes', async () => {
    await makeOffer();
    const s = await toPayment();
    expect((await prepaid(s)).statusCode).toBe(201);
    const token = await custSess(h, s.phone);
    const r = await post(h, 'POST', `/api/checkout/sessions/${s.sid}/switch-cod`, { menu_version: s.mv }, { key: true, cookies: { ngr_cust_sess: token } });
    expect(err(r)).toMatchObject({ code: 'COUPON_NOT_VALID', details: { reason: 'ONLINE_ONLY' } });
    expect((await h.q<{ status: string; offer_discount_paise: number }>('SELECT status, offer_discount_paise FROM checkout_sessions WHERE id = $1', [s.sid])).rows[0])
      .toEqual({ status: 'AWAITING_PAYMENT', offer_discount_paise: 5000 });
  });

  it('cut + all-food code: the code works on the food after the cut; the bill reads food - offers - code + fees = total', async () => {
    await makeOffer();
    expect((await call('POST', '/api/admin/coupons', coupon({ kind: 'PERCENT', amount_paise: null, percent_bps: 1000 }))).statusCode).toBe(201);
    const s = await toPayment();
    const r = await post(h, 'POST', `/api/checkout/sessions/${s.sid}/coupon`, { code: 'DISH30' });
    expect(r.statusCode, r.body).toBe(200);
    const preview = CouponCheckResponseSchema.parse(r.json());
    const tenth = Math.floor(((fullPrice - 5000) * 1000 + 5000) / 10000);
    expect(preview).toMatchObject({ discount_paise: tenth, pricing: { offer_discount_paise: 5000, discount_paise: tenth } });
    const p = await prepaid(s, 'DISH30');
    expect(p.statusCode, p.body).toBe(201);
    expect((p.json() as { amount_paise: number }).amount_paise).toBe(preview.pricing.total_paise);
  });

  it('chosen-dishes code: money off each plate of its dish only (after the cut), capped per order; NOT_FOR_THESE_DISHES without one', async () => {
    const made = await call('POST', '/api/admin/coupons', coupon({ applies_to: 'DISHES', dishes: [{ menu_item_id: biryani, variant_id: full }], max_discount_paise: 5000 }));
    expect(made.statusCode, made.body).toBe(201);
    expect(AdminCouponSchema.parse(made.json())).toMatchObject({ applies_to: 'DISHES', dishes: [{ menu_item_id: biryani, variant_id: full }] });

    const none = await toPayment([{ variant_id: other, qty: Math.ceil(20000 / otherPrice) }]);
    expect(err(await post(h, 'POST', `/api/checkout/sessions/${none.sid}/coupon`, { code: 'DISH30' }))).toMatchObject({ code: 'COUPON_NOT_VALID',
      details: { reason: 'NOT_FOR_THESE_DISHES', dishes: [{ name: 'Chicken Dum Biryani', portion: 'Full' }] } });
    expect(err(await prepaid(none, 'DISH30')).details?.reason).toBe('NOT_FOR_THESE_DISHES');

    const s = await toPayment([{ variant_id: full, qty: 3 }, { variant_id: other, qty: 1 }]); // ₹30 × 3 plates = ₹90, capped at ₹50
    const r = CouponCheckResponseSchema.parse((await post(h, 'POST', `/api/checkout/sessions/${s.sid}/coupon`, { code: 'DISH30' })).json());
    expect(r.discount_paise).toBe(5000);
    expect(r.pricing.subtotal_paise).toBe(3 * fullPrice + otherPrice);
  });

  it('a failed payment retried (#8) is charged the same price with the cut, even if the offer ended meanwhile', async () => {
    const id = await makeOffer();
    const s = await toPayment();
    const first = (await prepaid(s)).json() as { attempt_id: string; amount_paise: number };
    expect(first.amount_paise).toBe(s.details.online_pricing!.total_paise);
    await runCmd(h, { machine: 'payment', id: first.attempt_id, event: 'PAYMENT_FAILED_WEBHOOK', actor: 'CASHFREE', data: { webhook: { amountPaise: first.amount_paise, failureReason: 'UPI timeout' } } });
    await call('PATCH', `/api/admin/dish-offers/${id}`, offer({ enabled: false })); // BD-160 g: the frozen price wins
    const r = await post(h, 'POST', `/api/checkout/sessions/${s.sid}/prepaid/retry`, { menu_version: s.mv }, { key: true });
    expect(r.statusCode, r.body).toBe(201);
    const a = await h.q<{ amount_paise: number }>('SELECT amount_paise FROM payment_attempts WHERE checkout_session_id = $1 ORDER BY created_at', [s.sid]);
    expect(a.rows).toEqual([{ amount_paise: first.amount_paise }, { amount_paise: first.amount_paise }]);
  });

  it('race: five phones pay at once for the last use of a chosen-dishes code: one gets it, the rest are told USED_UP and charged nothing', async () => {
    expect((await call('POST', '/api/admin/coupons', coupon({ applies_to: 'DISHES', dishes: [{ menu_item_id: biryani, variant_id: null }], total_limit: 1 }))).statusCode).toBe(201);
    await makeOffer();
    const sessions = await Promise.all(Array.from({ length: 5 }, () => toPayment()));
    const res = await Promise.all(sessions.map((x) => prepaid(x, 'DISH30')));
    const won = res.filter((r) => r.statusCode === 201);
    expect(won).toHaveLength(1);
    for (const r of res.filter((x) => x.statusCode !== 201)) expect(err(r)).toMatchObject({ code: 'COUPON_NOT_VALID', details: { reason: 'USED_UP' } });
    expect((won[0]!.json() as { amount_paise: number }).amount_paise).toBe(sessions[0]!.details.online_pricing!.total_paise - 3000); // cut, then ₹30 off the one plate
    expect((await h.q('SELECT 1 FROM payment_attempts WHERE checkout_session_id = ANY($1::uuid[])', [sessions.map((x) => x.sid)])).rowCount).toBe(1);
  });

  it('Admin: a dish or portion that does not exist, or a portion of another dish, is refused by name; never deleted, switched off', async () => {
    for (const bad of [{ menu_item_id: randomUUID() }, { variant_id: randomUUID() }, { variant_id: other }]) {
      const r = await call('POST', '/api/admin/dish-offers', offer(bad));
      expect(r.statusCode, JSON.stringify(bad)).toBe(400);
      expect(err(r).details).toEqual({ fields: ['menu_item_id'], reason: 'UNKNOWN_DISH' });
    }
    const c = await call('POST', '/api/admin/coupons', coupon({ applies_to: 'DISHES', dishes: [{ menu_item_id: biryani, variant_id: other }] }));
    expect(err(c).details).toEqual({ fields: ['dishes'], reason: 'UNKNOWN_DISH' });
    expect((await h.q('SELECT count(*)::int AS n FROM coupons')).rows[0]).toEqual({ n: 0 }); // the refused code left nothing behind
    expect((await call('PATCH', `/api/admin/dish-offers/${randomUUID()}`, offer())).statusCode).toBe(404);
    const id = await makeOffer();
    expect(AdminDishOfferSchema.parse((await call('PATCH', `/api/admin/dish-offers/${id}`, offer({ enabled: false }))).json())).toMatchObject({ id, enabled: false, used_count: 0 });
  });

  it('S3 + S4: another origin is refused before the body is read; hostile bodies are 400, never 500, and nothing slips in', async () => {
    const evil = { ...jsonHeaders, 'x-real-ip': h.ip(), origin: 'https://evil.example' };
    for (const [method, url] of [['POST', '/api/admin/dish-offers'], ['PATCH', `/api/admin/dish-offers/${randomUUID()}`]] as const) {
      const r = await h.t.app.inject({ method, url, cookies: { ngr_staff_at: admin }, headers: evil, payload: offer() });
      expect(err(r).code, url).toBe('CSRF_ORIGIN_MISMATCH');
    }
    for (const over of [{ amount_paise: 1e308 }, { amount_paise: -100 }, { amount_paise: 100.5 }, { amount_paise: '5000' }, { percent_bps: 9500, kind: 'PERCENT', amount_paise: null },
      { max_plates: 0 }, { max_plates: 1.5 }, { menu_item_id: "x'; DROP TABLE dish_offers;--" }, { variant_id: 'not-a-uuid' }, { kind: 'FREE' }, { starts_at: 'yesterday' },
      { enabled: 'yes' }, { created_by: randomUUID() }, JSON.parse('{"__proto__":{"admin":true}}')]) {
      const r = await call('POST', '/api/admin/dish-offers', { ...offer(), ...over });
      expect(r.statusCode, JSON.stringify(over)).toBe(400);
    }
    for (const dishes of [[{ menu_item_id: biryani }], [{ menu_item_id: biryani, variant_id: null, extra: 1 }], 'all', [null]]) {
      const r = await call('POST', '/api/admin/coupons', coupon({ applies_to: 'DISHES', dishes }));
      expect(r.statusCode, JSON.stringify(dishes)).toBe(400);
    }
    expect((await h.q('SELECT (SELECT count(*) FROM dish_offers)::int AS o, (SELECT count(*) FROM coupons)::int AS c')).rows[0]).toEqual({ o: 0, c: 0 });
    expect((await call('PATCH', '/api/admin/dish-offers/not-a-uuid', offer())).statusCode).toBe(400);
  });

  it('RBAC: no cookie 401; a Counter terminal 403 on every dish-offer route', async () => {
    for (const [m, url, body] of [['GET', '/api/admin/dish-offers'], ['POST', '/api/admin/dish-offers', offer()], ['PATCH', `/api/admin/dish-offers/${randomUUID()}`, offer()]] as const) {
      expect((await call(m, url, body, null)).statusCode, `${m} ${url}`).toBe(401);
      expect(err(await call(m, url, body, counter)).code, `${m} ${url}`).toBe('FORBIDDEN_ROLE');
    }
  });
});
