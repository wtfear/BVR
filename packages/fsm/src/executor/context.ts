// Machine contexts built from the LOCKED rows (BD-49). Guard inputs that live in the database are always read
// here, never taken from the caller; caller facts only fill the keys on each machine's allow-list, and a
// missing fact takes its refusing value (types.ts Facts).
import type { AssignmentStatus, CheckoutSessionStatus, CodSettlementStatus, KitchenMode, OrderStatus, PaymentAttemptStatus, PaymentMode, PaymentPurpose, PrintJobStatus, PrintJobType, PrinterRole, RefundSpeed } from '@bvr/contracts/types';
import { sql } from '@bvr/db';
import type { TxCtx } from '../gateway/transaction.js';
import { verifyCode, type SecretKeys } from '../effects/secrets.js';
import type { AssignmentCtx, CheckoutCtx, CodCtx, OrderCtx, PaymentCtx, RefundCtx } from '../machines/index.js';
import type { Actor } from '../machines/types.js';
import type { CommandData, ExecMachine, Facts } from './types.js';
import { codOtpQuery } from './graph.js';

export interface LoadEnv {
  tx: TxCtx;
  keys: SecretKeys;
  nowMs: number;
  event: string;
  actor: Actor;
  actorId: string | null;
  data: CommandData;
  facts: Facts;
}

const ms = (d: Date | string | null | undefined): number => (d === null || d === undefined ? 0 : new Date(d).getTime());
async function one<T>(tx: TxCtx, b: { execute(q: TxCtx['trx']): Promise<{ rows: T[] }> }): Promise<T | undefined> {
  return (await b.execute(tx.trx)).rows[0];
}
/** The events that create a COD order (C1:L179, L180, L183). */
const COD_ORDER_EVENTS = new Set(['SELECT_COD_VERIFIED', 'SWITCH_TO_COD_VERIFIED', 'VERIFY_COD_OTP']);
const TERMINAL_ORDER = ['DELIVERED', 'COUNTER_REJECTED', 'CANCELLED_BY_COUNTER', 'DELIVERY_FAILED'];

/** The order's current assignment: the newest one that was not revoked. */
export async function currentAssignment(tx: TxCtx, orderId: string): Promise<{ id: string; status: AssignmentStatus; rider_id: string } | undefined> {
  return one(tx, sql<{ id: string; status: AssignmentStatus; rider_id: string }>`
    SELECT id::text AS id, status, rider_id::text AS rider_id FROM delivery_assignments
     WHERE order_id = ${orderId}::uuid AND status <> 'REVOKED' ORDER BY created_at DESC, id DESC LIMIT 1`);
}

// ---------------------------------------------------------------- SM1 checkout

export async function checkoutCtx(e: LoadEnv, id: string): Promise<CheckoutCtx> {
  const s = await one(e.tx, sql<{ expires_at: Date; customer_phone_e164: string | null; cart_snapshot_json: unknown; created_at: Date }>`
    SELECT expires_at, customer_phone_e164, cart_snapshot_json, created_at FROM checkout_sessions WHERE id = ${id}::uuid`);
  if (!s) throw new Error('checkout session vanished under lock');
  const attempts = (await sql<{ status: PaymentAttemptStatus }>`
    SELECT status FROM payment_attempts WHERE checkout_session_id = ${id}::uuid ORDER BY created_at, id`.execute(e.tx.trx)).rows.map((r) => r.status);
  const phone = s.customer_phone_e164;
  if (phone !== null && COD_ORDER_EVENTS.has(e.event)) await lockCustomer(e, phone);
  const cust = phone === null ? undefined : await one(e.tx, sql<{ delivered_orders_count: number; is_blocked: boolean }>`
    SELECT delivered_orders_count, is_blocked FROM customers WHERE phone_e164 = ${phone}`);
  const openCod = phone === null ? 0 : Number((await one(e.tx, sql<{ n: string }>`
    SELECT count(*)::text AS n FROM orders WHERE customer_phone_e164 = ${phone} AND payment_mode = 'COD' AND status <> ALL(${TERMINAL_ORDER}::text[])`))?.n ?? 0);
  const orderExists = (await sql`SELECT 1 FROM orders WHERE checkout_session_id = ${id}::uuid`.execute(e.tx.trx)).rows.length > 0;
  const delivered = cust?.delivered_orders_count ?? 0;
  const blocked = cust?.is_blocked ?? false;
  const bound = e.facts.custSessionBound === true;
  const cart = Array.isArray(e.data.cart) ? e.data.cart : Array.isArray(s.cart_snapshot_json) ? (s.cart_snapshot_json as unknown[]) : [];
  return {
    store: e.facts.store ?? 'CLOSED_SCHEDULED',
    nowMs: e.nowMs,
    expiresAtMs: ms(s.expires_at),
    cartItemCount: cart.length,
    stockValid: e.facts.stockValid === true,
    menuAndZoneCurrent: e.facts.menuAndZoneCurrent === true,
    dpdpConsent: e.facts.dpdpConsent === true,
    insideZone: e.facts.insideZone === true,
    manualVerifyAllowed: e.facts.manualVerifyAllowed === true,
    attemptCount: attempts.length,
    attemptStatuses: attempts,
    custSessionBound: bound,
    codEligible: bound && delivered >= 1 && !blocked,
    deliveredOrdersCount: delivered,
    isBlocked: blocked,
    openCodOrders: openCod,
    openCodCap: e.facts.openCodCap ?? 0,
    codAllowedByValue: e.facts.codAllowedByValue === true,
    otp: e.event === 'VERIFY_COD_OTP' && phone !== null ? await spendCodOtp(e, id) : null,
    orderExistsForSession: orderExists,
  };
}

/**
 * BD-73: open COD orders are capped per phone, but two checkouts of one phone share no other lock, so both could count
 * 0 and place an order. Locking the customer (rank 7, as riderView does for the bag cap) BEFORE the count serializes
 * them: READ COMMITTED gives the count that follows a fresh snapshot with the winner's order in it. NO KEY UPDATE, so
 * a prepaid order of the same customer (foreign-key share lock) never waits here.
 */
async function lockCustomer(e: LoadEnv, phone: string): Promise<void> {
  const c = await one(e.tx, sql<{ id: string }>`SELECT id::text AS id FROM customers WHERE phone_e164 = ${phone}`);
  if (!c) return; // not a returning customer: the guard refuses COD
  e.tx.locks.claim('customers', [c.id]);
  await sql`SELECT id FROM customers WHERE id = ${c.id}::uuid FOR NO KEY UPDATE`.execute(e.tx.trx);
}

/**
 * C1:L183 (max 3 tries, 5 m TTL): a guess SPENDS an attempt before it is compared, in one UPDATE, so parallel
 * guesses cannot exceed 3 and a refused guess stays counted (the executor commits that refusal). Only an OTP
 * sent during this session counts. The row was locked at rank 1b by the command graph, right after the session
 * (BD-49(m)(1)); the claim below is a free re-touch, and throws if a future path reaches here without that lock.
 */
async function spendCodOtp(e: LoadEnv, sessionId: string): Promise<CheckoutCtx['otp']> {
  const target = (await codOtpQuery(sessionId).execute(e.tx.trx)).rows[0];
  if (!target) return null;
  e.tx.locks.claim('cod_verification_otps', [target.id]);
  const r = await one(e.tx, sql<{ id: string; otp_hash: string; otp_salt: string; attempts: number; expires_at: Date }>`
    UPDATE cod_verification_otps SET attempts = attempts + 1
     WHERE id = ${target.id}::uuid AND attempts < 3 AND expires_at > now()
    RETURNING id::text AS id, otp_hash, otp_salt, attempts, expires_at`);
  if (!r) return null;
  const hashMatches = verifyCode(e.keys, 'cod_otp', r.id, r.otp_salt, e.data.otp ?? '', r.otp_hash);
  if (hashMatches) await sql`UPDATE cod_verification_otps SET consumed_at = now() WHERE id = ${r.id}::uuid`.execute(e.tx.trx);
  // attempts before this guess, as the guard expects (attempts < 3)
  return { hashMatches, attempts: r.attempts - 1, expiresAtMs: ms(r.expires_at) };
}

// ---------------------------------------------------------------- SM2 payment

export async function paymentCtx(e: LoadEnv, id: string): Promise<PaymentCtx> {
  const a = await one(e.tx, sql<{ purpose: PaymentPurpose; amount_paise: number; expires_at: Date; session_status: CheckoutSessionStatus | null; order_id: string | null; order_mode: PaymentMode | null; cod_status: CodSettlementStatus | null }>`
    SELECT pa.purpose, pa.amount_paise, pa.expires_at, s.status AS session_status, o.id::text AS order_id, o.payment_mode AS order_mode, cs.status AS cod_status
      FROM payment_attempts pa
      LEFT JOIN checkout_sessions s ON s.id = pa.checkout_session_id
      LEFT JOIN orders o ON o.id = COALESCE(pa.order_id, (SELECT id FROM orders WHERE checkout_session_id = pa.checkout_session_id))
      LEFT JOIN cod_settlements cs ON cs.order_id = o.id
     WHERE pa.id = ${id}::uuid`);
  if (!a) throw new Error('payment attempt vanished under lock');
  return {
    purpose: a.purpose,
    amountMatches: e.data.webhook !== undefined && e.data.webhook.amountPaise === a.amount_paise,
    sessionStatus: a.session_status,
    orderExistsForSession: a.purpose === 'CHECKOUT_PREPAID' && a.order_id !== null,
    orderPaymentMode: a.order_mode,
    codStatus: a.cod_status,
    nowMs: e.nowMs,
    expiresAtMs: ms(a.expires_at),
    cfConfirmsNotPaid: e.facts.cfConfirmsNotPaid === true,
    createErrorConfirmed: e.facts.createErrorConfirmed === true,
    terminateResult: e.facts.terminateResult ?? 'TERMINATION_REQUESTED',
  };
}

// ---------------------------------------------------------------- SM3 order

/** Creation-time context: only the keys the CREATE rows read are meaningful. */
export function orderCreateCtx(e: LoadEnv, paymentMode: PaymentMode): OrderCtx {
  return {
    kitchenModeLive: 'PRINTER_KOT', kitchenModeSnapshot: null, paymentMode, nowMs: e.nowMs, createdAtMs: e.nowMs, stateEnteredAtMs: e.nowMs,
    store: e.facts.store ?? 'CLOSED_SCHEDULED', storeClosedSinceMs: null, stockValid: e.facts.stockValid === true, kotJobs: [],
  };
}

export async function orderCtx(e: LoadEnv, id: string): Promise<OrderCtx> {
  const o = await one(e.tx, sql<{ status: OrderStatus; payment_mode: PaymentMode; kitchen_mode_snapshot: KitchenMode | null; created_at: Date; updated_at: Date; entered_at: Date | null; mode: KitchenMode | null }>`
    SELECT o.status, o.payment_mode, o.kitchen_mode_snapshot, o.created_at, o.updated_at,
           (SELECT max(created_at) FROM order_state_events ev WHERE ev.aggregate = 'order' AND ev.aggregate_id = o.id AND ev.to_status = o.status) AS entered_at,
           (SELECT value_json->>'mode' FROM store_settings WHERE key = 'kitchen_mode') AS mode
      FROM orders o WHERE o.id = ${id}::uuid`);
  if (!o) throw new Error('order vanished under lock');
  const asg = await currentAssignment(e.tx, id);
  const cod = await one(e.tx, sql<{ status: CodSettlementStatus }>`SELECT status FROM cod_settlements WHERE order_id = ${id}::uuid`);
  const kotJobs = (await sql<{ id: string; job_type: PrintJobType; printer_role: PrinterRole; status: PrintJobStatus }>`
    SELECT id::text AS id, job_type, printer_role, status FROM print_jobs WHERE order_id = ${id}::uuid AND job_type IN ('KOT_SLIP','KOT_REPRINT') ORDER BY id`.execute(e.tx.trx))
    .rows.map((j) => ({ id: j.id, jobType: j.job_type, printerRole: j.printer_role, status: j.status }));
  const ctx: OrderCtx = {
    kitchenModeLive: o.mode === 'KDS' ? 'KDS' : 'PRINTER_KOT',
    kitchenModeSnapshot: o.kitchen_mode_snapshot,
    paymentMode: o.payment_mode,
    nowMs: e.nowMs,
    createdAtMs: ms(o.created_at),
    stateEnteredAtMs: ms(o.entered_at ?? o.updated_at),
    store: e.facts.store ?? 'CLOSED_SCHEDULED',
    storeClosedSinceMs: e.facts.storeClosedSinceMs ?? null,
    stockValid: e.facts.stockValid === true,
    kotJobs,
    codStatus: cod?.status ?? null,
  };
  if (asg) ctx.assignmentStatus = asg.status;
  if (e.event === 'ASSIGN_RIDER_DISPATCH' && e.data.riderId !== undefined) ctx.rider = await riderView(e, e.data.riderId);
  const f = e.facts;
  if (f.reason !== undefined) ctx.reason = f.reason;
  if (f.note !== undefined) ctx.note = f.note;
  if (f.verbalKitchenStopConfirmed !== undefined) ctx.verbalKitchenStopConfirmed = f.verbalKitchenStopConfirmed;
  if (f.forceMarkOnDuty !== undefined) ctx.forceMarkOnDuty = f.forceMarkOnDuty;
  if (f.failureFaultClass !== undefined) ctx.failureFaultClass = f.failureFaultClass;
  if (f.phoneVerified !== undefined) ctx.phoneVerified = f.phoneVerified;
  if (f.foodReturnChecked !== undefined) ctx.foodReturnChecked = f.foodReturnChecked;
  if (f.cashReturnedToCustomer !== undefined) ctx.cashReturnedToCustomer = f.cashReturnedToCustomer;
  return ctx;
}

/** Locks the rider's staff row (rank 7) so two dispatches cannot both pass the bag cap (C1:L293). */
async function riderView(e: LoadEnv, riderId: string): Promise<OrderCtx['rider']> {
  if (!/^[0-9a-f-]{36}$/i.test(riderId)) return undefined;
  e.tx.locks.claim('staff_users', [riderId]);
  const s = await one(e.tx, sql<{ role: string; is_active: boolean; is_on_duty: boolean }>`
    SELECT role, is_active, is_on_duty FROM staff_users WHERE id = ${riderId}::uuid FOR UPDATE`);
  if (!s) return undefined;
  const bags = Number((await one(e.tx, sql<{ n: string }>`
    SELECT count(*)::text AS n FROM delivery_assignments WHERE rider_id = ${riderId}::uuid
       AND status IN ('ASSIGNED','AWAITING_COD_SETTLEMENT','AWAITING_OTP','OTP_LOCKED','FAILURE_REQUESTED')`))?.n ?? 0);
  return { active: s.is_active && s.role === 'DELIVERY_BOY', onDuty: s.is_on_duty, activeBags: bags };
}

// ---------------------------------------------------------------- SM4 assignment

export async function assignmentCtx(e: LoadEnv, id: string): Promise<AssignmentCtx> {
  const a = await one(e.tx, sql<{ rider_id: string; otp_hash: string; otp_salt: string; otp_attempts: number; otp_resend_count: number; otp_expires_at: Date; payment_mode: PaymentMode; cod_status: CodSettlementStatus | null; expected_paise: number | null }>`
    SELECT da.rider_id::text AS rider_id, da.otp_hash, da.otp_salt, da.otp_attempts, da.otp_resend_count, da.otp_expires_at,
           o.payment_mode, cs.status AS cod_status, cs.expected_paise
      FROM delivery_assignments da JOIN orders o ON o.id = da.order_id LEFT JOIN cod_settlements cs ON cs.order_id = da.order_id
     WHERE da.id = ${id}::uuid`);
  if (!a) throw new Error('assignment vanished under lock');
  const ctx: AssignmentCtx = {
    riderIsSelf: e.actor !== 'DELIVERY_BOY' || (e.actorId !== null && e.actorId.toLowerCase() === a.rider_id),
    paymentMode: a.payment_mode,
    codStatus: a.cod_status,
    otp: { hashMatches: verifyCode(e.keys, 'handover_pin', id, a.otp_salt, e.data.pin ?? '', a.otp_hash), attempts: a.otp_attempts, expiresAtMs: ms(a.otp_expires_at) },
    nowMs: e.nowMs,
    resendCount: a.otp_resend_count,
  };
  // RT-04: the rider reports the cash; it must equal the settlement's expected amount, never set it.
  if (e.data.cashPaise !== undefined) ctx.cashCollected = a.expected_paise !== null && e.data.cashPaise === a.expected_paise;
  const f = e.facts;
  if (f.voiceVerified !== undefined) ctx.voiceVerified = f.voiceVerified;
  if (f.overrideReason !== undefined) ctx.overrideReason = f.overrideReason;
  if (f.reason !== undefined) ctx.reason = f.reason;
  if (f.custodyConfirmed !== undefined) ctx.custodyConfirmed = f.custodyConfirmed;
  if (f.disputeNote !== undefined) ctx.disputeNote = f.disputeNote;
  return ctx;
}

// ---------------------------------------------------------------- SM5 COD

export async function codCtx(e: LoadEnv, orderId: string): Promise<CodCtx> {
  const c = await one(e.tx, sql<{ payment_attempt_id: string | null; attempt_status: PaymentAttemptStatus | null; order_status: OrderStatus }>`
    SELECT cs.payment_attempt_id::text AS payment_attempt_id, pa.status AS attempt_status, o.status AS order_status
      FROM cod_settlements cs JOIN orders o ON o.id = cs.order_id LEFT JOIN payment_attempts pa ON pa.id = cs.payment_attempt_id
     WHERE cs.order_id = ${orderId}::uuid`);
  if (!c) throw new Error('COD settlement vanished under lock');
  const asg = await currentAssignment(e.tx, orderId);
  const ctx: CodCtx = {
    riderIsSelf: e.actor !== 'DELIVERY_BOY' || (asg !== undefined && e.actorId !== null && e.actorId.toLowerCase() === asg.rider_id),
    attemptCaptured: c.attempt_status === 'CAPTURED',
    orderStatus: c.order_status,
    paymentAttemptId: c.payment_attempt_id,
    terminateResult: e.facts.terminateResult ?? 'TERMINATION_REQUESTED',
  };
  if (e.facts.cashReturnedToCustomer !== undefined) ctx.cashReturnedToCustomer = e.facts.cashReturnedToCustomer;
  return ctx;
}

// ---------------------------------------------------------------- SM6 refund

export async function refundCtx(e: LoadEnv, id: string | null, orderId: string | null, reason?: string): Promise<RefundCtx> {
  const r = id === null ? undefined : await one(e.tx, sql<{ refund_speed: RefundSpeed; order_id: string | null }>`
    SELECT refund_speed, order_id::text AS order_id FROM refund_ledger WHERE id = ${id}::uuid`);
  const oid = r?.order_id ?? orderId;
  const o = oid === null ? undefined : await one(e.tx, sql<{ status: OrderStatus; refund_eligibility: string | null }>`
    SELECT status, refund_eligibility FROM orders WHERE id = ${oid}::uuid`);
  const elig = o?.refund_eligibility;
  const ctx: RefundCtx = {
    orderStatus: o?.status ?? null,
    refundEligibility: elig === 'AUTO_DUE' || elig === 'ADMIN_DISCRETION' ? elig : null,
    refundSpeed: r?.refund_speed ?? 'STANDARD',
  };
  const why = reason ?? e.facts.reason;
  if (why !== undefined) ctx.reason = why;
  if (e.facts.webhookStatus !== undefined) ctx.webhookStatus = e.facts.webhookStatus;
  if (e.facts.cfRefundId !== undefined) ctx.cfRefundId = e.facts.cfRefundId;
  if (e.facts.refundArn !== undefined) ctx.refundArn = e.facts.refundArn;
  return ctx;
}

export type AnyCtx = CheckoutCtx | PaymentCtx | OrderCtx | AssignmentCtx | CodCtx | RefundCtx;

export async function loadCtx(e: LoadEnv, m: ExecMachine, id: string): Promise<AnyCtx> {
  switch (m) {
    case 'checkout': return checkoutCtx(e, id);
    case 'payment': return paymentCtx(e, id);
    case 'order': return orderCtx(e, id);
    case 'assignment': return assignmentCtx(e, id);
    case 'cod': return codCtx(e, id);
    case 'refund': return refundCtx(e, id, null);
  }
}
