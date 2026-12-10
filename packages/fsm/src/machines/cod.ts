// SM5 CodSettlement (C1:L363-L402) + BD-02 (collected cash returned to the customer on a failed delivery voids
// the settlement; the ledger row is closed as ACKNOWLEDGED with a CASH_RETURNED_TO_CUSTOMER note).
import { COD_SETTLEMENT_STATUSES, type CodSettlementStatus, type OrderStatus } from '@bvr/contracts/types';
import { OK, fail, type Effect, type GuardResult, type MachineDef, type TransitionDef } from './types.js';

export interface CodCtx {
  riderIsSelf: boolean;
  /** Result of PaymentAttempt.REQUEST_TERMINATE during SWITCH_QR_TO_CASH (E10). */
  terminateResult?: 'TERMINATED' | 'TERMINATION_REQUESTED' | 'ERROR' | 'PAID';
  attemptCaptured: boolean;
  orderStatus: OrderStatus;
  paymentAttemptId: string | null;
  cashReturnedToCustomer?: boolean;
}

type S = CodSettlementStatus;
type T = TransitionDef<S, CodCtx>;

const self = (c: CodCtx): GuardResult => (c.riderIsSelf ? OK : fail('FORBIDDEN_ROLE', 'NOT_ASSIGNED_RIDER'));
const unlockOtp: Effect = { kind: 'CASCADE', machine: 'assignment', event: 'COD_SETTLED' };
const ledger: Effect = { kind: 'CASH_LEDGER', status: 'PENDING_HANDOVER' };
const terminate: Effect = { kind: 'CASCADE', machine: 'payment', event: 'REQUEST_TERMINATE' };
const orderFailed = (c: CodCtx): GuardResult => (c.orderStatus === 'DELIVERY_FAILED' ? OK : fail('INVALID_STATE_TRANSITION', 'ORDER_NOT_DELIVERY_FAILED'));

const rows: T[] = [
  { id: 'cod.INIT_COD_SETTLEMENT', ref: 'C1:L392', from: 'CREATE', event: 'INIT_COD_SETTLEMENT', actors: ['SYSTEM'], toStates: ['UNCOLLECTED'],
    guard: () => OK, effects: () => [{ kind: 'SET', field: 'expected_paise', value: 'order.total_paise' }] },
  { id: 'cod.CONFIRM_FIXED_CASH', ref: 'C1:L393', from: ['UNCOLLECTED'], event: 'CONFIRM_FIXED_CASH', actors: ['DELIVERY_BOY'], toStates: ['CASH_COLLECTED'],
    guard: self, effects: () => [ledger, unlockOtp] },
  { id: 'cod.GENERATE_DOORSTEP_QR', ref: 'C1:L394', from: ['UNCOLLECTED'], event: 'GENERATE_DOORSTEP_QR', actors: ['DELIVERY_BOY'], toStates: ['UPI_QR_PENDING'],
    guard: self,
    effects: () => [{ kind: 'CREATE', machine: 'payment', state: 'INITIATED' }, { kind: 'EXTERNAL', call: 'CF_CREATE_ORDER' }, { kind: 'SET', field: 'payment_attempt_id', value: 'attempt.id' }] },
  { id: 'cod.DOORSTEP_CF_CAPTURED', ref: 'C1:L395', from: ['UPI_QR_PENDING'], event: 'DOORSTEP_CF_CAPTURED', actors: ['SYSTEM'], toStates: ['UPI_CONFIRMED'],
    guard: (c) => (c.attemptCaptured ? OK : fail('INVALID_STATE_TRANSITION', 'ATTEMPT_NOT_CAPTURED')),
    effects: () => [{ kind: 'CASCADE', machine: 'cod', event: 'AUTO_SETTLE_PG' }, unlockOtp] },
  { id: 'cod.AUTO_SETTLE_PG', ref: 'C1:L396', from: ['UPI_CONFIRMED'], event: 'AUTO_SETTLE_PG', actors: ['SYSTEM'], toStates: ['SETTLED_VIA_PG'],
    guard: () => OK, effects: () => [] },
  // E10: if Cashfree reports PAID while terminating, the switch aborts and DOORSTEP_CF_CAPTURED runs instead.
  { id: 'cod.SWITCH_QR_TO_CASH', ref: 'C1:L397', from: ['UPI_QR_PENDING'], event: 'SWITCH_QR_TO_CASH', actors: ['DELIVERY_BOY'], toStates: ['CASH_COLLECTED'],
    when: (c) => c.terminateResult !== 'PAID', guard: self, effects: () => [terminate, ledger, unlockOtp] },
  { id: 'cod.RESET_ON_E5_REASSIGN', ref: 'C1:L398', from: ['UPI_QR_PENDING'], event: 'RESET_ON_E5_REASSIGN', actors: ['COUNTER'], toStates: ['UNCOLLECTED'],
    guard: () => OK, effects: (c) => [...(c.paymentAttemptId !== null ? [terminate] : []), { kind: 'SET', field: 'payment_attempt_id', value: 'null' }] },
  { id: 'cod.CF_CREATE_ERROR', ref: 'C1:L398', from: ['UPI_QR_PENDING'], event: 'CF_CREATE_ERROR', actors: ['SYSTEM'], toStates: ['UNCOLLECTED'],
    guard: () => OK, effects: () => [{ kind: 'SET', field: 'payment_attempt_id', value: 'null' }] },
  { id: 'cod.COUNTER_RECORD_CASH_AND_OVERRIDE', ref: 'C1:L399', from: ['UNCOLLECTED'], event: 'COUNTER_RECORD_CASH_AND_OVERRIDE', actors: ['COUNTER', 'ADMIN'],
    toStates: ['CASH_COLLECTED'], guard: () => OK, effects: () => [ledger] },
  { id: 'cod.COUNTER_ACK_CASH_HANDOVER', ref: 'C1:L400', from: ['CASH_COLLECTED'], event: 'COUNTER_ACK_CASH_HANDOVER', actors: ['COUNTER'], toStates: ['HANDED_OVER_TO_COUNTER'],
    guard: () => OK, effects: () => [{ kind: 'CASH_LEDGER', status: 'ACKNOWLEDGED' }] },
  { id: 'cod.ORDER_DELIVERY_FAILED', ref: 'C1:L401', from: ['UNCOLLECTED', 'UPI_QR_PENDING'], event: 'ORDER_DELIVERY_FAILED', actors: ['SYSTEM'], toStates: ['VOIDED_ON_FAILURE'],
    guard: orderFailed, effects: (c) => (c.paymentAttemptId !== null ? [terminate] : []) },
  { id: 'cod.ORDER_DELIVERY_FAILED.CASH_RETURNED', ref: 'BD-02', from: ['CASH_COLLECTED'], event: 'ORDER_DELIVERY_FAILED', actors: ['SYSTEM'], toStates: ['VOIDED_ON_FAILURE'],
    guard: (c) => { const r = orderFailed(c); return !r.ok ? r : c.cashReturnedToCustomer === true ? OK : fail('INVALID_STATE_TRANSITION', 'CASH_NOT_RETURNED'); },
    effects: () => [{ kind: 'CASH_LEDGER', status: 'ACKNOWLEDGED', note: 'CASH_RETURNED_TO_CUSTOMER' }] },
];

export const codMachine: MachineDef<S, CodCtx> = {
  name: 'cod',
  states: COD_SETTLEMENT_STATUSES,
  terminal: ['HANDED_OVER_TO_COUNTER', 'SETTLED_VIA_PG', 'VOIDED_ON_FAILURE'],
  transitions: rows,
};
