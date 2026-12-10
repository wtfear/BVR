// BD-04 order creation classification (C1:L279-L280, E24). A Prepaid capture creates a clean ORDER_PLACED
// when the store is OPEN, FORCE_OPEN or CLOSING_SOON: every checkout gate (SELECT_PREPAID, RETRY_PREPAID)
// required OPEN/FORCE_OPEN, so a session reaching capture passed the gate before CLOSING_SOON. A store that
// is fully closed adds STORE_CLOSED; unavailable stock adds STOCK_CONFLICT (E24). COD orders are created
// only behind open-store and valid-stock guards, so any other input is a programming error.
import type { PaymentMode } from '@bvr/contracts/types';
import type { StoreEffectiveState } from '../pure/storeAvailability.js';

export type ExceptionReason = 'STOCK_CONFLICT' | 'STORE_CLOSED';
export type OrderCreation = { state: 'ORDER_PLACED' } | { state: 'EXCEPTION_REVIEW'; reasons: ExceptionReason[] };

const ACCEPTS_CAPTURE: readonly StoreEffectiveState[] = ['OPEN', 'FORCE_OPEN', 'CLOSING_SOON'];

export function exceptionReasons(i: { store: StoreEffectiveState; stockValid: boolean }): ExceptionReason[] {
  const reasons: ExceptionReason[] = [];
  if (!i.stockValid) reasons.push('STOCK_CONFLICT');
  if (!ACCEPTS_CAPTURE.includes(i.store)) reasons.push('STORE_CLOSED');
  return reasons;
}

export function classifyOrderCreation(i: { paymentMode: PaymentMode; store: StoreEffectiveState; stockValid: boolean }): OrderCreation {
  const reasons = exceptionReasons(i);
  if (reasons.length === 0) return { state: 'ORDER_PLACED' };
  if (i.paymentMode === 'COD') throw new Error(`COD order creation reached with ${reasons.join(',')}: guards must refuse first`);
  return { state: 'EXCEPTION_REVIEW', reasons };
}
