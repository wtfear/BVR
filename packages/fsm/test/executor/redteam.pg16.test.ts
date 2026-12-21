// Red-team suite (2026-12-11): attacks on Slice 1 as the real app_runtime role. Each test is an attack that must
// FAIL for the attacker. Rule 6 (SECURITY_AUDIT_LOG). Covers what the flow suites did not: handover-PIN lockout
// (C1:L349–350, OTP_MAX_ATTEMPTS = 5) end to end and under parallel guessing, hostile ids / machine / event names,
// injection strings, malformed money, actor forging, PII in the event log (CLAUDE.md §5) and DB privilege abuse.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import { sql } from '@bvr/db';
import { adminQuery } from '../../../db/test/support/pg16.js';
import { ASSIGNMENT_PIN_PURPOSE, executeCommand, type Command, type ExecutorDeps, type ExecResult, type Facts } from '../../src/executor/index.js';
import { checkCoupon, secretKeys, open } from '../../src/effects/index.js';
import { GatewayError } from '../../src/gateway/index.js';
import { fakeSlips, gatewayEnv, fakePorts, uuidv7, type GatewayEnv } from '../gateway/support.js';

let env: GatewayEnv;
const keys = secretKeys(`v1:${randomBytes(32).toString('hex')}`);
const COUNTER = uuidv7();
const ZONE = uuidv7();
beforeAll(async () => {
  env = await gatewayEnv();
  await adminQuery(env.tdb, `INSERT INTO staff_users (id, name, phone_e164, role, pin_hash, is_active, is_on_duty) VALUES ($1, 'Counter', '+919000000001', 'COUNTER', 'x', true, false)`, [COUNTER]);
  await adminQuery(env.tdb, `INSERT INTO delivery_zones (id, name, zone_type, geojson) VALUES ($1, 'Core', 'RADIUS', '{}')`, [ZONE]);
});
afterAll(async () => { await env?.close(); });

const deps: ExecutorDeps = { keys, slips: fakeSlips };
const exec = (cmd: Command) => executeCommand(env.db, fakePorts(), deps, cmd);
const OPEN: Facts = { store: 'OPEN', stockValid: true, menuAndZoneCurrent: true, codAllowedByValue: true, openCodCap: 2, gstMode: 'INCLUSIVE' };
const PRICING = { subtotal_paise: 40000, packaging_fee_paise: 1000, delivery_fee_paise: 2000, taxable_value_paise: 40952, cgst_paise: 1024, sgst_paise: 1024, round_off_paise: 0, total_paise: 43000, gst_mode: 'INCLUSIVE' as const };
const NAME = "Robert'); DROP TABLE orders;-- <script>alert(1)</script>";
const ADDRESS = { label: 'Home', house_no: "1'; DELETE FROM customers;--", colony_or_street: 'Prakasham Bazar', landmark: '$1 $$ \\x00', area_tag: 'Ramagiri', zone_id: ZONE };
let seq = 0;
const newPhone = () => `+9196${String(60_000_000 + ++seq).padStart(8, '0')}`;
const one = async <T>(q: string, v: unknown[] = []) => (await adminQuery(env.tdb, q, v)).rows[0] as T;
const created = (r: ExecResult, m: string) => r.transitions.find((t) => t.machine === m && t.from === null)?.id ?? '';

/** What the attacker gets back: 'ok', a GatewayError code, or the class of any other (unexpected) error. */
async function outcome(p: Promise<unknown>): Promise<string> {
  try { await p; return 'ok'; } catch (e) {
    if (e instanceof GatewayError) return e.code;
    return `UNEXPECTED:${(e as Error).constructor.name}:${(e as Error).message.slice(0, 80)}`;
  }
}
async function session(phone: string): Promise<string> {
  const sid = (await exec({ machine: 'checkout', id: null, event: 'QR_SCANNED', actor: 'CUSTOMER', data: { menuVersion: 1 } })).id;
  await exec({ machine: 'checkout', id: sid, event: 'UPDATE_CART', actor: 'CUSTOMER', data: { cart: [{ item_id: 'biryani', qty: 1 }] } });
  await exec({ machine: 'checkout', id: sid, event: 'PROCEED_DETAILS', actor: 'CUSTOMER', facts: OPEN });
  await exec({ machine: 'checkout', id: sid, event: 'SUBMIT_DETAILS', actor: 'CUSTOMER', facts: { dpdpConsent: true }, data: { customerName: NAME, phone, address: ADDRESS, dpdpConsentVersion: 'v1' } });
  await exec({ machine: 'checkout', id: sid, event: 'BOUNDARY_PASSED', actor: 'SYSTEM', facts: { insideZone: true, store: 'OPEN' }, data: { zoneId: ZONE } });
  return sid;
}
async function attemptFor(sid: string): Promise<string> {
  const sel = await exec({ machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: OPEN, data: { pricing: PRICING } });
  const attempt = sel.externals.find((x) => x.call === 'CF_CREATE_ORDER')?.id ?? '';
  await exec({ machine: 'payment', id: attempt, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' });
  return attempt;
}
const capture = (attempt: string, amountPaise: unknown) =>
  exec({ machine: 'payment', id: attempt, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', facts: OPEN, data: { webhook: { amountPaise: amountPaise as number, cfPaymentId: `cfp_${attempt.slice(-12)}`, utr: '1', rail: 'UPI' } } });
async function dispatched(): Promise<{ order: string; aid: string; rider: string }> {
  const order = created(await capture(await attemptFor(await session(newPhone())), 43000), 'order');
  const rider = uuidv7();
  await adminQuery(env.tdb, `INSERT INTO staff_users (id, name, phone_e164, role, pin_hash, is_active, is_on_duty) VALUES ($1, 'Rider', $2, 'DELIVERY_BOY', 'x', true, true)`, [rider, `+9195${String(50_000_000 + ++seq).padStart(8, '0')}`]);
  await exec({ machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER });
  const r = await exec({ machine: 'order', id: order, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: COUNTER, data: { riderId: rider } });
  const aid = created(r, 'assignment');
  await exec({ machine: 'assignment', id: aid, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: rider });
  return { order, aid, rider };
}
async function pinFor(aid: string): Promise<string> {
  // BD-111: WA #3 no longer carries the PIN; read it where route #14 does (delivery_assignments.otp_ciphertext).
  const row = await one<{ c: string }>(`SELECT otp_ciphertext AS c FROM delivery_assignments WHERE id = $1`, [aid]);
  return open(keys, { enc: row.c }, ASSIGNMENT_PIN_PURPOSE);
}
const wrongPin = (pin: string) => String((Number(pin) + 1) % 10000).padStart(4, '0');

describe('RT-A handover PIN brute force (C1:L349–350)', () => {
  it('5 wrong PINs lock the handover; the right PIN is then refused; attempts are persisted, not rolled back', async () => {
    const { aid, rider } = await dispatched();
    const pin = await pinFor(aid);
    const submit = (p: string) => exec({ machine: 'assignment', id: aid, event: 'SUBMIT_OTP', actor: 'DELIVERY_BOY', actorId: rider, data: { pin: p } });
    for (let i = 1; i <= 4; i++) expect((await submit(wrongPin(pin))).status).toBe('AWAITING_OTP');
    expect((await submit(wrongPin(pin))).status).toBe('OTP_LOCKED');
    expect(await one(`SELECT status, otp_attempts FROM delivery_assignments WHERE id = $1`, [aid])).toEqual({ status: 'OTP_LOCKED', otp_attempts: 5 });
    expect(await outcome(submit(pin))).not.toBe('ok');
    expect(await one(`SELECT status FROM delivery_assignments WHERE id = $1`, [aid])).toEqual({ status: 'OTP_LOCKED' });
  });

  it('20 parallel wrong guesses cannot overshoot the limit or slip a completion through', async () => {
    const { aid, rider } = await dispatched();
    const pin = await pinFor(aid);
    const guesses = Array.from({ length: 20 }, (_, i) => String((Number(pin) + 1 + i) % 10000).padStart(4, '0'));
    const outs = await Promise.all(guesses.map((g) => outcome(exec({ machine: 'assignment', id: aid, event: 'SUBMIT_OTP', actor: 'DELIVERY_BOY', actorId: rider, data: { pin: g } }))));
    // A guess may also be shed by the 12-connection pool (3 s connect timeout) under load: that is a refusal too.
    for (const o of outs) expect(o).toMatch(/^(ok|OTP_LOCKED|INVALID_STATE_TRANSITION|UNEXPECTED:Error:timeout exceeded when trying to connect)$/);
    const row = await one<{ status: string; otp_attempts: number }>(`SELECT status, otp_attempts FROM delivery_assignments WHERE id = $1`, [aid]);
    expect(row.status, JSON.stringify(outs)).not.toBe('COMPLETED');
    expect(row.otp_attempts).toBeLessThanOrEqual(5);
    // whatever the race left, more wrong guesses lock at exactly 5 and the right PIN is then refused
    for (let i = row.otp_attempts; i < 5; i++) await exec({ machine: 'assignment', id: aid, event: 'SUBMIT_OTP', actor: 'DELIVERY_BOY', actorId: rider, data: { pin: wrongPin(pin) } });
    expect(await one(`SELECT status, otp_attempts FROM delivery_assignments WHERE id = $1`, [aid])).toEqual({ status: 'OTP_LOCKED', otp_attempts: 5 });
    expect(await outcome(exec({ machine: 'assignment', id: aid, event: 'SUBMIT_OTP', actor: 'DELIVERY_BOY', actorId: rider, data: { pin } }))).not.toBe('ok');
  });
});

describe('RT-B hostile input', () => {
  it('injection strings in name and address are stored verbatim and nothing else changes', async () => {
    const before = await one<{ n: number }>(`SELECT count(*)::int AS n FROM customers`);
    const sid = await session(newPhone());
    const order = created(await capture(await attemptFor(sid), 43000), 'order');
    const o = await one<{ customer_name: string; house: string; landmark: string }>(`SELECT customer_name, delivery_address_json->>'house_no' AS house, delivery_address_json->>'landmark' AS landmark FROM orders WHERE id = $1`, [order]);
    expect(o.house).toBe(ADDRESS.house_no);
    expect(o.landmark).toBe(ADDRESS.landmark);
    expect(o.customer_name.length).toBeGreaterThan(0);
    expect(NAME.startsWith(o.customer_name) || o.customer_name === NAME).toBe(true);
    expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM customers`)).n).toBe(before.n + 1);
    expect(await one(`SELECT to_regclass('public.orders') IS NOT NULL AS ok`)).toEqual({ ok: true });
  });

  it.each([
    ["x' OR '1'='1"], ['00000000-0000-0000-0000-00000000000g'], [''], ['../../etc/passwd'], [uuidv7()],
  ])('a malformed or unknown row id (%s) gets a clean refusal, never a raw SQL error', async (id) => {
    for (const m of ['checkout', 'payment', 'order', 'assignment', 'cod', 'refund'] as const) {
      const r = await outcome(exec({ machine: m, id, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER }));
      expect(r, `${m}`).not.toMatch(/^UNEXPECTED|^ok$/);
    }
  });

  it('hostile ids in actor or data fields are refused as VALIDATION_ERROR before any SQL', async () => {
    const sid = await session(newPhone());
    expect(await outcome(exec({ machine: 'checkout', id: sid, event: 'UPDATE_CART', actor: 'CUSTOMER', actorId: "1' OR 1=1" }))).toBe('VALIDATION_ERROR');
    expect(await outcome(exec({ machine: 'order', id: sid, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: COUNTER, data: { riderId: 'x' } }))).toBe('VALIDATION_ERROR');
    expect(await outcome(exec({ machine: 'refund', id: null, event: 'ADMIN_DISCRETIONARY_REFUND', actor: 'ADMIN', actorId: COUNTER, data: { orderId: '; DROP' } }))).toBe('VALIDATION_ERROR');
  });

  it.each([['constructor'], ['__proto__'], ['toString'], ['hasOwnProperty']])('prototype-key event / machine names (%s) are refused cleanly', async (k) => {
    const sid = await session(newPhone());
    expect(await outcome(exec({ machine: 'checkout', id: sid, event: k, actor: 'CUSTOMER' }))).not.toMatch(/^UNEXPECTED|^ok$/);
    expect(await outcome(exec({ machine: 'checkout', id: null, event: k, actor: 'CUSTOMER' }))).not.toMatch(/^UNEXPECTED|^ok$/);
    expect(await outcome(exec({ machine: k as 'checkout', id: sid, event: 'UPDATE_CART', actor: 'CUSTOMER' }))).not.toMatch(/^UNEXPECTED|^ok$/);
    expect(await one(`SELECT status FROM checkout_sessions WHERE id = $1`, [sid])).toEqual({ status: 'PAYMENT_METHOD' });
  });

  it.each([['constructor'], ['__proto__'], ['toString'], ['hasOwnProperty'], ['valueOf'], ['orders']])('a machine name outside the six (%s) is VALIDATION_ERROR before any SQL, even with a real refund id (audit 2026-12-11)', async (k) => {
    // A real refund id makes anchor()'s default branch succeed, so only an explicit allow-list stops the name from
    // reaching MACHINES[k] / sql.raw(MACHINE_TABLE[k]) (execute.ts rowState).
    const attempt = await attemptFor(await session(newPhone()));
    const order = created(await capture(attempt, 43000), 'order');
    const refund = uuidv7();
    await adminQuery(env.tdb, `INSERT INTO refund_ledger (id, order_id, payment_attempt_id, refund_id, amount_paise, reason, status) VALUES ($1, $2, $3, $4, 100, 'ADMIN_DISCRETION', 'REFUND_DUE')`, [refund, order, attempt, `rf_${refund}`]);
    expect(await outcome(exec({ machine: k as 'refund', id: refund, event: 'TRIGGER_CF_REFUND_API', actor: 'SYSTEM' }))).toBe('VALIDATION_ERROR');
    expect(await outcome(exec({ machine: k as 'refund', id: null, event: 'ADMIN_DISCRETIONARY_REFUND', actor: 'ADMIN', actorId: COUNTER, data: { orderId: order } }))).toBe('VALIDATION_ERROR');
    expect(await one(`SELECT status, version FROM refund_ledger WHERE id = $1`, [refund])).toEqual({ status: 'REFUND_DUE', version: 1 });
  });
});

describe('RT-C money', () => {
  it.each([[43000.5], ['43000'], [-43000], [Number.NaN], [43001], [1e21], [null]])('webhook amount %s never creates an order', async (amt) => {
    const attempt = await attemptFor(await session(newPhone()));
    const r = await outcome(capture(attempt, amt));
    expect(r).not.toMatch(/^UNEXPECTED/);
    expect(await one(`SELECT count(*)::int AS n FROM orders o JOIN payment_attempts pa ON pa.checkout_session_id = o.checkout_session_id WHERE pa.id = $1`, [attempt])).toEqual({ n: 0 });
  });

  it('the same capture webhook replayed after success creates no second order, refund or confirmation', async () => {
    const attempt = await attemptFor(await session(newPhone()));
    const first = await capture(attempt, 43000);
    const order = created(first, 'order');
    for (let i = 0; i < 3; i++) expect(await outcome(capture(attempt, 43000))).not.toMatch(/^UNEXPECTED/);
    expect(await one(`SELECT (SELECT count(*)::int FROM orders WHERE checkout_session_id = (SELECT checkout_session_id FROM payment_attempts WHERE id = $1)) AS orders,
      (SELECT count(*)::int FROM refund_ledger WHERE payment_attempt_id = $1) AS refunds,
      (SELECT count(*)::int FROM notification_outbox WHERE order_id = $2 AND template_name = 'order_confirmed_prepaid') AS wa`, [attempt, order])).toEqual({ orders: 1, refunds: 0, wa: 1 });
  });
});

describe('RT-D actor forging', () => {
  it('a customer, a rider or Cashfree cannot run Counter commands; a rider without an id cannot act', async () => {
    // COUNTER_ACCEPT is valid in ORDER_PLACED (C1:L283), so the refusal is the role check, not the state (audit
    // 2026-12-11: this used to send a non-existent COUNTER_CANCEL to a DISPATCHED order, which any actor fails).
    const placed = created(await capture(await attemptFor(await session(newPhone())), 43000), 'order');
    for (const actor of ['CUSTOMER', 'DELIVERY_BOY', 'CASHFREE', 'SYSTEM'] as const) {
      expect(await outcome(exec({ machine: 'order', id: placed, event: 'COUNTER_ACCEPT', actor, actorId: uuidv7() })), actor).toBe('FORBIDDEN_ROLE');
    }
    expect(await one(`SELECT status, version FROM orders WHERE id = $1`, [placed])).toEqual({ status: 'ORDER_PLACED', version: 1 });
    expect((await exec({ machine: 'order', id: placed, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER })).status).not.toBe('ORDER_PLACED'); // positive control
    const { order, aid } = await dispatched();
    expect(await outcome(exec({ machine: 'assignment', id: aid, event: 'SUBMIT_OTP', actor: 'DELIVERY_BOY', data: { pin: '0000' } }))).toBe('FORBIDDEN_ROLE');
    expect(await one(`SELECT status FROM orders WHERE id = $1`, [order])).toEqual({ status: 'DISPATCHED' });
  });
});

describe('RT-E PII never reaches the event log (CLAUDE.md §5)', () => {
  it('after a full prepaid delivery, no event row contains the phone, name, address or PIN', async () => {
    const phone = newPhone();
    const sid = await session(phone);
    const order = created(await capture(await attemptFor(sid), 43000), 'order');
    await exec({ machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER });
    const rider = uuidv7();
    await adminQuery(env.tdb, `INSERT INTO staff_users (id, name, phone_e164, role, pin_hash, is_active, is_on_duty) VALUES ($1, 'Rider', $2, 'DELIVERY_BOY', 'x', true, true)`, [rider, `+9195${String(50_000_000 + ++seq).padStart(8, '0')}`]);
    const aid = created(await exec({ machine: 'order', id: order, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: COUNTER, data: { riderId: rider } }), 'assignment');
    const pin = await pinFor(aid);
    await exec({ machine: 'assignment', id: aid, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: rider });
    expect((await exec({ machine: 'assignment', id: aid, event: 'SUBMIT_OTP', actor: 'DELIVERY_BOY', actorId: rider, data: { pin } })).status).toBe('COMPLETED');
    const ev = await one<{ blob: string; n: number }>(`SELECT string_agg(coalesce(metadata_json::text, '') || ' ' || coalesce(actor_id::text, ''), ' | ') AS blob, count(*)::int AS n
      FROM order_state_events WHERE order_id = $1 OR aggregate_id = $2`, [order, sid]);
    expect(ev.n).toBeGreaterThan(5);
    for (const secret of [phone, phone.slice(3), 'Robert', 'Prakasham', 'DELETE FROM customers', pin === '0000' ? 'never-matches' : `"${pin}"`]) expect(ev.blob, secret).not.toContain(secret);
    // the PIN as a bare value too (a number or an unquoted string), in any metadata leaf, at any depth (audit 2026-12-11)
    const leaves = (v: unknown): string[] => v !== null && typeof v === 'object' ? Object.values(v).flatMap(leaves) : [String(v)];
    const meta = (await adminQuery<{ m: unknown }>(env.tdb, `SELECT metadata_json AS m FROM order_state_events WHERE (order_id = $1 OR aggregate_id = $2) AND metadata_json IS NOT NULL`, [order, sid])).rows.flatMap((r) => leaves(r.m));
    expect(meta.filter((x) => x === pin || x === String(Number(pin)) || new RegExp(`(^|\\D)${pin}(\\D|$)`).test(x))).toEqual([]);
  });
});

describe('RT-F database privilege abuse as app_runtime', () => {
  const denied = async (q: string) => {
    try { await sql.raw(q).execute(env.db); return 'ALLOWED'; } catch (e) { return (e as { code?: string }).code ?? 'error'; }
  };
  /** Runs q as app_runtime inside a transaction that is always rolled back; 'ALLOWED' or the SQLSTATE. */
  const probe = async (q: string) => {
    const ROLLBACK = new Error('rollback');
    try { await env.db.transaction().execute(async (t) => { await sql.raw(q).execute(t); throw ROLLBACK; }); return 'never'; }
    catch (e) { return e === ROLLBACK ? 'ALLOWED' : (e as { code?: string }).code ?? 'error'; }
  };
  it.each([
    ['TRUNCATE order_state_events'],
    ['DELETE FROM order_state_events'],
    ["UPDATE order_state_events SET to_status = 'X'"],
    ["UPDATE bvr_meta.schema_migrations SET sha256 = 'x'"],
    ['DROP TABLE orders'],
    ['ALTER TABLE orders DISABLE TRIGGER ALL'],
    ['CREATE TABLE public.evil (id int)'],
    ['CREATE TEMP TABLE evil (id int)'],
    ['SET ROLE app_migrator'],
    ["COPY (SELECT 1) TO PROGRAM 'whoami'"],
    ["SELECT pg_read_file('postgresql.conf')"],
    ['CREATE EXTENSION IF NOT EXISTS dblink'],
  ])('%s is refused with 42501 insufficient_privilege (not just any error)', async (q) => {
    expect(await denied(q)).toBe('42501');
  });

  it.each([
    ['DELETE FROM orders'], ['DELETE FROM refund_ledger'], ['DELETE FROM payment_attempts'], ['DELETE FROM cash_handover_ledger'],
    ["SELECT setval('order_state_events_event_seq_seq', 1)"], ['UPDATE webhook_events SET event_type = event_type'],
    ['UPDATE rider_shift_settlements SET expected_paise = expected_paise'], ['SELECT count(*) FROM pg_authid'], ['CREATE SCHEMA evil'],
  ])('%s is refused with 42501 (rolled back either way)', async (q) => {
    expect(await probe(q)).toBe('42501');
  });

  // Accepted today, by design or as a recorded gap (audit 2026-12-11): pinned here so a change is noticed.
  // pgboss is owned by app_runtime (errata #1); a role may set its own options (PostgreSQL); money columns are
  // guarded by the FSM, not the DB (audit P2: column grants / trigger need migration 0008 + Rule 9).
  it.each([
    ['CREATE TABLE pgboss.audit_probe (x int)'],
    ['ALTER ROLE app_runtime SET statement_timeout = 0'],
    ['UPDATE orders SET total_paise = total_paise'],
    ['UPDATE payment_attempts SET amount_paise = amount_paise'],
    ['UPDATE refund_ledger SET amount_paise = amount_paise'],
  ])('documented, rolled back: %s is currently accepted', async (q) => {
    expect(await probe(q)).toBe('ALLOWED');
  });
});

// Mutation pass 2026-12-21 (Stryker pg16, BD-159 f): a forged price never freezes. The API computes the price, but the
// executor checks it again, so a caller that skipped the API still cannot freeze a broken or unearned price.
describe('RT-G forged prices at SELECT_PREPAID (BD-159 f)', () => {
  const pay = async (sid: string, pricing: unknown, coupon?: string) =>
    outcome(exec({ machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: OPEN, data: { pricing, ...(coupon ? { coupon: { code: coupon } } : {}) } } as Command));
  const frozen = async (sid: string) => one<{ total: number | null; discount: number; coupon: string | null }>(
    'SELECT total_paise AS total, discount_paise AS discount, coupon_id::text AS coupon FROM checkout_sessions WHERE id = $1', [sid]);

  it('each broken number is refused as VALIDATION_ERROR and nothing is frozen', async () => {
    const sid = await session(newPhone());
    const forged: [string, unknown][] = [
      ['no pricing', undefined],
      ...(['subtotal_paise', 'packaging_fee_paise', 'delivery_fee_paise', 'taxable_value_paise', 'cgst_paise', 'sgst_paise', 'total_paise', 'discount_paise', 'offer_discount_paise'] as const)
        .flatMap((k) => [[`${k} negative`, { ...PRICING, [k]: -1 }], [`${k} fractional`, { ...PRICING, [k]: 0.5 }]] as [string, unknown][]),
      ['round-off fractional', { ...PRICING, round_off_paise: 0.5 }],
      ['total zero', { ...PRICING, subtotal_paise: 1, taxable_value_paise: 0, cgst_paise: 0, sgst_paise: 0, total_paise: 0 }],
      ['parts do not add up', { ...PRICING, cgst_paise: 1025 }],
      ['unknown GST mode', { ...PRICING, gst_mode: 'ZERO' }],
      ['a discount without a coupon', { ...PRICING, discount_paise: 10000 }],
    ];
    for (const [name, p] of forged) expect(await pay(sid, p), name).toBe('VALIDATION_ERROR');
    expect(await frozen(sid)).toMatchObject({ discount: 0, coupon: null });
    expect(await pay(sid, PRICING)).toBe('ok'); // the honest price still goes through
  });

  it('a coupon with a discount that does not match the rule is PRICE_OR_ZONE_CHANGED; the right one freezes with the coupon', async () => {
    await adminQuery(env.tdb, `INSERT INTO coupons (id, code, kind, amount_paise, starts_at, ends_at) VALUES ($1, 'REDTEAM100', 'FLAT', 10000, now() - interval '1 day', now() + interval '1 day')`, [uuidv7()]);
    const sid = await session(newPhone());
    const priced = (discount: number) => ({ ...PRICING, discount_paise: discount, total_paise: PRICING.total_paise - discount, taxable_value_paise: PRICING.taxable_value_paise - discount });
    expect(await pay(sid, priced(20000), 'REDTEAM100')).toBe('PRICE_OR_ZONE_CHANGED');
    expect(await pay(sid, PRICING, 'REDTEAM100')).toBe('PRICE_OR_ZONE_CHANGED'); // a coupon claimed with no discount at all
    expect(await pay(sid, priced(10000), 'NOSUCHCODE')).toBe('COUPON_NOT_VALID');
    expect(await frozen(sid)).toMatchObject({ discount: 0, coupon: null });
    expect(await pay(sid, priced(10000), 'REDTEAM100')).toBe('ok');
    expect(await frozen(sid)).toMatchObject({ total: PRICING.total_paise - 10000, discount: 10000, coupon: expect.any(String) });
  });

  it('BD-160 g: a dish-offer cut the live offers do not give is PRICE_OR_ZONE_CHANGED (OFFER_CHANGED); nothing is frozen', async () => {
    const sid = await session(newPhone());
    const cut = { ...PRICING, offer_discount_paise: 5000, total_paise: PRICING.total_paise - 5000, taxable_value_paise: PRICING.taxable_value_paise - 5000 };
    const e = await exec({ machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: OPEN, data: { pricing: cut } } as Command).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GatewayError);
    expect(e).toMatchObject({ code: 'PRICE_OR_ZONE_CHANGED', detail: 'OFFER_CHANGED' });
    expect(await frozen(sid)).toMatchObject({ total: null, discount: 0 });
    expect(await pay(sid, { ...PRICING, offer_discount_paise: 0 })).toBe('ok'); // no offer, no cut: the honest price
  });

  it('checkCoupon on its own: cash, no phone yet and an unknown code are refused by name; a live code with a phone is allowed', async () => {
    const base = { code: 'REDTEAM100', sessionId: uuidv7(), customerId: uuidv7(), subtotalPaise: 40000, nowMs: Date.now(), prepaid: true };
    expect(await checkCoupon(env.db, { ...base, prepaid: false })).toEqual({ ok: false, reason: 'ONLINE_ONLY' });
    expect(await checkCoupon(env.db, { ...base, customerId: null })).toEqual({ ok: false, reason: 'DETAILS_FIRST' });
    expect(await checkCoupon(env.db, { ...base, code: 'NOSUCHCODE' })).toEqual({ ok: false, reason: 'NOT_FOUND' });
    expect(await checkCoupon(env.db, { ...base, subtotalPaise: 100 })).toEqual({ ok: false, reason: 'NOTHING_TO_DISCOUNT' });
    expect(await checkCoupon(env.db, base)).toMatchObject({ ok: true, code: 'REDTEAM100', discountPaise: 10000 });
  });
});
