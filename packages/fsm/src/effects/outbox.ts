// WhatsApp outbox writer (Slice 1.10b). Templates and parameters: C1:L572-577, LAUNCH:L50-57.
// BD-24: secret params (the handover PIN of delivery_handover_pin, returning_cod_otp {{1}}) are sealed before they reach the DB.
// BD-48: links that carry ?t=<status_token> are stored as {"button":"STATUS_LINK"} only; the dispatcher re-issues
// the token from the order id at send time, so no bearer token is ever written to the outbox either.
// Dedup keys are deterministic, so a retried command never queues the same message twice (ON CONFLICT DO NOTHING).
import { sql, type DB, type Kysely } from '@bvr/db';
import { uuidv7 } from 'uuidv7';
import type { PaymentMode } from '@bvr/contracts/types';
import { runTransition, type GatewayPorts, type TxCtx } from '../gateway/transaction.js';
import { seal, type Sealed, type SecretKeys } from './secrets.js';
import { E164_IN, InvariantViolation, UUID_RE, requireParentLock, rupees } from './common.js';

export const OUTBOX_SEAL_PURPOSE = 'bvr:outbox';

export const WA_TEMPLATES = {
  WA1A: 'order_confirmed_prepaid',
  WA1B: 'order_placed_cod',
  WA2_REFUND: 'order_status_cancelled_refund',
  WA2_NEUTRAL: 'order_status_cancelled_refund',
  WA3: 'out_for_delivery_dispatch',
  /** BD-163: the handover PIN in its own AUTHENTICATION message, sent with every WA #3 (dispatch and each resend). */
  WA3_PIN: 'delivery_handover_pin',
  WA4: 'order_delivered_feedback',
  BOY_WA: 'delivery_boy_assigned',
  COD_OTP: 'returning_cod_otp',
} as const;
export type WaMessage = keyof typeof WA_TEMPLATES;

/** WA #2 {{2}} per reason (C1:L574). Draft English copy, owner review pending (BD-48 e). */
export const WA2_REASON_TEXT = {
  COUNTER_REJECTED: 'Order could not be fulfilled',
  CANCELLED_BY_COUNTER: 'Order was cancelled by the restaurant',
  LATE_CAPTURED: 'Payment was received after the order could no longer be placed',
  DOORSTEP_DUPLICATE_QR: 'A duplicate payment was received',
  DELIVERY_FAILED: 'Delivery could not be completed',
} as const;
export type Wa2Reason = keyof typeof WA2_REASON_TEXT;
const WA2_NEUTRAL_TEXT = 'Please contact the restaurant if you need help.';

interface OrderRef { orderId: string; displayCode: string; to: string }
export type WaInput =
  | ({ message: 'WA1A' | 'WA1B'; totalPaise: number } & OrderRef)
  | ({ message: 'WA2_REFUND'; reason: Wa2Reason; refundPaise: number } & OrderRef)
  /** BD-58: a late capture that never became an order. `reference` is Cashfree's payment id. */
  | { message: 'WA2_REFUND'; reason: Wa2Reason; refundPaise: number; paymentAttemptId: string; reference: string; to: string }
  | ({ message: 'WA2_NEUTRAL'; reason: Wa2Reason } & OrderRef)
  /** BD-111: no handover PIN. Meta refuses codes in UTILITY templates; the customer reads it on the order page (route #14). */
  | ({ message: 'WA3'; assignmentId: string; riderName: string; riderPhone: string; resendCount: number } & OrderRef)
  | ({ message: 'WA3_PIN'; assignmentId: string; pin: string; resendCount: number } & OrderRef)
  | ({ message: 'WA4' } & OrderRef)
  | ({ message: 'BOY_WA'; assignmentId: string; areaTag: string; paymentMode: PaymentMode; totalPaise: number } & OrderRef)
  | { message: 'COD_OTP'; checkoutSessionId: string; otpId: string; otp: string; to: string };

export interface TemplateVars { body: Array<string | Sealed>; button?: 'STATUS_LINK' }

const DISPLAY_CODE = /^NLG-\d{6}-\d{3,}$/;
const nationalNumber = (e164: string): string => e164.slice(3);
const noControl = (s: string): string => Array.from(s, (ch) => { const c = ch.charCodeAt(0); return c < 32 || c === 127 ? ' ' : ch; }).join('');
const clean = (s: string, max: number): string => noControl(s).replace(/\s+/g, ' ').trim().slice(0, max);

function check(i: WaInput): void {
  const bad = (what: string): never => { throw new InvariantViolation('OUTBOX_INPUT', `${i.message}: ${what}`); };
  if (!E164_IN.test(i.to)) bad('recipient is not an Indian mobile in E.164');
  if (i.message === 'COD_OTP') {
    if (!UUID_RE.test(i.checkoutSessionId)) bad('checkout session id');
    if (!/^\d{6}$/.test(i.otp)) bad('OTP must be 6 digits');
    if (!UUID_RE.test(i.otpId)) bad('otp id');
    return;
  }
  if ('reference' in i) {
    if (!UUID_RE.test(i.paymentAttemptId)) bad('payment attempt id');
    if (!/^[\w-]{1,64}$/.test(i.reference)) bad('payment reference');
    if (!Number.isSafeInteger(i.refundPaise) || i.refundPaise <= 0) bad('refund amount');
    return;
  }
  if (!UUID_RE.test(i.orderId)) bad('order id');
  if (!DISPLAY_CODE.test(i.displayCode)) bad('display code');
  if (i.message === 'WA3') {
    if (!UUID_RE.test(i.assignmentId)) bad('assignment id');
    if (!E164_IN.test(i.riderPhone)) bad('rider phone');
    if (!Number.isSafeInteger(i.resendCount) || i.resendCount < 0 || i.resendCount > 3) bad('resendCount (C1 SM4: at most 3 resends)');
    if (clean(i.riderName, 30) === '') bad('rider name');
  }
  if (i.message === 'WA3_PIN') {
    if (!UUID_RE.test(i.assignmentId)) bad('assignment id');
    if (!/^\d{4}$/.test(i.pin)) bad('handover PIN must be 4 digits');
    if (!Number.isSafeInteger(i.resendCount) || i.resendCount < 0 || i.resendCount > 3) bad('resendCount (C1 SM4: at most 3 resends)');
  }
  if (i.message === 'BOY_WA' && !UUID_RE.test(i.assignmentId)) bad('assignment id');
  if (i.message === 'WA2_REFUND' && (!Number.isSafeInteger(i.refundPaise) || i.refundPaise <= 0)) bad('refund amount');
}

export function buildWa(keys: SecretKeys, i: WaInput): { dedupKey: string; vars: TemplateVars; orderId: string | null; assignmentId: string | null } {
  check(i);
  const s = (v: string): Sealed => seal(keys, v, OUTBOX_SEAL_PURPOSE);
  switch (i.message) {
    case 'WA1A': return { dedupKey: `WA1:${i.orderId}`, orderId: i.orderId, assignmentId: null, vars: { body: [rupees(i.totalPaise), i.displayCode], button: 'STATUS_LINK' } };
    case 'WA1B': return { dedupKey: `WA1:${i.orderId}`, orderId: i.orderId, assignmentId: null, vars: { body: [i.displayCode, rupees(i.totalPaise)], button: 'STATUS_LINK' } };
    case 'WA2_REFUND': return { dedupKey: `WA2:${'reference' in i ? i.paymentAttemptId : i.orderId}`, orderId: 'reference' in i ? null : i.orderId, assignmentId: null,
      vars: { body: ['reference' in i ? i.reference : i.displayCode, WA2_REASON_TEXT[i.reason], `Full refund of ₹${rupees(i.refundPaise)} has been initiated to your original payment method.`] } };
    case 'WA2_NEUTRAL': return { dedupKey: `WA2:${i.orderId}`, orderId: i.orderId, assignmentId: null, vars: { body: [i.displayCode, WA2_REASON_TEXT[i.reason], WA2_NEUTRAL_TEXT] } };
    case 'WA3': return { dedupKey: `assign:${i.assignmentId}:wa3:r${i.resendCount}`, orderId: i.orderId, assignmentId: i.assignmentId,
      vars: { body: [i.displayCode, clean(i.riderName, 30), nationalNumber(i.riderPhone)], button: 'STATUS_LINK' } };
    case 'WA3_PIN': return { dedupKey: `assign:${i.assignmentId}:pin:r${i.resendCount}`, orderId: i.orderId, assignmentId: i.assignmentId, vars: { body: [s(i.pin)] } };
    case 'WA4': return { dedupKey: `WA4:${i.orderId}`, orderId: i.orderId, assignmentId: null, vars: { body: [i.displayCode], button: 'STATUS_LINK' } };
    case 'BOY_WA': return { dedupKey: `BOY_WA:${i.assignmentId}`, orderId: i.orderId, assignmentId: i.assignmentId,
      vars: { body: [i.displayCode, clean(i.areaTag, 40), i.paymentMode === 'COD' ? `COD ₹${rupees(i.totalPaise)}` : 'Prepaid'] } };
    case 'COD_OTP': return { dedupKey: `cod_otp:${i.otpId}`, orderId: null, assignmentId: null, vars: { body: [s(i.otp)] } };
  }
}

/** Queues one WhatsApp message in the caller's transaction. Returns the row id and whether it was new. */
export async function enqueueWa(tx: TxCtx, keys: SecretKeys, i: WaInput): Promise<{ id: string; inserted: boolean }> {
  requireParentLock(tx, 'enqueueWa', i.message === 'COD_OTP' ? 'checkout_sessions' : 'reference' in i ? 'payment_attempts' : 'orders');
  const b = buildWa(keys, i);
  const id = uuidv7();
  const r = await sql<{ id: string }>`
    INSERT INTO notification_outbox (id, dedup_key, order_id, assignment_id, recipient_phone, template_name, template_vars_json, status)
    VALUES (${id}::uuid, ${b.dedupKey}, ${b.orderId}::uuid, ${b.assignmentId}::uuid, ${i.to}, ${WA_TEMPLATES[i.message]}, ${JSON.stringify(b.vars)}::jsonb, 'PENDING')
    ON CONFLICT (dedup_key) DO NOTHING RETURNING id`.execute(tx.trx);
  if (r.rows[0]) return { id: r.rows[0].id, inserted: true };
  const existing = (await sql<{ id: string }>`SELECT id FROM notification_outbox WHERE dedup_key = ${b.dedupKey}`.execute(tx.trx)).rows[0];
  if (!existing) throw new InvariantViolation('OUTBOX_DEDUP', 'conflicting row not visible');
  return { id: existing.id, inserted: false };
}

/**
 * WA #7 counter_offline_alert (E19; LAUNCH:L56) to every active Admin: {{1}} = seconds without a heartbeat. `bucket`
 * numbers the repeat window, so a restarted server cannot send the same alert twice in it.
 */
export function enqueueCounterOffline(db: Kysely<DB>, ports: GatewayPorts, a: { deviceId: string; silentSeconds: number; bucket: number }): Promise<void> {
  return runTransition(db, ports, async (tx) => {
    const to = (await sql<{ id: string; phone: string }>`SELECT id::text AS id, phone_e164 AS phone FROM staff_users WHERE role = 'ADMIN' AND is_active ORDER BY id`.execute(tx.trx)).rows;
    for (const s of to) {
      const id = uuidv7();
      const r = await sql`INSERT INTO notification_outbox (id, dedup_key, recipient_phone, template_name, template_vars_json, status)
        VALUES (${id}::uuid, ${`counter_offline:${a.deviceId}:${a.bucket}:${s.id}`}, ${s.phone}, 'counter_offline_alert', ${JSON.stringify({ body: [String(a.silentSeconds)] } satisfies TemplateVars)}::jsonb, 'PENDING')
        ON CONFLICT (dedup_key) DO NOTHING RETURNING 1`.execute(tx.trx);
      if (r.rows.length > 0) tx.effects.bossJobs.push({ queue: 'wa-dispatch', data: { outboxId: id }, opts: { singletonKey: `outbox:${id}` } });
    }
  });
}
