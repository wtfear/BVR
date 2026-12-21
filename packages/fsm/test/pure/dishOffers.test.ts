// BD-160 (owner 2026-12-21): dish offers phase 1. A price cut is per plate (roundHalfUp for %), never leaves a plate
// under ₹1, the biggest cut wins, "at most N plates" takes the dearest N; a chosen-dishes code works on those plates
// after their cut; an all-food code on the food after all cuts; all discounts together stay ≤ food − ₹1 (b, c, e).
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { computePricing, couponDiscountPaise, dishCouponDiscountPaise, dishOfferCuts, type OfferRule, type PlateLine, type PricingInput } from '../../src/pure/index.js';

const BIRYANI = 'i-biryani';
const KEBAB = 'i-kebab';
const line = (itemId: string, variantId: string, unitPricePaise: number, qty = 1): PlateLine => ({ itemId, variantId, unitPricePaise, qty });
const offer = (o: Partial<OfferRule> & Pick<OfferRule, 'id' | 'itemId'>): OfferRule =>
  ({ variantId: null, kind: 'FLAT', amountPaise: 5000, percentBps: null, maxPlates: null, ...o });

describe('dishOfferCuts: per plate (BD-160 c)', () => {
  it('₹ off each plate, times the plates, on every portion of the dish', () => {
    const r = dishOfferCuts([line(BIRYANI, 'full', 25000, 2), line(BIRYANI, 'half', 15000, 1), line(KEBAB, 'k', 20000)], [offer({ id: 'o1', itemId: BIRYANI })]);
    expect(r.totalPaise).toBe(15000);
    expect(r.lines.map((l) => [l.offerId, l.cutPaise])).toEqual([['o1', 10000], ['o1', 5000], [null, 0]]);
    expect(r.lines[0]!.plates).toEqual([{ unitPricePaise: 20000, qty: 2 }]);
    expect(r.lines[2]!.plates).toEqual([{ unitPricePaise: 20000, qty: 1 }]);
  });

  it('an offer on one portion leaves the other portions alone', () => {
    const r = dishOfferCuts([line(BIRYANI, 'full', 25000), line(BIRYANI, 'half', 15000)], [offer({ id: 'o1', itemId: BIRYANI, variantId: 'full' })]);
    expect(r.lines.map((l) => l.cutPaise)).toEqual([5000, 0]);
  });

  it('% off rounds half up per plate: 12.5% of ₹199.96 is ₹25.00 (2499.5 paise → 2500)', () => {
    const r = dishOfferCuts([line(BIRYANI, 'full', 19996, 3)], [offer({ id: 'o1', itemId: BIRYANI, kind: 'PERCENT', amountPaise: null, percentBps: 1250 })]);
    expect(r.lines[0]!.cutPaise).toBe(7500);
    // 2499.4 paise rounds down
    expect(dishOfferCuts([line(BIRYANI, 'full', 19995)], [offer({ id: 'o1', itemId: BIRYANI, kind: 'PERCENT', amountPaise: null, percentBps: 1250 })]).totalPaise).toBe(2499);
  });

  it('never leaves a plate under ₹1: ₹300 off a ₹250 plate takes ₹249', () => {
    const r = dishOfferCuts([line(BIRYANI, 'full', 25000, 2)], [offer({ id: 'o1', itemId: BIRYANI, amountPaise: 30000 })]);
    expect(r.lines[0]!.cutPaise).toBe(2 * 24900);
    expect(r.lines[0]!.plates).toEqual([{ unitPricePaise: 100, qty: 2 }]);
  });

  it('a ₹1 plate gets nothing, and the line keeps no offer', () => {
    const r = dishOfferCuts([line(BIRYANI, 'full', 100)], [offer({ id: 'o1', itemId: BIRYANI })]);
    expect(r.lines[0]).toEqual({ offerId: null, cutPaise: 0, plates: [{ unitPricePaise: 100, qty: 1 }] });
  });

  it('when two offers fit a plate, the bigger cut wins (on each plate price)', () => {
    const offers = [offer({ id: 'flat', itemId: BIRYANI, amountPaise: 3000 }), offer({ id: 'pct', itemId: BIRYANI, kind: 'PERCENT', amountPaise: null, percentBps: 2000 })];
    const r = dishOfferCuts([line(BIRYANI, 'full', 25000), line(BIRYANI, 'half', 10000)], offers);
    expect(r.lines.map((l) => [l.offerId, l.cutPaise])).toEqual([['pct', 5000], ['flat', 3000]]);
  });

  it('at most N plates: the cut goes on the dearest N plates of that offer, across lines', () => {
    const r = dishOfferCuts([line(BIRYANI, 'half', 15000, 2), line(BIRYANI, 'full', 25000, 2)], [offer({ id: 'o1', itemId: BIRYANI, maxPlates: 3 })]);
    expect(r.lines.map((l) => l.cutPaise)).toEqual([5000, 10000]);
    expect(r.lines[0]!.plates).toEqual([{ unitPricePaise: 10000, qty: 1 }, { unitPricePaise: 15000, qty: 1 }]);
    expect(r.totalPaise).toBe(15000);
  });

  it('at most N plates, exactly N in the cart: every plate gets it', () => {
    expect(dishOfferCuts([line(BIRYANI, 'full', 25000, 2)], [offer({ id: 'o1', itemId: BIRYANI, maxPlates: 2 })]).totalPaise).toBe(10000);
  });

  it('no offers, or no cart line for them: nothing off', () => {
    expect(dishOfferCuts([line(KEBAB, 'k', 20000)], []).totalPaise).toBe(0);
    expect(dishOfferCuts([line(KEBAB, 'k', 20000)], [offer({ id: 'o1', itemId: BIRYANI })]).totalPaise).toBe(0);
  });

  it.each([
    ['amountPaise 0', { amountPaise: 0 }, /amountPaise/],
    ['FLAT without amount', { amountPaise: null }, /FLAT offer without amountPaise/],
    ['percent 0', { kind: 'PERCENT' as const, amountPaise: null, percentBps: 0 }, /bad percentBps/],
    ['percent 10001', { kind: 'PERCENT' as const, amountPaise: null, percentBps: 10001 }, /bad percentBps/],
    ['maxPlates 0', { maxPlates: 0 }, /maxPlates/],
  ])('refuses a broken offer: %s', (_n, bad, msg) => {
    expect(() => dishOfferCuts([line(BIRYANI, 'full', 25000)], [offer({ id: 'o1', itemId: BIRYANI, ...bad })])).toThrow(msg);
  });

  it.each([
    ['price 0', line(BIRYANI, 'full', 0), /unitPricePaise/],
    ['qty 0', line(BIRYANI, 'full', 25000, 0), /qty/],
    ['fractional price', line(BIRYANI, 'full', 250.5), /unitPricePaise/],
  ])('refuses a broken cart line: %s', (_n, bad, msg) => {
    expect(() => dishOfferCuts([bad], [offer({ id: 'o1', itemId: BIRYANI })])).toThrow(msg);
  });

  it('property: every plate keeps ≥ ₹1, plates add up to the qty, cuts add up to the total', () => {
    fc.assert(fc.property(
      fc.array(fc.record({ item: fc.constantFrom(BIRYANI, KEBAB), price: fc.integer({ min: 100, max: 100000 }), qty: fc.integer({ min: 1, max: 9 }) }), { minLength: 1, maxLength: 6 }),
      fc.integer({ min: 1, max: 200000 }), fc.integer({ min: 100, max: 9000 }), fc.option(fc.integer({ min: 1, max: 10 }), { nil: null }),
      (ls, amt, bps, maxPlates) => {
        const lines = ls.map((l, i) => line(l.item, `v${i}`, l.price, l.qty));
        const r = dishOfferCuts(lines, [offer({ id: 'f', itemId: BIRYANI, amountPaise: amt, maxPlates }), offer({ id: 'p', itemId: KEBAB, kind: 'PERCENT', amountPaise: null, percentBps: bps })]);
        let sum = 0;
        r.lines.forEach((c, i) => {
          const l = lines[i]!;
          expect(c.plates.reduce((n, p) => n + p.qty, 0)).toBe(l.qty);
          for (const p of c.plates) expect(p.unitPricePaise).toBeGreaterThanOrEqual(100);
          expect(l.unitPricePaise * l.qty - c.plates.reduce((n, p) => n + p.unitPricePaise * p.qty, 0)).toBe(c.cutPaise);
          sum += c.cutPaise;
        });
        expect(r.totalPaise).toBe(sum);
      }));
  });
});

describe('dishCouponDiscountPaise: a code for chosen dishes (BD-160 c, d, e)', () => {
  const flat = { kind: 'FLAT' as const, amountPaise: 5000, percentBps: null, maxDiscountPaise: null, minSubtotalPaise: 0 };
  const pct = { kind: 'PERCENT' as const, amountPaise: null, percentBps: 1000, maxDiscountPaise: null, minSubtotalPaise: 0 };

  it('₹ off each plate of the chosen dishes', () => {
    expect(dishCouponDiscountPaise(flat, { subtotalPaise: 70000, alreadyOffPaise: 0, plates: [{ unitPricePaise: 25000, qty: 2 }] })).toEqual({ ok: true, discountPaise: 10000 });
  });

  it('works on the plate price after its cut: 10% of ₹200 (₹250 − ₹50)', () => {
    expect(dishCouponDiscountPaise(pct, { subtotalPaise: 25000, alreadyOffPaise: 5000, plates: [{ unitPricePaise: 20000, qty: 1 }] })).toEqual({ ok: true, discountPaise: 2000 });
  });

  it('the cap per order holds, for ₹ codes too', () => {
    expect(dishCouponDiscountPaise({ ...flat, maxDiscountPaise: 7500 }, { subtotalPaise: 100000, alreadyOffPaise: 0, plates: [{ unitPricePaise: 25000, qty: 4 }] })).toEqual({ ok: true, discountPaise: 7500 });
  });

  it('a plate is never taken under ₹1 by the code', () => {
    expect(dishCouponDiscountPaise({ ...flat, amountPaise: 99999 }, { subtotalPaise: 90000, alreadyOffPaise: 0, plates: [{ unitPricePaise: 30000, qty: 1 }] })).toEqual({ ok: true, discountPaise: 29900 });
  });

  it('no chosen dish in the cart: NOT_FOR_THESE_DISHES', () => {
    expect(dishCouponDiscountPaise(flat, { subtotalPaise: 50000, alreadyOffPaise: 0, plates: [] })).toEqual({ ok: false, reason: 'NOT_FOR_THESE_DISHES' });
  });

  it('the minimum is judged on the food at menu prices, before any cut (d)', () => {
    const rule = { ...flat, minSubtotalPaise: 60000 };
    expect(dishCouponDiscountPaise(rule, { subtotalPaise: 60000, alreadyOffPaise: 20000, plates: [{ unitPricePaise: 20000, qty: 1 }] }).ok).toBe(true);
    expect(dishCouponDiscountPaise(rule, { subtotalPaise: 59999, alreadyOffPaise: 0, plates: [{ unitPricePaise: 20000, qty: 1 }] })).toEqual({ ok: false, reason: 'BELOW_MINIMUM', shortfallPaise: 1 });
  });

  it('all discounts together stay ≤ food − ₹1 (e)', () => {
    // food ₹300, ₹249 already off by cuts: the code may take at most ₹50
    expect(dishCouponDiscountPaise({ ...flat, amountPaise: 99999 }, { subtotalPaise: 30000, alreadyOffPaise: 24900, plates: [{ unitPricePaise: 30000, qty: 1 }] })).toEqual({ ok: true, discountPaise: 5000 });
    expect(dishCouponDiscountPaise(flat, { subtotalPaise: 30000, alreadyOffPaise: 29900, plates: [{ unitPricePaise: 100, qty: 1 }] })).toEqual({ ok: false, reason: 'NOTHING_TO_DISCOUNT' });
  });
});

describe('couponDiscountPaise after dish cuts (BD-160 b, e)', () => {
  const pct = { kind: 'PERCENT' as const, amountPaise: null, percentBps: 1000, maxDiscountPaise: null, minSubtotalPaise: 50000 };
  it('an all-food % code works on the food after the cuts; its minimum on the food before them', () => {
    expect(couponDiscountPaise(pct, 50000, 10000)).toEqual({ ok: true, discountPaise: 4000 });
  });
  it('a ₹ code is trimmed so the food keeps ₹1 after the cuts', () => {
    expect(couponDiscountPaise({ kind: 'FLAT', amountPaise: 50000, percentBps: null, maxDiscountPaise: null, minSubtotalPaise: 0 }, 50000, 30000)).toEqual({ ok: true, discountPaise: 19900 });
  });
  it('refuses a broken cut amount', () => {
    expect(() => couponDiscountPaise(pct, 50000, -1)).toThrow(/alreadyOffPaise/);
  });
});

describe('computePricing with dish offers (BD-160 b, d, e, f)', () => {
  const ZONE = { deliveryFeePaise: 3000, minOrderValuePaise: 16000, freeDeliveryAbovePaise: 45000 };
  const LIMITS = { maxOrderValuePaise: 500000, maxCodOrderValuePaise: 150000 };
  const input = (subtotal: number, offer: number, coupon = 0): PricingInput => ({
    lines: [{ unitPricePaise: subtotal, qty: 1, packagingFeePaise: 0 }], zone: ZONE, limits: LIMITS, tax: { gstMode: 'INCLUSIVE', gstRateBps: 500 }, discountPaise: coupon, offerDiscountPaise: offer,
  });
  const ok = (i: PricingInput) => { const p = computePricing(i); if (!p.ok) throw new Error(p.code); return p.breakdown; };

  it('takes the cuts and the coupon off the food, GST after both', () => {
    const b = ok(input(50000, 5000, 4500));
    expect(b).toMatchObject({ subtotal_paise: 50000, offer_discount_paise: 5000, discount_paise: 4500, delivery_fee_paise: 0, total_paise: 40500 });
    expect(b.taxable_value_paise + b.cgst_paise + b.sgst_paise + b.round_off_paise).toBe(40500);
    expect(b.cgst_paise + b.sgst_paise).toBe(1929); // 40500 × 500 / 10500 = 1928.57 → 1929
  });
  it('free delivery and the shop minimum use the food at menu prices (d)', () => {
    expect(ok(input(45000, 40000)).delivery_fee_paise).toBe(0);
    expect(computePricing(input(16000, 15000)).ok).toBe(true);
  });
  it('no offer reads 0', () => {
    expect(ok({ ...input(30000, 0), offerDiscountPaise: undefined }).offer_discount_paise).toBe(0);
  });
  it('cuts + coupon may reach food − ₹1, not one paisa more (e)', () => {
    expect(ok(input(30000, 20000, 9900)).total_paise).toBe(100 + 3000);
    expect(() => computePricing(input(30000, 20000, 9901))).toThrow(/discount 29901 not below subtotal 30000 - 100/);
  });
  it('refuses a broken offer amount', () => {
    expect(() => computePricing(input(30000, -1))).toThrow(/offerDiscountPaise/);
    expect(() => computePricing(input(30000, 0.5))).toThrow(/offerDiscountPaise/);
  });
});
