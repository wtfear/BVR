// BD-159 (owner 2026-12-21): coupon codes. Money rules live in fsm pure couponDiscountPaise; these are the shapes.
import { z } from 'zod';
import { PricingBreakdownSchema } from './dto.js';
import { COUPON_KINDS } from './enums.js';

const CODE = /^[A-Z0-9]{4,16}$/;
/** Trimmed and upper-cased; null when it is not 4–16 letters or digits. */
export function normalizeCouponCode(raw: string): string | null {
  const c = raw.trim().toUpperCase();
  return CODE.test(c) ? c : null;
}
const codeField = z.string().max(40).transform((s, ctx) => {
  const c = normalizeCouponCode(s);
  if (c === null) { ctx.addIssue({ code: 'custom', message: '4 to 16 letters or digits' }); return z.NEVER; }
  return c;
});

/** Why a code cannot be used on this checkout (COUPON_NOT_VALID details.reason). */
export const COUPON_REFUSALS = ['NOT_FOUND', 'NOT_STARTED', 'ENDED', 'BELOW_MINIMUM', 'USED_UP', 'ALREADY_USED', 'FIRST_ORDER_ONLY', 'ONLINE_ONLY', 'NOTHING_TO_DISCOUNT', 'DETAILS_FIRST'] as const;
export type CouponRefusal = (typeof COUPON_REFUSALS)[number];

const rupees = z.number().int().positive().max(5_000_00).refine((p) => p % 100 === 0, 'whole rupees');
const when = z.iso.datetime({ offset: true });

const couponFields = {
  code: codeField,
  kind: z.enum(COUPON_KINDS),
  amount_paise: rupees.nullable(),
  percent_bps: z.number().int().min(100).max(9000).nullable(),
  max_discount_paise: rupees.nullable(),
  min_subtotal_paise: z.number().int().min(0).max(5_000_00).refine((p) => p % 100 === 0, 'whole rupees'),
  starts_at: when,
  ends_at: when,
  total_limit: z.number().int().min(1).max(100_000).nullable(),
  per_phone_limit: z.number().int().min(1).max(100),
  first_order_only: z.boolean(),
  enabled: z.boolean(),
};

/** #A-33 create / A-34 change body. FLAT: amount only. PERCENT: percent (1–90 %), cap optional. */
export const AdminCouponBodySchema = z.strictObject(couponFields).superRefine((c, ctx) => {
  if (c.kind === 'FLAT' && (c.amount_paise === null || c.percent_bps !== null || c.max_discount_paise !== null)) ctx.addIssue({ code: 'custom', path: ['amount_paise'], message: '₹ off needs an amount only' });
  if (c.kind === 'PERCENT' && (c.percent_bps === null || c.amount_paise !== null)) ctx.addIssue({ code: 'custom', path: ['percent_bps'], message: '% off needs a percent' });
  if (!(Date.parse(c.ends_at) > Date.parse(c.starts_at))) ctx.addIssue({ code: 'custom', path: ['ends_at'], message: 'end after start' });
});
export const AdminCouponSchema = z.strictObject({
  id: z.uuid(), ...couponFields, code: z.string(), used_count: z.number().int().nonnegative(), created_at: z.string(),
});
export const AdminCouponListSchema = z.strictObject({ coupons: z.array(AdminCouponSchema) });

/** A-31: check a code against this checkout session (nothing is held until online payment is chosen). */
export const CouponCheckBodySchema = z.strictObject({ code: codeField });
export const CouponCheckResponseSchema = z.strictObject({ code: z.string(), discount_paise: z.number().int().positive(), pricing: PricingBreakdownSchema });

export type AdminCouponBody = z.infer<typeof AdminCouponBodySchema>;
export type AdminCoupon = z.infer<typeof AdminCouponSchema>;
export type CouponCheckResponse = z.infer<typeof CouponCheckResponseSchema>;
