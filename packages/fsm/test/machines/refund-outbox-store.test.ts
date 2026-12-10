// SM6 RefundLedger (C1:L429-L435), SM7 outbox (C1:L448-L458), SM8 StoreAvailability (C1:L467-L471);
// G4, BD-R24 (INSTANT is Admin-only), BD-07c, E22b, E23b, Invariant 10.
import { describe, it, expect } from 'vitest';
import { MACHINES, type RefundCtx, type NotificationCtx, type PrintJobCtx, type StoreCtx } from '../../src/machines/index.js';
import { run, expectTo, expectCode, MIN } from './support.js';

const NOW = Date.parse('2026-12-10T13:00:00+05:30');
const rf = (o: Partial<RefundCtx> = {}): RefundCtx => ({ orderStatus: null, refundEligibility: null, refundSpeed: 'STANDARD', ...o });
const R = MACHINES.refund;

describe('SM6 RefundLedger', () => {
  it('L429 obligations are created by the system; late-capture reasons auto-enqueue the refund job', () => {
    expectTo(run(R, null, 'CREATE_REFUND_OBLIGATION', 'SYSTEM', rf({ reason: 'COUNTER_REJECTED' })), 'REFUND_DUE');
    expect(expectTo(run(R, null, 'CREATE_REFUND_OBLIGATION', 'SYSTEM', rf({ reason: 'LATE_CAPTURE' })), 'REFUND_DUE').effects)
      .toContainEqual({ kind: 'EXTERNAL', call: 'CF_REFUND' });
    expectCode(run(R, null, 'CREATE_REFUND_OBLIGATION', 'SYSTEM', rf()), 'VALIDATION_ERROR');
  });
  it('L430 G4: ADMIN_DISCRETIONARY_REFUND is Admin-only, needs DELIVERY_FAILED + ADMIN_DISCRETION + reason', () => {
    const ok = rf({ orderStatus: 'DELIVERY_FAILED', refundEligibility: 'ADMIN_DISCRETION', reason: 'goodwill' });
    expectTo(run(R, null, 'ADMIN_DISCRETIONARY_REFUND', 'ADMIN', ok), 'REFUND_DUE');
    expectCode(run(R, null, 'ADMIN_DISCRETIONARY_REFUND', 'COUNTER', ok), 'FORBIDDEN_ROLE');
    expectCode(run(R, null, 'ADMIN_DISCRETIONARY_REFUND', 'ADMIN', { ...ok, refundEligibility: 'AUTO_DUE' }), 'INVALID_STATE_TRANSITION');
    expectCode(run(R, null, 'ADMIN_DISCRETIONARY_REFUND', 'ADMIN', { ...ok, reason: undefined }), 'VALIDATION_ERROR');
  });
  it('L431 + BD-R24 trigger: STANDARD by system/Counter/Admin; INSTANT strictly Admin (body-level check)', () => {
    for (const a of ['SYSTEM', 'COUNTER', 'ADMIN'] as const) expectTo(run(R, 'REFUND_DUE', 'TRIGGER_CF_REFUND_API', a, rf()), 'REFUND_INITIATED');
    expectTo(run(R, 'REFUND_FAILED', 'TRIGGER_CF_REFUND_API', 'ADMIN', rf({ refundSpeed: 'INSTANT' })), 'REFUND_INITIATED');
    expectCode(run(R, 'REFUND_DUE', 'TRIGGER_CF_REFUND_API', 'COUNTER', rf({ refundSpeed: 'INSTANT' })), 'FORBIDDEN_ROLE');
    expectCode(run(R, 'REFUND_DUE', 'TRIGGER_CF_REFUND_API', 'SYSTEM', rf({ refundSpeed: 'INSTANT' })), 'FORBIDDEN_ROLE');
  });
  it('L432/L433 webhook outcomes and API error', () => {
    expectTo(run(R, 'REFUND_INITIATED', 'REFUND_STATUS_WEBHOOK', 'CASHFREE', rf({ webhookStatus: 'SUCCESS' })), 'REFUND_CONFIRMED');
    expectTo(run(R, 'REFUND_INITIATED', 'REFUND_STATUS_WEBHOOK', 'CASHFREE', rf({ webhookStatus: 'CANCELLED' })), 'REFUND_FAILED');
    expectTo(run(R, 'REFUND_INITIATED', 'API_ERROR', 'SYSTEM', rf()), 'REFUND_FAILED');
  });
  it('L434 manual fallback needs a Cashfree refund id or ARN, plus a reason', () => {
    expectTo(run(R, 'REFUND_DUE', 'MANUAL_DASHBOARD_FALLBACK', 'COUNTER', rf({ refundArn: 'RRN123', reason: 'API down' })), 'MANUAL_DASHBOARD_CONFIRMED');
    expectTo(run(R, 'REFUND_FAILED', 'MANUAL_DASHBOARD_FALLBACK', 'ADMIN', rf({ cfRefundId: 'cf_1', reason: 'API down' })), 'MANUAL_DASHBOARD_CONFIRMED');
    expectCode(run(R, 'REFUND_DUE', 'MANUAL_DASHBOARD_FALLBACK', 'COUNTER', rf({ reason: 'x' })), 'VALIDATION_ERROR');
    expectCode(run(R, 'REFUND_DUE', 'MANUAL_DASHBOARD_FALLBACK', 'COUNTER', rf({ refundArn: 'x' })), 'VALIDATION_ERROR');
  });
});

const nt = (o: Partial<NotificationCtx> = {}): NotificationCtx => ({ attempts: 0, nowMs: NOW, nextRetryAtMs: NOW, ...o });
const N = MACHINES.notification;

describe('SM7 notification outbox', () => {
  it('L448/L449 enqueue, dispatch outcomes: 2xx sent; 5xx/timeout retry; 4xx or 3rd failure terminal', () => {
    expectTo(run(N, null, 'ENQUEUE_NOTIFICATION', 'SYSTEM', nt()), 'PENDING');
    expectTo(run(N, 'PENDING', 'WA_DISPATCH', 'SCHEDULER', nt({ metaOutcome: '2XX' })), 'SENT_ACCEPTED');
    expectTo(run(N, 'PENDING', 'WA_DISPATCH', 'SCHEDULER', nt({ metaOutcome: '5XX' })), 'FAILED_RETRYABLE');
    expectTo(run(N, 'FAILED_RETRYABLE', 'WA_DISPATCH', 'SCHEDULER', nt({ metaOutcome: 'TIMEOUT', attempts: 2 })), 'FAILED_TERMINAL');
    expectTo(run(N, 'PENDING', 'WA_DISPATCH', 'SCHEDULER', nt({ metaOutcome: '4XX' })), 'FAILED_TERMINAL');
    expectCode(run(N, 'FAILED_RETRYABLE', 'WA_DISPATCH', 'SCHEDULER', nt({ metaOutcome: '2XX', nextRetryAtMs: NOW + 1 })), 'INVALID_STATE_TRANSITION');
    expectCode(run(N, 'FAILED_RETRYABLE', 'WA_DISPATCH', 'SCHEDULER', nt({ metaOutcome: '2XX', attempts: 3 })), 'INVALID_STATE_TRANSITION');
  });
  it('L450/L451 Meta status: delivered; failed → terminal, 131042 twice blocks billing, PIN message failure alerts the Counter', () => {
    expectTo(run(N, 'SENT_ACCEPTED', 'META_STATUS_WEBHOOK', 'META', nt({ metaStatus: 'delivered' })), 'DELIVERED');
    const f = expectTo(run(N, 'SENT_ACCEPTED', 'META_STATUS_WEBHOOK', 'META', nt({ metaStatus: 'failed', metaErrorCode: '131042', recent131042Count: 2, template: 'out_for_delivery_dispatch' })), 'FAILED_TERMINAL');
    expect(f.effects).toEqual(expect.arrayContaining([
      { kind: 'SET', field: 'WA_BILLING_BLOCKED', value: 'true' }, { kind: 'ALERT', target: 'COUNTER', what: 'OTP_DELIVERY_FAILED' },
    ]));
    const once = expectTo(run(N, 'SENT_ACCEPTED', 'META_STATUS_WEBHOOK', 'META', nt({ metaStatus: 'failed', metaErrorCode: '131042', recent131042Count: 1 })), 'FAILED_TERMINAL');
    expect(once.effects).not.toContainEqual(expect.objectContaining({ field: 'WA_BILLING_BLOCKED' }));
  });
});

const pj = (o: Partial<PrintJobCtx> = {}): PrintJobCtx => ({ jobType: 'KOT_SLIP', ageMs: 10_000, agentConnected: true, alerted: false, ...o });
const PJ = MACHINES.printJob;

describe('SM7 print jobs', () => {
  it('L452/L453 enqueue; push only while fresh (E23b: bill/KOT < 15 m, cancel slip < 30 m) and the agent is connected', () => {
    expectTo(run(PJ, null, 'ENQUEUE_PRINT_JOB', 'SYSTEM', pj()), 'PENDING');
    expectTo(run(PJ, 'PENDING', 'WSS_PUSH_TO_ST13', 'PRINT_HUB', pj({ ageMs: 15 * MIN - 1 })), 'CLAIMED');
    expectCode(run(PJ, 'PENDING', 'WSS_PUSH_TO_ST13', 'PRINT_HUB', pj({ ageMs: 15 * MIN })), 'INVALID_STATE_TRANSITION');
    expectTo(run(PJ, 'PENDING', 'WSS_PUSH_TO_ST13', 'PRINT_HUB', pj({ jobType: 'KOT_CANCEL_SLIP', ageMs: 29 * MIN })), 'CLAIMED');
    expectCode(run(PJ, 'PENDING', 'WSS_PUSH_TO_ST13', 'PRINT_HUB', pj({ agentConnected: false })), 'INVALID_STATE_TRANSITION');
  });
  it('L454 E25 skip (BD-07c: KOT_SLIP and KOT_REPRINT) from PENDING or FAILED', () => {
    expectTo(run(PJ, 'FAILED', 'CANCEL_PENDING_KOT_SKIP', 'SYSTEM', pj({ jobType: 'KOT_REPRINT' })), 'STALE_SKIPPED');
    expectCode(run(PJ, 'PENDING', 'CANCEL_PENDING_KOT_SKIP', 'SYSTEM', pj({ jobType: 'ORDER_BILL' })), 'INVALID_STATE_TRANSITION');
  });
  it('L455 E23b stale skip only for aged jobs', () => {
    expectTo(run(PJ, 'PENDING', 'STALE_PRINT_SKIP', 'PRINT_HUB', pj({ jobType: 'ORDER_BILL', ageMs: 15 * MIN })), 'STALE_SKIPPED');
    expectTo(run(PJ, 'PENDING', 'STALE_PRINT_SKIP', 'PRINT_HUB', pj({ jobType: 'KOT_CANCEL_SLIP', ageMs: 30 * MIN })), 'STALE_SKIPPED');
    expectCode(run(PJ, 'PENDING', 'STALE_PRINT_SKIP', 'PRINT_HUB', pj({ jobType: 'KOT_CANCEL_SLIP', ageMs: 29 * MIN })), 'INVALID_STATE_TRANSITION');
  });
  it('L456 E22b SLA alert: KOT slips older than 90 s, once; state unchanged', () => {
    const r = expectTo(run(PJ, 'CLAIMED', 'KOT_PRINT_SLA_ALERT', 'SCHEDULER', pj({ ageMs: 90_001 })), 'CLAIMED');
    expect(r.effects).toEqual(expect.arrayContaining([{ kind: 'SET', field: 'alerted_at', value: 'now()' }, { kind: 'ALERT', target: 'COUNTER', what: 'KOT_PRINT_ALERT' }]));
    expectCode(run(PJ, 'PENDING', 'KOT_PRINT_SLA_ALERT', 'SCHEDULER', pj({ ageMs: 90_000 })), 'INVALID_STATE_TRANSITION');
    expectCode(run(PJ, 'PENDING', 'KOT_PRINT_SLA_ALERT', 'SCHEDULER', pj({ ageMs: 90_001, alerted: true })), 'INVALID_STATE_TRANSITION');
    expectCode(run(PJ, 'PENDING', 'KOT_PRINT_SLA_ALERT', 'SCHEDULER', pj({ jobType: 'ORDER_BILL', ageMs: 999_999 })), 'INVALID_STATE_TRANSITION');
  });
  it('L457 ACK stamps kot_printed_at for KOT slips only; FAIL raises the badge and E26 fallback', () => {
    expect(expectTo(run(PJ, 'CLAIMED', 'PRINT_ACK', 'PRINT_AGENT', pj()), 'PRINTED').effects).toContainEqual({ kind: 'SET', field: 'orders.kot_printed_at', value: 'now()' });
    expect(expectTo(run(PJ, 'CLAIMED', 'PRINT_ACK', 'PRINT_AGENT', pj({ jobType: 'ORDER_BILL' })), 'PRINTED').effects)
      .not.toContainEqual(expect.objectContaining({ field: 'orders.kot_printed_at' }));
    expect(expectTo(run(PJ, 'CLAIMED', 'PRINT_FAIL', 'PRINT_AGENT', pj()), 'FAILED').effects).toContainEqual({ kind: 'ALERT', target: 'COUNTER', what: 'PRINTER_FAILED' });
  });
});

const st = (o: Partial<StoreCtx> = {}): StoreCtx => ({ nowMs: NOW, scheduleState: 'OPEN', ...o });
const STR = MACHINES.store;

describe('SM8 StoreAvailability config rows', () => {
  it('L467 weekly schedule: Admin only; valid, non-overlapping shifts per day', () => {
    const shifts = [{ dayOfWeek: 4, openTimeIst: '11:00', closeTimeIst: '15:00', lastOrderCutoffMin: 15 }, { dayOfWeek: 4, openTimeIst: '18:30', closeTimeIst: '01:00', lastOrderCutoffMin: 15 }];
    expectTo(run(STR, 'OPEN', 'SET_WEEKLY_SCHEDULE', 'ADMIN', st({ shifts })), 'OPEN');
    expectCode(run(STR, 'OPEN', 'SET_WEEKLY_SCHEDULE', 'COUNTER', st({ shifts })), 'FORBIDDEN_ROLE');
    expectCode(run(STR, 'OPEN', 'SET_WEEKLY_SCHEDULE', 'ADMIN', st({ shifts: [...shifts, { dayOfWeek: 4, openTimeIst: '14:00', closeTimeIst: '16:00', lastOrderCutoffMin: 15 }] })), 'VALIDATION_ERROR');
    expectCode(run(STR, 'OPEN', 'SET_WEEKLY_SCHEDULE', 'ADMIN', st({ shifts: [{ dayOfWeek: 4, openTimeIst: '11:00', closeTimeIst: '11:00', lastOrderCutoffMin: 0 }] })), 'VALIDATION_ERROR');
  });
  it('L468 date override needs a valid date and a reason', () => {
    expectTo(run(STR, 'OPEN', 'SET_DATE_OVERRIDE', 'ADMIN', st({ dateIst: '2026-12-25', reason: 'Christmas', scheduleState: 'CLOSED_HOLIDAY' })), 'CLOSED_HOLIDAY');
    expectCode(run(STR, 'OPEN', 'SET_DATE_OVERRIDE', 'ADMIN', st({ dateIst: '2026-02-30', reason: 'x' })), 'VALIDATION_ERROR');
  });
  it('L469 manual override: Counter or Admin, mode, reason, 0 < expires_at - now <= 12 h', () => {
    expectTo(run(STR, 'CLOSED_SCHEDULED', 'TRIGGER_MANUAL_OVERRIDE', 'COUNTER', st({ overrideMode: 'FORCE_OPEN', reason: 'late rush', expiresAtMs: NOW + 12 * 60 * MIN })), 'FORCE_OPEN');
    expectCode(run(STR, 'OPEN', 'TRIGGER_MANUAL_OVERRIDE', 'COUNTER', st({ overrideMode: 'FORCE_CLOSED', reason: 'x', expiresAtMs: NOW + 12 * 60 * MIN + 1 })), 'VALIDATION_ERROR');
    expectCode(run(STR, 'OPEN', 'TRIGGER_MANUAL_OVERRIDE', 'COUNTER', st({ overrideMode: 'FORCE_CLOSED', reason: 'x', expiresAtMs: NOW })), 'VALIDATION_ERROR');
    expectCode(run(STR, 'OPEN', 'TRIGGER_MANUAL_OVERRIDE', 'COUNTER', st({ overrideMode: 'FORCE_CLOSED', expiresAtMs: NOW + MIN })), 'VALIDATION_ERROR');
  });
  it('L470 cutoff: OPEN → CLOSING_SOON when the evaluator says so', () => {
    expectTo(run(STR, 'OPEN', 'CUTOFF_REACHED', 'CLOCK', st({ scheduleState: 'CLOSING_SOON' })), 'CLOSING_SOON');
    expectCode(run(STR, 'OPEN', 'CUTOFF_REACHED', 'CLOCK', st()), 'INVALID_STATE_TRANSITION');
  });
  it('L471 override expiry (clock, at expires_at) or explicit clear (staff) reverts to the schedule', () => {
    expectTo(run(STR, 'FORCE_CLOSED', 'OVERRIDE_EXPIRED', 'CLOCK', st({ expiresAtMs: NOW, scheduleState: 'CLOSED_HOLIDAY' })), 'CLOSED_HOLIDAY');
    expectCode(run(STR, 'FORCE_CLOSED', 'OVERRIDE_EXPIRED', 'CLOCK', st({ expiresAtMs: NOW + 1 })), 'INVALID_STATE_TRANSITION');
    expectTo(run(STR, 'FORCE_OPEN', 'CLEAR_OVERRIDE', 'ADMIN', st({ scheduleState: 'OPEN' })), 'OPEN');
    expectCode(run(STR, 'OPEN', 'CLEAR_OVERRIDE', 'ADMIN', st()), 'INVALID_STATE_TRANSITION');
  });
});
