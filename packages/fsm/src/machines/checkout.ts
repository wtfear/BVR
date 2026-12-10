// SM1 CheckoutSession (C1:L129-L187) + BD-26(b). Guards cover state-level conditions only; Turnstile, rate
// limits, idempotency and Class B two-transaction handling belong to the route and gateway (Slice 1.10/2).
import { CHECKOUT_SESSION_STATUSES, type CheckoutSessionStatus, type PaymentAttemptStatus } from '@bvr/contracts/types';
import type { StoreEffectiveState } from '../pure/storeAvailability.js';
import { classifyOrderCreation } from './orderCreation.js';
import { OK, fail, STORE_OPEN_FOR_CHECKOUT, type Effect, type GuardResult, type MachineDef, type TransitionDef } from './types.js';

export interface CheckoutCtx {
  store: StoreEffectiveState;
  nowMs: number;
  expiresAtMs: number;
  cartItemCount: number;
  stockValid: boolean;
  /** menu_version and zone_id unchanged since the cart was priced (E13). */
  menuAndZoneCurrent: boolean;
  dpdpConsent: boolean;
  insideZone: boolean;
  manualVerifyAllowed: boolean;
  attemptCount: number;
  /** Every attempt of the session, oldest first (the last one is the latest). */
  attemptStatuses: readonly PaymentAttemptStatus[];
  /** Valid ngr_cust_sess bound to the session's phone (RT-07). */
  custSessionBound: boolean;
  codEligible: boolean;
  deliveredOrdersCount: number;
  isBlocked: boolean;
  openCodOrders: number;
  openCodCap: number;
  /** total_paise <= max_cod_order_value_paise (pricing.codAllowed). */
  codAllowedByValue: boolean;
  otp: { hashMatches: boolean; attempts: number; expiresAtMs: number } | null;
  orderExistsForSession: boolean;
}

type S = CheckoutSessionStatus;
type T = TransitionDef<S, CheckoutCtx>;

const storeOpen = (c: CheckoutCtx): GuardResult => ((STORE_OPEN_FOR_CHECKOUT as readonly string[]).includes(c.store) ? OK : fail('STORE_CLOSED'));
const all = (...checks: (() => GuardResult)[]): GuardResult => {
  for (const c of checks) {
    const r = c();
    if (!r.ok) return r;
  }
  return OK;
};
const stock = (c: CheckoutCtx) => () => (c.stockValid ? OK : fail('ITEM_OUT_OF_STOCK'));
const fresh = (c: CheckoutCtx) => () => (c.menuAndZoneCurrent ? OK : fail('PRICE_OR_ZONE_CHANGED'));
const latestFailedOrDropped = (c: CheckoutCtx) => () => {
  const last = c.attemptStatuses[c.attemptStatuses.length - 1];
  return last === 'FAILED' || last === 'USER_DROPPED' ? OK : fail('VERSION_CONFLICT', 'LATEST_ATTEMPT_NOT_FAILED_OR_DROPPED');
};
const codCaps = (c: CheckoutCtx) => () => (!c.codAllowedByValue ? fail('COD_VALUE_CAP_EXCEEDED') : c.openCodOrders >= c.openCodCap ? fail('OPEN_COD_LIMIT_REACHED') : OK);
const returningCustomer = (c: CheckoutCtx) => (): GuardResult =>
  c.deliveredOrdersCount >= 1 && !c.isBlocked ? OK : { ok: false, noop: 'UPI_REQUIRED_FIRST_ORDER' };
const eligible = (c: CheckoutCtx) => (): GuardResult => (c.codEligible ? OK : { ok: false, noop: 'UPI_REQUIRED_FIRST_ORDER' });

const createCodOrder: Effect[] = [{ kind: 'CREATE', machine: 'order', state: 'ORDER_PLACED' }, { kind: 'ENQUEUE_WA', message: 'WA1B' }, { kind: 'ALERT', target: 'COUNTER', what: 'NEW_ORDER' }];
const sendCodOtp: Effect[] = [{ kind: 'SET', field: 'cod_verification_otps', value: 'rotate' }, { kind: 'ENQUEUE_WA', message: 'COD_OTP' }];

const EDIT_BACK: [S, S][] = [['CART', 'MENU'], ['DETAILS', 'CART'], ['PAYMENT_METHOD', 'DETAILS'], ['COD_OTP_PENDING', 'PAYMENT_METHOD']];
const EXPIRABLE: S[] = ['MENU', 'CART', 'DETAILS', 'ADDRESS_CHECK', 'PAYMENT_METHOD', 'COD_OTP_PENDING', 'AWAITING_PAYMENT'];

const rows: T[] = [
  { id: 'checkout.QR_SCANNED', ref: 'C1:L170', from: 'CREATE', event: 'QR_SCANNED', actors: ['CUSTOMER'], toStates: ['MENU'],
    guard: () => OK, effects: () => [{ kind: 'SET', field: 'expires_at', value: 'now()+30m' }] },
  { id: 'checkout.UPDATE_CART', ref: 'C1:L171', from: ['MENU'], event: 'UPDATE_CART', actors: ['CUSTOMER'], toStates: ['CART'],
    guard: (c) => (c.cartItemCount > 0 ? OK : fail('VALIDATION_ERROR', 'EMPTY_CART')), effects: () => [{ kind: 'SET', field: 'cart_snapshot_json', value: 'input' }] },
  { id: 'checkout.PROCEED_DETAILS', ref: 'C1:L172', from: ['CART'], event: 'PROCEED_DETAILS', actors: ['CUSTOMER'], toStates: ['DETAILS'],
    guard: (c) => all(() => storeOpen(c), stock(c)), effects: () => [] },
  { id: 'checkout.SUBMIT_DETAILS', ref: 'C1:L173', from: ['DETAILS'], event: 'SUBMIT_DETAILS', actors: ['CUSTOMER'], toStates: ['ADDRESS_CHECK'],
    guard: (c) => (c.dpdpConsent ? OK : fail('DPDP_CONSENT_REQUIRED')), effects: () => [{ kind: 'SET', field: 'customers.dpdp_consent_at', value: 'now()' }] },
  { id: 'checkout.BOUNDARY_FAILED', ref: 'C1:L174', from: ['ADDRESS_CHECK'], event: 'BOUNDARY_FAILED', actors: ['SYSTEM'], toStates: ['DETAILS'],
    when: (c) => !c.insideZone && !c.manualVerifyAllowed, guard: () => OK, effects: () => [{ kind: 'RESPOND', code: 'OUT_OF_DELIVERY_ZONE' }] },
  { id: 'checkout.BOUNDARY_PASSED', ref: 'C1:L175', from: ['ADDRESS_CHECK'], event: 'BOUNDARY_PASSED', actors: ['SYSTEM'], toStates: ['PAYMENT_METHOD'],
    when: (c) => c.insideZone || c.manualVerifyAllowed, guard: (c) => storeOpen(c), effects: () => [{ kind: 'SET', field: 'zone_id', value: 'snapshot' }] },
  { id: 'checkout.SELECT_PREPAID', ref: 'C1:L176', from: ['PAYMENT_METHOD'], event: 'SELECT_PREPAID', actors: ['CUSTOMER'], toStates: ['AWAITING_PAYMENT'],
    guard: (c) => all(() => storeOpen(c), stock(c), fresh(c),
      () => (c.attemptStatuses.some((s) => s === 'INITIATED' || s === 'PENDING') ? fail('IDEMPOTENCY_IN_PROGRESS', 'INFLIGHT_ATTEMPT') : OK)),
    effects: () => [
      { kind: 'SET', field: 'cart_snapshot_json', value: 'freeze' }, { kind: 'CREATE', machine: 'payment', state: 'INITIATED' },
      { kind: 'EXTERNAL', call: 'CF_CREATE_ORDER' }, { kind: 'SET', field: 'expires_at', value: 'GREATEST(expires_at, attempt.expires_at + 5m)' },
      { kind: 'COOKIE', name: 'ngr_order_sess' },
    ] },
  { id: 'checkout.RETRY_PREPAID', ref: 'C1:L177', from: ['AWAITING_PAYMENT'], event: 'RETRY_PREPAID', actors: ['CUSTOMER'], toStates: ['AWAITING_PAYMENT'],
    guard: (c) => all(() => (c.attemptCount < 3 ? OK : fail('VALIDATION_ERROR', 'MAX_ATTEMPTS')),
      () => (c.attemptStatuses.some((s) => s === 'PENDING' || s === 'CAPTURED') ? fail('VERSION_CONFLICT', 'SIBLING_PENDING_OR_CAPTURED') : OK),
      () => storeOpen(c), stock(c)),
    effects: () => [{ kind: 'CREATE', machine: 'payment', state: 'INITIATED' }, { kind: 'EXTERNAL', call: 'CF_CREATE_ORDER' }, { kind: 'SET', field: 'expires_at', value: 'GREATEST(expires_at, attempt.expires_at + 5m)' }] },
  { id: 'checkout.PAYMENT_CAPTURED', ref: 'C1:L178', from: ['AWAITING_PAYMENT'], event: 'PAYMENT_CAPTURED', actors: ['SYSTEM'], toStates: ['LOCKED'],
    guard: (c) => (c.orderExistsForSession ? fail('INVALID_STATE_TRANSITION', 'ORDER_EXISTS_ROUTE_TO_LATE_CAPTURE') : OK),
    effects: (c) => {
      const k = classifyOrderCreation({ paymentMode: 'PREPAID', store: c.store, stockValid: c.stockValid });
      const order: Effect = k.state === 'ORDER_PLACED' ? { kind: 'CREATE', machine: 'order', state: 'ORDER_PLACED' } : { kind: 'CREATE', machine: 'order', state: 'EXCEPTION_REVIEW', note: k.reasons.join(',') };
      return [order, { kind: 'ENQUEUE_WA', message: 'WA1A' }];
    } },
  { id: 'checkout.SELECT_COD_VERIFIED', ref: 'C1:L179', from: ['PAYMENT_METHOD'], event: 'SELECT_COD_VERIFIED', actors: ['CUSTOMER'], toStates: ['LOCKED'],
    when: (c) => c.custSessionBound, guard: (c) => all(() => storeOpen(c), eligible(c), codCaps(c), stock(c), fresh(c)),
    effects: () => [{ kind: 'SET', field: 'cart_snapshot_json', value: 'freeze' }, ...createCodOrder] },
  { id: 'checkout.SWITCH_TO_COD_VERIFIED', ref: 'C1:L180', from: ['AWAITING_PAYMENT'], event: 'SWITCH_TO_COD_VERIFIED', actors: ['CUSTOMER'], toStates: ['LOCKED'],
    when: (c) => c.custSessionBound, guard: (c) => all(latestFailedOrDropped(c), eligible(c), () => storeOpen(c), stock(c), codCaps(c)),
    effects: () => [...createCodOrder, { kind: 'CASCADE', machine: 'payment', event: 'REQUEST_TERMINATE', note: 'non-terminal siblings' }] },
  { id: 'checkout.SELECT_COD_UNVERIFIED', ref: 'C1:L181', from: ['PAYMENT_METHOD'], event: 'SELECT_COD_UNVERIFIED', actors: ['CUSTOMER'], toStates: ['COD_OTP_PENDING'],
    when: (c) => !c.custSessionBound, guard: (c) => all(() => storeOpen(c), returningCustomer(c), () => (c.codAllowedByValue ? OK : fail('COD_VALUE_CAP_EXCEEDED'))),
    effects: () => sendCodOtp },
  { id: 'checkout.SWITCH_TO_COD_UNVERIFIED', ref: 'C1:L182', from: ['AWAITING_PAYMENT'], event: 'SWITCH_TO_COD_UNVERIFIED', actors: ['CUSTOMER'], toStates: ['COD_OTP_PENDING'],
    when: (c) => !c.custSessionBound, guard: (c) => all(latestFailedOrDropped(c), returningCustomer(c)), effects: () => sendCodOtp },
  { id: 'checkout.VERIFY_COD_OTP', ref: 'C1:L183', from: ['COD_OTP_PENDING'], event: 'VERIFY_COD_OTP', actors: ['CUSTOMER'], toStates: ['LOCKED'],
    guard: (c) => all(
      () => (c.otp && c.otp.attempts < 3 && c.nowMs < c.otp.expiresAtMs && c.otp.hashMatches ? OK : fail('INVALID_OTP')),
      () => storeOpen(c), stock(c), codCaps(c),
      () => (c.orderExistsForSession ? fail('INVALID_STATE_TRANSITION', 'ORDER_EXISTS') : OK)),
    effects: () => [{ kind: 'COOKIE', name: 'ngr_cust_sess' }, { kind: 'SET', field: 'cart_snapshot_json', value: 'freeze' }, ...createCodOrder,
      { kind: 'CASCADE', machine: 'payment', event: 'REQUEST_TERMINATE', note: 'PENDING/USER_DROPPED siblings' }] },
  ...EDIT_BACK.map(([f, t]): T => ({ id: `checkout.EDIT_BACK.${f}`, ref: 'C1:L184', from: [f], event: 'EDIT_BACK', actors: ['CUSTOMER'], toStates: [t], guard: () => OK, effects: () => [] })),
  { id: 'checkout.SESSION_EXPIRED', ref: 'C1:L185', from: EXPIRABLE, event: 'SESSION_EXPIRED', actors: ['SCHEDULER'], toStates: ['ABANDONED'],
    guard: (c) => (c.nowMs < c.expiresAtMs ? fail('INVALID_STATE_TRANSITION', 'NOT_EXPIRED')
      // BD-26(b): an INITIATED or PENDING attempt keeps the session alive; TERMINATION_PENDING does not.
      : c.attemptStatuses.some((s) => s === 'INITIATED' || s === 'PENDING') ? fail('INVALID_STATE_TRANSITION', 'ATTEMPT_IN_FLIGHT') : OK),
    effects: () => [] },
];

export const checkoutMachine: MachineDef<S, CheckoutCtx> = {
  name: 'checkout',
  states: CHECKOUT_SESSION_STATUSES,
  terminal: ['LOCKED', 'ABANDONED'],
  transitions: rows,
  noRowCode: (from, _e, actor) => (from === 'ABANDONED' && actor === 'CUSTOMER' ? 'SESSION_EXPIRED' : undefined),
};
