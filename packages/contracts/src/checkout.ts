// Group A store, menu, zones and checkout DTOs #1–#6 (API §4.1 L133–L140; Slice 2.6a, BD-67). API §4.1 names
// MenuResponse, CheckoutSummary and AddressInput without defining them; the shapes here are the gap-fills recorded
// in BD-67, built from PRD §3.1–§3.4 (variants, items_snapshot line objects, ETA) and PRD §4.1 (address).
import { z } from 'zod';
import { PricingBreakdownSchema } from './dto.js';
import { ADDRESS_WORD_MINIMUMS } from './address.js';
import { freeText, PhoneInSchema } from './input.js';

// ---- #1
export const StoreAvailabilityResponseSchema = z.strictObject({
  state: z.enum(['OPEN', 'CLOSING_SOON', 'CLOSED_SCHEDULED', 'CLOSED_HOLIDAY', 'FORCE_CLOSED', 'FORCE_OPEN']),
  checkout_allowed: z.boolean(),
  next_open_ist: z.string().optional(),
  active_override: z.strictObject({ mode: z.enum(['FORCE_OPEN', 'FORCE_CLOSED']), expires_at: z.string() }).optional(),
});
export type StoreAvailabilityResponse = z.infer<typeof StoreAvailabilityResponseSchema>;

// ---- #2 (PRD §3.1: only rows available and not archived at all three levels; variants carry the price)
export const MenuVariantSchema = z.strictObject({
  id: z.uuid(), label: z.string(), label_te: z.string().nullable(), price_paise: z.number().int().positive(), is_default: z.boolean(),
  /** BD-160: a live dish price cut, paid online only: the plate price after it, and when the offer ends. */
  offer: z.strictObject({ price_after_paise: z.number().int().positive(), ends_at: z.string() }).optional(),
});
export const MenuItemSchema = z.strictObject({
  id: z.uuid(), name: z.string(), name_te: z.string().nullable(), description: z.string().nullable(), description_te: z.string().nullable(),
  diet_type: z.enum(['VEG', 'NON_VEG', 'EGG']), image_url: z.string().nullable(), prep_time_min: z.number().int(),
  packaging_fee_paise: z.number().int().nonnegative(), variants: z.array(MenuVariantSchema).min(1),
});
export const MenuCategorySchema = z.strictObject({
  id: z.uuid(), name: z.string(), name_te: z.string().nullable(), items: z.array(MenuItemSchema),
});
export const MenuResponseSchema = z.strictObject({
  menu_version: z.number().int().positive(), eta_base_min: z.number().int().positive(), categories: z.array(MenuCategorySchema),
});
export type MenuResponse = z.infer<typeof MenuResponseSchema>;

/** A-27 (BD-08.13): up to six orderable item ids, most ordered in the last 30 days first, topped up in menu order. Ids only (G2). */
export const POPULAR_DISHES_MAX = 6;
export const PopularMenuResponseSchema = z.strictObject({ item_ids: z.array(z.uuid()).max(POPULAR_DISHES_MAX) });
export type PopularMenuResponse = z.infer<typeof PopularMenuResponseSchema>;

// ---- #3
export const PublicZoneSchema = z.strictObject({
  id: z.uuid(), name: z.string(), zone_type: z.string(), delivery_fee_paise: z.number().int(), min_order_value_paise: z.number().int(),
  free_delivery_above_paise: z.number().int().nullable(), est_delivery_min: z.number().int(),
});
export const ZonesResponseSchema = z.strictObject({ zones: z.array(PublicZoneSchema) });

// ---- #4
export const CreateSessionResponseSchema = z.strictObject({
  session_id: z.uuid(), status: z.literal('MENU'), menu_version: z.number().int().positive(), expires_at: z.string(),
});

// ---- #5
export const MAX_CART_LINES = 30;
export const MAX_LINE_QTY = 20;
/** BD-143: a short request for one dish ("extra masala"), printed under it on the KOT and the bill. */
export const MAX_DISH_NOTE = 60;
export const CartBodySchema = z.strictObject({
  items: z.array(z.strictObject({ variant_id: z.uuid(), qty: z.number().int().min(1).max(MAX_LINE_QTY), note: freeText(MAX_DISH_NOTE).optional() })).min(1).max(MAX_CART_LINES)
    .refine((xs) => new Set(xs.map((x) => x.variant_id.toLowerCase())).size === xs.length, { message: 'duplicate variant_id' }),
  special_instructions: freeText(150).optional(),
});
/** PRD §3.2 items_snapshot line object. */
export const CartLineSchema = z.strictObject({
  item_id: z.uuid(), variant_id: z.uuid(), name: z.string(), name_te: z.string().nullable(), variant_label: z.string(),
  variant_label_te: z.string().nullable(), diet_type: z.enum(['VEG', 'NON_VEG', 'EGG']), qty: z.number().int().positive(),
  unit_price_paise: z.number().int().positive(), line_total_paise: z.number().int().positive(),
  /** BD-143: the dish's own note, cleaned; absent when there is none. */
  note: z.string().max(MAX_DISH_NOTE).optional(),
});
export type CartLine = z.infer<typeof CartLineSchema>;
export const CheckoutSummarySchema = z.strictObject({
  session_id: z.uuid(), status: z.string(), menu_version: z.number().int().positive(), lines: z.array(CartLineSchema),
  special_instructions: z.string().nullable(), zone_id: z.uuid().nullable(), pricing: PricingBreakdownSchema,
  /** BD-160: the price when paying online, with the dish offers; absent when no offer applies. */
  online_pricing: PricingBreakdownSchema.optional(),
  eta_min: z.number().int().positive(), eta_label: z.string(), expires_at: z.string(),
});
export type CheckoutSummary = z.infer<typeof CheckoutSummarySchema>;

// ---- #6 (PRD §4.1; lat/lng optional but together; the server fills id and zone_id)
// BD-138 f (owner, 19 Dec 2026): with a map pin the words are optional; without one, the PRD minimums apply.
const WORD_MESSAGE = { house_no: 'required', colony_or_street: 'at least 3 characters', landmark: 'at least 3 characters', area_tag: 'at least 2 characters' } as const;
export const AddressInputSchema = z.strictObject({
  label: z.enum(['Home', 'Work', 'Other']),
  house_no: freeText(40),
  colony_or_street: freeText(80),
  landmark: freeText(80),
  area_tag: freeText(40),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
}).superRefine((a, ctx) => {
  if ((a.lat === undefined) !== (a.lng === undefined)) ctx.addIssue({ code: 'custom', message: 'lat and lng go together', path: ['lat'] });
  if (a.lat !== undefined) return;
  for (const [key, min] of Object.entries(ADDRESS_WORD_MINIMUMS) as Array<[keyof typeof ADDRESS_WORD_MINIMUMS, number]>) {
    if (a[key].trim().length < min) ctx.addIssue({ code: 'custom', message: WORD_MESSAGE[key], path: [key] });
  }
});
export type AddressInput = z.infer<typeof AddressInputSchema>;
export const DetailsBodySchema = z.strictObject({
  customer_name: freeText(60).refine((s) => s.trim().length >= 1, { message: 'required' }),
  phone: PhoneInSchema,
  address: AddressInputSchema,
  /** false is answered 422 DPDP_CONSENT_REQUIRED by the machine guard, not 400. */
  dpdp_consent: z.boolean(),
  dpdp_consent_version: z.string().min(1).max(32).regex(/^[A-Za-z0-9._-]+$/),
  /** BD-R20, RT-07: optional; when sent it must pass siteverify, else 403 TURNSTILE_FAILED. */
  turnstile_token: z.string().min(1).max(2048).optional(),
});
export const DetailsResponseSchema = z.strictObject({
  status: z.literal('PAYMENT_METHOD'), zone_id: z.uuid(), area_tag: z.string(), pricing: PricingBreakdownSchema,
  online_pricing: PricingBreakdownSchema.optional(), // BD-160
  cod_unlocked_via_cookie: z.boolean(),
});
export type DetailsResponse = z.infer<typeof DetailsResponseSchema>;
export const SessionIdParamsSchema = z.strictObject({ sid: z.uuid() });

// ---- #7–#12 (API:L141–L146; BD-68)
export const MenuVersionBodySchema = z.strictObject({ menu_version: z.number().int().positive() });
/** #7 (BD-159): online payment may carry one coupon code; checked and its use reserved when the price is frozen. */
export const PrepaidBodySchema = z.strictObject({ menu_version: z.number().int().positive(), coupon_code: z.string().max(40).optional() });
/** Cloudflare caps a Turnstile response token at 2048 characters. */
export const CodBodySchema = z.strictObject({ menu_version: z.number().int().positive(), turnstile_token: z.string().min(1).max(2048).optional() });
export const CodOtpBodySchema = z.strictObject({ otp: z.string().regex(/^\d{6}$/) });
export const AttemptIdParamsSchema = z.strictObject({ attemptId: z.uuid() });
export const PrepaidResponseSchema = z.strictObject({ attempt_id: z.uuid(), gateway_order_id: z.string(), payment_session_id: z.string(), amount_paise: z.number().int().positive() });
export const PrepaidRetryResponseSchema = z.strictObject({ attempt_id: z.uuid(), gateway_order_id: z.string(), payment_session_id: z.string(), attempt_no: z.number().int().min(1).max(3) });
export const OrderPlacedResponseSchema = z.strictObject({ order_id: z.uuid(), display_code: z.string(), status_token: z.string() });
/** #9 and #11 (API:L143, L145): the order, or the next step the customer has to take. */
export const CodInitResponseSchema = z.union([OrderPlacedResponseSchema, z.strictObject({ status: z.enum(['COD_OTP_PENDING', 'UPI_REQUIRED_FIRST_ORDER']) })]);
export type CodInitResponse = z.infer<typeof CodInitResponseSchema>;
export const PollResponseSchema = z.strictObject({ attempt_status: z.string(), order_id: z.uuid().optional(), status_token: z.string().optional() });
