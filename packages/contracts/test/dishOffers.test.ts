// BD-160 (owner 2026-12-21): dish offers phase 1 shapes. A code for chosen dishes names its dishes (and may cap a ₹ code
// per order); a dish price cut is ₹ (whole rupees) or 1–90 % off each plate; old rows read without the new fields.
import { describe, expect, it } from 'vitest';
import { AdminCouponBodySchema, AdminDishOfferBodySchema, COUPON_REFUSALS, MenuVariantSchema, PricingBreakdownSchema } from '../src/index.js';

const ITEM = '0194f1a2-0000-7000-8000-000000000001';
const VARIANT = '0194f1a2-0000-7000-8000-000000000002';
const CODE = {
  code: 'BIRYANI50', kind: 'FLAT', amount_paise: 5000, percent_bps: null, max_discount_paise: null, min_subtotal_paise: 0,
  starts_at: '2026-12-22T00:00:00+05:30', ends_at: '2026-12-31T00:00:00+05:30', total_limit: null, per_phone_limit: 1, first_order_only: false, enabled: true,
};
const CUT = { menu_item_id: ITEM, variant_id: null, kind: 'FLAT', amount_paise: 5000, percent_bps: null, max_plates: null, starts_at: CODE.starts_at, ends_at: CODE.ends_at, enabled: true };
const issues = (s: { safeParse: (x: unknown) => { success: boolean; error?: { issues: Array<{ path: PropertyKey[]; message: string }> } } }, x: unknown) =>
  s.safeParse(x).error?.issues.map((i) => [i.path.join('.'), i.message]) ?? [];

describe('codes for chosen dishes (BD-160 c)', () => {
  it('an old body (no applies_to, no dishes) is an all-food code', () => {
    expect(AdminCouponBodySchema.parse(CODE)).toMatchObject({ applies_to: 'ALL_FOOD', dishes: [] });
  });
  it('a chosen-dishes code needs a dish; an all-food code takes none', () => {
    expect(issues(AdminCouponBodySchema, { ...CODE, applies_to: 'DISHES' })).toEqual([['dishes', 'pick at least one dish']]);
    expect(issues(AdminCouponBodySchema, { ...CODE, dishes: [{ menu_item_id: ITEM, variant_id: null }] })).toEqual([['dishes', 'dishes only for a chosen-dishes code']]);
    expect(AdminCouponBodySchema.parse({ ...CODE, applies_to: 'DISHES', dishes: [{ menu_item_id: ITEM, variant_id: VARIANT }] }).dishes).toHaveLength(1);
  });
  it('a ₹ code may carry a cap per order only when it is for chosen dishes', () => {
    const dish = { ...CODE, applies_to: 'DISHES', dishes: [{ menu_item_id: ITEM, variant_id: null }] };
    expect(AdminCouponBodySchema.parse({ ...dish, max_discount_paise: 15000 }).max_discount_paise).toBe(15000);
    expect(issues(AdminCouponBodySchema, { ...CODE, max_discount_paise: 15000 })).toEqual([['amount_paise', '₹ off needs an amount only']]);
  });
  it('refuses a bad dish id and more than 50 dishes', () => {
    expect(AdminCouponBodySchema.safeParse({ ...CODE, applies_to: 'DISHES', dishes: [{ menu_item_id: 'x', variant_id: null }] }).success).toBe(false);
    expect(AdminCouponBodySchema.safeParse({ ...CODE, applies_to: 'DISHES', dishes: Array.from({ length: 51 }, () => ({ menu_item_id: ITEM, variant_id: null })) }).success).toBe(false);
  });
  it('NOT_FOR_THESE_DISHES is a refusal the checkout can show', () => {
    expect(COUPON_REFUSALS).toContain('NOT_FOR_THESE_DISHES');
  });
});

describe('dish price cuts (BD-160 c)', () => {
  it('accepts ₹ off and % off with a plate limit', () => {
    expect(AdminDishOfferBodySchema.parse(CUT).amount_paise).toBe(5000);
    expect(AdminDishOfferBodySchema.parse({ ...CUT, variant_id: VARIANT, kind: 'PERCENT', amount_paise: null, percent_bps: 2000, max_plates: 2 }).max_plates).toBe(2);
  });
  it('each broken field is refused on its own', () => {
    expect(issues(AdminDishOfferBodySchema, { ...CUT, amount_paise: null })).toEqual([['amount_paise', '₹ off needs an amount only']]);
    expect(issues(AdminDishOfferBodySchema, { ...CUT, percent_bps: 1000 })).toEqual([['amount_paise', '₹ off needs an amount only']]);
    expect(issues(AdminDishOfferBodySchema, { ...CUT, kind: 'PERCENT', amount_paise: null, percent_bps: null })).toEqual([['percent_bps', '% off needs a percent']]);
    expect(issues(AdminDishOfferBodySchema, { ...CUT, ends_at: CUT.starts_at })).toEqual([['ends_at', 'end after start']]);
    expect(issues(AdminDishOfferBodySchema, { ...CUT, amount_paise: 5050 })).toEqual([['amount_paise', 'whole rupees']]);
    for (const bad of [{ percent_bps: 99 }, { percent_bps: 9001 }, { max_plates: 0 }, { max_plates: 100 }, { menu_item_id: 'x' }, { extra: 1 }]) {
      expect(AdminDishOfferBodySchema.safeParse({ ...CUT, kind: 'PERCENT', amount_paise: null, percent_bps: 1000, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('old rows read without the new fields (BD-160 j)', () => {
  it('breakdown without offer_discount_paise; menu variant without offer', () => {
    const b = { subtotal_paise: 50000, packaging_fee_paise: 0, delivery_fee_paise: 0, taxable_value_paise: 47619, cgst_paise: 1190, sgst_paise: 1191, round_off_paise: 0, total_paise: 50000, gst_mode: 'INCLUSIVE' };
    expect(PricingBreakdownSchema.parse(b).offer_discount_paise).toBeUndefined();
    expect(PricingBreakdownSchema.safeParse({ ...b, offer_discount_paise: -1 }).success).toBe(false);
    const v = { id: VARIANT, label: 'Full', label_te: null, price_paise: 25000, is_default: true };
    expect(MenuVariantSchema.parse(v).offer).toBeUndefined();
    expect(MenuVariantSchema.parse({ ...v, offer: { price_after_paise: 20000, ends_at: CODE.ends_at } }).offer?.price_after_paise).toBe(20000);
    expect(MenuVariantSchema.safeParse({ ...v, offer: { price_after_paise: 0, ends_at: CODE.ends_at } }).success).toBe(false);
  });
});
