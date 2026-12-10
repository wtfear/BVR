// SM7 outboxes (C1:L438-L458): notification_outbox and print_jobs.
import { OUTBOX_STATUSES, PRINT_JOB_STATUSES, type OutboxStatus, type PrintJobStatus, type PrintJobType } from '@bvr/contracts/types';
import { OK, fail, type MachineDef, type TransitionDef } from './types.js';

export interface NotificationCtx {
  attempts: number;
  nowMs: number;
  nextRetryAtMs: number;
  metaOutcome?: '2XX' | '4XX' | '5XX' | 'TIMEOUT';
  metaStatus?: 'delivered' | 'failed';
  metaErrorCode?: string;
  /** 131042 failures in the last 5 m, this one included. */
  recent131042Count?: number;
  template?: string;
}

export const WA_MAX_ATTEMPTS = 3;
type N = OutboxStatus;
type NT = TransitionDef<N, NotificationCtx>;

const notificationRows: NT[] = [
  { id: 'notification.ENQUEUE_NOTIFICATION', ref: 'C1:L448', from: 'CREATE', event: 'ENQUEUE_NOTIFICATION', actors: ['SYSTEM'], toStates: ['PENDING'],
    guard: () => OK, effects: () => [{ kind: 'SET', field: 'dedup_key', value: 'deterministic' }] },
  { id: 'notification.WA_DISPATCH', ref: 'C1:L449', from: ['PENDING', 'FAILED_RETRYABLE'], event: 'WA_DISPATCH', actors: ['SCHEDULER'],
    toStates: ['SENT_ACCEPTED', 'FAILED_RETRYABLE', 'FAILED_TERMINAL'],
    to: (c) => (c.metaOutcome === '2XX' ? 'SENT_ACCEPTED' : c.metaOutcome === '4XX' || c.attempts + 1 >= WA_MAX_ATTEMPTS ? 'FAILED_TERMINAL' : 'FAILED_RETRYABLE'),
    guard: (c) => (c.attempts >= WA_MAX_ATTEMPTS || c.nowMs < c.nextRetryAtMs ? fail('INVALID_STATE_TRANSITION', 'NOT_DUE')
      : c.metaOutcome === undefined ? fail('VALIDATION_ERROR', 'META_OUTCOME_REQUIRED') : OK),
    effects: (c) => [
      { kind: 'SET', field: 'attempts', value: 'increment' },
      ...(c.metaOutcome === '2XX' ? [{ kind: 'SET', field: 'meta_message_id', value: 'response' } as const] : []),
    ] },
  { id: 'notification.META_STATUS_WEBHOOK.DELIVERED', ref: 'C1:L450', from: ['SENT_ACCEPTED'], event: 'META_STATUS_WEBHOOK', actors: ['META'], toStates: ['DELIVERED'],
    when: (c) => c.metaStatus === 'delivered', guard: () => OK, effects: () => [{ kind: 'SET', field: 'delivered_at', value: 'now()' }] },
  { id: 'notification.META_STATUS_WEBHOOK.FAILED', ref: 'C1:L451', from: ['SENT_ACCEPTED'], event: 'META_STATUS_WEBHOOK', actors: ['META'], toStates: ['FAILED_TERMINAL'],
    when: (c) => c.metaStatus === 'failed', guard: () => OK,
    effects: (c) => [
      ...(c.metaErrorCode === '131042' && (c.recent131042Count ?? 0) >= 2
        ? [{ kind: 'SET', field: 'WA_BILLING_BLOCKED', value: 'true' } as const, { kind: 'ALERT', target: 'COUNTER_ADMIN', what: 'WA_BILLING_BLOCKED' } as const] : []),
      ...(c.template === 'out_for_delivery_dispatch' ? [{ kind: 'ALERT', target: 'COUNTER', what: 'OTP_DELIVERY_FAILED' } as const] : []),
    ] },
];

export const notificationMachine: MachineDef<N, NotificationCtx> = {
  name: 'notification',
  states: OUTBOX_STATUSES,
  terminal: ['DELIVERED', 'FAILED_TERMINAL'],
  transitions: notificationRows,
};

export interface PrintJobCtx { jobType: PrintJobType; ageMs: number; agentConnected: boolean; alerted: boolean }

type P = PrintJobStatus;
type PT = TransitionDef<P, PrintJobCtx>;
const MIN = 60_000;
/** E23b age gates (C1:L453/L455). REPRINT / KOT_REPRINT are staff-requested now and are not gated (BD-43). */
const MAX_AGE_MS: Partial<Record<PrintJobType, number>> = { ORDER_BILL: 15 * MIN, KOT_SLIP: 15 * MIN, KOT_CANCEL_SLIP: 30 * MIN };
const stale = (c: PrintJobCtx) => { const max = MAX_AGE_MS[c.jobType]; return max !== undefined && c.ageMs >= max; };
export const KOT_PRINT_SLA_MS = 90_000;

const printRows: PT[] = [
  { id: 'printJob.ENQUEUE_PRINT_JOB', ref: 'C1:L452', from: 'CREATE', event: 'ENQUEUE_PRINT_JOB', actors: ['SYSTEM'], toStates: ['PENDING'],
    guard: () => OK, effects: () => [] },
  { id: 'printJob.WSS_PUSH_TO_ST13', ref: 'C1:L453', from: ['PENDING'], event: 'WSS_PUSH_TO_ST13', actors: ['PRINT_HUB'], toStates: ['CLAIMED'],
    guard: (c) => (!c.agentConnected ? fail('INVALID_STATE_TRANSITION', 'AGENT_OFFLINE') : stale(c) ? fail('INVALID_STATE_TRANSITION', 'STALE') : OK),
    effects: () => [] },
  { id: 'printJob.CANCEL_PENDING_KOT_SKIP', ref: 'C1:L454', from: ['PENDING', 'FAILED'], event: 'CANCEL_PENDING_KOT_SKIP', actors: ['SYSTEM'], toStates: ['STALE_SKIPPED'],
    guard: (c) => (c.jobType === 'KOT_SLIP' || c.jobType === 'KOT_REPRINT' ? OK : fail('INVALID_STATE_TRANSITION', 'NOT_A_KOT_JOB')), effects: () => [] },
  { id: 'printJob.STALE_PRINT_SKIP', ref: 'C1:L455', from: ['PENDING'], event: 'STALE_PRINT_SKIP', actors: ['PRINT_HUB'], toStates: ['STALE_SKIPPED'],
    guard: (c) => (stale(c) ? OK : fail('INVALID_STATE_TRANSITION', 'NOT_STALE')), effects: () => [{ kind: 'ALERT', target: 'COUNTER', what: 'REPRINT_BADGE' }] },
  { id: 'printJob.KOT_PRINT_SLA_ALERT', ref: 'C1:L456', from: ['PENDING', 'CLAIMED', 'FAILED'], event: 'KOT_PRINT_SLA_ALERT', actors: ['SCHEDULER'],
    toStates: ['PENDING', 'CLAIMED', 'FAILED'], to: (_c, from) => from as P,
    guard: (c) => ((c.jobType === 'KOT_SLIP' || c.jobType === 'KOT_CANCEL_SLIP') && c.ageMs > KOT_PRINT_SLA_MS && !c.alerted ? OK : fail('INVALID_STATE_TRANSITION', 'SLA_NOT_DUE')),
    effects: () => [{ kind: 'SET', field: 'alerted_at', value: 'now()' }, { kind: 'ALERT', target: 'COUNTER', what: 'KOT_PRINT_ALERT' }] },
  { id: 'printJob.PRINT_ACK', ref: 'C1:L457', from: ['CLAIMED'], event: 'PRINT_ACK', actors: ['PRINT_AGENT'], toStates: ['PRINTED'], guard: () => OK,
    effects: (c) => [{ kind: 'SET', field: 'printed_at', value: 'now()' }, ...(c.jobType === 'KOT_SLIP' ? [{ kind: 'SET', field: 'orders.kot_printed_at', value: 'now()' } as const] : [])] },
  { id: 'printJob.PRINT_FAIL', ref: 'C1:L457', from: ['CLAIMED'], event: 'PRINT_FAIL', actors: ['PRINT_AGENT'], toStates: ['FAILED'], guard: () => OK,
    effects: () => [{ kind: 'ALERT', target: 'COUNTER', what: 'PRINTER_FAILED' }] },
];

export const printJobMachine: MachineDef<P, PrintJobCtx> = {
  name: 'printJob',
  states: PRINT_JOB_STATUSES,
  terminal: ['PRINTED', 'STALE_SKIPPED'],
  transitions: printRows,
};
