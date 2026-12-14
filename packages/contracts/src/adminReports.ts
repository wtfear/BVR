// Reports, ratings, health, refunds list and customers (Slice 2.14c, BD-08.11, BD-08.12, BD-85): API:L221-L225, L249-L281;
// PRD:L300-L322. Money is whole paise; a date is YYYY-MM-DD in IST.
import { z } from 'zod';
import { KITCHEN_MODES, PRINTER_STATUSES, REFUND_STATUSES } from './enums.js';
import { PhoneInSchema } from './input.js';
import { menuText } from './menu.js';
import { RATING_TAGS } from './tracking.js';

const ts = z.iso.datetime({ offset: true });
const DateIst = z.iso.date();
const paise = z.number().int().nonnegative();
const int = (min: number, max: number, dflt: number) => z.coerce.number().int().min(min).max(max).default(dflt);
/** How long a report may be: one leap year, both ends included (BD-85 b). */
export const MAX_REPORT_DAYS = 366;

// ---- #73, #74
export const ReportRangeQuerySchema = z.strictObject({ from_ist: DateIst.optional(), to_ist: DateIst.optional() });
export const GstExportQuerySchema = z.strictObject({ from_ist: DateIst, to_ist: DateIst, format: z.literal('csv').default('csv') });
const ledgerFields = {
  delivered_count: z.number().int().nonnegative(), gross_prepaid_paise: paise, gross_cod_cash_paise: paise, gross_cod_upi_paise: paise,
  refund_confirmed_paise: paise, cash_handover_pending_paise: paise,
};
export const DailyLedgerRowSchema = z.strictObject({ date_ist: DateIst, ...ledgerFields });
export const ShiftDiscrepancySchema = z.strictObject({
  settlement_id: z.uuid(), rider_id: z.uuid(), rider_name: z.string(), counter_name: z.string(), settled_at: ts,
  expected_paise: paise, actual_collected_paise: paise, discrepancy_paise: z.number().int(), discrepancy_note: z.string().nullable(),
});
export const DailyLedgerResponseSchema = z.strictObject({
  from_ist: DateIst, to_ist: DateIst, days: z.array(DailyLedgerRowSchema), totals: z.strictObject(ledgerFields), shift_discrepancies: z.array(ShiftDiscrepancySchema),
});
export type DailyLedgerRow = z.infer<typeof DailyLedgerRowSchema>;
/** The frozen GstReportExportRow columns in order, then the two N-25 adds it to. */
export const GST_EXPORT_COLUMNS = [
  'invoice_date_ist', 'display_code', 'invoice_type', 'sac_code', 'payment_mode', 'subtotal_inr', 'delivery_fee_inr', 'taxable_value_inr',
  'cgst_inr', 'sgst_inr', 'round_off_inr', 'total_inr', 'packaging_fee_inr', 'gst_mode',
] as const;

// ---- #75
export const RatingsQuerySchema = z.strictObject({ days: int(1, 365, 30), max_score: int(1, 5, 2) });
export const LowRatingSchema = z.strictObject({
  order_id: z.uuid(), display_code: z.string(), rating_score: z.number().int().min(1).max(5), rating_tags: z.array(z.enum(RATING_TAGS)),
  rating_note: z.string().nullable(), rated_at: ts, delivered_at: ts, items: z.array(z.strictObject({ name: z.string(), variant_label: z.string(), qty: z.number().int().positive() })),
  rider_name: z.string().nullable(), customer_name: z.string().nullable(), customer_phone: z.string().nullable(),
});
export const RatingsResponseSchema = z.strictObject({
  days: z.number().int(), max_score: z.number().int(), delivered_count: z.number().int().nonnegative(), rated_count: z.number().int().nonnegative(),
  avg_score: z.number().min(1).max(5).nullable(), rated_pct: z.number().min(0).max(100).nullable(),
  tag_counts: z.strictObject(Object.fromEntries(RATING_TAGS.map((t) => [t, z.number().int().nonnegative()])) as Record<(typeof RATING_TAGS)[number], z.ZodNumber>),
  low_ratings: z.array(LowRatingSchema).max(100),
});

// ---- #77 and the 02:00 IST digest it shows (BD-86 g)
const printer = z.enum(PRINTER_STATUSES);
const DIGEST_MAX = 100;
export const DigestAssignmentSchema = z.strictObject({ assignment_id: z.uuid(), order_id: z.uuid(), display_code: z.string(), since: ts });
export const DigestRefundSchema = z.strictObject({ id: z.uuid(), refund_id: z.string(), order_id: z.uuid().nullable(), display_code: z.string().nullable(), amount_paise: paise, since: ts });
export const AdminDigestSchema = z.strictObject({
  date_ist: z.iso.date(), generated_at: ts,
  otp_locked: z.array(DigestAssignmentSchema).max(DIGEST_MAX), failure_requested: z.array(DigestAssignmentSchema).max(DIGEST_MAX), refund_failed: z.array(DigestRefundSchema).max(DIGEST_MAX),
});
export type AdminDigest = z.infer<typeof AdminDigestSchema>;
export const AdminHealthSchema = z.strictObject({
  db_ok: z.boolean(), boss_ok: z.boolean(), st13_printers_health: z.strictObject({ COUNTER_BILL: printer, KITCHEN_KOT: printer }), st13_last_seen_at: ts.nullable(),
  kitchen_mode: z.enum(KITCHEN_MODES), wa_billing_blocked: z.boolean(), lru_keys: z.number().int().nonnegative(), rss_mb: z.number().int().nonnegative(),
  digest: AdminDigestSchema.nullable(),
});

// ---- A-7
const UNFINISHED = ['REFUND_DUE', 'REFUND_FAILED', 'REFUND_INITIATED'] as const satisfies readonly (typeof REFUND_STATUSES)[number][];
export const REFUNDS_UNFINISHED: readonly (typeof REFUND_STATUSES)[number][] = UNFINISHED;
export const RefundsQuerySchema = z.strictObject({ status: z.enum(REFUND_STATUSES).optional(), limit: int(1, 100, 50), cursor: z.string().max(200).optional() });
export const RefundRowSchema = z.strictObject({
  id: z.uuid(), refund_id: z.string(), order_id: z.uuid().nullable(), display_code: z.string().nullable(), gateway_order_id: z.string(), amount_paise: paise,
  status: z.enum(REFUND_STATUSES), refund_speed: z.string(), reason: z.string(), failure_reason: z.string().nullable(), cf_refund_id: z.string().nullable(),
  refund_arn: z.string().nullable(), created_at: ts, initiated_at: ts.nullable(), confirmed_at: ts.nullable(),
});
export const RefundsListSchema = z.strictObject({
  data: z.array(RefundRowSchema), pagination: z.strictObject({ limit: z.number().int(), next_cursor: z.string().nullable(), has_more: z.boolean() }),
});

// ---- A-8, A-26
const DisplayCode = z.string().trim().toUpperCase().regex(/^NLG-\d{6}-\d{3,6}$/, 'an order code such as NLG-261214-007');
export const CustomerLookupBodySchema = z.union([z.strictObject({ phone: PhoneInSchema }), z.strictObject({ display_code: DisplayCode })]);
export const CustomerFoundSchema = z.strictObject({
  customer: z.strictObject({
    id: z.uuid(), name: z.string().nullable(), phone_masked: z.string().nullable(), delivered_orders_count: z.number().int().nonnegative(),
    open_orders: z.number().int().nonnegative(), is_blocked: z.boolean(), created_at: ts, last_order_at: ts.nullable(),
  }).nullable(),
});
export const CustomerBlockBodySchema = z.strictObject({ is_blocked: z.boolean(), reason: menuText(200) });
export const CustomerBlockedSchema = z.strictObject({ id: z.uuid(), is_blocked: z.boolean() });

// ---- #76 (API:L224; BD-86)
export const AnonymizeBodySchema = z.strictObject({ reason: menuText(200) });
export const AnonymizedSchema = z.strictObject({ customer_id: z.uuid(), anonymized_at: ts, orders_scrubbed: z.number().int().nonnegative() });
