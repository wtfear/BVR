// Slice 1.10c command executor: public types (BD-49).
import type { ErrorCode, FailureFaultClass, PaymentRail } from '@bvr/contracts/types';
import type { VersionedTable } from '../gateway/cas.js';
import type { SecretKeys } from '../effects/secrets.js';
import type { SlipRenderer } from '../effects/slipViews.js';
import type { Actor } from '../machines/types.js';
import type { PricingBreakdown } from '../pure/pricing.js';
import type { StoreEffectiveState } from '../pure/storeAvailability.js';

export type ExecMachine = 'checkout' | 'payment' | 'order' | 'assignment' | 'cod' | 'refund';
export const EXEC_MACHINES: readonly ExecMachine[] = ['checkout', 'payment', 'order', 'assignment', 'cod', 'refund'];

export const MACHINE_TABLE = {
  checkout: 'checkout_sessions',
  payment: 'payment_attempts',
  order: 'orders',
  assignment: 'delivery_assignments',
  cod: 'cod_settlements',
  refund: 'refund_ledger',
} as const satisfies Record<ExecMachine, VersionedTable>;

/**
 * Facts the api computes outside the locked rows (store schedule, live stock, zone geometry, Cashfree answers,
 * cookies) and request-body answers. Every missing fact takes its REFUSING value (store CLOSED, stock invalid,
 * outside zone, no consent, …), so a caller that forgets one gets a refusal or an exception review, never a
 * silent approval. A machine only sees the keys on its own allow-list (context.ts).
 */
export interface Facts {
  store?: StoreEffectiveState;
  storeClosedSinceMs?: number | null;
  stockValid?: boolean;
  menuAndZoneCurrent?: boolean;
  insideZone?: boolean;
  manualVerifyAllowed?: boolean;
  custSessionBound?: boolean;
  codAllowedByValue?: boolean;
  openCodCap?: number;
  dpdpConsent?: boolean;
  cfConfirmsNotPaid?: boolean;
  createErrorConfirmed?: boolean;
  terminateResult?: 'TERMINATED' | 'TERMINATION_REQUESTED' | 'ERROR' | 'PAID';
  reason?: string;
  note?: string;
  verbalKitchenStopConfirmed?: boolean;
  forceMarkOnDuty?: boolean;
  failureFaultClass?: FailureFaultClass;
  phoneVerified?: boolean;
  foodReturnChecked?: boolean;
  cashReturnedToCustomer?: boolean;
  voiceVerified?: boolean;
  overrideReason?: string;
  custodyConfirmed?: boolean;
  disputeNote?: string;
  webhookStatus?: 'SUCCESS' | 'CANCELLED';
  cfRefundId?: string;
  refundArn?: string;
  /** #33 already called Cashfree for this refund: TRIGGER_CF_REFUND_API must not queue cf-refund again. */
  cfRefundSent?: boolean;
  /** Tax mode used for the frozen pricing; required when an order is created (orders.gst_mode). */
  gstMode?: PricingBreakdown['gst_mode'];
}

/** Values written by SET 'input' / 'webhook' / 'freeze' effects and the secrets the executor checks itself. */
export interface CommandData {
  menuVersion?: number;
  cart?: readonly unknown[];
  /** UPDATE_CART: the cart note (null clears it). Sanitized and length-checked by the api (PRD §3.5). */
  specialInstructions?: string | null;
  pricing?: PricingBreakdown;
  /** SELECT_PREPAID (BD-159): the coupon code priced into `pricing.discount_paise`; re-checked and reserved under lock. */
  coupon?: { code: string };
  customerName?: string;
  phone?: string;
  address?: Record<string, unknown>;
  dpdpConsentVersion?: string;
  zoneId?: string;
  riderId?: string;
  /** Handover PIN typed by the rider (verified here, never stored). */
  pin?: string;
  /** COD OTP typed by the customer (verified here, never stored). */
  otp?: string;
  /** RT-04 offline sync: cash the rider says was collected. */
  cashPaise?: number;
  webhook?: { amountPaise: number; cfPaymentId?: string; utr?: string; rail?: PaymentRail; failureReason?: string };
  /** ADMIN_DISCRETIONARY_REFUND: the order and (optionally) the attempt and amount. */
  orderId?: string;
  paymentAttemptId?: string;
  refundAmountPaise?: number;
}

export interface Command {
  machine: ExecMachine;
  /** The row the event is for; null for creating events (QR_SCANNED, ADMIN_DISCRETIONARY_REFUND). */
  id: string | null;
  event: string;
  actor: Actor;
  actorId?: string | null;
  /** The version the caller saw: of the row in `id`, or of the order for ADMIN_DISCRETIONARY_REFUND. */
  expectedVersion?: number;
  data?: CommandData;
  facts?: Facts;
}

export interface ExecutorDeps {
  keys: SecretKeys;
  /** ESC/POS layouts (apps/api print/layouts.ts, BD-74). */
  slips: SlipRenderer;
}

export interface ExecResult {
  machine: ExecMachine;
  id: string;
  status: string;
  version: number;
  /** A documented non-error refusal: nothing changed (C1:L179). */
  noop?: 'UPI_REQUIRED_FIRST_ORDER';
  /** A refusal whose bookkeeping was committed (a spent COD OTP attempt). The api answers it as an error. */
  refused?: { code: ErrorCode; detail?: string };
  respond: ErrorCode | null;
  cookies: Array<'ngr_order_sess' | 'ngr_cust_sess'>;
  alerts: Array<{ target: string; what: string; orderId: string | null }>;
  /** Cashfree calls for the api to make after commit (Class B create, terminate). Refunds go to cf-refund. */
  externals: Array<{ call: 'CF_CREATE_ORDER' | 'CF_TERMINATE' | 'CF_REFUND' | 'META_SEND'; machine: ExecMachine; id: string }>;
  timers: Array<{ what: string; machine: ExecMachine; id: string }>;
  transitions: Array<{ machine: ExecMachine; id: string; from: string | null; to: string }>;
}
