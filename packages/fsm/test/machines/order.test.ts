// SM3 Order (C1:L279-L297); BD-02 (COD money taken, then delivery fails), BD-04 (post-close clock),
// BD-07c (E25 on every KOT job), Invariant 8/9, D-10.
import { describe, it, expect } from 'vitest';
import { MACHINES, planKotCancel, type OrderCtx } from '../../src/machines/index.js';
import { run, expectTo, expectCode, MIN } from './support.js';

const NOW = Date.parse('2026-12-10T13:00:00+05:30');
const od = (o: Partial<OrderCtx> = {}): OrderCtx => ({
  kitchenModeLive: 'PRINTER_KOT', kitchenModeSnapshot: 'PRINTER_KOT', paymentMode: 'PREPAID', nowMs: NOW, createdAtMs: NOW - MIN,
  stateEnteredAtMs: NOW - MIN, store: 'OPEN', stockValid: true, storeClosedSinceMs: null, kotJobs: [], ...o,
});
const O = MACHINES.order;

describe('SM3 Order', () => {
  it('L279/L280 creation: clean vs exception by BD-04 classification', () => {
    expectTo(run(O, null, 'CREATE_ORDER_CLEAN', 'SYSTEM', od()), 'ORDER_PLACED');
    expectCode(run(O, null, 'CREATE_ORDER_CLEAN', 'SYSTEM', od({ stockValid: false })), 'INVALID_STATE_TRANSITION');
    expectTo(run(O, null, 'CREATE_ORDER_EXCEPTION', 'SYSTEM', od({ store: 'CLOSED_SCHEDULED' })), 'EXCEPTION_REVIEW');
    expectCode(run(O, null, 'CREATE_ORDER_EXCEPTION', 'SYSTEM', od()), 'INVALID_STATE_TRANSITION');
    const cod = expectTo(run(O, null, 'CREATE_ORDER_CLEAN', 'SYSTEM', od({ paymentMode: 'COD' })), 'ORDER_PLACED');
    expect(cod.effects).toContainEqual({ kind: 'ENQUEUE_WA', message: 'WA1B' });
  });

  it('L281/L283 accept and approve freeze the LIVE kitchen mode: PRINTER_KOT → KOT_PREPARING + KOT_SLIP; KDS → KOT_SENT', () => {
    const p = expectTo(run(O, 'ORDER_PLACED', 'COUNTER_ACCEPT', 'COUNTER', od({ kitchenModeSnapshot: null })), 'KOT_PREPARING');
    expect(p.effects).toEqual(expect.arrayContaining([
      { kind: 'SET', field: 'kitchen_mode_snapshot', value: 'PRINTER_KOT' },
      { kind: 'ENQUEUE_PRINT', printerRole: 'KITCHEN_KOT', jobType: 'KOT_SLIP' },
    ]));
    const k = expectTo(run(O, 'ORDER_PLACED', 'COUNTER_ACCEPT', 'COUNTER', od({ kitchenModeLive: 'KDS', kitchenModeSnapshot: null })), 'KOT_SENT');
    expect(k.effects).not.toContainEqual(expect.objectContaining({ kind: 'ENQUEUE_PRINT' }));
    expectTo(run(O, 'EXCEPTION_REVIEW', 'COUNTER_APPROVE_EXCEPTION', 'ADMIN', od({ note: 'stock ok', kitchenModeLive: 'KDS' })), 'KOT_SENT');
    expectCode(run(O, 'EXCEPTION_REVIEW', 'COUNTER_APPROVE_EXCEPTION', 'COUNTER', od()), 'VALIDATION_ERROR');
    expectTo(run(O, 'ORDER_PLACED', 'COUNTER_ACCEPT', 'ADMIN', od()), 'KOT_PREPARING'); // BD-154: the Admin may take the Counter's step
    expectCode(run(O, 'ORDER_PLACED', 'COUNTER_ACCEPT', 'KOT', od()), 'FORBIDDEN_ROLE');
  });

  it('L282 + BD-04 reject exception (staff + reason) or post-close timeout 90 m after the store CLOSED; refund always', () => {
    const r = expectTo(run(O, 'EXCEPTION_REVIEW', 'COUNTER_REJECT_EXCEPTION', 'COUNTER', od({ reason: 'no stock' })), 'COUNTER_REJECTED');
    expect(r.effects).toEqual(expect.arrayContaining([{ kind: 'REFUND_DUE', reason: 'COUNTER_REJECTED' }, { kind: 'ENQUEUE_WA', message: 'WA2_REFUND' }]));
    expectCode(run(O, 'EXCEPTION_REVIEW', 'COUNTER_REJECT_EXCEPTION', 'COUNTER', od()), 'VALIDATION_ERROR');
    const closedAt = NOW - 90 * MIN;
    expectTo(run(O, 'EXCEPTION_REVIEW', 'POST_CLOSE_EXCEPTION_TIMEOUT', 'SCHEDULER', od({ store: 'CLOSED_SCHEDULED', storeClosedSinceMs: closedAt })), 'COUNTER_REJECTED');
    expectCode(run(O, 'EXCEPTION_REVIEW', 'POST_CLOSE_EXCEPTION_TIMEOUT', 'SCHEDULER', od({ store: 'CLOSED_SCHEDULED', storeClosedSinceMs: closedAt + 1 })), 'INVALID_STATE_TRANSITION');
    expectCode(run(O, 'EXCEPTION_REVIEW', 'POST_CLOSE_EXCEPTION_TIMEOUT', 'SCHEDULER', od({ store: 'CLOSING_SOON', storeClosedSinceMs: closedAt })), 'INVALID_STATE_TRANSITION');
  });

  it('L284 COUNTER_REJECT (reason) and E1 COD_QUEUE_TIMEOUT at 10 m; Prepaid never auto-rejects (D-10)', () => {
    expectTo(run(O, 'ORDER_PLACED', 'COUNTER_REJECT', 'COUNTER', od({ reason: 'closed' })), 'COUNTER_REJECTED');
    expectCode(run(O, 'ORDER_PLACED', 'COUNTER_REJECT', 'COUNTER', od()), 'VALIDATION_ERROR');
    const cod = od({ paymentMode: 'COD', createdAtMs: NOW - 10 * MIN });
    const r = expectTo(run(O, 'ORDER_PLACED', 'COD_QUEUE_TIMEOUT', 'SCHEDULER', cod), 'COUNTER_REJECTED');
    expect(r.effects).not.toContainEqual(expect.objectContaining({ kind: 'REFUND_DUE' }));
    expectCode(run(O, 'ORDER_PLACED', 'COD_QUEUE_TIMEOUT', 'SCHEDULER', { ...cod, createdAtMs: NOW - 10 * MIN + 1 }), 'INVALID_STATE_TRANSITION');
    expectCode(run(O, 'ORDER_PLACED', 'COD_QUEUE_TIMEOUT', 'SCHEDULER', od({ createdAtMs: NOW - 60 * MIN })), 'INVALID_STATE_TRANSITION');
  });

  it('L285-L291 KDS kitchen rows work on KDS orders and are INVALID_STATE_TRANSITION on PRINTER_KOT orders (C1:L297)', () => {
    const kds = od({ kitchenModeSnapshot: 'KDS', reason: 'gas out' });
    expectTo(run(O, 'KOT_SENT', 'KOT_ACCEPT', 'KOT', kds), 'KOT_ACCEPTED');
    expectTo(run(O, 'KOT_SENT', 'KOT_REQUEST_REJECT', 'KOT', kds), 'KOT_REJECT_REQUESTED');
    expectTo(run(O, 'KOT_SENT', 'KOT_ACCEPT_TIMEOUT', 'SCHEDULER', { ...kds, stateEnteredAtMs: NOW - 5 * MIN }), 'KOT_REJECT_REQUESTED');
    expectCode(run(O, 'KOT_SENT', 'KOT_ACCEPT_TIMEOUT', 'SCHEDULER', kds), 'INVALID_STATE_TRANSITION');
    expectTo(run(O, 'KOT_REJECT_REQUESTED', 'COUNTER_VERIFY_REJECT', 'COUNTER', kds), 'COUNTER_REJECTED');
    expectTo(run(O, 'KOT_REJECT_REQUESTED', 'COUNTER_RESEND_KOT', 'COUNTER', kds), 'KOT_SENT');
    expectTo(run(O, 'KOT_ACCEPTED', 'START_COOKING', 'KOT', kds), 'KOT_PREPARING');
    expectTo(run(O, 'KOT_ACCEPTED', 'FLAG_KITCHEN_EMERGENCY', 'KOT', kds), 'KOT_ACCEPTED');
    expectTo(run(O, 'KOT_PREPARING', 'FLAG_KITCHEN_EMERGENCY', 'KOT', kds), 'KOT_PREPARING');
    expectTo(run(O, 'KOT_PREPARING', 'MARK_PACKED', 'KOT', kds), 'KOT_PACKED');
    const pk = od({ reason: 'x' });
    for (const [f, e] of [['KOT_SENT', 'KOT_ACCEPT'], ['KOT_ACCEPTED', 'START_COOKING'], ['KOT_PREPARING', 'MARK_PACKED'], ['KOT_PREPARING', 'FLAG_KITCHEN_EMERGENCY']] as const) {
      expectCode(run(O, f, e, 'KOT', pk), 'INVALID_STATE_TRANSITION');
    }
  });

  it('E15 / Invariant 8: the kitchen has no terminal cancel', () => {
    expectCode(run(O, 'KOT_PREPARING', 'COUNTER_CANCEL_OVERRIDE', 'KOT', od({ reason: 'x', verbalKitchenStopConfirmed: true })), 'FORBIDDEN_ROLE');
  });

  it('L292 + BD-07c cancel: PRINTER_KOT needs verbal stop; unprinted KOT jobs skipped; one cancel slip if any reached a printer', () => {
    expectCode(run(O, 'KOT_PREPARING', 'COUNTER_CANCEL_OVERRIDE', 'COUNTER', od({ reason: 'customer called' })), 'VERBAL_KITCHEN_STOP_REQUIRED');
    expectCode(run(O, 'KOT_PREPARING', 'COUNTER_CANCEL_OVERRIDE', 'COUNTER', od({ verbalKitchenStopConfirmed: true })), 'VALIDATION_ERROR');
    const jobs = [
      { id: 'j1', jobType: 'KOT_SLIP', printerRole: 'KITCHEN_KOT', status: 'PRINTED' },
      { id: 'j2', jobType: 'KOT_REPRINT', printerRole: 'COUNTER_BILL', status: 'PENDING' },
      { id: 'j3', jobType: 'KOT_REPRINT', printerRole: 'KITCHEN_KOT', status: 'FAILED' },
      { id: 'j4', jobType: 'ORDER_BILL', printerRole: 'COUNTER_BILL', status: 'PENDING' },
    ] as const;
    const r = expectTo(run(O, 'KOT_PREPARING', 'COUNTER_CANCEL_OVERRIDE', 'ADMIN', od({ reason: 'x', verbalKitchenStopConfirmed: true, kotJobs: [...jobs] })), 'CANCELLED_BY_COUNTER');
    expect(r.effects).toEqual(expect.arrayContaining([
      { kind: 'SET', field: 'cancel_verbal_confirmed_at', value: 'now()' },
      { kind: 'SKIP_PRINT_JOBS', jobIds: ['j2', 'j3'] },
      { kind: 'ENQUEUE_PRINT', printerRole: 'KITCHEN_KOT', jobType: 'KOT_CANCEL_SLIP' },
      { kind: 'REFUND_DUE', reason: 'CANCELLED_BY_COUNTER' },
    ]));
    const kds = expectTo(run(O, 'KOT_PACKED', 'COUNTER_CANCEL_OVERRIDE', 'COUNTER', od({ kitchenModeSnapshot: 'KDS', paymentMode: 'COD', reason: 'x' })), 'CANCELLED_BY_COUNTER');
    expect(kds.effects).toContainEqual({ kind: 'ALERT', target: 'KDS', what: 'CANCEL_ACK_REQUIRED' });
    expect(kds.effects).not.toContainEqual(expect.objectContaining({ kind: 'REFUND_DUE' }));
  });

  it('planKotCancel (E25, BD-07c): nothing reached a printer → skip all, no slip', () => {
    expect(planKotCancel([{ id: 'a', jobType: 'KOT_SLIP', printerRole: 'KITCHEN_KOT', status: 'PENDING' }])).toEqual({ skipJobIds: ['a'], enqueueCancelSlip: false });
    expect(planKotCancel([{ id: 'a', jobType: 'KOT_SLIP', printerRole: 'KITCHEN_KOT', status: 'CLAIMED' }])).toEqual({ skipJobIds: [], enqueueCancelSlip: true });
    expect(planKotCancel([{ id: 'a', jobType: 'KOT_SLIP', printerRole: 'KITCHEN_KOT', status: 'STALE_SKIPPED' }])).toEqual({ skipJobIds: [], enqueueCancelSlip: false });
    expect(planKotCancel([])).toEqual({ skipJobIds: [], enqueueCancelSlip: false });
  });

  it('L293 dispatch: KOT_PREPARING (PRINTER_KOT) or KOT_PACKED (KDS) only; rider on duty (or forced) with < 5 bags', () => {
    const rider = { active: true, onDuty: true, activeBags: 4 };
    const r = expectTo(run(O, 'KOT_PREPARING', 'ASSIGN_RIDER_DISPATCH', 'COUNTER', od({ paymentMode: 'COD', rider })), 'DISPATCHED');
    expect(r.effects).toEqual(expect.arrayContaining([
      { kind: 'CREATE', machine: 'assignment', state: 'ASSIGNED' },
      { kind: 'CREATE', machine: 'cod', state: 'UNCOLLECTED' },
      { kind: 'ENQUEUE_PRINT', printerRole: 'COUNTER_BILL', jobType: 'ORDER_BILL' },
      { kind: 'ENQUEUE_WA', message: 'WA3' },
      { kind: 'ENQUEUE_WA', message: 'BOY_WA' },
    ]));
    expectTo(run(O, 'KOT_PACKED', 'ASSIGN_RIDER_DISPATCH', 'COUNTER', od({ kitchenModeSnapshot: 'KDS', rider })), 'DISPATCHED');
    expectCode(run(O, 'KOT_PREPARING', 'ASSIGN_RIDER_DISPATCH', 'COUNTER', od({ kitchenModeSnapshot: 'KDS', rider })), 'INVALID_STATE_TRANSITION');
    expectCode(run(O, 'KOT_PREPARING', 'ASSIGN_RIDER_DISPATCH', 'COUNTER', od({ rider: { ...rider, onDuty: false } })), 'RIDER_OFF_DUTY');
    expectTo(run(O, 'KOT_PREPARING', 'ASSIGN_RIDER_DISPATCH', 'COUNTER', od({ rider: { ...rider, onDuty: false }, forceMarkOnDuty: true })), 'DISPATCHED');
    expectCode(run(O, 'KOT_PREPARING', 'ASSIGN_RIDER_DISPATCH', 'COUNTER', od({ rider: { ...rider, activeBags: 5 } })), 'RIDER_BAG_CAP_REACHED');
    expectCode(run(O, 'KOT_PREPARING', 'ASSIGN_RIDER_DISPATCH', 'COUNTER', od()), 'VALIDATION_ERROR');
  });

  it('L294 ASSIGNMENT_COMPLETED only after the assignment completed', () => {
    const r = expectTo(run(O, 'DISPATCHED', 'ASSIGNMENT_COMPLETED', 'SYSTEM', od({ assignmentStatus: 'COMPLETED_OVERRIDE' })), 'DELIVERED');
    expect(r.effects).toEqual(expect.arrayContaining([
      { kind: 'SET', field: 'delivered_at', value: 'now()' },
      { kind: 'SET', field: 'customers.delivered_orders_count', value: 'increment' },
      { kind: 'ENQUEUE_WA', message: 'WA4' },
    ]));
    expectCode(run(O, 'DISPATCHED', 'ASSIGNMENT_COMPLETED', 'SYSTEM', od({ assignmentStatus: 'AWAITING_OTP' })), 'INVALID_STATE_TRANSITION');
  });

  it('L295 + Invariant 9 + BD-02 delivery failure: fault-gated refunds; collected COD cash is confirmed returned or DISPUTED', () => {
    const base = od({ assignmentStatus: 'FAILURE_REQUESTED', phoneVerified: true, foodReturnChecked: true, failureFaultClass: 'RESTAURANT_OR_RIDER_FAULT' });
    const pre = expectTo(run(O, 'DISPATCHED', 'COUNTER_CONFIRM_DELIVERY_FAILED', 'COUNTER', base), 'DELIVERY_FAILED');
    expect(pre.effects).toEqual(expect.arrayContaining([
      { kind: 'SET_REFUND_ELIGIBILITY', value: 'AUTO_DUE' },
      { kind: 'REFUND_DUE', reason: 'DELIVERY_FAILED_RESTAURANT_OR_RIDER_FAULT' },
      { kind: 'ENQUEUE_WA', message: 'WA2_REFUND' },
      { kind: 'CASCADE', machine: 'assignment', event: 'COUNTER_CONFIRM_FAILURE' },
    ]));
    const cust = expectTo(run(O, 'DISPATCHED', 'COUNTER_CONFIRM_DELIVERY_FAILED', 'COUNTER', { ...base, failureFaultClass: 'CUSTOMER_FAULT' }), 'DELIVERY_FAILED');
    expect(cust.effects).toEqual(expect.arrayContaining([{ kind: 'SET_REFUND_ELIGIBILITY', value: 'ADMIN_DISCRETION' }, { kind: 'ENQUEUE_WA', message: 'WA2_NEUTRAL' }]));
    expect(cust.effects).not.toContainEqual(expect.objectContaining({ kind: 'REFUND_DUE' }));
    // BD-02: a captured doorstep UPI payment is fault-gated exactly like Prepaid.
    const upi = expectTo(run(O, 'DISPATCHED', 'COUNTER_CONFIRM_DELIVERY_FAILED', 'COUNTER', { ...base, paymentMode: 'COD', codStatus: 'SETTLED_VIA_PG' }), 'DELIVERY_FAILED');
    expect(upi.effects).toContainEqual({ kind: 'REFUND_DUE', reason: 'DELIVERY_FAILED_RESTAURANT_OR_RIDER_FAULT' });
    // BD-02: collected cash → the answer is mandatory; returned voids the settlement, kept is an Admin dispute.
    const cash = { ...base, paymentMode: 'COD' as const, codStatus: 'CASH_COLLECTED' as const };
    expectCode(run(O, 'DISPATCHED', 'COUNTER_CONFIRM_DELIVERY_FAILED', 'COUNTER', cash), 'VALIDATION_ERROR');
    expect(expectTo(run(O, 'DISPATCHED', 'COUNTER_CONFIRM_DELIVERY_FAILED', 'COUNTER', { ...cash, cashReturnedToCustomer: true }), 'DELIVERY_FAILED').effects)
      .toContainEqual({ kind: 'CASCADE', machine: 'cod', event: 'ORDER_DELIVERY_FAILED' });
    const kept = expectTo(run(O, 'DISPATCHED', 'COUNTER_CONFIRM_DELIVERY_FAILED', 'COUNTER', { ...cash, cashReturnedToCustomer: false }), 'DELIVERY_FAILED');
    expect(kept.effects).toEqual(expect.arrayContaining([
      { kind: 'CASH_LEDGER', status: 'DISPUTED', note: 'CASH_NOT_RETURNED_AFTER_FAILED_DELIVERY' },
      { kind: 'ALERT', target: 'ADMIN', what: 'COD_CASH_DISPUTE' },
    ]));
    expect(kept.effects).not.toContainEqual(expect.objectContaining({ kind: 'REFUND_DUE' }));
    expect(expectTo(run(O, 'DISPATCHED', 'COUNTER_CONFIRM_DELIVERY_FAILED', 'COUNTER', { ...base, paymentMode: 'COD', codStatus: 'UPI_QR_PENDING' }), 'DELIVERY_FAILED').effects)
      .toContainEqual({ kind: 'CASCADE', machine: 'cod', event: 'ORDER_DELIVERY_FAILED' });
    for (const bad of [{ phoneVerified: false }, { foodReturnChecked: false }, { failureFaultClass: undefined }]) {
      expectCode(run(O, 'DISPATCHED', 'COUNTER_CONFIRM_DELIVERY_FAILED', 'COUNTER', { ...base, ...bad }), 'VALIDATION_ERROR');
    }
    expectCode(run(O, 'DISPATCHED', 'COUNTER_CONFIRM_DELIVERY_FAILED', 'COUNTER', { ...base, assignmentStatus: 'AWAITING_OTP' }), 'INVALID_STATE_TRANSITION');
  });
});
