// BD-159 (owner 2026-12-21): coupon discount on the food subtotal only, never more than subtotal − ₹1; minimum order,
// free delivery and the coupon minimum use the subtotal BEFORE the discount; GST after the discount (s.15(3)(a)).
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { computePricing, couponDiscountPaise, type PricingInput } from '../../src/pure/index.js';

const ZONE = { deliveryFeePaise: 3000, minOrderValuePaise: 16000, freeDeliveryAbovePaise: 45000 };
const LIMITS = { maxOrderValuePaise: 500000, maxCodOrderValuePaise: 150000 };
const input = (subtotal: number, discount: number, gstMode: PricingInput['tax']['gstMode'] = 'INCLUSIVE', packaging = 0): PricingInput => ({
  lines: [{ unitPricePaise: subtotal, qty: 1, packagingFeePaise: packaging }], zone: ZONE, limits: LIMITS, tax: { gstMode, gstRateBps: 500 }, discountPaise: discount,
});
const ok = (i: PricingInput) => {
  const p = computePricing(i);
  if (!p.ok) throw new Error(p.code);
  return p.breakdown;
};

describe('couponDiscountPaise (BD-159 a)', () => {
  const flat = { kind: 'FLAT' as const, amountPaise: 10000, percentBps: null, maxDiscountPaise: null, minSubtotalPaise: 60000 };
  const pct = { kind: 'PERCENT' as const, amountPaise: null, percentBps: 1000, maxDiscountPaise: 15000, minSubtotalPaise: 0 };

  it('₹ off applies from the minimum exactly, not ₹0.01 below it', () => {
    expect(couponDiscountPaise(flat, 60000)).toEqual({ ok: true, discountPaise: 10000 });
    expect(couponDiscountPaise(flat, 59999)).toEqual({ ok: false, reason: 'BELOW_MINIMUM', shortfallPaise: 1 });
  });
  it('% off rounds half up and stops at the cap', () => {
    expect(couponDiscountPaise(pct, 12345)).toEqual({ ok: true, discountPaise: 1235 }); // 1234.5 → 1235
    expect(couponDiscountPaise(pct, 150000)).toEqual({ ok: true, discountPaise: 15000 });
    expect(couponDiscountPaise(pct, 200000)).toEqual({ ok: true, discountPaise: 15000 });
  });
  it('never more than the subtotal minus ₹1', () => {
    expect(couponDiscountPaise({ ...flat, minSubtotalPaise: 0, amountPaise: 50000 }, 30000)).toEqual({ ok: true, discountPaise: 29900 });
    expect(couponDiscountPaise({ ...flat, minSubtotalPaise: 0, amountPaise: 50000 }, 100)).toEqual({ ok: false, reason: 'NOTHING_TO_DISCOUNT' });
  });
  it('refuses a rule that is not whole', () => {
    expect(() => couponDiscountPaise({ ...flat, amountPaise: null }, 70000)).toThrow(RangeError);
    expect(() => couponDiscountPaise({ ...pct, percentBps: 10001 }, 70000)).toThrow(RangeError);
  });
});

describe('computePricing with a discount (BD-159 a, b)', () => {
  it('no discount gives exactly the old breakdown, with discount 0', () => {
    const before = computePricing({ ...input(50000, 0), discountPaise: undefined });
    expect(before.ok && before.breakdown.discount_paise).toBe(0);
    expect(ok(input(50000, 0))).toEqual(before.ok && before.breakdown);
  });

  it('INCLUSIVE: the discount comes off the food before GST is taken out of the total', () => {
    const b = ok(input(60000, 10000));
    // food 600 − 100 + delivery 0 (600 ≥ 450 free threshold, judged before the discount) = 500
    expect(b).toMatchObject({ subtotal_paise: 60000, discount_paise: 10000, delivery_fee_paise: 0, total_paise: 50000 });
    expect(b.taxable_value_paise + b.cgst_paise + b.sgst_paise + b.round_off_paise).toBe(b.total_paise);
    expect(b.cgst_paise + b.sgst_paise).toBe(2381); // 50000 × 500 / 10500 = 2380.95 → 2381
  });

  it('EXCLUSIVE: GST is added on the discounted amount', () => {
    const b = ok(input(60000, 10000, 'EXCLUSIVE'));
    expect(b.cgst_paise + b.sgst_paise).toBe(2500);
    expect(b.total_paise).toBe(52500);
  });

  it('packaging and delivery are never discounted', () => {
    const b = ok({ ...input(20000, 5000, 'INCLUSIVE', 1000) });
    expect(b).toMatchObject({ packaging_fee_paise: 1000, delivery_fee_paise: 3000, total_paise: 20000 - 5000 + 1000 + 3000 });
  });

  it('minimum order and free delivery are judged before the discount', () => {
    expect(computePricing(input(16000, 5000)).ok).toBe(true); // 160 meets the 160 minimum though 110 is paid for food
    expect(ok(input(45000, 10000)).delivery_fee_paise).toBe(0); // 450 reaches free delivery although 350 is paid
  });

  it('refuses a discount that is not whole paise or not below the subtotal', () => {
    expect(() => computePricing(input(30000, -1))).toThrow(RangeError);
    expect(() => computePricing(input(30000, 1.5))).toThrow(RangeError);
    expect(() => computePricing(input(30000, 29901))).toThrow(RangeError);
  });

  it('any cart and any allowed discount: whole paise, total = food − discount + fees (INCLUSIVE), parts add up', () => {
    fc.assert(fc.property(fc.integer({ min: 16000, max: 400000 }), fc.integer({ min: 0, max: 10000 }), fc.constantFrom('INCLUSIVE', 'EXCLUSIVE', 'COMPOSITION', 'UNREGISTERED' as const),
      (subtotal, d, mode) => {
        const discount = Math.min(d, subtotal - 100);
        const b = ok(input(subtotal, discount, mode));
        expect(b.taxable_value_paise + b.cgst_paise + b.sgst_paise + b.round_off_paise).toBe(b.total_paise);
        if (mode !== 'EXCLUSIVE') expect(b.total_paise).toBe(subtotal - discount + b.packaging_fee_paise + b.delivery_fee_paise);
        for (const v of Object.values(b)) if (typeof v === 'number') expect(Number.isSafeInteger(v)).toBe(true);
      }));
  });
});

// Mutation pass 2026-12-21 (Stryker node group): exact edges and the named errors for bad rules.
describe('coupon edges and refusals by name (BD-159 a)', () => {
  const pct = (percentBps: number | null, maxDiscountPaise: number | null = null) =>
    ({ kind: 'PERCENT' as const, amountPaise: null, percentBps, maxDiscountPaise, minSubtotalPaise: 0 });
  const flat = (amountPaise: number | null) => ({ kind: 'FLAT' as const, amountPaise, percentBps: null, maxDiscountPaise: null, minSubtotalPaise: 0 });

  it('a discount of exactly food − ₹1 is allowed; one paisa more is refused', () => {
    expect(ok(input(30000, 29900)).total_paise).toBe(100 + 3000); // ₹1 of food + delivery
    expect(() => computePricing(input(30000, 29901))).toThrow(/discount 29901 not below subtotal 30000 - 100/);
  });
  it('% off: 0.01 % and 100 % are the edges; 0, 10001, fractions and null are refused by name', () => {
    expect(couponDiscountPaise(pct(1), 1_000_000)).toEqual({ ok: true, discountPaise: 100 });
    expect(couponDiscountPaise(pct(10000), 30000)).toEqual({ ok: true, discountPaise: 29900 }); // 100 % still leaves ₹1
    for (const bad of [0, 10001, 1.5, null]) expect(() => couponDiscountPaise(pct(bad), 30000), String(bad)).toThrow(/bad percentBps/);
  });
  it('% off with no cap is not capped; a cap of 0 is refused by name', () => {
    expect(couponDiscountPaise(pct(5000), 200000)).toEqual({ ok: true, discountPaise: 100000 });
    expect(() => couponDiscountPaise(pct(5000, 0), 200000)).toThrow(/maxDiscountPaise/);
  });
  it('₹ off: a missing or zero amount is refused by name', () => {
    expect(() => couponDiscountPaise(flat(null), 30000)).toThrow(/FLAT coupon without amountPaise/);
    expect(() => couponDiscountPaise(flat(0), 30000)).toThrow(/amountPaise must be/);
  });
  it('a bad subtotal or minimum is refused by name', () => {
    expect(() => couponDiscountPaise(flat(100), 0)).toThrow(/subtotal must be/);
    expect(() => couponDiscountPaise({ ...flat(100), minSubtotalPaise: -1 }, 30000)).toThrow(/minSubtotalPaise must be/);
  });
});

describe('computePricing names the bad input (mutation pass 2026-12-21)', () => {
  const base = input(30000, 0);
  const cases: [string, PricingInput, RegExp][] = [
    ['unit price', { ...base, lines: [{ unitPricePaise: 0, qty: 1, packagingFeePaise: 0 }] }, /lines\[0\]\.unitPricePaise/],
    ['qty', { ...base, lines: [{ unitPricePaise: 100, qty: 0, packagingFeePaise: 0 }] }, /lines\[0\]\.qty/],
    ['packaging', { ...base, lines: [{ unitPricePaise: 100, qty: 1, packagingFeePaise: -1 }] }, /lines\[0\]\.packagingFeePaise/],
    ['packaging total', { ...base, lines: [{ unitPricePaise: 100, qty: 1, packagingFeePaise: 0.5 }] }, /lines\[0\]\.packagingFeePaise/],
    ['delivery fee', { ...base, zone: { ...ZONE, deliveryFeePaise: -1 } }, /zone\.deliveryFeePaise/],
    ['minimum', { ...base, zone: { ...ZONE, minOrderValuePaise: -1 } }, /zone\.minOrderValuePaise/],
    ['max order', { ...base, limits: { ...LIMITS, maxOrderValuePaise: -1 } }, /limits\.maxOrderValuePaise/],
    ['max COD', { ...base, limits: { ...LIMITS, maxCodOrderValuePaise: -1 } }, /limits\.maxCodOrderValuePaise/],
    ['discount', input(30000, -1), /discountPaise/],
  ];
  it.each(cases)('%s', (_n, i, msg) => { expect(() => computePricing(i)).toThrow(msg); });
});
