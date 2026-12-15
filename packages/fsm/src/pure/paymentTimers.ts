// Payment attempt timers (BD-109, owner 2026-12-15, Option A; amends C1:L225, C2:L497, C2:L504).
// Cashfree refuses order_expiry_time <= 15 min (sandbox, 2026-12-15), so the C1 10 m / 5 m windows failed every UPI
// payment. Cashfree now gets 16 min for both purposes; our own attempt keeps C1's 12-minute late-payment buffer
// (expires at 28 min) and recon looks once more a minute before that. One place, so the numbers cannot drift apart.
export type PaymentTimerPurpose = 'CHECKOUT_PREPAID' | 'DOORSTEP_COD_UPI';

export const PAYMENT_TIMERS = {
  /** Minutes Cashfree accepts a payment, counted from create-order (> 15, Cashfree's floor). */
  cfOrderExpiryMin: 16,
  /** C1:L225's gap between Cashfree closing and our attempt expiring (22 - 10), kept. */
  latePaymentBufferMin: 12,
  /** C1's GREATEST(expires_at, attempt.expires_at + 5m) for a checkout under a Class B call. */
  checkoutClassBExtensionMin: 28 + 5,
} as const;

export function attemptExpiryMin(_purpose: PaymentTimerPurpose): number {
  return PAYMENT_TIMERS.cfOrderExpiryMin + PAYMENT_TIMERS.latePaymentBufferMin;
}

/** pg-boss cf-recon offsets in minutes (C2 §7.1 L497 + BD-109's last look at expiry - 1). */
export function reconStepsMin(purpose: PaymentTimerPurpose): number[] {
  const last = attemptExpiryMin(purpose) - 1;
  return purpose === 'DOORSTEP_COD_UPI' ? [last] : [2, 5, 12, 21, last];
}
