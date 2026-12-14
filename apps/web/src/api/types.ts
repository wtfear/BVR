// BD-90 (Slice 3.2): request and response types are inferred from the @bvr/contracts schemas, so a server
// change is a compile error here. Type-only imports are erased at build time: no zod in the bundle (BD-33).
import type * as C from '@bvr/contracts';
import type { Infer, InferIn } from '@bvr/contracts';

// Pure TypeScript contract definitions mirroring docs/backend-ref/contracts/*.ts (ZERO runtime zod).

// ============================================================================
// 1. Canonical Enums (contracts/enums.ts)
// ============================================================================

export const STAFF_ROLES = ['COUNTER', 'KOT', 'DELIVERY_BOY', 'ADMIN'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const DEVICE_ROLES = ['COUNTER', 'KOT'] as const;
export type DeviceRole = (typeof DEVICE_ROLES)[number];

export const STAFF_CHALLENGE_KINDS = ['ADMIN_OTP', 'ADMIN_STEP_UP', 'DEVICE_PAIRING'] as const;
export type StaffChallengeKind = (typeof STAFF_CHALLENGE_KINDS)[number];

export const ORDER_STATUSES = [
  'ORDER_PLACED',
  'EXCEPTION_REVIEW',
  'KOT_SENT',
  'KOT_REJECT_REQUESTED',
  'KOT_ACCEPTED',
  'KOT_PREPARING',
  'KOT_PACKED',
  'DISPATCHED',
  'DELIVERED',
  'COUNTER_REJECTED',
  'CANCELLED_BY_COUNTER',
  'DELIVERY_FAILED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const CHECKOUT_SESSION_STATUSES = [
  'MENU',
  'CART',
  'DETAILS',
  'ADDRESS_CHECK',
  'PAYMENT_METHOD',
  'COD_OTP_PENDING',
  'AWAITING_PAYMENT',
  'LOCKED',
  'ABANDONED',
] as const;
export type CheckoutSessionStatus = (typeof CHECKOUT_SESSION_STATUSES)[number];

export const PAYMENT_ATTEMPT_STATUSES = [
  'INITIATED',
  'PENDING',
  'TERMINATION_PENDING',
  'CAPTURED',
  'FAILED',
  'USER_DROPPED',
  'TERMINATED',
  'EXPIRED',
  'LATE_CAPTURED',
] as const;
export type PaymentAttemptStatus = (typeof PAYMENT_ATTEMPT_STATUSES)[number];

export const PAYMENT_PURPOSES = ['CHECKOUT_PREPAID', 'DOORSTEP_COD_UPI'] as const;
export type PaymentPurpose = (typeof PAYMENT_PURPOSES)[number];

export const PAYMENT_RAILS = ['UPI', 'CARD', 'NETBANKING', 'WALLET'] as const;
export type PaymentRail = (typeof PAYMENT_RAILS)[number];

export const ASSIGNMENT_STATUSES = [
  'ASSIGNED',
  'AWAITING_COD_SETTLEMENT',
  'AWAITING_OTP',
  'OTP_LOCKED',
  'FAILURE_REQUESTED',
  'COMPLETED',
  'COMPLETED_OVERRIDE',
  'REVOKED',
  'FAILED',
] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

export const COD_SETTLEMENT_STATUSES = [
  'UNCOLLECTED',
  'UPI_QR_PENDING',
  'CASH_COLLECTED',
  'UPI_CONFIRMED',
  'HANDED_OVER_TO_COUNTER',
  'SETTLED_VIA_PG',
  'VOIDED_ON_FAILURE',
] as const;
export type CodSettlementStatus = (typeof COD_SETTLEMENT_STATUSES)[number];

export const CASH_HANDOVER_STATUSES = ['PENDING_HANDOVER', 'ACKNOWLEDGED', 'DISPUTED'] as const;
export type CashHandoverStatus = (typeof CASH_HANDOVER_STATUSES)[number];

export const REFUND_STATUSES = [
  'REFUND_DUE',
  'REFUND_INITIATED',
  'REFUND_CONFIRMED',
  'REFUND_FAILED',
  'MANUAL_DASHBOARD_CONFIRMED',
] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export const REFUND_SPEEDS = ['STANDARD', 'INSTANT'] as const;
export type RefundSpeed = (typeof REFUND_SPEEDS)[number];

export const PRINT_JOB_STATUSES = ['PENDING', 'CLAIMED', 'PRINTED', 'FAILED', 'STALE_SKIPPED'] as const;
export type PrintJobStatus = (typeof PRINT_JOB_STATUSES)[number];

export const PRINT_JOB_TYPES = [
  'ORDER_BILL',
  'REPRINT',
  'KOT_SLIP',
  'KOT_REPRINT',
  'KOT_CANCEL_SLIP',
] as const;
export type PrintJobType = (typeof PRINT_JOB_TYPES)[number];

export const PRINTER_ROLES = ['COUNTER_BILL', 'KITCHEN_KOT'] as const;
export type PrinterRole = (typeof PRINTER_ROLES)[number];

export const PRINTER_STATUSES = ['ONLINE', 'PAPER_OUT', 'COVER_OPEN', 'OFFLINE'] as const;
export type PrinterStatus = (typeof PRINTER_STATUSES)[number];

export const OUTBOX_STATUSES = [
  'PENDING',
  'SENT_ACCEPTED',
  'DELIVERED',
  'FAILED_RETRYABLE',
  'FAILED_TERMINAL',
] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const DIET_TYPES = ['VEG', 'NON_VEG', 'EGG'] as const;
export type DietType = (typeof DIET_TYPES)[number];

export const ZONE_TYPES = ['POLYGON', 'RADIUS', 'LOCALITY_LIST'] as const;
export type ZoneType = (typeof ZONE_TYPES)[number];

export const OVERRIDE_MODES = ['FORCE_CLOSED', 'FORCE_OPEN'] as const;
export type OverrideMode = (typeof OVERRIDE_MODES)[number];

export const PAYMENT_MODES = ['PREPAID', 'COD'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const GST_MODES = ['INCLUSIVE', 'EXCLUSIVE', 'COMPOSITION', 'UNREGISTERED'] as const;
export type GstMode = (typeof GST_MODES)[number];

export const INVOICE_TYPES = ['TAX_INVOICE', 'BILL_OF_SUPPLY'] as const;
export type InvoiceType = (typeof INVOICE_TYPES)[number];

export const KITCHEN_MODES = ['PRINTER_KOT', 'KDS'] as const;
export type KitchenMode = (typeof KITCHEN_MODES)[number];

export const REFUND_ELIGIBILITIES = ['NOT_APPLICABLE', 'AUTO_DUE', 'ADMIN_DISCRETION'] as const;
export type RefundEligibility = (typeof REFUND_ELIGIBILITIES)[number];

export const FAILURE_FAULT_CLASSES = ['RESTAURANT_OR_RIDER_FAULT', 'CUSTOMER_FAULT'] as const;
export type FailureFaultClass = (typeof FAILURE_FAULT_CLASSES)[number];

export const PUBLIC_STAGES = [
  'ORDER_RECEIVED',
  'PREPARING',
  'PACKED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
  'FAILED',
] as const;
export type PublicStage = (typeof PUBLIC_STAGES)[number];

export const STORE_AVAILABILITY_STATES = [
  'OPEN',
  'CLOSING_SOON',
  'CLOSED_SCHEDULED',
  'CLOSED_HOLIDAY',
  'FORCE_CLOSED',
  'FORCE_OPEN',
] as const;
export type StoreAvailabilityState = (typeof STORE_AVAILABILITY_STATES)[number];

export const RATING_TAGS = [
  'HOT_AND_FRESH',
  'TASTY',
  'FAST_DELIVERY',
  'POLITE_RIDER',
  'SPILL_OR_PACKING',
  'LATE_DELIVERY',
  'WRONG_OR_MISSING_ITEM',
  'COLD_FOOD',
] as const;
export type RatingTag = (typeof RATING_TAGS)[number];

export const DOORSTEP_QR_MODES = ['HOSTED_URL', 'UPI_QR'] as const;
export type DoorstepQrMode = (typeof DOORSTEP_QR_MODES)[number];

// ============================================================================
// 2. Error Catalog & Envelopes (contracts/errors.ts, contracts/dto.ts)
// ============================================================================

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_PHONE_NUMBER'
  | 'INVALID_SIGNATURE'
  | 'UNAUTHENTICATED'
  | 'INVALID_CREDENTIALS'
  | 'FORBIDDEN_ROLE'
  | 'CSRF_ORIGIN_MISMATCH'
  | 'PIN_ACCESS_DENIED'
  | 'TURNSTILE_FAILED'
  | 'CUSTOMER_BLOCKED'
  | 'NOT_FOUND'
  | 'VERSION_CONFLICT'
  | 'IDEMPOTENCY_IN_PROGRESS'
  | 'STORE_CLOSED'
  | 'PRICE_OR_ZONE_CHANGED'
  | 'ITEM_OUT_OF_STOCK'
  | 'OPEN_COD_LIMIT_REACHED'
  | 'RIDER_OFF_DUTY'
  | 'RIDER_BAG_CAP_REACHED'
  | 'ASSIGNMENT_REVOKED'
  | 'COD_ALREADY_SETTLED_ADMIN_DISPUTE_REQUIRED'
  | 'OTP_LOCKED'
  | 'ALREADY_RATED'
  | 'NOTHING_TO_SETTLE'
  | 'SETTLEMENT_AMOUNT_CHANGED'
  | 'RATING_WINDOW_EXPIRED'
  | 'SESSION_EXPIRED'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'IDEMPOTENCY_HASH_MISMATCH'
  | 'BELOW_MINIMUM_ORDER_VALUE'
  | 'ORDER_VALUE_EXCEEDS_MAX'
  | 'COD_VALUE_CAP_EXCEEDED'
  | 'OUT_OF_DELIVERY_ZONE'
  | 'DPDP_CONSENT_REQUIRED'
  | 'INVALID_OTP'
  | 'INVALID_OTP_CASH_RECORDED'
  | 'DISCREPANCY_NOTE_REQUIRED'
  | 'VERBAL_KITCHEN_STOP_REQUIRED'
  | 'INVALID_PRINTER_ROLE'
  | 'RATE_LIMITED'
  | 'AUTH_LOCKED_COOLDOWN'
  | 'GATEWAY_TIMEOUT_RETRY'
  | 'SERVICE_UNAVAILABLE'
  | 'INVALID_STATE_TRANSITION'
  | 'INTERNAL_ERROR'
  | 'UNSUPPORTED_CONTENT_TYPE';

export interface ApiErrorBody {
  code: ErrorCode | (string & {});
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
  request_id: string;
}

export interface ApiErrorResponse {
  error: ApiErrorBody;
}

export interface PaginationMeta {
  limit: number;
  next_cursor: string | null;
  has_more: boolean;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: PaginationMeta;
}

// ============================================================================
// 3. Shared Customer & Pricing DTOs (contracts/dto.ts, contracts/checkout.ts)
// ============================================================================

export type PricingBreakdown = Infer<typeof C.PricingBreakdownSchema>;

export type AddressLabel = 'Home' | 'Work' | 'Other';

export type AddressInput = InferIn<typeof C.AddressInputSchema>;

export type AddressRecord = Infer<typeof C.AddressRecordSchema>;

export type StoreAvailabilityResponse = Infer<typeof C.StoreAvailabilityResponseSchema>;

export type MenuVariant = Infer<typeof C.MenuVariantSchema>;

export type MenuItem = Infer<typeof C.MenuItemSchema>;

export type MenuCategory = Infer<typeof C.MenuCategorySchema>;

export type MenuResponse = Infer<typeof C.MenuResponseSchema>;

export type PublicZone = Infer<typeof C.PublicZoneSchema>;

export type ZonesResponse = Infer<typeof C.ZonesResponseSchema>;

export type CreateSessionResponse = Infer<typeof C.CreateSessionResponseSchema>;

export type CartBody = InferIn<typeof C.CartBodySchema>;

export type CartLine = Infer<typeof C.CartLineSchema>;

export type CheckoutSummary = Infer<typeof C.CheckoutSummarySchema>;

export type DetailsBody = InferIn<typeof C.DetailsBodySchema>;

export type DetailsResponse = Infer<typeof C.DetailsResponseSchema>;

export type MenuVersionBody = InferIn<typeof C.MenuVersionBodySchema>;

export type CodBody = InferIn<typeof C.CodBodySchema>;

export type CodOtpBody = InferIn<typeof C.CodOtpBodySchema>;

export type PrepaidResponse = Infer<typeof C.PrepaidResponseSchema>;

export type PrepaidRetryResponse = Infer<typeof C.PrepaidRetryResponseSchema>;

export type OrderPlacedResponse = Infer<typeof C.OrderPlacedResponseSchema>;

export type CodInitResponse =
  | OrderPlacedResponse
  | { status: 'COD_OTP_PENDING' }
  | { status: 'UPI_REQUIRED_FIRST_ORDER' };

export type PollCashfreeResponse = Infer<typeof C.PollResponseSchema>;

// ============================================================================
// 4. Customer Account, Tracking, Receipt & Rating (contracts/dto.ts, tracking.ts)
// ============================================================================

export type PublicStatusResponse = Infer<typeof C.PublicStatusResponseSchema>;

export type PinResponse = Infer<typeof C.PinResponseSchema>;

export type ReceiptLine = Infer<typeof C.ReceiptLineSchema>;

export type Receipt = Infer<typeof C.ReceiptSchema>;

export type RatingBody = InferIn<typeof C.RatingBodySchema>;

export type RatingResponse = Infer<typeof C.RatingResponseSchema>;

export type ReauthWaBody = InferIn<typeof C.ReauthWaBodySchema>;

export type ReauthWaResponse = { status: 'OTP_SENT' } | { verified: true };

export type AddressesResponse = Infer<typeof C.AddressesResponseSchema>;

export type CustomerMeResponse = Infer<typeof C.CustomerMeResponseSchema>;

export type CustomerOrderSummary = Infer<typeof C.CustomerOrderSummarySchema>;

export type CustomerOrdersResponse = Infer<typeof C.CustomerOrdersResponseSchema>;

// ============================================================================
// 5. Staff Auth, 2FA & Device Pairing (contracts/auth.ts)
// ============================================================================

export type StaffMe = Infer<typeof C.StaffMeSchema>;

export type StaffProfile = Infer<typeof C.StaffProfileSchema>;

export type StaffLoginBody = InferIn<typeof C.StaffLoginBodySchema>;

export type StaffLoginChallenge = Infer<typeof C.StaffLoginChallengeSchema>;

export type StaffLoginResponse = { user: StaffProfile } | StaffLoginChallenge;

export type ChangePinBody = InferIn<typeof C.ChangePinBodySchema>;

export type LoginVerifyBody = InferIn<typeof C.LoginVerifyBodySchema>;

export type ChallengeRefBody = InferIn<typeof C.ChallengeRefBodySchema>;

export type DevicePairBody = InferIn<typeof C.DevicePairBodySchema>;

export type AdminDevice = Infer<typeof C.AdminDeviceSchema>;

export type AdminDeviceCreateBody = InferIn<typeof C.AdminDeviceCreateBodySchema>;

export type AdminDevicePatchBody = InferIn<typeof C.AdminDevicePatchBodySchema>;

export type PairingCode = Infer<typeof C.PairingCodeSchema>;

export type RecoveryConfirmBody = InferIn<typeof C.RecoveryConfirmBodySchema>;

export type RecoveryCodes = Infer<typeof C.RecoveryCodesSchema>;

// ============================================================================
// 6. Counter, KDS, Rider Dispatch, Refunds & Settlements (contracts/staff.ts)
// ============================================================================

export interface OrderLineItem {
  name: string;
  name_te: string | null;
  variant_label: string;
  variant_label_te: string | null;
  diet_type: string | null;
  qty: number;
}

export interface OrderDetailLineItem extends OrderLineItem {
  unit_price_paise: number;
  line_total_paise: number;
}

export interface OrderCommonFields {
  id: string;
  display_code: string;
  area_tag: string;
  status: OrderStatus;
  version: number;
  kitchen_mode_snapshot: string | null;
  kot_emergency_flagged: boolean;
  created_at: string;
  updated_at: string;
  kot_printed_at: string | null;
  kds_cancel_acked_at: string | null;
  special_instructions: string | null;
}

export type KitchenOrder = Infer<typeof C.KitchenOrderSchema>;

export type OrderDetail = Infer<typeof C.OrderDetailSchema>;

export const STAFF_ORDER_EVENTS = [
  'COUNTER_ACCEPT',
  'COUNTER_REJECT',
  'COUNTER_APPROVE_EXCEPTION',
  'COUNTER_REJECT_EXCEPTION',
  'COUNTER_VERIFY_REJECT',
  'COUNTER_RESEND_KOT',
  'COUNTER_CANCEL_OVERRIDE',
  'ASSIGN_RIDER_DISPATCH',
  'COUNTER_CONFIRM_DELIVERY_FAILED',
  'KOT_ACCEPT',
  'KOT_REQUEST_REJECT',
  'START_COOKING',
  'FLAG_KITCHEN_EMERGENCY',
  'MARK_PACKED',
] as const;

export const STAFF_ASSIGNMENT_EVENTS = [
  'COUNTER_RESEND_OTP',
  'COUNTER_MANUAL_OVERRIDE',
  'COUNTER_RECORD_CASH_AND_OVERRIDE',
  'COUNTER_REASSIGN_RIDER',
  'ADMIN_DISPUTE_REASSIGN',
  'RIDER_REQUEST_FAILURE',
  'COUNTER_RESUME_DELIVERY',
] as const;

export type StaffOrderEvent = (typeof STAFF_ORDER_EVENTS)[number];
export type StaffAssignmentEvent = (typeof STAFF_ASSIGNMENT_EVENTS)[number];
export type StaffTransitionEvent =
  | StaffOrderEvent
  | StaffAssignmentEvent
  | 'ADMIN_DISCRETIONARY_REFUND';

export type TransitionBody = InferIn<typeof C.TransitionBodySchema>;

export type ReprintBody = InferIn<typeof C.ReprintBodySchema>;

export interface ReprintResponse {
  print_job_id: string;
  printer_role: PrinterRole;
  job_type: PrintJobType | string;
  status: PrintJobStatus | string;
}

export type RiderChip = Infer<typeof C.RiderChipSchema>;

export type DispatchableResponse = Infer<typeof C.DispatchableResponseSchema>;

export type DutyBody = InferIn<typeof C.DutyBodySchema>;

export interface DutyResponse {
  rider_id: string;
  is_on_duty: boolean;
  active_bags: number;
  duty_updated_at: string;
}

export type RefundExecuteBody = InferIn<typeof C.RefundExecuteBodySchema>;

export interface RefundExecuteResponse {
  refund_id: string;
  cf_refund_id: string;
  status: RefundStatus | string;
}

export type RefundManualBody = InferIn<typeof C.RefundManualBodySchema>;

export interface SettlementPendingOrder {
  order_id: string;
  display_code: string;
  amount_paise: number;
  collected_at: string;
}

export interface RiderSettlementSummary {
  rider_id: string;
  name: string;
  expected_paise: number;
  pending_orders: SettlementPendingOrder[];
  pg_upi_settled_paise: number;
}

export type SettlementsResponse = Infer<typeof C.SettlementsResponseSchema>;

export type ShiftSettlementInput = InferIn<typeof C.ShiftSettlementInputSchema>;

export interface ShiftSettlementAckResponse {
  settlement_id: string;
  expected_paise: number;
  actual_collected_paise: number;
  discrepancy_paise: number;
  settled_count: number;
}

export interface MenuAvailabilityResponse {
  id: string;
  is_available: boolean;
  menu_version: number;
}

// ============================================================================
// 7. Delivery Boy & Doorstep Pay DTOs (contracts/delivery.ts, contracts/dto.ts)
// ============================================================================

export type RiderBag = Infer<typeof C.RiderBagSchema>;

export type RiderBagsResponse = Infer<typeof C.RiderBagsResponseSchema>;

export type RiderHistoryItem = Infer<typeof C.RiderHistoryItemSchema>;

export type RiderHistoryResponse = Infer<typeof C.RiderHistoryResponseSchema>;

export type HandoverStepBody = InferIn<typeof C.HandoverStepBodySchema>;

export type SubmitOtpBody = InferIn<typeof C.SubmitOtpBodySchema>;

export type CompleteOfflineHandoverInput = InferIn<typeof C.CompleteOfflineHandoverInputSchema>;

export type RequestFailureBody = InferIn<typeof C.RequestFailureBodySchema>;

export type ReportRevokedCashBody = InferIn<typeof C.ReportRevokedCashBodySchema>;

export type DoorstepQrResponse = Infer<typeof C.DoorstepQrResponseSchema>;

export type DoorstepCheckout = Infer<typeof C.DoorstepCheckoutResponseSchema>;

// ============================================================================
// 8. Admin DTOs (contracts/admin.ts, menu.ts, zone.ts, settings.ts, API §4.6)
// ============================================================================

export type RadiusZoneGeojson = Infer<typeof C.RadiusZoneGeojsonSchema>;

export type AdminZone = Infer<typeof C.AdminZoneSchema>;

export type AdminZonesResponse = Infer<typeof C.AdminZonesResponseSchema>;

export type ZoneCreateBody = InferIn<typeof C.ZoneCreateBodySchema>;

export type ZonePatchBody = InferIn<typeof C.ZonePatchBodySchema>;

export type AdminVariant = Infer<typeof C.AdminVariantSchema>;

export type AdminItem = Infer<typeof C.AdminItemSchema>;

export type AdminCategory = Infer<typeof C.AdminCategorySchema>;

export type AdminMenuResponse = Infer<typeof C.AdminMenuResponseSchema>;

export type CategoryCreateBody = InferIn<typeof C.CategoryCreateBodySchema>;

export type CategoryPatchBody = InferIn<typeof C.CategoryPatchBodySchema>;

export type VariantCreateBody = InferIn<typeof C.VariantCreateBodySchema>;

export type VariantPatchBody = InferIn<typeof C.VariantPatchBodySchema>;

export type ItemCreateBody = InferIn<typeof C.ItemCreateBodySchema>;

export type ItemPatchBody = InferIn<typeof C.ItemPatchBodySchema>;

export type BulkImportResponse = Infer<typeof C.BulkImportResponseSchema>;

export interface BillSlipConfig {
  header_name?: string;
  address_line?: string;
  phone_line?: string;
  footer_lines?: string[];
  support_url?: string;
  show_note?: boolean;
  show_landmark?: boolean;
}

export interface KotSlipConfig {
  title?: string;
  footer_line?: string;
  buzzer?: { beeps: number; length: number };
  copies?: number;
}

export type PrintSlipConfig = Infer<typeof C.PrintSlipConfigSchema>;

export type GstReportExportRow = Infer<typeof C.GstReportExportRowSchema>;

export type DailyLedgerRow = Infer<typeof C.DailyLedgerRowSchema>;

export type DailyLedgerResponse = Infer<typeof C.DailyLedgerResponseSchema>;

export type AdminHealthResponse = Infer<typeof C.AdminHealthSchema>;

export type AdminCustomerLookupBody = InferIn<typeof C.CustomerLookupBodySchema>;

export interface AdminCustomerSummary {
  id: string;
  name: string | null;
  phone_masked: string | null;
  delivered_orders_count: number;
  open_orders: number;
  is_blocked: boolean;
  created_at: string;
  last_order_at: string | null;
}

export type AdminCustomerLookupResponse = Infer<typeof C.CustomerFoundSchema>;

export type AdminCustomerBlockBody = InferIn<typeof C.CustomerBlockBodySchema>;

export type AdminCustomerBlockResponse = Infer<typeof C.CustomerBlockedSchema>;

export type AdminCustomerAnonymizeResponse = Infer<typeof C.AnonymizedSchema>;

// ============================================================================
// 9. Server-Sent Events (contracts/sse.ts — all 13 event types)
// ============================================================================

export const SSE_RETRY_MS = 1500;
export const SSE_HEARTBEAT_SEC = 20;

export const SSE_CHANNEL_NAMES = ['counter', 'kot', 'delivery', 'admin'] as const;
export type SseChannel = (typeof SSE_CHANNEL_NAMES)[number];

export const SSE_EVENT_TYPES = [
  'ORDER_EVENT',
  'MENU_UPDATED',
  'STORE_STATUS_UPDATED',
  'RIDER_DUTY_UPDATED',
  'RIDER_DEACTIVATED_WITH_BAGS',
  'WA_BILLING_BLOCKED',
  'PRINTER_HEALTH',
  'KOT_PRINT_ALERT',
  'HEARTBEAT',
  'FULL_RESYNC',
  'SERVER_RESTART',
  'PAYMENT_ALERT',
  'STAFF_ALERT',
] as const;
export type SseEventType = (typeof SSE_EVENT_TYPES)[number];

export const STAFF_ALERT_KINDS = [
  'OTP_DELIVERY_FAILED',
  'REFUND_FAILED',
  'REFUND_OVERDUE',
  'ORDER_WAITING',
  'KITCHEN_SLOW',
] as const;
export type StaffAlertKind = (typeof STAFF_ALERT_KINDS)[number];

export interface SsePayloadMap {
  ORDER_EVENT: {
    event_seq: string;
    order_id: string;
    display_code: string;
    area_tag: string;
    aggregate: string;
    from_status: string | null;
    to_status: string;
    version: number;
    updated_at: string;
    kot_emergency_flagged?: boolean;
    exception_reasons?: string[];
    assigned_rider_id?: string;
  };
  MENU_UPDATED: {
    menu_version: number;
    changed_entity: 'CATEGORY' | 'ITEM' | 'VARIANT';
    entity_id: string;
    is_available: boolean;
  };
  STORE_STATUS_UPDATED: {
    state: string;
    checkout_allowed: boolean;
    next_open_ist?: string;
    active_override?: {
      mode: OverrideMode;
      expires_at: string;
    };
  };
  RIDER_DUTY_UPDATED: {
    rider_id: string;
    is_on_duty: boolean;
    active_bags: number;
    duty_updated_at: string;
  };
  RIDER_DEACTIVATED_WITH_BAGS: {
    rider_id: string;
    rider_name: string;
    active_order_ids: string[];
    requires_admin_dispute: boolean;
  };
  WA_BILLING_BLOCKED: {
    blocked: boolean;
    error_code: '131042';
    detected_at: string;
  };
  PRINTER_HEALTH: {
    device_name: string;
    printers: {
      COUNTER_BILL: PrinterStatus;
      KITCHEN_KOT: PrinterStatus;
    };
    audio_muted: boolean;
    last_seen_at: string;
  };
  KOT_PRINT_ALERT: {
    order_id: string;
    display_code: string;
    job_id: string;
    job_type: PrintJobType;
    printer_role: PrinterRole;
    elapsed_sec: number;
    severity: 'RED';
  };
  HEARTBEAT: {
    epoch_sec?: number;
  } | null;
  FULL_RESYNC: {
    reason: 'GAP_EXCEEDS_200';
    latest_seq: string;
  };
  SERVER_RESTART: {
    retry_ms: typeof SSE_RETRY_MS;
  };
  PAYMENT_ALERT: {
    reason: 'AMOUNT_MISMATCH';
    gateway_order_id: string;
    expected_paise: number;
    received_paise: number | null;
    detected_at: string;
  };
  STAFF_ALERT: {
    kind: StaffAlertKind;
    order_id: string | null;
    display_code: string | null;
    refund_id: string | null;
    since: string;
  };
}

export type SsePayload<T extends SseEventType> = SsePayloadMap[T];

// ============================================================================
// Slice 2.14 Admin routes (BD-90, Slice 3.2): inferred, so the pages cannot drift from the API again.
// ============================================================================
export type RefundRow = Infer<typeof C.RefundRowSchema>; // A-7 row
export type RefundsList = Infer<typeof C.RefundsListSchema>; // A-7
export type StoreShift = Infer<typeof C.StoreShiftSchema>; // A-1 / #50
export type StoreSchedules = Infer<typeof C.StoreSchedulesSchema>;
export type DateOverride = Infer<typeof C.DateOverrideSchema>; // A-2 / #51
export type DateOverridesResponse = Infer<typeof C.DateOverridesResponseSchema>;
export type DateOverrideBody = InferIn<typeof C.DateOverrideBodySchema>;
export type ManualOverrideBody = InferIn<typeof C.ManualOverrideBodySchema>; // #52
export type ManualOverrideCreated = Infer<typeof C.ManualOverrideCreatedSchema>;
export type ManualOverrideResponse = Infer<typeof C.ManualOverrideResponseSchema>; // A-3
export type RatingsResponse = Infer<typeof C.RatingsResponseSchema>; // #75
export type LowRating = Infer<typeof C.LowRatingSchema>;
export type StaffMember = Infer<typeof C.StaffMemberSchema>; // #67-#70
export type StaffList = Infer<typeof C.StaffListSchema>;
export type StaffCreateBody = InferIn<typeof C.StaffCreateBodySchema>;
export type StaffDeactivated = Infer<typeof C.StaffDeactivatedSchema>;
export type DeviceTokensResponse = Infer<typeof C.DeviceTokensResponseSchema>; // A-4, #78, #79
export type DeviceTokenCreateBody = InferIn<typeof C.DeviceTokenCreateBodySchema>;
export type DeviceTokenCreated = Infer<typeof C.DeviceTokenCreatedSchema>;
export type AdminDigest = Infer<typeof C.AdminDigestSchema>;
export type SettingsResponse = Infer<typeof C.SettingsResponseSchema>; // #71
