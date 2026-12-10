// SM1 CheckoutSession (C1:L170-L187) + SM2 PaymentAttempt (C1:L224-L234), BD-26(b), BD-R10, BD-04 creation.
import { describe, it, expect } from 'vitest';
import { MACHINES, type CheckoutCtx, type PaymentCtx, classifyPaymentSuccess, classifyOrderCreation } from '../../src/machines/index.js';
import { run, expectTo, expectCode, kinds, MIN } from './support.js';

const NOW = Date.parse('2026-12-10T13:00:00+05:30');
const co = (o: Partial<CheckoutCtx> = {}): CheckoutCtx => ({
  store: 'OPEN', nowMs: NOW, expiresAtMs: NOW + 10 * MIN, cartItemCount: 2, stockValid: true, menuAndZoneCurrent: true, dpdpConsent: true,
  insideZone: true, manualVerifyAllowed: false, attemptCount: 0, attemptStatuses: [], custSessionBound: false, codEligible: false,
  deliveredOrdersCount: 0, isBlocked: false, openCodOrders: 0, openCodCap: 1, codAllowedByValue: true, otp: null, orderExistsForSession: false, ...o,
});
const S = MACHINES.checkout;

describe('SM1 CheckoutSession', () => {
  it('L170 QR_SCANNED always creates MENU, even when closed (read-only browsing, Invariant 10)', () => {
    expectTo(run(S, null, 'QR_SCANNED', 'CUSTOMER', co({ store: 'CLOSED_SCHEDULED' })), 'MENU');
  });
  it('L171 UPDATE_CART needs a non-empty cart', () => {
    expectTo(run(S, 'MENU', 'UPDATE_CART', 'CUSTOMER', co()), 'CART');
    expectCode(run(S, 'MENU', 'UPDATE_CART', 'CUSTOMER', co({ cartItemCount: 0 })), 'VALIDATION_ERROR');
  });
  it('L172 PROCEED_DETAILS needs OPEN/FORCE_OPEN and stock; CLOSING_SOON blocks it', () => {
    expectTo(run(S, 'CART', 'PROCEED_DETAILS', 'CUSTOMER', co({ store: 'FORCE_OPEN' })), 'DETAILS');
    expectCode(run(S, 'CART', 'PROCEED_DETAILS', 'CUSTOMER', co({ store: 'CLOSING_SOON' })), 'STORE_CLOSED');
    expectCode(run(S, 'CART', 'PROCEED_DETAILS', 'CUSTOMER', co({ stockValid: false })), 'ITEM_OUT_OF_STOCK');
  });
  it('L173 SUBMIT_DETAILS requires DPDP consent', () => {
    expectTo(run(S, 'DETAILS', 'SUBMIT_DETAILS', 'CUSTOMER', co()), 'ADDRESS_CHECK');
    expectCode(run(S, 'DETAILS', 'SUBMIT_DETAILS', 'CUSTOMER', co({ dpdpConsent: false })), 'DPDP_CONSENT_REQUIRED');
  });
  it('L174/L175 boundary: outside and no manual verify → DETAILS + OUT_OF_DELIVERY_ZONE; inside (or manual) → PAYMENT_METHOD', () => {
    const out = expectTo(run(S, 'ADDRESS_CHECK', 'BOUNDARY_FAILED', 'SYSTEM', co({ insideZone: false })), 'DETAILS');
    expect(out.effects).toContainEqual({ kind: 'RESPOND', code: 'OUT_OF_DELIVERY_ZONE' });
    expectCode(run(S, 'ADDRESS_CHECK', 'BOUNDARY_FAILED', 'SYSTEM', co()), 'INVALID_STATE_TRANSITION');
    expectTo(run(S, 'ADDRESS_CHECK', 'BOUNDARY_PASSED', 'SYSTEM', co({ insideZone: false, manualVerifyAllowed: true })), 'PAYMENT_METHOD');
    expectCode(run(S, 'ADDRESS_CHECK', 'BOUNDARY_PASSED', 'SYSTEM', co({ store: 'CLOSED_SCHEDULED' })), 'STORE_CLOSED');
  });
  it('L176 SELECT_PREPAID: store, stock, menu/zone version, one in-flight attempt; effects create attempt + CF call + cookie', () => {
    const r = expectTo(run(S, 'PAYMENT_METHOD', 'SELECT_PREPAID', 'CUSTOMER', co()), 'AWAITING_PAYMENT');
    expect(r.effects).toEqual(expect.arrayContaining([{ kind: 'CREATE', machine: 'payment', state: 'INITIATED' }, { kind: 'EXTERNAL', call: 'CF_CREATE_ORDER' }, { kind: 'COOKIE', name: 'ngr_order_sess' }]));
    expectCode(run(S, 'PAYMENT_METHOD', 'SELECT_PREPAID', 'CUSTOMER', co({ menuAndZoneCurrent: false })), 'PRICE_OR_ZONE_CHANGED');
    expectCode(run(S, 'PAYMENT_METHOD', 'SELECT_PREPAID', 'CUSTOMER', co({ attemptStatuses: ['INITIATED'] })), 'IDEMPOTENCY_IN_PROGRESS');
    expectCode(run(S, 'PAYMENT_METHOD', 'SELECT_PREPAID', 'CUSTOMER', co({ store: 'CLOSING_SOON' })), 'STORE_CLOSED');
  });
  it('L177 RETRY_PREPAID: < 3 attempts, no PENDING/CAPTURED sibling, store + stock', () => {
    expectTo(run(S, 'AWAITING_PAYMENT', 'RETRY_PREPAID', 'CUSTOMER', co({ attemptCount: 2, attemptStatuses: ['FAILED', 'USER_DROPPED'] })), 'AWAITING_PAYMENT');
    expectCode(run(S, 'AWAITING_PAYMENT', 'RETRY_PREPAID', 'CUSTOMER', co({ attemptCount: 3, attemptStatuses: ['FAILED', 'FAILED', 'FAILED'] })), 'VALIDATION_ERROR');
    expectCode(run(S, 'AWAITING_PAYMENT', 'RETRY_PREPAID', 'CUSTOMER', co({ attemptCount: 1, attemptStatuses: ['PENDING'] })), 'VERSION_CONFLICT');
    expectCode(run(S, 'AWAITING_PAYMENT', 'RETRY_PREPAID', 'CUSTOMER', co({ attemptCount: 1, attemptStatuses: ['FAILED'], stockValid: false })), 'ITEM_OUT_OF_STOCK');
  });
  it('L178 PAYMENT_CAPTURED locks the session and creates the order (clean or exception, BD-04)', () => {
    const r = expectTo(run(S, 'AWAITING_PAYMENT', 'PAYMENT_CAPTURED', 'SYSTEM', co({ store: 'CLOSING_SOON' })), 'LOCKED');
    expect(r.effects).toContainEqual({ kind: 'CREATE', machine: 'order', state: 'ORDER_PLACED' });
    const x = expectTo(run(S, 'AWAITING_PAYMENT', 'PAYMENT_CAPTURED', 'SYSTEM', co({ store: 'CLOSED_SCHEDULED', stockValid: false })), 'LOCKED');
    expect(x.effects).toContainEqual({ kind: 'CREATE', machine: 'order', state: 'EXCEPTION_REVIEW', note: 'STOCK_CONFLICT,STORE_CLOSED' });
    expectCode(run(S, 'AWAITING_PAYMENT', 'PAYMENT_CAPTURED', 'SYSTEM', co({ orderExistsForSession: true })), 'INVALID_STATE_TRANSITION');
  });
  it('L179 SELECT_COD_VERIFIED (cookie path): eligible, value cap, open-COD cap; ineligible gets the UPI-only answer', () => {
    const ok = co({ custSessionBound: true, codEligible: true, deliveredOrdersCount: 2 });
    const r = expectTo(run(S, 'PAYMENT_METHOD', 'SELECT_COD_VERIFIED', 'CUSTOMER', ok), 'LOCKED');
    expect(r.effects).toEqual(expect.arrayContaining([{ kind: 'CREATE', machine: 'order', state: 'ORDER_PLACED' }, { kind: 'ENQUEUE_WA', message: 'WA1B' }]));
    expectCode(run(S, 'PAYMENT_METHOD', 'SELECT_COD_VERIFIED', 'CUSTOMER', { ...ok, codEligible: false }), 'UPI_REQUIRED_FIRST_ORDER');
    expectCode(run(S, 'PAYMENT_METHOD', 'SELECT_COD_VERIFIED', 'CUSTOMER', { ...ok, codAllowedByValue: false }), 'COD_VALUE_CAP_EXCEEDED');
    expectCode(run(S, 'PAYMENT_METHOD', 'SELECT_COD_VERIFIED', 'CUSTOMER', { ...ok, openCodOrders: 1 }), 'OPEN_COD_LIMIT_REACHED');
    expectCode(run(S, 'PAYMENT_METHOD', 'SELECT_COD_VERIFIED', 'CUSTOMER', co()), 'INVALID_STATE_TRANSITION'); // no cookie → unverified row
  });
  it('L180 SWITCH_TO_COD_VERIFIED: latest attempt FAILED/USER_DROPPED; terminates live siblings (BD-R10)', () => {
    const ok = co({ custSessionBound: true, codEligible: true, attemptCount: 2, attemptStatuses: ['INITIATED', 'USER_DROPPED'] });
    const r = expectTo(run(S, 'AWAITING_PAYMENT', 'SWITCH_TO_COD_VERIFIED', 'CUSTOMER', ok), 'LOCKED');
    expect(r.effects).toEqual(expect.arrayContaining([{ kind: 'CASCADE', machine: 'payment', event: 'REQUEST_TERMINATE', note: 'non-terminal siblings' }, { kind: 'ENQUEUE_WA', message: 'WA1B' }]));
    expectCode(run(S, 'AWAITING_PAYMENT', 'SWITCH_TO_COD_VERIFIED', 'CUSTOMER', { ...ok, attemptStatuses: ['PENDING'] }), 'VERSION_CONFLICT');
  });
  it('L181/L182 unverified COD: first-time or blocked customers get zero WA and the UPI-only answer (RT-07)', () => {
    const r = expectTo(run(S, 'PAYMENT_METHOD', 'SELECT_COD_UNVERIFIED', 'CUSTOMER', co({ deliveredOrdersCount: 1 })), 'COD_OTP_PENDING');
    expect(r.effects).toContainEqual({ kind: 'ENQUEUE_WA', message: 'COD_OTP' });
    for (const o of [{ deliveredOrdersCount: 0 }, { deliveredOrdersCount: 4, isBlocked: true }]) {
      expectCode(run(S, 'PAYMENT_METHOD', 'SELECT_COD_UNVERIFIED', 'CUSTOMER', co(o)), 'UPI_REQUIRED_FIRST_ORDER');
    }
    expectTo(run(S, 'AWAITING_PAYMENT', 'SWITCH_TO_COD_UNVERIFIED', 'CUSTOMER', co({ deliveredOrdersCount: 1, attemptStatuses: ['FAILED'] })), 'COD_OTP_PENDING');
    expectCode(run(S, 'AWAITING_PAYMENT', 'SWITCH_TO_COD_UNVERIFIED', 'CUSTOMER', co({ deliveredOrdersCount: 1, attemptStatuses: ['PENDING'] })), 'VERSION_CONFLICT');
  });
  it('L183 VERIFY_COD_OTP: match, < 3 tries, not expired, store, stock, no order; issues ngr_cust_sess', () => {
    const otp = { hashMatches: true, attempts: 0, expiresAtMs: NOW + MIN };
    const r = expectTo(run(S, 'COD_OTP_PENDING', 'VERIFY_COD_OTP', 'CUSTOMER', co({ otp })), 'LOCKED');
    expect(r.effects).toContainEqual({ kind: 'COOKIE', name: 'ngr_cust_sess' });
    for (const bad of [{ ...otp, hashMatches: false }, { ...otp, attempts: 3 }, { ...otp, expiresAtMs: NOW }]) {
      expectCode(run(S, 'COD_OTP_PENDING', 'VERIFY_COD_OTP', 'CUSTOMER', co({ otp: bad })), 'INVALID_OTP');
    }
    expectCode(run(S, 'COD_OTP_PENDING', 'VERIFY_COD_OTP', 'CUSTOMER', co({ otp, store: 'CLOSED_SCHEDULED' })), 'STORE_CLOSED');
    expectCode(run(S, 'COD_OTP_PENDING', 'VERIFY_COD_OTP', 'CUSTOMER', co({ otp, openCodOrders: 1 })), 'OPEN_COD_LIMIT_REACHED');
  });
  it('L184 EDIT_BACK pairs positionally; never back out of AWAITING_PAYMENT', () => {
    const pairs = [['CART', 'MENU'], ['DETAILS', 'CART'], ['PAYMENT_METHOD', 'DETAILS'], ['COD_OTP_PENDING', 'PAYMENT_METHOD']] as const;
    for (const [f, t] of pairs) expectTo(run(S, f, 'EDIT_BACK', 'CUSTOMER', co()), t);
    expectCode(run(S, 'AWAITING_PAYMENT', 'EDIT_BACK', 'CUSTOMER', co()), 'INVALID_STATE_TRANSITION');
  });
  it('L185 + BD-26(b) SESSION_EXPIRED: only after expires_at and with no INITIATED or PENDING attempt; TERMINATION_PENDING does not block', () => {
    const exp = co({ nowMs: NOW, expiresAtMs: NOW });
    for (const s of ['MENU', 'CART', 'DETAILS', 'ADDRESS_CHECK', 'PAYMENT_METHOD', 'COD_OTP_PENDING', 'AWAITING_PAYMENT'] as const) {
      expectTo(run(S, s, 'SESSION_EXPIRED', 'SCHEDULER', exp), 'ABANDONED');
    }
    expectCode(run(S, 'MENU', 'SESSION_EXPIRED', 'SCHEDULER', co({ expiresAtMs: NOW + 1 })), 'INVALID_STATE_TRANSITION');
    expectCode(run(S, 'AWAITING_PAYMENT', 'SESSION_EXPIRED', 'SCHEDULER', { ...exp, attemptStatuses: ['INITIATED'] }), 'INVALID_STATE_TRANSITION');
    expectCode(run(S, 'AWAITING_PAYMENT', 'SESSION_EXPIRED', 'SCHEDULER', { ...exp, attemptStatuses: ['PENDING'] }), 'INVALID_STATE_TRANSITION');
    expectTo(run(S, 'AWAITING_PAYMENT', 'SESSION_EXPIRED', 'SCHEDULER', { ...exp, attemptStatuses: ['TERMINATION_PENDING', 'FAILED'] }), 'ABANDONED');
  });
  it('a customer acting on an ABANDONED session gets SESSION_EXPIRED; LOCKED is final', () => {
    expectCode(run(S, 'ABANDONED', 'UPDATE_CART', 'CUSTOMER', co()), 'SESSION_EXPIRED');
    expectCode(run(S, 'LOCKED', 'EDIT_BACK', 'CUSTOMER', co()), 'INVALID_STATE_TRANSITION');
  });
  it('actors are enforced: a customer cannot fire system rows', () => {
    expectCode(run(S, 'ADDRESS_CHECK', 'BOUNDARY_PASSED', 'CUSTOMER', co()), 'FORBIDDEN_ROLE');
    expectCode(run(S, 'MENU', 'SESSION_EXPIRED', 'CUSTOMER', co()), 'FORBIDDEN_ROLE');
  });
});

describe('BD-04 order creation classification', () => {
  it('Prepaid capture: CLOSING_SOON is clean (gate passed while open); closed adds STORE_CLOSED; stock adds STOCK_CONFLICT', () => {
    expect(classifyOrderCreation({ paymentMode: 'PREPAID', store: 'CLOSING_SOON', stockValid: true })).toEqual({ state: 'ORDER_PLACED' });
    expect(classifyOrderCreation({ paymentMode: 'PREPAID', store: 'FORCE_CLOSED', stockValid: true })).toEqual({ state: 'EXCEPTION_REVIEW', reasons: ['STORE_CLOSED'] });
    expect(classifyOrderCreation({ paymentMode: 'PREPAID', store: 'OPEN', stockValid: false })).toEqual({ state: 'EXCEPTION_REVIEW', reasons: ['STOCK_CONFLICT'] });
  });
  it('COD orders are created only through open-store, valid-stock guards: anything else is a bug', () => {
    expect(classifyOrderCreation({ paymentMode: 'COD', store: 'OPEN', stockValid: true })).toEqual({ state: 'ORDER_PLACED' });
    expect(() => classifyOrderCreation({ paymentMode: 'COD', store: 'CLOSED_SCHEDULED', stockValid: true })).toThrow();
  });
});

const pa = (o: Partial<PaymentCtx> = {}): PaymentCtx => ({
  purpose: 'CHECKOUT_PREPAID', amountMatches: true, sessionStatus: 'AWAITING_PAYMENT', orderExistsForSession: false, orderPaymentMode: null,
  codStatus: null, nowMs: NOW, expiresAtMs: NOW + 22 * MIN, cfConfirmsNotPaid: true, createErrorConfirmed: true, terminateResult: 'TERMINATED', ...o,
});
const P = MACHINES.payment;

describe('SM2 PaymentAttempt', () => {
  it('L224-L225 create → INITIATED → PENDING', () => {
    expectTo(run(P, null, 'CREATE_ATTEMPT', 'SYSTEM', pa()), 'INITIATED');
    expectTo(run(P, 'INITIATED', 'CF_SESSION_CREATED', 'SYSTEM', pa()), 'PENDING');
  });
  it('L226 CF_CREATE_ERROR only on a confirmed error; doorstep reverts the settlement (RT-03)', () => {
    expectTo(run(P, 'INITIATED', 'CF_CREATE_ERROR', 'SYSTEM', pa()), 'FAILED');
    expectCode(run(P, 'INITIATED', 'CF_CREATE_ERROR', 'SYSTEM', pa({ createErrorConfirmed: false })), 'GATEWAY_TIMEOUT_RETRY');
    const d = expectTo(run(P, 'INITIATED', 'CF_CREATE_ERROR', 'SYSTEM', pa({ purpose: 'DOORSTEP_COD_UPI', codStatus: 'UPI_QR_PENDING' })), 'FAILED');
    expect(d.effects).toContainEqual({ kind: 'CASCADE', machine: 'cod', event: 'CF_CREATE_ERROR' });
  });
  it('L227 capture (webhook or recon): amount must match; checkout cascades to the session, doorstep to settlement + assignment', () => {
    for (const [ev, actor] of [['PAYMENT_SUCCESS_WEBHOOK', 'CASHFREE'], ['RECON_PAID', 'SYSTEM']] as const) {
      const r = expectTo(run(P, 'PENDING', ev, actor, pa()), 'CAPTURED');
      expect(r.effects).toContainEqual({ kind: 'CASCADE', machine: 'checkout', event: 'PAYMENT_CAPTURED' });
    }
    expectCode(run(P, 'PENDING', 'PAYMENT_SUCCESS_WEBHOOK', 'CASHFREE', pa({ amountMatches: false })), 'INVALID_STATE_TRANSITION');
    const d = expectTo(run(P, 'PENDING', 'PAYMENT_SUCCESS_WEBHOOK', 'CASHFREE', pa({ purpose: 'DOORSTEP_COD_UPI', sessionStatus: null, codStatus: 'UPI_QR_PENDING' })), 'CAPTURED');
    expect(d.effects).toEqual(expect.arrayContaining([{ kind: 'CASCADE', machine: 'cod', event: 'DOORSTEP_CF_CAPTURED' }, { kind: 'CASCADE', machine: 'assignment', event: 'COD_SETTLED' }]));
  });
  it('L228-L229 failure and user-drop webhooks', () => {
    expectTo(run(P, 'PENDING', 'PAYMENT_FAILED_WEBHOOK', 'CASHFREE', pa()), 'FAILED');
    expectTo(run(P, 'PENDING', 'USER_DROPPED_WEBHOOK', 'CASHFREE', pa()), 'USER_DROPPED');
  });
  it('L230/L231 + BD-R10 REQUEST_TERMINATE by Cashfree outcome; PAID is diverted to capture, not terminated', () => {
    expectTo(run(P, 'PENDING', 'REQUEST_TERMINATE', 'SYSTEM', pa()), 'TERMINATED');
    expectTo(run(P, 'PENDING', 'REQUEST_TERMINATE', 'SYSTEM', pa({ terminateResult: 'TERMINATION_REQUESTED' })), 'TERMINATION_PENDING');
    expectTo(run(P, 'PENDING', 'REQUEST_TERMINATE', 'SYSTEM', pa({ terminateResult: 'ERROR' })), 'TERMINATION_PENDING');
    expectCode(run(P, 'PENDING', 'REQUEST_TERMINATE', 'SYSTEM', pa({ terminateResult: 'PAID' })), 'INVALID_STATE_TRANSITION');
    expectTo(run(P, 'INITIATED', 'REQUEST_TERMINATE', 'SYSTEM', pa({ terminateResult: 'ERROR' })), 'TERMINATION_PENDING');
  });
  it('L232 expiry only after the final GET confirms not PAID', () => {
    const due = pa({ expiresAtMs: NOW });
    expectTo(run(P, 'PENDING', 'ATTEMPT_EXPIRY_TIMER', 'SCHEDULER', due), 'EXPIRED');
    expectTo(run(P, 'TERMINATION_PENDING', 'ATTEMPT_EXPIRY_TIMER', 'SCHEDULER', due), 'EXPIRED');
    expectCode(run(P, 'PENDING', 'ATTEMPT_EXPIRY_TIMER', 'SCHEDULER', { ...due, cfConfirmsNotPaid: false }), 'INVALID_STATE_TRANSITION');
    expectCode(run(P, 'PENDING', 'ATTEMPT_EXPIRY_TIMER', 'SCHEDULER', pa()), 'INVALID_STATE_TRANSITION');
  });
  it('L233 late capture never creates an order; refund reason by case (Invariant 3/9, E21)', () => {
    const late = (o: Partial<PaymentCtx>, from: 'PENDING' | 'EXPIRED' = 'EXPIRED') => expectTo(run(P, from, 'LATE_PAYMENT_SUCCESS_WEBHOOK', 'CASHFREE', pa(o)), 'LATE_CAPTURED');
    const r = late({ sessionStatus: 'ABANDONED' });
    expect(r.effects).toEqual(expect.arrayContaining([{ kind: 'REFUND_DUE', reason: 'LATE_CAPTURE' }, { kind: 'EXTERNAL', call: 'CF_REFUND' }, { kind: 'ENQUEUE_WA', message: 'WA2_REFUND' }]));
    expect(kinds(r)).not.toContain('CREATE');
    expect(late({ sessionStatus: 'LOCKED', orderExistsForSession: true, orderPaymentMode: 'COD' }, 'PENDING').effects).toContainEqual({ kind: 'REFUND_DUE', reason: 'SWITCHED_TO_COD_LATE_CAPTURE' });
    expect(late({ purpose: 'DOORSTEP_COD_UPI', sessionStatus: null, codStatus: 'CASH_COLLECTED' }, 'PENDING').effects).toContainEqual({ kind: 'REFUND_DUE', reason: 'DOORSTEP_DUPLICATE_QR' });
    // A PENDING attempt whose session is still AWAITING_PAYMENT is not late.
    expectCode(run(P, 'PENDING', 'LATE_PAYMENT_SUCCESS_WEBHOOK', 'CASHFREE', pa()), 'INVALID_STATE_TRANSITION');
  });
  it('classifyPaymentSuccess routes a capture to the right event', () => {
    expect(classifyPaymentSuccess(pa(), 'PENDING')).toBe('PAYMENT_SUCCESS_WEBHOOK');
    expect(classifyPaymentSuccess(pa({ sessionStatus: 'ABANDONED' }), 'PENDING')).toBe('LATE_PAYMENT_SUCCESS_WEBHOOK');
    expect(classifyPaymentSuccess(pa(), 'TERMINATION_PENDING')).toBe('LATE_PAYMENT_SUCCESS_WEBHOOK');
    expect(classifyPaymentSuccess(pa({ purpose: 'DOORSTEP_COD_UPI', sessionStatus: null, codStatus: 'UPI_QR_PENDING' }), 'PENDING')).toBe('PAYMENT_SUCCESS_WEBHOOK');
    expect(classifyPaymentSuccess(pa({ purpose: 'DOORSTEP_COD_UPI', sessionStatus: null, codStatus: 'CASH_COLLECTED' }), 'PENDING')).toBe('LATE_PAYMENT_SUCCESS_WEBHOOK');
    // A QR captured after an E5 reset (UNCOLLECTED) or a failed delivery (VOIDED_ON_FAILURE) is a duplicate too.
    for (const codStatus of ['UNCOLLECTED', 'VOIDED_ON_FAILURE', 'SETTLED_VIA_PG'] as const) {
      expect(classifyPaymentSuccess(pa({ purpose: 'DOORSTEP_COD_UPI', sessionStatus: null, codStatus }), 'PENDING'), codStatus).toBe('LATE_PAYMENT_SUCCESS_WEBHOOK');
      expectCode(run(P, 'PENDING', 'PAYMENT_SUCCESS_WEBHOOK', 'CASHFREE', pa({ purpose: 'DOORSTEP_COD_UPI', sessionStatus: null, codStatus })), 'INVALID_STATE_TRANSITION');
    }
  });
});
