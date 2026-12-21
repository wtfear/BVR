// Enums (Slice 1.7). Zod-free: `as const` tuples + union types, safe for the customer bundle (BD-33).
// DB_ENUM_COLUMNS mirrors every enum-style CHECK in migrations 0001-0008 one-to-one; the pg16 parity test
// (packages/db/test/enum-parity.pg16.test.ts) fails on any drift.

export const STAFF_ROLES = ['COUNTER', 'KOT', 'DELIVERY_BOY', 'ADMIN'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
/** staff_auth_challenges.kind (0008, BD-64). */
export const STAFF_CHALLENGE_KINDS = ['ADMIN_OTP', 'ADMIN_STEP_UP', 'DEVICE_PAIRING'] as const;
export type StaffChallengeKind = (typeof STAFF_CHALLENGE_KINDS)[number];

export const ORDER_STATUSES = ['ORDER_PLACED', 'EXCEPTION_REVIEW', 'KOT_SENT', 'KOT_REJECT_REQUESTED', 'KOT_ACCEPTED', 'KOT_PREPARING',
  'KOT_PACKED', 'DISPATCHED', 'DELIVERED', 'COUNTER_REJECTED', 'CANCELLED_BY_COUNTER', 'DELIVERY_FAILED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const CHECKOUT_SESSION_STATUSES = ['MENU', 'CART', 'DETAILS', 'ADDRESS_CHECK', 'PAYMENT_METHOD', 'COD_OTP_PENDING',
  'AWAITING_PAYMENT', 'LOCKED', 'ABANDONED'] as const;
export type CheckoutSessionStatus = (typeof CHECKOUT_SESSION_STATUSES)[number];

export const PAYMENT_ATTEMPT_STATUSES = ['INITIATED', 'PENDING', 'TERMINATION_PENDING', 'CAPTURED', 'FAILED', 'USER_DROPPED',
  'TERMINATED', 'EXPIRED', 'LATE_CAPTURED'] as const;
export type PaymentAttemptStatus = (typeof PAYMENT_ATTEMPT_STATUSES)[number];
export const PAYMENT_PURPOSES = ['CHECKOUT_PREPAID', 'DOORSTEP_COD_UPI'] as const;
export type PaymentPurpose = (typeof PAYMENT_PURPOSES)[number];
export const PAYMENT_RAILS = ['UPI', 'CARD', 'NETBANKING', 'WALLET'] as const;
export type PaymentRail = (typeof PAYMENT_RAILS)[number];

export const ASSIGNMENT_STATUSES = ['ASSIGNED', 'AWAITING_COD_SETTLEMENT', 'AWAITING_OTP', 'OTP_LOCKED', 'FAILURE_REQUESTED',
  'COMPLETED', 'COMPLETED_OVERRIDE', 'REVOKED', 'FAILED'] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

export const COD_SETTLEMENT_STATUSES = ['UNCOLLECTED', 'UPI_QR_PENDING', 'CASH_COLLECTED', 'UPI_CONFIRMED', 'HANDED_OVER_TO_COUNTER',
  'SETTLED_VIA_PG', 'VOIDED_ON_FAILURE'] as const;
export type CodSettlementStatus = (typeof COD_SETTLEMENT_STATUSES)[number];

export const CASH_HANDOVER_STATUSES = ['PENDING_HANDOVER', 'ACKNOWLEDGED', 'DISPUTED'] as const;
export type CashHandoverStatus = (typeof CASH_HANDOVER_STATUSES)[number];

export const REFUND_STATUSES = ['REFUND_DUE', 'REFUND_INITIATED', 'REFUND_CONFIRMED', 'REFUND_FAILED', 'MANUAL_DASHBOARD_CONFIRMED'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];
export const REFUND_SPEEDS = ['STANDARD', 'INSTANT'] as const;
export type RefundSpeed = (typeof REFUND_SPEEDS)[number];

export const PRINT_JOB_STATUSES = ['PENDING', 'CLAIMED', 'PRINTED', 'FAILED', 'STALE_SKIPPED'] as const;
export type PrintJobStatus = (typeof PRINT_JOB_STATUSES)[number];
export const PRINT_JOB_TYPES = ['ORDER_BILL', 'REPRINT', 'KOT_SLIP', 'KOT_REPRINT', 'KOT_CANCEL_SLIP'] as const;
export type PrintJobType = (typeof PRINT_JOB_TYPES)[number];
export const PRINTER_ROLES = ['COUNTER_BILL', 'KITCHEN_KOT'] as const;
export type PrinterRole = (typeof PRINTER_ROLES)[number];
export const PRINTER_STATUSES = ['ONLINE', 'PAPER_OUT', 'COVER_OPEN', 'OFFLINE'] as const;
export type PrinterStatus = (typeof PRINTER_STATUSES)[number];

export const OUTBOX_STATUSES = ['PENDING', 'SENT_ACCEPTED', 'DELIVERED', 'FAILED_RETRYABLE', 'FAILED_TERMINAL'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];
export const IDEMPOTENCY_STATUSES = ['IN_PROGRESS', 'COMPLETED'] as const;
export const WEBHOOK_PROVIDERS = ['CASHFREE', 'META_WA'] as const;

export const DIET_TYPES = ['VEG', 'NON_VEG', 'EGG'] as const;
export type DietType = (typeof DIET_TYPES)[number];
export const ZONE_TYPES = ['POLYGON', 'RADIUS', 'LOCALITY_LIST'] as const;
export const OVERRIDE_MODES = ['FORCE_CLOSED', 'FORCE_OPEN'] as const;
export type OverrideMode = (typeof OVERRIDE_MODES)[number];

export const PAYMENT_MODES = ['PREPAID', 'COD'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];
export const GST_MODES = ['INCLUSIVE', 'EXCLUSIVE', 'COMPOSITION', 'UNREGISTERED'] as const;
export type GstMode = (typeof GST_MODES)[number];
export const KITCHEN_MODES = ['PRINTER_KOT', 'KDS'] as const;
export type KitchenMode = (typeof KITCHEN_MODES)[number];
export const REFUND_ELIGIBILITIES = ['NOT_APPLICABLE', 'AUTO_DUE', 'ADMIN_DISCRETION'] as const;
export const FAILURE_FAULT_CLASSES = ['RESTAURANT_OR_RIDER_FAULT', 'CUSTOMER_FAULT'] as const;
export type FailureFaultClass = (typeof FAILURE_FAULT_CLASSES)[number];

/** Customer-facing tracker projection (API:L152, Decision 2B). Not a DB column. */
export const PUBLIC_STAGES = ['ORDER_RECEIVED', 'PREPARING', 'PACKED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED', 'FAILED'] as const;
export type PublicStage = (typeof PUBLIC_STAGES)[number];

/** table.column → allowed values, exactly as the enum-style CHECKs in migrations 0001-0008. */
/** BD-159: ₹ off or % off (coupons.kind, 0011). */
export const COUPON_KINDS = ['FLAT', 'PERCENT'] as const;
export type CouponKind = (typeof COUPON_KINDS)[number];
/** BD-160: a code for all food, or only for chosen dishes (coupons.applies_to, 0012). */
export const COUPON_SCOPES = ['ALL_FOOD', 'DISHES'] as const;
export type CouponScope = (typeof COUPON_SCOPES)[number];

export const DB_ENUM_COLUMNS = {
  'cash_handover_ledger.status': CASH_HANDOVER_STATUSES,
  'checkout_sessions.gst_mode': GST_MODES, // 0010, BD-140
  'checkout_sessions.status': CHECKOUT_SESSION_STATUSES,
  'coupons.applies_to': COUPON_SCOPES, // 0012, BD-160
  'coupons.kind': COUPON_KINDS, // 0011, BD-159
  'cod_settlements.status': COD_SETTLEMENT_STATUSES,
  'dish_offers.kind': COUPON_KINDS, // 0012, BD-160: same ₹ off / % off
  'delivery_assignments.status': ASSIGNMENT_STATUSES,
  'delivery_zones.zone_type': ZONE_TYPES,
  'device_api_tokens.printer_status': PRINTER_STATUSES,
  'idempotency_keys.status': IDEMPOTENCY_STATUSES,
  'menu_items.diet_type': DIET_TYPES,
  'notification_outbox.status': OUTBOX_STATUSES,
  'orders.failure_fault_class': FAILURE_FAULT_CLASSES,
  'orders.gst_mode': GST_MODES,
  'orders.kitchen_mode_snapshot': KITCHEN_MODES,
  'orders.payment_mode': PAYMENT_MODES,
  'orders.refund_eligibility': REFUND_ELIGIBILITIES,
  'orders.status': ORDER_STATUSES,
  'payment_attempts.payment_rail': PAYMENT_RAILS,
  'payment_attempts.purpose': PAYMENT_PURPOSES,
  'payment_attempts.status': PAYMENT_ATTEMPT_STATUSES,
  'print_jobs.job_type': PRINT_JOB_TYPES,
  'print_jobs.printer_role': PRINTER_ROLES,
  'print_jobs.status': PRINT_JOB_STATUSES,
  'refund_ledger.refund_speed': REFUND_SPEEDS,
  'refund_ledger.status': REFUND_STATUSES,
  'staff_auth_challenges.kind': STAFF_CHALLENGE_KINDS,
  'staff_users.role': STAFF_ROLES,
  'store_manual_overrides.mode': OVERRIDE_MODES,
  'webhook_events.provider': WEBHOOK_PROVIDERS,
} as const satisfies Record<string, readonly string[]>;
