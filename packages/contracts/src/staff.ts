// Counter, kitchen, rider-duty, refund and settlement DTOs #26-#39 (Slice 2.10, BD-76). API:L175-L188 names
// OrderDetailDTO and RiderChip without defining them; the shapes here are the gap-fills (BD-08).
import { z } from 'zod';
import { FAILURE_FAULT_CLASSES, ORDER_STATUSES, PRINT_JOB_TYPES, PRINTER_ROLES, REFUND_SPEEDS, REFUND_STATUSES } from './enums.js';
import { freeText } from './input.js';

const ts = z.iso.datetime({ offset: true });
const paise = z.number().int().nonnegative();
const text = (max: number) => freeText(max).refine((s) => s.trim().length > 0, 'empty');

// ---- #26 / #27
export const StaffOrdersQuerySchema = z.strictObject({
  /** One status or a comma list (the Counter board asks for its open columns in one call). */
  status: z.string().max(300).transform((s) => s.split(',')).pipe(z.array(z.enum(ORDER_STATUSES)).min(1)).optional(),
  date_ist: z.iso.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.uuid().optional(),
});

const line = z.strictObject({
  name: z.string(), name_te: z.string().nullable(), variant_label: z.string(), variant_label_te: z.string().nullable(),
  diet_type: z.string().nullable(), qty: z.number().int(),
  /** BD-143: the dish's own note; on the kitchen shape it is screened like the order note (BD-59). */
  note: z.string().nullable().optional(),
});
const common = {
  id: z.uuid(), display_code: z.string(), area_tag: z.string(), status: z.enum(ORDER_STATUSES), version: z.number().int().positive(),
  kitchen_mode_snapshot: z.string().nullable(), kot_emergency_flagged: z.boolean(), created_at: ts, updated_at: ts,
  kot_printed_at: ts.nullable(), kds_cancel_acked_at: ts.nullable(), special_instructions: z.string().nullable(),
};
/** What KOT sees (BD-R23): no customer, no rider, no money. A note that names the customer is withheld (BD-59). */
export const KitchenOrderSchema = z.strictObject({ ...common, note_withheld: z.boolean(), items: z.array(line) });
export const OrderDetailSchema = z.strictObject({
  ...common,
  items: z.array(line.extend({ unit_price_paise: paise, line_total_paise: paise })),
  exception_reasons: z.array(z.string()), payment_mode: z.string(), delivered_at: ts.nullable(),
  failure_fault_class: z.string().nullable(), refund_eligibility: z.string().nullable(),
  customer: z.strictObject({ name: z.string(), phone_e164: z.string(), address: z.record(z.string(), z.unknown()) }),
  pricing: z.strictObject({
    subtotal_paise: paise, packaging_fee_paise: paise, delivery_fee_paise: paise, taxable_value_paise: paise, cgst_paise: paise, sgst_paise: paise,
    round_off_paise: z.number().int(), total_paise: paise, gst_mode: z.string(),
    discount_paise: paise.optional(), // BD-159: coupon on the food (0 when none)
  }),
  /** The newest assignment. `version` is the expected_version of rider events on #28. Never the PIN. */
  assignment: z.strictObject({
    id: z.uuid(), status: z.string(), version: z.number().int(), rider_id: z.uuid(), rider_name: z.string(), rider_phone_e164: z.string(),
    otp_attempts: z.number().int(), otp_resend_count: z.number().int(),
    /** BD-139: when the bag was given, and when the rider tapped "Start delivery" (null = not yet). */
    assigned_at: ts, started_at: ts.nullable(),
  }).nullable(),
  cod: z.strictObject({ status: z.string(), expected_paise: paise }).nullable(),
  refund: z.strictObject({
    id: z.uuid(), refund_id: z.string(), status: z.string(), amount_paise: paise, refund_speed: z.string(), reason: z.string(), failure_reason: z.string().nullable(),
  }).nullable(),
  print_jobs: z.array(z.strictObject({ id: z.uuid(), job_type: z.enum(PRINT_JOB_TYPES), printer_role: z.enum(PRINTER_ROLES), status: z.string(), created_at: ts })),
});
export type KitchenOrder = z.infer<typeof KitchenOrderSchema>;
export type OrderDetail = z.infer<typeof OrderDetailSchema>;

// ---- #28
/** Every staff event of #28. Who may send each one comes from the C1 rows, not from here. */
export const STAFF_ORDER_EVENTS = [
  'COUNTER_ACCEPT', 'COUNTER_REJECT', 'COUNTER_APPROVE_EXCEPTION', 'COUNTER_REJECT_EXCEPTION', 'COUNTER_VERIFY_REJECT', 'COUNTER_RESEND_KOT',
  'COUNTER_CANCEL_OVERRIDE', 'ASSIGN_RIDER_DISPATCH', 'COUNTER_CONFIRM_DELIVERY_FAILED',
  'KOT_ACCEPT', 'KOT_REQUEST_REJECT', 'START_COOKING', 'FLAG_KITCHEN_EMERGENCY', 'MARK_PACKED',
] as const;
export const STAFF_ASSIGNMENT_EVENTS = [
  'COUNTER_RESEND_OTP', 'COUNTER_MANUAL_OVERRIDE', 'COUNTER_RECORD_CASH_AND_OVERRIDE', 'COUNTER_REASSIGN_RIDER', 'ADMIN_DISPUTE_REASSIGN',
  'RIDER_REQUEST_FAILURE', 'COUNTER_RESUME_DELIVERY',
] as const;
export const TransitionBodySchema = z.strictObject({
  event: z.enum([...STAFF_ORDER_EVENTS, ...STAFF_ASSIGNMENT_EVENTS, 'ADMIN_DISCRETIONARY_REFUND']),
  /** The order's version; for a rider event, the assignment's (the row the event moves). */
  expected_version: z.number().int().positive(),
  reason: text(200).optional(),
  verbal_kitchen_stop_confirmed: z.boolean().optional(),
  note: text(200).optional(),
  rider_id: z.uuid().optional(),
  force_mark_on_duty: z.boolean().optional(),
  custody_confirmed: z.boolean().optional(),
  failure_fault_class: z.enum(FAILURE_FAULT_CLASSES).optional(),
  override_reason: text(200).optional(),
  voice_verified: z.boolean().optional(),
  dispute_note: text(200).optional(),
  /** BD-43c: required when a COD delivery fails after the rider took the cash. */
  cash_returned: z.boolean().optional(),
});
export type TransitionBody = z.infer<typeof TransitionBodySchema>;

// ---- #30 (job_type required, BD-R19)
export const ReprintBodySchema = z.strictObject({
  job_type: z.enum(['REPRINT', 'KOT_REPRINT', 'KOT_CANCEL_SLIP']),
  target_printer_role: z.string().max(40).optional(), // an unknown role is INVALID_PRINTER_ROLE, not VALIDATION_ERROR
});
export const ReprintResponseSchema = z.strictObject({
  print_job_id: z.uuid(), printer_role: z.enum(PRINTER_ROLES), job_type: z.enum(PRINT_JOB_TYPES), status: z.literal('PENDING'),
});
export type ReprintResponse = z.infer<typeof ReprintResponseSchema>;

// ---- #31 / #32
export const RiderIdParamsSchema = z.strictObject({ id: z.uuid() });
export const RiderChipSchema = z.strictObject({ rider_id: z.uuid(), name: z.string(), active_bags: z.number().int().nonnegative() });
export const DispatchableResponseSchema = z.strictObject({ on_duty: z.array(RiderChipSchema), off_duty: z.array(RiderChipSchema) });
export const DutyBodySchema = z.strictObject({ is_on_duty: z.boolean() });
export const DutyResponseSchema = z.strictObject({ rider_id: z.uuid(), is_on_duty: z.boolean(), active_bags: z.number().int().nonnegative(), duty_updated_at: ts });
export type DutyResponse = z.infer<typeof DutyResponseSchema>;

// ---- #33 / #34 (:rid is refund_ledger.id)
export const RefundIdParamsSchema = z.strictObject({ rid: z.uuid() });
export const RefundExecuteBodySchema = z.strictObject({ refund_speed: z.enum(REFUND_SPEEDS) });
const reference = z.string().trim().regex(/^[A-Za-z0-9_-]{4,64}$/);
export const RefundManualBodySchema = z.strictObject({ cf_refund_id: reference.optional(), refund_arn: reference, reason: text(200) });
/** #33 and #34. `cf_refund_id` is null while Cashfree has not given one (a refund it already knew). */
export const RefundExecuteResponseSchema = z.strictObject({ refund_id: z.string(), cf_refund_id: z.string().nullable(), status: z.enum(REFUND_STATUSES) });
export type RefundExecuteResponse = z.infer<typeof RefundExecuteResponseSchema>;

// ---- #35 / #36
export const SettlementsQuerySchema = z.strictObject({ rider_id: z.uuid().optional() });
export const SettlementsResponseSchema = z.strictObject({
  riders: z.array(z.strictObject({
    rider_id: z.uuid(), name: z.string(), expected_paise: paise,
    pending_orders: z.array(z.strictObject({ order_id: z.uuid(), display_code: z.string(), amount_paise: paise, collected_at: ts })),
    /** Doorstep UPI of today (IST): already at the bank, never part of expected_paise. */
    pg_upi_settled_paise: paise,
  })),
});

/** ShiftSettlementInput (API §5) with the int4 bound; a missing or short note is the route's DISCREPANCY_NOTE_REQUIRED. */
const cash = z.number().int().min(0).max(2_147_483_647);
export const SettlementAckBodySchema = z.strictObject({
  rider_id: z.uuid(), expected_paise: cash, actual_collected_paise: cash, discrepancy_note: freeText(300).optional(),
});
export const SettlementAckResponseSchema = z.strictObject({
  settlement_id: z.uuid(), expected_paise: paise, actual_collected_paise: paise, discrepancy_paise: z.number().int(), settled_count: z.number().int().nonnegative(),
});
export type SettlementAckResponse = z.infer<typeof SettlementAckResponseSchema>;

// ---- #37-#39
export const MenuEntityParamsSchema = z.strictObject({ id: z.uuid() });
export const AvailabilityBodySchema = z.strictObject({ is_available: z.boolean() });
export const AvailabilityResponseSchema = z.strictObject({ id: z.uuid(), is_available: z.boolean(), menu_version: z.number().int() });
export type AvailabilityResponse = z.infer<typeof AvailabilityResponseSchema>;
