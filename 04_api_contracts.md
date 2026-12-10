# Exhaustive API, Event & Error Contracts Specification (v2.1.0)

## 1. Document Metadata & Pre-Write Schema Reconciliation Notes

* **Project:** Nagaraju Restaurant Direct-Delivery System (`wtfear/BVR`)

* **Document Version:** `v2.1.0` (Synchronized with `v2.1.0` Dual-Mode Kitchen & Dual-Printer LAN Pivot — Domain 4 `D4-01`–`D4-03`)

* **Date:** 10 December 2026

* **Code Mapping:** Maps **1:1** to `packages/contracts/src/{enums,errors,rest,sse,wss}.ts`.

* **Authority Alignment:** Strictly additive to frozen `v2.1.0`, `docs/01_PRD.md`, and `docs/02_NFR_COMPLIANCE.md`.

### 1.1 Five Verified Schema & Operational Reconciliations (Locked Before Coding)

Verified programmatically against the combined 4-migration PostgreSQL 16 schema (`0001_init_v2.sql` + `0002_stage4b_deltas.sql` + `0003_prd_deltas.sql` + `0004_dual_printer_kot_mode.sql`). **Strict Enum Alignment:** Internal cooking state is ALWAYS canonical PostgreSQL enum `'KOT_PREPARING'` (never `'PREPARING'`); `'PREPARING'` appears strictly inside `public_stage` for Phase-2 `'KDS'` orders:

1. **`orders.delivered_at = now()` Mandatory Side Effect:** All **4** transitions entering `DELIVERED`—`SUBMIT_OTP_VALID`, `COUNTER_MANUAL_OVERRIDE`, `COUNTER_RECORD_CASH_AND_OVERRIDE`, and `COMPLETE_OFFLINE_HANDOVER`—MUST atomically set `orders.delivered_at = now()` so the 7-day WA #4 rating window (`delivered_at > now() - INTERVAL '7 days'`) is 100% deterministic.

2. **`cod_settlements` Shift-Settlement Enum Verified:** `0001_init_v2.sql` already includes `'HANDED_OVER_TO_COUNTER'` in `cod_settlements.status`. Therefore `POST /api/counter/settlements/ack` legally transitions `cod_settlements.status` (`'CASH_COLLECTED' → 'HANDED_OVER_TO_COUNTER'`) and `cash_handover_ledger.status` (`'PENDING_HANDOVER' → 'ACKNOWLEDGED'` + `shift_settlement_id`) in a single Rank `5 → 7` transaction.

3. **DPDP Zero-PII Event Log Rule & Column Alignment:**

   * `order_state_events.metadata_json` is append-only (`REVOKE UPDATE, DELETE ON order_state_events FROM app_runtime`). Producers are **strictly forbidden** from writing customer name, phone, or delivery address into `order_state_events.metadata_json`.

   * Exact column names locked: `checkout_sessions.delivery_addr_json` vs. `orders.delivery_address_json`.

   * Neither `customers.phone_e164` (`TEXT UNIQUE NOT NULL`) nor `orders.customer_phone_e164` (`TEXT NOT NULL`) carries a regex `CHECK` constraint, so `POST /api/admin/customers/:id/anonymize` cleanly writes `'anon_' || id` and `'REDACTED'` with zero SQL conflict.

4. **Physical Slip vs. Web Tracker Phone Rule:** `GET /api/orders/:id/public-status?t=` returns strictly **zero PII and zero PIN**. Physical 80mm rider delivery slips printed at Counter ST-13 include the **full 10-digit customer phone** so riders can call customers at Nalgonda apartment gates even during zero-4G drops.

5. **Deterministic Seed Upsert & Zone Free-Delivery Null Semantics:** `POST /api/admin/menu/bulk-import` and `seed.ts` generate deterministic UUIDv5 keys (project namespace `b9a7f310-7c4d-5e1a-9a11-000000000001`) from `slug` (category), `sku` (item), and `${sku}:${sku_suffix}` (variant) for idempotent re-runs. `delivery_zones.free_delivery_above_paise = NULL` unambiguously means **"no free-delivery threshold for this zone"** (always charges `delivery_fee_paise`), whereas new zones default to `39900` (`₹399`).

## 2. Wire Conventions, Security Headers & Pagination (`D4-03`)

* **Base Path & Casing:** All HTTP endpoints live under `/api`. Request bodies, query parameters, and JSON responses use strict **`snake_case`** matching PostgreSQL column names and `v2.1.0`.

* **Timestamps & Money:** All timestamps are ISO-8601 UTC strings (`2026-12-10T14:44:00.000Z`); all monetary values are integer paise (`*_paise`).

* **Headers:**

  * `Idempotency-Key`: Required UUIDv4 on all Class A (in-txn DB) and Class B (external Cashfree) mutations (`v2.1.0 §5.4`).

  * `X-Request-Id`: Server generates UUIDv7 if absent and echoes on every response + Pino log + error envelope.

  * **CSRF Enforcement (`v2.1.0 §8.2`):** All non-webhook `POST`/`PUT`/`PATCH`/`DELETE` routes enforce `Origin === 'https://order.nagarajurestaurant.in'` AND `Content-Type: application/json` (except `POST /api/admin/menu/:id/image`, which accepts `multipart/form-data` with `Origin` + Admin JWT + 2 MB / WebP magic-byte guard).

* **Standard Pagination Envelope:**

  ```json
  {
    "data": [],
    "pagination": {
      "limit": 25,
      "next_cursor": "019b...",
      "has_more": true
    }
  }
  
  ```

## 3. Canonical Error Envelope & Complete Error Code Catalog (`D4-02`)

Every non-2xx API response returns this exact JSON envelope:

```json
{
  "error": {
    "code": "ITEM_OUT_OF_STOCK",
    "message": "One or more items in your cart just sold out.",
    "retryable": false,
    "details": { "unavailable_variant_ids": ["019b..."] },
    "request_id": "019b..."
  }
}

```

### 3.1 Exhaustive Error Code Registry

| Error Code | HTTP | Retryable | Exact Client Recovery Action | User-Facing English Message | 
| ----- | ----- | ----- | ----- | ----- | 
| `VALIDATION_ERROR` | `400` | `false` | Highlight field paths in `details.fields` | `"Please check the highlighted fields."` | 
| `INVALID_PHONE_NUMBER` | `400` | `false` | Focus phone input | `"Enter a valid 10-digit Indian mobile number."` | 
| `INVALID_SIGNATURE` | `401` | `false` | Webhook reject (log security event) | `"Invalid webhook signature."` | 
| `UNAUTHENTICATED` | `401` | `true` | Staff: call `crossTabSingleFlightRefresh()` once, else redirect `/staff/login` | `"Session expired. Please sign in again."` | 
| `INVALID_CREDENTIALS` | `401` | `false` | Clear PIN input; show error | `"Incorrect phone number or PIN."` | 
| `FORBIDDEN_ROLE` | `403` | `false` | Hide/disable unauthorized action | `"You do not have permission for this action."` | 
| `CSRF_ORIGIN_MISMATCH` | `403` | `false` | Abort request | `"Request origin not allowed."` | 
| `PIN_ACCESS_DENIED` | `403` | `false` | Show 1-tap *"Verify via WhatsApp"* button on `/order/:id` | `"Verify your order via WhatsApp to view your Delivery PIN."` | 
| `TURNSTILE_FAILED` | `403` | `true` | Reset Turnstile widget and retry | `"Verification failed. Please try again."` | 
| `CUSTOMER_BLOCKED` | `403` | `false` | Block checkout; show Counter phone | `"Online ordering is restricted for this number. Please call the restaurant."` | 
| `NOT_FOUND` | `404` | `false` | Show empty/not-found state | `"The requested record was not found."` | 
| `VERSION_CONFLICT` | `409` | `true` | Sync state from `details.latest` + re-render card | `"This order was just updated by another staff member."` | 
| `IDEMPOTENCY_IN_PROGRESS` | `409` | `true` | Backoff `Retry-After: 1`s with same `Idempotency-Key` | `"Request is already processing. Please wait..."` | 
| `STORE_CLOSED` | `409` | `false` | Refresh `/api/store/availability`; show closed banner | `"Restaurant is currently closed. Next shift opens soon."` | 
| `PRICE_OR_ZONE_CHANGED` | `409` | `true` | Re-fetch `/api/menu` & recalculate cart summary | `"Menu prices or delivery fees updated. Please review your cart."` | 
| `ITEM_OUT_OF_STOCK` | `409` | `false` | Highlight `details.unavailable_variant_ids` with 1-tap Remove | `"Some items in your cart just sold out."` | 
| `OPEN_COD_LIMIT_REACHED` | `409` | `false` | Disable COD; highlight UPI button | `"You already have an active COD order. Please pay via UPI."` | 
| `RIDER_OFF_DUTY` | `409` | `true` | Open Counter modal *"Mark On-Duty & Assign Anyway"* or pick another rider | `"Selected rider just went Off-Duty."` | 
| `RIDER_BAG_CAP_REACHED` | `409` | `false` | Refresh rider chips; pick another rider | `"Rider has reached the maximum of 5 active bags."` | 
| `ASSIGNMENT_REVOKED` | `409` | `false` | Lock `/delivery` card red + show `Report Cash Taken Before Revoke` | `"This order was reassigned by Counter."` | 
| `COD_ALREADY_SETTLED_ADMIN_DISPUTE_REQUIRED` | `409` | `false` | Notify Counter to escalate to Admin | `"COD is already settled. Admin dispute reassignment required."` | 
| `OTP_LOCKED` | `409` | `false` | Show *"Contact Counter for PIN resend or voice override"* | `"PIN locked after 5 wrong attempts. Contact Counter."` | 
| `ALREADY_RATED` | `409` | `false` | Replace rating form with read-only thank-you card | `"You have already rated this order."` | 
| `NOTHING_TO_SETTLE` | `409` | `false` | Refresh `/counter/settlements` | `"No pending cash handovers found for this rider."` | 
| `SETTLEMENT_AMOUNT_CHANGED` | `409` | `true` | Re-fetch `/api/counter/settlements` and re-confirm cash count | `"Rider cash total changed while settling. Please review."` | 
| `RATING_WINDOW_EXPIRED` | `410` | `false` | Hide rating widget | `"The 7-day rating window for this order has closed."` | 
| `SESSION_EXPIRED` | `410` | `false` | Start a new checkout session preserving local cart | `"Your checkout session expired. Starting a fresh session."` | 
| `PAYLOAD_TOO_LARGE` | `413` | `false` | Show max `2 MB` image warning | `"File exceeds the 2 MB limit."` | 
| `UNSUPPORTED_MEDIA_TYPE` | `415` | `false` | Reject non-WebP image upload | `"Only WebP images are supported."` | 
| `IDEMPOTENCY_HASH_MISMATCH` | `422` | `false` | Generate a new `Idempotency-Key` | `"Duplicate request key used with different parameters."` | 
| `BELOW_MINIMUM_ORDER_VALUE` | `422` | `false` | Show `details.shortfall_paise` in sticky cart bar | `"Minimum order value is ₹149 before delivery fee."` | 
| `ORDER_VALUE_EXCEEDS_MAX` | `422` | `false` | Prompt customer to reduce cart below `₹5,000` | `"Maximum online order value is ₹5,000."` | 
| `COD_VALUE_CAP_EXCEEDED` | `422` | `false` | Disable COD; highlight UPI | `"Orders above ₹1,500 require UPI payment."` | 
| `OUT_OF_DELIVERY_ZONE` | `422` | `false` | Show serviceable Nalgonda localities + Counter phone CTA | `"Sorry, this address is outside our delivery area."` | 
| `DPDP_CONSENT_REQUIRED` | `422` | `false` | Highlight consent checkbox | `"Please accept the order data & WhatsApp consent to continue."` | 
| `INVALID_OTP` | `422` | `true` | Clear keypad; show `details.attempts_remaining` | `"Incorrect PIN. Please check with the customer."` | 
| `INVALID_OTP_CASH_RECORDED` | `422` | `true` | Update local bag state to `AWAITING_OTP` (cash safe!); prompt PIN re-entry (`RT-04`) | `"Cash collection recorded! PIN was incorrect — re-enter PIN."` | 
| `DISCREPANCY_NOTE_REQUIRED` | `422` | `false` | Focus discrepancy note field (`>= 5` chars) | `"Enter a reason for the cash shortage or excess."` |
| `VERBAL_KITCHEN_STOP_REQUIRED` | `422` | `false` | Focus verbal-stop confirmation checkbox in Counter cancel modal (`PRINTER_KOT` mode) | `"Confirm you have verbally told the kitchen to stop cooking before cancelling."` |
| `INVALID_PRINTER_ROLE` | `422` | `false` | Restrict `target_printer_role` to `'COUNTER_BILL'` or `'KITCHEN_KOT'` | `"Invalid target printer role specified."` | 
| `RATE_LIMITED` | `429` | `true` | Respect `Retry-After` header | `"Too many requests. Please wait a moment and try again."` | 
| `AUTH_LOCKED_COOLDOWN` | `429` | `true` | Disable login button until `details.retry_after_sec` (`RT-09`) | `"Too many failed PIN attempts. Try again in 5 minutes."` | 
| `GATEWAY_TIMEOUT_RETRY` | `503` | `true` | Retry after `Retry-After: 2`s with identical `Idempotency-Key` (`RT-03`) | `"Payment gateway is taking longer than usual. Retrying..."` | 
| `SERVICE_UNAVAILABLE` | `503` | `true` | Show maintenance / DB unavailable banner | `"Service temporarily unavailable. Please try again shortly."` | 

## 4. Complete Exhaustive REST Endpoint Registry (`D4-01`)

### 4.1 Group A — Public Store, Menu & Checkout

| Method & Path | Auth | Idemp. | Rate Limit | Request Body / Query | Success Response | Error Codes | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `GET /api/store/availability` | Public | None | `120/m/IP` | — | `200 { state, checkout_allowed, next_open_ist?, active_override? }` | `SERVICE_UNAVAILABLE` | 
| `GET /api/menu` | Public | None | `120/m/IP` | — | `200 MenuResponse` (categories, items, active variants, `menu_version`, `eta_base_min`) | `SERVICE_UNAVAILABLE` | 
| `GET /api/zones` | Public | None | `60/m/IP` | — | `200 { zones: [{ id, name, zone_type, delivery_fee_paise, min_order_value_paise, free_delivery_above_paise, est_delivery_min }] }` | `SERVICE_UNAVAILABLE` | 
| `POST /api/checkout/sessions` | Public | None | `30/m/IP` | `{}` | `201 { session_id, status: "MENU", menu_version, expires_at }` | `RATE_LIMITED` | 
| `PATCH /api/checkout/sessions/:sid/cart` | Public | None | `60/m/IP` | `{ items: [{ variant_id, qty }], special_instructions? }` | `200 CheckoutSummary` | `VALIDATION_ERROR`, `SESSION_EXPIRED`, `ITEM_OUT_OF_STOCK`, `BELOW_MINIMUM_ORDER_VALUE`, `ORDER_VALUE_EXCEEDS_MAX` | 
| `POST /api/checkout/sessions/:sid/details` | Public + Opt `ngr_cust_sess` | None | `30/m/IP` | `{ customer_name, phone, address: AddressInput, dpdp_consent: true, dpdp_consent_version }` | `200 { status: "PAYMENT_METHOD", zone_id, area_tag, pricing: PricingBreakdown, cod_unlocked_via_cookie: boolean }` *(never leaks `cod_eligible` without cookie, `RT-07`)* | `VALIDATION_ERROR`, `INVALID_PHONE_NUMBER`, `DPDP_CONSENT_REQUIRED`, `OUT_OF_DELIVERY_ZONE`, `STORE_CLOSED`, `CUSTOMER_BLOCKED`, `SESSION_EXPIRED` | 
| `POST /api/checkout/sessions/:sid/prepaid` | Public | **Class B** | `15/m/IP` | `{ menu_version }` | `201 { attempt_id, gateway_order_id, payment_session_id, amount_paise }` + sets `ngr_order_sess` | `STORE_CLOSED`, `PRICE_OR_ZONE_CHANGED`, `ITEM_OUT_OF_STOCK`, `BELOW_MINIMUM_ORDER_VALUE`, `ORDER_VALUE_EXCEEDS_MAX`, `IDEMPOTENCY_IN_PROGRESS`, `IDEMPOTENCY_HASH_MISMATCH`, `GATEWAY_TIMEOUT_RETRY` | 
| `POST /api/checkout/sessions/:sid/prepaid/retry` | Public | **Class B** | `15/m/IP` | `{ menu_version }` | `201 { attempt_id, gateway_order_id, payment_session_id, attempt_no }` | `STORE_CLOSED`, `ITEM_OUT_OF_STOCK`, `VERSION_CONFLICT`, `GATEWAY_TIMEOUT_RETRY` | 
| `POST /api/checkout/sessions/:sid/cod` | Public + `ngr_cust_sess` OR Turnstile | **Class A** | `3/h/ph, 5/h/IP, 80/h glob` | `{ menu_version, turnstile_token? }` | `201 { order_id, display_code, status_token }` (if cookie) OR `202 { status: "COD_OTP_PENDING" }` OR `200 { status: "UPI_REQUIRED_FIRST_ORDER" }` (`RT-07`) | `STORE_CLOSED`, `TURNSTILE_FAILED`, `COD_VALUE_CAP_EXCEEDED`, `OPEN_COD_LIMIT_REACHED`, `PRICE_OR_ZONE_CHANGED`, `ITEM_OUT_OF_STOCK`, `RATE_LIMITED` | 
| `POST /api/checkout/sessions/:sid/cod/verify-otp` | Public | **Class A** | `10/m/IP` | `{ otp }` | `201 { order_id, display_code, status_token }` + sets 90d `ngr_cust_sess` | `INVALID_OTP`, `STORE_CLOSED`, `ITEM_OUT_OF_STOCK`, `OPEN_COD_LIMIT_REACHED`, `SESSION_EXPIRED` | 
| `POST /api/checkout/sessions/:sid/switch-cod` | Public + `ngr_cust_sess` OR Turnstile | **Class B** | `10/m/IP` | `{ menu_version, turnstile_token? }` | `201 { order_id, display_code, status_token }` OR `202 { status: "COD_OTP_PENDING" }` OR `200 { status: "UPI_REQUIRED_FIRST_ORDER" }` | `STORE_CLOSED`, `TURNSTILE_FAILED`, `COD_VALUE_CAP_EXCEEDED`, `OPEN_COD_LIMIT_REACHED`, `VERSION_CONFLICT` | 
| `POST /api/payments/:attemptId/poll-cashfree` | `ngr_order_sess` \| Staff JWT | None | `20/m/IP` | `{}` | `200 { attempt_status, order_id?, status_token? }` | `UNAUTHENTICATED`, `NOT_FOUND`, `GATEWAY_TIMEOUT_RETRY` | 

### 4.2 Group B — Customer Tracking, PIN, Receipt, Rating & Saved Addresses

| Method & Path | Auth | Idemp. | Rate Limit | Request Body / Query | Success Response | Error Codes | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `GET /api/orders/:id/public-status` | `?t=<status_token>` | None | `60/m/IP` | Query `t` | `200 { display_code, status, public_stage: "ORDER_RECEIVED" \| "PREPARING" \| "PACKED" \| "OUT_FOR_DELIVERY" \| "DELIVERED" \| "CANCELLED" \| "FAILED", kitchen_mode_snapshot, payment_mode, estimated_delivery_min, items_count, total_paise, rider_first_name?, can_rate, rated_score?, refund_status? }` *(Decision `2B`: in `PRINTER_KOT`, `ORDER_PLACED`/`EXCEPTION_REVIEW`/`KOT_PREPARING` project as `ORDER_RECEIVED`; zero PII, zero PIN)* | `NOT_FOUND`, `FORBIDDEN_ROLE` | 
| `GET /api/orders/:id/pin` | `ngr_order_sess` \| `ngr_cust_sess` | None | `30/m/IP` | — | `200 { delivery_pin, expires_at }` | `PIN_ACCESS_DENIED`, `NOT_FOUND` | 
| `POST /api/orders/:id/reauth-wa` | `?t=<status_token>` + Turnstile | None | `3/h/ph` | `{ phone, turnstile_token, otp? }` | `202 { status: "OTP_SENT" }` OR `200 { verified: true }` (mints `ngr_order_sess`) | `TURNSTILE_FAILED`, `INVALID_OTP`, `RATE_LIMITED`, `NOT_FOUND` | 
| `GET /api/orders/:id/receipt` | `?t=<status_token>` \| Staff JWT | None | `30/m/IP` | Query `t` (if public) | `200 ReceiptDTO` (merchant legal/GSTIN/FSSAI, itemized snapshot, taxable, CGST, SGST, round-off, total, UTR) | `NOT_FOUND`, `FORBIDDEN_ROLE` | 
| `POST /api/orders/:id/rating` | `?t=<status_token>` | None | `5/m/IP` | Query `t`; Body `{ rating_score, rating_tags?, rating_note? }` | `201 { id, rating_score, rated_at }` | `VALIDATION_ERROR`, `ALREADY_RATED`, `RATING_WINDOW_EXPIRED`, `NOT_FOUND` | 
| `GET /api/customer/addresses` | `ngr_cust_sess` | None | `60/m/IP` | — | `200 { addresses: AddressRecord[] }` (max 3) | `UNAUTHENTICATED` | 
| `POST /api/customer/addresses` | `ngr_cust_sess` | None | `20/m/IP` | `AddressInput` | `201 { address: AddressRecord }` | `UNAUTHENTICATED`, `VALIDATION_ERROR` | 
| `DELETE /api/customer/addresses/:addrId` | `ngr_cust_sess` | None | `20/m/IP` | — | `204 No Content` | `UNAUTHENTICATED`, `NOT_FOUND` | 

### 4.3 Group C — Staff Auth & Profile

| Method & Path | Auth | Idemp. | Rate Limit | Request Body / Query | Success Response | Error Codes | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `POST /api/auth/staff/login` | Public | None | `10/m/IP` + `5` fails→`5m` lock (`RT-09`) | `{ phone, pin, device_label? }` | `200 { user: StaffProfile }` + sets `ngr_staff_at` (15m) & `ngr_staff_rt` (7d) | `INVALID_CREDENTIALS`, `AUTH_LOCKED_COOLDOWN`, `RATE_LIMITED` | 
| `POST /api/auth/staff/refresh` | `ngr_staff_rt` | None | `30/m/IP` | `{}` | `200 { refreshed: true }` (10s rotation grace window, `RT-08`) | `UNAUTHENTICATED` | 
| `POST /api/auth/staff/logout` | Staff JWT | None | `30/m/IP` | `{}` | `204 No Content` (revokes refresh token & clears cookies) | `UNAUTHENTICATED` | 
| `POST /api/auth/staff/change-pin` | Staff JWT | None | `5/h/user` | `{ current_pin, new_pin }` (`6`-digit numeric) | `200 { pin_changed_at }` (increments `token_version` & rotates session) | `UNAUTHENTICATED`, `INVALID_CREDENTIALS`, `VALIDATION_ERROR` | 
| `GET /api/auth/staff/me` | Staff JWT | None | `60/m/IP` | — | `200 { id, name, role, is_on_duty, phone_e164 }` | `UNAUTHENTICATED` | 

### 4.4 Group D & E — Counter, Dispatch, Settlements & Kitchen KDS Operations

| Method & Path | Auth | Idemp. | Rate Limit | Request Body / Query | Success Response | Error Codes | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `GET /api/orders` | `COUNTER` \| `KOT` \| `ADMIN` | None | `120/m/user` | Query `status?, date_ist?, limit?, cursor?` | `200 Paginated<OrderDetailDTO>` (`KOT` strips all customer PII) | `UNAUTHENTICATED`, `FORBIDDEN_ROLE` | 
| `GET /api/orders/:id` | `COUNTER` \| `KOT` \| `ADMIN` | None | `120/m/user` | — | `200 OrderDetailDTO` | `UNAUTHENTICATED`, `NOT_FOUND` | 
| `POST /api/orders/:id/transition` | `COUNTER` \| `KOT` \| `ADMIN` | **Class A** | `120/m/user` | `{ event, expected_version, reason?, verbal_kitchen_stop_confirmed?, note?, rider_id?, force_mark_on_duty?, custody_confirmed?, failure_fault_class?, override_reason?, voice_verified?, dispute_note? }` *(`COUNTER_ACCEPT`/`COUNTER_ACCEPT_EXCEPTION` → `KOT_PREPARING` in `PRINTER_KOT` or `KOT_SENT` in `KDS`, freezing `kitchen_mode_snapshot`; `ASSIGN_RIDER_DISPATCH` accepts `from='KOT_PREPARING'` in `PRINTER_KOT` or `'KOT_PACKED'` in `KDS`; `COUNTER_CANCEL_OVERRIDE` requires `verbal_kitchen_stop_confirmed: true` in `PRINTER_KOT` & runs `E25`)* | `200 { order: OrderDetailDTO }` | `VERSION_CONFLICT`, `FORBIDDEN_ROLE`, `RIDER_OFF_DUTY`, `RIDER_BAG_CAP_REACHED`, `COD_ALREADY_SETTLED_ADMIN_DISPUTE_REQUIRED`, `VERBAL_KITCHEN_STOP_REQUIRED`, `VALIDATION_ERROR`, `IDEMPOTENCY_IN_PROGRESS` | 
| `POST /api/orders/:id/ack-cancel` | `KOT` \| `ADMIN` | **Class A** | `60/m/user` | `{}` | `200 { kds_cancel_acked_at }` | `UNAUTHENTICATED`, `NOT_FOUND` | 
| `POST /api/orders/:id/reprint` | `COUNTER` \| `ADMIN` | **Class A** | `30/m/user` | `{ job_type?: "REPRINT" \| "KOT_REPRINT" \| "KOT_CANCEL_SLIP", target_printer_role?: "COUNTER_BILL" \| "KITCHEN_KOT" }` *(default `REPRINT` on `COUNTER_BILL`; **never** inserts a 2nd `'KOT_SLIP'`, preserving `uq_print_kot_slip`; supports `E26` Counter fallback)* | `201 { print_job_id, printer_role, job_type, status: "PENDING" }` | `UNAUTHENTICATED`, `NOT_FOUND`, `INVALID_PRINTER_ROLE`, `VALIDATION_ERROR` | 
| `GET /api/riders/dispatchable` | `COUNTER` \| `ADMIN` | None | `120/m/user` | — | `200 { on_duty: RiderChip[], off_duty: RiderChip[] }` (each with `active_bags`) | `UNAUTHENTICATED`, `FORBIDDEN_ROLE` | 
| `PATCH /api/riders/:id/duty` | `DELIVERY_BOY` (self) \| `COUNTER` \| `ADMIN` | None | `30/m/user` | `{ is_on_duty: boolean }` | `200 { rider_id, is_on_duty, active_bags, duty_updated_at }` (emits `RIDER_DUTY_UPDATED`) | `UNAUTHENTICATED`, `FORBIDDEN_ROLE`, `NOT_FOUND` | 
| `POST /api/refunds/:rid/execute` | `COUNTER` (`STANDARD`) \| `ADMIN` (`INSTANT`) | **Class B** | `20/m/user` | `{ refund_speed: "STANDARD" \| "INSTANT" }` (`RT-14`) | `200 { refund_id, cf_refund_id, status: "REFUND_INITIATED" }` | `FORBIDDEN_ROLE`, `VERSION_CONFLICT`, `GATEWAY_TIMEOUT_RETRY` | 
| `POST /api/refunds/:rid/manual-confirm` | `COUNTER` \| `ADMIN` | **Class A** | `20/m/user` | `{ cf_refund_id?, refund_arn, reason }` | `200 { status: "MANUAL_DASHBOARD_CONFIRMED" }` | `VALIDATION_ERROR`, `VERSION_CONFLICT` | 
| `GET /api/counter/settlements` | `COUNTER` \| `ADMIN` | None | `60/m/user` | Query `rider_id?` | `200 { riders: [{ rider_id, name, expected_paise, pending_orders: [...], pg_upi_settled_paise }] }` | `UNAUTHENTICATED`, `FORBIDDEN_ROLE` | 
| `POST /api/counter/settlements/ack` | `COUNTER` \| `ADMIN` | **Class A** | `30/m/user` | `ShiftSettlementInput` | `201 { settlement_id, expected_paise, actual_collected_paise, discrepancy_paise, settled_count }` | `NOTHING_TO_SETTLE`, `SETTLEMENT_AMOUNT_CHANGED`, `DISCREPANCY_NOTE_REQUIRED`, `IDEMPOTENCY_IN_PROGRESS` | 
| `PATCH /api/menu/items/:id/availability` | `COUNTER` \| `KOT` \| `ADMIN` | None | `60/m/user` | `{ is_available: boolean }` | `200 { id, is_available, menu_version }` | `NOT_FOUND`, `FORBIDDEN_ROLE` | 
| `PATCH /api/menu/variants/:id/availability` | `COUNTER` \| `KOT` \| `ADMIN` | None | `60/m/user` | `{ is_available: boolean }` | `200 { id, is_available, menu_version }` | `NOT_FOUND`, `FORBIDDEN_ROLE` | 
| `PATCH /api/menu/categories/:id/availability` | `COUNTER` \| `KOT` \| `ADMIN` | None | `60/m/user` | `{ is_available: boolean }` | `200 { id, is_available, menu_version }` | `NOT_FOUND`, `FORBIDDEN_ROLE` | 

### 4.5 Group F — Delivery Boy Operations

| Method & Path | Auth | Idemp. | Rate Limit | Request Body / Query | Success Response | Error Codes | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `GET /api/delivery/assignments` | `DELIVERY_BOY` | None | `120/m/user` | — | `200 { assignments: RiderBagDTO[], cash_in_hand_paise }` | `UNAUTHENTICATED` | 
| `GET /api/delivery/history` | `DELIVERY_BOY` | None | `60/m/user` | Query `date_ist?, limit?, cursor?` | `200 Paginated<RiderHistoryDTO>` | `UNAUTHENTICATED` | 
| `POST /api/assignments/:aid/start-handover` | `DELIVERY_BOY` | **Class A** | `60/m/user` | `{ expected_version }` | `200 { status: "AWAITING_COD_SETTLEMENT" \| "AWAITING_OTP", version }` | `VERSION_CONFLICT`, `ASSIGNMENT_REVOKED`, `FORBIDDEN_ROLE` | 
| `POST /api/assignments/:aid/confirm-cash` | `DELIVERY_BOY` | **Class A** | `60/m/user` | `{ expected_version }` *(amount immutable = `expected_paise`)* | `200 { cod_status: "CASH_COLLECTED", assignment_status: "AWAITING_OTP", version }` | `VERSION_CONFLICT`, `ASSIGNMENT_REVOKED` | 
| `POST /api/assignments/:aid/doorstep-qr` | `DELIVERY_BOY` | **Class B** | `20/m/user` | `{ expected_version }` | `201 { attempt_id, gateway_order_id, payment_link_url, qr_payload, expires_at }` | `VERSION_CONFLICT`, `ASSIGNMENT_REVOKED`, `GATEWAY_TIMEOUT_RETRY` | 
| `POST /api/assignments/:aid/switch-cash` | `DELIVERY_BOY` | **Class B** | `20/m/user` | `{ expected_version }` | `200 { cod_status: "CASH_COLLECTED" \| "SETTLED_VIA_PG", assignment_status: "AWAITING_OTP", version }` | `VERSION_CONFLICT`, `ASSIGNMENT_REVOKED` | 
| `POST /api/assignments/:aid/submit-otp` | `DELIVERY_BOY` | **Class A** | `30/m/user` | `{ expected_version, otp }` | `200 { status: "COMPLETED", delivered_at }` | `INVALID_OTP`, `OTP_LOCKED`, `VERSION_CONFLICT`, `ASSIGNMENT_REVOKED` | 
| `POST /api/assignments/:aid/complete-offline-handover` | `DELIVERY_BOY` | **Class A** | `30/m/user` | `CompleteOfflineHandoverInput` (`RT-04`) | `200 { status: "COMPLETED", delivered_at }` | `INVALID_OTP_CASH_RECORDED`, `OTP_LOCKED`, `VERSION_CONFLICT`, `ASSIGNMENT_REVOKED` | 
| `POST /api/assignments/:aid/request-failure` | `DELIVERY_BOY` | **Class A** | `20/m/user` | `{ expected_version, reason }` | `200 { status: "FAILURE_REQUESTED", version }` | `VALIDATION_ERROR`, `VERSION_CONFLICT`, `ASSIGNMENT_REVOKED` | 
| `POST /api/assignments/:aid/report-revoked-cash` | `DELIVERY_BOY` | **Class A** | `10/m/user` | `{ note? }` | `201 { ledger_status: "DISPUTED" }` | `NOT_FOUND`, `FORBIDDEN_ROLE` | 

### 4.6 Group G & H — Admin, Compliance, Webhooks, SSE, WSS & Probes

| Method & Path | Auth | Idemp. | Rate Limit | Request Body / Query | Success Response | Error Codes | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `PUT /api/admin/store/schedules` | `ADMIN` | None | `30/m/user` | `{ shifts: StoreShiftInput[] }` | `200 { shifts }` | `VALIDATION_ERROR`, `FORBIDDEN_ROLE` | 
| `PUT /api/admin/store/date-overrides/:dateIst` | `ADMIN` | None | `30/m/user` | `{ is_closed, custom_shifts_json?, reason }` | `200 { override }` | `VALIDATION_ERROR` | 
| `POST /api/admin/store/overrides` | `COUNTER` \| `ADMIN` | None | `20/m/user` | `{ mode: "FORCE_CLOSED" \| "FORCE_OPEN", reason, expires_at }` (`<= 12h`) | `201 { id, mode, expires_at }` | `VALIDATION_ERROR` | 
| `DELETE /api/admin/store/overrides/:id` | `COUNTER` \| `ADMIN` | None | `20/m/user` | — | `204 No Content` | `NOT_FOUND` | 
| `POST /api/admin/menu/categories`, `PATCH /api/admin/menu/categories/:id`, `DELETE /api/admin/menu/categories/:id` | `ADMIN` | None | `60/m/user` | `{ name, name_te?, sort_order, is_available }` | `201` / `200` / `204` *(soft-delete `archived_at`)* | `VALIDATION_ERROR`, `NOT_FOUND` | 
| `POST /api/admin/menu/items`, `PATCH /api/admin/menu/items/:id`, `DELETE /api/admin/menu/items/:id` | `ADMIN` | None | `60/m/user` | `{ category_id, name, name_te?, description?, description_te?, diet_type, prep_time_min, packaging_fee_paise, allergens, sort_order, variants }` | `201` / `200` / `204` *(syncs `menu_items.price_paise`)* | `VALIDATION_ERROR`, `NOT_FOUND` | 
| `POST /api/admin/menu/items/:id/variants` / `PATCH` / `DELETE /api/admin/menu/variants/:id` | `ADMIN` | None | `60/m/user` | `{ label, label_te?, price_paise, is_default, sort_order, is_available }` | `201` / `200` / `204` | `VALIDATION_ERROR`, `NOT_FOUND` | 
| `POST /api/admin/menu/:id/image` | `ADMIN` (`multipart/form-data`) | None | `30/m/user` | `file` (`<= 2 MB`, `RIFF....WEBP` magic bytes, `RT-18`) | `200 { image_url }` | `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`, `NOT_FOUND` | 
| `POST /api/admin/menu/bulk-import` | `ADMIN` | **Class A** | `5/h/user` | `menu_import_template.json` payload | `200 { categories_upserted, items_upserted, variants_upserted, menu_version }` | `VALIDATION_ERROR` | 
| `POST /api/admin/zones` / `PATCH /api/admin/zones/:id` | `ADMIN` | None | `30/m/user` | `{ name, zone_type, geojson, delivery_fee_paise, min_order_value_paise, free_delivery_above_paise, est_delivery_min, allow_manual_verify, is_active }` | `201` / `200` | `VALIDATION_ERROR`, `NOT_FOUND` | 
| `GET` / `POST /api/admin/staff`, `PATCH /api/admin/staff/:id`, `POST /api/admin/staff/:id/deactivate` | `ADMIN` | None | `30/m/user` | `{ name, phone, role, pin? }` | `200` / `201` *(deactivate returns `{ active_order_ids }` & emits `RIDER_DEACTIVATED_WITH_BAGS`)* | `VALIDATION_ERROR`, `NOT_FOUND` | 
| `GET` / `PUT /api/admin/settings` | `ADMIN` | None | `20/m/user` | `tax_config`, `pricing_defaults`, `merchant_legal`, `kitchen_mode: { mode: "PRINTER_KOT" \| "KDS", kot_print_sla_sec, kot_reprint_max_age_min }` | `200 { settings }` | `VALIDATION_ERROR` | 
| `GET /api/admin/reports/daily-ledger` | `ADMIN` | None | `30/m/user` | Query `from_ist, to_ist` | `200 { days: DailyLedgerRow[], shift_discrepancies: [...] }` | `VALIDATION_ERROR` | 
| `GET /api/admin/reports/gst-export` | `ADMIN` | None | `10/m/user` | Query `from_ist, to_ist, format=csv` | `200 text/csv` (`GstReportExportRow` columns) | `VALIDATION_ERROR` | 
| `GET /api/admin/ratings` | `ADMIN` | None | `30/m/user` | Query `days=30, max_score?` | `200 { avg_score, rated_pct, tag_counts, low_ratings: [...] }` | `VALIDATION_ERROR` | 
| `POST /api/admin/customers/:id/anonymize` | `ADMIN` | **Class A** | `10/m/user` | `{ reason }` | `200 { customer_id, anonymized_at, orders_scrubbed }` | `NOT_FOUND` | 
| `GET /api/admin/health` | `ADMIN` | None | `60/m/user` | — | `200 { db_ok, boss_ok, st13_printers_health: { COUNTER_BILL, KITCHEN_KOT }, st13_last_seen_at, kitchen_mode, wa_billing_blocked, lru_keys, rss_mb }` | `UNAUTHENTICATED` | 
| `POST /api/admin/device-tokens`, `DELETE /api/admin/device-tokens/:id` | `ADMIN` | None | `10/m/user` | `{ device_name, expires_at? }` | `201 { id, plaintext_token_once }` / `204` | `VALIDATION_ERROR`, `NOT_FOUND` | 
| `POST /api/webhooks/cashfree` | Raw-body HMAC-SHA256 | Dedup | Bypass WAF | Cashfree Event JSON | `200 { ok: true }` | `INVALID_SIGNATURE` | 
| `GET` / `POST /api/webhooks/whatsapp` | Verify Token / `X-Hub-Signature-256` | Dedup | Bypass WAF | Meta Webhook JSON | `200 { ok: true }` | `INVALID_SIGNATURE` | 
| `GET /api/sse/stream` | Staff JWT + `Last-Event-ID` | None | `20` conns | Query `channel` | `200 text/event-stream` | `UNAUTHENTICATED`, `FORBIDDEN_ROLE` | 
| `GET /api/wss/print-agent` | `Bearer <device_token>` | None | `2` conns | WSS Upgrade | `101 Switching Protocols` | `UNAUTHENTICATED` | 
| `GET /api/healthz` & `GET /api/readyz` | Public | None | `120/m/IP` | — | `200 { status: "ok" }` | `SERVICE_UNAVAILABLE` | 

## 5. Critical Complex DTOs (TypeScript / Zod Contracts)

```ts
import { z } from 'zod';

export const PricingBreakdownSchema = z.object({
  subtotal_paise: z.number().int().nonnegative(),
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

```

## 6. Typed SSE & WSS Event Payload Contracts (`D4-03`)

All **11** SSE event types stream over `GET /api/sse/stream` using the MVCC-safe `txid < snap_xmin` `Last-Event-ID` watermark (`RT-01`):

| SSE Event Type | Allowed Channels | Exact JSON `data` Payload | Privacy / Scoping Guard | 
| ----- | ----- | ----- | ----- | 
| `ORDER_EVENT` | `counter`, `kot`, `delivery`, `admin` | `{ event_seq, order_id, display_code, area_tag, aggregate, from_status, to_status, version, updated_at, kot_emergency_flagged?, exception_reasons?, assigned_rider_id? }` | `kot` receives **zero** customer name/phone/address/UTR; `delivery` receives **strictly** rows where `assigned_rider_id === jwt.sub` | 
| `MENU_UPDATED` | `counter`, `kot`, `admin` | `{ menu_version, changed_entity: "CATEGORY" \| "ITEM" \| "VARIANT", entity_id, is_available }` | — | 
| `STORE_STATUS_UPDATED` | `counter`, `kot`, `delivery`, `admin` | `{ state, checkout_allowed, next_open_ist?, active_override? }` | — | 
| `RIDER_DUTY_UPDATED` | `counter`, `delivery`, `admin` | `{ rider_id, is_on_duty, active_bags, duty_updated_at }` | `delivery` receives own `rider_id` only | 
| `RIDER_DEACTIVATED_WITH_BAGS` | `counter`, `admin` | `{ rider_id, rider_name, active_order_ids: string[], requires_admin_dispute: boolean }` | Never sent to `kot`/`delivery` | 
| `WA_BILLING_BLOCKED` | `counter`, `admin` | `{ blocked: boolean, error_code: "131042", detected_at }` | — | 
| `PRINTER_HEALTH` | `counter`, `admin` | `{ device_name, printers: { COUNTER_BILL, KITCHEN_KOT }, audio_muted, last_seen_at }` | — |
| `KOT_PRINT_ALERT` | `counter`, `admin` | `{ order_id, display_code, job_id, job_type, printer_role, elapsed_sec, severity: "RED" }` | Triggered by `E22b` `90s` unprinted KOT sweep; never sent to `kot`/`delivery` | 
| `HEARTBEAT` | All 4 channels | `: heartbeat <epoch_sec>` (SSE comment frame every `20s`) | Keeps Cloudflare proxy alive | 
| `FULL_RESYNC` | All 4 channels | `{ reason: "GAP_EXCEEDS_200", latest_seq }` | Client re-fetches portal snapshot | 
| `SERVER_RESTART` | All 4 channels | `{ retry_ms: 1500 }` (emitted during 12s `SIGTERM` drain) | Client reconnects with jitter | 

* **Print Agent WSS Protocol (`/api/wss/print-agent`):** All 6 bi-directional WSS frames (`HEARTBEAT`, `PRINT_JOB`, `PRINT_ACK`, `PRINT_FAIL`, `OVERLAY_SYNC`, `PING`/`PONG`) follow the frozen schema in `docs/canonical/nagaraju_system_architecture_v2_1_0.md §6.3` verbatim without modification.