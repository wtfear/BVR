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

export interface PricingBreakdown {
  subtotal_paise: number;
  packaging_fee_paise: number;
  delivery_fee_paise: number;
  taxable_value_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  round_off_paise: number;
  total_paise: number;
  gst_mode: GstMode;
}

export type AddressLabel = 'Home' | 'Work' | 'Other';

export interface AddressInput {
  label: AddressLabel;
  house_no: string;
  colony_or_street: string;
  landmark: string;
  area_tag: string;
  lat?: number;
  lng?: number;
}

export interface AddressRecord extends AddressInput {
  id: string;
  zone_id: string;
}

export interface StoreAvailabilityResponse {
  state: StoreAvailabilityState;
  checkout_allowed: boolean;
  next_open_ist?: string;
  active_override?: {
    mode: OverrideMode;
    expires_at: string;
  };
}

export interface MenuVariant {
  id: string;
  label: string;
  label_te: string | null;
  price_paise: number;
  is_default: boolean;
}

export interface MenuItem {
  id: string;
  name: string;
  name_te: string | null;
  description: string | null;
  description_te: string | null;
  diet_type: DietType;
  image_url: string | null;
  prep_time_min: number;
  packaging_fee_paise: number;
  variants: MenuVariant[];
}

export interface MenuCategory {
  id: string;
  name: string;
  name_te: string | null;
  items: MenuItem[];
}

export interface MenuResponse {
  menu_version: number;
  eta_base_min: number;
  categories: MenuCategory[];
}

export interface PublicZone {
  id: string;
  name: string;
  zone_type: ZoneType | string;
  delivery_fee_paise: number;
  min_order_value_paise: number;
  free_delivery_above_paise: number | null;
  est_delivery_min: number;
}

export interface ZonesResponse {
  zones: PublicZone[];
}

export interface CreateSessionResponse {
  session_id: string;
  status: 'MENU';
  menu_version: number;
  expires_at: string;
}

export interface CartBody {
  items: Array<{ variant_id: string; qty: number }>;
  special_instructions?: string;
}

export interface CartLine {
  item_id: string;
  variant_id: string;
  name: string;
  name_te: string | null;
  variant_label: string;
  variant_label_te: string | null;
  diet_type: DietType;
  qty: number;
  unit_price_paise: number;
  line_total_paise: number;
}

export interface CheckoutSummary {
  session_id: string;
  status: CheckoutSessionStatus | string;
  menu_version: number;
  lines: CartLine[];
  special_instructions: string | null;
  zone_id: string | null;
  pricing: PricingBreakdown;
  eta_min: number;
  eta_label: string;
  expires_at: string;
}

export interface DetailsBody {
  customer_name: string;
  phone: string;
  address: AddressInput;
  dpdp_consent: boolean;
  dpdp_consent_version: string;
}

export interface DetailsResponse {
  status: 'PAYMENT_METHOD';
  zone_id: string;
  area_tag: string;
  pricing: PricingBreakdown;
  cod_unlocked_via_cookie: boolean;
}

export interface MenuVersionBody {
  menu_version: number;
}

export interface CodBody {
  menu_version: number;
  turnstile_token?: string;
}

export interface CodOtpBody {
  otp: string;
}

export interface PrepaidResponse {
  attempt_id: string;
  gateway_order_id: string;
  payment_session_id: string;
  amount_paise: number;
}

export interface PrepaidRetryResponse {
  attempt_id: string;
  gateway_order_id: string;
  payment_session_id: string;
  attempt_no: number;
}

export interface OrderPlacedResponse {
  order_id: string;
  display_code: string;
  status_token: string;
}

export type CodInitResponse =
  | OrderPlacedResponse
  | { status: 'COD_OTP_PENDING' }
  | { status: 'UPI_REQUIRED_FIRST_ORDER' };

export interface PollCashfreeResponse {
  attempt_status: PaymentAttemptStatus | string;
  order_id?: string;
  status_token?: string;
}

// ============================================================================
// 4. Customer Account, Tracking, Receipt & Rating (contracts/dto.ts, tracking.ts)
// ============================================================================

export interface PublicStatusResponse {
  display_code: string;
  status: PublicStage;
  public_stage: PublicStage;
  kitchen_mode_snapshot: KitchenMode;
  payment_mode: PaymentMode;
  estimated_delivery_min: number | null;
  items_count: number;
  total_paise: number;
  rider_first_name?: string;
  can_rate: boolean;
  rated_score?: number;
  refund_status?: RefundStatus | string;
}

export interface PinResponse {
  delivery_pin: string;
  expires_at: string;
}

export interface ReceiptLine {
  name: string;
  variant_label: string;
  qty: number;
  unit_price_paise: number;
  line_total_paise: number;
}

export interface Receipt {
  invoice_type: InvoiceType;
  merchant: {
    legal_name: string;
    trade_name: string;
    address_line: string;
    gstin?: string;
    fssai_number: string;
    sac_code: string;
    support_phone_e164: string;
  };
  display_code: string;
  ordered_at: string;
  items: ReceiptLine[];
  subtotal_paise: number;
  packaging_fee_paise: number;
  delivery_fee_paise: number;
  taxable_value_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  round_off_paise: number;
  total_paise: number;
  gst_mode: GstMode;
  payment_mode: PaymentMode;
  utr?: string;
  customer?: {
    name: string;
    phone_e164: string;
    address: Record<string, unknown>;
  };
}

export interface RatingBody {
  rating_score: number;
  rating_tags?: RatingTag[];
  rating_note?: string;
}

export interface RatingResponse {
  id: string;
  rating_score: number;
  rated_at: string;
}

export interface ReauthWaBody {
  phone: string;
  turnstile_token: string;
  otp?: string;
}

export type ReauthWaResponse = { status: 'OTP_SENT' } | { verified: true };

export interface AddressesResponse {
  addresses: AddressRecord[];
}

export interface CustomerMeResponse {
  customer_id: string;
  name: string | null;
  phone_masked: string;
  saved_addresses: AddressRecord[];
  cod_eligible: boolean;
}

export interface CustomerOrderSummary {
  order_id: string;
  display_code: string;
  created_at: string;
  public_stage: PublicStage;
  total_paise: number;
  payment_mode: PaymentMode;
}

export interface CustomerOrdersResponse {
  items: CustomerOrderSummary[];
  next_cursor: string | null;
}

// ============================================================================
// 5. Staff Auth, 2FA & Device Pairing (contracts/auth.ts)
// ============================================================================

export interface StaffMe {
  id: string;
  name: string;
  role: StaffRole;
  is_on_duty: boolean;
  phone_e164: string;
}

export interface StaffProfile extends StaffMe {
  pin_change_required: boolean;
}

export interface StaffLoginBody {
  phone: string;
  pin: string;
  device_label?: string;
}

export interface StaffLoginChallenge {
  next: 'OTP';
  challenge_id: string;
}

export type StaffLoginResponse = { user: StaffProfile } | StaffLoginChallenge;

export interface ChangePinBody {
  current_pin: string;
  new_pin: string;
}

export interface LoginVerifyBody {
  challenge_id: string;
  otp?: string;
  recovery_code?: string;
}

export interface ChallengeRefBody {
  challenge_id: string;
}

export interface DevicePairBody {
  code: string;
  device_label?: string;
}

export interface AdminDevice {
  id: string;
  name: string;
  role: DeviceRole;
  is_active: boolean;
  paired: boolean;
  last_seen_at: string | null;
  pairing_code_expires_at: string | null;
  created_at: string;
}

export interface AdminDeviceCreateBody {
  name: string;
  role: DeviceRole;
}

export interface AdminDevicePatchBody {
  name: string;
}

export interface PairingCode {
  code: string;
  expires_at: string;
}

export interface RecoveryConfirmBody {
  challenge_id: string;
  otp: string;
}

export interface RecoveryCodes {
  codes: string[];
}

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

export interface KitchenOrder extends OrderCommonFields {
  note_withheld: boolean;
  items: OrderLineItem[];
}

export interface OrderDetail extends OrderCommonFields {
  items: OrderDetailLineItem[];
  exception_reasons: string[];
  payment_mode: string;
  delivered_at: string | null;
  failure_fault_class: string | null;
  refund_eligibility: string | null;
  customer: {
    name: string;
    phone_e164: string;
    address: Record<string, unknown>;
  };
  pricing: {
    subtotal_paise: number;
    packaging_fee_paise: number;
    delivery_fee_paise: number;
    taxable_value_paise: number;
    cgst_paise: number;
    sgst_paise: number;
    round_off_paise: number;
    total_paise: number;
    gst_mode: string;
  };
  assignment: {
    id: string;
    status: string;
    version: number;
    rider_id: string;
    rider_name: string;
    rider_phone_e164: string;
    otp_attempts: number;
    otp_resend_count: number;
  } | null;
  cod: {
    status: string;
    expected_paise: number;
  } | null;
  refund: {
    id: string;
    refund_id: string;
    status: string;
    amount_paise: number;
    refund_speed: string;
    reason: string;
    failure_reason: string | null;
  } | null;
  print_jobs: Array<{
    id: string;
    job_type: PrintJobType;
    printer_role: PrinterRole;
    status: string;
    created_at: string;
  }>;
}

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

export interface TransitionBody {
  event: StaffTransitionEvent;
  expected_version: number;
  reason?: string;
  verbal_kitchen_stop_confirmed?: boolean;
  note?: string;
  rider_id?: string;
  force_mark_on_duty?: boolean;
  custody_confirmed?: boolean;
  failure_fault_class?: FailureFaultClass;
  override_reason?: string;
  voice_verified?: boolean;
  dispute_note?: string;
  cash_returned?: boolean;
}

export interface ReprintBody {
  job_type: 'REPRINT' | 'KOT_REPRINT' | 'KOT_CANCEL_SLIP';
  target_printer_role?: PrinterRole | string;
}

export interface ReprintResponse {
  print_job_id: string;
  printer_role: PrinterRole;
  job_type: PrintJobType | string;
  status: PrintJobStatus | string;
}

export interface RiderChip {
  rider_id: string;
  name: string;
  active_bags: number;
}

export interface DispatchableResponse {
  on_duty: RiderChip[];
  off_duty: RiderChip[];
}

export interface DutyBody {
  is_on_duty: boolean;
}

export interface DutyResponse {
  rider_id: string;
  is_on_duty: boolean;
  active_bags: number;
  duty_updated_at: string;
}

export interface RefundExecuteBody {
  refund_speed: RefundSpeed;
}

export interface RefundExecuteResponse {
  refund_id: string;
  cf_refund_id: string;
  status: RefundStatus | string;
}

export interface RefundManualBody {
  cf_refund_id?: string;
  refund_arn: string;
  reason: string;
}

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

export interface SettlementsResponse {
  riders: RiderSettlementSummary[];
}

export interface ShiftSettlementInput {
  rider_id: string;
  expected_paise: number;
  actual_collected_paise: number;
  discrepancy_note?: string;
}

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

export interface RiderBag {
  assignment_id: string;
  order_id: string;
  display_code: string;
  area_tag: string;
  status: AssignmentStatus;
  version: number;
  assigned_at: string;
  payment_mode: PaymentMode;
  collect_paise: number;
  cod_status: CodSettlementStatus | null;
  doorstep_attempt_id: string | null;
  otp_attempts_left: number;
  customer: {
    name: string;
    phone_e164: string;
    address: Record<string, unknown>;
  };
}

export interface RiderBagsResponse {
  assignments: RiderBag[];
  cash_in_hand_paise: number;
}

export interface RiderHistoryItem {
  assignment_id: string;
  display_code: string;
  area_tag: string;
  status: AssignmentStatus;
  payment_mode: PaymentMode;
  cash_collected_paise: number;
  assigned_at: string;
  finished_at: string;
}

export interface RiderHistoryResponse {
  data: RiderHistoryItem[];
  pagination: PaginationMeta;
}

export interface HandoverStepBody {
  expected_version: number;
}

export interface SubmitOtpBody {
  expected_version: number;
  otp: string;
}

export interface CompleteOfflineHandoverInput {
  expected_assignment_version: number;
  cash_collected: boolean;
  otp: string;
  offline_recorded_at: string;
}

export interface RequestFailureBody {
  expected_version: number;
  reason: string;
}

export interface ReportRevokedCashBody {
  note?: string;
}

export interface DoorstepQrResponse {
  attempt_id: string;
  gateway_order_id: string;
  qr_mode: DoorstepQrMode;
  payment_link_url: string | null;
  qr_payload: string;
  expires_at: string;
}

export type DoorstepCheckout =
  | {
      status: 'OPEN';
      payment_session_id: string;
      amount_paise: number;
      expires_at: string;
    }
  | { status: 'PAID' }
  | { status: 'CLOSED' };

// ============================================================================
// 8. Admin DTOs (contracts/admin.ts, menu.ts, zone.ts, settings.ts, API §4.6)
// ============================================================================

export interface RadiusZoneGeojson {
  type: 'Feature';
  geometry: {
    type: 'Point';
    coordinates: [number, number]; // [lng, lat]
  };
  properties: {
    radius_m: number;
  };
}

export interface AdminZone {
  id: string;
  name: string;
  zone_type: string;
  geojson: RadiusZoneGeojson | unknown;
  delivery_fee_paise: number;
  min_order_value_paise: number;
  free_delivery_above_paise: number | null;
  est_delivery_min: number;
  allow_manual_verify: boolean;
  is_active: boolean;
  updated_at: string;
}

export interface AdminZonesResponse {
  zones: AdminZone[];
}

export interface ZoneCreateBody {
  name: string;
  zone_type: 'RADIUS';
  geojson: RadiusZoneGeojson;
  delivery_fee_paise: number;
  min_order_value_paise: number;
  free_delivery_above_paise: number | null;
  est_delivery_min: number;
  allow_manual_verify: boolean;
  is_active: boolean;
}

export type ZonePatchBody = Partial<ZoneCreateBody>;

export interface AdminVariant {
  id: string;
  sku_suffix: string | null;
  label: string;
  label_te: string | null;
  price_paise: number;
  is_default: boolean;
  sort_order: number;
  is_available: boolean;
  archived_at: string | null;
}

export interface AdminItem {
  id: string;
  category_id: string;
  sku: string | null;
  name: string;
  name_te: string | null;
  description: string | null;
  description_te: string | null;
  diet_type: DietType;
  prep_time_min: number;
  packaging_fee_paise: number;
  allergens: string[];
  image_url: string | null;
  sort_order: number;
  is_available: boolean;
  archived_at: string | null;
  price_paise: number;
  variants: AdminVariant[];
}

export interface AdminCategory {
  id: string;
  slug: string | null;
  name: string;
  name_te: string | null;
  sort_order: number;
  is_available: boolean;
  archived_at: string | null;
  items: AdminItem[];
}

export interface AdminMenuResponse {
  menu_version: number;
  categories: AdminCategory[];
}

export interface CategoryCreateBody {
  name: string;
  name_te?: string | null;
  sort_order: number;
  is_available: boolean;
}

export type CategoryPatchBody = Partial<CategoryCreateBody>;

export interface VariantCreateBody {
  label: string;
  label_te?: string | null;
  price_paise: number;
  is_default: boolean;
  sort_order: number;
  is_available: boolean;
}

export type VariantPatchBody = Partial<VariantCreateBody>;

export interface ItemCreateBody {
  category_id: string;
  name: string;
  name_te?: string | null;
  description?: string | null;
  description_te?: string | null;
  diet_type: DietType;
  prep_time_min: number;
  packaging_fee_paise: number;
  allergens: string[];
  sort_order: number;
  variants: VariantCreateBody[];
}

export type ItemPatchBody = Partial<Omit<ItemCreateBody, 'variants'>>;

export interface BulkImportResponse {
  categories_upserted: number;
  items_upserted: number;
  variants_upserted: number;
  menu_version: number;
}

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

export interface PrintSlipConfig {
  bill: BillSlipConfig;
  kot: KotSlipConfig;
}

export interface GstReportExportRow {
  invoice_date_ist: string;
  display_code: string;
  invoice_type: InvoiceType;
  sac_code: '996331';
  payment_mode: PaymentMode;
  subtotal_inr: string;
  delivery_fee_inr: string;
  taxable_value_inr: string;
  cgst_inr: string;
  sgst_inr: string;
  round_off_inr: string;
  total_inr: string;
}

export interface DailyLedgerRow {
  date_ist: string;
  delivered_count: number;
  gross_prepaid_paise: number;
  cod_cash_paise: number;
  doorstep_qr_paise: number;
  refunds_confirmed_paise: number;
}

export interface DailyLedgerResponse {
  days: DailyLedgerRow[];
  shift_discrepancies: Array<{
    settlement_id: string;
    rider_id: string;
    rider_name: string;
    expected_paise: number;
    actual_collected_paise: number;
    discrepancy_paise: number;
    discrepancy_note: string;
    settled_at: string;
  }>;
}

export interface AdminHealthResponse {
  db_ok: boolean;
  boss_ok: boolean;
  st13_printers_health: {
    COUNTER_BILL: PrinterStatus;
    KITCHEN_KOT: PrinterStatus;
  };
  st13_last_seen_at: string | null;
  kitchen_mode: KitchenMode;
  wa_billing_blocked: boolean;
  lru_keys: number;
  rss_mb: number;
}

export type AdminCustomerLookupBody =
  | { phone: string }
  | { display_code: string };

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

export interface AdminCustomerLookupResponse {
  customer: AdminCustomerSummary | null;
}

export interface AdminCustomerBlockBody {
  is_blocked: boolean;
  reason: string;
}

export interface AdminCustomerBlockResponse {
  id: string;
  is_blocked: boolean;
}

export interface AdminCustomerAnonymizeResponse {
  customer_id: string;
  anonymized_at: string;
  orders_scrubbed: number;
}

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
