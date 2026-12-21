// DTOs (Slice 1.7). API §5 (API:L233-282) verbatim, PRD §4.1 address (PRD:L271-285), the error envelope
// (API §3), and BD-08.1-3. Other per-route DTOs are added with their routes in Slice 2 (BD-08.x first).
import { z } from 'zod';
import { ERROR_CATALOG, type ErrorCode } from './errors.js';
import { ADDRESS_WORD_MINIMUMS } from './address.js';
import { PAYMENT_MODES, PUBLIC_STAGES } from './enums.js';

// ---- API §5, verbatim (z.string().uuid()/datetime() kept as written; zod 4 still supports them).
export const PricingBreakdownSchema = z.object({
  subtotal_paise: z.number().int().nonnegative(),
  discount_paise: z.number().int().nonnegative().optional(), // BD-159: coupon on the food; absent on rows priced before 0011
  offer_discount_paise: z.number().int().nonnegative().optional(), // BD-160: dish price cuts (online only); absent before 0012
  packaging_fee_paise: z.number().int().nonnegative(),
  delivery_fee_paise: z.number().int().nonnegative(),
  taxable_value_paise: z.number().int().nonnegative(),
  cgst_paise: z.number().int().nonnegative(),
  sgst_paise: z.number().int().nonnegative(),
  round_off_paise: z.number().int().min(-50).max(50),
  total_paise: z.number().int().positive(),
  gst_mode: z.enum(['INCLUSIVE', 'EXCLUSIVE', 'COMPOSITION', 'UNREGISTERED']),
});

export const CompleteOfflineHandoverInputSchema = z.object({
  expected_assignment_version: z.number().int().positive(),
  cash_collected: z.boolean(),
  otp: z.string().regex(/^\d{4}$/),
  offline_recorded_at: z.string().datetime(),
});

export const ShiftSettlementInputSchema = z.object({
  rider_id: z.string().uuid(),
  expected_paise: z.number().int().nonnegative(),
  actual_collected_paise: z.number().int().nonnegative(),
  discrepancy_note: z.string().trim().min(5).max(300).optional(),
}).refine(
  (d) => d.actual_collected_paise === d.expected_paise || Boolean(d.discrepancy_note),
  { message: 'discrepancy_note is required when actual differs from expected', path: ['discrepancy_note'] }
);

export const GstReportExportRowSchema = z.object({
  invoice_date_ist: z.string(),
  display_code: z.string(),
  invoice_type: z.enum(['TAX_INVOICE', 'BILL_OF_SUPPLY']),
  sac_code: z.literal('996331'),
  payment_mode: z.enum(['PREPAID', 'COD']),
  subtotal_inr: z.string(),
  delivery_fee_inr: z.string(),
  taxable_value_inr: z.string(),
  cgst_inr: z.string(),
  sgst_inr: z.string(),
  round_off_inr: z.string(),
  total_inr: z.string(),
});

// ---- API §3 error envelope.
const codes = Object.keys(ERROR_CATALOG) as [ErrorCode, ...ErrorCode[]];
export const ErrorEnvelopeSchema = z.strictObject({
  error: z.strictObject({
    code: z.enum(codes),
    message: z.string(),
    retryable: z.boolean(),
    details: z.record(z.string(), z.unknown()).optional(),
    request_id: z.string(),
  }),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;
export function errorEnvelope(code: ErrorCode, requestId: string, details?: Record<string, unknown>): ErrorEnvelope {
  const c = ERROR_CATALOG[code];
  return { error: { code, message: c.message, retryable: c.retryable, ...(details ? { details } : {}), request_id: requestId } };
}

// ---- PRD §4.1 structured address (saved_addresses_json entries, ≤ 3).
export const AddressRecordSchema = z.strictObject({
  id: z.uuid(),
  label: z.enum(['Home', 'Work', 'Other']),
  house_no: z.string().trim().max(40),
  colony_or_street: z.string().trim().max(80),
  landmark: z.string().trim().max(80),
  area_tag: z.string().min(1),
  zone_id: z.uuid(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
}).superRefine((a, ctx) => {
  // the PRD minimums hold for an address without a pin (BD-138 f)
  if (a.lat !== undefined) return;
  for (const key of ['house_no', 'colony_or_street', 'landmark'] as const) {
    if (a[key].length < ADDRESS_WORD_MINIMUMS[key]) ctx.addIssue({ code: 'custom', message: `at least ${ADDRESS_WORD_MINIMUMS[key]} characters`, path: [key] });
  }
});
export type AddressRecord = z.infer<typeof AddressRecordSchema>;

// ---- BD-08.1 GET /api/customer/me (phone always masked; never the E.164 number).
export const CustomerMeResponseSchema = z.strictObject({
  customer_id: z.uuid(),
  name: z.string().nullable(),
  phone_masked: z.string().regex(/^\+91\*{6}\d{4}$/),
  saved_addresses: z.array(AddressRecordSchema).max(3),
  cod_eligible: z.boolean(),
});
export type CustomerMeResponse = z.infer<typeof CustomerMeResponseSchema>;

// ---- BD-08.2 GET /api/customer/orders (own orders only; no address, no PIN).
export const CustomerOrdersQuerySchema = z.strictObject({
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(20).default(20),
});
export const CustomerOrderSummarySchema = z.strictObject({
  order_id: z.uuid(),
  display_code: z.string(),
  created_at: z.iso.datetime({ offset: true }),
  public_stage: z.enum(PUBLIC_STAGES),
  total_paise: z.number().int().positive(),
  payment_mode: z.enum(PAYMENT_MODES),
});
export const CustomerOrdersResponseSchema = z.strictObject({
  items: z.array(CustomerOrderSummarySchema).max(20),
  next_cursor: z.string().nullable(),
});
export type CustomerOrdersResponse = z.infer<typeof CustomerOrdersResponseSchema>;
// BD-08.3 POST /api/customer/logout: no body, 204 No Content.
