// BD-159 (owner 2026-12-21): coupon codes. Codes are letters and digits, 4–16, not case-sensitive (stored upper case);
// ₹ off or % off up to a cap; IST windows; limits; look of the refusal reasons the checkout shows.
import { describe, expect, it } from 'vitest';
import { AdminCouponBodySchema, COUPON_REFUSALS, CouponCheckBodySchema, ERROR_CATALOG, normalizeCouponCode, PricingBreakdownSchema } from '../src/index.js';

const FLAT = {
  code: 'NEWYEAR100', kind: 'FLAT', amount_paise: 10000, percent_bps: null, max_discount_paise: null, min_subtotal_paise: 60000,
  starts_at: '2026-12-31T18:00:00+05:30', ends_at: '2027-01-02T00:00:00+05:30', total_limit: 200, per_phone_limit: 1, first_order_only: false, enabled: true,
};

describe('coupon codes (BD-159)', () => {
  it('a code is trimmed and upper-cased; letters and digits only, 4 to 16', () => {
    expect(normalizeCouponCode('  newyear100 ')).toBe('NEWYEAR100');
    for (const bad of ['NY1', 'A'.repeat(17), 'NEW YEAR', 'NEW-YEAR', 'నూతన', '']) expect(normalizeCouponCode(bad), bad).toBeNull();
    expect(CouponCheckBodySchema.parse({ code: ' newyear100 ' })).toEqual({ code: 'NEWYEAR100' });
    expect(CouponCheckBodySchema.safeParse({ code: 'NEW YEAR' }).success).toBe(false);
  });

  it('the Admin saves ₹ off or % off with a cap, and nothing half-filled', () => {
    expect(AdminCouponBodySchema.parse(FLAT).code).toBe('NEWYEAR100');
    expect(AdminCouponBodySchema.parse({ ...FLAT, code: 'diwali10', kind: 'PERCENT', amount_paise: null, percent_bps: 1000, max_discount_paise: 15000 }).code).toBe('DIWALI10');
    const refused = [
      { ...FLAT, amount_paise: null }, // ₹ off without an amount
      { ...FLAT, percent_bps: 1000 }, // ₹ off with a percent
      { ...FLAT, kind: 'PERCENT', amount_paise: null, percent_bps: null }, // % off without a percent
      { ...FLAT, kind: 'PERCENT', amount_paise: null, percent_bps: 9001 }, // more than 90 %
      { ...FLAT, amount_paise: 0 },
      { ...FLAT, amount_paise: 10050 }, // whole rupees only
      { ...FLAT, ends_at: FLAT.starts_at },
      { ...FLAT, starts_at: '2026-12-31T18:00:00' }, // no zone
      { ...FLAT, per_phone_limit: 0 },
      { ...FLAT, total_limit: 0 },
      { ...FLAT, discount_on_delivery: true }, // unknown field
    ];
    for (const b of refused) expect(AdminCouponBodySchema.safeParse(b).success, JSON.stringify(b)).toBe(false);
  });

  // Mutation pass 2026-12-21: every half-filled shape is refused on its own, and the error points at the field to fix.
  it('each half-filled shape is refused on its own field with words the Admin can read', () => {
    const issue = (b: unknown) => { const r = AdminCouponBodySchema.safeParse(b); expect(r.success, JSON.stringify(b)).toBe(false); return !r.success && r.error.issues.map((i) => [i.path.join('.'), i.message]); };
    const PCT = { ...FLAT, kind: 'PERCENT', amount_paise: null, percent_bps: 1000, max_discount_paise: 15000 };
    expect(issue({ ...FLAT, amount_paise: null })).toEqual([['amount_paise', '₹ off needs an amount only']]);
    expect(issue({ ...FLAT, percent_bps: 1000 })).toEqual([['amount_paise', '₹ off needs an amount only']]);
    expect(issue({ ...FLAT, max_discount_paise: 5000 })).toEqual([['amount_paise', '₹ off needs an amount only']]);
    expect(issue({ ...PCT, percent_bps: null })).toEqual([['percent_bps', '% off needs a percent']]);
    expect(issue({ ...PCT, amount_paise: 10000 })).toEqual([['percent_bps', '% off needs a percent']]);
    expect(issue({ ...FLAT, ends_at: '2026-12-31T17:59:59+05:30' })).toEqual([['ends_at', 'end after start']]);
    expect(issue({ ...FLAT, min_subtotal_paise: 60050 })).toEqual([['min_subtotal_paise', 'whole rupees']]);
    expect(issue({ ...FLAT, code: 'NEW YEAR' })).toEqual([['code', '4 to 16 letters or digits']]);
    expect(AdminCouponBodySchema.parse({ ...FLAT, min_subtotal_paise: 0 }).min_subtotal_paise).toBe(0);
    expect(AdminCouponBodySchema.parse({ ...PCT, max_discount_paise: null }).max_discount_paise).toBeNull(); // no cap is allowed
  });

  it('COUPON_NOT_VALID is a 422 the customer can act on, and every reason has words', () => {
    expect(ERROR_CATALOG.COUPON_NOT_VALID).toMatchObject({ http: 422, retryable: false });
    expect(COUPON_REFUSALS).toEqual(['NOT_FOUND', 'NOT_STARTED', 'ENDED', 'BELOW_MINIMUM', 'USED_UP', 'ALREADY_USED', 'FIRST_ORDER_ONLY', 'ONLINE_ONLY', 'NOTHING_TO_DISCOUNT', 'DETAILS_FIRST', 'NOT_FOR_THESE_DISHES']);
  });

  it('an old breakdown without a discount still reads; a new one carries it', () => {
    const old = { subtotal_paise: 50000, packaging_fee_paise: 0, delivery_fee_paise: 0, taxable_value_paise: 47619, cgst_paise: 1190, sgst_paise: 1191, round_off_paise: 0, total_paise: 50000, gst_mode: 'INCLUSIVE' };
    expect(PricingBreakdownSchema.parse(old).discount_paise).toBeUndefined();
    expect(PricingBreakdownSchema.parse({ ...old, discount_paise: 10000 }).discount_paise).toBe(10000);
    expect(PricingBreakdownSchema.safeParse({ ...old, discount_paise: -1 }).success).toBe(false);
  });
});
