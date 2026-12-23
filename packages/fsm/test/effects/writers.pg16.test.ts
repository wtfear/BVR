// Slice 1.10b — effect writers on live PG16 as app_runtime: outbox (BD-24 sealing, BD-48 no token in DB),
// status token (BD-36), display code (D-09, IST), COD settlement / rider / cash ledger / refund (DB-22), print (E25,
// BD-07c, BD-R22/R23 zero PII on kitchen slips).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import { sql, type DB, type Kysely } from '@bvr/db';
import { runTransition, lockRows, type TxCtx } from '../../src/gateway/index.js';
import {
  secretKeys, open, isSealed, issueStatusToken, hashStatusToken, enqueueWa, OUTBOX_SEAL_PURPOSE, allocateDisplayCode, createCodSettlement,
  assertAssignableRider, recordCashPendingHandover, setCashLedgerStatus, createRefundDue, refundIdFor, enqueuePrint, applyKotCancel, InvariantViolation,
} from '../../src/effects/index.js';
import { gatewayEnv, fakePorts, uuidv7, type GatewayEnv } from '../gateway/support.js';

let env: GatewayEnv;
beforeAll(async () => { env = await gatewayEnv(); });
afterAll(async () => { await env?.close(); });

const keys = secretKeys(`v1:${randomBytes(32).toString('hex')}`);
const CUSTOMER_PHONE = '+919848000002';
const RIDER_PHONE = '+919000000004';

interface World { counter: string; rider: string; kot: string; inactiveRider: string; customer: string; session: string; order: string; displayCode: string; assignment: string; prepaidSession: string; prepaidOrder: string; prepaidAttempt: string; prepaidAssignment: string }
let seq = 0;
async function world(db: Kysely<DB>): Promise<World> {
  const w = { counter: uuidv7(), rider: uuidv7(), kot: uuidv7(), inactiveRider: uuidv7(), customer: uuidv7(), session: uuidv7(), order: uuidv7(), assignment: uuidv7(),
    prepaidSession: uuidv7(), prepaidOrder: uuidv7(), prepaidAttempt: uuidv7(), prepaidAssignment: uuidv7(), displayCode: '' };
  const n = ++seq;
  const ph = (k: number) => `+9190${String(n).padStart(4, '0')}${String(k).padStart(4, '0')}`;
  w.displayCode = `NLG-260101-${String(100 + n * 2)}`;
  const tok = (id: string) => issueStatusToken(keys, id).hash;
  await sql`INSERT INTO staff_users (id, name, phone_e164, role, pin_hash, is_active) VALUES
    (${w.counter}, 'Counter', ${ph(1)}, 'COUNTER', 'x', true), (${w.rider}, 'Ravi Kumar', ${ph(2)}, 'DELIVERY_BOY', 'x', true),
    (${w.kot}, 'Kitchen', ${ph(3)}, 'KOT', 'x', true), (${w.inactiveRider}, 'Old Rider', ${ph(4)}, 'DELIVERY_BOY', 'x', false)`.execute(db);
  await sql`INSERT INTO customers (id, phone_e164) VALUES (${w.customer}, ${ph(9)})`.execute(db);
  await sql`INSERT INTO checkout_sessions (id, status, menu_version, expires_at) VALUES
    (${w.session}, 'LOCKED', 1, now() + interval '30 min'), (${w.prepaidSession}, 'LOCKED', 1, now() + interval '30 min')`.execute(db);
  const addr = JSON.stringify({ line1: 'Flat 12 Sai Residency', landmark: 'Near Clock Tower', locality: 'Ramagiri' });
  await sql`INSERT INTO orders (id, display_code, area_tag, checkout_session_id, status_token, customer_id, customer_name, customer_phone_e164,
      delivery_address_json, items_snapshot_json, total_paise, payment_mode, status, subtotal_paise, taxable_value_paise, cgst_paise, sgst_paise) VALUES
    (${w.order}, ${w.displayCode}, 'Ramagiri', ${w.session}, ${tok(w.order)}, ${w.customer}, 'Lakshmi Devi', ${CUSTOMER_PHONE}, ${addr}::jsonb, '[]', 42300, 'COD', 'DISPATCHED', 40286, 40286, 1007, 1007),
    (${w.prepaidOrder}, ${`NLG-260101-${String(101 + n * 2)}`}, 'Core', ${w.prepaidSession}, ${tok(w.prepaidOrder)}, ${w.customer}, 'Lakshmi Devi', ${CUSTOMER_PHONE}, ${addr}::jsonb, '[]', 20000, 'PREPAID', 'DISPATCHED', 19048, 19048, 476, 476)`.execute(db);
  await sql`INSERT INTO payment_attempts (id, purpose, checkout_session_id, gateway_order_id, amount_paise, status, expires_at) VALUES
    (${w.prepaidAttempt}, 'CHECKOUT_PREPAID', ${w.prepaidSession}, ${`GO-${w.prepaidAttempt.slice(-12)}`}, 20000, 'CAPTURED', now() + interval '15 min')`.execute(db);
  await sql`INSERT INTO delivery_assignments (id, order_id, rider_id, status, otp_hash, otp_salt, otp_expires_at, otp_ciphertext) VALUES
    (${w.assignment}, ${w.order}, ${w.rider}, 'ASSIGNED', 'h', 's', now() + interval '60 min', 'c'),
    (${w.prepaidAssignment}, ${w.prepaidOrder}, ${w.rider}, 'ASSIGNED', 'h', 's', now() + interval '60 min', 'c')`.execute(db);
  return w;
}

const tx = <T>(fn: (t: TxCtx) => Promise<T>, ports = fakePorts()) => runTransition(env.db, ports, fn);
const withOrder = <T>(orderId: string, fn: (t: TxCtx) => Promise<T>, ports = fakePorts()) => tx(async (t) => { await lockRows(t, 'orders', [orderId]); return fn(t); }, ports);
async function rule(p: Promise<unknown>): Promise<string> {
  try { await p; return 'ok'; } catch (e) {
    if (e instanceof InvariantViolation) return e.rule;
    const c = (e as { code?: string; detail?: string }); return c.detail ? `${c.code}:${c.detail}` : String(c.code ?? e);
  }
}
const outboxRow = async (id: string) => (await sql<{ dedup_key: string; template_name: string; template_vars_json: { body: unknown[]; button?: string }; recipient_phone: string; status: string; order_id: string | null; assignment_id: string | null }>`
  SELECT dedup_key, template_name, template_vars_json, recipient_phone, status, order_id, assignment_id FROM notification_outbox WHERE id = ${id}`.execute(env.db)).rows[0];

describe('outbox writer (BD-24, BD-48)', () => {
  let w: World;
  beforeAll(async () => { w = await world(env.db); });
  const wa3 = (resendCount: number) => ({ message: 'WA3' as const, orderId: w.order, assignmentId: w.assignment, displayCode: w.displayCode,
    to: CUSTOMER_PHONE, riderName: 'Ravi Kumar', riderPhone: RIDER_PHONE, resendCount });

  it('WA #3 carries no handover PIN (Meta refuses codes in utility templates, BD-111): order, rider, rider phone and the status link marker', async () => {
    const { id, inserted } = await withOrder(w.order, (t) => enqueueWa(t, keys, wa3(0)));
    expect(inserted).toBe(true);
    const row = await outboxRow(id);
    expect(row).toMatchObject({ template_name: 'out_for_delivery_dispatch', recipient_phone: CUSTOMER_PHONE, status: 'PENDING', order_id: w.order, assignment_id: w.assignment, dedup_key: `assign:${w.assignment}:wa3:r0` });
    expect(row?.template_vars_json).toEqual({ body: [w.displayCode, 'Ravi Kumar', '9000000004'], button: 'STATUS_LINK' });
  });

  it('dedup: the same WA #3 again is a no-op (same row); a resend (count+1) is a new message', async () => {
    const first = await withOrder(w.order, (t) => enqueueWa(t, keys, wa3(0)));
    expect(first.inserted).toBe(false);
    const resend = await withOrder(w.order, (t) => enqueueWa(t, keys, wa3(1)));
    expect(resend.inserted).toBe(true);
    expect((await outboxRow(resend.id))?.dedup_key).toBe(`assign:${w.assignment}:wa3:r1`);
  });

  it('BD-163: the handover PIN message seals the 4-digit PIN, goes to the customer, one row per PIN (dedup assign:{id}:pin:r{n})', async () => {
    const pin = (resendCount: number, p = '4821') => ({ message: 'WA3_PIN' as const, orderId: w.order, assignmentId: w.assignment, displayCode: w.displayCode, to: CUSTOMER_PHONE, pin: p, resendCount });
    const r = await withOrder(w.order, (t) => enqueueWa(t, keys, pin(0)));
    const row = await outboxRow(r.id);
    expect(row).toMatchObject({ template_name: 'delivery_handover_pin', recipient_phone: CUSTOMER_PHONE, order_id: w.order, assignment_id: w.assignment, dedup_key: `assign:${w.assignment}:pin:r0` });
    expect(JSON.stringify(row)).not.toMatch(/4821/);
    const p = row?.template_vars_json.body[0];
    expect(row?.template_vars_json.body).toHaveLength(1);
    expect(row?.template_vars_json.button).toBeUndefined(); // the copy-code button is filled by the adapter, never a status link
    expect(isSealed(p) && open(keys, p, OUTBOX_SEAL_PURPOSE)).toBe('4821');
    expect(await withOrder(w.order, (t) => enqueueWa(t, keys, pin(0)))).toEqual({ id: r.id, inserted: false });
    const resend = await withOrder(w.order, (t) => enqueueWa(t, keys, pin(1, '0937')));
    expect((await outboxRow(resend.id))?.dedup_key).toBe(`assign:${w.assignment}:pin:r1`);
    for (const bad of ['482', '48210', 'abcd']) expect(await rule(withOrder(w.order, (t) => enqueueWa(t, keys, pin(2, bad))))).toBe('OUTBOX_INPUT');
    expect(await rule(withOrder(w.order, (t) => enqueueWa(t, keys, pin(4))))).toBe('OUTBOX_INPUT');
    expect(await rule(tx((t) => enqueueWa(t, keys, pin(2))))).toBe('PARENT_LOCK_REQUIRED');
  });

  it('returning_cod_otp: the 6-digit OTP is sealed and never stored; one row per OTP, dedup_key cod_otp:{otpId} (C1:L181)', async () => {
    const otpId = uuidv7();
    const i = { message: 'COD_OTP' as const, checkoutSessionId: w.session, otpId, otp: '619204', to: CUSTOMER_PHONE };
    const r = await tx(async (t) => { await lockRows(t, 'checkout_sessions', [w.session]); return enqueueWa(t, keys, i); });
    const row = await outboxRow(r.id);
    expect(row?.template_name).toBe('returning_cod_otp');
    expect(JSON.stringify(row)).not.toMatch(/619204/);
    const otpParam = row?.template_vars_json.body[0];
    expect(isSealed(otpParam)).toBe(true);
    if (isSealed(otpParam)) expect(open(keys, otpParam, OUTBOX_SEAL_PURPOSE)).toBe('619204'); // opens with the key (outbox-secrets)
    expect(row?.order_id).toBeNull();
    expect(row?.dedup_key).toBe(`cod_otp:${otpId}`);
    const again = await tx(async (t) => { await lockRows(t, 'checkout_sessions', [w.session]); return enqueueWa(t, keys, i); });
    expect(again).toEqual({ id: r.id, inserted: false });
  });

  it('WA #1a / WA #4 carry the status link as a marker only: the status token is never in the outbox (BD-48)', async () => {
    const { token } = issueStatusToken(keys, w.prepaidOrder);
    const a = await withOrder(w.prepaidOrder, (t) => enqueueWa(t, keys, { message: 'WA1A', orderId: w.prepaidOrder, displayCode: 'NLG-260101-001', totalPaise: 42350, to: CUSTOMER_PHONE }));
    const d = await withOrder(w.prepaidOrder, (t) => enqueueWa(t, keys, { message: 'WA4', orderId: w.prepaidOrder, displayCode: 'NLG-260101-001', to: CUSTOMER_PHONE }));
    const ra = await outboxRow(a.id);
    expect(ra?.template_vars_json).toEqual({ body: ['423.50', 'NLG-260101-001'], button: 'STATUS_LINK' });
    expect((await outboxRow(d.id))?.template_vars_json).toEqual({ body: ['NLG-260101-001'], button: 'STATUS_LINK' });
    const all = await sql<{ j: string }>`SELECT template_vars_json::text AS j FROM notification_outbox`.execute(env.db);
    for (const r of all.rows) expect(r.j).not.toContain(token);
  });

  it('WA #2 refund / neutral, and the rider message, use the documented parameter order (LAUNCH:L52, L55)', async () => {
    const r = await withOrder(w.prepaidOrder, (t) => enqueueWa(t, keys, { message: 'WA2_REFUND', orderId: w.prepaidOrder, displayCode: 'NLG-260101-001', reason: 'COUNTER_REJECTED', refundPaise: 42300, to: CUSTOMER_PHONE }));
    expect((await outboxRow(r.id))?.template_vars_json.body).toEqual(['NLG-260101-001', 'Order could not be fulfilled', 'Full refund of ₹423 has been initiated to your original payment method.']);
    const b = await withOrder(w.order, (t) => enqueueWa(t, keys, { message: 'BOY_WA', orderId: w.order, assignmentId: w.assignment, displayCode: w.displayCode, areaTag: 'Ramagiri', paymentMode: 'COD', totalPaise: 42300, to: RIDER_PHONE }));
    expect((await outboxRow(b.id))?.template_vars_json.body).toEqual([w.displayCode, 'Ramagiri', 'COD ₹423']);
  });

  it('refuses bad input before writing: non-Indian recipient, a 4th resend, a 5-digit OTP', async () => {
    expect(await rule(withOrder(w.order, (t) => enqueueWa(t, keys, { ...wa3(2), to: '+15551234567' })))).toBe('OUTBOX_INPUT');
    expect(await rule(withOrder(w.order, (t) => enqueueWa(t, keys, wa3(4))))).toBe('OUTBOX_INPUT');
    expect(await rule(tx(async (t) => { await lockRows(t, 'checkout_sessions', [w.session]); return enqueueWa(t, keys, { message: 'COD_OTP', checkoutSessionId: w.session, otpId: uuidv7(), otp: '61920', to: CUSTOMER_PHONE }); }))).toBe('OUTBOX_INPUT');
  });

  it('needs the parent lock (orders for order messages, checkout_sessions for the COD OTP)', async () => {
    expect(await rule(tx((t) => enqueueWa(t, keys, wa3(2))))).toBe('PARENT_LOCK_REQUIRED');
    expect(await rule(withOrder(w.order, (t) => enqueueWa(t, keys, { message: 'COD_OTP', checkoutSessionId: w.session, otpId: uuidv7(), otp: '619204', to: CUSTOMER_PHONE })))).toBe('PARENT_LOCK_REQUIRED');
  });

  it('a rolled-back command leaves no outbox row', async () => {
    await expect(withOrder(w.order, async (t) => { await enqueueWa(t, keys, wa3(3)); throw new Error('boom'); })).rejects.toThrow('boom');
    expect((await sql`SELECT 1 FROM notification_outbox WHERE dedup_key = ${`assign:${w.assignment}:wa3:r3`}`.execute(env.db)).rows).toHaveLength(0);
  });
});

describe('status token (BD-36)', () => {
  it('the orders row never holds the issued token, and a ?t= lookup by its hash finds exactly that order', async () => {
    const w = await world(env.db);
    const { token } = issueStatusToken(keys, w.order);
    const row = (await sql<{ status_token: string }>`SELECT status_token FROM orders WHERE id = ${w.order}`.execute(env.db)).rows[0];
    expect(row?.status_token).not.toBe(token);
    expect(row?.status_token).toBe(hashStatusToken(token));
    const hit = await sql<{ id: string }>`SELECT id FROM orders WHERE status_token = ${hashStatusToken(token)}`.execute(env.db);
    expect(hit.rows.map((r) => r.id)).toEqual([w.order]);
    expect((await sql`SELECT id FROM orders WHERE status_token = ${token}`.execute(env.db)).rows).toHaveLength(0);
  });
});

describe('display code allocator (D-09, IST, rank 7)', () => {
  const inSession = <T>(fn: (t: TxCtx) => Promise<T>) => tx(async (t) => { const s = uuidv7();
    await sql`INSERT INTO checkout_sessions (id, status, menu_version, expires_at) VALUES (${s}, 'LOCKED', 1, now() + interval '30 min')`.execute(t.trx);
    await lockRows(t, 'checkout_sessions', [s]); return fn(t); });

  it('numbers orders per IST day from 001, and the IST midnight (18:30 UTC) starts a new day', async () => {
    const before = new Date('2027-03-04T18:29:59.999Z'); // 23:59:59.999 IST on 4 Mar
    const after = new Date('2027-03-04T18:30:00.000Z'); // 00:00 IST on 5 Mar
    expect(await inSession((t) => allocateDisplayCode(t, before))).toBe('NLG-270304-001');
    expect(await inSession((t) => allocateDisplayCode(t, before))).toBe('NLG-270304-002');
    expect(await inSession((t) => allocateDisplayCode(t, after))).toBe('NLG-270305-001');
  });

  it('50 concurrent orders get 50 distinct, gap-free numbers', async () => {
    const at = new Date('2027-05-01T06:00:00Z');
    const codes = await Promise.all(Array.from({ length: 50 }, () => inSession((t) => allocateDisplayCode(t, at))));
    expect(new Set(codes).size).toBe(50);
    expect(codes.map((c) => Number(c.slice(-3))).sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it('a rolled-back order releases nothing it should keep: the next order reuses the number (no gaps from failures)', async () => {
    const at = new Date('2027-06-01T06:00:00Z');
    expect(await inSession((t) => allocateDisplayCode(t, at))).toBe('NLG-270601-001');
    await expect(inSession(async (t) => { await allocateDisplayCode(t, at); throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await inSession((t) => allocateDisplayCode(t, at))).toBe('NLG-270601-002');
  });

  it('needs the checkout session lock', async () => {
    expect(await rule(tx((t) => allocateDisplayCode(t)))).toBe('PARENT_LOCK_REQUIRED');
  });
});

describe('DB-22 cross-table guards', () => {
  let w: World;
  beforeAll(async () => { w = await world(env.db); });

  it('COD settlement: only for a COD order, expecting exactly the order total; a repeat is a no-op', async () => {
    expect(await rule(withOrder(w.prepaidOrder, (t) => createCodSettlement(t, w.prepaidOrder)))).toBe('SETTLEMENT_ONLY_FOR_COD');
    expect(await withOrder(w.order, (t) => createCodSettlement(t, w.order))).toEqual({ inserted: true });
    expect(await withOrder(w.order, (t) => createCodSettlement(t, w.order))).toEqual({ inserted: false });
    const s = (await sql<{ expected_paise: number; status: string }>`SELECT expected_paise, status FROM cod_settlements WHERE order_id = ${w.order}`.execute(env.db)).rows[0];
    expect(s).toEqual({ expected_paise: 42300, status: 'UNCOLLECTED' });
  });

  it('rider: an active DELIVERY_BOY passes; another role or an inactive rider is refused; unknown is NOT_FOUND', async () => {
    expect(await rule(tx((t) => assertAssignableRider(t, w.rider)))).toBe('ok');
    expect(await rule(tx((t) => assertAssignableRider(t, w.kot)))).toBe('VALIDATION_ERROR:RIDER_NOT_ELIGIBLE');
    expect(await rule(tx((t) => assertAssignableRider(t, w.inactiveRider)))).toBe('VALIDATION_ERROR:RIDER_NOT_ELIGIBLE');
    expect(await rule(tx((t) => assertAssignableRider(t, uuidv7())))).toBe('NOT_FOUND:rider');
  });

  it('cash ledger: amount is the settlement expected_paise (never a caller value); a repeat returns the live row', async () => {
    const withCod = <T>(fn: (t: TxCtx) => Promise<T>) => withOrder(w.order, async (t) => { await lockRows(t, 'cod_settlements', [w.order]); return fn(t); });
    const first = await withCod((t) => recordCashPendingHandover(t, w.assignment));
    expect(first).toMatchObject({ amountPaise: 42300, inserted: true });
    expect(await withCod((t) => recordCashPendingHandover(t, w.assignment))).toEqual({ ...first, inserted: false });
    const row = (await sql<{ rider_id: string; amount_paise: number; status: string }>`SELECT rider_id, amount_paise, status FROM cash_handover_ledger WHERE id = ${first.id}`.execute(env.db)).rows[0];
    expect(row).toEqual({ rider_id: w.rider, amount_paise: 42300, status: 'PENDING_HANDOVER' });
  });

  it('cash ledger: refused for a Prepaid order and without the settlement lock', async () => {
    expect(await rule(withOrder(w.prepaidOrder, async (t) => { await lockRows(t, 'cod_settlements', [w.prepaidOrder]); return recordCashPendingHandover(t, w.prepaidAssignment); }))).toBe('CASH_ONLY_FOR_COD');
    expect(await rule(withOrder(w.order, (t) => recordCashPendingHandover(t, w.assignment)))).toBe('PARENT_LOCK_REQUIRED');
  });

  it('cash ledger: refused for a Prepaid order even if a (corrupt) settlement row exists for it', async () => {
    const x = await world(env.db);
    await sql`INSERT INTO cod_settlements (order_id, expected_paise, status) VALUES (${x.prepaidOrder}, 20000, 'CASH_COLLECTED')`.execute(env.db);
    expect(await rule(withOrder(x.prepaidOrder, async (t) => { await lockRows(t, 'cod_settlements', [x.prepaidOrder]); return recordCashPendingHandover(t, x.prepaidAssignment); }))).toBe('CASH_ONLY_FOR_COD');
  });

  it('cash ledger: ACKNOWLEDGED needs the acknowledging staff; DISPUTED closes the live row; nothing live afterwards', async () => {
    expect(await rule(tx((t) => setCashLedgerStatus(t, w.order, 'ACKNOWLEDGED')))).toBe('CASH_ACK_EVIDENCE');
    await tx((t) => setCashLedgerStatus(t, w.order, 'ACKNOWLEDGED', w.counter));
    const r = (await sql<{ status: string; acknowledged_by: string; ack: boolean }>`SELECT status, acknowledged_by, acknowledged_at IS NOT NULL AS ack FROM cash_handover_ledger WHERE order_id = ${w.order}`.execute(env.db)).rows[0];
    expect(r).toEqual({ status: 'ACKNOWLEDGED', acknowledged_by: w.counter, ack: true });
    expect(await rule(tx((t) => setCashLedgerStatus(t, w.order, 'ACKNOWLEDGED', w.counter)))).toBe('VERSION_CONFLICT:cash_handover_ledger changed concurrently');
    await tx((t) => setCashLedgerStatus(t, w.order, 'DISPUTED'));
    expect(await rule(tx((t) => setCashLedgerStatus(t, w.order, 'DISPUTED')))).toBe('CASH_LEDGER');
  });

  it('refund: REFUND_DUE for the full captured amount, STANDARD, deterministic refund_id; a repeat returns the same row', async () => {
    const r = await withOrder(w.prepaidOrder, (t) => createRefundDue(t, { paymentAttemptId: w.prepaidAttempt, orderId: w.prepaidOrder, reason: 'COUNTER_REJECTED' }));
    expect(r).toMatchObject({ refundId: refundIdFor(w.prepaidAttempt), amountPaise: 20000, inserted: true });
    expect(r.refundId).toMatch(/^rf_[0-9a-f]{32}$/);
    const again = await withOrder(w.prepaidOrder, (t) => createRefundDue(t, { paymentAttemptId: w.prepaidAttempt, orderId: w.prepaidOrder, reason: 'COUNTER_REJECTED' }));
    expect(again).toEqual({ ...r, inserted: false });
    const row = (await sql<{ status: string; refund_speed: string; amount_paise: number }>`SELECT status, refund_speed, amount_paise FROM refund_ledger WHERE id = ${r.id}`.execute(env.db)).rows[0];
    expect(row).toEqual({ status: 'REFUND_DUE', refund_speed: 'STANDARD', amount_paise: 20000 });
  });

  it('refund: never more than captured, never zero, never for an uncaptured attempt or another order\'s attempt', async () => {
    const mk = async (status: string, amount = 5000) => {
      const id = uuidv7();
      await sql`INSERT INTO payment_attempts (id, purpose, order_id, gateway_order_id, amount_paise, status, expires_at)
                VALUES (${id}, 'DOORSTEP_COD_UPI', ${w.order}, ${`GD-${id.slice(-12)}`}, ${amount}, ${status}, now() + interval '15 min')`.execute(env.db);
      return id;
    };
    const cap = await mk('CAPTURED');
    const refund = (paymentAttemptId: string, orderId: string | null, amountPaise?: number) =>
      withOrder(w.order, (t) => createRefundDue(t, { paymentAttemptId, orderId, reason: 'DOORSTEP_DUPLICATE_QR', ...(amountPaise === undefined ? {} : { amountPaise }) }));
    expect(await rule(refund(cap, w.order, 5001))).toBe('REFUND_EXCEEDS_CAPTURED');
    expect(await rule(refund(cap, w.order, 0))).toBe('REFUND_EXCEEDS_CAPTURED');
    expect(await rule(refund(await mk('PENDING'), w.order))).toBe('REFUND_NOT_CAPTURED');
    expect(await rule(refund(cap, w.prepaidOrder))).toBe('REFUND_ATTEMPT_NOT_OF_ORDER');
    expect(await refund(cap, w.order, 4999)).toMatchObject({ amountPaise: 4999, inserted: true });
    expect(await rule(refund(await mk('LATE_CAPTURED'), null))).toBe('ok');
    expect(await rule(tx((t) => createRefundDue(t, { paymentAttemptId: cap, orderId: w.order, reason: 'x' })))).toBe('PARENT_LOCK_REQUIRED');
  });
});

describe('print writer (SM7, E25/BD-07c, zero PII on kitchen slips)', () => {
  let w: World;
  beforeAll(async () => { w = await world(env.db); });
  const kot = (payload: string, jobType: 'KOT_SLIP' | 'KOT_REPRINT' = 'KOT_SLIP', printerRole: 'KITCHEN_KOT' | 'COUNTER_BILL' = 'KITCHEN_KOT') =>
    withOrder(w.order, (t) => enqueuePrint(t, { orderId: w.order, printerRole, jobType, payload }));

  it.each([
    ['the customer name', 'Order NLG-260101-001\nfor LAKSHMI DEVI\n1 x BIRYANI'],
    ['the phone, even spaced out', 'Call 98480 00002 if late'],
    ['an address part', '1 x BIRYANI\nnear clock tower'],
  ])('a KOT slip containing %s is refused (KOT_PII), on either printer (E26 copies too)', async (_w, payload) => {
    expect(await rule(kot(payload))).toBe('KOT_PII');
    expect(await rule(kot(payload, 'KOT_REPRINT', 'COUNTER_BILL'))).toBe('KOT_PII');
  });

  it('whole words only, and text the restaurant prints anyway is not a leak (BD-59, BD-74)', async () => {
    const o = (await world(env.db)).order;
    await sql`UPDATE orders SET customer_name = 'Pal', delivery_address_json = delivery_address_json || '{"house_no":"042"}' WHERE id = ${o}`.execute(env.db);
    const put = (payload: string, publicText?: string[]) => rule(withOrder(o, (t) => enqueuePrint(t, { orderId: o, printerRole: 'KITCHEN_KOT', jobType: 'KOT_REPRINT', payload, ...(publicText ? { publicText } : {}) })));
    expect(await put('1 x PALAK PANEER')).toBe('ok');
    expect(await put('1 x BIRYANI FOR PAL')).toBe('KOT_PII');
    expect(await put('Order NLG-261210-042')).toBe('KOT_PII');
    expect(await put('Order NLG-261210-042', ['NLG-261210-042'])).toBe('ok');
  });

  it('the payload is stored as Base64 bytes (C1:L452); a string that is not bytes is refused', async () => {
    const o = (await world(env.db)).order;
    const put = (payload: string) => withOrder(o, (t) => enqueuePrint(t, { orderId: o, printerRole: 'COUNTER_BILL', jobType: 'REPRINT', payload }));
    const { id } = await put('\x1B@Bill\x1DVB\x00');
    const row = (await sql<{ p: string }>`SELECT payload_escpos AS p FROM print_jobs WHERE id = ${id}`.execute(env.db)).rows[0]!;
    expect(Buffer.from(row.p, 'base64').toString('latin1')).toBe('\x1B@Bill\x1DVB\x00');
    expect(await rule(put('తెలుగు'))).toBe('PRINT_PAYLOAD');
  });

  it('the area tag may appear (NFR §6.4 prints "Area : RAMAGIRI") even when it equals the address locality', async () => {
    const o = (await world(env.db)).order;
    expect(await rule(withOrder(o, (t) => enqueuePrint(t, { orderId: o, printerRole: 'KITCHEN_KOT', jobType: 'KOT_SLIP', payload: 'Area  : RAMAGIRI\n1 x BIRYANI' })))).toBe('ok');
  });

  it('a clean KOT is queued once (uq_print_kot_slip); the job id is pushed to the print agent only after commit', async () => {
    const ports = fakePorts();
    const first = await kot('Order NLG-260101-001\nArea RAMAGIRI\n1 x CHICKEN DUM BIRYANI [FULL]');
    expect(first.inserted).toBe(true);
    const again = await withOrder(w.order, (t) => enqueuePrint(t, { orderId: w.order, printerRole: 'KITCHEN_KOT', jobType: 'KOT_SLIP', payload: 'x2' }), ports);
    expect(again).toEqual({ id: first.id, inserted: false });
    expect(ports.log).toEqual([]);
    const bill = await withOrder(w.order, (t) => enqueuePrint(t, { orderId: w.order, printerRole: 'COUNTER_BILL', jobType: 'ORDER_BILL', payload: 'Bill for Lakshmi Devi, +919848000002' }), ports);
    expect(ports.log).toEqual([`print:${bill.id}`]); // bills may carry the customer's details
  });

  it('a rolled-back command pushes nothing; a job type on the wrong printer is INVALID_PRINTER_ROLE', async () => {
    const ports = fakePorts();
    await expect(withOrder(w.order, async (t) => { await enqueuePrint(t, { orderId: w.order, printerRole: 'COUNTER_BILL', jobType: 'REPRINT', payload: 'r' }); throw new Error('boom'); }, ports)).rejects.toThrow('boom');
    expect(ports.log).toEqual([]);
    expect(await rule(withOrder(w.order, (t) => enqueuePrint(t, { orderId: w.order, printerRole: 'COUNTER_BILL', jobType: 'KOT_CANCEL_SLIP', payload: 'c' })))).toBe('ok'); // E26 (C1:L1025)
    expect(await rule(withOrder(w.order, (t) => enqueuePrint(t, { orderId: w.order, printerRole: 'KITCHEN_KOT', jobType: 'ORDER_BILL', payload: 'b' })))).toBe('INVALID_PRINTER_ROLE:ORDER_BILL on KITCHEN_KOT');
    expect(await rule(tx((t) => enqueuePrint(t, { orderId: w.order, printerRole: 'COUNTER_BILL', jobType: 'REPRINT', payload: 'r' })))).toBe('PARENT_LOCK_REQUIRED');
  });

  it('E25: skips only PENDING/FAILED KOT jobs, queues exactly one cancel slip if a KOT already printed, and is idempotent', async () => {
    const o = (await world(env.db)).order;
    const ins = async (job_type: string, status: string, printer_role = 'KITCHEN_KOT') => { const id = uuidv7();
      await sql`INSERT INTO print_jobs (id, order_id, job_type, printer_role, payload_escpos, status) VALUES (${id}, ${o}, ${job_type}, ${printer_role}, 'p', ${status})`.execute(env.db); return id; };
    const pending = await ins('KOT_SLIP', 'PENDING');
    const printed = await ins('KOT_REPRINT', 'PRINTED');
    const failedCopy = await ins('KOT_REPRINT', 'FAILED', 'COUNTER_BILL');
    const bill = await ins('ORDER_BILL', 'PENDING', 'COUNTER_BILL');
    const plan = await withOrder(o, (t) => applyKotCancel(t, o, () => 'CANCEL NLG-260101-001'));
    expect(plan.skipJobIds.sort()).toEqual([pending, failedCopy].sort());
    expect(plan.enqueueCancelSlip).toBe(true);
    const st = async (id: string) => (await sql<{ status: string }>`SELECT status FROM print_jobs WHERE id = ${id}`.execute(env.db)).rows[0]?.status;
    expect([await st(pending), await st(printed), await st(failedCopy), await st(bill)]).toEqual(['STALE_SKIPPED', 'PRINTED', 'STALE_SKIPPED', 'PENDING']);
    const again = await withOrder(o, (t) => applyKotCancel(t, o, () => 'CANCEL NLG-260101-001'));
    expect(again.cancelJobId).toBe(plan.cancelJobId);
    expect((await sql`SELECT 1 FROM print_jobs WHERE order_id = ${o} AND job_type = 'KOT_CANCEL_SLIP'`.execute(env.db)).rows).toHaveLength(1);
  });

  it('E25: nothing printed yet → no cancel slip at all', async () => {
    const o = (await world(env.db)).order;
    await sql`INSERT INTO print_jobs (id, order_id, job_type, printer_role, payload_escpos, status) VALUES (${uuidv7()}, ${o}, 'KOT_SLIP', 'KITCHEN_KOT', 'p', 'PENDING')`.execute(env.db);
    const plan = await withOrder(o, (t) => applyKotCancel(t, o, () => 'CANCEL'));
    expect(plan).toMatchObject({ enqueueCancelSlip: false, cancelJobId: null });
  });
});
