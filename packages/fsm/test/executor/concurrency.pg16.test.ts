// Slice 1.13 — concurrency suite, AT-09 DB subset (C2:L846; RT-11, BD-07b). 50 races per lock path through the
// real command executor as app_runtime, contenders started together, 4 races per wave (≤ 12 commands in flight =
// the api pool size, so a pool wait never masquerades as a lock wait). Pass = ZERO 40P01 deadlocks, ZERO 55P03
// lock_timeout / 57014 statement_timeout, zero raw database errors, and the money invariants hold in every race:
// one order per checkout, every captured rupee either pays exactly that order or has exactly one refund row.
// The sweep contender is a test-local model of RT-11b (candidate ids via FOR UPDATE SKIP LOCKED LIMIT 25 in a
// short transaction, then one executor command per row); the real sla-timers worker is Slice 2.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import { sql } from '@bvr/db';
import { adminQuery } from '../../../db/test/support/pg16.js';
import { executeCommand, type Command, type ExecutorDeps, type ExecResult, type Facts } from '../../src/executor/index.js';
import { secretKeys } from '../../src/effects/index.js';
import { GatewayError } from '../../src/gateway/index.js';
import { claimPrintJob, settlePrintJob } from '../../src/effects/index.js';
import { fakeSlips, gatewayEnv, fakePorts, uuidv7, type GatewayEnv } from '../gateway/support.js';

const RACES = Number(process.env['BVR_RACES'] ?? 50); // AT-09: 50; raise locally to hunt rarer interleavings
const WAVE = 4;
let env: GatewayEnv;
const keys = secretKeys(`v1:${randomBytes(32).toString('hex')}`);
const COUNTER = uuidv7();
const ZONE = uuidv7();

beforeAll(async () => {
  env = await gatewayEnv();
  await adminQuery(env.tdb, `INSERT INTO staff_users (id, name, phone_e164, role, pin_hash, is_active, is_on_duty) VALUES ($1, 'Counter', '+919000000001', 'COUNTER', 'x', true, false)`, [COUNTER]);
  await adminQuery(env.tdb, `INSERT INTO delivery_zones (id, name, zone_type, geojson) VALUES ($1, 'Core', 'RADIUS', '{}')`, [ZONE]);
}, 60_000);
afterAll(async () => {
  // the outcome mix per race, so a run shows both orderings really happened
  for (const [race, m] of outcomes) console.info(`race ${race}: ${JSON.stringify(Object.fromEntries(m))}`);
  await env?.close();
});

const deps: ExecutorDeps = { keys, slips: fakeSlips };
const exec = (cmd: Command) => executeCommand(env.db, fakePorts(), deps, cmd);
const OPEN: Facts = { store: 'OPEN', stockValid: true, menuAndZoneCurrent: true, codAllowedByValue: true, openCodCap: 2, gstMode: 'INCLUSIVE' };
const PRICING = { subtotal_paise: 40000, packaging_fee_paise: 1000, delivery_fee_paise: 2000, taxable_value_paise: 40952, cgst_paise: 1024, sgst_paise: 1024, round_off_paise: 0, total_paise: 43000, gst_mode: 'INCLUSIVE' as const };
const ADDRESS = { label: 'Home', house_no: 'H.No 4-2-118', colony_or_street: 'Prakasham Bazar', landmark: 'Opposite SBI Main Branch', area_tag: 'Ramagiri', zone_id: ZONE };
const one = async <T>(q: string, v: unknown[] = []) => (await adminQuery(env.tdb, q, v)).rows[0] as T;
const all = async <T>(q: string, v: unknown[] = []) => (await adminQuery(env.tdb, q, v)).rows as T[];
const created = (r: ExecResult, machine: string) => r.transitions.find((t) => t.machine === machine && t.from === null)?.id ?? '';

// ------------------------------------------------------------------------------------------------ outcome ledger

/** Every contender outcome: 'ok', a GatewayError code, or RAW:<sqlstate|message> (a failure, counted below). */
const outcomes = new Map<string, Map<string, number>>();
async function outcome(race: string, p: Promise<unknown>): Promise<string> {
  let o: string;
  try { await p; o = 'ok'; } catch (e) {
    const pgCode = (e as { code?: unknown }).code;
    o = e instanceof GatewayError ? (e.detail ? `${e.code}:${e.detail}` : e.code)
      : `RAW:${typeof pgCode === 'string' ? pgCode : ''}:${(e as Error).message.slice(0, 80)}`;
  }
  const m = outcomes.get(race) ?? new Map<string, number>();
  m.set(o, (m.get(o) ?? 0) + 1);
  outcomes.set(race, m);
  return o;
}
function assertNoLockFailures(race: string, allowed: string[]): Record<string, number> {
  const m = Object.fromEntries(outcomes.get(race) ?? []);
  const raw = Object.keys(m).filter((k) => k.startsWith('RAW:'));
  expect({ race, deadlocks: raw.filter((k) => k.startsWith('RAW:40P01')), lockTimeouts: raw.filter((k) => /^RAW:(55P03|57014)/.test(k)), raw })
    .toEqual({ race, deadlocks: [], lockTimeouts: [], raw: [] });
  expect(Object.keys(m).filter((k) => !allowed.includes(k)), `${race} outcomes ${JSON.stringify(m)}`).toEqual([]);
  return m;
}
async function waves(n: number, race: (i: number) => Promise<void>): Promise<void> {
  for (let i = 0; i < n; i += WAVE) await Promise.all(Array.from({ length: Math.min(WAVE, n - i) }, (_x, k) => race(i + k)));
}

// ------------------------------------------------------------------------------------------------ fixtures

let phoneSeq = 0;
async function returningCustomer(): Promise<string> {
  const phone = `+9198${String(48_000_000 + ++phoneSeq).padStart(8, '0')}`;
  await adminQuery(env.tdb, `INSERT INTO customers (id, phone_e164, name, delivered_orders_count) VALUES ($1, $2, 'Returning', 3)`, [uuidv7(), phone]);
  return phone;
}
async function toPaymentMethod(phone: string): Promise<string> {
  const sid = (await exec({ machine: 'checkout', id: null, event: 'QR_SCANNED', actor: 'CUSTOMER', data: { menuVersion: 1 } })).id;
  await exec({ machine: 'checkout', id: sid, event: 'UPDATE_CART', actor: 'CUSTOMER', data: { cart: [{ item_id: 'biryani', qty: 1 }] } });
  await exec({ machine: 'checkout', id: sid, event: 'PROCEED_DETAILS', actor: 'CUSTOMER', facts: OPEN });
  await exec({ machine: 'checkout', id: sid, event: 'SUBMIT_DETAILS', actor: 'CUSTOMER', facts: { dpdpConsent: true },
    data: { customerName: 'Lakshmi Devi', phone, address: ADDRESS, dpdpConsentVersion: 'v1' } });
  await exec({ machine: 'checkout', id: sid, event: 'BOUNDARY_PASSED', actor: 'SYSTEM', facts: { insideZone: true, store: 'OPEN' }, data: { zoneId: ZONE } });
  return sid;
}
async function pendingAttempt(sid: string): Promise<string> {
  const sel = await exec({ machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: OPEN, data: { pricing: PRICING } });
  const attempt = sel.externals.find((x) => x.call === 'CF_CREATE_ORDER')?.id ?? '';
  await exec({ machine: 'payment', id: attempt, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' });
  return attempt;
}
const success = (attempt: string) => exec({ machine: 'payment', id: attempt, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', facts: OPEN,
  data: { webhook: { amountPaise: 43000, cfPaymentId: `cfp_${attempt.slice(-12)}`, utr: '123456789012', rail: 'UPI' } } });

/** RT-11b model: candidate ids with SKIP LOCKED in a short transaction, then one executor command per row. */
async function sweepSessions(onlyId: string): Promise<void> {
  const ids = await env.db.transaction().execute(async (trx) => (await sql<{ id: string }>`
    SELECT id::text AS id FROM checkout_sessions
     WHERE status NOT IN ('LOCKED','ABANDONED') AND expires_at < now() AND id = ${onlyId}::uuid
     ORDER BY expires_at LIMIT 25 FOR UPDATE SKIP LOCKED`.execute(trx)).rows);
  for (const { id } of ids) await exec({ machine: 'checkout', id, event: 'SESSION_EXPIRED', actor: 'SCHEDULER' });
}

/** A COD order out for delivery with the rider at the door (START_HANDOVER done): the doorstep QR may be generated. */
async function codAtDoor(): Promise<{ order: string; rider: string }> {
  const sid = await toPaymentMethod(await returningCustomer());
  const order = created(await exec({ machine: 'checkout', id: sid, event: 'SELECT_COD_VERIFIED', actor: 'CUSTOMER', facts: { ...OPEN, custSessionBound: true }, data: { pricing: PRICING } }), 'order');
  const rider = uuidv7();
  await adminQuery(env.tdb, `INSERT INTO staff_users (id, name, phone_e164, role, pin_hash, is_active, is_on_duty) VALUES ($1, 'Rider', $2, 'DELIVERY_BOY', 'x', true, true)`,
    [rider, `+9197${String(10_000_000 + ++phoneSeq).padStart(8, '0')}`]);
  await exec({ machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER });
  const aid = created(await exec({ machine: 'order', id: order, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: COUNTER, data: { riderId: rider } }), 'assignment');
  await exec({ machine: 'assignment', id: aid, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: rider });
  return { order, rider };
}

/** The money invariant for one checkout session (Invariant 9, C1:L233, RT-19). */
async function assertMoney(sid: string): Promise<void> {
  const orders = await all<{ id: string; payment_mode: string }>(`SELECT id, payment_mode FROM orders WHERE checkout_session_id = $1`, [sid]);
  expect(orders.length).toBeLessThanOrEqual(1);
  const session = await one<{ status: string }>(`SELECT status FROM checkout_sessions WHERE id = $1`, [sid]);
  expect(session.status === 'LOCKED').toBe(orders.length === 1); // LOCKED ⇔ exactly one order
  const attempts = await all<{ id: string; status: string; amount_paise: number; refunds: number; refund_paise: number | null }>(`
    SELECT a.id, a.status, a.amount_paise, count(r.id)::int AS refunds, max(r.amount_paise) AS refund_paise
      FROM payment_attempts a LEFT JOIN refund_ledger r ON r.payment_attempt_id = a.id
     WHERE a.checkout_session_id = $1 GROUP BY a.id`, [sid]);
  for (const a of attempts) {
    const paysOrder = a.status === 'CAPTURED' && orders[0]?.payment_mode === 'PREPAID';
    if (paysOrder) expect(a.refunds, `attempt ${a.id} pays the order`).toBe(0);
    else if (a.status === 'CAPTURED' || a.status === 'LATE_CAPTURED') expect([a.refunds, a.refund_paise], `attempt ${a.id} ${a.status} must be refunded once`).toEqual([1, a.amount_paise]);
    else expect(a.refunds, `attempt ${a.id} ${a.status} took no money`).toBe(0);
  }
}

// ------------------------------------------------------------------------------------------------ races

describe('AT-09: payment webhook vs switch-to-COD vs session sweep (50 races)', () => {
  it('zero deadlocks / lock timeouts / raw errors; one order per checkout; every capture pays the order or is refunded once', async () => {
    const order = { captureFirst: 0, switchFirst: 0 };
    await waves(RACES, async (i) => {
      const sid = await toPaymentMethod(await returningCustomer());
      const attempt = await pendingAttempt(sid);
      await exec({ machine: 'payment', id: attempt, event: 'PAYMENT_FAILED_WEBHOOK', actor: 'CASHFREE', data: { webhook: { amountPaise: 43000, failureReason: 'UPI timeout' } } });
      if (i % 2 === 1) await adminQuery(env.tdb, `UPDATE checkout_sessions SET expires_at = now() - interval '1 second' WHERE id = $1`, [sid]);
      const [pay, sw] = await Promise.all([
        outcome('A', success(attempt)),
        outcome('A', exec({ machine: 'checkout', id: sid, event: 'SWITCH_TO_COD_VERIFIED', actor: 'CUSTOMER', facts: { ...OPEN, custSessionBound: true } })),
        outcome('A', sweepSessions(sid)),
      ]);
      expect(pay, 'a captured payment webhook is never refused').toBe('ok');
      await assertMoney(sid);
      // which side committed first: the switch saw a captured attempt, or a COD order was created by the switch
      if (sw === 'VERSION_CONFLICT:LATEST_ATTEMPT_NOT_FAILED_OR_DROPPED') order.captureFirst++;
      if ((await all(`SELECT 1 FROM orders WHERE checkout_session_id = $1 AND payment_mode = 'COD'`, [sid])).length === 1) order.switchFirst++;
    });
    const m = assertNoLockFailures('A', ['ok', 'VERSION_CONFLICT', 'SESSION_EXPIRED', 'INVALID_STATE_TRANSITION', 'INVALID_STATE_TRANSITION:NOT_EXPIRED',
      'VERSION_CONFLICT:LATEST_ATTEMPT_NOT_FAILED_OR_DROPPED']); // the capture won: the switch is refused
    expect(Object.values(m).reduce((a, b) => a + b, 0)).toBe(RACES * 3);
    // audit P2-3: both interleavings really happened in this run
    expect(order.captureFirst, `capture-first races ${JSON.stringify(order)}`).toBeGreaterThan(0);
    expect(order.switchFirst, `switch-first races ${JSON.stringify(order)}`).toBeGreaterThan(0);
  }, 240_000);
});

describe('AT-09: doorstep UPI capture vs SWITCH_QR_TO_CASH (50 races)', () => {
  it('zero lock failures; the COD is settled exactly once, and a capture after the cash switch is refunded once', async () => {
    const results: string[] = [];
    await waves(RACES, async () => {
      const { order, rider } = await codAtDoor();
      const attempt = (await exec({ machine: 'cod', id: order, event: 'GENERATE_DOORSTEP_QR', actor: 'DELIVERY_BOY', actorId: rider })).externals.find((x) => x.call === 'CF_CREATE_ORDER')?.id ?? '';
      await exec({ machine: 'payment', id: attempt, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' });
      const [pay, cash] = await Promise.all([
        outcome('B', success(attempt)),
        outcome('B', exec({ machine: 'cod', id: order, event: 'SWITCH_QR_TO_CASH', actor: 'DELIVERY_BOY', actorId: rider, facts: { terminateResult: 'TERMINATION_REQUESTED' } })),
      ]);
      expect(pay, 'a captured payment webhook is never refused').toBe('ok');
      const cod = await one<{ status: string }>(`SELECT status FROM cod_settlements WHERE order_id = $1`, [order]);
      const a = await one<{ status: string; refunds: number }>(`SELECT a.status, (SELECT count(*)::int FROM refund_ledger r WHERE r.payment_attempt_id = a.id) AS refunds FROM payment_attempts a WHERE a.id = $1`, [attempt]);
      const cashRows = await one<{ n: number }>(`SELECT count(*)::int AS n FROM cash_handover_ledger WHERE order_id = $1`, [order]);
      if (cod.status === 'SETTLED_VIA_PG') expect([a.status, a.refunds, cashRows.n, cash]).toEqual(['CAPTURED', 0, 0, cash]); // the card paid; no cash taken
      else {
        expect(cod.status).toBe('CASH_COLLECTED');
        expect(cashRows.n).toBe(1);
        expect(a.refunds).toBe(a.status === 'LATE_CAPTURED' || a.status === 'CAPTURED' ? 1 : 0); // money twice ⇒ refunded once
        // E10 (C1:L397): the cash switch asks Cashfree to stop the QR, so the customer cannot also pay by UPI
        expect(await all(`SELECT to_status FROM order_state_events WHERE aggregate = 'payment' AND aggregate_id = $1 AND to_status = 'TERMINATION_PENDING'`, [attempt])).toHaveLength(1);
      }
      results.push(`${pay}|${cash}|${cod.status}`);
    });
    assertNoLockFailures('B', ['ok', 'VERSION_CONFLICT', 'INVALID_STATE_TRANSITION']);
    expect(results).toHaveLength(RACES);
    // audit P2-3: both interleavings really happened in this run
    const pgFirst = results.filter((r) => r.endsWith('|SETTLED_VIA_PG')).length;
    expect(pgFirst, `UPI-first races of ${RACES}`).toBeGreaterThan(0);
    expect(RACES - pgFirst, `cash-first races of ${RACES}`).toBeGreaterThan(0);
  }, 240_000);
});

describe('uq_one_inflight_* under races (C2:L365–369, RT-03): 50 double-submits each', () => {
  it('two RETRY/SELECT_PREPAID at once: at most one in-flight checkout attempt, never a raw 23505', async () => {
    await waves(RACES, async () => {
      const sid = await toPaymentMethod(await returningCustomer());
      await Promise.all([1, 2].map(() => outcome('C', exec({ machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: OPEN, data: { pricing: PRICING } }))));
      expect(await one(`SELECT count(*)::int AS n FROM payment_attempts WHERE checkout_session_id = $1 AND status IN ('INITIATED','PENDING')`, [sid])).toEqual({ n: 1 });
    });
    const m = assertNoLockFailures('C', ['ok', 'VERSION_CONFLICT', 'INVALID_STATE_TRANSITION']);
    expect(m['ok']).toBe(RACES);
  }, 240_000);
});

describe('uq_one_inflight_doorstep_attempt under races (C2:L368, RT-03, audit P2-2): 50 double QR taps', () => {
  it('two GENERATE_DOORSTEP_QR at once: exactly one in-flight doorstep attempt and one success, never a raw 23505', async () => {
    await waves(RACES, async () => {
      const { order, rider } = await codAtDoor();
      await Promise.all([1, 2].map(() => outcome('E', exec({ machine: 'cod', id: order, event: 'GENERATE_DOORSTEP_QR', actor: 'DELIVERY_BOY', actorId: rider }))));
      expect(await one(`SELECT count(*)::int AS n FROM payment_attempts WHERE order_id = $1 AND purpose = 'DOORSTEP_COD_UPI' AND status IN ('INITIATED','PENDING')`, [order])).toEqual({ n: 1 });
      expect(await one(`SELECT status FROM cod_settlements WHERE order_id = $1`, [order])).toEqual({ status: 'UPI_QR_PENDING' });
    });
    const m = assertNoLockFailures('E', ['ok', 'VERSION_CONFLICT', 'INVALID_STATE_TRANSITION']);
    expect(m['ok']).toBe(RACES);
  }, 240_000);
});

describe('DB-12 regression: E25 PRINTER_KOT cancel vs print ACK (50 races)', () => {
  it('zero lock failures; exactly one cancel slip whenever the KOT reached the printer, none otherwise', async () => {
    await waves(RACES, async (i) => {
      const sid = await toPaymentMethod(await returningCustomer());
      const order = created(await exec({ machine: 'checkout', id: sid, event: 'SELECT_COD_VERIFIED', actor: 'CUSTOMER', facts: { ...OPEN, custSessionBound: true }, data: { pricing: PRICING } }), 'order');
      await exec({ machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER });
      // the hub has pushed the KOT (C1:L453); half the races start from PENDING, half from CLAIMED
      if (i % 2 === 1) await adminQuery(env.tdb, `UPDATE print_jobs SET status = 'CLAIMED' WHERE order_id = $1 AND job_type = 'KOT_SLIP'`, [order]);
      // a bare one-row ACK; the print hub's own writer is raced below
      // i % 4 === 3: the ACK lands 100 ms late, so the cancel sees the CLAIMED job (both orderings guaranteed)
      const ack = new Promise((r) => setTimeout(r, i % 4 === 3 ? 100 : 0)).then(() => env.db.transaction().execute(async (trx) => {
        const r = await sql`UPDATE print_jobs SET status = 'PRINTED', printed_at = now() WHERE order_id = ${order}::uuid AND job_type = 'KOT_SLIP' AND status = 'CLAIMED'`.execute(trx);
        if (Number(r.numAffectedRows ?? 0) !== 1) throw new GatewayError('INVALID_STATE_TRANSITION');
      }));
      await Promise.all([
        outcome('D', ack),
        outcome('D', exec({ machine: 'order', id: order, event: 'COUNTER_CANCEL_OVERRIDE', actor: 'COUNTER', actorId: COUNTER, facts: { reason: 'Customer called', verbalKitchenStopConfirmed: true } })),
      ]);
      const jobs = await all<{ job_type: string; status: string }>(`SELECT job_type, status FROM print_jobs WHERE order_id = $1 ORDER BY job_type`, [order]);
      const kot = jobs.find((j) => j.job_type === 'KOT_SLIP')!;
      const slips = jobs.filter((j) => j.job_type === 'KOT_CANCEL_SLIP').length;
      expect(await one(`SELECT status FROM orders WHERE id = $1`, [order])).toEqual({ status: 'CANCELLED_BY_COUNTER' });
      if (kot.status === 'STALE_SKIPPED') expect(slips).toBe(0); // never reached the printer
      else expect([kot.status, slips]).toEqual([kot.status === 'PRINTED' ? 'PRINTED' : 'CLAIMED', 1]);
    });
    assertNoLockFailures('D', ['ok', 'INVALID_STATE_TRANSITION']);
  }, 240_000);
});

describe('the print hub against a Counter cancel (Slice 2.9, BD-74): claim and ACK lock the order first', () => {
  it('50 races: no deadlock or lock failure; a KOT that was sent always gets its cancel slip, one that was not never prints', async () => {
    const device = uuidv7();
    await waves(RACES, async (i) => {
      const sid = await toPaymentMethod(await returningCustomer());
      const order = created(await exec({ machine: 'checkout', id: sid, event: 'SELECT_COD_VERIFIED', actor: 'CUSTOMER', facts: { ...OPEN, custSessionBound: true }, data: { pricing: PRICING } }), 'order');
      await exec({ machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER });
      const job = (await one<{ id: string }>(`SELECT id FROM print_jobs WHERE order_id = $1`, [order])).id;
      let sent = false;
      const hub = (async () => {
        if (i % 3 === 2) await new Promise((r) => setTimeout(r, 5 * (i % 7)));
        sent = (await claimPrintJob(env.db, fakePorts(), job)).kind === 'SEND';
        if (sent) await settlePrintJob(env.db, fakePorts(), device, { event: 'PRINT_ACK', jobId: job, printerRole: 'KITCHEN_KOT' });
      })();
      await Promise.all([outcome('P', hub), outcome('P', exec({ machine: 'order', id: order, event: 'COUNTER_CANCEL_OVERRIDE', actor: 'COUNTER', actorId: COUNTER, facts: { reason: 'x', verbalKitchenStopConfirmed: true } }))]);
      const jobs = await all<{ job_type: string; status: string }>(`SELECT job_type, status FROM print_jobs WHERE order_id = $1 ORDER BY job_type DESC`, [order]);
      expect(jobs).toEqual(sent ? [{ job_type: 'KOT_SLIP', status: 'PRINTED' }, { job_type: 'KOT_CANCEL_SLIP', status: 'PENDING' }] : [{ job_type: 'KOT_SLIP', status: 'STALE_SKIPPED' }]);
    });
    assertNoLockFailures('P', ['ok']);
  }, 240_000);
});

describe('AT-12 (C2:L849, RT-16): dead-phone cash override on an UNCOLLECTED COD order', () => {
  it('Counter records the cash: the order closes to DELIVERED with one PENDING_HANDOVER cash ledger row', async () => {
    const sid = await toPaymentMethod(await returningCustomer());
    const order = created(await exec({ machine: 'checkout', id: sid, event: 'SELECT_COD_VERIFIED', actor: 'CUSTOMER', facts: { ...OPEN, custSessionBound: true }, data: { pricing: PRICING } }), 'order');
    const rider = uuidv7();
    await adminQuery(env.tdb, `INSERT INTO staff_users (id, name, phone_e164, role, pin_hash, is_active, is_on_duty) VALUES ($1, 'Rider', $2, 'DELIVERY_BOY', 'x', true, true)`,
      [rider, `+9197${String(10_000_000 + ++phoneSeq).padStart(8, '0')}`]);
    await exec({ machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: COUNTER });
    const aid = created(await exec({ machine: 'order', id: order, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: COUNTER, data: { riderId: rider } }), 'assignment');
    expect(await one(`SELECT status FROM cod_settlements WHERE order_id = $1`, [order])).toEqual({ status: 'UNCOLLECTED' });
    await exec({ machine: 'assignment', id: aid, event: 'COUNTER_RECORD_CASH_AND_OVERRIDE', actor: 'COUNTER', actorId: COUNTER, facts: { voiceVerified: true, reason: 'RIDER_DEVICE_DEAD' } });
    expect(await one(`SELECT status FROM orders WHERE id = $1`, [order])).toEqual({ status: 'DELIVERED' });
    expect(await all(`SELECT status, amount_paise FROM cash_handover_ledger WHERE order_id = $1`, [order])).toEqual([{ status: 'PENDING_HANDOVER', amount_paise: 43000 }]);
  });
});
