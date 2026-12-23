// Customer order tracking (Slice 2.8a, BD-70): #13 public status, #14 delivery PIN, #16 receipt, #17 rating.
// API:L152-L156; C1 §5 L532-L552 (Decision 2B, Patch #3); NFR §5.3, §6.3 (receipt fields); PRD §5 (rating).
import { z } from 'zod';
import { GST_MODES, KITCHEN_MODES, PAYMENT_MODES, PUBLIC_STAGES } from './enums.js';
import { freeText, PhoneInSchema } from './input.js';
import { AddressRecordSchema } from './dto.js';

export const OrderIdParamsSchema = z.strictObject({ id: z.uuid() });
/** `?t=<status_token>`: 256-bit base64url (C2:L578), so 43 chars; anything else simply never matches. */
export const StatusTokenQuerySchema = z.object({ t: z.string().max(4096).optional() });

/** #13: zero PII, zero PIN (G2, RT-19c). `status` repeats `public_stage` (BD-70 c: C1:L534 hides kitchen states). */
export const PublicStatusResponseSchema = z.strictObject({
  display_code: z.string(),
  status: z.enum(PUBLIC_STAGES),
  public_stage: z.enum(PUBLIC_STAGES),
  kitchen_mode_snapshot: z.enum(KITCHEN_MODES),
  payment_mode: z.enum(PAYMENT_MODES),
  estimated_delivery_min: z.number().int().positive().nullable(),
  items_count: z.number().int().nonnegative(),
  total_paise: z.number().int().positive(),
  rider_first_name: z.string().optional(),
  can_rate: z.boolean(),
  rated_score: z.number().int().min(1).max(5).optional(),
  refund_status: z.string().optional(),
});
export type PublicStatusResponse = z.infer<typeof PublicStatusResponseSchema>;

/** #14 (C2:L578): the PIN is 4 digits (C1:L346). */
/** BD-163: the rider's phone comes with the PIN (cookie-gated #14 only; `?t=` status stays zero-PII, G2). */
export const PinResponseSchema = z.strictObject({ delivery_pin: z.string().regex(/^\d{4}$/), expires_at: z.string(), rider_phone_e164: z.string().regex(/^\+91[6-9]\d{9}$/) });

export const ReceiptLineSchema = z.strictObject({
  name: z.string(), variant_label: z.string(), qty: z.number().int().positive(),
  unit_price_paise: z.number().int().nonnegative(), line_total_paise: z.number().int().nonnegative(),
});
/** #16 two-shape ReceiptDTO (BD-R22, BD-08): `customer` only for a matching order/customer cookie or COUNTER/ADMIN. */
export const ReceiptSchema = z.strictObject({
  invoice_type: z.enum(['TAX_INVOICE', 'BILL_OF_SUPPLY']),
  merchant: z.strictObject({
    legal_name: z.string(), trade_name: z.string(), address_line: z.string(),
    gstin: z.string().optional(), fssai_number: z.string(), sac_code: z.string(), support_phone_e164: z.string(),
  }),
  display_code: z.string(),
  ordered_at: z.string(),
  items: z.array(ReceiptLineSchema),
  subtotal_paise: z.number().int().nonnegative(),
  /** BD-159: present only when a coupon was used; the bill reads food - discount + fees = total. */
  discount_paise: z.number().int().positive().optional(),
  coupon_code: z.string().regex(/^[A-Z0-9]{4,16}$/).optional(),
  /** BD-160 k: present only when dish offers applied; food - dish offers - discount + fees = total. */
  offer_discount_paise: z.number().int().positive().optional(),
  packaging_fee_paise: z.number().int().nonnegative(),
  delivery_fee_paise: z.number().int().nonnegative(),
  taxable_value_paise: z.number().int().nonnegative(),
  cgst_paise: z.number().int().nonnegative(),
  sgst_paise: z.number().int().nonnegative(),
  round_off_paise: z.number().int().min(-50).max(50),
  total_paise: z.number().int().positive(),
  gst_mode: z.enum(GST_MODES),
  payment_mode: z.enum(PAYMENT_MODES),
  utr: z.string().optional(),
  customer: z.strictObject({
    name: z.string(), phone_e164: z.string(), address: z.record(z.string(), z.unknown()),
  }).optional(),
});
export type Receipt = z.infer<typeof ReceiptSchema>;

/** PRD:L303 fixed tag enum. */
export const RATING_TAGS = ['HOT_AND_FRESH', 'TASTY', 'FAST_DELIVERY', 'POLITE_RIDER', 'SPILL_OR_PACKING', 'LATE_DELIVERY', 'WRONG_OR_MISSING_ITEM', 'COLD_FOOD'] as const;
export const RatingBodySchema = z.strictObject({
  rating_score: z.number().int().min(1).max(5),
  rating_tags: z.array(z.enum(RATING_TAGS)).max(4).refine((a) => new Set(a).size === a.length, 'duplicate tag').optional(),
  rating_note: freeText(300).optional(),
});
export const RatingResponseSchema = z.strictObject({ id: z.string(), rating_score: z.number().int(), rated_at: z.string() });
/** PRD:L296 rating window, from `delivered_at`. */
export const RATING_WINDOW_DAYS = 7;

// ---- Slice 2.8b (BD-71): #15 WhatsApp re-login, #18-#20 saved addresses.
/** #15 (API:L154): without `otp` a code is sent; with it the code is checked and ngr_order_sess minted. */
export const ReauthWaBodySchema = z.strictObject({
  phone: PhoneInSchema,
  turnstile_token: z.string().min(1).max(2048),
  otp: z.string().regex(/^\d{6}$/).optional(),
});
export const ReauthWaResponseSchema = z.union([z.strictObject({ status: z.literal('OTP_SENT') }), z.strictObject({ verified: z.literal(true) })]);
export type ReauthWaResponse = z.infer<typeof ReauthWaResponseSchema>;
export const AddressIdParamsSchema = z.strictObject({ addrId: z.uuid() });
/** PRD:L286: at most 3, newest first. */
export const MAX_SAVED_ADDRESSES = 3;
export const AddressesResponseSchema = z.strictObject({ addresses: z.array(AddressRecordSchema).max(MAX_SAVED_ADDRESSES) });
