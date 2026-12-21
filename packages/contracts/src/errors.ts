// Error catalog: the 44 codes of API §3.1 (API:L82-L125) verbatim + INVALID_STATE_TRANSITION (BD-07d, C1:L297;
// Slice 1.7) + INTERNAL_ERROR and UNSUPPORTED_CONTENT_TYPE (BD-60; Slice 2.1). Zod-free values (BD-33); the envelope
// schema lives in dto.ts. Messages are the API's exact user-facing English copy (the 3 added codes: ours, for owner review).
// Generated from the doc table, then reviewed; errors.test.ts re-parses the doc.

export const ERROR_CATALOG = {
  VALIDATION_ERROR: { http: 400, retryable: false, message: "Please check the highlighted fields." },
  INVALID_PHONE_NUMBER: { http: 400, retryable: false, message: "Enter a valid 10-digit Indian mobile number." },
  INVALID_SIGNATURE: { http: 401, retryable: false, message: "Invalid webhook signature." },
  UNAUTHENTICATED: { http: 401, retryable: true, message: "Session expired. Please sign in again." },
  INVALID_CREDENTIALS: { http: 401, retryable: false, message: "Incorrect phone number or PIN." },
  FORBIDDEN_ROLE: { http: 403, retryable: false, message: "You do not have permission for this action." },
  CSRF_ORIGIN_MISMATCH: { http: 403, retryable: false, message: "Request origin not allowed." },
  PIN_ACCESS_DENIED: { http: 403, retryable: false, message: "Verify your order via WhatsApp to view your Delivery PIN." },
  TURNSTILE_FAILED: { http: 403, retryable: true, message: "Verification failed. Please try again." },
  CUSTOMER_BLOCKED: { http: 403, retryable: false, message: "Online ordering is restricted for this number. Please call the restaurant." },
  NOT_FOUND: { http: 404, retryable: false, message: "The requested record was not found." },
  VERSION_CONFLICT: { http: 409, retryable: true, message: "This order was just updated by another staff member." },
  IDEMPOTENCY_IN_PROGRESS: { http: 409, retryable: true, message: "Request is already processing. Please wait..." },
  STORE_CLOSED: { http: 409, retryable: false, message: "Restaurant is currently closed. Next shift opens soon." },
  PRICE_OR_ZONE_CHANGED: { http: 409, retryable: true, message: "Menu prices or delivery fees updated. Please review your cart." },
  ITEM_OUT_OF_STOCK: { http: 409, retryable: false, message: "Some items in your cart just sold out." },
  OPEN_COD_LIMIT_REACHED: { http: 409, retryable: false, message: "You already have an active COD order. Please pay via UPI." },
  RIDER_OFF_DUTY: { http: 409, retryable: true, message: "Selected rider just went Off-Duty." },
  RIDER_BAG_CAP_REACHED: { http: 409, retryable: false, message: "Rider has reached the maximum of 5 active bags." },
  ASSIGNMENT_REVOKED: { http: 409, retryable: false, message: "This order was reassigned by Counter." },
  COD_ALREADY_SETTLED_ADMIN_DISPUTE_REQUIRED: { http: 409, retryable: false, message: "COD is already settled. Admin dispute reassignment required." },
  OTP_LOCKED: { http: 409, retryable: false, message: "PIN locked after 5 wrong attempts. Contact Counter." },
  ALREADY_RATED: { http: 409, retryable: false, message: "You have already rated this order." },
  NOTHING_TO_SETTLE: { http: 409, retryable: false, message: "No pending cash handovers found for this rider." },
  SETTLEMENT_AMOUNT_CHANGED: { http: 409, retryable: true, message: "Rider cash total changed while settling. Please review." },
  RATING_WINDOW_EXPIRED: { http: 410, retryable: false, message: "The 7-day rating window for this order has closed." },
  SESSION_EXPIRED: { http: 410, retryable: false, message: "Your checkout session expired. Starting a fresh session." },
  PAYLOAD_TOO_LARGE: { http: 413, retryable: false, message: "File exceeds the 2 MB limit." },
  UNSUPPORTED_MEDIA_TYPE: { http: 415, retryable: false, message: "Only WebP images are supported." },
  IDEMPOTENCY_HASH_MISMATCH: { http: 422, retryable: false, message: "Duplicate request key used with different parameters." },
  BELOW_MINIMUM_ORDER_VALUE: { http: 422, retryable: false, message: "Minimum order value is ₹149 before delivery fee." },
  ORDER_VALUE_EXCEEDS_MAX: { http: 422, retryable: false, message: "Maximum online order value is ₹5,000." },
  COD_VALUE_CAP_EXCEEDED: { http: 422, retryable: false, message: "Orders above ₹1,500 require UPI payment." },
  OUT_OF_DELIVERY_ZONE: { http: 422, retryable: false, message: "Sorry, this address is outside our delivery area." },
  DPDP_CONSENT_REQUIRED: { http: 422, retryable: false, message: "Please accept the order data & WhatsApp consent to continue." },
  INVALID_OTP: { http: 422, retryable: true, message: "Incorrect PIN. Please check with the customer." },
  INVALID_OTP_CASH_RECORDED: { http: 422, retryable: true, message: "Cash collection recorded! PIN was incorrect — re-enter PIN." },
  DISCREPANCY_NOTE_REQUIRED: { http: 422, retryable: false, message: "Enter a reason for the cash shortage or excess." },
  VERBAL_KITCHEN_STOP_REQUIRED: { http: 422, retryable: false, message: "Confirm you have verbally told the kitchen to stop cooking before cancelling." },
  INVALID_PRINTER_ROLE: { http: 422, retryable: false, message: "Invalid target printer role specified." },
  RATE_LIMITED: { http: 429, retryable: true, message: "Too many requests. Please wait a moment and try again." },
  AUTH_LOCKED_COOLDOWN: { http: 429, retryable: true, message: "Too many failed PIN attempts. Try again in 5 minutes." },
  GATEWAY_TIMEOUT_RETRY: { http: 503, retryable: true, message: "Payment gateway is taking longer than usual. Retrying..." },
  SERVICE_UNAVAILABLE: { http: 503, retryable: true, message: "Service temporarily unavailable. Please try again shortly." },
  // BD-07d. Copy for this code is not in API §3.1; BD-41 records this wording for owner review.
  INVALID_STATE_TRANSITION: { http: 409, retryable: false, message: "This action isn't allowed in the order's current state." },
  // BD-60 (owner D4, 2026-12-11): an unexpected error never echoes a PostgreSQL message, detail or stack.
  INTERNAL_ERROR: { http: 500, retryable: false, message: "Something went wrong on our side. Please try again." },
  // BD-60: a JSON route called with another Content-Type (UNSUPPORTED_MEDIA_TYPE keeps its WebP copy for #63).
  UNSUPPORTED_CONTENT_TYPE: { http: 415, retryable: false, message: "Requests must be sent as JSON." },
  // BD-159 (owner 2026-12-21): a coupon code that cannot be used on this order; details.reason says why.
  COUPON_NOT_VALID: { http: 422, retryable: false, message: "This coupon can't be used on this order." },
} as const satisfies Record<string, { http: number; retryable: boolean; message: string }>;

export type ErrorCode = keyof typeof ERROR_CATALOG;
export const ERROR_CODES = Object.keys(ERROR_CATALOG) as ErrorCode[];
