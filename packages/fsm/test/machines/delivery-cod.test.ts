// SM4 DeliveryAssignment (C1:L344-L360) and SM5 COD settlement (C1:L392-L402); BD-02, BD-03, RT-04, RT-16, E5, E7-E10.
import { describe, it, expect } from 'vitest';
import { MACHINES, type AssignmentCtx, type CodCtx } from '../../src/machines/index.js';
import { run, expectTo, expectCode, MIN } from './support.js';

const NOW = Date.parse('2026-12-10T13:00:00+05:30');
const as = (o: Partial<AssignmentCtx> = {}): AssignmentCtx => ({
  riderIsSelf: true, paymentMode: 'PREPAID', codStatus: null, otp: { hashMatches: true, attempts: 0, expiresAtMs: NOW + 30 * MIN }, nowMs: NOW, resendCount: 0, ...o,
});
const A = MACHINES.assignment;

describe('SM4 DeliveryAssignment', () => {
  it('L344 dispatch creates ASSIGNED with a fresh PIN', () => {
    expect(expectTo(run(A, null, 'ASSIGN_RIDER_DISPATCH', 'COUNTER', as()), 'ASSIGNED').effects).toContainEqual({ kind: 'SET', field: 'otp', value: 'rotate' });
  });

  it('L345/L346 START_HANDOVER: unsettled COD → wizard; Prepaid or settled COD → PIN; only the assigned rider', () => {
    expectTo(run(A, 'ASSIGNED', 'START_HANDOVER', 'DELIVERY_BOY', as({ paymentMode: 'COD', codStatus: 'UNCOLLECTED' })), 'AWAITING_COD_SETTLEMENT');
    expectTo(run(A, 'ASSIGNED', 'START_HANDOVER', 'DELIVERY_BOY', as({ paymentMode: 'COD', codStatus: 'SETTLED_VIA_PG' })), 'AWAITING_OTP');
    expectTo(run(A, 'ASSIGNED', 'START_HANDOVER', 'DELIVERY_BOY', as()), 'AWAITING_OTP');
    expectCode(run(A, 'ASSIGNED', 'START_HANDOVER', 'DELIVERY_BOY', as({ riderIsSelf: false })), 'FORBIDDEN_ROLE');
  });

  // BD-139 (owner, 19 Dec 2026): "Start delivery" records when the rider leaves; nothing else changes.
  it('BD-139 RIDER_START_TRIP: only the assigned rider, only from ASSIGNED, only once; it stamps started_at and stays ASSIGNED', () => {
    expect(expectTo(run(A, 'ASSIGNED', 'RIDER_START_TRIP', 'DELIVERY_BOY', as()), 'ASSIGNED').effects).toEqual([{ kind: 'SET', field: 'started_at', value: 'now()' }]);
    expectCode(run(A, 'ASSIGNED', 'RIDER_START_TRIP', 'DELIVERY_BOY', as({ riderIsSelf: false })), 'FORBIDDEN_ROLE');
    expectCode(run(A, 'ASSIGNED', 'RIDER_START_TRIP', 'DELIVERY_BOY', as({ started: true })), 'INVALID_STATE_TRANSITION');
    expectCode(run(A, 'AWAITING_OTP', 'RIDER_START_TRIP', 'DELIVERY_BOY', as()), 'INVALID_STATE_TRANSITION');
    expectCode(run(A, 'ASSIGNED', 'RIDER_START_TRIP', 'COUNTER', as()), 'FORBIDDEN_ROLE');
    // starting is not required: the door steps still work from ASSIGNED either way
    expectTo(run(A, 'ASSIGNED', 'START_HANDOVER', 'DELIVERY_BOY', as({ started: false })), 'AWAITING_OTP');
  });

  it('L347 COD_SETTLED only once settled (Invariant 7: pay first, OTP second)', () => {
    expectTo(run(A, 'AWAITING_COD_SETTLEMENT', 'COD_SETTLED', 'SYSTEM', as({ paymentMode: 'COD', codStatus: 'CASH_COLLECTED' })), 'AWAITING_OTP');
    expectCode(run(A, 'AWAITING_COD_SETTLEMENT', 'COD_SETTLED', 'SYSTEM', as({ paymentMode: 'COD', codStatus: 'UPI_QR_PENDING' })), 'INVALID_STATE_TRANSITION');
  });

  it('L348-L350 OTP: valid completes the order; wrong tries count; the 5th wrong try or expiry locks (E7)', () => {
    expect(expectTo(run(A, 'AWAITING_OTP', 'SUBMIT_OTP_VALID', 'DELIVERY_BOY', as()), 'COMPLETED').effects)
      .toContainEqual({ kind: 'CASCADE', machine: 'order', event: 'ASSIGNMENT_COMPLETED' });
    expectCode(run(A, 'AWAITING_OTP', 'SUBMIT_OTP_VALID', 'DELIVERY_BOY', as({ otp: { hashMatches: true, attempts: 0, expiresAtMs: NOW } })), 'INVALID_OTP');
    expectCode(run(A, 'AWAITING_OTP', 'SUBMIT_OTP_VALID', 'DELIVERY_BOY', as({ riderIsSelf: false })), 'FORBIDDEN_ROLE');
    const wrong = (attempts: number, expiresAtMs = NOW + MIN) => as({ otp: { hashMatches: false, attempts, expiresAtMs } });
    expectTo(run(A, 'AWAITING_OTP', 'SUBMIT_OTP_INVALID', 'DELIVERY_BOY', wrong(3)), 'AWAITING_OTP');
    expectTo(run(A, 'AWAITING_OTP', 'SUBMIT_OTP_INVALID', 'DELIVERY_BOY', wrong(4)), 'OTP_LOCKED');
    expectTo(run(A, 'AWAITING_OTP', 'SUBMIT_OTP_INVALID', 'DELIVERY_BOY', wrong(0, NOW)), 'OTP_LOCKED');
    expectCode(run(A, 'OTP_LOCKED', 'SUBMIT_OTP_VALID', 'DELIVERY_BOY', as()), 'OTP_LOCKED');
  });

  it('L351 resend rotates the PIN (hash, salt, ciphertext), max 3 resends; E8 loops OTP_LOCKED back', () => {
    const r = expectTo(run(A, 'OTP_LOCKED', 'COUNTER_RESEND_OTP', 'COUNTER', as({ resendCount: 2 })), 'AWAITING_OTP');
    expect(r.effects).toEqual(expect.arrayContaining([
      { kind: 'SET', field: 'otp', value: 'rotate' }, { kind: 'SET', field: 'otp_attempts', value: 'reset' }, { kind: 'ENQUEUE_WA', message: 'WA3' },
    ]));
    expectCode(run(A, 'AWAITING_OTP', 'COUNTER_RESEND_OTP', 'COUNTER', as({ resendCount: 3 })), 'RATE_LIMITED');
  });

  it('L352 manual override: reason + voice verification; COD must already be settled', () => {
    expectTo(run(A, 'OTP_LOCKED', 'COUNTER_MANUAL_OVERRIDE', 'COUNTER', as({ overrideReason: 'gate guard', voiceVerified: true })), 'COMPLETED_OVERRIDE');
    expectCode(run(A, 'OTP_LOCKED', 'COUNTER_MANUAL_OVERRIDE', 'COUNTER', as({ overrideReason: 'x' })), 'VALIDATION_ERROR');
    expectCode(run(A, 'AWAITING_OTP', 'COUNTER_MANUAL_OVERRIDE', 'COUNTER', as({ overrideReason: 'x', voiceVerified: true, paymentMode: 'COD', codStatus: 'UNCOLLECTED' })), 'VALIDATION_ERROR');
  });

  it('BD-03 dead rider phone: override from ASSIGNED for Prepaid only; the Counter can raise FAILURE_REQUESTED', () => {
    expectTo(run(A, 'ASSIGNED', 'COUNTER_MANUAL_OVERRIDE', 'COUNTER', as({ overrideReason: 'phone dead', voiceVerified: true })), 'COMPLETED_OVERRIDE');
    expectCode(run(A, 'ASSIGNED', 'COUNTER_MANUAL_OVERRIDE', 'COUNTER', as({ overrideReason: 'x', voiceVerified: true, paymentMode: 'COD', codStatus: 'UNCOLLECTED' })), 'INVALID_STATE_TRANSITION');
    expectTo(run(A, 'AWAITING_OTP', 'RIDER_REQUEST_FAILURE', 'COUNTER', as({ reason: 'customer absent', voiceVerified: true })), 'FAILURE_REQUESTED');
    expectCode(run(A, 'AWAITING_OTP', 'RIDER_REQUEST_FAILURE', 'COUNTER', as({ reason: 'x' })), 'VALIDATION_ERROR');
  });

  it('L353 record cash + override: COD UNCOLLECTED, voice verified, reason RIDER_DEVICE_DEAD (RT-16)', () => {
    const ok = as({ paymentMode: 'COD', codStatus: 'UNCOLLECTED', voiceVerified: true, reason: 'RIDER_DEVICE_DEAD' });
    const r = expectTo(run(A, 'ASSIGNED', 'COUNTER_RECORD_CASH_AND_OVERRIDE', 'ADMIN', ok), 'COMPLETED_OVERRIDE');
    expect(r.effects).toEqual(expect.arrayContaining([
      { kind: 'CASCADE', machine: 'cod', event: 'COUNTER_RECORD_CASH_AND_OVERRIDE' }, { kind: 'CASCADE', machine: 'order', event: 'ASSIGNMENT_COMPLETED' },
    ]));
    expectCode(run(A, 'ASSIGNED', 'COUNTER_RECORD_CASH_AND_OVERRIDE', 'COUNTER', { ...ok, reason: 'other' }), 'VALIDATION_ERROR');
    expectCode(run(A, 'ASSIGNED', 'COUNTER_RECORD_CASH_AND_OVERRIDE', 'COUNTER', as({ voiceVerified: true, reason: 'RIDER_DEVICE_DEAD' })), 'INVALID_STATE_TRANSITION');
  });

  it('L354 offline handover (RT-04): cash is committed even when the OTP is wrong (422 INVALID_OTP_CASH_RECORDED)', () => {
    const cod = as({ paymentMode: 'COD', codStatus: 'UNCOLLECTED', cashCollected: true });
    const ok = expectTo(run(A, 'AWAITING_COD_SETTLEMENT', 'COMPLETE_OFFLINE_HANDOVER', 'DELIVERY_BOY', cod), 'COMPLETED');
    expect(ok.effects).toEqual(expect.arrayContaining([
      { kind: 'CASCADE', machine: 'cod', event: 'CONFIRM_FIXED_CASH' }, { kind: 'CASCADE', machine: 'order', event: 'ASSIGNMENT_COMPLETED' },
    ]));
    const bad = expectTo(run(A, 'ASSIGNED', 'COMPLETE_OFFLINE_HANDOVER', 'DELIVERY_BOY', { ...cod, otp: { hashMatches: false, attempts: 1, expiresAtMs: NOW + MIN } }), 'AWAITING_OTP');
    expect(bad.effects).toEqual(expect.arrayContaining([
      { kind: 'CASCADE', machine: 'cod', event: 'CONFIRM_FIXED_CASH' }, { kind: 'RESPOND', code: 'INVALID_OTP_CASH_RECORDED' },
    ]));
    expectTo(run(A, 'ASSIGNED', 'COMPLETE_OFFLINE_HANDOVER', 'DELIVERY_BOY', { ...cod, otp: { hashMatches: false, attempts: 4, expiresAtMs: NOW + MIN } }), 'OTP_LOCKED');
    expectCode(run(A, 'ASSIGNED', 'COMPLETE_OFFLINE_HANDOVER', 'DELIVERY_BOY', { ...cod, cashCollected: false }), 'VALIDATION_ERROR');
    expect(expectTo(run(A, 'ASSIGNED', 'COMPLETE_OFFLINE_HANDOVER', 'DELIVERY_BOY', as({ otp: { hashMatches: false, attempts: 0, expiresAtMs: NOW + MIN } })), 'AWAITING_OTP').effects)
      .toContainEqual({ kind: 'RESPOND', code: 'INVALID_OTP' });
  });

  it('L355 E5 reassign: custody confirmed; settled COD needs an Admin dispute; an open QR is reset and terminated', () => {
    const r = expectTo(run(A, 'AWAITING_COD_SETTLEMENT', 'COUNTER_REASSIGN_RIDER', 'COUNTER', as({ paymentMode: 'COD', codStatus: 'UPI_QR_PENDING', custodyConfirmed: true })), 'REVOKED');
    expect(r.effects).toEqual(expect.arrayContaining([
      { kind: 'CASCADE', machine: 'cod', event: 'RESET_ON_E5_REASSIGN' }, { kind: 'CREATE', machine: 'assignment', state: 'ASSIGNED' },
    ]));
    expectCode(run(A, 'AWAITING_OTP', 'COUNTER_REASSIGN_RIDER', 'COUNTER', as({ paymentMode: 'COD', codStatus: 'CASH_COLLECTED', custodyConfirmed: true })), 'COD_ALREADY_SETTLED_ADMIN_DISPUTE_REQUIRED');
    expectCode(run(A, 'ASSIGNED', 'COUNTER_REASSIGN_RIDER', 'COUNTER', as()), 'VALIDATION_ERROR');
  });

  it('L356 Admin dispute reassign: settled COD + note; DISPUTED ledger only for cash', () => {
    const cash = expectTo(run(A, 'AWAITING_OTP', 'ADMIN_DISPUTE_REASSIGN', 'ADMIN', as({ paymentMode: 'COD', codStatus: 'CASH_COLLECTED', disputeNote: 'rider left' })), 'REVOKED');
    expect(cash.effects).toContainEqual({ kind: 'CASH_LEDGER', status: 'DISPUTED', note: 'ADMIN_DISPUTE_REASSIGN' });
    const upi = expectTo(run(A, 'AWAITING_OTP', 'ADMIN_DISPUTE_REASSIGN', 'ADMIN', as({ paymentMode: 'COD', codStatus: 'SETTLED_VIA_PG', disputeNote: 'x' })), 'REVOKED');
    expect(upi.effects).not.toContainEqual(expect.objectContaining({ kind: 'CASH_LEDGER' }));
    expectCode(run(A, 'AWAITING_OTP', 'ADMIN_DISPUTE_REASSIGN', 'COUNTER', as({ paymentMode: 'COD', codStatus: 'CASH_COLLECTED', disputeNote: 'x' })), 'FORBIDDEN_ROLE');
    expectCode(run(A, 'AWAITING_OTP', 'ADMIN_DISPUTE_REASSIGN', 'ADMIN', as({ paymentMode: 'COD', codStatus: 'CASH_COLLECTED' })), 'VALIDATION_ERROR');
  });

  it('L357-L359 failure request → resume (to the right step) or confirm', () => {
    expectTo(run(A, 'ASSIGNED', 'RIDER_REQUEST_FAILURE', 'DELIVERY_BOY', as({ reason: 'locked gate' })), 'FAILURE_REQUESTED');
    expectCode(run(A, 'ASSIGNED', 'RIDER_REQUEST_FAILURE', 'DELIVERY_BOY', as()), 'VALIDATION_ERROR');
    expectTo(run(A, 'FAILURE_REQUESTED', 'COUNTER_RESUME_DELIVERY', 'COUNTER', as({ paymentMode: 'COD', codStatus: 'UNCOLLECTED' })), 'AWAITING_COD_SETTLEMENT');
    expectTo(run(A, 'FAILURE_REQUESTED', 'COUNTER_RESUME_DELIVERY', 'COUNTER', as()), 'AWAITING_OTP');
    expectTo(run(A, 'FAILURE_REQUESTED', 'COUNTER_CONFIRM_FAILURE', 'COUNTER', as()), 'FAILED');
  });

  it('a revoked rider gets ASSIGNMENT_REVOKED on any action (C1:L360)', () => {
    expectCode(run(A, 'REVOKED', 'SUBMIT_OTP_VALID', 'DELIVERY_BOY', as()), 'ASSIGNMENT_REVOKED');
    expectCode(run(A, 'REVOKED', 'START_HANDOVER', 'DELIVERY_BOY', as()), 'ASSIGNMENT_REVOKED');
  });
});

const cd = (o: Partial<CodCtx> = {}): CodCtx => ({ riderIsSelf: true, attemptCaptured: false, orderStatus: 'DISPATCHED', paymentAttemptId: null, ...o });
const C = MACHINES.cod;

describe('SM5 COD settlement', () => {
  it('L392-L394 init, fixed cash (ledger + unlock OTP), doorstep QR', () => {
    expectTo(run(C, null, 'INIT_COD_SETTLEMENT', 'SYSTEM', cd()), 'UNCOLLECTED');
    const cash = expectTo(run(C, 'UNCOLLECTED', 'CONFIRM_FIXED_CASH', 'DELIVERY_BOY', cd()), 'CASH_COLLECTED');
    expect(cash.effects).toEqual(expect.arrayContaining([
      { kind: 'CASH_LEDGER', status: 'PENDING_HANDOVER' }, { kind: 'CASCADE', machine: 'assignment', event: 'COD_SETTLED' },
    ]));
    expectCode(run(C, 'UNCOLLECTED', 'CONFIRM_FIXED_CASH', 'DELIVERY_BOY', cd({ riderIsSelf: false })), 'FORBIDDEN_ROLE');
    expect(expectTo(run(C, 'UNCOLLECTED', 'GENERATE_DOORSTEP_QR', 'DELIVERY_BOY', cd()), 'UPI_QR_PENDING').effects)
      .toContainEqual({ kind: 'CREATE', machine: 'payment', state: 'INITIATED' });
  });

  it('L395/L396 captured QR → UPI_CONFIRMED → SETTLED_VIA_PG in the same txn', () => {
    const r = expectTo(run(C, 'UPI_QR_PENDING', 'DOORSTEP_CF_CAPTURED', 'SYSTEM', cd({ attemptCaptured: true })), 'UPI_CONFIRMED');
    expect(r.effects).toEqual(expect.arrayContaining([
      { kind: 'CASCADE', machine: 'cod', event: 'AUTO_SETTLE_PG' }, { kind: 'CASCADE', machine: 'assignment', event: 'COD_SETTLED' },
    ]));
    expectCode(run(C, 'UPI_QR_PENDING', 'DOORSTEP_CF_CAPTURED', 'SYSTEM', cd()), 'INVALID_STATE_TRANSITION');
    expectTo(run(C, 'UPI_CONFIRMED', 'AUTO_SETTLE_PG', 'SYSTEM', cd()), 'SETTLED_VIA_PG');
  });

  it('L397 E10 switch QR to cash terminates the QR; a PAID terminate result aborts the switch', () => {
    const r = expectTo(run(C, 'UPI_QR_PENDING', 'SWITCH_QR_TO_CASH', 'DELIVERY_BOY', cd({ terminateResult: 'TERMINATED' })), 'CASH_COLLECTED');
    expect(r.effects).toEqual(expect.arrayContaining([
      { kind: 'CASCADE', machine: 'payment', event: 'REQUEST_TERMINATE' }, { kind: 'CASH_LEDGER', status: 'PENDING_HANDOVER' },
    ]));
    expectCode(run(C, 'UPI_QR_PENDING', 'SWITCH_QR_TO_CASH', 'DELIVERY_BOY', cd({ terminateResult: 'PAID' })), 'INVALID_STATE_TRANSITION');
  });

  it('L398 reset on E5 (terminates the QR) or on a confirmed create error', () => {
    expect(expectTo(run(C, 'UPI_QR_PENDING', 'RESET_ON_E5_REASSIGN', 'COUNTER', cd({ paymentAttemptId: 'pa1' })), 'UNCOLLECTED').effects).toEqual(expect.arrayContaining([
      { kind: 'CASCADE', machine: 'payment', event: 'REQUEST_TERMINATE' }, { kind: 'SET', field: 'payment_attempt_id', value: 'null' },
    ]));
    expect(expectTo(run(C, 'UPI_QR_PENDING', 'CF_CREATE_ERROR', 'SYSTEM', cd()), 'UNCOLLECTED').effects)
      .not.toContainEqual(expect.objectContaining({ kind: 'CASCADE' }));
  });

  it('L399/L400 counter records cash (dead phone) and acknowledges the handover', () => {
    expect(expectTo(run(C, 'UNCOLLECTED', 'COUNTER_RECORD_CASH_AND_OVERRIDE', 'ADMIN', cd()), 'CASH_COLLECTED').effects)
      .toContainEqual({ kind: 'CASH_LEDGER', status: 'PENDING_HANDOVER' });
    expect(expectTo(run(C, 'CASH_COLLECTED', 'COUNTER_ACK_CASH_HANDOVER', 'COUNTER', cd()), 'HANDED_OVER_TO_COUNTER').effects)
      .toContainEqual({ kind: 'CASH_LEDGER', status: 'ACKNOWLEDGED' });
  });

  it('L401 + BD-02 delivery failed: voids uncollected / QR (terminating an open QR); collected cash voids only when returned', () => {
    expect(expectTo(run(C, 'UPI_QR_PENDING', 'ORDER_DELIVERY_FAILED', 'SYSTEM', cd({ orderStatus: 'DELIVERY_FAILED', paymentAttemptId: 'pa1' })), 'VOIDED_ON_FAILURE').effects)
      .toContainEqual({ kind: 'CASCADE', machine: 'payment', event: 'REQUEST_TERMINATE' });
    expectTo(run(C, 'UNCOLLECTED', 'ORDER_DELIVERY_FAILED', 'SYSTEM', cd({ orderStatus: 'DELIVERY_FAILED' })), 'VOIDED_ON_FAILURE');
    expectCode(run(C, 'UNCOLLECTED', 'ORDER_DELIVERY_FAILED', 'SYSTEM', cd()), 'INVALID_STATE_TRANSITION');
    const returned = expectTo(run(C, 'CASH_COLLECTED', 'ORDER_DELIVERY_FAILED', 'SYSTEM', cd({ orderStatus: 'DELIVERY_FAILED', cashReturnedToCustomer: true })), 'VOIDED_ON_FAILURE');
    expect(returned.effects).toContainEqual({ kind: 'CASH_LEDGER', status: 'ACKNOWLEDGED', note: 'CASH_RETURNED_TO_CUSTOMER' });
    expectCode(run(C, 'CASH_COLLECTED', 'ORDER_DELIVERY_FAILED', 'SYSTEM', cd({ orderStatus: 'DELIVERY_FAILED', cashReturnedToCustomer: false })), 'INVALID_STATE_TRANSITION');
  });
});
