// SM4 DeliveryAssignment (C1:L299-L360) + BD-03 (dead rider phone: Counter override from ASSIGNED for Prepaid,
// Counter-raised FAILURE_REQUESTED; both voice-verified). The PIN hash comparison itself is constant-time in
// the gateway; guards receive its boolean result.
import { ASSIGNMENT_STATUSES, type AssignmentStatus, type CodSettlementStatus, type PaymentMode } from '@bvr/contracts/types';
import { OK, fail, type Effect, type GuardResult, type MachineDef, type TransitionDef } from './types.js';

export interface AssignmentCtx {
  /** delivery_assignments.rider_id === jwt.sub (only checked for Delivery Boy rows). */
  riderIsSelf: boolean;
  paymentMode: PaymentMode;
  codStatus: CodSettlementStatus | null;
  otp: { hashMatches: boolean; attempts: number; expiresAtMs: number };
  nowMs: number;
  resendCount: number;
  voiceVerified?: boolean;
  overrideReason?: string;
  reason?: string;
  custodyConfirmed?: boolean;
  disputeNote?: string;
  /** RT-04 offline sync: the rider's cash amount matched expected_paise. */
  cashCollected?: boolean;
  /** BD-139: the rider already tapped "Start delivery" (delivery_assignments.started_at is set). */
  started?: boolean;
}

type S = AssignmentStatus;
type T = TransitionDef<S, AssignmentCtx>;

export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_RESENDS = 3;
const SETTLED: readonly CodSettlementStatus[] = ['CASH_COLLECTED', 'UPI_CONFIRMED', 'SETTLED_VIA_PG'];
const ACTIVE: S[] = ['ASSIGNED', 'AWAITING_COD_SETTLEMENT', 'AWAITING_OTP', 'OTP_LOCKED'];

const filled = (s: string | undefined) => typeof s === 'string' && s.trim().length > 0;
const settled = (c: AssignmentCtx) => c.codStatus !== null && SETTLED.includes(c.codStatus);
const needsCod = (c: AssignmentCtx) => c.paymentMode === 'COD' && !settled(c);
const self = (c: AssignmentCtx): GuardResult => (c.riderIsSelf ? OK : fail('FORBIDDEN_ROLE', 'NOT_ASSIGNED_RIDER'));
const otpValid = (c: AssignmentCtx) => c.otp.hashMatches && c.otp.attempts < OTP_MAX_ATTEMPTS && c.nowMs < c.otp.expiresAtMs;
const otpLocksNow = (c: AssignmentCtx) => c.otp.attempts + 1 >= OTP_MAX_ATTEMPTS || c.nowMs >= c.otp.expiresAtMs;
const complete: Effect = { kind: 'CASCADE', machine: 'order', event: 'ASSIGNMENT_COMPLETED' };
const newAssignment: Effect[] = [{ kind: 'CREATE', machine: 'assignment', state: 'ASSIGNED' }, { kind: 'ENQUEUE_WA', message: 'WA3' }, { kind: 'ENQUEUE_WA', message: 'BOY_WA' }];

const overrideGuard = (c: AssignmentCtx): GuardResult => {
  if (!filled(c.overrideReason) || c.voiceVerified !== true) return fail('VALIDATION_ERROR', 'OVERRIDE_REASON_AND_VOICE_VERIFY_REQUIRED');
  return needsCod(c) ? fail('VALIDATION_ERROR', 'COD_NOT_SETTLED') : OK;
};
const overrideEffects = (): Effect[] => [{ kind: 'SET', field: 'override_reason', value: 'input' }, complete];

const rows: T[] = [
  { id: 'assignment.ASSIGN_RIDER_DISPATCH', ref: 'C1:L344', from: 'CREATE', event: 'ASSIGN_RIDER_DISPATCH', actors: ['COUNTER'], toStates: ['ASSIGNED'],
    guard: () => OK, effects: () => [{ kind: 'SET', field: 'otp', value: 'rotate' }, { kind: 'SET', field: 'otp_expires_at', value: 'now()+60m' }] },
  // BD-139 (owner 2026-12-19): "Start delivery" stamps when the rider leaves, so the Counter sees it live and can warn
  // after 5 minutes without it. The state stays ASSIGNED; the door steps never depend on it.
  { id: 'assignment.RIDER_START_TRIP', ref: 'BD-139', from: ['ASSIGNED'], event: 'RIDER_START_TRIP', actors: ['DELIVERY_BOY'], toStates: ['ASSIGNED'],
    guard: (c) => { const r = self(c); return !r.ok ? r : c.started === true ? fail('INVALID_STATE_TRANSITION', 'ALREADY_STARTED') : OK; },
    effects: () => [{ kind: 'SET', field: 'started_at', value: 'now()' }] },
  { id: 'assignment.START_HANDOVER.UNSETTLED_COD', ref: 'C1:L345', from: ['ASSIGNED'], event: 'START_HANDOVER', actors: ['DELIVERY_BOY'],
    toStates: ['AWAITING_COD_SETTLEMENT'], when: needsCod, guard: self, effects: () => [] },
  { id: 'assignment.START_HANDOVER.PIN', ref: 'C1:L346', from: ['ASSIGNED'], event: 'START_HANDOVER', actors: ['DELIVERY_BOY'],
    toStates: ['AWAITING_OTP'], when: (c) => !needsCod(c), guard: self, effects: () => [] },
  { id: 'assignment.COD_SETTLED', ref: 'C1:L347', from: ['AWAITING_COD_SETTLEMENT'], event: 'COD_SETTLED', actors: ['SYSTEM'], toStates: ['AWAITING_OTP'],
    guard: (c) => (settled(c) ? OK : fail('INVALID_STATE_TRANSITION', 'COD_NOT_SETTLED')), effects: () => [] },
  { id: 'assignment.SUBMIT_OTP_VALID', ref: 'C1:L348', from: ['AWAITING_OTP'], event: 'SUBMIT_OTP_VALID', actors: ['DELIVERY_BOY'], toStates: ['COMPLETED'],
    guard: (c) => { const r = self(c); return !r.ok ? r : otpValid(c) ? OK : fail('INVALID_OTP'); },
    effects: () => [{ kind: 'SET', field: 'verified_at', value: 'now()' }, complete] },
  { id: 'assignment.SUBMIT_OTP_INVALID.RETRY', ref: 'C1:L349', from: ['AWAITING_OTP'], event: 'SUBMIT_OTP_INVALID', actors: ['DELIVERY_BOY'], toStates: ['AWAITING_OTP'],
    when: (c) => !otpLocksNow(c), guard: self,
    effects: () => [{ kind: 'SET', field: 'otp_attempts', value: 'increment' }, { kind: 'RESPOND', code: 'INVALID_OTP' }] },
  { id: 'assignment.SUBMIT_OTP_INVALID.LOCK', ref: 'C1:L350', from: ['AWAITING_OTP'], event: 'SUBMIT_OTP_INVALID', actors: ['DELIVERY_BOY'], toStates: ['OTP_LOCKED'],
    when: otpLocksNow, guard: self,
    effects: () => [{ kind: 'SET', field: 'otp_attempts', value: 'increment' }, { kind: 'ALERT', target: 'COUNTER', what: 'OTP_LOCKED' }, { kind: 'RESPOND', code: 'OTP_LOCKED' }] },
  { id: 'assignment.COUNTER_RESEND_OTP', ref: 'C1:L351', from: ['OTP_LOCKED', 'AWAITING_OTP'], event: 'COUNTER_RESEND_OTP', actors: ['COUNTER'], toStates: ['AWAITING_OTP'],
    guard: (c) => (c.resendCount < OTP_MAX_RESENDS ? OK : fail('RATE_LIMITED', 'MAX_OTP_RESENDS')),
    effects: () => [
      { kind: 'SET', field: 'otp', value: 'rotate' }, { kind: 'SET', field: 'otp_attempts', value: 'reset' },
      { kind: 'SET', field: 'otp_resend_count', value: 'increment' }, { kind: 'SET', field: 'otp_expires_at', value: 'now()+30m' },
      { kind: 'ENQUEUE_WA', message: 'WA3' },
    ] },
  { id: 'assignment.COUNTER_MANUAL_OVERRIDE', ref: 'C1:L352', from: ['OTP_LOCKED', 'AWAITING_OTP'], event: 'COUNTER_MANUAL_OVERRIDE', actors: ['COUNTER'],
    toStates: ['COMPLETED_OVERRIDE'], guard: overrideGuard, effects: overrideEffects },
  // BD-03: the rider's phone is dead before handover started; Prepaid only (COD uses L353).
  { id: 'assignment.COUNTER_MANUAL_OVERRIDE.ASSIGNED', ref: 'BD-03', from: ['ASSIGNED'], event: 'COUNTER_MANUAL_OVERRIDE', actors: ['COUNTER'],
    toStates: ['COMPLETED_OVERRIDE'], when: (c) => c.paymentMode === 'PREPAID', guard: overrideGuard, effects: overrideEffects },
  { id: 'assignment.COUNTER_RECORD_CASH_AND_OVERRIDE', ref: 'C1:L353', from: ['ASSIGNED', 'AWAITING_COD_SETTLEMENT'], event: 'COUNTER_RECORD_CASH_AND_OVERRIDE',
    actors: ['COUNTER', 'ADMIN'], toStates: ['COMPLETED_OVERRIDE'],
    guard: (c) => (c.paymentMode !== 'COD' || c.codStatus !== 'UNCOLLECTED' ? fail('INVALID_STATE_TRANSITION', 'COD_NOT_UNCOLLECTED')
      : c.voiceVerified === true && c.reason === 'RIDER_DEVICE_DEAD' ? OK : fail('VALIDATION_ERROR', 'VOICE_VERIFY_AND_RIDER_DEVICE_DEAD_REQUIRED')),
    effects: () => [{ kind: 'CASCADE', machine: 'cod', event: 'COUNTER_RECORD_CASH_AND_OVERRIDE' }, complete] },
  // RT-04: one CAS; recorded cash is never rolled back on an OTP typo.
  { id: 'assignment.COMPLETE_OFFLINE_HANDOVER', ref: 'C1:L354', from: ['ASSIGNED', 'AWAITING_COD_SETTLEMENT'], event: 'COMPLETE_OFFLINE_HANDOVER', actors: ['DELIVERY_BOY'],
    toStates: ['COMPLETED', 'AWAITING_OTP', 'OTP_LOCKED'],
    to: (c) => (otpValid(c) ? 'COMPLETED' : otpLocksNow(c) ? 'OTP_LOCKED' : 'AWAITING_OTP'),
    guard: (c) => { const r = self(c); return !r.ok ? r : needsCod(c) && c.cashCollected !== true ? fail('VALIDATION_ERROR', 'CASH_AMOUNT_MISMATCH') : OK; },
    effects: (c) => {
      const cash = needsCod(c);
      const out: Effect[] = cash ? [{ kind: 'CASCADE', machine: 'cod', event: 'CONFIRM_FIXED_CASH' }] : [];
      if (otpValid(c)) return [...out, { kind: 'SET', field: 'verified_at', value: 'now()' }, complete];
      return [...out, { kind: 'SET', field: 'otp_attempts', value: 'increment' }, { kind: 'RESPOND', code: cash ? 'INVALID_OTP_CASH_RECORDED' : 'INVALID_OTP' },
        ...(otpLocksNow(c) ? [{ kind: 'ALERT', target: 'COUNTER', what: 'OTP_LOCKED' } as const] : [])];
    } },
  { id: 'assignment.COUNTER_REASSIGN_RIDER', ref: 'C1:L355', from: ACTIVE, event: 'COUNTER_REASSIGN_RIDER', actors: ['COUNTER'], toStates: ['REVOKED'], creates: 'ASSIGNED',
    guard: (c) => (settled(c) ? fail('COD_ALREADY_SETTLED_ADMIN_DISPUTE_REQUIRED') : c.custodyConfirmed === true ? OK : fail('VALIDATION_ERROR', 'CUSTODY_CONFIRMATION_REQUIRED')),
    effects: (c) => [...(c.codStatus === 'UPI_QR_PENDING' ? [{ kind: 'CASCADE', machine: 'cod', event: 'RESET_ON_E5_REASSIGN' } as const] : []), ...newAssignment] },
  { id: 'assignment.ADMIN_DISPUTE_REASSIGN', ref: 'C1:L356', from: ACTIVE, event: 'ADMIN_DISPUTE_REASSIGN', actors: ['ADMIN'], toStates: ['REVOKED'], creates: 'ASSIGNED',
    guard: (c) => (!settled(c) ? fail('INVALID_STATE_TRANSITION', 'COD_NOT_SETTLED') : filled(c.disputeNote) ? OK : fail('VALIDATION_ERROR', 'DISPUTE_NOTE_REQUIRED')),
    effects: (c) => [
      ...(c.codStatus === 'CASH_COLLECTED' ? [{ kind: 'CASH_LEDGER', status: 'DISPUTED', note: 'ADMIN_DISPUTE_REASSIGN' } as const] : []),
      ...newAssignment,
    ] },
  { id: 'assignment.RIDER_REQUEST_FAILURE', ref: 'C1:L357', from: ACTIVE, event: 'RIDER_REQUEST_FAILURE', actors: ['DELIVERY_BOY'], toStates: ['FAILURE_REQUESTED'],
    guard: (c) => { const r = self(c); return !r.ok ? r : filled(c.reason) ? OK : fail('VALIDATION_ERROR', 'REASON_REQUIRED'); },
    effects: () => [{ kind: 'ALERT', target: 'COUNTER', what: 'FAILURE_REQUESTED' }] },
  // BD-03: the Counter raises the failure on a dead-phone rider's behalf after a voice call.
  { id: 'assignment.RIDER_REQUEST_FAILURE.COUNTER', ref: 'BD-03', from: ACTIVE, event: 'RIDER_REQUEST_FAILURE', actors: ['COUNTER'], toStates: ['FAILURE_REQUESTED'],
    guard: (c) => (filled(c.reason) && c.voiceVerified === true ? OK : fail('VALIDATION_ERROR', 'REASON_AND_VOICE_VERIFY_REQUIRED')),
    effects: () => [{ kind: 'ALERT', target: 'COUNTER', what: 'FAILURE_REQUESTED' }] },
  { id: 'assignment.COUNTER_RESUME_DELIVERY', ref: 'C1:L358', from: ['FAILURE_REQUESTED'], event: 'COUNTER_RESUME_DELIVERY', actors: ['COUNTER'],
    toStates: ['AWAITING_COD_SETTLEMENT', 'AWAITING_OTP'], to: (c) => (needsCod(c) ? 'AWAITING_COD_SETTLEMENT' : 'AWAITING_OTP'), guard: () => OK, effects: () => [] },
  { id: 'assignment.COUNTER_CONFIRM_FAILURE', ref: 'C1:L359', from: ['FAILURE_REQUESTED'], event: 'COUNTER_CONFIRM_FAILURE', actors: ['COUNTER'], toStates: ['FAILED'],
    guard: () => OK, effects: () => [] },
];

const OTP_EVENTS = new Set(['SUBMIT_OTP_VALID', 'SUBMIT_OTP_INVALID', 'COMPLETE_OFFLINE_HANDOVER']);

export const assignmentMachine: MachineDef<S, AssignmentCtx> = {
  name: 'assignment',
  states: ASSIGNMENT_STATUSES,
  terminal: ['COMPLETED', 'COMPLETED_OVERRIDE', 'REVOKED', 'FAILED'],
  transitions: rows,
  noRowCode: (from, event, actor) =>
    from === 'REVOKED' && actor === 'DELIVERY_BOY' ? 'ASSIGNMENT_REVOKED' : from === 'OTP_LOCKED' && OTP_EVENTS.has(event) ? 'OTP_LOCKED' : undefined,
};
