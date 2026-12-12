// SSE events (Slice 1.7): the 11 types of API §6 (API:L288-299) with API's payloads and `retry: 1500` (BD-R17).
// Wire format (C2:L470): `id: <event_seq>\nevent: <TYPE>\ndata: <JSON>\n\n`; HEARTBEAT is a comment frame
// (`: heartbeat <epoch_sec>`) with no JSON payload. Schemas are strict: a producer can never smuggle extra
// fields (e.g. customer PII to the kot channel). Where API §6 names a field but not its shape, the schema stays
// minimal and is tightened by that field's BD-08 DTO. PAYMENT_ALERT and STAFF_ALERT are the 12th and 13th (BD-08.8, BD-08.9).
import { z } from 'zod';
import { PRINT_JOB_TYPES, PRINTER_ROLES, PRINTER_STATUSES, OVERRIDE_MODES } from './enums.js';

export const SSE_RETRY_MS = 1500;
export const SSE_HEARTBEAT_SEC = 20;
export const SSE_CHANNEL_NAMES = ['counter', 'kot', 'delivery', 'admin'] as const;
export type SseChannel = (typeof SSE_CHANNEL_NAMES)[number];

/** #83 query (API:L229). */
export const SseStreamQuerySchema = z.strictObject({ channel: z.enum(SSE_CHANNEL_NAMES) });

export const SSE_EVENT_TYPES = ['ORDER_EVENT', 'MENU_UPDATED', 'STORE_STATUS_UPDATED', 'RIDER_DUTY_UPDATED', 'RIDER_DEACTIVATED_WITH_BAGS',
  'WA_BILLING_BLOCKED', 'PRINTER_HEALTH', 'KOT_PRINT_ALERT', 'HEARTBEAT', 'FULL_RESYNC', 'SERVER_RESTART', 'PAYMENT_ALERT', 'STAFF_ALERT'] as const;
export const STAFF_ALERT_KINDS = ['OTP_DELIVERY_FAILED', 'REFUND_FAILED', 'REFUND_OVERDUE', 'ORDER_WAITING', 'KITCHEN_SLOW'] as const;
export type StaffAlertKind = (typeof STAFF_ALERT_KINDS)[number];
export type SseEventType = (typeof SSE_EVENT_TYPES)[number];

const ALL = SSE_CHANNEL_NAMES;
export const SSE_CHANNELS = {
  ORDER_EVENT: ALL,
  MENU_UPDATED: ['counter', 'kot', 'admin'],
  STORE_STATUS_UPDATED: ALL,
  RIDER_DUTY_UPDATED: ['counter', 'delivery', 'admin'],
  RIDER_DEACTIVATED_WITH_BAGS: ['counter', 'admin'],
  WA_BILLING_BLOCKED: ['counter', 'admin'],
  PRINTER_HEALTH: ['counter', 'admin'],
  KOT_PRINT_ALERT: ['counter', 'admin'],
  HEARTBEAT: ALL,
  FULL_RESYNC: ALL,
  SERVER_RESTART: ALL,
  PAYMENT_ALERT: ['counter', 'admin'],
  STAFF_ALERT: ['counter', 'admin'],
} as const satisfies Record<SseEventType, readonly SseChannel[]>;

const uuid = z.uuid();
const ts = z.iso.datetime({ offset: true });
const seq = z.string().regex(/^\d{1,19}$/); // BIGINT as string (BD-07a)

export const SSE_PAYLOAD_SCHEMAS = {
  ORDER_EVENT: z.strictObject({
    event_seq: seq, order_id: uuid, display_code: z.string(), area_tag: z.string(), aggregate: z.string(),
    from_status: z.string().nullable(), to_status: z.string(), version: z.number().int().nonnegative(), updated_at: ts,
    kot_emergency_flagged: z.boolean().optional(), exception_reasons: z.array(z.string()).optional(), assigned_rider_id: uuid.optional(),
  }),
  MENU_UPDATED: z.strictObject({
    menu_version: z.number().int().positive(), changed_entity: z.enum(['CATEGORY', 'ITEM', 'VARIANT']), entity_id: uuid, is_available: z.boolean(),
  }),
  STORE_STATUS_UPDATED: z.strictObject({
    state: z.string(), checkout_allowed: z.boolean(), next_open_ist: z.string().optional(),
    active_override: z.strictObject({ mode: z.enum(OVERRIDE_MODES), expires_at: ts }).optional(),
  }),
  RIDER_DUTY_UPDATED: z.strictObject({
    rider_id: uuid, is_on_duty: z.boolean(), active_bags: z.number().int().min(0).max(5), duty_updated_at: ts,
  }),
  RIDER_DEACTIVATED_WITH_BAGS: z.strictObject({
    rider_id: uuid, rider_name: z.string(), active_order_ids: z.array(uuid), requires_admin_dispute: z.boolean(),
  }),
  WA_BILLING_BLOCKED: z.strictObject({ blocked: z.boolean(), error_code: z.literal('131042'), detected_at: ts }),
  PRINTER_HEALTH: z.strictObject({
    device_name: z.string(),
    printers: z.strictObject({ COUNTER_BILL: z.enum(PRINTER_STATUSES), KITCHEN_KOT: z.enum(PRINTER_STATUSES) }),
    audio_muted: z.boolean(), last_seen_at: ts,
  }),
  KOT_PRINT_ALERT: z.strictObject({
    order_id: uuid, display_code: z.string(), job_id: uuid, job_type: z.enum(PRINT_JOB_TYPES), printer_role: z.enum(PRINTER_ROLES),
    elapsed_sec: z.number().int().nonnegative(), severity: z.literal('RED'),
  }),
  FULL_RESYNC: z.strictObject({ reason: z.literal('GAP_EXCEEDS_200'), latest_seq: seq }),
  SERVER_RESTART: z.strictObject({ retry_ms: z.literal(SSE_RETRY_MS) }),
  /** Cashfree reports a payment we refused: no order was made and the money is at Cashfree. Nothing about the customer. */
  PAYMENT_ALERT: z.strictObject({
    reason: z.literal('AMOUNT_MISMATCH'), gateway_order_id: z.string(), expected_paise: z.number().int().nonnegative(),
    /** null when Cashfree's amount is not a whole number of paise. */
    received_paise: z.number().int().nullable(), detected_at: ts,
  }),
  /** Somebody has to act: on an order, or (refund kinds) on a refund_ledger row that may have no order. */
  STAFF_ALERT: z.strictObject({ kind: z.enum(STAFF_ALERT_KINDS), order_id: uuid.nullable(), display_code: z.string().nullable(), refund_id: uuid.nullable(), since: ts }),
} as const;

export type SsePayload<T extends keyof typeof SSE_PAYLOAD_SCHEMAS> = z.infer<(typeof SSE_PAYLOAD_SCHEMAS)[T]>;
