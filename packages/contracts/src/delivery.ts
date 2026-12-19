// Delivery Boy DTOs #40-#49 (Slice 2.11, BD-77, BD-08.6). API:L194-L203 names RiderBagDTO and RiderHistoryDTO
// without defining them; the shapes here are the gap-fills, taken from UX:L180-L187.
import { z } from 'zod';
import { CompleteOfflineHandoverInputSchema } from './dto.js';
import { ASSIGNMENT_STATUSES, COD_SETTLEMENT_STATUSES, PAYMENT_MODES } from './enums.js';
import { freeText } from './input.js';

const ts = z.iso.datetime({ offset: true });
const paise = z.number().int().nonnegative();
const text = (max: number) => freeText(max).refine((s) => s.trim().length > 0, 'empty');
const version = z.number().int().positive();

export const AssignmentIdParamsSchema = z.strictObject({ aid: z.uuid() });

// ---- #40. Never the PIN: the customer tells it to the rider (C1 SM4).
export const RiderBagSchema = z.strictObject({
  assignment_id: z.uuid(), order_id: z.uuid(), display_code: z.string(), area_tag: z.string(),
  status: z.enum(ASSIGNMENT_STATUSES), version, assigned_at: ts,
  /** BD-139: when the rider tapped "Start delivery"; null = not yet. */
  started_at: ts.nullable(),
  payment_mode: z.enum(PAYMENT_MODES),
  /** What to take at the door now: 0 for Prepaid and once the COD is settled. */
  collect_paise: paise,
  cod_status: z.enum(COD_SETTLEMENT_STATUSES).nullable(),
  /** The QR on show, for "Check Payment Status" (#12). */
  doorstep_attempt_id: z.uuid().nullable(),
  otp_attempts_left: z.number().int().min(0).max(5),
  customer: z.strictObject({
    name: z.string(), phone_e164: z.string(), address: z.record(z.string(), z.unknown()),
    /** BD-145: the customer's order note (it is no longer on the bill or the KOT); null = none. */
    note: z.string().nullable().optional(),
  }),
});
export const RiderBagsResponseSchema = z.strictObject({ assignments: z.array(RiderBagSchema), cash_in_hand_paise: paise });
export type RiderBag = z.infer<typeof RiderBagSchema>;

// ---- #41. No customer data: a finished delivery needs none.
export const RiderHistoryQuerySchema = z.strictObject({
  date_ist: z.iso.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.uuid().optional(),
});
export const RiderHistoryItemSchema = z.strictObject({
  assignment_id: z.uuid(), display_code: z.string(), area_tag: z.string(), status: z.enum(ASSIGNMENT_STATUSES), payment_mode: z.enum(PAYMENT_MODES),
  cash_collected_paise: paise, assigned_at: ts, finished_at: ts,
});
export const RiderHistoryResponseSchema = z.strictObject({
  data: z.array(RiderHistoryItemSchema), pagination: z.strictObject({ limit: z.number().int(), next_cursor: z.uuid().nullable(), has_more: z.boolean() }),
});

// ---- #42-#49
export const HandoverStepBodySchema = z.strictObject({ expected_version: version });
export const SubmitOtpBodySchema = z.strictObject({ expected_version: version, otp: z.string().regex(/^\d{4}$/) });
/** API §5 CompleteOfflineHandoverInput, refusing unknown keys like every other body. */
export const OfflineHandoverBodySchema = z.strictObject(CompleteOfflineHandoverInputSchema.shape);
export const RequestFailureBodySchema = z.strictObject({ expected_version: version, reason: text(200) });
export const ReportRevokedCashBodySchema = z.strictObject({ note: text(200).optional() });
/** HOSTED_URL: draw `qr_payload` (= `payment_link_url`, our /pay/doorstep page) as a QR. UPI_QR: `qr_payload` is a ready PNG data URL (BD-78). */
export const DOORSTEP_QR_MODES = ['HOSTED_URL', 'UPI_QR'] as const;
export const DoorstepQrResponseSchema = z.strictObject({
  attempt_id: z.uuid(), gateway_order_id: z.string(), qr_mode: z.enum(DOORSTEP_QR_MODES), payment_link_url: z.url().nullable(),
  qr_payload: z.string(), expires_at: ts,
});

// ---- A-23 (BD-08.7): what the customer's phone needs to open Cashfree's hosted checkout. Public, so nothing personal.
export const DoorstepCheckoutResponseSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('OPEN'), payment_session_id: z.string(), amount_paise: paise, expires_at: ts }),
  z.strictObject({ status: z.literal('PAID') }),
  z.strictObject({ status: z.literal('CLOSED') }),
]);
export type DoorstepCheckout = z.infer<typeof DoorstepCheckoutResponseSchema>;
