// Customer order tracking on live PG16 (Slice 2.8a, BD-70): #13 public status, #14 delivery PIN, #16 receipt,
// #17 rating. API:L152-L156; G2; RT-19b/c; C1 §5 L532-L552 (Decision 2B, Patch #3); C2:L578; NFR §6.3; PRD §5.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { open, verifyCode } from '@bvr/fsm';
import { PublicStatusResponseSchema, ReceiptSchema } from '@bvr/contracts';
import { AuthHarness, ADMIN, COUNTER, KOT, RIDER, code } from './support/authHarness.js';
import { LUNCH, custSess as custSessFor, dispatch, nextIp, placedOrder, post, runCmd, type Placed } from './support/checkoutFlow.js';

const h = new AuthHarness();
const keys = () => h.t.app.commandDeps.exec.keys;
const staffId = async (ph: string) => (await h.q<{ id: string }>('SELECT id FROM staff_users WHERE phone_e164 = $1', [ph])).rows[0]!.id;
const get = (url: string, o: { cookies?: Record<string, string> } = {}) =>
  h.t.app.inject({ method: 'GET', url, headers: { 'x-real-ip': nextIp() }, ...(o.cookies ? { cookies: o.cookies } : {}) });
const status = (p: Placed, t: string | null = p.token) => get(`/api/orders/${p.order}/public-status${t === null ? '' : `?t=${encodeURIComponent(t)}`}`);
const pin = (order: string, cookies: Record<string, string>, t?: string) => get(`/api/orders/${order}/pin${t ? `?t=${t}` : ''}`, { cookies });
const receipt = (order: string, t: string | null, cookies?: Record<string, string>) =>
  get(`/api/orders/${order}/receipt${t ? `?t=${encodeURIComponent(t)}` : ''}`, cookies ? { cookies } : {});
const rate = (order: string, t: string, body: unknown) => post(h, 'POST', `/api/orders/${order}/rating?t=${encodeURIComponent(t)}`, body);
const currentPin = async (aid: string) => {
  const r = (await h.q<{ c: string; exp: Date }>('SELECT otp_ciphertext AS c, otp_expires_at AS exp FROM delivery_assignments WHERE id = $1', [aid])).rows[0]!;
  return { pin: open(keys(), { enc: r.c }, 'bvr:assignment_pin'), exp: r.exp };
};
const custSess = (phone: string, o: { revoked?: boolean } = {}) => custSessFor(h, phone, o);
const PII = (p: Placed) => [p.phone, p.phone.slice(3), 'Lakshmi', 'Prakasham', 'SBI Main Branch', '4-2'];
const noPii = (raw: string, p: Placed) => { for (const s of PII(p)) expect(raw, s).not.toContain(s); };

/** Prepaid order → dispatched → handover → delivered with the real PIN. */
async function delivered(): Promise<Placed & { aid: string }> {
  const p = await placedOrder(h);
  const aid = await dispatch(h, p.order, RIDER, COUNTER);
  const rider = await staffId(RIDER);
  await runCmd(h, { machine: 'assignment', id: aid, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: rider });
  const r = await runCmd(h, { machine: 'assignment', id: aid, event: 'SUBMIT_OTP', actor: 'DELIVERY_BOY', actorId: rider, data: { pin: (await currentPin(aid)).pin } });
  expect(r.transitions.map((t) => `${t.machine}:${t.to}`)).toEqual(['assignment:COMPLETED', 'order:DELIVERED']);
  return { ...p, aid };
}

beforeAll(async () => {
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()'); // past the first-login PIN change
  h.clock = LUNCH;
  await h.restart();
}, 120_000);
afterAll(async () => { await h.teardown(); });

describe('#13 public status (?t=, zero PII, zero PIN: G2, RT-19c)', () => {
  it('a placed order: ORDER_RECEIVED, the frozen figures, nothing personal', async () => {
    const p = await placedOrder(h);
    const r = await status(p);
    expect(r.statusCode).toBe(200);
    const b = PublicStatusResponseSchema.parse(r.json());
    expect(b).toMatchObject({ status: 'ORDER_RECEIVED', public_stage: 'ORDER_RECEIVED', kitchen_mode_snapshot: 'PRINTER_KOT', payment_mode: 'PREPAID',
      items_count: 1, total_paise: p.total, can_rate: false });
    expect(b.display_code).toMatch(/^NLG-\d{6}-\d{3,}$/);
    expect(b).not.toHaveProperty('rider_first_name');
    noPii(r.body, p);
  });

  it('a wrong, missing, other order\'s or forged token and an unknown order are all the same 404', async () => {
    const [a, b] = [await placedOrder(h), await placedOrder(h)];
    for (const r of [await status(a, b.token), await status(a, null), await status(a, ''), await status(a, a.token.slice(0, -1) + (a.token.endsWith('A') ? 'B' : 'A')),
      await status(a, 'x'.repeat(129)), await get(`/api/orders/${randomUUID()}/public-status?t=${a.token}`)]) {
      expect(r.statusCode).toBe(404);
      expect(code(r)).toBe('NOT_FOUND');
    }
    expect(code(await get(`/api/orders/not-a-uuid/public-status?t=${a.token}`))).toBe('VALIDATION_ERROR');
  });

  it('PRINTER_KOT hides the kitchen: an accepted (KOT_PREPARING) order is still ORDER_RECEIVED, in status too (C1:L534, BD-70 c)', async () => {
    const p = await placedOrder(h);
    await runCmd(h, { machine: 'order', id: p.order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: await staffId(COUNTER) });
    expect((await h.q('SELECT status FROM orders WHERE id = $1', [p.order])).rows[0]).toEqual({ status: 'KOT_PREPARING' });
    const r = await status(p);
    expect(r.json()).toMatchObject({ status: 'ORDER_RECEIVED', public_stage: 'ORDER_RECEIVED' });
    expect(r.body).not.toContain('PREPARING');
    expect(r.body).not.toContain('KOT_');
    // AT-14 part 6: the same row under a KDS snapshot shows PREPARING
    await h.q("UPDATE orders SET kitchen_mode_snapshot = 'KDS' WHERE id = $1", [p.order]);
    expect((await status(p)).json()).toMatchObject({ status: 'PREPARING', public_stage: 'PREPARING', kitchen_mode_snapshot: 'KDS' });
  });

  it('dispatched: OUT_FOR_DELIVERY with the rider\'s first name only, and never the PIN (C1:L540)', async () => {
    const p = await placedOrder(h);
    const aid = await dispatch(h, p.order, RIDER, COUNTER);
    const full = (await h.q<{ name: string }>('SELECT name FROM staff_users WHERE phone_e164 = $1', [RIDER])).rows[0]!.name;
    const r = await status(p);
    expect(r.json()).toMatchObject({ public_stage: 'OUT_FOR_DELIVERY', rider_first_name: full.trim().split(/\s+/)[0] });
    expect(r.body).not.toContain(RIDER);
    expect(r.body).not.toContain((await currentPin(aid)).pin);
    noPii(r.body, p);
  });

  it('rejected: CANCELLED with the refund status; delivered: can_rate, then rated_score', async () => {
    const p = await placedOrder(h);
    await runCmd(h, { machine: 'order', id: p.order, event: 'COUNTER_REJECT', actor: 'COUNTER', actorId: await staffId(COUNTER), facts: { reason: 'Kitchen closed early' } });
    expect((await status(p)).json()).toMatchObject({ public_stage: 'CANCELLED', refund_status: 'REFUND_DUE', can_rate: false });
    const d = await delivered();
    expect((await status(d)).json()).toMatchObject({ public_stage: 'DELIVERED', can_rate: true });
    expect((await rate(d.order, d.token, { rating_score: 4 })).statusCode).toBe(201);
    const after = (await status(d)).json() as Record<string, unknown>;
    expect(after).toMatchObject({ can_rate: false, rated_score: 4 });
    expect(after).not.toHaveProperty('refund_status');
  });
});

describe('#14 delivery PIN (IDOR-safe, RT-19b; C2:L578, C1:L550)', () => {
  it('the checkout\'s ngr_order_sess gets the current PIN once a rider is assigned; before that there is none', async () => {
    const p = await placedOrder(h);
    const before = await pin(p.order, { ngr_order_sess: p.orderSess });
    expect(before.statusCode).toBe(404);
    expect(code(before)).toBe('NOT_FOUND');
    const aid = await dispatch(h, p.order, RIDER, COUNTER);
    const r = await pin(p.order, { ngr_order_sess: p.orderSess });
    expect(r.statusCode).toBe(200);
    const cur = await currentPin(aid);
    // BD-163 (owner 2026-12-23): the rider's phone with the PIN, only for the order's own customer (never on ?t=, G2)
    const rider = (await h.q<{ p: string }>('SELECT s.phone_e164 AS p FROM delivery_assignments a JOIN staff_users s ON s.id = a.rider_id WHERE a.id = $1', [aid])).rows[0]!.p;
    expect(r.json()).toEqual({ delivery_pin: cur.pin, expires_at: cur.exp.toISOString(), rider_phone_e164: rider });
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('?t= is never a credential, and every other caller gets the same 403 PIN_ACCESS_DENIED, existing order or not', async () => {
    const [p, other] = [await placedOrder(h), await placedOrder(h)];
    await dispatch(h, p.order, RIDER, COUNTER);
    const counter = await h.deviceSession(COUNTER);
    for (const r of [
      await pin(p.order, {}, p.token),
      await pin(p.order, {}),
      await pin(p.order, { ngr_order_sess: other.orderSess }, p.token),
      await pin(p.order, { ngr_order_sess: 'forged' }),
      await pin(p.order, { ngr_cust_sess: await custSess(other.phone) }),
      await pin(p.order, { ngr_cust_sess: await custSess(p.phone, { revoked: true }) }),
      await pin(p.order, { ngr_staff_at: counter.at }),
      await pin(randomUUID(), { ngr_order_sess: p.orderSess }),
    ]) {
      expect(r.statusCode).toBe(403);
      expect(code(r)).toBe('PIN_ACCESS_DENIED');
    }
  });

  it('the customer\'s own ngr_cust_sess (same phone as the order) also works', async () => {
    const p = await placedOrder(h);
    const aid = await dispatch(h, p.order, RIDER, COUNTER);
    const r = await pin(p.order, { ngr_cust_sess: await custSess(p.phone) });
    expect(r.statusCode).toBe(200);
    expect((r.json() as { delivery_pin: string }).delivery_pin).toBe((await currentPin(aid)).pin);
  });

  it('AT-02: after two COUNTER_RESEND_OTP the route serves the rotated PIN, which the rider\'s keypad accepts', async () => {
    const p = await placedOrder(h);
    const aid = await dispatch(h, p.order, RIDER, COUNTER);
    const [rider, counter] = [await staffId(RIDER), await staffId(COUNTER)];
    await runCmd(h, { machine: 'assignment', id: aid, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: rider });
    const cipher0 = (await h.q<{ c: string }>('SELECT otp_ciphertext AS c FROM delivery_assignments WHERE id = $1', [aid])).rows[0]!.c;
    for (let i = 0; i < 2; i++) await runCmd(h, { machine: 'assignment', id: aid, event: 'COUNTER_RESEND_OTP', actor: 'COUNTER', actorId: counter });
    const row = (await h.q<{ c: string; s: string; hsh: string; n: number }>('SELECT otp_ciphertext AS c, otp_salt AS s, otp_hash AS hsh, otp_resend_count AS n FROM delivery_assignments WHERE id = $1', [aid])).rows[0]!;
    expect(row.n).toBe(2);
    expect(row.c).not.toBe(cipher0);
    const served = (await pin(p.order, { ngr_order_sess: p.orderSess })).json() as { delivery_pin: string };
    expect(served.delivery_pin).toBe(open(keys(), { enc: row.c }, 'bvr:assignment_pin'));
    expect(verifyCode(keys(), 'handover_pin', aid, row.s, served.delivery_pin, row.hsh)).toBe(true);
    const done = await runCmd(h, { machine: 'assignment', id: aid, event: 'SUBMIT_OTP', actor: 'DELIVERY_BOY', actorId: rider, data: { pin: served.delivery_pin } });
    expect(done.transitions.map((t) => t.to)).toEqual(['COMPLETED', 'DELIVERED']);
    expect(code(await pin(p.order, { ngr_order_sess: p.orderSess }))).toBe('NOT_FOUND'); // delivered: no live PIN
  });
});

describe('#16 receipt (two shapes, BD-R22)', () => {
  it('?t= alone: the statutory receipt without the customer; figures from the frozen snapshot (NFR §6.3)', async () => {
    const p = await placedOrder(h);
    const r = await receipt(p.order, p.token);
    expect(r.statusCode).toBe(200);
    const b = ReceiptSchema.parse(r.json());
    const o = (await h.q<Record<string, number | string>>('SELECT display_code, subtotal_paise, packaging_fee_paise, delivery_fee_paise, taxable_value_paise, cgst_paise, sgst_paise, round_off_paise, total_paise FROM orders WHERE id = $1', [p.order])).rows[0]!;
    expect(b).toMatchObject({ ...o, invoice_type: 'TAX_INVOICE', gst_mode: 'INCLUSIVE', payment_mode: 'PREPAID', utr: '512398765432',
      merchant: { legal_name: 'Nagaraju Restaurant', sac_code: '996331', fssai_number: '' } });
    expect(b.merchant).not.toHaveProperty('gstin'); // the seeded GSTIN is empty
    expect(b.items).toEqual([expect.objectContaining({ name: 'Chicken Dum Biryani', variant_label: 'Full', qty: 1 })]);
    expect(b.items.reduce((s, l) => s + l.line_total_paise, 0)).toBe(b.subtotal_paise);
    expect(b).not.toHaveProperty('customer');
    noPii(r.body, p);
  });

  it('?t= plus the matching ngr_order_sess or ngr_cust_sess, or a COUNTER/ADMIN session: the full shape', async () => {
    const [p, other] = [await placedOrder(h), await placedOrder(h)];
    const full = { customer: { name: 'Lakshmi Devi', phone_e164: p.phone, address: expect.objectContaining({ landmark: 'SBI Main Branch' }) } };
    const own = await receipt(p.order, p.token, { ngr_order_sess: p.orderSess });
    expect([own.headers['cache-control'], (await receipt(p.order, p.token)).headers['cache-control']]).toEqual(['no-store', 'no-store']); // the same address answers per cookie
    expect(own.json()).toMatchObject(full);
    expect((await receipt(p.order, p.token, { ngr_cust_sess: await custSess(p.phone) })).json()).toMatchObject(full);
    for (const ph of [COUNTER, ADMIN]) {
      const s = ph === ADMIN ? await h.adminSession() : await h.deviceSession(ph);
      expect((await receipt(p.order, null, { ngr_staff_at: s.at })).json()).toMatchObject(full);
    }
    // another order's cookie does not upgrade; nor does a cookie without ?t=
    const r = await receipt(p.order, p.token, { ngr_order_sess: other.orderSess });
    expect(r.json()).not.toHaveProperty('customer');
    expect(code(await receipt(p.order, null, { ngr_order_sess: p.orderSess }))).toBe('NOT_FOUND');
  });

  it('KOT and rider sessions are ignored (zero PII to the kitchen, BD-R23): reduced with ?t=, 404 without', async () => {
    const p = await placedOrder(h);
    for (const ph of [KOT, RIDER]) {
      const cookies = { ngr_staff_at: (ph === KOT ? await h.deviceSession(KOT) : await h.session(RIDER)).at };
      expect(code(await receipt(p.order, null, cookies))).toBe('NOT_FOUND');
      expect((await receipt(p.order, p.token, cookies)).json()).not.toHaveProperty('customer');
    }
  });

  it('COMPOSITION / UNREGISTERED: BILL OF SUPPLY; GSTIN shown only when set and not UNREGISTERED (NFR §6.2)', async () => {
    const p = await placedOrder(h);
    await h.q(`UPDATE store_settings SET value_json = jsonb_set(value_json, '{gstin}', '"36ABCDE1234F1Z5"') WHERE key = 'merchant_legal'`);
    try {
      expect((await receipt(p.order, p.token)).json()).toMatchObject({ invoice_type: 'TAX_INVOICE', merchant: { gstin: '36ABCDE1234F1Z5' } });
      await h.q("UPDATE orders SET gst_mode = 'COMPOSITION' WHERE id = $1", [p.order]);
      expect((await receipt(p.order, p.token)).json()).toMatchObject({ invoice_type: 'BILL_OF_SUPPLY', merchant: { gstin: '36ABCDE1234F1Z5' } });
      await h.q("UPDATE orders SET gst_mode = 'UNREGISTERED' WHERE id = $1", [p.order]);
      const u = (await receipt(p.order, p.token)).json() as { invoice_type: string; merchant: object };
      expect(u.invoice_type).toBe('BILL_OF_SUPPLY');
      expect(u.merchant).not.toHaveProperty('gstin');
    } finally {
      await h.q(`UPDATE store_settings SET value_json = jsonb_set(value_json, '{gstin}', '""') WHERE key = 'merchant_legal'`);
    }
  });

  it('a wrong or missing token is 404', async () => {
    const [p, q] = [await placedOrder(h), await placedOrder(h)];
    expect(code(await receipt(p.order, q.token))).toBe('NOT_FOUND');
    expect(code(await receipt(p.order, null))).toBe('NOT_FOUND');
  });
});

describe('#17 rating (PRD §5; 7-day window from delivered_at)', () => {
  it('a delivered order is rated once: score, tags and the sanitised note are stored; a second rating is ALREADY_RATED', async () => {
    const d = await delivered();
    const r = await rate(d.order, d.token, { rating_score: 5, rating_tags: ['TASTY', 'HOT_AND_FRESH'], rating_note: '  great\tbiryani \n ' });
    expect(r.statusCode).toBe(201);
    const b = r.json() as { id: string; rating_score: number; rated_at: string };
    expect(b).toMatchObject({ id: d.order, rating_score: 5 });
    expect((await h.q('SELECT rating_score, rating_tags, rating_note, rated_at IS NOT NULL AS rated FROM orders WHERE id = $1', [d.order])).rows[0])
      .toEqual({ rating_score: 5, rating_tags: ['TASTY', 'HOT_AND_FRESH'], rating_note: 'great biryani', rated: true });
    const again = await rate(d.order, d.token, { rating_score: 1 });
    expect(again.statusCode).toBe(409);
    expect(code(again)).toBe('ALREADY_RATED');
    expect((await h.q('SELECT rating_score FROM orders WHERE id = $1', [d.order])).rows[0]).toEqual({ rating_score: 5 });
  });

  it('without ?t=, the order\'s own cookie opens #13 and #17 (BD-83); every other cookie is 404 and a wrong ?t= is never rescued', async () => {
    const [d, other] = [await delivered(), await placedOrder(h)];
    const mine = { ngr_cust_sess: await custSess(d.phone) }, checkout = { ngr_order_sess: d.orderSess };
    const read = (cookies: Record<string, string>, q = '') => get(`/api/orders/${d.order}/public-status${q}`, { cookies });
    const score = (cookies: Record<string, string>, q = '') => post(h, 'POST', `/api/orders/${d.order}/rating${q}`, { rating_score: 5 }, { cookies });
    for (const c of [mine, checkout]) {
      const r = await read(c);
      expect([r.statusCode, r.headers['cache-control']], r.body).toEqual([200, 'no-store']);
      expect(PublicStatusResponseSchema.parse(r.json())).toMatchObject({ public_stage: 'DELIVERED', can_rate: true });
      noPii(r.body, d); // the same zero-PII answer as with ?t= (G2)
    }
    const strangers: Array<[string, Record<string, string>]> = [['no cookie', {}], ['another customer', { ngr_cust_sess: await custSess(other.phone) }], ['another checkout', { ngr_order_sess: other.orderSess }],
      ['signed out', { ngr_cust_sess: await custSess(d.phone, { revoked: true }) }], ['staff', { ngr_staff_at: (await h.adminSession()).at }], ['forged', { ngr_cust_sess: 'x'.repeat(43) }]];
    for (const [who, c] of strangers) expect([code(await read(c)), code(await score(c))], who).toEqual(['NOT_FOUND', 'NOT_FOUND']);
    for (const q of [`?t=${other.token}`, '?t=']) expect([code(await read(mine, q)), code(await score(mine, q))], q).toEqual(['NOT_FOUND', 'NOT_FOUND']);
    expect((await h.q('SELECT rated_at FROM orders WHERE id = $1', [d.order])).rows[0]).toEqual({ rated_at: null });
    expect((await score(mine)).statusCode).toBe(201);
    expect(code(await score(checkout))).toBe('ALREADY_RATED');
  });

  it('five ratings at once: exactly one 201, the rest ALREADY_RATED', async () => {
    const d = await delivered();
    const rs = await Promise.all([1, 2, 3, 4, 5].map((s) => rate(d.order, d.token, { rating_score: s })));
    expect(rs.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409, 409]);
  });

  it('the window: 7 days minus a little is open, 7 days plus a little is RATING_WINDOW_EXPIRED (410)', async () => {
    const [a, b] = [await delivered(), await delivered()];
    await h.q("UPDATE orders SET delivered_at = now() - interval '7 days' + interval '30 seconds' WHERE id = $1", [a.order]);
    await h.q("UPDATE orders SET delivered_at = now() - interval '7 days' - interval '1 second' WHERE id = $1", [b.order]);
    expect((await rate(a.order, a.token, { rating_score: 3 })).statusCode).toBe(201);
    const late = await rate(b.order, b.token, { rating_score: 3 });
    expect(late.statusCode).toBe(410);
    expect(code(late)).toBe('RATING_WINDOW_EXPIRED');
    expect((await status(b)).json()).toMatchObject({ can_rate: false });
  });

  it('not delivered yet is INVALID_STATE_TRANSITION; a wrong token is NOT_FOUND; nothing is written', async () => {
    const [p, d] = [await placedOrder(h), await delivered()];
    const early = await rate(p.order, p.token, { rating_score: 5 });
    expect(early.statusCode).toBe(409);
    expect(code(early)).toBe('INVALID_STATE_TRANSITION');
    expect(code(await rate(d.order, p.token, { rating_score: 5 }))).toBe('NOT_FOUND');
    expect(code(await rate(randomUUID(), d.token, { rating_score: 5 }))).toBe('NOT_FOUND');
    expect((await h.q('SELECT rated_at FROM orders WHERE id = ANY($1)', [[p.order, d.order]])).rows).toEqual([{ rated_at: null }, { rated_at: null }]);
  });

  it('bad input is 400 VALIDATION_ERROR and writes nothing (PRD:L302-L304)', async () => {
    const d = await delivered();
    for (const body of [{ rating_score: 0 }, { rating_score: 6 }, { rating_score: 4.5 }, {}, { rating_score: '5' },
      { rating_score: 5, rating_tags: ['TASTY', 'TASTY'] }, { rating_score: 5, rating_tags: ['TASTY', 'COLD_FOOD', 'LATE_DELIVERY', 'FAST_DELIVERY', 'POLITE_RIDER'] },
      { rating_score: 5, rating_tags: ['YUMMY'] }, { rating_score: 5, rating_note: 'x'.repeat(301) }, { rating_score: 5, rating_note: 'a\u0000b' },
      { rating_score: 5, extra: 1 }]) {
      const r = await rate(d.order, d.token, body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(code(r)).toBe('VALIDATION_ERROR');
    }
    expect((await h.q('SELECT rated_at FROM orders WHERE id = $1', [d.order])).rows[0]).toEqual({ rated_at: null });
    expect((await rate(d.order, d.token, { rating_score: 2, rating_note: 'x'.repeat(300) })).statusCode).toBe(201);
  });

  it('is a cross-site-safe POST: no Origin is refused before anything runs (C2:L577)', async () => {
    const d = await delivered();
    const r = await h.t.app.inject({ method: 'POST', url: `/api/orders/${d.order}/rating?t=${d.token}`, payload: { rating_score: 5 },
      headers: { 'content-type': 'application/json', 'x-real-ip': nextIp() } });
    expect(r.statusCode).toBe(403);
    expect((await h.q('SELECT rated_at FROM orders WHERE id = $1', [d.order])).rows[0]).toEqual({ rated_at: null });
  });
});
