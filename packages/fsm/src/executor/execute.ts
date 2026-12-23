// Slice 1.10c command executor (BD-49; C2 §5.2–5.3; BD-43j; BD-07a/b). One command = one transaction:
//   1. find the command's rows unlocked and lock them in rank order (graph.ts; restart if the set moved);
//   2. build the machine context from the locked rows (context.ts) and resolve the C1 row;
//   3. version-CAS the row, then apply its effects in order: field writes, 1.10b writers, CREATEs and
//      CASCADEs (same transaction; a row already mid-transition up the cascade stack is skipped, BD-43j);
//   4. append every state event LAST (event_seq is rank 9, BD-07a); post-commit effects run after COMMIT.
// External calls never happen inside the transaction: they come back in the result or go to pg-boss.
import { uuidv7 } from 'uuidv7';
import { GST_MODES, type ErrorCode, type GstMode, type PaymentMode, type PrintJobType } from '@bvr/contracts/types';
import { sql, type DB, type Kysely } from '@bvr/db';
import { casTransition, lockRows } from '../gateway/cas.js';
import { GatewayError } from '../gateway/errors.js';
import { appendEvent, type EventInput } from '../gateway/events.js';
import { runTransition, type GatewayPorts, type TxCtx } from '../gateway/transaction.js';
import { InvariantViolation, E164_IN, UUID_RE } from '../effects/common.js';
import { allocateDisplayCode, assertAssignableRider, createCodSettlement, createRefundDue, recordCashPendingHandover, setCashLedgerStatus } from '../effects/ledgers.js';
import { enqueueWa, type Wa2Reason, type WaInput } from '../effects/outbox.js';
import { customerOf, queueSlip } from '../effects/print.js';
import { checkCoupon, setRedemption } from '../effects/coupons.js';
import { onlineCuts, type CartPlateLine } from '../effects/dishOffers.js';
import { noteHoldsCustomerData } from '../pure/kotPrivacy.js';
import { sanitizeFreeText } from '../pure/sanitize.js';
import { attemptExpiryMin, reconStepsMin } from '../pure/paymentTimers.js';
import { assertRiderFree, lockRider } from '../effects/riders.js';
import { hashCode, issueStatusToken, newCode, newSalt, open, seal } from '../effects/secrets.js';
import { MACHINES, actorMayTake } from '../machines/index.js';
import { classifyPaymentSuccess } from '../machines/payment.js';
import { OTP_MAX_ATTEMPTS } from '../machines/assignment.js';
import { resolveTransition, type Actor, type Effect, type MachineDef } from '../machines/types.js';
import { currentAssignment, loadCtx, orderCreateCtx, refundCtx, type AnyCtx, type LoadEnv } from './context.js';
import { discoverAndLock, GraphChanged, type Graph } from './graph.js';
import { EXEC_MACHINES, MACHINE_TABLE, type Command, type ExecMachine, type ExecResult, type ExecutorDeps } from './types.js';

const MAX_GRAPH_RETRIES = 3;
/** Cascades that legitimately find no row: the target already moved on (C1 SM4 L347, SM2 sibling terminate). */
const OPTIONAL_CASCADES = new Set(['assignment.COD_SETTLED', 'payment.REQUEST_TERMINATE']);
/** Commands whose refusal must still commit (the spent COD OTP guess, C1:L183). */
const COMMIT_REFUSAL = new Set(['checkout.VERIFY_COD_OTP']);
/** Commands that may mark KOT jobs STALE_SKIPPED (E25): their KOT jobs are locked up front at rank 2b. */
const KOT_LOCK_EVENTS = new Set(['order.COUNTER_CANCEL_OVERRIDE']);
/** Seal purpose of delivery_assignments.otp_ciphertext (RT-19b); the #14 route opens it. */
export const ASSIGNMENT_PIN_PURPOSE = 'bvr:assignment_pin';
/** SET effects that write only the transitioning row itself (applied before its CAS, see step()). */
export const PRE_CAS_SET: ReadonlySet<string> = new Set([
  'checkout.cart_snapshot_json', 'checkout.zone_id',
  'payment.expires_at', 'payment.failure_reason', 'payment.cf_payment_id,utr,payment_rail', 'payment.cf_payment_id,utr',
  'order.kitchen_mode_snapshot', 'order.kot_emergency_flagged', 'order.cancel_verbal_confirmed_at', 'order.delivered_at', 'order.failure_fault_class',
  'assignment.otp', 'assignment.otp_expires_at', 'assignment.verified_at', 'assignment.otp_attempts', 'assignment.otp_resend_count', 'assignment.override_reason', 'assignment.started_at',
  'refund.refund_arn,confirmed_at', 'refund.failure_reason',
]);

interface Run {
  tx: TxCtx;
  cmd: Command;
  deps: ExecutorDeps;
  env: LoadEnv;
  graph: Graph;
  stack: string[];
  events: EventInput[];
  result: ExecResult;
  lastCreated: Partial<Record<ExecMachine, string>>;
  lastOtp: { id: string; otp: string } | null;
}

interface Local { refund: { reason: Wa2Reason; amountPaise: number; refundId: string } | null }

const def = (m: ExecMachine) => MACHINES[m] as unknown as MachineDef<string, AnyCtx>;
const orderIdOf = (run: Run) => run.graph.orderId ?? run.lastCreated.order ?? null;

/** Rows of (from, event) decide the actor a cascade runs as: the caller's role if the row lists it, else SYSTEM. */
function cascadeActor(m: ExecMachine, from: string | null, event: string, actor: Actor): Actor {
  const rows = def(m).transitions.filter((t) => t.event === event && (from === null ? t.from === 'CREATE' : t.from !== 'CREATE' && t.from.includes(from)));
  if (rows.length === 0 || rows.some((t) => actorMayTake(t.actors, actor))) return actor; // BD-154: the Admin stays the Admin
  if (rows.some((t) => t.actors.includes('SYSTEM'))) return 'SYSTEM';
  return rows[0]?.actors[0] ?? actor;
}

async function rowState(tx: TxCtx, m: ExecMachine, id: string): Promise<{ status: string; version: number }> {
  const t = sql.raw(MACHINE_TABLE[m]);
  const key = sql.raw(m === 'cod' ? 'order_id' : 'id');
  const r = (await sql<{ status: string; version: number }>`SELECT status, version FROM ${t} WHERE ${key} = ${id}::uuid`.execute(tx.trx)).rows[0];
  if (!r) throw new GatewayError('NOT_FOUND', { detail: m });
  return r;
}

function recordEvent(run: Run, m: ExecMachine, id: string, from: string | null, to: string, actor: Actor, version: number, event: string): void {
  const orderId = m === 'checkout' ? null : m === 'order' ? id : orderIdOf(run);
  run.events.push({ aggregate: m, aggregateId: id, orderId, fromStatus: from, toStatus: to, actorRole: actor, actorId: run.cmd.actorId ?? null, metadata: { event, version } });
  run.result.transitions.push({ machine: m, id, from, to });
}

/** API:L40: the caller acted on an older picture of the row; it gets the current one and decides again. */
function assertVersion(cmd: Command, row: { status: string; version: number }): void {
  if (cmd.expectedVersion !== undefined && cmd.expectedVersion !== row.version) throw new GatewayError('VERSION_CONFLICT', { current: row });
}

export const EVENT_REASON_WITHHELD = 'WITHHELD - CUSTOMER DETAILS';

/**
 * What staff typed (reason, note, override reason, dispute note) belongs in the audit row of the state they changed.
 * Event rows can never be erased (app_runtime has no UPDATE or DELETE), so text naming the customer is not kept.
 */
async function eventReason(run: Run): Promise<string | null> {
  const f = run.env.facts;
  return screenReason(run.tx, orderIdOf(run), f.reason ?? f.note ?? f.overrideReason ?? f.disputeNote);
}

async function screenReason(tx: TxCtx, oid: string | null, raw: string | undefined): Promise<string | null> {
  const s = short(sanitizeFreeText(raw ?? ''), 200);
  if (s === null || s === '') return null;
  const personal = /\d{10}|@/.test(s.replace(/[\s-]/g, '')) || (oid !== null && noteHoldsCustomerData(s, await customerOf(tx, oid)));
  return personal ? EVENT_REASON_WITHHELD : s;
}

// ------------------------------------------------------------------------------------------- transitions

type StepOutcome = { kind: 'done'; to: string } | { kind: 'skipped' } | { kind: 'noop' } | { kind: 'refused'; code: ErrorCode; detail?: string };

async function step(run: Run, m: ExecMachine, id: string, event: string, actorIn: Actor, cascade: boolean): Promise<StepOutcome> {
  const key = `${m}:${id.toLowerCase()}`;
  // BD-43j: never re-enter a row whose own transition is still applying its effects further up the stack.
  if (run.stack.includes(key) && run.stack[run.stack.length - 1] !== key) return { kind: 'skipped' };
  const row = await rowState(run.tx, m, id);
  if (!cascade) assertVersion(run.cmd, row);
  const actor = cascade ? cascadeActor(m, row.status, event, actorIn) : actorIn;
  const ctx = await loadCtx({ ...run.env, event, actor }, m, id);
  const d = def(m);
  const resolvedEvent = cascade ? event : alias(m, event, ctx, row.status);
  const r = resolveTransition(d, row.status, resolvedEvent, actor, ctx);
  if (!r.ok) {
    if ('noop' in r) {
      if (cascade) throw new InvariantViolation('CASCADE_NOOP', `${m}.${event}`);
      return { kind: 'noop' };
    }
    const noRow = !d.transitions.some((t) => t.event === resolvedEvent && t.from !== 'CREATE' && t.from.includes(row.status));
    if (cascade && noRow && OPTIONAL_CASCADES.has(`${m}.${event}`)) return { kind: 'skipped' };
    if (!cascade && r.code === 'INVALID_OTP' && COMMIT_REFUSAL.has(`${m}.${event}`)) return r.detail === undefined ? { kind: 'refused', code: r.code } : { kind: 'refused', code: r.code, detail: r.detail };
    throw new GatewayError(r.code, cascade ? { detail: `${r.detail ?? r.code} (cascade ${m}.${event})` } : { current: row, ...(r.detail === undefined ? {} : { detail: r.detail }) });
  }
  // The row's own column writes go BEFORE its status CAS: 0001/0004 CHECKs tie fields to states in one statement
  // (COMPLETED ⇒ verified_at, DELIVERED ⇒ delivered_at, PRINTER_KOT cancel ⇒ cancel_verbal_confirmed_at, …).
  const own = r.effects.filter((e) => e.kind === 'SET' && PRE_CAS_SET.has(`${m}.${e.field}`));
  for (const e of own) if (e.kind === 'SET') await setField(run, m, id, e.field, e.value);
  await stateImpliedWrites(run, m, id, r.def.event, actor);
  const { version } = await casTransition(run.tx, { table: MACHINE_TABLE[m], id, expectedVersion: row.version, from: row.status, to: r.to });
  recordEvent(run, m, id, row.status, r.to, actor, version, r.def.event);
  await applyAll(run, m, id, ctx, r.effects.filter((e) => !own.includes(e)), r.to, actor, r.def.event);
  return { kind: 'done', to: r.to };
}

/** Command events the api sends without knowing the outcome; the executor picks the C1 row from the locked data. */
function alias(m: ExecMachine, event: string, ctx: AnyCtx, from: string): string {
  if (m === 'payment' && event === 'PAYMENT_SUCCESS') return classifyPaymentSuccess(ctx as Parameters<typeof classifyPaymentSuccess>[0], from as Parameters<typeof classifyPaymentSuccess>[1]);
  if (m === 'assignment' && event === 'SUBMIT_OTP') {
    const c = ctx as { otp: { hashMatches: boolean; attempts: number; expiresAtMs: number }; nowMs: number };
    return c.otp.hashMatches && c.otp.attempts < OTP_MAX_ATTEMPTS && c.nowMs < c.otp.expiresAtMs ? 'SUBMIT_OTP_VALID' : 'SUBMIT_OTP_INVALID';
  }
  return event;
}

async function applyAll(run: Run, m: ExecMachine, id: string, ctx: AnyCtx, effects: readonly Effect[], to: string, actor: Actor, event: string): Promise<void> {
  const local: Local = { refund: null };
  run.stack.push(`${m}:${id.toLowerCase()}`);
  try {
    for (const e of effects) await apply(run, m, id, ctx, e, to, actor, local, event);
  } finally {
    run.stack.pop();
  }
}

// ------------------------------------------------------------------------------------------- creates

export const CREATE_EVENTS: Record<string, string> = {
  'order.ORDER_PLACED': 'CREATE_ORDER_CLEAN',
  'order.EXCEPTION_REVIEW': 'CREATE_ORDER_EXCEPTION',
  'payment.INITIATED': 'CREATE_ATTEMPT',
  'assignment.ASSIGNED': 'ASSIGN_RIDER_DISPATCH',
  'cod.UNCOLLECTED': 'INIT_COD_SETTLEMENT',
};

async function create(run: Run, m: ExecMachine, state: string, parent: { m: ExecMachine; id: string; event: string }, actorIn: Actor): Promise<string> {
  const event = CREATE_EVENTS[`${m}.${state}`];
  if (event === undefined) throw new InvariantViolation('CREATE_UNSUPPORTED', `${m}.${state}`);
  const actor = cascadeActor(m, null, event, actorIn);
  let ctx: AnyCtx;
  let id: string;
  if (m === 'order') {
    const mode: PaymentMode = parent.event === 'PAYMENT_CAPTURED' ? 'PREPAID' : 'COD';
    ctx = orderCreateCtx(run.env, mode);
    const r = resolveOrThrow(m, null, event, actor, ctx, state);
    id = await insertOrder(run, parent.id, mode, r.to);
    run.lastCreated.order = id;
    run.graph = { ...run.graph, orderId: id };
    return finishCreate(run, m, id, r.to, actor, ctx, r.effects, event);
  }
  if (m === 'payment') {
    ctx = { purpose: parent.m === 'checkout' ? 'CHECKOUT_PREPAID' : 'DOORSTEP_COD_UPI' } as AnyCtx;
    const r = resolveOrThrow(m, null, event, actor, ctx, state);
    if (parent.m === 'cod') { // C1:L394: #44's Txn 1 made the attempt (openDoorstepAttempt); Txn 2 links that one, never a second
      const open = await unconfirmedDoorstep(run.tx, parent.id);
      if (open !== null) { run.lastCreated.payment = open; return open; }
    }
    id = await insertAttempt(run, parent);
    run.lastCreated.payment = id;
    return finishCreate(run, m, id, r.to, actor, ctx, r.effects, event);
  }
  if (m === 'assignment') {
    ctx = {} as AnyCtx;
    const r = resolveOrThrow(m, null, event, actor, ctx, state);
    id = await insertAssignment(run);
    run.lastCreated.assignment = id;
    return finishCreate(run, m, id, r.to, actor, ctx, r.effects, event);
  }
  if (m === 'cod') {
    ctx = {} as AnyCtx;
    const r = resolveOrThrow(m, null, event, actor, ctx, state);
    const oid = orderIdOf(run);
    if (oid === null) throw new InvariantViolation('CREATE_COD_WITHOUT_ORDER');
    await createCodSettlement(run.tx, oid);
    run.tx.locks.adopt('cod_settlements', [oid]);
    run.lastCreated.cod = oid;
    return finishCreate(run, m, oid, r.to, actor, ctx, r.effects, event);
  }
  throw new InvariantViolation('CREATE_UNSUPPORTED', `${m}.${state}`);
}

function resolveOrThrow(m: ExecMachine, from: string | null, event: string, actor: Actor, ctx: AnyCtx, want: string) {
  const r = resolveTransition(def(m), from, event, actor, ctx);
  if (!r.ok) throw 'noop' in r ? new InvariantViolation('CREATE_NOOP', `${m}.${event}`) : new GatewayError(r.code, { detail: `${r.detail ?? r.code} (create ${m}.${event})` });
  if (r.to !== want) throw new InvariantViolation('CREATE_STATE', `${m}.${event} gave ${r.to}, parent asked for ${want}`);
  return r;
}

async function finishCreate(run: Run, m: ExecMachine, id: string, to: string, actor: Actor, ctx: AnyCtx, effects: readonly Effect[], event: string): Promise<string> {
  recordEvent(run, m, id, null, to, actor, 1, event);
  await applyAll(run, m, id, ctx, effects, to, actor, event);
  return id;
}

async function insertOrder(run: Run, sessionId: string, mode: PaymentMode, status: string): Promise<string> {
  const s = (await sql<{ customer_phone_e164: string | null; delivery_addr_json: Record<string, unknown> | null; cart_snapshot_json: unknown; subtotal_paise: number | null; packaging_fee_paise: number | null; delivery_fee_paise: number | null; gst_paise: number | null; round_off_paise: number | null; total_paise: number | null; special_instructions: string | null; gst_mode: GstMode | null; discount_paise: number; coupon_code: string | null; offer_discount_paise: number }>`
    SELECT customer_phone_e164, delivery_addr_json, cart_snapshot_json, subtotal_paise, packaging_fee_paise, delivery_fee_paise, gst_paise, round_off_paise, total_paise, special_instructions, gst_mode,
           discount_paise, (SELECT code FROM coupons WHERE id = checkout_sessions.coupon_id) AS coupon_code, offer_discount_paise
      FROM checkout_sessions WHERE id = ${sessionId}::uuid`.execute(run.tx.trx)).rows[0];
  if (!s || s.customer_phone_e164 === null || s.delivery_addr_json === null) throw new InvariantViolation('ORDER_FROM_INCOMPLETE_SESSION', 'details not submitted');
  if (s.total_paise === null || s.subtotal_paise === null || s.gst_paise === null || s.round_off_paise === null) throw new InvariantViolation('ORDER_FROM_INCOMPLETE_SESSION', 'pricing not frozen');
  // BD-140: the mode frozen with the session's pricing wins; sessions priced before 0010 fall back to the facts
  const gstMode = s.gst_mode ?? run.env.facts.gstMode;
  if (gstMode === undefined) throw new InvariantViolation('ORDER_GST_MODE_REQUIRED', 'facts.gstMode');
  // BD-49 D1: the name typed at SUBMIT_DETAILS lives on the customer row until the order exists.
  const c = (await sql<{ id: string; name: string | null }>`SELECT id::text AS id, name FROM customers WHERE phone_e164 = ${s.customer_phone_e164}`.execute(run.tx.trx)).rows[0];
  if (!c || c.name === null) throw new InvariantViolation('ORDER_WITHOUT_CUSTOMER', 'customer row or name missing');
  const areaTag = typeof s.delivery_addr_json['area_tag'] === 'string' ? s.delivery_addr_json['area_tag'] : '';
  if (areaTag.trim() === '') throw new InvariantViolation('ORDER_WITHOUT_AREA', 'delivery_addr_json.area_tag');
  // Same split as computePricing: cgst = floor(gst/2); taxable = total - gst - round_off (CHECK in 0001/0005).
  const cgst = Math.floor(s.gst_paise / 2);
  const sgst = s.gst_paise - cgst;
  const taxable = s.total_paise - s.gst_paise - s.round_off_paise;
  const id = uuidv7();
  const displayCode = await allocateDisplayCode(run.tx);
  const { hash } = issueStatusToken(run.deps.keys, id);
  await sql`
    INSERT INTO orders (id, display_code, area_tag, checkout_session_id, status_token, customer_id, customer_name, customer_phone_e164, delivery_address_json,
                        items_snapshot_json, total_paise, payment_mode, status, exception_reasons, subtotal_paise, packaging_fee_paise, delivery_fee_paise,
                        taxable_value_paise, cgst_paise, sgst_paise, round_off_paise, gst_mode, special_instructions, discount_paise, coupon_code, offer_discount_paise)
    VALUES (${id}::uuid, ${displayCode}, ${areaTag}, ${sessionId}::uuid, ${hash}, ${c.id}::uuid, ${c.name}, ${s.customer_phone_e164}, ${JSON.stringify(s.delivery_addr_json)}::jsonb,
            ${JSON.stringify(s.cart_snapshot_json ?? [])}::jsonb, ${s.total_paise}, ${mode}, ${status},
            ${status === 'EXCEPTION_REVIEW' ? exceptionList(run) : []}::text[], ${s.subtotal_paise}, ${s.packaging_fee_paise ?? 0}, ${s.delivery_fee_paise ?? 0},
            ${taxable}, ${cgst}, ${sgst}, ${s.round_off_paise}, ${gstMode}, ${s.special_instructions}, ${s.discount_paise}, ${s.coupon_code}, ${s.offer_discount_paise})`.execute(run.tx.trx);
  run.tx.locks.adopt('orders', [id]);
  return id;
}

function exceptionList(run: Run): string[] {
  const out: string[] = [];
  const ctx = orderCreateCtx(run.env, 'PREPAID');
  if (!ctx.stockValid) out.push('STOCK_CONFLICT');
  if (!['OPEN', 'FORCE_OPEN', 'CLOSING_SOON'].includes(ctx.store)) out.push('STORE_CLOSED');
  return out;
}

async function insertAttempt(run: Run, parent: { m: ExecMachine; id: string }): Promise<string> {
  const id = uuidv7();
  if (parent.m === 'checkout') {
    const s = (await sql<{ total_paise: number | null; n: string }>`
      SELECT total_paise, (SELECT count(*) FROM payment_attempts WHERE checkout_session_id = ${parent.id}::uuid)::text AS n FROM checkout_sessions WHERE id = ${parent.id}::uuid`.execute(run.tx.trx)).rows[0];
    if (!s || s.total_paise === null || s.total_paise <= 0) throw new InvariantViolation('ATTEMPT_WITHOUT_PRICE', 'session pricing not frozen');
    const gid = `CS-${parent.id.replaceAll('-', '').slice(-12)}-ATT${Number(s.n) + 1}`;
    await sql`INSERT INTO payment_attempts (id, purpose, checkout_session_id, gateway_order_id, amount_paise, status, expires_at)
              VALUES (${id}::uuid, 'CHECKOUT_PREPAID', ${parent.id}::uuid, ${gid}, ${s.total_paise}, 'INITIATED', now() + make_interval(mins => ${attemptExpiryMin('CHECKOUT_PREPAID')}))`.execute(run.tx.trx);
  } else {
    const oid = orderIdOf(run);
    const o = (await sql<{ total_paise: number; display_code: string; n: string }>`
      SELECT total_paise, display_code, (SELECT count(*) FROM payment_attempts WHERE order_id = ${oid}::uuid)::text AS n FROM orders WHERE id = ${oid}::uuid`.execute(run.tx.trx)).rows[0];
    if (!o) throw new InvariantViolation('ATTEMPT_WITHOUT_ORDER');
    await sql`INSERT INTO payment_attempts (id, purpose, order_id, gateway_order_id, amount_paise, status, expires_at)
              VALUES (${id}::uuid, 'DOORSTEP_COD_UPI', ${oid}::uuid, ${`${o.display_code}-COD${Number(o.n) + 1}`}, ${o.total_paise}, 'INITIATED', now() + make_interval(mins => ${attemptExpiryMin('DOORSTEP_COD_UPI')}))`.execute(run.tx.trx);
  }
  run.tx.locks.adopt('payment_attempts', [id]);
  return id;
}

async function insertAssignment(run: Run): Promise<string> {
  const oid = orderIdOf(run);
  const riderId = run.env.data.riderId;
  if (oid === null || riderId === undefined || !UUID_RE.test(riderId)) throw new GatewayError('VALIDATION_ERROR', { detail: 'RIDER_REQUIRED' });
  await assertAssignableRider(run.tx, riderId);
  // A dispatch was checked by its guard; a reassignment is a new assignment too (PRD:L347, L356).
  if (run.cmd.event !== 'ASSIGN_RIDER_DISPATCH') assertRiderFree(await lockRider(run.tx, riderId));
  const id = uuidv7();
  const pin = newCode('handover_pin');
  const salt = newSalt();
  await sql`INSERT INTO delivery_assignments (id, order_id, rider_id, status, otp_hash, otp_salt, otp_expires_at, otp_ciphertext)
            VALUES (${id}::uuid, ${oid}::uuid, ${riderId}::uuid, 'ASSIGNED', ${hashCode(run.deps.keys, 'handover_pin', id, salt, pin)}, ${salt},
                    now() + interval '60 minutes', ${seal(run.deps.keys, pin, ASSIGNMENT_PIN_PURPOSE).enc})`.execute(run.tx.trx);
  run.tx.locks.adopt('delivery_assignments', [id]);
  return id;
}

// ------------------------------------------------------------------------------------------- cascades

async function cascadeTargets(run: Run, src: ExecMachine, srcId: string, target: ExecMachine): Promise<string[]> {
  const oid = orderIdOf(run);
  switch (target) {
    case 'checkout': {
      const r = (await sql<{ id: string | null }>`SELECT checkout_session_id::text AS id FROM payment_attempts WHERE id = ${srcId}::uuid`.execute(run.tx.trx)).rows[0];
      return r?.id ? [r.id] : [];
    }
    case 'order': return oid ? [oid] : [];
    case 'cod': return oid && (await sql`SELECT 1 FROM cod_settlements WHERE order_id = ${oid}::uuid`.execute(run.tx.trx)).rows.length > 0 ? [oid] : [];
    case 'assignment': {
      if (!oid) return [];
      const a = await currentAssignment(run.tx, oid);
      return a ? [a.id] : [];
    }
    case 'payment': {
      if (src === 'cod') {
        const r = (await sql<{ id: string | null }>`SELECT payment_attempt_id::text AS id FROM cod_settlements WHERE order_id = ${srcId}::uuid`.execute(run.tx.trx)).rows[0];
        return r?.id ? [r.id] : [];
      }
      if (src === 'checkout') {
        return (await sql<{ id: string }>`SELECT id::text AS id FROM payment_attempts WHERE checkout_session_id = ${srcId}::uuid AND status IN ('INITIATED','PENDING') ORDER BY id`.execute(run.tx.trx)).rows.map((r) => r.id);
      }
      return [];
    }
    case 'refund': return [];
  }
}

// ------------------------------------------------------------------------------------------- effects

const REFUND_WA: Record<string, Wa2Reason> = {
  COUNTER_REJECTED: 'COUNTER_REJECTED',
  CANCELLED_BY_COUNTER: 'CANCELLED_BY_COUNTER',
  LATE_CAPTURE: 'LATE_CAPTURED',
  SWITCHED_TO_COD_LATE_CAPTURE: 'LATE_CAPTURED',
  DOORSTEP_DUPLICATE_QR: 'DOORSTEP_DUPLICATE_QR',
  DELIVERY_FAILED_RESTAURANT_OR_RIDER_FAULT: 'DELIVERY_FAILED',
};

async function apply(run: Run, m: ExecMachine, id: string, ctx: AnyCtx, e: Effect, to: string, actor: Actor, local: Local, event: string): Promise<void> {
  const tx = run.tx;
  switch (e.kind) {
    case 'CASCADE': {
      for (const t of await cascadeTargets(run, m, id, e.machine as ExecMachine)) await step(run, e.machine as ExecMachine, t, e.event, actor, true);
      return;
    }
    case 'CREATE': {
      // The created row's own CREATE guard must agree with the state the parent asked for (resolveOrThrow).
      await create(run, e.machine as ExecMachine, e.state, { m, id, event }, actor);
      return;
    }
    case 'REFUND_DUE': {
      const attemptId = m === 'payment' ? id : await capturedAttemptOf(run);
      const r = await createRefundDue(tx, { paymentAttemptId: attemptId, orderId: orderIdOf(run), reason: e.reason });
      local.refund = { reason: REFUND_WA[e.reason] ?? 'DELIVERY_FAILED', amountPaise: r.amountPaise, refundId: r.refundId };
      if (r.inserted) {
        tx.locks.adopt('refund_ledger', [r.id]);
        const rctx = await refundCtx(run.env, r.id, orderIdOf(run), e.reason);
        const res = resolveTransition(def('refund'), null, 'CREATE_REFUND_OBLIGATION', 'SYSTEM', rctx);
        if (!res.ok) throw new InvariantViolation('REFUND_CREATE_REFUSED', e.reason);
        recordEvent(run, 'refund', r.id, null, res.to, 'SYSTEM', 1, 'CREATE_REFUND_OBLIGATION');
        await applyAll(run, 'refund', r.id, rctx, res.effects, res.to, 'SYSTEM', 'CREATE_REFUND_OBLIGATION');
      }
      return;
    }
    case 'SET_REFUND_ELIGIBILITY':
      await sql`UPDATE orders SET refund_eligibility = ${e.value} WHERE id = ${id}::uuid`.execute(tx.trx);
      return;
    case 'CASH_LEDGER': {
      const oid = orderIdOf(run);
      if (oid === null) throw new InvariantViolation('CASH_WITHOUT_ORDER');
      if (e.status === 'PENDING_HANDOVER') {
        const a = await currentAssignment(tx, oid);
        if (!a) throw new InvariantViolation('CASH_WITHOUT_ASSIGNMENT');
        await recordCashPendingHandover(tx, a.id);
      } else if (e.status === 'ACKNOWLEDGED') {
        const by = run.cmd.actorId ?? undefined;
        await setCashLedgerStatus(tx, oid, 'ACKNOWLEDGED', by);
      } else {
        await setCashLedgerStatus(tx, oid, 'DISPUTED');
      }
      return;
    }
    case 'ENQUEUE_WA': {
      const input = await waInput(run, m, id, e.message, to, local);
      if (input === null) return;
      const r = await enqueueWa(tx, run.deps.keys, input);
      if (r.inserted) tx.effects.bossJobs.push({ queue: 'wa-dispatch', data: { outboxId: r.id }, opts: { singletonKey: `outbox:${r.id}` } });
      if (input.message === 'WA3') {
        // BD-163: the PIN by WhatsApp as well as on the order page (#14). Read where #14 reads it, in this same
        // transaction, after this command's CREATE / rotate wrote it; it is sealed again for the outbox (BD-24).
        const p = await pinMessage(run, input);
        const q = await enqueueWa(tx, run.deps.keys, p);
        if (q.inserted) tx.effects.bossJobs.push({ queue: 'wa-dispatch', data: { outboxId: q.id }, opts: { singletonKey: `outbox:${q.id}` } });
      }
      return;
    }
    case 'ENQUEUE_PRINT': {
      const oid = orderIdOf(run);
      if (oid === null) throw new InvariantViolation('PRINT_WITHOUT_ORDER');
      const q = await queueSlip(tx, run.deps.slips, { orderId: oid, printerRole: e.printerRole, jobType: e.jobType, reason: run.cmd.facts?.reason ?? null });
      if (q.noteWithheld) run.result.alerts.push({ target: 'COUNTER', what: 'KOT_NOTE_WITHHELD', orderId: oid });
      return;
    }
    case 'SKIP_PRINT_JOBS':
      if (e.jobIds.length > 0) {
        run.tx.locks.claim('print_jobs', [...e.jobIds].sort()); // held since lockGraph (rank 2b); throws if not
        await sql`UPDATE print_jobs SET status = 'STALE_SKIPPED' WHERE id = ANY(${[...e.jobIds]}::uuid[]) AND order_id = ${id}::uuid AND status IN ('PENDING','FAILED')`.execute(tx.trx);
      }
      return;
    case 'EXTERNAL': {
      if (e.call === 'CF_REFUND') {
        const refundId = m === 'refund' ? (await sql<{ refund_id: string }>`SELECT refund_id FROM refund_ledger WHERE id = ${id}::uuid`.execute(tx.trx)).rows[0]?.refund_id : local.refund?.refundId;
        if (refundId === undefined) throw new InvariantViolation('CF_REFUND_WITHOUT_REFUND');
        if (run.env.facts.cfRefundSent === true) { // already asked: look later, in case Cashfree's webhook never comes (BD-81)
          for (const s of [3600, 86_400]) tx.effects.bossJobs.push({ queue: 'cf-refund', data: { refundId, look: true }, opts: { singletonKey: `refund:${refundId}:look:${s}`, startAfter: s } });
          return;
        }
        if (!tx.effects.bossJobs.some((j) => j.opts?.singletonKey === `refund:${refundId}`)) {
          tx.effects.bossJobs.push({ queue: 'cf-refund', data: { refundId }, opts: { singletonKey: `refund:${refundId}` } });
        }
        return;
      }
      const target = e.call === 'CF_CREATE_ORDER' ? (m === 'payment' ? id : run.lastCreated.payment) : id;
      if (target === undefined) throw new InvariantViolation('EXTERNAL_WITHOUT_TARGET', e.call);
      const tm: ExecMachine = e.call === 'CF_CREATE_ORDER' ? 'payment' : m;
      if (!run.result.externals.some((x) => x.call === e.call && x.id === target)) run.result.externals.push({ call: e.call, machine: tm, id: target });
      return;
    }
    case 'RESPOND':
      run.result.respond ??= e.code;
      return;
    case 'ALERT':
      run.result.alerts.push({ target: e.target, what: e.what, orderId: orderIdOf(run) });
      return;
    case 'COOKIE':
      if (!run.result.cookies.includes(e.name)) run.result.cookies.push(e.name);
      return;
    case 'TIMER':
      if (m === 'payment' && e.what.startsWith('cf-recon')) {
        const doorstep = (ctx as { purpose?: string }).purpose === 'DOORSTEP_COD_UPI';
        const steps = reconStepsMin(doorstep ? 'DOORSTEP_COD_UPI' : 'CHECKOUT_PREPAID'); // C2 §7.1 L497 + BD-109
        for (const [i, min] of steps.entries()) {
          tx.effects.bossJobs.push({ queue: 'cf-recon', data: { attemptId: id, step: i + 1 }, opts: { singletonKey: `recon:${id}:${i + 1}`, startAfter: min * 60 } });
        }
        return;
      }
      run.result.timers.push({ what: e.what, machine: m, id });
      return;
    case 'SET':
      await setField(run, m, id, e.field, e.value);
      return;
  }
}

/** The order's captured attempt: the session's Prepaid capture, else a doorstep UPI capture (BD-02). */
async function capturedAttemptOf(run: Run): Promise<string> {
  const oid = orderIdOf(run);
  const r = (await sql<{ id: string }>`
    SELECT pa.id::text AS id FROM payment_attempts pa JOIN orders o ON o.id = ${oid}::uuid
     WHERE pa.status = 'CAPTURED' AND ((pa.purpose = 'CHECKOUT_PREPAID' AND pa.checkout_session_id = o.checkout_session_id) OR (pa.purpose = 'DOORSTEP_COD_UPI' AND pa.order_id = o.id))
     ORDER BY pa.created_at DESC LIMIT 1`.execute(run.tx.trx)).rows[0];
  if (!r) throw new InvariantViolation('REFUND_NOT_CAPTURED', 'no captured attempt for this order');
  return r.id;
}

/** BD-163: the PIN message that goes with this WA #3 (same customer, assignment and resend round). */
async function pinMessage(run: Run, w: Extract<WaInput, { message: 'WA3' }>): Promise<WaInput> {
  const a = (await sql<{ c: string }>`SELECT otp_ciphertext AS c FROM delivery_assignments WHERE id = ${w.assignmentId}::uuid`.execute(run.tx.trx)).rows[0];
  if (!a) throw new InvariantViolation('WA_WITHOUT_ASSIGNMENT');
  const pin = open(run.deps.keys, { enc: a.c }, ASSIGNMENT_PIN_PURPOSE);
  return { message: 'WA3_PIN', assignmentId: w.assignmentId, pin, resendCount: w.resendCount, orderId: w.orderId, displayCode: w.displayCode, to: w.to };
}

async function waInput(run: Run, m: ExecMachine, id: string, message: WaInput['message'], to: string, local: Local): Promise<WaInput | null> {
  if (message === 'COD_OTP') {
    if (!run.lastOtp) throw new InvariantViolation('COD_OTP_NOT_ROTATED');
    const s = (await sql<{ phone: string }>`SELECT customer_phone_e164 AS phone FROM checkout_sessions WHERE id = ${id}::uuid`.execute(run.tx.trx)).rows[0];
    if (!s) throw new InvariantViolation('COD_OTP_WITHOUT_SESSION');
    return { message, checkoutSessionId: id, otpId: run.lastOtp.id, otp: run.lastOtp.otp, to: s.phone };
  }
  const oid = orderIdOf(run);
  if (oid === null) {
    // BD-58: a late capture that never became an order. The customer paid, so they hear about the refund.
    if (message !== 'WA2_REFUND' || m !== 'payment' || !local.refund) return null;
    const p = (await sql<{ reference: string | null; phone: string | null }>`
      SELECT pa.cf_payment_id AS reference, s.customer_phone_e164 AS phone
        FROM payment_attempts pa JOIN checkout_sessions s ON s.id = pa.checkout_session_id WHERE pa.id = ${id}::uuid`.execute(run.tx.trx)).rows[0];
    if (!p?.phone || !p.reference) return null;
    return { message, reason: local.refund.reason, refundPaise: local.refund.amountPaise, paymentAttemptId: id, reference: p.reference, to: p.phone };
  }
  const o = (await sql<{ display_code: string; phone: string; total_paise: number; area_tag: string; payment_mode: PaymentMode; status: string }>`
    SELECT display_code, customer_phone_e164 AS phone, total_paise, area_tag, payment_mode, status FROM orders WHERE id = ${oid}::uuid`.execute(run.tx.trx)).rows[0];
  if (!o) throw new InvariantViolation('WA_WITHOUT_ORDER');
  const ref = { orderId: oid, displayCode: o.display_code, to: o.phone };
  switch (message) {
    case 'WA1A': case 'WA1B': return { message, totalPaise: o.total_paise, ...ref };
    case 'WA4': return { message, ...ref };
    case 'WA3_PIN': throw new InvariantViolation('WA3_PIN_NOT_AN_EFFECT', 'queued only with WA #3 (BD-163)');
    case 'WA2_REFUND':
      if (!local.refund) throw new InvariantViolation('WA2_REFUND_WITHOUT_REFUND');
      return { message, reason: local.refund.reason, refundPaise: local.refund.amountPaise, ...ref };
    case 'WA2_NEUTRAL': {
      const status = m === 'order' ? to : o.status;
      const reason: Wa2Reason = status === 'CANCELLED_BY_COUNTER' ? 'CANCELLED_BY_COUNTER' : status === 'DELIVERY_FAILED' ? 'DELIVERY_FAILED' : 'COUNTER_REJECTED';
      return { message, reason, ...ref };
    }
    case 'WA3': case 'BOY_WA': {
      const aid = m === 'assignment' && message === 'WA3' && !run.lastCreated.assignment ? id : run.lastCreated.assignment ?? id;
      const a = (await sql<{ name: string; rider_phone: string; resend: number }>`
        SELECT s.name, s.phone_e164 AS rider_phone, da.otp_resend_count AS resend FROM delivery_assignments da JOIN staff_users s ON s.id = da.rider_id WHERE da.id = ${aid}::uuid`.execute(run.tx.trx)).rows[0];
      if (!a) throw new InvariantViolation('WA_WITHOUT_ASSIGNMENT');
      if (message === 'BOY_WA') {
        if (!E164_IN.test(a.rider_phone)) throw new InvariantViolation('RIDER_PHONE', 'rider phone is not an Indian mobile');
        return { message, assignmentId: aid, areaTag: o.area_tag, paymentMode: o.payment_mode, totalPaise: o.total_paise, orderId: oid, displayCode: o.display_code, to: a.rider_phone };
      }
      return { message, assignmentId: aid, riderName: a.name, riderPhone: a.rider_phone, resendCount: a.resend, ...ref };
    }
  }
}

// ------------------------------------------------------------------------------------------- SET

/** Every SET field of the six machines (C1 tables) and how it is written. Unknown fields throw (tested). */
export const SET_FIELDS = [
  'checkout.expires_at', 'checkout.cart_snapshot_json', 'checkout.customers.dpdp_consent_at', 'checkout.zone_id', 'checkout.cod_verification_otps',
  'payment.gateway_order_id', 'payment.expires_at', 'payment.failure_reason', 'payment.cf_payment_id,utr,payment_rail', 'payment.cf_payment_id,utr',
  'order.display_code', 'order.exception_reasons', 'order.kitchen_mode_snapshot', 'order.kot_emergency_flagged', 'order.cancel_verbal_confirmed_at',
  'order.staff_users.on_duty', 'order.delivered_at', 'order.customers.delivered_orders_count', 'order.cache:cust:elig', 'order.failure_fault_class',
  'assignment.otp', 'assignment.otp_expires_at', 'assignment.verified_at', 'assignment.otp_attempts', 'assignment.otp_resend_count', 'assignment.override_reason', 'assignment.started_at',
  'cod.expected_paise', 'cod.payment_attempt_id',
  'refund.refund_id', 'refund.reason', 'refund.refund_arn,confirmed_at', 'refund.failure_reason',
] as const;

const short = (s: string | undefined, max: number): string | null => (s === undefined ? null : s.replace(/\s+/g, ' ').trim().slice(0, max) || null);

async function setField(run: Run, m: ExecMachine, id: string, field: string, value: string): Promise<void> {
  const t = run.tx.trx;
  const d = run.env.data;
  const f = run.env.facts;
  const created = run.lastCreated[m] === id; // set at insert time
  switch (`${m}.${field}`) {
    case 'checkout.expires_at':
      if (value.startsWith('GREATEST')) {
        // BD-26(a)/C1:L176: the session outlives its newest attempt by 5 minutes.
        await sql`UPDATE checkout_sessions SET expires_at = GREATEST(expires_at, (SELECT expires_at FROM payment_attempts WHERE id = ${run.lastCreated.payment ?? null}::uuid) + interval '5 minutes')
                   WHERE id = ${id}::uuid`.execute(t);
      }
      return; // 'now()+30m' is written by the QR_SCANNED insert
    case 'checkout.cart_snapshot_json':
      if (value === 'input') {
        if (!Array.isArray(d.cart) || d.cart.length === 0 || d.cart.length > 50) throw new GatewayError('VALIDATION_ERROR', { detail: 'CART' });
        const mv = d.menuVersion;
        if (mv !== undefined && (!Number.isSafeInteger(mv) || mv < 1)) throw new GatewayError('VALIDATION_ERROR', { detail: 'MENU_VERSION' });
        const note = d.specialInstructions === undefined ? undefined : d.specialInstructions === null ? null : short(d.specialInstructions, 150);
        // BD-67: the cart, its note and the menu version it was priced against are written together.
        await sql`UPDATE checkout_sessions SET cart_snapshot_json = ${JSON.stringify(d.cart)}::jsonb,
                    menu_version = COALESCE(${mv ?? null}::int, menu_version),
                    special_instructions = CASE WHEN ${note === undefined} THEN special_instructions ELSE ${note ?? null} END
                  WHERE id = ${id}::uuid`.execute(t);
      } else {
        const p = d.pricing;
        const ints = p && [p.subtotal_paise, p.discount_paise ?? 0, p.offer_discount_paise ?? 0, p.packaging_fee_paise, p.delivery_fee_paise, p.taxable_value_paise, p.cgst_paise, p.sgst_paise, p.total_paise].every((n) => Number.isSafeInteger(n) && n >= 0);
        if (!p || !ints || !Number.isSafeInteger(p.round_off_paise) || p.total_paise <= 0 || p.subtotal_paise <= 0
          || p.taxable_value_paise + p.cgst_paise + p.sgst_paise + p.round_off_paise !== p.total_paise) {
          throw new GatewayError('VALIDATION_ERROR', { detail: 'PRICING' });
        }
        if (!GST_MODES.includes(p.gst_mode)) throw new GatewayError('VALIDATION_ERROR', { detail: 'PRICING' });
        // BD-160 g: the dish cuts are worked out again from the session cart and the live offers (online only)
        const offer = p.offer_discount_paise ?? 0;
        const prepaid = run.env.event === 'SELECT_PREPAID';
        const cartRaw = (await sql<{ cart: unknown }>`SELECT cart_snapshot_json AS cart FROM checkout_sessions WHERE id = ${id}::uuid`.execute(t)).rows[0]?.cart;
        const cart = Array.isArray(cartRaw) ? (cartRaw as Array<CartPlateLine & Record<string, unknown>>) : [];
        const cuts = prepaid ? await onlineCuts(t, cart, run.env.nowMs) : null;
        if (cuts === null ? offer !== 0 : cuts.totalPaise !== offer) {
          if (cuts === null) throw new GatewayError('VALIDATION_ERROR', { detail: 'PRICING' });
          throw new GatewayError('PRICE_OR_ZONE_CHANGED', { detail: 'OFFER_CHANGED' });
        }
        // BD-159 f: the coupon is checked again with its row locked (rank 2c) and the use reserved with the price
        const discount = p.discount_paise ?? 0;
        let couponId: string | null = null;
        if (d.coupon !== undefined) {
          const cust = (await sql<{ id: string }>`SELECT c.id::text AS id FROM checkout_sessions s JOIN customers c ON c.phone_e164 = s.customer_phone_e164
                                                  WHERE s.id = ${id}::uuid`.execute(t)).rows[0]?.id ?? null;
          const v = await checkCoupon(t, { code: d.coupon.code, sessionId: id, customerId: cust, subtotalPaise: p.subtotal_paise, nowMs: run.env.nowMs, prepaid, lock: run.tx,
            ...(cuts === null ? {} : { cart: { lines: cuts.plateLines, cuts: cuts.lines, offerPaise: offer } }) });
          if (!v.ok) throw new GatewayError('COUPON_NOT_VALID', { detail: v.reason });
          if (v.discountPaise !== discount || cust === null) throw new GatewayError('PRICE_OR_ZONE_CHANGED', { detail: 'COUPON_CHANGED' });
          await setRedemption(run.tx, id, { couponId: v.couponId, customerId: cust, discountPaise: v.discountPaise });
          couponId = v.couponId;
        } else {
          if (discount !== 0) throw new GatewayError('VALIDATION_ERROR', { detail: 'PRICING' });
          await setRedemption(run.tx, id, null);
        }
        // BD-140: the GST mode is frozen with the amounts, so the order keeps the mode it was priced with
        await sql`UPDATE checkout_sessions SET subtotal_paise = ${p.subtotal_paise}, packaging_fee_paise = ${p.packaging_fee_paise}, delivery_fee_paise = ${p.delivery_fee_paise},
                    gst_paise = ${p.cgst_paise + p.sgst_paise}, round_off_paise = ${p.round_off_paise}, total_paise = ${p.total_paise}, gst_mode = ${p.gst_mode},
                    discount_paise = ${discount}, coupon_id = ${couponId}::uuid, offer_discount_paise = ${offer},
                    cart_snapshot_json = ${JSON.stringify(cart.map((l, i) => {
                      // BD-160 i: each frozen line records the offer and the cut charged (a cash price clears them)
                      const { offer_id: _o, offer_cut_paise: _c, ...rest } = l;
                      const c = cuts?.lines[i];
                      return c && c.offerId !== null ? { ...rest, offer_id: c.offerId, offer_cut_paise: c.cutPaise } : rest;
                    }))}::jsonb WHERE id = ${id}::uuid`.execute(t);
      }
      return;
    case 'checkout.customers.dpdp_consent_at': {
      // BD-49 D1: the customer row carries name + consent from SUBMIT_DETAILS; the order copies the name later.
      const name = short(d.customerName, 60);
      const phone = d.phone;
      const version = short(d.dpdpConsentVersion, 32);
      if (name === null || phone === undefined || !E164_IN.test(phone) || version === null || d.address === undefined) throw new GatewayError('VALIDATION_ERROR', { detail: 'DETAILS' });
      await sql`UPDATE checkout_sessions SET customer_phone_e164 = ${phone}, delivery_addr_json = ${JSON.stringify(d.address)}::jsonb WHERE id = ${id}::uuid`.execute(t);
      run.tx.locks.claim('customers'); // upsert: the row may be new; ON CONFLICT locks an existing one
      await sql`INSERT INTO customers (id, phone_e164, name, dpdp_consent_at, dpdp_consent_version) VALUES (${uuidv7()}::uuid, ${phone}, ${name}, now(), ${version})
                ON CONFLICT (phone_e164) DO UPDATE SET name = EXCLUDED.name, dpdp_consent_at = now(), dpdp_consent_version = EXCLUDED.dpdp_consent_version, updated_at = now()`.execute(t);
      return;
    }
    case 'checkout.zone_id':
      if (d.zoneId === undefined || !UUID_RE.test(d.zoneId)) throw new GatewayError('VALIDATION_ERROR', { detail: 'ZONE' });
      await sql`UPDATE checkout_sessions SET zone_id = ${d.zoneId}::uuid WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'checkout.cod_verification_otps': {
      const s = (await sql<{ phone: string | null }>`SELECT customer_phone_e164 AS phone FROM checkout_sessions WHERE id = ${id}::uuid`.execute(t)).rows[0];
      if (!s?.phone) throw new InvariantViolation('COD_OTP_WITHOUT_PHONE');
      const otpId = uuidv7();
      const otp = newCode('cod_otp');
      const salt = newSalt();
      await sql`INSERT INTO cod_verification_otps (id, phone_e164, otp_hash, otp_salt, expires_at)
                VALUES (${otpId}::uuid, ${s.phone}, ${hashCode(run.deps.keys, 'cod_otp', otpId, salt, otp)}, ${salt}, now() + interval '5 minutes')`.execute(t);
      run.lastOtp = { id: otpId, otp };
      return;
    }
    case 'payment.gateway_order_id': case 'order.display_code': case 'order.exception_reasons': case 'cod.expected_paise': case 'refund.refund_id': case 'refund.reason':
      return; // written by the insert
    case 'payment.expires_at':
      await sql`UPDATE payment_attempts SET expires_at = now() + make_interval(mins => ${attemptExpiryMin(value === 'now()+expiry:DOORSTEP_COD_UPI' ? 'DOORSTEP_COD_UPI' : 'CHECKOUT_PREPAID')}) WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'payment.failure_reason':
      await sql`UPDATE payment_attempts SET failure_reason = ${short(d.webhook?.failureReason, 200) ?? 'UNKNOWN'} WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'payment.cf_payment_id,utr,payment_rail': case 'payment.cf_payment_id,utr': {
      const w = d.webhook;
      await sql`UPDATE payment_attempts SET cf_payment_id = ${short(w?.cfPaymentId, 64)}, utr = ${short(w?.utr, 64)},
                  payment_rail = CASE WHEN ${field.endsWith('payment_rail')} THEN ${w?.rail ?? null} ELSE payment_rail END WHERE id = ${id}::uuid`.execute(t);
      return;
    }
    case 'order.kitchen_mode_snapshot':
      await sql`UPDATE orders SET kitchen_mode_snapshot = ${value} WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'order.kot_emergency_flagged':
      await sql`UPDATE orders SET kot_emergency_flagged = true WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'order.cancel_verbal_confirmed_at':
      await sql`UPDATE orders SET cancel_verbal_confirmed_at = now() WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'order.staff_users.on_duty':
      // the rider's row was locked (rank 7) when the dispatch guard read it
      await sql`UPDATE staff_users SET is_on_duty = true, duty_updated_at = now() WHERE id = ${d.riderId ?? null}::uuid`.execute(t);
      return;
    case 'order.delivered_at':
      await sql`UPDATE orders SET delivered_at = now() WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'order.customers.delivered_orders_count': {
      const c = (await sql<{ id: string }>`SELECT customer_id::text AS id FROM orders WHERE id = ${id}::uuid`.execute(t)).rows[0];
      if (!c) throw new InvariantViolation('ORDER_WITHOUT_CUSTOMER');
      run.tx.locks.claim('customers', [c.id]);
      await sql`UPDATE customers SET delivered_orders_count = delivered_orders_count + 1, updated_at = now() WHERE id = ${c.id}::uuid`.execute(t);
      return;
    }
    case 'order.cache:cust:elig': {
      const p = (await sql<{ phone: string }>`SELECT customer_phone_e164 AS phone FROM orders WHERE id = ${id}::uuid`.execute(t)).rows[0];
      if (p) run.tx.effects.invalidateCacheKeys.push(`cust:elig:${p.phone}`); // C1:L294
      return;
    }
    case 'order.failure_fault_class':
      await sql`UPDATE orders SET failure_fault_class = ${f.failureFaultClass ?? null} WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'assignment.otp': {
      if (created) return; // the insert generated it
      const pin = newCode('handover_pin');
      const salt = newSalt();
      // RT-19: hash, salt and ciphertext rotate together
      await sql`UPDATE delivery_assignments SET otp_hash = ${hashCode(run.deps.keys, 'handover_pin', id, salt, pin)}, otp_salt = ${salt},
                  otp_ciphertext = ${seal(run.deps.keys, pin, ASSIGNMENT_PIN_PURPOSE).enc} WHERE id = ${id}::uuid`.execute(t);
      return;
    }
    case 'assignment.otp_expires_at':
      if (created) return;
      await sql`UPDATE delivery_assignments SET otp_expires_at = now() + interval '30 minutes' WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'assignment.verified_at':
      await sql`UPDATE delivery_assignments SET verified_at = now() WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'assignment.otp_attempts':
      await sql`UPDATE delivery_assignments SET otp_attempts = CASE WHEN ${value} = 'reset' THEN 0 ELSE otp_attempts + 1 END WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'assignment.otp_resend_count':
      await sql`UPDATE delivery_assignments SET otp_resend_count = otp_resend_count + 1 WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'assignment.started_at': // BD-139
      await sql`UPDATE delivery_assignments SET started_at = now() WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'assignment.override_reason':
      await sql`UPDATE delivery_assignments SET override_reason = ${short(f.overrideReason, 200)} WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'cod.payment_attempt_id':
      await sql`UPDATE cod_settlements SET payment_attempt_id = ${value === 'null' ? null : run.lastCreated.payment ?? null}::uuid WHERE order_id = ${id}::uuid`.execute(t);
      return;
    case 'refund.refund_arn,confirmed_at':
      await sql`UPDATE refund_ledger SET refund_arn = ${short(f.refundArn, 64)}, confirmed_at = now() WHERE id = ${id}::uuid`.execute(t);
      return;
    case 'refund.failure_reason':
      await sql`UPDATE refund_ledger SET failure_reason = ${short(f.reason, 200) ?? value} WHERE id = ${id}::uuid`.execute(t);
      return;
    default:
      throw new InvariantViolation('SET_UNHANDLED', `${m}.${field}`);
  }
}

/**
 * Columns the 0001 CHECKs require with a state that no C1 row lists as a SET (BD-49): REFUND_INITIATED needs
 * initiated_at (chk_refund_initiated_at); MANUAL_DASHBOARD_CONFIRMED needs the Cashfree reference the guard
 * already demanded (chk_refund_manual_evidence); COUNTER_RECORD_CASH_AND_OVERRIDE (C1:L353) reaches
 * COMPLETED_OVERRIDE, which needs override_reason (chk_da_override_reason): the guard's reason is stored.
 * Written before the CAS, like the row's own SETs.
 */
async function stateImpliedWrites(run: Run, m: ExecMachine, id: string, event: string, actor: Actor): Promise<void> {
  const f = run.env.facts;
  if (m === 'assignment' && event === 'COUNTER_RECORD_CASH_AND_OVERRIDE') {
    await sql`UPDATE delivery_assignments SET override_reason = ${short(f.overrideReason ?? f.reason, 200)} WHERE id = ${id}::uuid`.execute(run.tx.trx);
    return;
  }
  if (m === 'assignment' && event === 'COUNTER_REASSIGN_RIDER') { // C1:L355: who took the bag back from the old rider
    await sql`UPDATE delivery_assignments SET custody_confirmed_by = ${run.cmd.actorId ?? null}::uuid WHERE id = ${id}::uuid`.execute(run.tx.trx);
    return;
  }
  if (m !== 'refund') return;
  if (event === 'TRIGGER_CF_REFUND_API') {
    const by = actor === 'COUNTER' || actor === 'ADMIN' ? run.cmd.actorId ?? null : null;
    await sql`UPDATE refund_ledger SET initiated_at = now(), initiated_by = ${by}::uuid, cf_refund_id = COALESCE(${short(f.cfRefundId, 64)}, cf_refund_id) WHERE id = ${id}::uuid`.execute(run.tx.trx);
  } else if (event === 'MANUAL_DASHBOARD_FALLBACK') {
    await sql`UPDATE refund_ledger SET cf_refund_id = COALESCE(${short(f.cfRefundId, 64)}, cf_refund_id), refund_arn = COALESCE(${short(f.refundArn, 64)}, refund_arn)
               WHERE id = ${id}::uuid`.execute(run.tx.trx);
  }
}

// ------------------------------------------------------------------------------------------- entry point

function emptyResult(m: ExecMachine): ExecResult {
  return { machine: m, id: '', status: '', version: 0, respond: null, cookies: [], alerts: [], externals: [], timers: [], transitions: [] };
}

async function once(db: Kysely<DB>, ports: GatewayPorts, deps: ExecutorDeps, cmd: Command): Promise<ExecResult> {
  return runTransition(db, ports, (tx) => runInTx(db, tx, deps, cmd));
}

/**
 * Runs one command inside a transaction the caller owns (BD-63): the api claims a Class A idempotency key (rank 0)
 * first, then the command locks its graph (rank 1+) in the same transaction. Throws `GraphChanged` when the rows
 * moved between discovery and locking: the caller must roll back and rerun the whole unit (`executeCommand` does).
 */
export async function executeCommandInTx(db: Kysely<DB>, tx: TxCtx, deps: ExecutorDeps, cmd: Command): Promise<ExecResult> {
  assertIds(cmd);
  return runInTx(db, tx, deps, cmd);
}

const newRun = (tx: TxCtx, deps: ExecutorDeps, cmd: Command, graph: Graph, now: Date): Run => ({
  tx, cmd, deps, graph, stack: [], events: [], result: emptyResult(cmd.machine), lastCreated: {}, lastOtp: null,
  env: { tx, keys: deps.keys, nowMs: now.getTime(), event: cmd.event, actor: cmd.actor, actorId: cmd.actorId ?? null, data: cmd.data ?? {}, facts: cmd.facts ?? {} },
});

const unconfirmedDoorstep = async (tx: TxCtx, orderId: string): Promise<string | null> =>
  (await sql<{ id: string }>`SELECT id::text AS id FROM payment_attempts WHERE order_id = ${orderId}::uuid AND purpose = 'DOORSTEP_COD_UPI' AND status = 'INITIATED'`.execute(tx.trx)).rows[0]?.id ?? null;

/**
 * #44 Txn 1 (C1:L394, RT-03): the order's doorstep attempt while the COD stays UNCOLLECTED. An attempt whose Cashfree
 * order was never confirmed is used again by create() (same gateway_order_id), so a retry or a second tap never opens another one.
 * Txn 2 runs GENERATE_DOORSTEP_QR, which links it.
 */
export async function openDoorstepAttempt(db: Kysely<DB>, tx: TxCtx, deps: ExecutorDeps, i: { orderId: string; riderId: string }): Promise<string> {
  const graph = await discoverAndLock(db, tx, { machine: 'cod', id: i.orderId }, false);
  const cod = await rowState(tx, 'cod', i.orderId);
  if (cod.status !== 'UNCOLLECTED') throw new GatewayError('INVALID_STATE_TRANSITION', { detail: 'COD_NOT_UNCOLLECTED' });
  const run = newRun(tx, deps, { machine: 'cod', id: i.orderId, event: 'GENERATE_DOORSTEP_QR', actor: 'DELIVERY_BOY', actorId: i.riderId }, graph, new Date());
  const id = await create(run, 'payment', 'INITIATED', { m: 'cod', id: i.orderId, event: 'GENERATE_DOORSTEP_QR' }, 'DELIVERY_BOY');
  for (const ev of run.events) await appendEvent(tx, ev);
  return id;
}

/**
 * #49 (C1:L361, L993): a rider whose bag was taken back says they had already taken the cash. One DISPUTED row per
 * assignment, for the settlement's amount (never the rider's). It is evidence for the Admin: it counts as nobody's
 * cash in hand and does not touch the settlement, so the new rider carries on. The caller has checked who is asking.
 */
export async function reportRevokedCash(tx: TxCtx, i: { assignmentId: string; note?: string | undefined }): Promise<void> {
  const a = (await sql<{ order_id: string; rider_id: string; sid: string }>`
    SELECT da.order_id::text AS order_id, da.rider_id::text AS rider_id, o.checkout_session_id::text AS sid
      FROM delivery_assignments da JOIN orders o ON o.id = da.order_id WHERE da.id = ${i.assignmentId}::uuid`.execute(tx.trx)).rows[0];
  if (!a) throw new GatewayError('NOT_FOUND', { detail: 'assignment' });
  await lockRows(tx, 'checkout_sessions', [a.sid]);
  await lockRows(tx, 'orders', [a.order_id]);
  const row = (await lockRows(tx, 'delivery_assignments', [i.assignmentId])).get(i.assignmentId.toLowerCase())!;
  if (row.status !== 'REVOKED') throw new GatewayError('INVALID_STATE_TRANSITION', { current: row, detail: 'ASSIGNMENT_NOT_REVOKED' });
  const cod = (await sql<{ expected_paise: number }>`SELECT expected_paise FROM cod_settlements WHERE order_id = ${a.order_id}::uuid`.execute(tx.trx)).rows[0];
  if (!cod) throw new GatewayError('INVALID_STATE_TRANSITION', { current: row, detail: 'NOT_A_COD_ORDER' });
  // an Admin dispute (C1:L356) already closed this rider's row as DISPUTED: same fact, same answer
  if ((await sql`SELECT 1 FROM cash_handover_ledger WHERE assignment_id = ${i.assignmentId}::uuid`.execute(tx.trx)).rows.length > 0) return;
  const id = uuidv7();
  tx.locks.adopt('cash_handover_ledger', [id]);
  await sql`INSERT INTO cash_handover_ledger (id, rider_id, order_id, assignment_id, amount_paise, status)
            VALUES (${id}::uuid, ${a.rider_id}::uuid, ${a.order_id}::uuid, ${i.assignmentId}::uuid, ${cod.expected_paise}, 'DISPUTED')`.execute(tx.trx);
  await appendEvent(tx, { aggregate: 'cash', aggregateId: id, orderId: a.order_id, fromStatus: null, toStatus: 'DISPUTED', actorRole: 'DELIVERY_BOY', actorId: a.rider_id,
    reason: await screenReason(tx, a.order_id, i.note), metadata: { event: 'REPORT_REVOKED_CASH' } });
}

async function runInTx(db: Kysely<DB>, tx: TxCtx, deps: ExecutorDeps, cmd: Command): Promise<ExecResult> {
  {
    const now = (await sql<{ now: Date }>`SELECT now() AS now`.execute(tx.trx)).rows[0]?.now ?? new Date();
    const data = cmd.data ?? {};
    const start = cmd.id !== null ? { machine: cmd.machine, id: cmd.id }
      : cmd.machine === 'refund' && data.orderId !== undefined ? { orderId: data.orderId } : null;
    const graph = await discoverAndLock(db, tx, start, KOT_LOCK_EVENTS.has(`${cmd.machine}.${cmd.event}`), cmd.machine === 'checkout' && cmd.event === 'VERIFY_COD_OTP');
    const run = newRun(tx, deps, cmd, graph, now);
    let id = cmd.id;
    if (id === null) id = await createFromCommand(run);
    else {
      const out = await step(run, cmd.machine, id, cmd.event, cmd.actor, false);
      if (out.kind === 'noop') run.result.noop = 'UPI_REQUIRED_FIRST_ORDER';
      if (out.kind === 'refused') run.result.refused = out.detail === undefined ? { code: out.code } : { code: out.code, detail: out.detail };
    }
    const why = await eventReason(run);
    // the first event is the command's own row; the rest are its cascades. BD-07a: events last
    for (const [i, ev] of run.events.entries()) await appendEvent(tx, i === 0 ? { ...ev, reason: why } : ev);
    const fin = await rowState(tx, cmd.machine, id);
    run.result.id = id;
    run.result.status = fin.status;
    run.result.version = fin.version;
    return run.result;
  }
}

/** QR_SCANNED (new session) and ADMIN_DISCRETIONARY_REFUND (new refund obligation on an order). */
async function createFromCommand(run: Run): Promise<string> {
  const { cmd } = run;
  if (cmd.machine === 'checkout' && cmd.event === 'QR_SCANNED') {
    const r = resolveTransition(def('checkout'), null, 'QR_SCANNED', cmd.actor, {} as AnyCtx);
    if (!r.ok) throw new GatewayError('code' in r ? r.code : 'INVALID_STATE_TRANSITION');
    const mv = run.env.data.menuVersion;
    if (mv === undefined || !Number.isSafeInteger(mv) || mv < 1) throw new GatewayError('VALIDATION_ERROR', { detail: 'MENU_VERSION' });
    const id = uuidv7();
    await sql`INSERT INTO checkout_sessions (id, status, menu_version, expires_at) VALUES (${id}::uuid, ${r.to}, ${mv}, now() + interval '30 minutes')`.execute(run.tx.trx);
    run.tx.locks.adopt('checkout_sessions', [id]);
    run.lastCreated.checkout = id;
    recordEvent(run, 'checkout', id, null, r.to, cmd.actor, 1, 'QR_SCANNED');
    await applyAll(run, 'checkout', id, {} as AnyCtx, r.effects, r.to, cmd.actor, 'QR_SCANNED');
    return id;
  }
  if (cmd.machine === 'refund' && cmd.event === 'ADMIN_DISCRETIONARY_REFUND') {
    const oid = run.graph.orderId;
    if (oid === null) throw new GatewayError('NOT_FOUND', { detail: 'order' });
    assertVersion(cmd, await rowState(run.tx, 'order', oid));
    const rctx = await refundCtx(run.env, null, oid);
    const r = resolveTransition(def('refund'), null, cmd.event, cmd.actor, rctx);
    if (!r.ok) throw new GatewayError('code' in r ? r.code : 'INVALID_STATE_TRANSITION', 'detail' in r && r.detail !== undefined ? { detail: r.detail } : {});
    const attemptId = run.env.data.paymentAttemptId ?? (await capturedAttemptOf(run));
    const amount = run.env.data.refundAmountPaise;
    const ref = await createRefundDue(run.tx, { paymentAttemptId: attemptId, orderId: oid, reason: 'ADMIN_DISCRETION', ...(amount === undefined ? {} : { amountPaise: amount }) });
    if (!ref.inserted) throw new GatewayError('VERSION_CONFLICT', { detail: 'REFUND_EXISTS_FOR_ATTEMPT' });
    run.tx.locks.adopt('refund_ledger', [ref.id]);
    recordEvent(run, 'refund', ref.id, null, r.to, cmd.actor, 1, cmd.event);
    await applyAll(run, 'refund', ref.id, rctx, r.effects, r.to, cmd.actor, cmd.event);
    return ref.id;
  }
  throw new GatewayError('INVALID_STATE_TRANSITION', { detail: `${cmd.machine}.${cmd.event} needs a row id` });
}

/** Runs one command. Restarts (fresh transaction) when its rows changed between discovery and locking. */
/**
 * Every id a caller supplies must be a UUID before it reaches SQL (red-team 2026-12-11): a malformed id used to
 * surface as a raw Postgres "invalid input syntax for type uuid" error (a 500 at the API) instead of a typed
 * refusal. Bound parameters already made it harmless; this makes it a clean VALIDATION_ERROR.
 */
function assertIds(cmd: Command): void {
  // The machine name picks a table for sql.raw (rowState) and a definition (MACHINES[m]): only the six own names
  // pass, never an inherited key such as 'constructor' (audit 2026-12-11; used to reach SQL as function text).
  if (typeof cmd.machine !== 'string' || !EXEC_MACHINES.includes(cmd.machine)) throw new GatewayError('VALIDATION_ERROR', { detail: 'machine' });
  const d = cmd.data ?? {};
  const ids: Array<[string, unknown]> = [['id', cmd.id], ['actor_id', cmd.actorId], ['rider_id', d.riderId], ['zone_id', d.zoneId], ['order_id', d.orderId], ['payment_attempt_id', d.paymentAttemptId]];
  for (const [name, v] of ids) {
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string' || !UUID_RE.test(v)) throw new GatewayError('VALIDATION_ERROR', { detail: name });
  }
}

export async function executeCommand(db: Kysely<DB>, ports: GatewayPorts, deps: ExecutorDeps, cmd: Command): Promise<ExecResult> {
  assertIds(cmd);
  for (let attempt = 1; ; attempt++) {
    try {
      return await once(db, ports, deps, cmd);
    } catch (e) {
      if (e instanceof GraphChanged && attempt < MAX_GRAPH_RETRIES) continue;
      if (e instanceof GraphChanged) throw new GatewayError('VERSION_CONFLICT', { detail: 'ROWS_CHANGED_WHILE_LOCKING' });
      throw e;
    }
  }
}

/** RT-11 webhook pre-lookup, outside any transaction. */
export async function findAttemptByGatewayOrderId(db: Kysely<DB>, gatewayOrderId: string): Promise<string | null> {
  const r = (await sql<{ id: string }>`SELECT id::text AS id FROM payment_attempts WHERE gateway_order_id = ${gatewayOrderId}`.execute(db)).rows[0];
  return r?.id ?? null;
}

export type { PrintJobType };
