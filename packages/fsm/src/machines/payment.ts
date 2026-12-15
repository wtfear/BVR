// SM2 PaymentAttempt (C1:L189-L234) + BD-R10 (INITIATED siblings reach TERMINATION_PENDING through the
// async terminate job). HMAC, webhook dedup and the Cashfree calls are the adapter's/gateway's (Slice 2).
import {
  PAYMENT_ATTEMPT_STATUSES, type CheckoutSessionStatus, type CodSettlementStatus, type PaymentAttemptStatus, type PaymentMode, type PaymentPurpose,
} from '@bvr/contracts/types';
import { OK, fail, type Effect, type MachineDef, type TransitionDef } from './types.js';

export interface PaymentCtx {
  purpose: PaymentPurpose;
  /** webhook.amount_paise === attempt.amount_paise (Invariant 4). */
  amountMatches: boolean;
  sessionStatus: CheckoutSessionStatus | null;
  orderExistsForSession: boolean;
  /** payment_mode of the order already created for the session, if any (switch-to-COD late capture). */
  orderPaymentMode: PaymentMode | null;
  codStatus: CodSettlementStatus | null;
  nowMs: number;
  expiresAtMs: number;
  /** The final GET /pg/orders/{id} confirmed the order is not PAID. */
  cfConfirmsNotPaid: boolean;
  /** A real Cashfree 4xx/5xx, not a timeout (RT-03). */
  createErrorConfirmed: boolean;
  terminateResult: 'TERMINATED' | 'TERMINATION_REQUESTED' | 'ERROR' | 'PAID';
}

type S = PaymentAttemptStatus;
type T = TransitionDef<S, PaymentCtx>;

const LATE_FROM: S[] = ['PENDING', 'TERMINATION_PENDING', 'TERMINATED', 'EXPIRED', 'FAILED', 'USER_DROPPED'];

/** C1:L233 condition: the capture can no longer create an order. */
function isLate(c: PaymentCtx, from: S): boolean {
  if (from !== 'PENDING') return true;
  // Doorstep: anything but an open QR (e.g. the rider already took cash) makes the capture a duplicate.
  if (c.purpose === 'DOORSTEP_COD_UPI') return c.codStatus !== 'UPI_QR_PENDING';
  // Checkout: session LOCKED/ABANDONED (or otherwise not awaiting payment), or an order already exists.
  return c.sessionStatus !== 'AWAITING_PAYMENT' || c.orderExistsForSession;
}

/** Adapter helper: which event a Cashfree success (webhook or recon) is. */
export function classifyPaymentSuccess(c: PaymentCtx, from: S): 'PAYMENT_SUCCESS_WEBHOOK' | 'LATE_PAYMENT_SUCCESS_WEBHOOK' {
  return isLate(c, from) ? 'LATE_PAYMENT_SUCCESS_WEBHOOK' : 'PAYMENT_SUCCESS_WEBHOOK';
}

function lateRefundReason(c: PaymentCtx): string {
  if (c.purpose === 'DOORSTEP_COD_UPI') return 'DOORSTEP_DUPLICATE_QR';
  return c.orderExistsForSession && c.orderPaymentMode === 'COD' ? 'SWITCHED_TO_COD_LATE_CAPTURE' : 'LATE_CAPTURE';
}

const captureEffects = (c: PaymentCtx): Effect[] => [
  { kind: 'SET', field: 'cf_payment_id,utr,payment_rail', value: 'webhook' },
  ...(c.purpose === 'CHECKOUT_PREPAID'
    ? [{ kind: 'CASCADE', machine: 'checkout', event: 'PAYMENT_CAPTURED' } as const]
    : [{ kind: 'CASCADE', machine: 'cod', event: 'DOORSTEP_CF_CAPTURED' } as const, { kind: 'CASCADE', machine: 'assignment', event: 'COD_SETTLED' } as const]),
];
const captureGuard = (c: PaymentCtx) => {
  if (!c.amountMatches) return fail('INVALID_STATE_TRANSITION', 'AMOUNT_MISMATCH');
  return isLate(c, 'PENDING') ? fail('INVALID_STATE_TRANSITION', 'ROUTE_TO_LATE_CAPTURE') : OK;
};

const rows: T[] = [
  { id: 'payment.CREATE_ATTEMPT', ref: 'C1:L224', from: 'CREATE', event: 'CREATE_ATTEMPT', actors: ['SYSTEM'], toStates: ['INITIATED'],
    guard: () => OK, effects: () => [{ kind: 'SET', field: 'gateway_order_id', value: 'CS-<short>-ATTn | NLG-...-CODn' }] },
  { id: 'payment.CF_SESSION_CREATED', ref: 'C1:L225', from: ['INITIATED'], event: 'CF_SESSION_CREATED', actors: ['SYSTEM'], toStates: ['PENDING'],
    guard: () => OK, effects: (c) => [{ kind: 'SET', field: 'expires_at', value: c.purpose === 'CHECKOUT_PREPAID' ? 'now()+expiry:CHECKOUT_PREPAID' : 'now()+expiry:DOORSTEP_COD_UPI' }, { kind: 'TIMER', what: 'cf-recon +2m,+5m,+12m,+21m' }] },
  { id: 'payment.CF_CREATE_ERROR', ref: 'C1:L226', from: ['INITIATED'], event: 'CF_CREATE_ERROR', actors: ['SYSTEM'], toStates: ['FAILED'],
    guard: (c) => (c.createErrorConfirmed ? OK : fail('GATEWAY_TIMEOUT_RETRY', 'KEEP_INITIATED_PROBE_RECON')),
    effects: (c) => [
      ...(c.purpose === 'DOORSTEP_COD_UPI' && c.codStatus === 'UPI_QR_PENDING' ? [{ kind: 'CASCADE', machine: 'cod', event: 'CF_CREATE_ERROR' } as const] : []),
      { kind: 'RESPOND', code: 'GATEWAY_TIMEOUT_RETRY' },
    ] },
  { id: 'payment.PAYMENT_SUCCESS_WEBHOOK', ref: 'C1:L227', from: ['PENDING'], event: 'PAYMENT_SUCCESS_WEBHOOK', actors: ['CASHFREE'], toStates: ['CAPTURED'],
    guard: captureGuard, effects: captureEffects },
  { id: 'payment.RECON_PAID', ref: 'C1:L227', from: ['PENDING'], event: 'RECON_PAID', actors: ['SYSTEM'], toStates: ['CAPTURED'],
    guard: captureGuard, effects: captureEffects },
  { id: 'payment.PAYMENT_FAILED_WEBHOOK', ref: 'C1:L228', from: ['PENDING'], event: 'PAYMENT_FAILED_WEBHOOK', actors: ['CASHFREE'], toStates: ['FAILED'],
    guard: () => OK, effects: () => [{ kind: 'SET', field: 'failure_reason', value: 'webhook' }] },
  { id: 'payment.USER_DROPPED_WEBHOOK', ref: 'C1:L229', from: ['PENDING'], event: 'USER_DROPPED_WEBHOOK', actors: ['CASHFREE'], toStates: ['USER_DROPPED'],
    guard: () => OK, effects: () => [] },
  { id: 'payment.REQUEST_TERMINATE.TERMINATED', ref: 'C1:L230', from: ['PENDING'], event: 'REQUEST_TERMINATE', actors: ['SYSTEM'], toStates: ['TERMINATED'],
    when: (c) => c.terminateResult === 'TERMINATED', guard: () => OK, effects: () => [{ kind: 'EXTERNAL', call: 'CF_TERMINATE' }] },
  { id: 'payment.REQUEST_TERMINATE.PENDING', ref: 'C1:L231', from: ['PENDING'], event: 'REQUEST_TERMINATE', actors: ['SYSTEM'], toStates: ['TERMINATION_PENDING'],
    when: (c) => c.terminateResult === 'TERMINATION_REQUESTED' || c.terminateResult === 'ERROR', guard: () => OK,
    effects: () => [{ kind: 'EXTERNAL', call: 'CF_TERMINATE' }, { kind: 'TIMER', what: 'recon watch (attempt expiry, BD-109)' }] },
  // BD-R10: an INITIATED sibling has no Cashfree session confirmed yet; the async terminate job parks it in
  // TERMINATION_PENDING so any later capture routes to LATE_CAPTURED.
  { id: 'payment.REQUEST_TERMINATE.INITIATED', ref: 'BD-R10', from: ['INITIATED'], event: 'REQUEST_TERMINATE', actors: ['SYSTEM'], toStates: ['TERMINATION_PENDING'],
    when: (c) => c.terminateResult !== 'PAID', guard: () => OK, effects: () => [{ kind: 'EXTERNAL', call: 'CF_TERMINATE' }] },
  { id: 'payment.ATTEMPT_EXPIRY_TIMER', ref: 'C1:L232', from: ['PENDING', 'TERMINATION_PENDING'], event: 'ATTEMPT_EXPIRY_TIMER', actors: ['SCHEDULER'], toStates: ['EXPIRED'],
    guard: (c) => (c.nowMs < c.expiresAtMs ? fail('INVALID_STATE_TRANSITION', 'NOT_EXPIRED') : c.cfConfirmsNotPaid ? OK : fail('INVALID_STATE_TRANSITION', 'CF_REPORTS_PAID')),
    effects: () => [] },
  { id: 'payment.LATE_PAYMENT_SUCCESS_WEBHOOK', ref: 'C1:L233', from: LATE_FROM, event: 'LATE_PAYMENT_SUCCESS_WEBHOOK', actors: ['CASHFREE'], toStates: ['LATE_CAPTURED'],
    guard: (c, from) => (isLate(c, from as S) ? OK : fail('INVALID_STATE_TRANSITION', 'NOT_LATE')),
    effects: (c) => [
      { kind: 'SET', field: 'cf_payment_id,utr', value: 'webhook' }, { kind: 'REFUND_DUE', reason: lateRefundReason(c) },
      { kind: 'EXTERNAL', call: 'CF_REFUND' }, { kind: 'ENQUEUE_WA', message: 'WA2_REFUND' },
    ] },
];

export const paymentMachine: MachineDef<S, PaymentCtx> = {
  name: 'payment',
  states: PAYMENT_ATTEMPT_STATUSES,
  terminal: ['CAPTURED', 'FAILED', 'USER_DROPPED', 'TERMINATED', 'EXPIRED', 'LATE_CAPTURED'],
  transitions: rows,
};
