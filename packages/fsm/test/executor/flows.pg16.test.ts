// Slice 1.10c — the command executor end to end on live PG16 as app_runtime (BD-49). Flows from C1: prepaid
// happy path (SM1→SM2→SM3→SM4), returning-customer COD with OTP (C1:L181–183), offline COD handover (RT-04,
// BD-43j), delivery failure with refund (C1:L295, Invariant 9), E5 reassign (C1:L355), PRINTER_KOT cancel
// (E25, BD-07c), switch-to-COD late capture (C1:L233). Every command runs under the BD-07b lock tracker, so a
// rank violation anywhere in a cascade fails these tests.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import { adminQuery } from '../../../db/test/support/pg16.js';
import { ASSIGNMENT_PIN_PURPOSE, executeCommand, type Command, type ExecutorDeps, type ExecResult, type Facts } from '../../src/executor/index.js';
import { secretKeys, open, isSealed, issueStatusToken, verifyCode, OUTBOX_SEAL_PURPOSE } from '../../src/effects/index.js';
import { GatewayError } from '../../src/gateway/index.js';
import { gatewayEnv, fakePorts, fakeSlips, uuidv7, type GatewayEnv, type FakePorts } from '../gateway/support.js';

let env: GatewayEnv;
const keys = secretKeys(`v1:${randomBytes(32).toString('hex')}`);
const COUNTER = uuidv7();
const ADMIN = uuidv7();
const RIDER = uuidv7();
const RIDER2 = uuidv7();
const ZONE = uuidv7();

beforeAll(async () => {
  env = await gatewayEnv();
  await adminQuery(env.tdb, `INSERT INTO staff_users (id, name, phone_e164, role, pin_hash, is_active, is_on_duty) VALUES
    ($1, 'Counter', '+919000000001', 'COUNTER', 'x', true, false), ($2, 'Admin', '+919000000002', 'ADMIN', 'x', true, false),
    ($3, 'Ravi Kumar', '+919000000003', 'DELIVERY_BOY', 'x', true, true), ($4, 'Suresh', '+919000000004', 'DELIVERY_BOY', 'x', true, true)`, [COUNTER, ADMIN, RIDER, RIDER2]);
  await adminQuery(env.tdb, `INSERT INTO delivery_zones (id, name, zone_type, geojson) VALUES ($1, 'Core', 'RADIUS', '{}')`, [ZONE]);
});
afterAll(async () => { await env?.close(); });

const deps: ExecutorDeps = {
  keys,
  slips: fakeSlips,
};
const exec = (cmd: Command, ports: FakePorts = fakePorts()) => executeCommand(env.db, ports, deps, cmd);
const OPEN: Facts = { store: 'OPEN', stockValid: true, menuAndZoneCurrent: true, codAllowedByValue: true, openCodCap: 2, gstMode: 'INCLUSIVE' };
const PRICING = { subtotal_paise: 40000, packaging_fee_paise: 1000, delivery_fee_paise: 2000, taxable_value_paise: 40952, cgst_paise: 1024, sgst_paise: 1024, round_off_paise: 0, total_paise: 43000, gst_mode: 'INCLUSIVE' as const };
const ADDRESS = { label: 'Home', house_no: 'H.No 4-2-118', colony_or_street: 'Prakasham Bazar', landmark: 'Opposite SBI Main Branch', area_tag: 'Ramagiri', zone_id: ZONE };

let phoneSeq = 0;
const newPhone = () => `+9198${String(48_000_000 + ++phoneSeq).padStart(8, '0')}`;
async function code(p: Promise<unknown>): Promise<string> {
  try { await p; return 'ok'; } catch (e) {
    if (e instanceof GatewayError) return e.detail ? `${e.code}:${e.detail}` : e.code;
    throw e;
  }
}
const one = async <T>(q: string, v: unknown[] = []) => (await adminQuery(env.tdb, q, v)).rows[0] as T;
const all = async <T>(q: string, v: unknown[] = []) => (await adminQuery(env.tdb, q, v)).rows as T[];
const status = async (table: string, id: string) => (await one<{ status: string }>(`SELECT status FROM ${table} WHERE ${table === 'cod_settlements' ? 'order_id' : 'id'} = $1`, [id]))?.status;
const created = (r: ExecResult, machine: string) => r.transitions.find((t) => t.machine === machine && t.from === null)?.id ?? '';

/** QR → cart → details → zone check: a session at PAYMENT_METHOD for `phone`. */
async function toPaymentMethod(phone: string, name = 'Lakshmi Devi'): Promise<string> {
  const sid = (await exec({ machine: 'checkout', id: null, event: 'QR_SCANNED', actor: 'CUSTOMER', data: { menuVersion: 1 } })).id;
  await exec({ machine: 'checkout', id: sid, event: 'UPDATE_CART', actor: 'CUSTOMER', data: { cart: [{ item_id: 'biryani', qty: 1 }] } });
  await exec({ machine: 'checkout', id: sid, event: 'PROCEED_DETAILS', actor: 'CUSTOMER', facts: OPEN });
  await exec({ machine: 'checkout', id: sid, event: 'SUBMIT_DETAILS', actor: 'CUSTOMER', facts: { dpdpConsent: true },
    data: { customerName: name, phone, address: ADDRESS, dpdpConsentVersion: 'v1' } });
  const r = await exec({ machine: 'checkout', id: sid, event: 'BOUNDARY_PASSED', actor: 'SYSTEM', facts: { insideZone: true, store: 'OPEN' }, data: { zoneId: ZONE } });
  expect(r.status).toBe('PAYMENT_METHOD');
  return sid;
}

/** PAYMENT_METHOD → Prepaid → Cashfree session → captured. Returns the attempt and the created order. */
async function payPrepaid(sid: string, ports?: FakePorts, facts: Facts = OPEN): Promise<{ attempt: string; order: string; result: ExecResult }> {
  const sel = await exec({ machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: OPEN, data: { pricing: PRICING } });
  const attempt = sel.externals.find((x) => x.call === 'CF_CREATE_ORDER')?.id ?? '';
  await exec({ machine: 'payment', id: attempt, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' });
  const result = await exec({ machine: 'payment', id: attempt, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', facts,
    data: { webhook: { amountPaise: 43000, cfPaymentId: `cfp_${attempt.slice(-8)}`, utr: '123456789012', rail: 'UPI' } } }, ports);
  return { attempt, order: created(result, 'order'), result };
}

async function pinFor(assignmentId: string): Promise<string> {
  // BD-111: WA #3 no longer carries the PIN; read it where route #14 does (delivery_assignments.otp_ciphertext).
  const row = await one<{ c: string }>(`SELECT otp_ciphertext AS c FROM delivery_assignments WHERE id = $1`, [assignmentId]);
  return open(keys, { enc: row.c }, ASSIGNMENT_PIN_PURPOSE);
}

/** BD-163: the PIN the WhatsApp PIN message for resend n will send (sealed in the outbox, BD-24). */
async function sealedPinOf(assignmentId: string, resend: number): Promise<string> {
  const row = await one<{ v: { body: unknown[] } }>(`SELECT template_vars_json AS v FROM notification_outbox WHERE dedup_key = $1`, [`assign:${assignmentId}:pin:r${resend}`]);
  const p = row.v.body[0];
  if (!isSealed(p) || row.v.body.length !== 1) throw new Error('PIN not sealed');
  return open(keys, p, OUTBOX_SEAL_PURPOSE);
}

let riderSeq = 0;
async function newRider(): Promise<string> {
  const id = uuidv7();
  await adminQuery(env.tdb, `INSERT INTO staff_users (id, name, phone_e164, role, pin_hash, is_active, is_on_duty) VALUES ($1, 'Rider', $2, 'DELIVERY_BOY', 'x', true, true)`, [id, `+9197${String(10_000_000 + ++riderSeq).padStart(8, '0')}`]);
  return id;
}

async function acceptAndDispatch(order: string, rider = RIDER): Promise<string> {
  await exec({ machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER });
  const r = await exec({ machine: 'order', id: order, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: COUNTER, data: { riderId: rider } });
  expect(r.status).toBe('DISPATCHED');
  return created(r, 'assignment');
}

describe('UPDATE_CART input (BD-67)', () => {
  it('stores the cart, the special instructions and the menu version it was priced against; an edit-back cart can clear the note', async () => {
    const sid = (await exec({ machine: 'checkout', id: null, event: 'QR_SCANNED', actor: 'CUSTOMER', data: { menuVersion: 1 } })).id;
    await exec({ machine: 'checkout', id: sid, event: 'UPDATE_CART', actor: 'CUSTOMER', data: { cart: [{ item_id: 'biryani', qty: 2 }], specialInstructions: 'less spicy', menuVersion: 4 } });
    expect(await one('SELECT cart_snapshot_json, special_instructions, menu_version FROM checkout_sessions WHERE id = $1', [sid]))
      .toEqual({ cart_snapshot_json: [{ item_id: 'biryani', qty: 2 }], special_instructions: 'less spicy', menu_version: 4 });
    await exec({ machine: 'checkout', id: sid, event: 'EDIT_BACK', actor: 'CUSTOMER' });
    await exec({ machine: 'checkout', id: sid, event: 'UPDATE_CART', actor: 'CUSTOMER', data: { cart: [{ item_id: 'biryani', qty: 1 }], specialInstructions: null } });
    expect(await one('SELECT special_instructions, menu_version FROM checkout_sessions WHERE id = $1', [sid])).toEqual({ special_instructions: null, menu_version: 4 });
  });
});

describe('F1 prepaid happy path', () => {
  it('capture locks the session and creates the order with a hashed token, the name from SUBMIT_DETAILS and integer tax split', async () => {
    const sid = await toPaymentMethod(newPhone());
    const ports = fakePorts();
    const { attempt, order, result } = await payPrepaid(sid, ports);
    expect(result.status).toBe('CAPTURED');
    expect(result.transitions.map((t) => `${t.machine}:${t.from ?? '*'}>${t.to}`)).toEqual(['payment:PENDING>CAPTURED', 'checkout:AWAITING_PAYMENT>LOCKED', 'order:*>ORDER_PLACED']);
    const o = await one<Record<string, unknown>>(`SELECT * FROM orders WHERE id = $1`, [order]);
    expect(o).toMatchObject({ status: 'ORDER_PLACED', payment_mode: 'PREPAID', customer_name: 'Lakshmi Devi', area_tag: 'Ramagiri', total_paise: 43000,
      taxable_value_paise: 40952, cgst_paise: 1024, sgst_paise: 1024, round_off_paise: 0, gst_mode: 'INCLUSIVE', checkout_session_id: sid });
    expect(o['display_code']).toMatch(/^NLG-\d{6}-001$/);
    expect(o['status_token']).toBe(issueStatusToken(keys, order).hash);
    expect(await one(`SELECT cf_payment_id, utr, payment_rail FROM payment_attempts WHERE id = $1`, [attempt])).toEqual({ cf_payment_id: `cfp_${attempt.slice(-8)}`, utr: '123456789012', payment_rail: 'UPI' });
    // events are appended last, in transition order, and pushed only after commit
    const ev = await all<{ aggregate: string; to_status: string; event_seq: string }>(`SELECT aggregate, to_status, event_seq::text FROM order_state_events WHERE txid = (SELECT txid FROM order_state_events WHERE aggregate_id = $1 AND to_status = 'ORDER_PLACED') ORDER BY order_state_events.event_seq`, [order]);
    expect(ev.map((e) => `${e.aggregate}:${e.to_status}`)).toEqual(['payment:CAPTURED', 'checkout:LOCKED', 'order:ORDER_PLACED']);
    expect(ports.log[0]).toBe('events:payment:CAPTURED,checkout:LOCKED,order:ORDER_PLACED');
    expect(ports.log).toContain('job:wa-dispatch');
    expect((await all(`SELECT 1 FROM notification_outbox WHERE order_id = $1 AND template_name = 'order_confirmed_prepaid'`, [order]))).toHaveLength(1);
  });

  it('the attempt gets a Cashfree id, the session outlives it by 5 minutes, and recon checks are scheduled (C2 §7.1)', async () => {
    const sid = await toPaymentMethod(newPhone());
    const sel = await exec({ machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: OPEN, data: { pricing: PRICING } });
    expect(sel.cookies).toEqual(['ngr_order_sess']);
    const attempt = sel.externals[0]?.id ?? '';
    const a = await one<{ gateway_order_id: string; amount_paise: number; status: string; slack: number }>(`
      SELECT gateway_order_id, amount_paise, pa.status, extract(epoch FROM s.expires_at - pa.expires_at)::int AS slack
        FROM payment_attempts pa JOIN checkout_sessions s ON s.id = pa.checkout_session_id WHERE pa.id = $1`, [attempt]);
    expect(a).toMatchObject({ amount_paise: 43000, status: 'INITIATED' });
    expect(a.slack).toBeGreaterThanOrEqual(300); // GREATEST(session expiry, attempt expiry + 5 m)
    expect(a.gateway_order_id).toBe(`CS-${sid.replaceAll('-', '').slice(-12)}-ATT1`);
    const ports = fakePorts();
    await exec({ machine: 'payment', id: attempt, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' }, ports);
    expect(ports.log.filter((l) => l === 'job:cf-recon')).toHaveLength(5); // +2, +5, +12, +21, +27 min (BD-109)
  });

  it('accept → KOT slip (no customer data), dispatch → keyed PIN, sealed WA #3, rider WA, bill; handover PIN → DELIVERED', async () => {
    const phone = newPhone();
    const { order } = await payPrepaid(await toPaymentMethod(phone));
    const ports = fakePorts();
    const acc = await exec({ machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER }, ports);
    expect(acc.status).toBe('KOT_PREPARING'); // PRINTER_KOT is the 0004 seed
    const kot = await one<{ id: string; payload_escpos: string }>(`SELECT id, payload_escpos FROM print_jobs WHERE order_id = $1 AND job_type = 'KOT_SLIP'`, [order]);
    const b64 = (s: string) => Buffer.from(s, 'base64').toString('latin1'); // C1:L452
    expect(b64(kot.payload_escpos)).toMatch(/^KOT NLG-/);
    expect(b64(kot.payload_escpos)).not.toMatch(/Lakshmi|SBI|98480/);
    expect(ports.log).toContain(`print:${kot.id}`);

    const disp = await exec({ machine: 'order', id: order, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: COUNTER, data: { riderId: RIDER } });
    const aid = created(disp, 'assignment');
    const pin = await pinFor(aid);
    expect(pin).toMatch(/^\d{4}$/);
    const a = await one<{ otp_hash: string; otp_salt: string; otp_ciphertext: string; rider_id: string }>(`SELECT otp_hash, otp_salt, otp_ciphertext, rider_id FROM delivery_assignments WHERE id = $1`, [aid]);
    expect(verifyCode(keys, 'handover_pin', aid, a.otp_salt, pin, a.otp_hash)).toBe(true);
    expect(JSON.stringify(a)).not.toContain(`"${pin}"`);
    expect(await all(`SELECT template_name, recipient_phone, dedup_key FROM notification_outbox WHERE assignment_id = $1 ORDER BY template_name`, [aid])).toEqual([
      { template_name: 'delivery_boy_assigned', recipient_phone: '+919000000003', dedup_key: `BOY_WA:${aid}` },
      { template_name: 'delivery_handover_pin', recipient_phone: phone, dedup_key: `assign:${aid}:pin:r0` }, // BD-163: the PIN by WhatsApp too
      { template_name: 'out_for_delivery_dispatch', recipient_phone: phone, dedup_key: `assign:${aid}:wa3:r0` },
    ]);
    expect(await sealedPinOf(aid, 0)).toBe(pin);
    expect(b64((await one<{ payload_escpos: string }>(`SELECT payload_escpos FROM print_jobs WHERE order_id = $1 AND job_type = 'ORDER_BILL'`, [order])).payload_escpos)).toContain('Lakshmi Devi');

    expect((await exec({ machine: 'assignment', id: aid, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: RIDER })).status).toBe('AWAITING_OTP');
    expect(await code(exec({ machine: 'assignment', id: aid, event: 'SUBMIT_OTP', actor: 'DELIVERY_BOY', actorId: RIDER2, data: { pin } }))).toBe('FORBIDDEN_ROLE:NOT_ASSIGNED_RIDER');
    const wrong = await exec({ machine: 'assignment', id: aid, event: 'SUBMIT_OTP', actor: 'DELIVERY_BOY', actorId: RIDER, data: { pin: pin === '0000' ? '0001' : '0000' } });
    expect(wrong).toMatchObject({ status: 'AWAITING_OTP', respond: 'INVALID_OTP' });
    expect(await one(`SELECT otp_attempts FROM delivery_assignments WHERE id = $1`, [aid])).toEqual({ otp_attempts: 1 });

    const done = fakePorts();
    const ok = await exec({ machine: 'assignment', id: aid, event: 'SUBMIT_OTP', actor: 'DELIVERY_BOY', actorId: RIDER, data: { pin } }, done);
    expect(ok.transitions.map((t) => `${t.machine}:${t.to}`)).toEqual(['assignment:COMPLETED', 'order:DELIVERED']);
    expect(await one(`SELECT status, delivered_at IS NOT NULL AS d FROM orders WHERE id = $1`, [order])).toEqual({ status: 'DELIVERED', d: true });
    expect(await one(`SELECT delivered_orders_count FROM customers WHERE phone_e164 = $1`, [phone])).toEqual({ delivered_orders_count: 1 });
    expect(done.log).toContain(`cache:cust:elig:${phone}`);
    expect(await all(`SELECT 1 FROM notification_outbox WHERE order_id = $1 AND template_name = 'order_delivered_feedback'`, [order])).toHaveLength(1);
  });

  it('BD-163: a Counter resend rotates the PIN and queues a new PIN message holding the new PIN (C1:L351)', async () => {
    const { order } = await payPrepaid(await toPaymentMethod(newPhone()));
    await exec({ machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER });
    const aid = created(await exec({ machine: 'order', id: order, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: COUNTER, data: { riderId: RIDER } }), 'assignment');
    const first = await pinFor(aid);
    await exec({ machine: 'assignment', id: aid, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: RIDER });
    const ports = fakePorts();
    expect((await exec({ machine: 'assignment', id: aid, event: 'COUNTER_RESEND_OTP', actor: 'COUNTER', actorId: COUNTER }, ports)).status).toBe('AWAITING_OTP');
    const second = await pinFor(aid);
    expect(await sealedPinOf(aid, 0)).toBe(first);
    expect(await sealedPinOf(aid, 1)).toBe(second);
    expect(await all(`SELECT dedup_key FROM notification_outbox WHERE assignment_id = $1 AND dedup_key LIKE '%:r1' ORDER BY dedup_key`, [aid]))
      .toEqual([{ dedup_key: `assign:${aid}:pin:r1` }, { dedup_key: `assign:${aid}:wa3:r1` }]);
    expect(ports.log.filter((l) => l === 'job:wa-dispatch')).toHaveLength(2); // WA #3 r1 and the PIN r1, each sent after commit
    // The PIN never reaches the event log in clear (CLAUDE.md §5)
    const ev = await all(`SELECT metadata_json FROM order_state_events WHERE order_id = $1`, [order]);
    expect(ev.length).toBeGreaterThan(0);
    expect(JSON.stringify(ev)).not.toContain(`"${second}"`);
  });

  it('a webhook amount that differs from the attempt is refused and changes nothing (Invariant 4)', async () => {
    const sid = await toPaymentMethod(newPhone());
    const sel = await exec({ machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: OPEN, data: { pricing: PRICING } });
    const attempt = sel.externals[0]?.id ?? '';
    await exec({ machine: 'payment', id: attempt, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' });
    expect(await code(exec({ machine: 'payment', id: attempt, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', facts: OPEN, data: { webhook: { amountPaise: 42999 } } })))
      .toBe('INVALID_STATE_TRANSITION:AMOUNT_MISMATCH');
    expect([await status('payment_attempts', attempt), await status('checkout_sessions', sid)]).toEqual(['PENDING', 'AWAITING_PAYMENT']);
  });

  it('two concurrent success webhooks create exactly one order', async () => {
    const sid = await toPaymentMethod(newPhone());
    const sel = await exec({ machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: OPEN, data: { pricing: PRICING } });
    const attempt = sel.externals[0]?.id ?? '';
    await exec({ machine: 'payment', id: attempt, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' });
    const hook = () => code(exec({ machine: 'payment', id: attempt, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', facts: OPEN, data: { webhook: { amountPaise: 43000 } } }));
    const outcomes = await Promise.all([hook(), hook()]);
    expect(outcomes.sort()).toEqual(['INVALID_STATE_TRANSITION', 'ok']);
    expect(await all(`SELECT 1 FROM orders WHERE checkout_session_id = $1`, [sid])).toHaveLength(1);
  });

  it('capture while the store is closed, or with no store/stock facts at all, goes to EXCEPTION_REVIEW (E24, safe default)', async () => {
    const closed = await payPrepaid(await toPaymentMethod(newPhone()), undefined, { ...OPEN, store: 'FORCE_CLOSED' });
    expect(await one(`SELECT status, exception_reasons FROM orders WHERE id = $1`, [closed.order])).toEqual({ status: 'EXCEPTION_REVIEW', exception_reasons: ['STORE_CLOSED'] });
    const blind = await payPrepaid(await toPaymentMethod(newPhone()), undefined, { gstMode: 'INCLUSIVE' });
    expect(await one(`SELECT status, exception_reasons FROM orders WHERE id = $1`, [blind.order])).toEqual({ status: 'EXCEPTION_REVIEW', exception_reasons: ['STOCK_CONFLICT', 'STORE_CLOSED'] });
  });

  it('a failing effect rolls the whole command back: no status change, no event, no push', async () => {
    const { order } = await payPrepaid(await toPaymentMethod(newPhone()));
    const ports = fakePorts();
    const boom: ExecutorDeps = { keys, slips: { bill: () => { throw new Error('printer template broken'); }, kot: () => { throw new Error('printer template broken'); } } };
    await expect(executeCommand(env.db, ports, boom, { machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER })).rejects.toThrow('printer template broken');
    expect(await status('orders', order)).toBe('ORDER_PLACED');
    expect(ports.log).toEqual([]);
    expect(await all(`SELECT 1 FROM order_state_events WHERE aggregate_id = $1 AND to_status = 'KOT_PREPARING'`, [order])).toHaveLength(0);
  });

  it('two Counter dispatches of one order race: one wins, the other is refused after waiting', async () => {
    const { order } = await payPrepaid(await toPaymentMethod(newPhone()));
    await exec({ machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER });
    const d = (rider: string) => code(exec({ machine: 'order', id: order, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: COUNTER, data: { riderId: rider } }));
    expect((await Promise.all([d(RIDER), d(RIDER2)])).sort()).toEqual(['INVALID_STATE_TRANSITION', 'ok']);
    expect(await all(`SELECT 1 FROM delivery_assignments WHERE order_id = $1`, [order])).toHaveLength(1);
  });
});

describe('F2 returning customer COD with WhatsApp OTP (C1:L181–183, RT-07)', () => {
  async function returningPhone(): Promise<string> {
    const phone = newPhone();
    await adminQuery(env.tdb, `INSERT INTO customers (id, phone_e164, name, delivered_orders_count) VALUES ($1, $2, 'Old Name', 1)`, [uuidv7(), phone]);
    return phone;
  }
  const otpOf = async (sid: string) => {
    const row = await one<{ v: { body: unknown[] } }>(`SELECT template_vars_json AS v FROM notification_outbox WHERE template_name = 'returning_cod_otp' AND recipient_phone = (SELECT customer_phone_e164 FROM checkout_sessions WHERE id = $1) ORDER BY created_at DESC LIMIT 1`, [sid]);
    const p = row.v.body[0];
    if (!isSealed(p)) throw new Error('OTP not sealed');
    return open(keys, p, OUTBOX_SEAL_PURPOSE);
  };
  const verify = (sid: string, otp: string) => exec({ machine: 'checkout', id: sid, event: 'VERIFY_COD_OTP', actor: 'CUSTOMER', facts: OPEN, data: { otp, pricing: PRICING } });

  it('a first-time phone is told to pay by UPI first: a no-op, nothing changes (C1:L179)', async () => {
    const sid = await toPaymentMethod(newPhone());
    const r = await exec({ machine: 'checkout', id: sid, event: 'SELECT_COD_UNVERIFIED', actor: 'CUSTOMER', facts: OPEN });
    expect(r).toMatchObject({ noop: 'UPI_REQUIRED_FIRST_ORDER', status: 'PAYMENT_METHOD', transitions: [] });
  });

  it('the right OTP creates a COD order with the name typed this time and sets the customer cookie', async () => {
    const sid = await toPaymentMethod(await returningPhone(), 'Lakshmi D');
    expect((await exec({ machine: 'checkout', id: sid, event: 'SELECT_COD_UNVERIFIED', actor: 'CUSTOMER', facts: OPEN })).status).toBe('COD_OTP_PENDING');
    const otpRow = await one<{ otp_hash: string }>(`SELECT otp_hash FROM cod_verification_otps ORDER BY created_at DESC LIMIT 1`);
    const otp = await otpOf(sid);
    expect(otpRow.otp_hash).not.toContain(otp);
    const r = await verify(sid, otp);
    expect(r).toMatchObject({ status: 'LOCKED', cookies: ['ngr_cust_sess'] });
    const order = created(r, 'order');
    expect(await one(`SELECT payment_mode, status, customer_name FROM orders WHERE id = $1`, [order])).toEqual({ payment_mode: 'COD', status: 'ORDER_PLACED', customer_name: 'Lakshmi D' });
    expect(await all(`SELECT 1 FROM notification_outbox WHERE order_id = $1 AND template_name = 'order_placed_cod'`, [order])).toHaveLength(1);
    expect(await code(verify(sid, otp))).toBe('INVALID_STATE_TRANSITION'); // LOCKED: no second order
    expect(await one(`SELECT consumed_at IS NOT NULL AS c FROM cod_verification_otps WHERE phone_e164 = (SELECT customer_phone_e164 FROM checkout_sessions WHERE id = $1)`, [sid])).toEqual({ c: true });
  });

  it('a wrong guess is refused AND counted (committed); after 3 the right OTP no longer works', async () => {
    const sid = await toPaymentMethod(await returningPhone());
    await exec({ machine: 'checkout', id: sid, event: 'SELECT_COD_UNVERIFIED', actor: 'CUSTOMER', facts: OPEN });
    const otp = await otpOf(sid);
    const bad = otp === '000000' ? '000001' : '000000';
    for (let i = 1; i <= 3; i++) {
      expect((await verify(sid, bad)).refused).toEqual({ code: 'INVALID_OTP' });
      expect(await one(`SELECT attempts FROM cod_verification_otps WHERE phone_e164 = (SELECT customer_phone_e164 FROM checkout_sessions WHERE id = $1)`, [sid])).toEqual({ attempts: i });
    }
    expect((await verify(sid, otp)).refused).toEqual({ code: 'INVALID_OTP' });
    expect(await status('checkout_sessions', sid)).toBe('COD_OTP_PENDING');
  });

  it('BD-49(m)(1): switch to COD after a failed UPI payment, then the OTP: the OTP row is locked at rank 1b, before the attempt', async () => {
    const sid = await toPaymentMethod(await returningPhone());
    const sel = await exec({ machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: OPEN, data: { pricing: PRICING } });
    const attempt = sel.externals[0]?.id ?? '';
    await exec({ machine: 'payment', id: attempt, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' });
    await exec({ machine: 'payment', id: attempt, event: 'PAYMENT_FAILED_WEBHOOK', actor: 'CASHFREE', data: { webhook: { amountPaise: 43000, failureReason: 'UPI timeout' } } });
    expect((await exec({ machine: 'checkout', id: sid, event: 'SWITCH_TO_COD_UNVERIFIED', actor: 'CUSTOMER', facts: OPEN })).status).toBe('COD_OTP_PENDING');
    const otp = await otpOf(sid);
    const bad = otp === '000000' ? '000001' : '000000';
    expect((await verify(sid, bad)).refused).toEqual({ code: 'INVALID_OTP' });
    const r = await verify(sid, otp);
    expect(r.status).toBe('LOCKED');
    expect(await one(`SELECT payment_mode FROM orders WHERE id = $1`, [created(r, 'order')])).toEqual({ payment_mode: 'COD' });
    expect(await one(`SELECT attempts, consumed_at IS NOT NULL AS c FROM cod_verification_otps WHERE phone_e164 = (SELECT customer_phone_e164 FROM checkout_sessions WHERE id = $1)`, [sid])).toEqual({ attempts: 2, c: true });
  });

  it('parallel guesses cannot exceed the 3-try budget', async () => {
    const sid = await toPaymentMethod(await returningPhone());
    await exec({ machine: 'checkout', id: sid, event: 'SELECT_COD_UNVERIFIED', actor: 'CUSTOMER', facts: OPEN });
    const otp = await otpOf(sid);
    const guesses = Array.from({ length: 8 }, (_, i) => String((Number(otp) + 1 + i) % 1_000_000).padStart(6, '0'));
    await Promise.all(guesses.map((g) => verify(sid, g)));
    expect(await one(`SELECT attempts FROM cod_verification_otps WHERE phone_e164 = (SELECT customer_phone_e164 FROM checkout_sessions WHERE id = $1)`, [sid])).toEqual({ attempts: 3 });
  });
});

describe('COD delivery: offline handover, cash ledger, BD-43j', () => {
  async function codOrder(): Promise<string> {
    const phone = newPhone();
    await adminQuery(env.tdb, `INSERT INTO customers (id, phone_e164, name, delivered_orders_count) VALUES ($1, $2, 'X', 2)`, [uuidv7(), phone]);
    const sid = await toPaymentMethod(phone);
    const r = await exec({ machine: 'checkout', id: sid, event: 'SELECT_COD_VERIFIED', actor: 'CUSTOMER', facts: { ...OPEN, custSessionBound: true }, data: { pricing: PRICING } });
    return created(r, 'order');
  }

  it('dispatch creates the settlement expecting the order total', async () => {
    const order = await codOrder();
    await acceptAndDispatch(order);
    expect(await one(`SELECT status, expected_paise FROM cod_settlements WHERE order_id = $1`, [order])).toEqual({ status: 'UNCOLLECTED', expected_paise: 43000 });
  });

  it('offline sync with the right cash and PIN: one command completes the handover, records the cash, delivers the order', async () => {
    const order = await codOrder();
    const rider = await newRider();
    const aid = await acceptAndDispatch(order, rider);
    const r = await exec({ machine: 'assignment', id: aid, event: 'COMPLETE_OFFLINE_HANDOVER', actor: 'DELIVERY_BOY', actorId: rider, data: { cashPaise: 43000, pin: await pinFor(aid) } });
    // BD-43j: SM5's COD_SETTLED back to this same assignment is skipped, not re-entered
    expect(r.transitions.map((t) => `${t.machine}:${t.to}`)).toEqual(['assignment:COMPLETED', 'cod:CASH_COLLECTED', 'order:DELIVERED']);
    expect(await one(`SELECT amount_paise, status, rider_id FROM cash_handover_ledger WHERE order_id = $1`, [order])).toEqual({ amount_paise: 43000, status: 'PENDING_HANDOVER', rider_id: rider });
    const ack = await exec({ machine: 'cod', id: order, event: 'COUNTER_ACK_CASH_HANDOVER', actor: 'COUNTER', actorId: COUNTER });
    expect(ack.status).toBe('HANDED_OVER_TO_COUNTER');
    expect(await one(`SELECT status, acknowledged_by FROM cash_handover_ledger WHERE order_id = $1`, [order])).toEqual({ status: 'ACKNOWLEDGED', acknowledged_by: COUNTER });
  });

  it('RT-04: a wrong PIN still records the cash (never rolled back on a typo); a wrong amount is refused outright', async () => {
    const order = await codOrder();
    const rider = await newRider();
    const aid = await acceptAndDispatch(order, rider);
    expect(await code(exec({ machine: 'assignment', id: aid, event: 'COMPLETE_OFFLINE_HANDOVER', actor: 'DELIVERY_BOY', actorId: rider, data: { cashPaise: 42000, pin: '0000' } })))
      .toBe('VALIDATION_ERROR:CASH_AMOUNT_MISMATCH');
    const pin = await pinFor(aid);
    const r = await exec({ machine: 'assignment', id: aid, event: 'COMPLETE_OFFLINE_HANDOVER', actor: 'DELIVERY_BOY', actorId: rider, data: { cashPaise: 43000, pin: pin === '0000' ? '0001' : '0000' } });
    expect(r).toMatchObject({ status: 'AWAITING_OTP', respond: 'INVALID_OTP_CASH_RECORDED' });
    expect([await status('cod_settlements', order), await status('orders', order)]).toEqual(['CASH_COLLECTED', 'DISPATCHED']);
  });
});

describe('F3 delivery failure with refund (C1:L295, Invariant 9)', () => {
  it('restaurant/rider fault on a Prepaid order: DELIVERY_FAILED, assignment FAILED, AUTO_DUE refund of the captured amount, WA #2', async () => {
    const { order, attempt } = await payPrepaid(await toPaymentMethod(newPhone()));
    const rider = await newRider();
    const aid = await acceptAndDispatch(order, rider);
    await exec({ machine: 'assignment', id: aid, event: 'RIDER_REQUEST_FAILURE', actor: 'DELIVERY_BOY', actorId: rider, facts: { reason: 'Customer not reachable' } });
    const ports = fakePorts();
    const r = await exec({ machine: 'order', id: order, event: 'COUNTER_CONFIRM_DELIVERY_FAILED', actor: 'COUNTER', actorId: COUNTER,
      facts: { phoneVerified: true, foodReturnChecked: true, failureFaultClass: 'RESTAURANT_OR_RIDER_FAULT' } }, ports);
    expect(r.transitions.map((t) => `${t.machine}:${t.to}`)).toEqual(['order:DELIVERY_FAILED', 'assignment:FAILED', 'refund:REFUND_DUE']);
    expect(await one(`SELECT refund_eligibility, failure_fault_class FROM orders WHERE id = $1`, [order])).toEqual({ refund_eligibility: 'AUTO_DUE', failure_fault_class: 'RESTAURANT_OR_RIDER_FAULT' });
    expect(await one(`SELECT amount_paise, status, reason, payment_attempt_id FROM refund_ledger WHERE order_id = $1`, [order]))
      .toEqual({ amount_paise: 43000, status: 'REFUND_DUE', reason: 'DELIVERY_FAILED_RESTAURANT_OR_RIDER_FAULT', payment_attempt_id: attempt });
    const wa = await one<{ v: { body: string[] } }>(`SELECT template_vars_json AS v FROM notification_outbox WHERE order_id = $1 AND template_name = 'order_status_cancelled_refund'`, [order]);
    expect(wa.v.body[1]).toBe('Delivery could not be completed');
    expect(wa.v.body[2]).toContain('₹430');
  });
});

describe('F4 reassign (E5, C1:L355)', () => {
  it('revokes the old assignment, creates one for the new rider with its own PIN and messages; the old rider is locked out', async () => {
    const { order } = await payPrepaid(await toPaymentMethod(newPhone()));
    const old = await acceptAndDispatch(order, await newRider());
    expect(await code(exec({ machine: 'assignment', id: old, event: 'COUNTER_REASSIGN_RIDER', actor: 'COUNTER', actorId: COUNTER, data: { riderId: RIDER2 } })))
      .toBe('VALIDATION_ERROR:CUSTODY_CONFIRMATION_REQUIRED');
    const r = await exec({ machine: 'assignment', id: old, event: 'COUNTER_REASSIGN_RIDER', actor: 'COUNTER', actorId: COUNTER, facts: { custodyConfirmed: true }, data: { riderId: RIDER2 } });
    const fresh = created(r, 'assignment');
    expect(r.status).toBe('REVOKED');
    expect(await one(`SELECT status, rider_id FROM delivery_assignments WHERE id = $1`, [fresh])).toEqual({ status: 'ASSIGNED', rider_id: RIDER2 });
    expect(await pinFor(fresh)).toMatch(/^\d{4}$/);
    expect(await code(exec({ machine: 'assignment', id: old, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: RIDER }))).toBe('ASSIGNMENT_REVOKED');
  });
});

describe('F5 PRINTER_KOT cancel (E25 / BD-07c)', () => {
  it('needs the verbal kitchen stop; then skips the unprinted KOT, sends no cancel slip, and owes the Prepaid refund', async () => {
    const { order } = await payPrepaid(await toPaymentMethod(newPhone()));
    await exec({ machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER });
    const cancel = (facts: Facts) => exec({ machine: 'order', id: order, event: 'COUNTER_CANCEL_OVERRIDE', actor: 'COUNTER', actorId: COUNTER, facts });
    expect(await code(cancel({ reason: 'Customer called' }))).toBe('VERBAL_KITCHEN_STOP_REQUIRED');
    const r = await cancel({ reason: 'Customer called', verbalKitchenStopConfirmed: true });
    expect(r.status).toBe('CANCELLED_BY_COUNTER');
    expect(await all(`SELECT job_type, status FROM print_jobs WHERE order_id = $1 ORDER BY job_type`, [order])).toEqual([{ job_type: 'KOT_SLIP', status: 'STALE_SKIPPED' }]);
    expect(await one(`SELECT reason, amount_paise FROM refund_ledger WHERE order_id = $1`, [order])).toEqual({ reason: 'CANCELLED_BY_COUNTER', amount_paise: 43000 });
  });

  it('once a KOT has printed, exactly one cancel slip goes to the kitchen', async () => {
    const { order } = await payPrepaid(await toPaymentMethod(newPhone()));
    await exec({ machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER });
    await adminQuery(env.tdb, `UPDATE print_jobs SET status = 'PRINTED', printed_at = now() WHERE order_id = $1`, [order]);
    await exec({ machine: 'order', id: order, event: 'COUNTER_CANCEL_OVERRIDE', actor: 'COUNTER', actorId: COUNTER, facts: { reason: 'Out of chicken', verbalKitchenStopConfirmed: true } });
    expect(await all(`SELECT job_type, status, printer_role FROM print_jobs WHERE order_id = $1 ORDER BY job_type`, [order])).toEqual([
      { job_type: 'KOT_CANCEL_SLIP', status: 'PENDING', printer_role: 'KITCHEN_KOT' },
      { job_type: 'KOT_SLIP', status: 'PRINTED', printer_role: 'KITCHEN_KOT' },
    ]);
  });
});

describe('F6 switch to COD, then the failed payment captures late (C1:L180, L233)', () => {
  it('the late capture becomes LATE_CAPTURED with an automatic refund job and WA #2; the COD order stands', async () => {
    const phone = newPhone();
    await adminQuery(env.tdb, `INSERT INTO customers (id, phone_e164, name, delivered_orders_count) VALUES ($1, $2, 'X', 3)`, [uuidv7(), phone]);
    const sid = await toPaymentMethod(phone);
    const sel = await exec({ machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: OPEN, data: { pricing: PRICING } });
    const attempt = sel.externals[0]?.id ?? '';
    await exec({ machine: 'payment', id: attempt, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' });
    await exec({ machine: 'payment', id: attempt, event: 'PAYMENT_FAILED_WEBHOOK', actor: 'CASHFREE', data: { webhook: { amountPaise: 43000, failureReason: 'UPI timeout' } } });
    const sw = await exec({ machine: 'checkout', id: sid, event: 'SWITCH_TO_COD_VERIFIED', actor: 'CUSTOMER', facts: { ...OPEN, custSessionBound: true } });
    const order = created(sw, 'order');
    expect(await one(`SELECT payment_mode FROM orders WHERE id = $1`, [order])).toEqual({ payment_mode: 'COD' });
    const ports = fakePorts();
    const late = await exec({ machine: 'payment', id: attempt, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', data: { webhook: { amountPaise: 43000, cfPaymentId: 'cfp_late', utr: '999' } } }, ports);
    expect(late.status).toBe('LATE_CAPTURED');
    expect(await one(`SELECT reason, amount_paise, status FROM refund_ledger WHERE payment_attempt_id = $1`, [attempt])).toEqual({ reason: 'SWITCHED_TO_COD_LATE_CAPTURE', amount_paise: 43000, status: 'REFUND_DUE' });
    expect(ports.log.filter((l) => l === 'job:cf-refund')).toHaveLength(1);
    expect(await status('orders', order)).toBe('ORDER_PLACED');
  });
});

describe('doorstep UPI and refunds', () => {
  async function codDispatched(): Promise<{ order: string; aid: string; rider: string }> {
    const phone = newPhone();
    await adminQuery(env.tdb, `INSERT INTO customers (id, phone_e164, name, delivered_orders_count) VALUES ($1, $2, 'X', 2)`, [uuidv7(), phone]);
    const sid = await toPaymentMethod(phone);
    const order = created(await exec({ machine: 'checkout', id: sid, event: 'SELECT_COD_VERIFIED', actor: 'CUSTOMER', facts: { ...OPEN, custSessionBound: true }, data: { pricing: PRICING } }), 'order');
    const rider = await newRider();
    return { order, aid: await acceptAndDispatch(order, rider), rider };
  }

  it('doorstep QR capture settles COD via PG and unlocks the PIN step: a same-row follow-up (UPI_CONFIRMED → SETTLED_VIA_PG) is not a re-entry', async () => {
    const { order, aid, rider } = await codDispatched();
    expect((await exec({ machine: 'assignment', id: aid, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: rider })).status).toBe('AWAITING_COD_SETTLEMENT');
    const qr = await exec({ machine: 'cod', id: order, event: 'GENERATE_DOORSTEP_QR', actor: 'DELIVERY_BOY', actorId: rider });
    const attempt = qr.externals.find((x) => x.call === 'CF_CREATE_ORDER')?.id ?? '';
    expect(await one(`SELECT purpose, amount_paise, gateway_order_id LIKE 'NLG-%-COD1' AS gid FROM payment_attempts WHERE id = $1`, [attempt])).toEqual({ purpose: 'DOORSTEP_COD_UPI', amount_paise: 43000, gid: true });
    expect(await one(`SELECT payment_attempt_id FROM cod_settlements WHERE order_id = $1`, [order])).toEqual({ payment_attempt_id: attempt });
    const ports = fakePorts();
    await exec({ machine: 'payment', id: attempt, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' }, ports);
    expect(ports.log.filter((l) => l === 'job:cf-recon')).toHaveLength(1); // doorstep: +16 m only
    const cap = await exec({ machine: 'payment', id: attempt, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', data: { webhook: { amountPaise: 43000, cfPaymentId: 'cfp_door', utr: '1', rail: 'UPI' } } });
    expect(cap.transitions.map((t) => `${t.machine}:${t.to}`)).toEqual(['payment:CAPTURED', 'cod:UPI_CONFIRMED', 'cod:SETTLED_VIA_PG', 'assignment:AWAITING_OTP']);
  });

  it('Admin discretionary refund after a customer-fault failure; Counter may not; Cashfree confirms it', async () => {
    const { order } = await payPrepaid(await toPaymentMethod(newPhone()));
    const rider = await newRider();
    const aid = await acceptAndDispatch(order, rider);
    await exec({ machine: 'assignment', id: aid, event: 'RIDER_REQUEST_FAILURE', actor: 'DELIVERY_BOY', actorId: rider, facts: { reason: 'Refused at door' } });
    const failed = await exec({ machine: 'order', id: order, event: 'COUNTER_CONFIRM_DELIVERY_FAILED', actor: 'COUNTER', actorId: COUNTER,
      facts: { phoneVerified: true, foodReturnChecked: true, failureFaultClass: 'CUSTOMER_FAULT' } });
    expect(failed.transitions.some((t) => t.machine === 'refund')).toBe(false); // ADMIN_DISCRETION: nothing owed automatically
    const disc = (actor: 'ADMIN' | 'COUNTER', actorId: string) => exec({ machine: 'refund', id: null, event: 'ADMIN_DISCRETIONARY_REFUND', actor, actorId, data: { orderId: order }, facts: { reason: 'Goodwill' } });
    expect(await code(disc('COUNTER', COUNTER))).toBe('FORBIDDEN_ROLE');
    const r = await disc('ADMIN', ADMIN);
    expect(r.status).toBe('REFUND_DUE');
    expect(await one(`SELECT reason, amount_paise FROM refund_ledger WHERE id = $1`, [r.id])).toEqual({ reason: 'ADMIN_DISCRETION', amount_paise: 43000 });
    expect(await code(disc('ADMIN', ADMIN))).toBe('VERSION_CONFLICT:REFUND_EXISTS_FOR_ATTEMPT');
    const trig = await exec({ machine: 'refund', id: r.id, event: 'TRIGGER_CF_REFUND_API', actor: 'SYSTEM' });
    expect(trig.status).toBe('REFUND_INITIATED');
    const ok = await exec({ machine: 'refund', id: r.id, event: 'REFUND_STATUS_WEBHOOK', actor: 'CASHFREE', facts: { webhookStatus: 'SUCCESS', refundArn: 'ARN123' } });
    expect(ok.status).toBe('REFUND_CONFIRMED');
    expect(await one(`SELECT refund_arn, confirmed_at IS NOT NULL AS c, initiated_at IS NOT NULL AS i FROM refund_ledger WHERE id = $1`, [r.id])).toEqual({ refund_arn: 'ARN123', c: true, i: true });
  });

  it('a refund Cashfree cancelled can be closed by hand only with a Cashfree reference, which is stored (chk_refund_manual_evidence)', async () => {
    const { order } = await payPrepaid(await toPaymentMethod(newPhone()));
    const rej = await exec({ machine: 'order', id: order, event: 'COUNTER_REJECT', actor: 'COUNTER', actorId: COUNTER, facts: { reason: 'Kitchen closed early' } });
    const refund = rej.transitions.find((t) => t.machine === 'refund')?.id ?? '';
    await exec({ machine: 'refund', id: refund, event: 'TRIGGER_CF_REFUND_API', actor: 'COUNTER', actorId: COUNTER });
    expect(await one(`SELECT initiated_by FROM refund_ledger WHERE id = $1`, [refund])).toEqual({ initiated_by: COUNTER });
    await exec({ machine: 'refund', id: refund, event: 'REFUND_STATUS_WEBHOOK', actor: 'CASHFREE', facts: { webhookStatus: 'CANCELLED', reason: 'bank rejected' } });
    const manual = (facts: Facts) => exec({ machine: 'refund', id: refund, event: 'MANUAL_DASHBOARD_FALLBACK', actor: 'ADMIN', actorId: ADMIN, facts });
    expect(await code(manual({ reason: 'paid by hand' }))).toBe('VALIDATION_ERROR:REFUND_REFERENCE_AND_REASON_REQUIRED');
    expect((await manual({ reason: 'paid by hand', cfRefundId: 'cf_rf_77' })).status).toBe('MANUAL_DASHBOARD_CONFIRMED');
    expect(await one(`SELECT cf_refund_id, failure_reason FROM refund_ledger WHERE id = $1`, [refund])).toEqual({ cf_refund_id: 'cf_rf_77', failure_reason: 'bank rejected' });
  });
});

describe('rider bag cap under concurrency (C1:L293, RIDER_BAG_CAP = 5)', () => {
  it('two dispatches to a rider holding 4 bags: exactly one passes (the rider row is locked while counting)', async () => {
    const rider = await newRider();
    const template = (await payPrepaid(await toPaymentMethod(newPhone()))).order;
    // 4 active bags for this rider on cloned orders
    await adminQuery(env.tdb, `
      WITH s AS (INSERT INTO checkout_sessions (id, status, menu_version, expires_at) SELECT gen_random_uuid(), 'LOCKED', 1, now() FROM generate_series(1, 4) RETURNING id),
           o AS (INSERT INTO orders (id, display_code, area_tag, checkout_session_id, status_token, customer_id, customer_name, customer_phone_e164, delivery_address_json,
                   items_snapshot_json, total_paise, payment_mode, status, subtotal_paise, taxable_value_paise, cgst_paise, sgst_paise)
                 SELECT gen_random_uuid(), 'NLG-990101-' || lpad((row_number() OVER ())::text, 3, '0'), t.area_tag, s.id, md5(s.id::text) || md5(s.id::text), t.customer_id, t.customer_name,
                        t.customer_phone_e164, t.delivery_address_json, t.items_snapshot_json, t.total_paise, t.payment_mode, 'DISPATCHED', t.subtotal_paise, t.taxable_value_paise, t.cgst_paise, t.sgst_paise
                   FROM s, orders t WHERE t.id = $1 RETURNING id)
      INSERT INTO delivery_assignments (id, order_id, rider_id, status, otp_hash, otp_salt, otp_expires_at, otp_ciphertext)
      SELECT gen_random_uuid(), o.id, $2, 'ASSIGNED', 'h', 's', now() + interval '1 hour', 'c' FROM o`, [template, rider]);
    const a = (await payPrepaid(await toPaymentMethod(newPhone()))).order;
    const b = (await payPrepaid(await toPaymentMethod(newPhone()))).order;
    for (const o of [a, b]) await exec({ machine: 'order', id: o, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER });
    const d = (o: string) => code(exec({ machine: 'order', id: o, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: COUNTER, data: { riderId: rider } }));
    expect((await Promise.all([d(a), d(b)])).sort()).toEqual(['RIDER_BAG_CAP_REACHED', 'ok']);
    expect(await one(`SELECT count(*)::int AS n FROM delivery_assignments WHERE rider_id = $1 AND status = 'ASSIGNED'`, [rider])).toEqual({ n: 5 });
  });
});

describe('mutation-check follow-ups', () => {
  it('an odd GST amount splits as cgst = floor, sgst = the rest (same rule as computePricing)', async () => {
    const sid = await toPaymentMethod(newPhone());
    const odd = { ...PRICING, subtotal_paise: 40001, cgst_paise: 1024, sgst_paise: 1025, total_paise: 43001 };
    const sel = await exec({ machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: OPEN, data: { pricing: odd } });
    const attempt = sel.externals[0]?.id ?? '';
    await exec({ machine: 'payment', id: attempt, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' });
    const r = await exec({ machine: 'payment', id: attempt, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', facts: OPEN, data: { webhook: { amountPaise: 43001 } } });
    expect(await one(`SELECT taxable_value_paise, cgst_paise, sgst_paise, total_paise FROM orders WHERE id = $1`, [created(r, 'order')]))
      .toEqual({ taxable_value_paise: 40952, cgst_paise: 1024, sgst_paise: 1025, total_paise: 43001 });
  });

  it('a checkout step with no store fact is refused as STORE_CLOSED (refusing default)', async () => {
    const sid = (await exec({ machine: 'checkout', id: null, event: 'QR_SCANNED', actor: 'CUSTOMER', data: { menuVersion: 1 } })).id;
    await exec({ machine: 'checkout', id: sid, event: 'UPDATE_CART', actor: 'CUSTOMER', data: { cart: [{ item_id: 'x', qty: 1 }] } });
    expect(await code(exec({ machine: 'checkout', id: sid, event: 'PROCEED_DETAILS', actor: 'CUSTOMER', facts: { stockValid: true } }))).toBe('STORE_CLOSED');
  });

  it('cascades keep the caller\'s role when the target row allows it: Admin cash-and-override records cash as ADMIN', async () => {
    const phone = newPhone();
    await adminQuery(env.tdb, `INSERT INTO customers (id, phone_e164, name, delivered_orders_count) VALUES ($1, $2, 'X', 2)`, [uuidv7(), phone]);
    const sid = await toPaymentMethod(phone);
    const order = created(await exec({ machine: 'checkout', id: sid, event: 'SELECT_COD_VERIFIED', actor: 'CUSTOMER', facts: { ...OPEN, custSessionBound: true }, data: { pricing: PRICING } }), 'order');
    const aid = await acceptAndDispatch(order, await newRider());
    const r = await exec({ machine: 'assignment', id: aid, event: 'COUNTER_RECORD_CASH_AND_OVERRIDE', actor: 'ADMIN', actorId: ADMIN, facts: { voiceVerified: true, reason: 'RIDER_DEVICE_DEAD' } });
    expect(r.transitions.map((t) => `${t.machine}:${t.to}`)).toEqual(['assignment:COMPLETED_OVERRIDE', 'cod:CASH_COLLECTED', 'order:DELIVERED']);
    const roles = await all<{ aggregate: string; actor_role: string }>(`SELECT aggregate, actor_role FROM order_state_events WHERE order_id = $1 AND to_status IN ('COMPLETED_OVERRIDE','CASH_COLLECTED','DELIVERED') ORDER BY event_seq`, [order]);
    expect(roles).toEqual([{ aggregate: 'assignment', actor_role: 'ADMIN' }, { aggregate: 'cod', actor_role: 'ADMIN' }, { aggregate: 'order', actor_role: 'SYSTEM' }]);
  });
});
