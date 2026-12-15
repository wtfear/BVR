// BD-109 (owner 2026-12-15, Option A) amends C1:L225 / C2:L497 / C2:L504: the Cashfree sandbox refuses
// order_expiry_time <= 15 min ("Expiry time should be more than 15 min and less than 30 days", checked live
// 2026-12-15: 5/10/14/15 min -> 400 order_expiry_time_invalid, 16/20 min -> 200). The 10 m / 5 m windows failed every
// UPI payment. The rules below are the reasons behind the numbers, so a later edit cannot break one silently.
import { describe, expect, it } from 'vitest';
import { PAYMENT_TIMERS, attemptExpiryMin, reconStepsMin } from '../../src/pure/paymentTimers.js';

const purposes = ['CHECKOUT_PREPAID', 'DOORSTEP_COD_UPI'] as const;

describe('payment timers (BD-109)', () => {
  it('asks Cashfree for a window it accepts: more than 15 minutes, less than 30 days', () => {
    expect(PAYMENT_TIMERS.cfOrderExpiryMin).toBe(16);
    expect(PAYMENT_TIMERS.cfOrderExpiryMin).toBeGreaterThan(15);
    expect(PAYMENT_TIMERS.cfOrderExpiryMin).toBeLessThan(30 * 24 * 60);
  });

  it('keeps the 12-minute late-payment buffer after Cashfree stops taking money: attempts expire at 28 min', () => {
    for (const p of purposes) {
      expect(attemptExpiryMin(p)).toBe(28);
      expect(attemptExpiryMin(p) - PAYMENT_TIMERS.cfOrderExpiryMin).toBe(PAYMENT_TIMERS.latePaymentBufferMin);
    }
    expect(PAYMENT_TIMERS.latePaymentBufferMin).toBe(12); // C1:L225's 22 - 10
  });

  it('reconciles at +2, +5, +12, +21 and +27 min for checkout, +27 min for the doorstep QR', () => {
    expect(reconStepsMin('CHECKOUT_PREPAID')).toEqual([2, 5, 12, 21, 27]);
    expect(reconStepsMin('DOORSTEP_COD_UPI')).toEqual([27]);
  });

  it('every schedule rises strictly and its last check lands one minute before the attempt expires', () => {
    for (const p of purposes) {
      const s = reconStepsMin(p);
      for (let i = 1; i < s.length; i++) expect(s[i]!).toBeGreaterThan(s[i - 1]!);
      expect(s.at(-1)).toBe(attemptExpiryMin(p) - 1);
      expect(s.at(-1)!).toBeGreaterThan(PAYMENT_TIMERS.cfOrderExpiryMin); // one look after Cashfree has closed the order
    }
  });

  it('a checkout under a Class B call outlives its attempt by 5 minutes (C1 GREATEST(expires_at, attempt + 5m))', () => {
    expect(PAYMENT_TIMERS.checkoutClassBExtensionMin).toBe(attemptExpiryMin('CHECKOUT_PREPAID') + 5);
    expect(PAYMENT_TIMERS.checkoutClassBExtensionMin).toBe(33);
  });
});
