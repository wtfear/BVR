// SM6 RefundLedger (C1:L405-L435). G4 / BD-R24: ADMIN_DISCRETIONARY_REFUND and INSTANT refunds are Admin-only
// (INSTANT is a body-level check, so it lives in the guard, which receives the actor).
import { REFUND_STATUSES, type OrderStatus, type RefundSpeed, type RefundStatus } from '@bvr/contracts/types';
import { OK, fail, type MachineDef, type TransitionDef } from './types.js';

export interface RefundCtx {
  orderStatus: OrderStatus | null;
  refundEligibility: 'AUTO_DUE' | 'ADMIN_DISCRETION' | null;
  refundSpeed: RefundSpeed;
  reason?: string;
  webhookStatus?: 'SUCCESS' | 'CANCELLED';
  cfRefundId?: string;
  refundArn?: string;
}

type S = RefundStatus;
type T = TransitionDef<S, RefundCtx>;

/** C1:L429: these obligations are refunded automatically by the pg-boss refund job. */
export const AUTO_REFUND_REASONS: readonly string[] = ['LATE_CAPTURE', 'DOORSTEP_DUPLICATE_QR', 'SWITCHED_TO_COD_LATE_CAPTURE'];
const filled = (s: string | undefined) => typeof s === 'string' && s.trim().length > 0;

const rows: T[] = [
  { id: 'refund.CREATE_REFUND_OBLIGATION', ref: 'C1:L429', from: 'CREATE', event: 'CREATE_REFUND_OBLIGATION', actors: ['SYSTEM'], toStates: ['REFUND_DUE'],
    guard: (c) => (filled(c.reason) ? OK : fail('VALIDATION_ERROR', 'REASON_REQUIRED')),
    effects: (c) => [{ kind: 'SET', field: 'refund_id', value: "'rf_'+short_uuid" }, ...(AUTO_REFUND_REASONS.includes(c.reason ?? '') ? [{ kind: 'EXTERNAL', call: 'CF_REFUND' } as const] : [])] },
  { id: 'refund.ADMIN_DISCRETIONARY_REFUND', ref: 'C1:L430', from: 'CREATE', event: 'ADMIN_DISCRETIONARY_REFUND', actors: ['ADMIN'], toStates: ['REFUND_DUE'],
    guard: (c) => (c.orderStatus !== 'DELIVERY_FAILED' || c.refundEligibility !== 'ADMIN_DISCRETION' ? fail('INVALID_STATE_TRANSITION', 'NOT_ADMIN_DISCRETION_ELIGIBLE')
      : filled(c.reason) ? OK : fail('VALIDATION_ERROR', 'REASON_REQUIRED')),
    effects: () => [{ kind: 'SET', field: 'reason', value: 'ADMIN_DISCRETION' }] },
  { id: 'refund.TRIGGER_CF_REFUND_API', ref: 'C1:L431', from: ['REFUND_DUE', 'REFUND_FAILED'], event: 'TRIGGER_CF_REFUND_API', actors: ['SYSTEM', 'COUNTER', 'ADMIN'],
    toStates: ['REFUND_INITIATED'],
    guard: (c, _f, actor) => (c.refundSpeed === 'INSTANT' && actor !== 'ADMIN' ? fail('FORBIDDEN_ROLE', 'INSTANT_REFUND_ADMIN_ONLY') : OK),
    effects: () => [{ kind: 'EXTERNAL', call: 'CF_REFUND' }] },
  { id: 'refund.REFUND_STATUS_WEBHOOK.SUCCESS', ref: 'C1:L432', from: ['REFUND_INITIATED'], event: 'REFUND_STATUS_WEBHOOK', actors: ['CASHFREE'], toStates: ['REFUND_CONFIRMED'],
    when: (c) => c.webhookStatus === 'SUCCESS', guard: () => OK,
    effects: () => [{ kind: 'SET', field: 'refund_arn,confirmed_at', value: 'webhook' }] },
  { id: 'refund.REFUND_STATUS_WEBHOOK.CANCELLED', ref: 'C1:L433', from: ['REFUND_INITIATED'], event: 'REFUND_STATUS_WEBHOOK', actors: ['CASHFREE'], toStates: ['REFUND_FAILED'],
    when: (c) => c.webhookStatus === 'CANCELLED', guard: () => OK,
    effects: () => [{ kind: 'SET', field: 'failure_reason', value: 'webhook' }, { kind: 'ALERT', target: 'COUNTER_ADMIN', what: 'REFUND_FAILED' }] },
  { id: 'refund.API_ERROR', ref: 'C1:L433', from: ['REFUND_INITIATED'], event: 'API_ERROR', actors: ['SYSTEM'], toStates: ['REFUND_FAILED'],
    guard: () => OK, effects: () => [{ kind: 'SET', field: 'failure_reason', value: 'api' }, { kind: 'ALERT', target: 'COUNTER_ADMIN', what: 'REFUND_FAILED' }] },
  { id: 'refund.MANUAL_DASHBOARD_FALLBACK', ref: 'C1:L434', from: ['REFUND_DUE', 'REFUND_FAILED'], event: 'MANUAL_DASHBOARD_FALLBACK', actors: ['COUNTER', 'ADMIN'],
    toStates: ['MANUAL_DASHBOARD_CONFIRMED'],
    guard: (c) => ((filled(c.cfRefundId) || filled(c.refundArn)) && filled(c.reason) ? OK : fail('VALIDATION_ERROR', 'REFUND_REFERENCE_AND_REASON_REQUIRED')),
    effects: () => [] },
];

export const refundMachine: MachineDef<S, RefundCtx> = {
  name: 'refund',
  states: REFUND_STATUSES,
  terminal: ['REFUND_CONFIRMED', 'MANUAL_DASHBOARD_CONFIRMED'],
  transitions: rows,
};
