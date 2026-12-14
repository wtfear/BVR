// DPDP erasure #76 on live PG16 (Slice 2.15, BD-86 a-c; BD-25; NFR §5.1 item 4; API:L29, L224). Over HTTP with a real
// Admin session. The proof of BD-25: after erasure no text or JSON column in the database holds the old phone.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { sql } from '@bvr/db';
import { AnonymizedSchema, CustomerFoundSchema } from '@bvr/contracts';
import { ADMIN, AuthHarness, code, COUNTER, type Res } from './support/authHarness.js';
import { jsonHeaders } from './support/app.js';
import { custSess, LUNCH, placedOrder, type Placed } from './support/checkoutFlow.js';

const h = new AuthHarness();
let admin = '', counter = '';

beforeAll(async () => {
  h.clock = LUNCH;
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()');
  counter = (await h.deviceSession(COUNTER)).at;
  admin = (await h.adminSession()).at;
}, 60_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => { h.clock = LUNCH; await h.restart(); }); // a fresh #76 limit (10/m/user) for each test

const erase = (id: string, reason = 'Customer asked by email', o: { at?: string; key?: string } = {}): Promise<Res> => h.t.app.inject({
  method: 'POST', url: `/api/admin/customers/${id}/anonymize`, cookies: { ngr_staff_at: o.at ?? admin }, payload: { reason },
  headers: { ...jsonHeaders, 'x-real-ip': h.ip(), 'idempotency-key': o.key ?? randomUUID() } });
const customerOf = async (phone: string) => (await h.q<{ id: string }>('SELECT id::text AS id FROM customers WHERE phone_e164 = $1', [phone])).rows[0]!.id;
const final = (p: Placed, at = new Date(LUNCH - 3_600_000)) => h.q(`UPDATE orders SET status = 'DELIVERED', delivered_at = $2 WHERE id = $1`, [p.order, at]);

/** Every text, varchar and JSON column of every table in `public` that holds `needle` (BD-25 test rule). */
async function holders(needle: string): Promise<string[]> {
  const cols = (await h.q<{ t: string; c: string }>(`SELECT table_name AS t, column_name AS c FROM information_schema.columns
    WHERE table_schema = 'public' AND data_type IN ('text', 'character varying', 'jsonb', 'json', 'ARRAY')`)).rows;
  const hit: string[] = [];
  for (const { t, c } of cols) {
    const n = (await h.q<{ n: number }>(`SELECT count(*)::int AS n FROM "${t}" WHERE "${c}"::text LIKE '%' || $1 || '%'`, [needle])).rows[0]!.n;
    if (n > 0) hit.push(`${t}.${c} (${n})`);
  }
  return hit;
}

describe('#76 erasure (BD-86 c; BD-25)', () => {
  it('scrubs every copy of the customer, keeps the GST record, signs them out, and a later order starts afresh', async () => {
    const a = await placedOrder(h);
    const digits = a.phone.slice(3);
    const b = await placedOrder(h, a.phone);
    await final(a); await final(b);
    await h.q(`UPDATE orders SET rating_score = 2, rating_tags = '{COLD_FOOD}', rating_note = 'Call me on ${digits}', rated_at = now() WHERE id = $1`, [a.order]);
    await h.q(`INSERT INTO cod_verification_otps (id, phone_e164, otp_hash, otp_salt, expires_at) VALUES ($1, $2, 'h', 's', now() - interval '1 h')`, [randomUUID(), a.phone]);
    // a bill slip carries the full phone for the rider (API:L31); the test orders have none of their own
    await h.q(`INSERT INTO print_jobs (id, order_id, job_type, payload_escpos, status) VALUES ($1, $2, 'ORDER_BILL', $3, 'PRINTED')`, [randomUUID(), a.order, `Ph: ${digits}`]);
    const cust = await customerOf(a.phone);
    const cookie = await custSess(h, a.phone);
    const me = () => h.t.app.inject({ method: 'GET', url: '/api/customer/me', cookies: { ngr_cust_sess: cookie }, headers: { 'x-real-ip': h.ip() } });
    expect((await me()).statusCode).toBe(200);
    const gst = 'display_code, created_at, payment_mode, subtotal_paise, taxable_value_paise, cgst_paise, sgst_paise, round_off_paise, total_paise, rating_score, rating_tags';
    const before = (await h.q(`SELECT ${gst} FROM orders WHERE customer_id = $1 ORDER BY id`, [cust])).rows;
    expect((await holders(digits)).length).toBeGreaterThan(3); // customers, orders, checkout, outbox, print jobs ...

    const r = await erase(cust, `Asked on ${digits} by email`);
    expect(r.statusCode, r.body).toBe(200);
    const body = AnonymizedSchema.parse(r.json());
    expect([body.customer_id, body.orders_scrubbed]).toEqual([cust, 2]);
    expect(await holders(digits)).toEqual([]);
    expect((await h.q(`SELECT ${gst} FROM orders WHERE customer_id = $1 ORDER BY id`, [cust])).rows).toEqual(before);
    expect((await h.q(`SELECT name, phone_e164, saved_addresses_json, anonymized_at IS NOT NULL AS gone FROM customers WHERE id = $1`, [cust])).rows[0])
      .toEqual({ name: 'DELETED_USER', phone_e164: `anon_${cust}`, saved_addresses_json: [], gone: true });
    expect((await h.q(`SELECT DISTINCT customer_name, customer_phone_e164, delivery_address_json, rating_note FROM orders WHERE customer_id = $1`, [cust])).rows)
      .toEqual([{ customer_name: 'DELETED_USER', customer_phone_e164: 'REDACTED', delivery_address_json: { redacted: true }, rating_note: null }]);
    expect((await h.q(`SELECT count(*)::int AS n FROM print_jobs j JOIN orders o ON o.id = j.order_id WHERE o.customer_id = $1 AND j.payload_escpos <> ''`, [cust])).rows[0]).toEqual({ n: 0 });
    expect((await me()).statusCode).toBe(401);
    const ev = (await h.q<Record<string, unknown>>(`SELECT from_status, to_status, reason, actor_role, actor_id::text AS actor_id, order_id, metadata_json
      FROM order_state_events WHERE aggregate = 'customer' AND aggregate_id = $1`, [cust])).rows;
    expect(ev).toEqual([{ from_status: 'ACTIVE', to_status: 'ANONYMIZED', reason: 'WITHHELD - CUSTOMER DETAILS', actor_role: 'ADMIN',
      actor_id: (await h.staffRow(ADMIN)).id, order_id: null, metadata_json: { event: 'ANONYMIZE_CUSTOMER' } }]);
    const found = await h.t.app.inject({ method: 'POST', url: '/api/admin/customers/lookup', cookies: { ngr_staff_at: admin }, payload: { display_code: before[0]!['display_code'] as string },
      headers: { ...jsonHeaders, 'x-real-ip': h.ip() } });
    expect(CustomerFoundSchema.parse(found.json()).customer).toMatchObject({ id: cust, name: null, phone_masked: null });

    // the same number later is a new customer with new consent
    const again = await placedOrder(h, a.phone);
    expect(await customerOf(a.phone)).not.toBe(cust);
    expect((await h.q('SELECT customer_name FROM orders WHERE id = $1', [again.order])).rows[0]).toEqual({ customer_name: 'Lakshmi Devi' });
  });
});

describe('#76 refusals (BD-86 a)', () => {
  it('ADMIN only; refuses an unknown id, an open order, a checkout in progress and a second erasure; the same key replays', async () => {
    const p = await placedOrder(h); // still in the kitchen
    const cust = await customerOf(p.phone);
    const digits = p.phone.slice(3);
    for (const at of ['', counter]) expect(code(await erase(cust, 'x reason', { at }))).toBe(at === '' ? 'UNAUTHENTICATED' : 'FORBIDDEN_ROLE');
    expect(code(await erase(randomUUID()))).toBe('NOT_FOUND');
    for (const b of ['', ' '.repeat(3)]) expect(code(await erase(cust, b))).toBe('VALIDATION_ERROR');
    const unchanged = async () => expect((await holders(digits)).length).toBeGreaterThan(3);

    let r = await erase(cust);
    expect([r.statusCode, code(r)]).toEqual([409, 'INVALID_STATE_TRANSITION']);
    await unchanged();

    await final(p);
    const live = randomUUID(); // the same person is back at checkout, details submitted
    await h.q(`INSERT INTO checkout_sessions (id, customer_phone_e164, status, menu_version, delivery_addr_json, special_instructions, expires_at) VALUES ($1, $2, 'PAYMENT_METHOD', 1, '{"house_no":"4-2"}', 'call Lakshmi at the gate', now() + interval '20 min')`, [live, p.phone]);
    r = await erase(cust);
    expect([r.statusCode, code(r)]).toEqual([409, 'INVALID_STATE_TRANSITION']);
    await unchanged();
    await h.q(`UPDATE checkout_sessions SET expires_at = now() - interval '1 min' WHERE id = $1`, [live]); // walked away

    const key = randomUUID();
    const first = await erase(cust, 'Asked in person', { key });
    expect(first.statusCode, first.body).toBe(200);
    const replay = await erase(cust, 'Asked in person', { key });
    expect([replay.statusCode, replay.json()]).toEqual([200, first.json()]);
    r = await erase(cust);
    expect([r.statusCode, code(r)]).toEqual([409, 'INVALID_STATE_TRANSITION']);
    expect((await h.q(`SELECT count(*)::int AS n FROM order_state_events WHERE aggregate = 'customer' AND aggregate_id = $1`, [cust])).rows[0]).toEqual({ n: 1 });
    expect((await h.q('SELECT customer_phone_e164, delivery_addr_json, special_instructions FROM checkout_sessions WHERE id = $1', [live])).rows[0]).toEqual({ customer_phone_e164: null, delivery_addr_json: null, special_instructions: null });
  });
});

describe('#76 races (BD-86 b)', () => {
  it('two Admins at once: one erases, the other is refused', async () => {
    const p = await placedOrder(h); await final(p);
    const cust = await customerOf(p.phone);
    const both = await Promise.all([erase(cust), erase(cust)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await holders(p.phone.slice(3))).toEqual([]);
  });

  it('an order committed while the erasure waits for the customer row refuses it whole; the retry erases that order too', async () => {
    const p = await placedOrder(h); await final(p);
    const cust = await customerOf(p.phone);
    const digits = p.phone.slice(3);
    let pending: Promise<Res> | undefined;
    await h.db.connection().execute(async (c) => {
      await sql`BEGIN`.execute(c);
      // an order being placed: its foreign key holds a key-share lock on the customer until it commits
      const sid = randomUUID(), oid = randomUUID();
      await sql`INSERT INTO checkout_sessions SELECT (jsonb_populate_record(NULL::checkout_sessions, to_jsonb(s) || jsonb_build_object('id', ${sid}::text))).* FROM checkout_sessions s
                WHERE s.id = (SELECT checkout_session_id FROM orders WHERE id = ${p.order}::uuid)`.execute(c);
      await sql`INSERT INTO orders SELECT (jsonb_populate_record(NULL::orders, to_jsonb(o) || jsonb_build_object('id', ${oid}::text, 'checkout_session_id', ${sid}::text,
                  'display_code', o.display_code || '9', 'status_token', o.status_token || 'x'))).* FROM orders o WHERE o.id = ${p.order}::uuid`.execute(c);
      pending = erase(cust);
      await new Promise((r) => setTimeout(r, 400));
      await sql`COMMIT`.execute(c);
    });
    const r = await pending!;
    expect([r.statusCode, code(r)]).toEqual([409, 'VERSION_CONFLICT']);
    expect((await holders(digits)).length).toBeGreaterThan(2); // nothing half-done
    const retry = await erase(cust);
    expect([retry.statusCode, (retry.json() as { orders_scrubbed: number }).orders_scrubbed]).toEqual([200, 2]);
    expect(await holders(digits)).toEqual([]);
  });
});
