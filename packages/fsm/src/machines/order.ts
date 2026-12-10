// SM3 Order (C1:L237-L297) + BD-02 (COD money taken, then delivery fails), BD-04 (post-close clock),
// BD-07c (E25 on every KOT job). KDS-only rows are discriminated by the frozen kitchen_mode_snapshot, so on a
// PRINTER_KOT order they resolve to INVALID_STATE_TRANSITION (C1:L297).
import {
  ORDER_STATUSES, type AssignmentStatus, type CodSettlementStatus, type FailureFaultClass, type KitchenMode, type OrderStatus, type PaymentMode,
} from '@bvr/contracts/types';
import type { StoreEffectiveState } from '../pure/storeAvailability.js';
import { planKotCancel, type KotJobView } from './e25.js';
import { exceptionReasons } from './orderCreation.js';
import { OK, fail, type Effect, type GuardResult, type MachineDef, type TransitionDef } from './types.js';

export interface OrderCtx {
  /** store_settings['kitchen_mode'] now (read on accept/approve). */
  kitchenModeLive: KitchenMode;
  kitchenModeSnapshot: KitchenMode | null;
  paymentMode: PaymentMode;
  nowMs: number;
  createdAtMs: number;
  /** When the order entered its current status (KOT 5 m accept timer). */
  stateEnteredAtMs: number;
  store: StoreEffectiveState;
  /** When the store last became closed (BD-04 90 m clock); null while open. */
  storeClosedSinceMs: number | null;
  stockValid: boolean;
  reason?: string;
  note?: string;
  verbalKitchenStopConfirmed?: boolean;
  rider?: { active: boolean; onDuty: boolean; activeBags: number };
  forceMarkOnDuty?: boolean;
  assignmentStatus?: AssignmentStatus;
  failureFaultClass?: FailureFaultClass;
  phoneVerified?: boolean;
  foodReturnChecked?: boolean;
  codStatus?: CodSettlementStatus | null;
  /** BD-02: the Counter's answer when COD cash was already collected. */
  cashReturnedToCustomer?: boolean;
  kotJobs: readonly KotJobView[];
}

type S = OrderStatus;
type T = TransitionDef<S, OrderCtx>;

const MIN = 60_000;
const POST_CLOSE_TIMEOUT_MS = 90 * MIN;
const COD_QUEUE_TIMEOUT_MS = 10 * MIN;
const KOT_ACCEPT_TIMEOUT_MS = 5 * MIN;
export const RIDER_BAG_CAP = 5;
const CLOSED: readonly StoreEffectiveState[] = ['CLOSED_SCHEDULED', 'CLOSED_HOLIDAY', 'FORCE_CLOSED'];
const SETTLED_VIA_PG: readonly CodSettlementStatus[] = ['UPI_CONFIRMED', 'SETTLED_VIA_PG'];

const filled = (s: string | undefined) => typeof s === 'string' && s.trim().length > 0;
const needReason = (c: OrderCtx): GuardResult => (filled(c.reason) ? OK : fail('VALIDATION_ERROR', 'REASON_REQUIRED'));
const isKds = (c: OrderCtx) => c.kitchenModeSnapshot === 'KDS';

/** Prepaid money goes back; COD had nothing taken. Both get WA #2 (C1:L282/L284/L287/L292). */
const rejectEffects = (c: OrderCtx, reason: 'COUNTER_REJECTED' | 'CANCELLED_BY_COUNTER'): Effect[] =>
  c.paymentMode === 'PREPAID'
    ? [{ kind: 'REFUND_DUE', reason }, { kind: 'ENQUEUE_WA', message: 'WA2_REFUND' }]
    : [{ kind: 'ENQUEUE_WA', message: 'WA2_NEUTRAL' }];

/** C1:L281/L283: freeze the live kitchen mode; PRINTER_KOT prints a KOT slip, KDS pushes a card. */
const acceptTo = (c: OrderCtx): S => (c.kitchenModeLive === 'PRINTER_KOT' ? 'KOT_PREPARING' : 'KOT_SENT');
const acceptEffects = (c: OrderCtx): Effect[] => [
  { kind: 'SET', field: 'kitchen_mode_snapshot', value: c.kitchenModeLive },
  c.kitchenModeLive === 'PRINTER_KOT'
    ? { kind: 'ENQUEUE_PRINT', printerRole: 'KITCHEN_KOT', jobType: 'KOT_SLIP' }
    : { kind: 'ALERT', target: 'KDS', what: 'NEW_KOT' },
];

const kds = (row: Omit<T, 'when'>): T => ({ ...row, when: isKds });

function dispatchGuard(c: OrderCtx): GuardResult {
  const r = c.rider;
  if (!r || !r.active) return fail('VALIDATION_ERROR', 'ACTIVE_RIDER_REQUIRED');
  if (!r.onDuty && c.forceMarkOnDuty !== true) return fail('RIDER_OFF_DUTY');
  if (r.activeBags >= RIDER_BAG_CAP) return fail('RIDER_BAG_CAP_REACHED');
  return OK;
}
const dispatchEffects = (c: OrderCtx): Effect[] => [
  ...(c.forceMarkOnDuty === true && c.rider && !c.rider.onDuty ? [{ kind: 'SET', field: 'staff_users.on_duty', value: 'true' } as const] : []),
  { kind: 'CREATE', machine: 'assignment', state: 'ASSIGNED' },
  ...(c.paymentMode === 'COD' ? [{ kind: 'CREATE', machine: 'cod', state: 'UNCOLLECTED' } as const] : []),
  { kind: 'ENQUEUE_PRINT', printerRole: 'COUNTER_BILL', jobType: 'ORDER_BILL' },
  { kind: 'ENQUEUE_WA', message: 'WA3' },
  { kind: 'ENQUEUE_WA', message: 'BOY_WA' },
];

function deliveryFailedGuard(c: OrderCtx): GuardResult {
  if (c.assignmentStatus !== 'FAILURE_REQUESTED') return fail('INVALID_STATE_TRANSITION', 'ASSIGNMENT_NOT_FAILURE_REQUESTED');
  if (c.phoneVerified !== true || c.foodReturnChecked !== true) return fail('VALIDATION_ERROR', 'PHONE_VERIFY_AND_FOOD_RETURN_REQUIRED');
  if (c.failureFaultClass !== 'RESTAURANT_OR_RIDER_FAULT' && c.failureFaultClass !== 'CUSTOMER_FAULT') return fail('VALIDATION_ERROR', 'FAULT_CLASS_REQUIRED');
  if (c.paymentMode === 'COD') {
    const s = c.codStatus;
    if (s === 'CASH_COLLECTED') return typeof c.cashReturnedToCustomer === 'boolean' ? OK : fail('VALIDATION_ERROR', 'CASH_RETURNED_ANSWER_REQUIRED');
    if (s !== 'UNCOLLECTED' && s !== 'UPI_QR_PENDING' && !(s && SETTLED_VIA_PG.includes(s))) return fail('INVALID_STATE_TRANSITION', `COD_${String(s)}`);
  }
  return OK;
}
function deliveryFailedEffects(c: OrderCtx): Effect[] {
  const out: Effect[] = [
    { kind: 'SET', field: 'failure_fault_class', value: c.failureFaultClass ?? '' },
    { kind: 'CASCADE', machine: 'assignment', event: 'COUNTER_CONFIRM_FAILURE' },
  ];
  const s = c.codStatus ?? null;
  // Prepaid, or COD paid by doorstep UPI (BD-02): money was taken through Cashfree → fault-gated refund (Invariant 9).
  if (c.paymentMode === 'PREPAID' || (s !== null && SETTLED_VIA_PG.includes(s))) {
    if (c.failureFaultClass === 'RESTAURANT_OR_RIDER_FAULT') {
      out.push({ kind: 'SET_REFUND_ELIGIBILITY', value: 'AUTO_DUE' }, { kind: 'REFUND_DUE', reason: 'DELIVERY_FAILED_RESTAURANT_OR_RIDER_FAULT' }, { kind: 'ENQUEUE_WA', message: 'WA2_REFUND' });
    } else {
      out.push({ kind: 'SET_REFUND_ELIGIBILITY', value: 'ADMIN_DISCRETION' }, { kind: 'ENQUEUE_WA', message: 'WA2_NEUTRAL' });
    }
    return out;
  }
  // COD cash collected (BD-02): returned → void the settlement; kept → the rider owes it, Admin dispute.
  if (s === 'CASH_COLLECTED' && c.cashReturnedToCustomer === false) {
    out.push({ kind: 'CASH_LEDGER', status: 'DISPUTED', note: 'CASH_NOT_RETURNED_AFTER_FAILED_DELIVERY' }, { kind: 'ALERT', target: 'ADMIN', what: 'COD_CASH_DISPUTE' });
    return out;
  }
  out.push({ kind: 'CASCADE', machine: 'cod', event: 'ORDER_DELIVERY_FAILED' });
  return out;
}

const KITCHEN_OPEN: S[] = ['KOT_SENT', 'KOT_ACCEPTED', 'KOT_PREPARING', 'KOT_PACKED'];

const rows: T[] = [
  { id: 'order.CREATE_ORDER_CLEAN', ref: 'C1:L279', from: 'CREATE', event: 'CREATE_ORDER_CLEAN', actors: ['SYSTEM'], toStates: ['ORDER_PLACED'],
    guard: (c) => (exceptionReasons(c).length === 0 ? OK : fail('INVALID_STATE_TRANSITION', 'HAS_EXCEPTION_REASONS')),
    effects: (c) => [
      { kind: 'SET', field: 'display_code', value: 'next' },
      { kind: 'ENQUEUE_WA', message: c.paymentMode === 'PREPAID' ? 'WA1A' : 'WA1B' },
      { kind: 'ALERT', target: 'COUNTER', what: 'NEW_ORDER' },
    ] },
  { id: 'order.CREATE_ORDER_EXCEPTION', ref: 'C1:L280', from: 'CREATE', event: 'CREATE_ORDER_EXCEPTION', actors: ['SYSTEM'], toStates: ['EXCEPTION_REVIEW'],
    guard: (c) => (c.paymentMode !== 'PREPAID' ? fail('INVALID_STATE_TRANSITION', 'COD_NEVER_EXCEPTION')
      : exceptionReasons(c).length > 0 ? OK : fail('INVALID_STATE_TRANSITION', 'NO_EXCEPTION_REASONS')),
    effects: (c) => [
      { kind: 'SET', field: 'display_code', value: 'next' },
      { kind: 'SET', field: 'exception_reasons', value: exceptionReasons(c).join(',') },
      { kind: 'ENQUEUE_WA', message: 'WA1A' },
      { kind: 'ALERT', target: 'COUNTER_ADMIN', what: 'EXCEPTION_REVIEW' },
    ] },
  { id: 'order.COUNTER_APPROVE_EXCEPTION', ref: 'C1:L281', from: ['EXCEPTION_REVIEW'], event: 'COUNTER_APPROVE_EXCEPTION', actors: ['COUNTER', 'ADMIN'],
    toStates: ['KOT_PREPARING', 'KOT_SENT'], to: acceptTo,
    guard: (c) => (filled(c.note) ? OK : fail('VALIDATION_ERROR', 'NOTE_REQUIRED')), effects: acceptEffects },
  { id: 'order.COUNTER_REJECT_EXCEPTION', ref: 'C1:L282', from: ['EXCEPTION_REVIEW'], event: 'COUNTER_REJECT_EXCEPTION', actors: ['COUNTER', 'ADMIN'],
    toStates: ['COUNTER_REJECTED'], guard: needReason, effects: (c) => rejectEffects(c, 'COUNTER_REJECTED') },
  // BD-04: the 90 m clock runs from the store's close time while it stays closed, not from order age.
  { id: 'order.POST_CLOSE_EXCEPTION_TIMEOUT', ref: 'C1:L282', from: ['EXCEPTION_REVIEW'], event: 'POST_CLOSE_EXCEPTION_TIMEOUT', actors: ['SCHEDULER'],
    toStates: ['COUNTER_REJECTED'],
    guard: (c) => (CLOSED.includes(c.store) && c.storeClosedSinceMs !== null && c.nowMs - c.storeClosedSinceMs >= POST_CLOSE_TIMEOUT_MS
      ? OK : fail('INVALID_STATE_TRANSITION', 'POST_CLOSE_TIMER_NOT_DUE')),
    effects: (c) => rejectEffects(c, 'COUNTER_REJECTED') },
  { id: 'order.COUNTER_ACCEPT', ref: 'C1:L283', from: ['ORDER_PLACED'], event: 'COUNTER_ACCEPT', actors: ['COUNTER'],
    toStates: ['KOT_PREPARING', 'KOT_SENT'], to: acceptTo, guard: () => OK, effects: acceptEffects },
  { id: 'order.COUNTER_REJECT', ref: 'C1:L284', from: ['ORDER_PLACED'], event: 'COUNTER_REJECT', actors: ['COUNTER'], toStates: ['COUNTER_REJECTED'],
    guard: needReason, effects: (c) => rejectEffects(c, 'COUNTER_REJECTED') },
  { id: 'order.COD_QUEUE_TIMEOUT', ref: 'C1:L284', from: ['ORDER_PLACED'], event: 'COD_QUEUE_TIMEOUT', actors: ['SCHEDULER'], toStates: ['COUNTER_REJECTED'],
    // D-10: Prepaid never auto-rejects.
    guard: (c) => (c.paymentMode === 'COD' && c.nowMs - c.createdAtMs >= COD_QUEUE_TIMEOUT_MS ? OK : fail('INVALID_STATE_TRANSITION', 'COD_QUEUE_TIMER_NOT_DUE')),
    effects: (c) => rejectEffects(c, 'COUNTER_REJECTED') },
  kds({ id: 'order.KOT_ACCEPT', ref: 'C1:L285', from: ['KOT_SENT'], event: 'KOT_ACCEPT', actors: ['KOT'], toStates: ['KOT_ACCEPTED'], guard: () => OK, effects: () => [] }),
  kds({ id: 'order.KOT_REQUEST_REJECT', ref: 'C1:L286', from: ['KOT_SENT'], event: 'KOT_REQUEST_REJECT', actors: ['KOT'], toStates: ['KOT_REJECT_REQUESTED'],
    guard: needReason, effects: () => [{ kind: 'ALERT', target: 'COUNTER', what: 'KOT_REJECT_REQUESTED' }] }),
  kds({ id: 'order.KOT_ACCEPT_TIMEOUT', ref: 'C1:L286', from: ['KOT_SENT'], event: 'KOT_ACCEPT_TIMEOUT', actors: ['SCHEDULER'], toStates: ['KOT_REJECT_REQUESTED'],
    guard: (c) => (c.nowMs - c.stateEnteredAtMs >= KOT_ACCEPT_TIMEOUT_MS ? OK : fail('INVALID_STATE_TRANSITION', 'KOT_TIMER_NOT_DUE')),
    effects: () => [{ kind: 'ALERT', target: 'COUNTER', what: 'KOT_REJECT_REQUESTED' }] }),
  kds({ id: 'order.COUNTER_VERIFY_REJECT', ref: 'C1:L287', from: ['KOT_REJECT_REQUESTED'], event: 'COUNTER_VERIFY_REJECT', actors: ['COUNTER'], toStates: ['COUNTER_REJECTED'],
    guard: needReason, effects: (c) => rejectEffects(c, 'COUNTER_REJECTED') }),
  kds({ id: 'order.COUNTER_RESEND_KOT', ref: 'C1:L288', from: ['KOT_REJECT_REQUESTED'], event: 'COUNTER_RESEND_KOT', actors: ['COUNTER'], toStates: ['KOT_SENT'],
    guard: () => OK, effects: () => [{ kind: 'ALERT', target: 'KDS', what: 'KOT_RESENT' }] }),
  kds({ id: 'order.START_COOKING', ref: 'C1:L289', from: ['KOT_ACCEPTED'], event: 'START_COOKING', actors: ['KOT'], toStates: ['KOT_PREPARING'], guard: () => OK, effects: () => [] }),
  kds({ id: 'order.FLAG_KITCHEN_EMERGENCY', ref: 'C1:L290', from: ['KOT_ACCEPTED', 'KOT_PREPARING'], event: 'FLAG_KITCHEN_EMERGENCY', actors: ['KOT'],
    toStates: ['KOT_ACCEPTED', 'KOT_PREPARING'], to: (_c, from) => from as S, guard: needReason,
    effects: () => [{ kind: 'SET', field: 'kot_emergency_flagged', value: 'true' }, { kind: 'ALERT', target: 'COUNTER', what: 'KITCHEN_EMERGENCY' }] }),
  kds({ id: 'order.MARK_PACKED', ref: 'C1:L291', from: ['KOT_PREPARING'], event: 'MARK_PACKED', actors: ['KOT'], toStates: ['KOT_PACKED'], guard: () => OK, effects: () => [] }),
  { id: 'order.COUNTER_CANCEL_OVERRIDE', ref: 'C1:L292', from: KITCHEN_OPEN, event: 'COUNTER_CANCEL_OVERRIDE', actors: ['COUNTER', 'ADMIN'], toStates: ['CANCELLED_BY_COUNTER'],
    guard: (c) => {
      const r = needReason(c);
      if (!r.ok) return r;
      return c.kitchenModeSnapshot === 'PRINTER_KOT' && c.verbalKitchenStopConfirmed !== true ? fail('VERBAL_KITCHEN_STOP_REQUIRED') : OK;
    },
    effects: (c) => {
      const out: Effect[] = [];
      if (c.kitchenModeSnapshot === 'PRINTER_KOT') {
        const plan = planKotCancel(c.kotJobs);
        out.push({ kind: 'SET', field: 'cancel_verbal_confirmed_at', value: 'now()' });
        if (plan.skipJobIds.length > 0) out.push({ kind: 'SKIP_PRINT_JOBS', jobIds: plan.skipJobIds });
        if (plan.enqueueCancelSlip) out.push({ kind: 'ENQUEUE_PRINT', printerRole: 'KITCHEN_KOT', jobType: 'KOT_CANCEL_SLIP' });
      } else {
        out.push({ kind: 'ALERT', target: 'KDS', what: 'CANCEL_ACK_REQUIRED' });
      }
      return [...out, ...rejectEffects(c, 'CANCELLED_BY_COUNTER')];
    } },
  { id: 'order.ASSIGN_RIDER_DISPATCH.PRINTER_KOT', ref: 'C1:L293', from: ['KOT_PREPARING'], event: 'ASSIGN_RIDER_DISPATCH', actors: ['COUNTER'], toStates: ['DISPATCHED'],
    when: (c) => c.kitchenModeSnapshot === 'PRINTER_KOT', guard: dispatchGuard, effects: dispatchEffects },
  { id: 'order.ASSIGN_RIDER_DISPATCH.KDS', ref: 'C1:L293', from: ['KOT_PACKED'], event: 'ASSIGN_RIDER_DISPATCH', actors: ['COUNTER'], toStates: ['DISPATCHED'],
    when: isKds, guard: dispatchGuard, effects: dispatchEffects },
  { id: 'order.ASSIGNMENT_COMPLETED', ref: 'C1:L294', from: ['DISPATCHED'], event: 'ASSIGNMENT_COMPLETED', actors: ['SYSTEM'], toStates: ['DELIVERED'],
    guard: (c) => (c.assignmentStatus === 'COMPLETED' || c.assignmentStatus === 'COMPLETED_OVERRIDE' ? OK : fail('INVALID_STATE_TRANSITION', 'ASSIGNMENT_NOT_COMPLETED')),
    effects: () => [
      { kind: 'SET', field: 'delivered_at', value: 'now()' },
      { kind: 'SET', field: 'customers.delivered_orders_count', value: 'increment' },
      { kind: 'SET', field: 'cache:cust:elig', value: 'invalidate' },
      { kind: 'ENQUEUE_WA', message: 'WA4' },
    ] },
  { id: 'order.COUNTER_CONFIRM_DELIVERY_FAILED', ref: 'C1:L295', from: ['DISPATCHED'], event: 'COUNTER_CONFIRM_DELIVERY_FAILED', actors: ['COUNTER'],
    toStates: ['DELIVERY_FAILED'], guard: deliveryFailedGuard, effects: deliveryFailedEffects },
];

export const orderMachine: MachineDef<S, OrderCtx> = {
  name: 'order',
  states: ORDER_STATUSES,
  terminal: ['DELIVERED', 'COUNTER_REJECTED', 'CANCELLED_BY_COUNTER', 'DELIVERY_FAILED'],
  transitions: rows,
};
