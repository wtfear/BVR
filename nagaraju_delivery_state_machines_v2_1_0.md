# Delivery Order State Machines & Production Engineering Specification (v2.1.0)

## 1. Document Metadata, Superseded Specs & Locked Founder Decisions (D-01–D-11)

* **Project:** Nagaraju Restaurant Direct-Delivery System (WTFearB)

* **Location:** Near Shivaji Statue, Nalgonda, Telangana (`Asia/Kolkata`, IST)

* **Specification Version:** `v2.1.0` (Canonical Production Freeze — incorporates `v2.0.2` Red-Team Hardening Delta `RT-01`–`RT-19` + `v2.1.0` Dual-Mode Kitchen `PRINTER_KOT`/`KDS` & Dual-Printer LAN `:9100` Pivot)

* **v2.0.2 Changelog:** Reconciled infra/costs with `ADR-01`–`ADR-03` (Caddy SPA, AWS RDS PG16 Mumbai, zero Redis); replaced `uq_outbox_dedup` with deterministic `dedup_key` (`RT-02`); deferred Class B parent state mutations to Txn 2 + added `UPI_QR_PENDING → UNCOLLECTED` rollback (`RT-03`); added atomic `complete-offline-handover` with partial cash commit `422 INVALID_OTP_CASH_RECORDED` (`RT-04`); added Cloudflare Turnstile + 3-tier OTP rate limits + anti-enumeration (`RT-07`); hardened `evaluateStoreAvailability()` & `store_schedules` midnight `CHECK` (`RT-11`, `RT-17`); restricted `INSTANT` refunds to Admin & defaulted Cashfree to UPI (`RT-14`); added `COUNTER_RECORD_CASH_AND_OVERRIDE` + 90m post-close `EXCEPTION_REVIEW` auto-refund (`RT-16`); added `otp_ciphertext` rotation on `COUNTER_RESEND_OTP` (`RT-19`).

* **v2.1.0 Changelog:** Upgraded `D-03` to Dual-Mode Kitchen Operations (`kitchen_mode = 'PRINTER_KOT' | 'KDS'`), running `PRINTER_KOT` on Day-0 with 2 dedicated 80mm RJ45 LAN `:9100` printers (`COUNTER_BILL` `192.168.1.200` + `KITCHEN_KOT` `192.168.1.201`, bypassing Windows Print Spooler completely alongside Petpooja's 2 printers on Counter ST-13) while keeping `/kot` KDS built in Slice 3 for zero-code Phase-2 activation; locked Decision `1A` WhatsApp cadence (WA #1 on `ORDER_PLACED` → zero WA while cooking → WA #3 on dispatch → WA #4 on `DELIVERED`), Decision `2B` `public_stage` tracker projection (`ORDER_PLACED`/`EXCEPTION_REVIEW`/`KOT_PREPARING` project as `ORDER_RECEIVED` in `PRINTER_KOT` mode), Decision `3A` 1-tap Counter rush-hour dispatch (`COUNTER_ACCEPT → KOT_PREPARING` freezing `orders.kitchen_mode_snapshot`, `ASSIGN_RIDER_DISPATCH` directly from `KOT_PREPARING → DISPATCHED`), and Decision `4A` additive migration `0004_dual_printer_kot_mode.sql` (leaving `0001`–`0003` untouched); added `E22b` 90s unprinted KOT SLA alarm, `E23b` stale KOT `15m` / `KOT_CANCEL_SLIP` `30m` reconnect guard, `E25` Cancel-Before-KOT-Print ghost prevention, and `E26` Kitchen Printer Hardware Death → Counter Printer fallback (`E1`–`E26`).

* **Date:** 10 December 2026

* **Status:** Frozen Implementation Baseline (Build-Ready)

* **Scope:** Direct delivery orders only. Petpooja POS continues separately for dine-in on the Counter Windows PC and is **not** integrated.

* **Supersedes:** Replaces all state machines, schemas, and notification rules in `nagaraju_direct_delivery_master_spec_v0_5.md`, `nagaraju_restaurant_delivery_order_state_machines_v0_6_final.html`, and `nagaraju_delivery_state_machines_v1_0.md`.

* **Infrastructure Baseline:** Vite + React 19 5-Role SPA served by Caddy 2 on **AWS Lightsail Mumbai 2 GB RAM (`$12/mo`)** behind Cloudflare Free CDN, single Fastify 5 + `pg-boss` + 32 MB in-process LRU container (zero Redis; `ADR-02`), **AWS RDS PostgreSQL 16 (`db.t4g.micro`, Mumbai `ap-south-1a`, VPC Peering, KMS, 7-day PITR; `ADR-03`)**, Cloudflare R2, Cashfree PG API (`2026-01-01`), Direct Meta WhatsApp Cloud API, Counter Scantech ST-13 (Win 10 Session 1 Go Print Agent driving **2 dedicated 80mm RJ45 LAN `:9100` printers** — `COUNTER_BILL` `192.168.1.200` + `KITCHEN_KOT` `192.168.1.201` — bypassing Windows Print Spooler alongside Petpooja's 2 printers), and Kitchen Scantech ST-A18 (Android 11 Zero-Touch Kiosk `/kot`, built in Slice 3 and held for Phase-2 `KDS` activation).

### Locked Founder Decisions (D-01–D-11)

| ID | Subsystem | Locked Decision | 
| ----- | ----- | ----- | 
| **D-01** | Customer WhatsApp Cadence | **4-Touchpoint Flow (Locked Decision `1A`):** (1) **WA #1** (`order_confirmed_prepaid` / `order_placed_cod`) immediately on `ORDER_PLACED` (instant payment/order reassurance) → **zero WA while cooking**; (2) **WA #2** Exception/Termination (`COUNTER_REJECTED`, `CANCELLED_BY_COUNTER`, `LATE_CAPTURED` auto-refund, `DELIVERY_FAILED`); (3) **WA #3** (`out_for_delivery_dispatch`) triggered strictly on Rider Assignment (`DISPATCHED`: packed & out with Rider Name + Phone + 4-digit Handover PIN); (4) **WA #4** (`order_delivered_feedback`) on `DELIVERED`. | 
| **D-02** | Doorstep COD-to-UPI Rail | **Cashfree Dynamic Payment Link / Dynamic QR** with automatic `PAYMENT_SUCCESS_WEBHOOK` confirmation. Single-rail settlement only (100% Cash OR 100% Cashfree QR; zero partial splits). QR-to-Cash switchback calls Cashfree Terminate Order API (`PATCH /pg/orders/{id}`); any subsequent late QR capture auto-routes to `LATE_CAPTURED` and automated refund. | 
| **D-03** | Kitchen Hardware (Dual-Mode `v2.1.0`) | **Dual-Mode Kitchen (`store_settings['kitchen_mode'] = 'PRINTER_KOT' \| 'KDS'`).** **Day-0 Live Mode (`PRINTER_KOT`):** 2 dedicated 80mm RJ45 Ethernet LAN `:9100` printers — `COUNTER_BILL` (`192.168.1.200`, Counter 1kVA UPS) and `KITCHEN_KOT` (`192.168.1.201`, Kitchen Cat6 + built-in `ESC B` buzzer + dedicated 600VA UPS + color-coded tape) — driven directly via raw `TCP :9100` by ST-13 Go Print Agent, completely bypassing Windows Print Spooler so Petpooja's 2 printers on ST-13 never interfere. **Phase-2 Mode (`KDS`):** Scantech ST-A18 Android 11 `/kot` KDS remains built in Slice 3 (flashing red `CANCELLED — STOP COOKING [ACK]` + buzzer, non-terminal `Flag Kitchen Emergency`, 5s `MARK_PACKED` commit bar) and activates anytime via Admin setting with zero code or schema changes. | 
| **D-04** | Checkout COD Verification | First-time users (`delivered_orders_count == 0`) are **Prepaid-only** (blocked server-side without leaking `cod_eligible` prior to Turnstile verification). Returning users (`delivered_orders_count >= 1`) unlock COD via 90-day `HttpOnly` `ngr_cust_sess` cookie OR Turnstile-gated, 3-tier rate-limited Meta Authentication OTP (`returning_cod_otp`); if `delivered_orders_count == 0` after Turnstile, zero Meta WA OTP is sent and UI directs customer to UPI. | 
| **D-05** | Menu & Price Authority | **Admin-only** item and price CRUD (`menu_categories`, `menu_items`). Counter and Kitchen (KOT) have 1-tap Item/Category On/Off availability toggles only. | 
| **D-06** | Infrastructure Sizing | **AWS Lightsail Mumbai 2 GB RAM (`$12/mo`)** + **AWS RDS `db.t4g.micro` Mumbai**, OWASP-tuned Argon2id (`m=19456 KiB, t=2, p=1`) behind a bounded `Semaphore(2)` (`maxQueue=4`, `acquireTimeoutMs=1500`) + pre-semaphore per-phone lockout, and an in-process 32 MB `lru-cache` reserved strictly for disposable caches (zero Redis; never auth revocations, OTPs, or heartbeats). | 
| **D-07** | Late Cashfree Captures | **Strict Refund-Only.** Cashfree `order_expiry_time = 10m` (checkout) / `5m` (doorstep), Cashfree Dashboard Transaction TTL = `10m`, internal `PaymentAttempt` expiry = `22m` (checkout) / `17m` (doorstep). Any capture arriving after internal expiry, after session `ABANDONED`, or after an `Order` already exists for that session transitions to `LATE_CAPTURED` — never creates an `Order`, atomically inserts `refund_ledger(REFUND_DUE)`, triggers auto Cashfree Refund API, and sends Customer WA #2. | 
| **D-08** | Refund Execution | **Automated / 1-Click Cashfree Create Refund API** (`POST /pg/orders/{order_id}/refunds`, `x-idempotency-key: refund_id`, `refund_speed: STANDARD` default; `INSTANT` toggle restricted strictly to **Admin** role; `uq_one_refund_per_attempt` prevents duplicate refund obligations) + `REFUND_STATUS_WEBHOOK` (`SUCCESS` / `CANCELLED`), with audited manual Cashfree Dashboard fallback if the API fails. | 
| **D-09** | Order ID Format | Internal **UUIDv7 primary key** (`orders.id`) for all APIs and URLs; sequential human-readable **`display_code` (`NLG-YYMMDD-NNN`)** assigned strictly upon `Order` creation (never wasted on abandoned `CheckoutSession`s), paired with a compact **`area_tag`** on Counter/Rider UI and printed bills. | 
| **D-10** | Prepaid Counter SLA & Store-Close In-Flight Payments | Already-paid Prepaid orders **never** auto-reject on `E1` Counter SLA timeout while store is open (escalating audio, always-on-top Win32 overlay, and Admin alerts until explicit Accept or Reject+Refund). Unpaid COD orders auto-reject after 10m unaccepted SLA. Valid non-expired Prepaid captures arriving after store close or stock-out route to unified **`EXCEPTION_REVIEW`** (`exception_reasons[]`), with a configurable 90m post-close auto-refund ceiling (`store_settings['exception_review_post_close_auto_refund_min'] = 90`) so unstaffed overnight orders never rot. | 
| **D-11** | Store Operating Hours & Overrides | Dedicated **8th Orthogonal Sub-Machine (`StoreAvailability`)** supporting per-day recurring multi-shift IST schedules (including midnight-crossing shifts), date/holiday overrides, `last_order_cutoff_min` buffer, read-only menu browsing when closed, and mandatory auto-expiring `FORCE_CLOSED` / `FORCE_OPEN` manual overrides. | 

## 2. The 12 Non-Negotiable System Invariants (Frozen Laws)

 1. **Single CAS Transition Gateway:** Every state mutation across all sub-machines executes inside a PostgreSQL transaction using `UPDATE <table> SET status = :to, version = version + 1 WHERE id = :id AND status = :from AND version = :expected_version` (`rowcount == 1`), appending an immutable `order_state_events` audit row (`event_seq BIGSERIAL`, zero `UPDATE`/`DELETE` grants for the app DB role).

 2. **Lock-First Idempotency & Retry-Safe Webhooks:** All client mutations acquire `idempotency_keys(key, actor_id, request_hash, status)` via `INSERT ... ON CONFLICT DO NOTHING` before executing side effects (`IN_PROGRESS` returns `409 Retry-After: 1`; `COMPLETED` with matching hash replays response; mismatched hash returns `422`). Webhooks verify raw-body HMAC-SHA256 (`fastify-raw-body`), run a fast read-only `webhook_events(provider, event_id)` dedup check **before** issuing any outbound `GET /pg/orders/{gateway_order_id}` verification on stale `>5m` Cashfree webhooks (`RT-18`), and atomically `INSERT ... ON CONFLICT DO NOTHING` inside the commit transaction without dropping valid retries older than 5 minutes.

 3. **One Session, At Most One Order:** `orders.checkout_session_id UNIQUE NOT NULL` plus partial unique index `uq_one_captured_checkout` make double-order creation across payment retries or Prepaid-to-COD switches mathematically impossible. Any late capture arriving after an `Order` already exists for that session routes strictly to `LATE_CAPTURED` and automated refund.

 4. **Immutable Integer-Paise Snapshots:** All monetary amounts are stored as `INTEGER` paise (`> 0`). Totals are calculated strictly server-side from `menu_items.price_paise` at `menu_version`, frozen in `items_snapshot_json` on `AWAITING_PAYMENT` / `LOCKED`, and verified against `webhook.amount_paise == payment_attempt.amount_paise` before `Order` creation.

 5. **Cashfree TTL Supersedes Internal Expiry:** Checkout (`10m` Cashfree `order_expiry_time` + `10m` Cashfree Transaction TTL → `22m` internal expiry) and Doorstep QR (`5m` + `10m` → `17m` internal expiry) eliminate premature expiry collisions. Every Prepaid retry (`-ATT2`, `-ATT3`) re-validates `StoreAvailability IN ('OPEN','FORCE_OPEN')` and live stock, and bumps `checkout_sessions.expires_at = GREATEST(expires_at, attempt.expires_at + INTERVAL '5 minutes')`.

 6. **No Unverified COD Unlock & Anti-Enumeration:** First-time users (`delivered_orders_count == 0`) cannot select COD and unauthenticated `/details` responses never leak `cod_eligible`. Returning users unlock COD strictly via `HttpOnly` `ngr_cust_sess` cookie bound to `phone_e164` or Cloudflare Turnstile-gated, 3-tier rate-limited (`<=3/hr/phone`, `<=5/hr/IP`, `<=80/hr` global) `returning_cod_otp` (max 3 attempts, 5m TTL in Postgres `cod_verification_otps`; zero WA sent if `delivered_orders_count == 0`).

 7. **Pay-First, OTP-Second & Single-Rail COD:** COD orders cannot enter `AWAITING_OTP` until `cod_settlements.status` is 100% `CASH_COLLECTED` (fixed to `expected_paise`, no rider free-text edits) or 100% `UPI_CONFIRMED` / `SETTLED_VIA_PG`. Offline basement handovers execute atomically via `complete-offline-handover` (committing valid cash even if OTP is wrong: `422 INVALID_OTP_CASH_RECORDED`); dead rider hardware recovers via audited `COUNTER_RECORD_CASH_AND_OVERRIDE`. `E5` Counter reassignment is blocked once COD is settled (requiring `ADMIN_DISPUTE_REASSIGN`), and any open doorstep QR is terminated and reset to `UNCOLLECTED` upon reassignment.

 8. **Counter Is Sole Cancellation & Failure Authority:** Kitchen has zero terminal cancel transitions. In `PRINTER_KOT` mode, `COUNTER_CANCEL_OVERRIDE` requires mandatory `reason` + `verbal_kitchen_stop_confirmed: true` (`cancel_verbal_confirmed_at = now()`) and applies `E25` cancel-before-KOT-print protection (`STALE_SKIPPED` if unprinted, or `KOT_CANCEL_SLIP` with `ESC B` buzzer if already claimed/printed). In `KDS` mode, ST-A18 exposes only pre-accept `KOT_REJECT_REQUESTED`, non-terminal `FLAG_KITCHEN_EMERGENCY`, a 5-second client-side commit bar for `MARK_PACKED`, and a mandatory red `CANCELLED — STOP COOKING [ACK]` card. Delivery Boy cannot self-close `DELIVERY_FAILED` or bypass the `E5` Counter Custody Gate.

 9. **Fault-Gated Zero-Silent Refunds:** Prepaid `COUNTER_REJECTED`, `CANCELLED_BY_COUNTER`, `LATE_CAPTURED`, `DOORSTEP_DUPLICATE_QR`, and `DELIVERY_FAILED(RESTAURANT_OR_RIDER_FAULT)` atomically insert `refund_ledger(status='REFUND_DUE')` in the same DB transaction. `DELIVERY_FAILED(CUSTOMER_FAULT)` sets `refund_eligibility = 'ADMIN_DISCRETION'` without promising an automatic refund.

10. **Deterministic IST Store Availability:** Read-only menu browsing (`QR_SCANNED → MENU`) is always permitted. Checkout mutations strictly require `StoreAvailability IN ('OPEN','FORCE_OPEN')`. Midnight-crossing shifts are evaluated across both `today` and `yesterday` with `OPEN`-wins multi-window evaluation and DB-enforced `last_order_cutoff_min < shift_duration`; `FORCE_OPEN` bypasses `last_order_cutoff_min`; all manual overrides require mandatory `expires_at` (`<= 12h`) checked live (`expiresAtMs > nowIst.epochMs`). In-flight Prepaid captures arriving after close or stock-out route to `EXCEPTION_REVIEW`.

11. **Non-Evicting Security & 2 GB Runtime Headroom:** Lightsail 2 GB RAM runs a single Fastify container (`--max-old-space-size=768`) with bounded `Semaphore(2)` Argon2id (`maxQueue=4`, `acquireTimeoutMs=1500`) + pre-semaphore lockout; an in-process 32 MB `lru-cache` (`ADR-02`, zero Redis) holds disposable caches only (`menu:snapshot`, `order:public:*`, `zones:active`, `config:store`). Revoked staff `token_version`, `staff_refresh_tokens`, `cod_verification_otps`, `order_view_sessions`, and `device_api_tokens` heartbeats are strictly AWS RDS PostgreSQL 16-backed.

12. **Non-Blocking Outbox, 90s KOT Alert & IDOR-Safe Cookie PIN Recovery:** Thermal print (`COUNTER_BILL` and `KITCHEN_KOT`) and WhatsApp failures never roll back fulfillment transitions; however, any unprinted `KOT_SLIP` or `KOT_CANCEL_SLIP` older than `90s` triggers a critical `E22b` RED Counter SSE + Win32 overlay + WASAPI alarm (`E26` allows 1-tap Counter-printer fallback). Raw Delivery PINs are never exposed on `?t=<status_token>`, are served on `GET /api/orders/:id/pin` (decrypting `otp_ciphertext`, atomically re-encrypted on every `COUNTER_RESEND_OTP`) strictly after validating `ngr_order_sess` (matched via `checkout_session_id`) or `ngr_cust_sess` (strictly checking `orders.customer_phone_e164 == session.phone_e164`), and degrade safely under simultaneous Meta `131042` + WebView loss via optional SMS fallback or voice-verified `COUNTER_MANUAL_OVERRIDE`.

## 3. Architecture Map & Cross-Machine Choreography

### 3.1 Eight Orthogonal Sub-Machines Map

```mermaid
flowchart TB
    S8["8. StoreAvailability\n(store_schedules / overrides)"] -->|"gates checkout & retries"| S1["1. CheckoutSession\n(checkout_sessions)"]
    S1 -->|"AWAITING_PAYMENT / LOCKED"| S2["2. PaymentAttempt\n(payment_attempts)"]
    S2 -->|"CAPTURED (Prepaid)"| S3["3. OrderFulfillment\n(orders)"]
    S1 -->|"LOCKED (Verified COD)"| S3
    S2 -->|"LATE_CAPTURED / Dup QR"| S6["6. RefundLedger\n(refund_ledger)"]
    S3 -->|"Prepaid Cancel / Merchant-Fault Fail"| S6
    S3 -->|"DISPATCHED"| S4["4. DeliveryAssignment & OTP\n(delivery_assignments)"]
    S3 -->|"COD Order Dispatched"| S5["5. DoorstepCODSettlement\n(cod_settlements / cash_handover_ledger)"]
    S5 -->|"Doorstep QR"| S2
    S5 -->|"CASH_COLLECTED / UPI_CONFIRMED\nunlocks AWAITING_OTP"| S4
    S4 -->|"COMPLETED / FAILED"| S3
    S1 & S2 & S3 & S4 & S6 -->|"Same DB Txn"| S7["7. TransactionalOutbox\n(notification_outbox / print_jobs)"]
    S7 -->|"pg-boss"| WA["Meta WhatsApp Cloud API"]
    S7 -->|"Outbound WSS"| PRT["ST-13 Go Print Agent -> LAN :9100\n(COUNTER_BILL .200 + KITCHEN_KOT .201)"]

```

### 3.2 End-to-End Cross-Machine Choreography

1. **Prepaid Happy Path (Dual-Mode `PRINTER_KOT` Day-0 vs. `KDS` Phase-2):**
   `StoreAvailability(OPEN)` → `CheckoutSession(MENU → CART → DETAILS → ADDRESS_CHECK → PAYMENT_METHOD → AWAITING_PAYMENT)` (sets `ngr_order_sess` cookie, creates `PaymentAttempt(-ATT1, PENDING)`) → Cashfree `PAYMENT_SUCCESS_WEBHOOK` → *(Single DB Txn)* `PaymentAttempt(CAPTURED)` + `CheckoutSession(LOCKED)` + `Order(ORDER_PLACED, NLG-YYMMDD-NNN)` + `Outbox(WA #1a Prepaid Confirmed + Counter Win32 Alert)`:
   * *Day-0 `PRINTER_KOT` Path (Decision `3A`):* Counter `COUNTER_ACCEPT` atomically freezes `orders.kitchen_mode_snapshot = 'PRINTER_KOT'`, transitions `ORDER_PLACED → KOT_PREPARING`, and enqueues `print_jobs(printer_role='KITCHEN_KOT', job_type='KOT_SLIP')` (zero Customer WA; tracker projects `ORDER_RECEIVED`). When food is packed, Counter taps `ASSIGN_RIDER_DISPATCH` directly from `KOT_PREPARING → DISPATCHED` (1 tap).
   * *Phase-2 `KDS` Path:* Counter `COUNTER_ACCEPT` freezes `kitchen_mode_snapshot = 'KDS'`, transitions `ORDER_PLACED → KOT_SENT` → Kitchen ST-A18 `KOT_ACCEPTED → KOT_PREPARING` → 5s commit bar → `KOT_PACKED` → Counter `ASSIGN_RIDER_DISPATCH` (`KOT_PACKED → DISPATCHED`).
   * *Shared Dispatch & Handover:* *(Single DB Txn)* `Order(DISPATCHED)` + `DeliveryAssignment(ASSIGNED, hashed 4-digit PIN)` + `Outbox(print_jobs(COUNTER_BILL, ORDER_BILL) + Customer WA #3 Rider & PIN + Boy WA)` → Boy `START_HANDOVER → AWAITING_OTP → SUBMIT_OTP_VALID → COMPLETED` → *(Single DB Txn)* `Order(DELIVERED, delivered_at=now())` + `customers.delivered_orders_count++` + `Outbox(WA #4 Rating)`.

2. **COD Happy Path (Fixed Cash):**
   `CheckoutSession(PAYMENT_METHOD → [ngr_cust_sess cookie OR COD_OTP_PENDING] → LOCKED)` → *(Single DB Txn)* `Order(ORDER_PLACED, payment_mode='COD')` + `Outbox(WA #1b COD Placed + Counter Alert)` → Kitchen & Dispatch (also inserts `cod_settlements(UNCOLLECTED)`) → Boy `START_HANDOVER → AWAITING_COD_SETTLEMENT` → Boy `CONFIRM_FIXED_CASH` → *(Single DB Txn)* `cod_settlements(CASH_COLLECTED)` + `cash_handover_ledger(PENDING_HANDOVER)` + `DeliveryAssignment(AWAITING_OTP)` → Boy `SUBMIT_OTP_VALID → COMPLETED` → `Order(DELIVERED)` + `Outbox(WA #4)` → End-of-shift Counter `COUNTER_ACK_CASH_HANDOVER` → `cod_settlements(HANDED_OVER_TO_COUNTER)`.

3. **COD Happy Path (Doorstep Cashfree Dynamic QR — D-02):**
   At `AWAITING_COD_SETTLEMENT`, Boy `GENERATE_DOORSTEP_QR` → `cod_settlements(UPI_QR_PENDING)` + `PaymentAttempt(DOORSTEP_COD_UPI, -COD1, PENDING, 5m CF expiry / 17m internal)` → Customer scans QR → Cashfree `PAYMENT_SUCCESS_WEBHOOK` (or Boy taps "Check Payment Status") → *(Single DB Txn)* `PaymentAttempt(CAPTURED)` + `cod_settlements(SETTLED_VIA_PG)` + `DeliveryAssignment(AWAITING_OTP)` → SSE unlocks Boy OTP keypad in `< 200ms` → Boy `SUBMIT_OTP_VALID → COMPLETED` → `Order(DELIVERED)` + `Outbox(WA #4)`.

4. **Doorstep QR → Cash Switchback & Late QR Capture (D-02 + D-08):**
   At `UPI_QR_PENDING`, customer's UPI hangs → Boy taps `SWITCH_QR_TO_CASH` → Backend calls `PATCH /pg/orders/{gateway_order_id} {"order_status":"TERMINATED"}`:

   * If Cashfree returns `PAID`, abort cash switch and advance directly to `SETTLED_VIA_PG` + `AWAITING_OTP`.

   * Otherwise, mark `PaymentAttempt` as `TERMINATED` (if CF returned `TERMINATED`) or `TERMINATION_PENDING` (if CF returned `TERMINATION_REQUESTED` / timed out), record fixed Cash (`cod_settlements → CASH_COLLECTED`, `cash_handover_ledger → PENDING_HANDOVER`), and unlock `AWAITING_OTP` → `DELIVERED`.

   * If Cashfree captures `-COD1` minutes later → webhook sees `PaymentAttempt` in `TERMINATION_PENDING`/`TERMINATED` (and `cod_settlements` already `CASH_COLLECTED`) → `PaymentAttempt(LATE_CAPTURED)` + `refund_ledger(REFUND_DUE, reason='DOORSTEP_DUPLICATE_QR')` + auto `POST /pg/orders/{id}/refunds` + Customer WA #2 duplicate-refund notice.

5. **Late Capture Auto-Refund (D-07 + D-08):**
   `PaymentAttempt` in `EXPIRED` / `TERMINATION_PENDING` / `TERMINATED` / `FAILED` (or linked to an `ABANDONED` session or a session that already switched to COD) receives `PAYMENT_SUCCESS_WEBHOOK` → *(Single DB Txn)* `PaymentAttempt(LATE_CAPTURED)` + `refund_ledger(REFUND_DUE)` + `Outbox(Customer WA #2 Late-Payment Refund + Counter/Admin Alert)` → `pg-boss` executes `POST /pg/orders/{id}/refunds` (`REFUND_INITIATED`) → Cashfree `REFUND_STATUS_WEBHOOK(SUCCESS)` → `REFUND_CONFIRMED`.

6. **Store-Close / Stock-Out In-Flight Payment (D-10 + D-11):**
   Customer enters `AWAITING_PAYMENT` at `22:58` (`OPEN`); store flips `CLOSED_SCHEDULED` at `23:00` (or staff toggles item off); webhook lands at `23:02` (inside 22m TTL) → `PaymentAttempt(CAPTURED)` + `Order(EXCEPTION_REVIEW, exception_reasons=['STORE_CLOSED'] / ['STOCK_CONFLICT'])` + Red Counter/Admin Alert → Counter/Admin explicitly chooses `COUNTER_APPROVE_EXCEPTION` (`→ KOT_PREPARING` + `KOT_SLIP` if `PRINTER_KOT`, OR `→ KOT_SENT` if `KDS`, freezing `kitchen_mode_snapshot`) OR `COUNTER_REJECT_EXCEPTION (→ COUNTER_REJECTED + refund_ledger(REFUND_DUE) + WA #2)`.

7. **Pre-Accept vs. Post-Accept Cancellation:**

   * *Pre-Accept (`KDS` mode only):* Kitchen `KOT_SENT → KOT_REJECT_REQUESTED` → Counter verifies → `COUNTER_REJECTED` + `refund_ledger(REFUND_DUE)` (if Prepaid) + WA #2.

   * *Post-Accept (`PRINTER_KOT` Day-0):* Counter executes `COUNTER_CANCEL_OVERRIDE` (`KOT_PREPARING → CANCELLED_BY_COUNTER`) with mandatory `reason` + `verbal_kitchen_stop_confirmed: true` (`cancel_verbal_confirmed_at = now()`). `E25` inspects the order's `KOT_SLIP` job: if still `PENDING`/`FAILED`, marks it `STALE_SKIPPED` (preventing ghost print); if `CLAIMED`/`PRINTED`, enqueues `print_jobs(KITCHEN_KOT, KOT_CANCEL_SLIP)` firing the printer's internal `ESC B` buzzer + inverted `*** CANCELLED — STOP COOKING ***` slip + `refund_ledger(REFUND_DUE)` (if Prepaid) + WA #2.

   * *Post-Accept (`KDS` Phase-2):* Kitchen taps `FLAG_KITCHEN_EMERGENCY` (non-terminal alert to Counter) or customer calls Counter → Counter executes `COUNTER_CANCEL_OVERRIDE` (`→ CANCELLED_BY_COUNTER`) → ST-A18 pins red flashing `CANCELLED — STOP COOKING [ACK]` + buzzer + `refund_ledger(REFUND_DUE)` (if Prepaid) + WA #2.

## 4. Complete Formal Definitions of All 8 Orthogonal Sub-Machines

### 4.1 Sub-Machine 1: `CheckoutSession` (`checkout_sessions`)

* **Initial State:** `MENU`

* **Intermediate States:** `CART`, `DETAILS`, `ADDRESS_CHECK`, `PAYMENT_METHOD`, `COD_OTP_PENDING`, `AWAITING_PAYMENT`

* **Terminal States:** `LOCKED`, `ABANDONED`

```mermaid
stateDiagram-v2
    [*] --> MENU: QR_SCANNED (always allowed, read-only if closed)
    MENU --> CART: UPDATE_CART
    CART --> MENU: EDIT_BACK
    CART --> DETAILS: PROCEED_DETAILS (Store OPEN/FORCE_OPEN)
    DETAILS --> CART: EDIT_BACK
    DETAILS --> ADDRESS_CHECK: SUBMIT_DETAILS
    ADDRESS_CHECK --> DETAILS: BOUNDARY_FAILED
    ADDRESS_CHECK --> PAYMENT_METHOD: BOUNDARY_PASSED
    PAYMENT_METHOD --> DETAILS: EDIT_BACK
    PAYMENT_METHOD --> AWAITING_PAYMENT: SELECT_PREPAID
    PAYMENT_METHOD --> LOCKED: SELECT_COD_VERIFIED
    PAYMENT_METHOD --> COD_OTP_PENDING: SELECT_COD_UNVERIFIED
    AWAITING_PAYMENT --> AWAITING_PAYMENT: RETRY_PREPAID (max 3)
    AWAITING_PAYMENT --> LOCKED: PAYMENT_CAPTURED / SWITCH_TO_COD_VERIFIED
    AWAITING_PAYMENT --> COD_OTP_PENDING: SWITCH_TO_COD_UNVERIFIED
    COD_OTP_PENDING --> LOCKED: VERIFY_COD_OTP
    COD_OTP_PENDING --> PAYMENT_METHOD: EDIT_BACK
    MENU --> ABANDONED: SESSION_EXPIRED
    CART --> ABANDONED: SESSION_EXPIRED
    DETAILS --> ABANDONED: SESSION_EXPIRED
    ADDRESS_CHECK --> ABANDONED: SESSION_EXPIRED
    PAYMENT_METHOD --> ABANDONED: SESSION_EXPIRED
    COD_OTP_PENDING --> ABANDONED: SESSION_EXPIRED
    AWAITING_PAYMENT --> ABANDONED: SESSION_EXPIRED
    LOCKED --> [*]
    ABANDONED --> [*]

```

| From State | Event / Trigger | Actor | Pre-Condition / Guard | To State | Atomic Side Effects (Same Txn) | Timers / SLA | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `[*]` | `QR_SCANNED` | Customer | Always allowed (read-only banner if `StoreAvailability` not `OPEN` / `FORCE_OPEN`) | `MENU` | Insert `checkout_sessions` (`menu_version`, 30m rolling TTL) | 30m idle TTL | 
| `MENU` | `UPDATE_CART` | Customer | `cart_snapshot_json` non-empty | `CART` | Persist cart items + quantities | 30m rolling TTL | 
| `CART` | `PROCEED_DETAILS` | Customer | `StoreAvailability IN ('OPEN','FORCE_OPEN')`; all items `is_available = true` | `DETAILS` | — | 30m rolling TTL | 
| `DETAILS` | `SUBMIT_DETAILS` | Customer | Valid `customer_phone_e164`, address, landmark, DPDP/WA consent = true | `ADDRESS_CHECK` | Evaluate `@turf` polygon/radius/locality; read `customers.delivered_orders_count` | — | 
| `ADDRESS_CHECK` | `BOUNDARY_FAILED` | System | Outside active `delivery_zones` and `allow_manual_verify = false` | `DETAILS` | Return out-of-zone message | — | 
| `ADDRESS_CHECK` | `BOUNDARY_PASSED` | System | Inside zone (or manual verify flagged); `StoreAvailability IN ('OPEN','FORCE_OPEN')` | `PAYMENT_METHOD` | Snapshot `zone_id`; evaluate `cod_eligible` **only** if valid `ngr_cust_sess` cookie matches `customer_phone_e164` (never leak `cod_eligible` to unauthenticated callers; `RT-07`) | — | 
| `PAYMENT_METHOD` | `SELECT_PREPAID` | Customer | `StoreAvailability IN ('OPEN','FORCE_OPEN')`; live stock valid; `menu_version` current; `idempotency_key` locked; `uq_one_inflight_checkout_attempt` | `AWAITING_PAYMENT` | Txn 1 freezes `cart_snapshot_json` & `total_paise`, inserts `PaymentAttempt(-ATT1, INITIATED)` (session stays `PAYMENT_METHOD`); Cashfree `POST /pg/orders` (`payment_methods='upi'` default, `RT-14`); Txn 2 on 2xx flips session → `AWAITING_PAYMENT`, bumps `expires_at = GREATEST(expires_at, attempt.expires_at + 5m)`, issues 24h `HttpOnly` `ngr_order_sess` (`RT-03`) | `attempt.expires_at + 5m` | 
| `AWAITING_PAYMENT` | `RETRY_PREPAID` | Customer | `attempt_count < 3`; no sibling attempt `PENDING`/`CAPTURED`; `StoreAvailability IN ('OPEN','FORCE_OPEN')`; live stock valid | `AWAITING_PAYMENT` | Create `PaymentAttempt(-ATT2/-ATT3, INITIATED)`; bump `expires_at = GREATEST(expires_at, attempt.expires_at + 5m)` | `attempt.expires_at + 5m` | 
| `AWAITING_PAYMENT` | `PAYMENT_CAPTURED` | System (`#2`) | `SELECT ... FOR UPDATE` on session; `NOT EXISTS (orders WHERE checkout_session_id = :sid)` | `LOCKED` | Atomically create `Order(ORDER_PLACED` or `EXCEPTION_REVIEW)` + WA #1a (Prepaid) | — | 
| `PAYMENT_METHOD` | `SELECT_COD_VERIFIED` | Customer | `StoreAvailability IN ('OPEN','FORCE_OPEN')`; `cod_eligible = true`; valid `ngr_cust_sess` bound to `customer_phone_e164`; `open_cod_orders < cap`; stock valid | `LOCKED` | Freeze snapshot; create `Order(ORDER_PLACED, COD)` + `NLG-YYMMDD-NNN` + Outbox WA #1b (COD) + Counter alert | — | 
| `AWAITING_PAYMENT` | `SWITCH_TO_COD_VERIFIED` | Customer | Latest attempt in `('FAILED','USER_DROPPED')`; `cod_eligible = true` + valid `ngr_cust_sess`; `StoreAvailability IN ('OPEN','FORCE_OPEN')`; stock valid | `LOCKED` | Create COD `Order(ORDER_PLACED)` + WA #1b; mark all non-terminal sibling `PaymentAttempt`s `TERMINATION_PENDING` & enqueue `PATCH /pg/orders/{id}` terminate | — | 
| `PAYMENT_METHOD` | `SELECT_COD_UNVERIFIED` | Customer | `StoreAvailability IN ('OPEN','FORCE_OPEN')`; valid Cloudflare Turnstile; 3-tier rate limit (`<=3/hr/phone`, `<=5/hr/IP`, `<=80/hr` global); server checks `delivered_orders_count >= 1 AND !is_blocked` (if `0`, send zero WA and return clean UPI-only first-order prompt; `RT-07`) | `COD_OTP_PENDING` | Store salted SHA-256 OTP in `cod_verification_otps` (5m TTL, max 3 tries); Outbox Auth WA `returning_cod_otp` (`dedup_key = cod_otp:{otpId}`) | 5m OTP TTL | 
| `AWAITING_PAYMENT` | `SWITCH_TO_COD_UNVERIFIED` | Customer | Latest attempt in `('FAILED','USER_DROPPED')`; valid Cloudflare Turnstile; 3-tier rate limit; server checks `delivered_orders_count >= 1 AND !is_blocked` (if `0`, send zero WA and return UPI-only prompt; `RT-07`) | `COD_OTP_PENDING` | Store salted SHA-256 OTP in `cod_verification_otps`; Outbox Auth WA `returning_cod_otp` (`dedup_key = cod_otp:{otpId}`) | 5m OTP TTL | 
| `COD_OTP_PENDING` | `VERIFY_COD_OTP` | Customer | Constant-time hash match; `attempts < 3`; `now < expires_at`; `StoreAvailability IN ('OPEN','FORCE_OPEN')`; stock valid; `NOT EXISTS (orders WHERE checkout_session_id = :sid)` | `LOCKED` | Issue 90d `HttpOnly` `ngr_cust_sess` cookie; create COD `Order(ORDER_PLACED)` + WA #1b; terminate any `PENDING`/`USER_DROPPED` sibling `PaymentAttempt`s (`PATCH /pg/orders/{id}`) | — | 
| `CART` / `DETAILS` / `PAYMENT_METHOD` / `COD_OTP_PENDING` | `EDIT_BACK` | Customer | Prior to `AWAITING_PAYMENT` (or back from `COD_OTP_PENDING` to `PAYMENT_METHOD`) | `MENU` / `CART` / `DETAILS` / `PAYMENT_METHOD` | No `orders` rows affected | — | 
| `MENU` / `CART` / `DETAILS` / `ADDRESS_CHECK` / `PAYMENT_METHOD` / `COD_OTP_PENDING` / `AWAITING_PAYMENT` | `SESSION_EXPIRED` | `pg-boss` | `now >= expires_at` AND no active `PENDING` payment attempt | `ABANDONED` | Close session cleanly (zero `orders` rows created) | — | 

* **CAS & Forbidden Rules:** Once `LOCKED`, zero further transitions are permitted. If `menu_version` or `zone_id` changed before `AWAITING_PAYMENT`/`LOCKED`, API returns `409 PRICE_OR_ZONE_CHANGED` forcing a cart refresh.

### 4.2 Sub-Machine 2: `PaymentAttempt` (`payment_attempts`)

* **Purposes:** `CHECKOUT_PREPAID` / `DOORSTEP_COD_UPI`

* **Initial State:** `INITIATED`

* **Intermediate States:** `PENDING`, `TERMINATION_PENDING`

* **Terminal States:** `CAPTURED`, `FAILED`, `USER_DROPPED`, `TERMINATED`, `EXPIRED`, `LATE_CAPTURED`

```mermaid
stateDiagram-v2
    [*] --> INITIATED: Attempt created
    INITIATED --> PENDING: CF_SESSION_CREATED
    INITIATED --> FAILED: CF_CREATE_ERROR
    PENDING --> CAPTURED: PAYMENT_SUCCESS_WEBHOOK (valid & first)
    PENDING --> LATE_CAPTURED: PAYMENT_SUCCESS_WEBHOOK (order exists or session ABANDONED)
    PENDING --> FAILED: PAYMENT_FAILED_WEBHOOK
    PENDING --> USER_DROPPED: USER_DROPPED_WEBHOOK
    PENDING --> TERMINATED: REQUEST_TERMINATE (CF TERMINATED)
    PENDING --> TERMINATION_PENDING: REQUEST_TERMINATE (CF TERMINATION_REQUESTED)
    PENDING --> EXPIRED: ATTEMPT_EXPIRY_TIMER
    TERMINATION_PENDING --> EXPIRED: ATTEMPT_EXPIRY_TIMER
    TERMINATION_PENDING --> LATE_CAPTURED: LATE_PAYMENT_SUCCESS_WEBHOOK
    TERMINATED --> LATE_CAPTURED: LATE_PAYMENT_SUCCESS_WEBHOOK
    EXPIRED --> LATE_CAPTURED: LATE_PAYMENT_SUCCESS_WEBHOOK
    FAILED --> LATE_CAPTURED: LATE_PAYMENT_SUCCESS_WEBHOOK
    USER_DROPPED --> LATE_CAPTURED: LATE_PAYMENT_SUCCESS_WEBHOOK
    CAPTURED --> [*]
    LATE_CAPTURED --> [*]

```

| From State | Event / Trigger | Actor | Pre-Condition / Guard | To State | Atomic Side Effects (Same Txn) | Timers / SLA | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `[*]` | `CREATE_ATTEMPT` | System | Checkout `SELECT_PREPAID`/`RETRY_PREPAID` OR Doorstep `GENERATE_DOORSTEP_QR` | `INITIATED` | Insert `payment_attempts` with unique `gateway_order_id` (`CS-<short>-ATTn` or `NLG-...-CODn`) | — | 
| `INITIATED` | `CF_SESSION_CREATED` | System | `POST /pg/orders` returns `payment_session_id` (`order_expiry_time`: `10m` checkout / `5m` doorstep) | `PENDING` | Store `cf_order_id`, `expires_at` (`22m` checkout / `17m` doorstep) | `pg-boss` recon `+2m, +5m, +12m, +21m`; expiry `22m` / `17m` | 
| `INITIATED` | `CF_CREATE_ERROR` | System | Confirmed Cashfree 4xx/5xx on `POST /pg/orders` (on 5s timeout, probe `GET /pg/orders/{gateway_order_id}` first; if still unreachable keep `INITIATED` + `cf-recon` `+15s` and return `503 Retry-After: 2`; `RT-03`) | `FAILED` | Parent `checkout_sessions` / `cod_settlements` remains in `PAYMENT_METHOD` / `UNCOLLECTED` (or reverts `UPI_QR_PENDING → UNCOLLECTED`); return retryable error | — | 
| `PENDING` | `PAYMENT_SUCCESS_WEBHOOK` / `RECON_PAID` | Cashfree / System | Valid HMAC-SHA256; dedup `webhook_events`; `amount_paise == attempt.amount_paise`; if `CHECKOUT_PREPAID`: `checkout_session.status == 'AWAITING_PAYMENT'` AND no existing `Order` for `checkout_session_id`; if `DOORSTEP_COD_UPI`: `cod_settlements.status == 'UPI_QR_PENDING'` | `CAPTURED` | Store `cf_payment_id`, `utr`, `payment_rail`. If `CHECKOUT_PREPAID`: lock `checkout_sessions`, set `LOCKED`, create `Order(ORDER_PLACED` or `EXCEPTION_REVIEW)` + WA #1a. If `DOORSTEP_COD_UPI`: set `cod_settlements(SETTLED_VIA_PG)` + `delivery_assignments(AWAITING_OTP)`. | Cancel pending recon/expiry jobs | 
| `PENDING` | `PAYMENT_FAILED_WEBHOOK` | Cashfree | Valid HMAC; dedup | `FAILED` | Store `failure_reason`; UI enables retry or returning COD switch | — | 
| `PENDING` | `USER_DROPPED_WEBHOOK` | Cashfree | Valid HMAC; dedup | `USER_DROPPED` | Store drop event; UI enables retry (new `-ATTn`) or COD switch | — | 
| `PENDING` | `REQUEST_TERMINATE` (CF returns TERMINATED) | System | Calls `PATCH /pg/orders/{gateway_order_id} {"order_status":"TERMINATED"}`; Cashfree confirms `TERMINATED` | `TERMINATED` | Attempt cleanly voided; if CF returns `PAID` during terminate, divert immediately to `PAYMENT_SUCCESS_WEBHOOK` | — | 
| `PENDING` | `REQUEST_TERMINATE` (CF returns TERMINATION_REQUESTED / Error) | System | Calls `PATCH /pg/orders/{gateway_order_id} {"order_status":"TERMINATED"}`; Cashfree returns `TERMINATION_REQUESTED` or network error | `TERMINATION_PENDING` | Unblocks switchback; any subsequent capture routes to `LATE_CAPTURED` | 17m/22m recon watch | 
| `PENDING` / `TERMINATION_PENDING` | `ATTEMPT_EXPIRY_TIMER` | `pg-boss` | `now >= expires_at` after final `GET /pg/orders/{id}` confirms not `PAID` | `EXPIRED` | Attempt closed without Order | — | 
| `PENDING` / `TERMINATION_PENDING` / `TERMINATED` / `EXPIRED` / `FAILED` / `USER_DROPPED` | `LATE_PAYMENT_SUCCESS_WEBHOOK` | Cashfree | Valid HMAC; dedup; (`checkout_session.status IN ('LOCKED','ABANDONED')` OR `EXISTS (Order for session)` OR `attempt.status IN ('TERMINATION_PENDING','TERMINATED','EXPIRED','FAILED','USER_DROPPED')` OR `cod_settlements.status == 'CASH_COLLECTED'`) | `LATE_CAPTURED` | **Never create or re-cook Order.** Store `cf_payment_id` + `utr`; atomically insert `refund_ledger(REFUND_DUE, reason='LATE_CAPTURE'/'SWITCHED_TO_COD_LATE_CAPTURE'/'DOORSTEP_DUPLICATE_QR')` + auto-enqueue Cashfree Create Refund API + Outbox Customer WA #2 | Immediate auto-refund worker | 

* **CAS & Forbidden Rules:** Partial unique indexes `uq_one_captured_checkout` / `uq_one_captured_doorstep` enforce at most one `CAPTURED` attempt, and `uq_one_inflight_checkout_attempt` / `uq_one_inflight_doorstep_attempt` prevent concurrent `INITIATED`/`PENDING` Cashfree orders (`RT-03`). Webhook handlers run an unlocked pre-lookup on `gateway_order_id` before acquiring strict Rank `1→7` locks (`RT-11`). Valid-HMAC webhooks older than 5 minutes perform a fast read-only `webhook_events` dedup check **before** calling `GET /pg/orders/{gateway_order_id}` (`RT-18`).

### 4.3 Sub-Machine 3: `OrderFulfillment` (`orders`)

* **Initial States:** `ORDER_PLACED`, `EXCEPTION_REVIEW`

* **Intermediate States:** `KOT_SENT` *(KDS)*, `KOT_REJECT_REQUESTED` *(KDS)*, `KOT_ACCEPTED` *(KDS)*, `KOT_PREPARING` *(Shared — canonical PG16 enum for "Preparing" in both `PRINTER_KOT` and `KDS`, preserving `0001_init_v2.sql` untouched per Decision `4A`)*, `KOT_PACKED` *(KDS)*, `DISPATCHED`

* **Terminal States:** `DELIVERED`, `COUNTER_REJECTED`, `CANCELLED_BY_COUNTER`, `DELIVERY_FAILED`

* **Mid-Shift Kitchen-Mode Switch Safety (`v2.1.0`):** `orders.kitchen_mode_snapshot` (`'PRINTER_KOT' | 'KDS'`) is frozen atomically at `COUNTER_ACCEPT` or `COUNTER_APPROVE_EXCEPTION` from live `store_settings['kitchen_mode'].mode`. Every downstream guard (`ASSIGN_RIDER_DISPATCH`, `COUNTER_CANCEL_OVERRIDE`, `E3` timer, and `public_stage` projection) evaluates the order's **own** `kitchen_mode_snapshot` — never the mutable global setting — so flipping `kitchen_mode` mid-rush never strands in-flight orders.

```mermaid
stateDiagram-v2
    [*] --> ORDER_PLACED: Verified COD or clean Prepaid CAPTURED
    [*] --> EXCEPTION_REVIEW: Prepaid CAPTURED with STOCK_CONFLICT / STORE_CLOSED
    EXCEPTION_REVIEW --> KOT_PREPARING: COUNTER_APPROVE_EXCEPTION [PRINTER_KOT]
    EXCEPTION_REVIEW --> KOT_SENT: COUNTER_APPROVE_EXCEPTION [KDS]
    EXCEPTION_REVIEW --> COUNTER_REJECTED: COUNTER_REJECT_EXCEPTION / POST_CLOSE_EXCEPTION_TIMEOUT
    ORDER_PLACED --> KOT_PREPARING: COUNTER_ACCEPT [PRINTER_KOT]
    ORDER_PLACED --> KOT_SENT: COUNTER_ACCEPT [KDS]
    ORDER_PLACED --> COUNTER_REJECTED: COUNTER_REJECT / COD_QUEUE_TIMEOUT
    KOT_SENT --> KOT_ACCEPTED: KOT_ACCEPT [KDS]
    KOT_SENT --> KOT_REJECT_REQUESTED: KOT_REQUEST_REJECT / KOT_ACCEPT_TIMEOUT [KDS]
    KOT_REJECT_REQUESTED --> COUNTER_REJECTED: COUNTER_VERIFY_REJECT [KDS]
    KOT_REJECT_REQUESTED --> KOT_SENT: COUNTER_RESEND_KOT [KDS]
    KOT_ACCEPTED --> KOT_PREPARING: START_COOKING [KDS]
    KOT_PREPARING --> KOT_PACKED: MARK_PACKED (5s KDS bar) [KDS]
    KOT_PREPARING --> DISPATCHED: ASSIGN_RIDER_DISPATCH [PRINTER_KOT]
    KOT_PACKED --> DISPATCHED: ASSIGN_RIDER_DISPATCH [KDS]
    KOT_SENT --> CANCELLED_BY_COUNTER: COUNTER_CANCEL_OVERRIDE [KDS]
    KOT_ACCEPTED --> CANCELLED_BY_COUNTER: COUNTER_CANCEL_OVERRIDE [KDS]
    KOT_PREPARING --> CANCELLED_BY_COUNTER: COUNTER_CANCEL_OVERRIDE [PRINTER_KOT / KDS]
    KOT_PACKED --> CANCELLED_BY_COUNTER: COUNTER_CANCEL_OVERRIDE [KDS]
    DISPATCHED --> DELIVERED: ASSIGNMENT_COMPLETED
    DISPATCHED --> DELIVERY_FAILED: COUNTER_CONFIRM_DELIVERY_FAILED
    DELIVERED --> [*]
    COUNTER_REJECTED --> [*]
    CANCELLED_BY_COUNTER --> [*]
    DELIVERY_FAILED --> [*]
```

| From State | Event / Trigger | Actor | Pre-Condition / Guard | To State | Atomic Side Effects (Same Txn) | Timers / SLA | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `[*]` | `CREATE_ORDER_CLEAN` | System | Verified COD OR Prepaid `CAPTURED` with stock valid AND `StoreAvailability IN ('OPEN','FORCE_OPEN')` | `ORDER_PLACED` | Assign UUIDv7 `id`, sequential `NLG-YYMMDD-NNN` `display_code`, `area_tag`; Outbox WA #1a/#1b + Counter Win32 alert | Prepaid: 3m amber, 5m red overlay + Admin alert (no auto-reject); COD: 10m auto-reject | 
| `[*]` | `CREATE_ORDER_EXCEPTION` | System | Prepaid `CAPTURED` with `cardinality(exception_reasons) > 0` (`STOCK_CONFLICT` and/or `STORE_CLOSED`) | `EXCEPTION_REVIEW` | Assign `id` + `display_code` + `exception_reasons[]`; Outbox WA #1a + Urgent Red Counter/Admin alert | 3m repeat escalation (never auto-rejects) | 
| `EXCEPTION_REVIEW` | `COUNTER_APPROVE_EXCEPTION` | Counter / Admin | Staff JWT + `expected_version` + mandatory `note`; reads `store_settings['kitchen_mode']` | `KOT_PREPARING` *(if `PRINTER_KOT`)* / `KOT_SENT` *(if `KDS`)* | Freeze `orders.kitchen_mode_snapshot`; if `PRINTER_KOT` → enqueue `print_jobs(KITCHEN_KOT, KOT_SLIP)` (`uq_print_kot_slip`); if `KDS` → push card to ST-A18 + chime; zero Customer WA | `PRINTER_KOT`: `90s` `E22b` KOT print SLA + `25m` slow-prep alert; `KDS`: `5m` KOT accept SLA | 
| `EXCEPTION_REVIEW` | `COUNTER_REJECT_EXCEPTION` / `POST_CLOSE_EXCEPTION_TIMEOUT` | Counter / Admin / `pg-boss` | Staff JWT + `expected_version` + `reason` OR (`age >= 90m` while `StoreAvailability` is closed; `RT-16`) | `COUNTER_REJECTED` | Insert `refund_ledger(REFUND_DUE)`; Outbox WA #2 (`order_status_cancelled_refund`) | 15m uninitiated refund alert | 
| `ORDER_PLACED` | `COUNTER_ACCEPT` | Counter | Counter JWT + `expected_version`; reads `store_settings['kitchen_mode']` | `KOT_PREPARING` *(if `PRINTER_KOT`)* / `KOT_SENT` *(if `KDS`)* | Freeze `orders.kitchen_mode_snapshot`; if `PRINTER_KOT` → enqueue `print_jobs(KITCHEN_KOT, KOT_SLIP)` (`uq_print_kot_slip`), bypassing `KOT_SENT`/`KOT_ACCEPTED`/`KOT_PACKED` & 5m `E3` timer; if `KDS` → push card to ST-A18 + chime; zero Customer WA | `PRINTER_KOT`: `90s` `E22b` KOT print SLA + `25m` slow-prep alert; `KDS`: `5m` KOT accept SLA | 
| `ORDER_PLACED` | `COUNTER_REJECT` / `COD_QUEUE_TIMEOUT` | Counter / `pg-boss` | Counter JWT + `reason` OR (`payment_mode == 'COD'` AND age `>= 10m`). **Prepaid never auto-rejects (D-10).** | `COUNTER_REJECTED` | If Prepaid → insert `refund_ledger(REFUND_DUE)`; Outbox WA #2 | — | 
| `KOT_SENT` | `KOT_ACCEPT` *(KDS)* | Kitchen | `kitchen_mode_snapshot = 'KDS'` + KOT JWT + `expected_version` | `KOT_ACCEPTED` | Update Counter screen (ST-A18 KDS; zero kitchen print) | 20m prep SLA | 
| `KOT_SENT` | `KOT_REQUEST_REJECT` / `KOT_ACCEPT_TIMEOUT` *(KDS)* | Kitchen / `pg-boss` | `kitchen_mode_snapshot = 'KDS'` + (KOT JWT + `reason` OR 5m unaccepted timer) | `KOT_REJECT_REQUESTED` | Urgent Counter Win32 overlay + chime; zero Customer WA | 3m Counter verify SLA | 
| `KOT_REJECT_REQUESTED` | `COUNTER_VERIFY_REJECT` *(KDS)* | Counter | `kitchen_mode_snapshot = 'KDS'` + Counter JWT + `expected_version` + `reason` | `COUNTER_REJECTED` | Clear ST-A18; if Prepaid → `refund_ledger(REFUND_DUE)`; Outbox WA #2 | — | 
| `KOT_REJECT_REQUESTED` | `COUNTER_RESEND_KOT` *(KDS)* | Counter | `kitchen_mode_snapshot = 'KDS'` + Counter JWT + `expected_version` | `KOT_SENT` | Re-alert ST-A18 with Counter note | Reset 5m KOT SLA | 
| `KOT_ACCEPTED` | `START_COOKING` *(KDS)* | Kitchen | `kitchen_mode_snapshot = 'KDS'` + KOT JWT + `expected_version` | `KOT_PREPARING` | Update Counter screen | 25m prep warning | 
| `KOT_ACCEPTED` / `KOT_PREPARING` | `FLAG_KITCHEN_EMERGENCY` *(KDS)* | Kitchen | `kitchen_mode_snapshot = 'KDS'` + KOT JWT + `reason` (non-terminal self-loop) | `KOT_ACCEPTED` / `KOT_PREPARING` | Set `kot_emergency_flagged = true`; urgent Counter Win32 overlay + chime; zero Customer WA | 2m repeat Counter chime | 
| `KOT_PREPARING` | `MARK_PACKED` *(KDS)* | Kitchen | `kitchen_mode_snapshot = 'KDS'` + KOT JWT + `expected_version` (emitted only after ST-A18 5s client commit bar; zero server undo) | `KOT_PACKED` | Move to Counter Ready column + chime; zero Customer WA yet | 5m packed-waiting alert | 
| `KOT_SENT` / `KOT_ACCEPTED` / `KOT_PREPARING` / `KOT_PACKED` | `COUNTER_CANCEL_OVERRIDE` | Counter / Admin | Staff JWT + `expected_version` + mandatory `reason`; **if `kitchen_mode_snapshot = 'PRINTER_KOT'`, requires `verbal_kitchen_stop_confirmed === true`** | `CANCELLED_BY_COUNTER` | **If `PRINTER_KOT` (`E25`):** Set `cancel_verbal_confirmed_at = now()`; inspect order's `KOT_SLIP` job — if `PENDING`/`FAILED`, mark `STALE_SKIPPED` (no cancel slip); if `CLAIMED`/`PRINTED`, enqueue `print_jobs(KITCHEN_KOT, KOT_CANCEL_SLIP)` (fires `ESC B` buzzer + inverted `*** CANCELLED — STOP COOKING ***`). **If `KDS`:** Pin flashing red `[ACK]` + buzzer on ST-A18 (`kds_cancel_acked_at IS NULL`). **Both modes:** If Prepaid → `refund_ledger(REFUND_DUE)`; Outbox WA #2 | `PRINTER_KOT`: `90s` `E22b` alert on `KOT_CANCEL_SLIP`; `KDS`: until `[ACK]` | 
| `KOT_PREPARING` *(if `PRINTER_KOT`)* / `KOT_PACKED` *(if `KDS`)* | `ASSIGN_RIDER_DISPATCH` | Counter | Counter JWT + `expected_version` + active `rider_id` + (`status='KOT_PREPARING' AND kitchen_mode_snapshot='PRINTER_KOT'` OR `status='KOT_PACKED' AND kitchen_mode_snapshot='KDS'`) | `DISPATCHED` | Insert `delivery_assignments(ASSIGNED, hashed 4-digit PIN)`; if COD → insert `cod_settlements(UNCOLLECTED)`; Outbox `print_jobs(COUNTER_BILL, ORDER_BILL)` + **Customer WA #3 (Packed + Rider + Delivery PIN)** + **Boy WA** | 45m delivery SLA | 
| `DISPATCHED` | `ASSIGNMENT_COMPLETED` | System (`#4`) | `delivery_assignments.status IN ('COMPLETED','COMPLETED_OVERRIDE')` | `DELIVERED` | Set `orders.delivered_at = now()`; increment `customers.delivered_orders_count`; invalidate `cust:elig:{phone}`; Outbox **Customer WA #4 (Delivered + Rating)** | 7-day rating window | 
| `DISPATCHED` | `COUNTER_CONFIRM_DELIVERY_FAILED` | Counter | `#4 == FAILURE_REQUESTED` + phone verify + food-return check + `failure_fault_class IN ('RESTAURANT_OR_RIDER_FAULT','CUSTOMER_FAULT')` | `DELIVERY_FAILED` | `#4 → FAILED`; `#5 → VOIDED_ON_FAILURE`; if Prepaid & `RESTAURANT_OR_RIDER_FAULT` → `refund_eligibility='AUTO_DUE'` + `refund_ledger(REFUND_DUE)` + WA #2 (refund notice); if Prepaid & `CUSTOMER_FAULT` → `refund_eligibility='ADMIN_DISCRETION'` + neutral WA #2 (no refund promised) | — | 

* **CAS & Forbidden Rules:** No server-side `UNDO_PACKED` transition exists (eliminates dispatch/WA race). Kitchen cannot execute any terminal cancellation. In `PRINTER_KOT` mode, `KOT_ACCEPT`, `START_COOKING`, and `MARK_PACKED` return `409 INVALID_STATE_TRANSITION` (KDS-only guards). Simultaneous `KOT_ACCEPT` vs. `COUNTER_CANCEL_OVERRIDE` (in `KDS` mode) or `ASSIGN_RIDER_DISPATCH` vs. `COUNTER_CANCEL_OVERRIDE` (in both modes) resolves via `expected_version` CAS (`409 Conflict` returns latest `{status, version}`).

### 4.4 Sub-Machine 4: `DeliveryAssignment & OTP` (`delivery_assignments`)

* **Initial State:** `ASSIGNED`

* **Intermediate States:** `AWAITING_COD_SETTLEMENT`, `AWAITING_OTP`, `OTP_LOCKED`, `FAILURE_REQUESTED`

* **Terminal States:** `COMPLETED`, `COMPLETED_OVERRIDE`, `REVOKED`, `FAILED`

```mermaid
stateDiagram-v2
    [*] --> ASSIGNED: ASSIGN_RIDER_DISPATCH
    ASSIGNED --> AWAITING_COD_SETTLEMENT: START_HANDOVER (unsettled COD)
    ASSIGNED --> AWAITING_OTP: START_HANDOVER (Prepaid or settled COD)
    AWAITING_COD_SETTLEMENT --> AWAITING_OTP: COD_SETTLED
    AWAITING_OTP --> COMPLETED: SUBMIT_OTP_VALID
    AWAITING_OTP --> AWAITING_OTP: SUBMIT_OTP_INVALID (< 5)
    AWAITING_OTP --> OTP_LOCKED: SUBMIT_OTP_INVALID (5th / expired)
    OTP_LOCKED --> AWAITING_OTP: COUNTER_RESEND_OTP
    AWAITING_OTP --> AWAITING_OTP: COUNTER_RESEND_OTP
    OTP_LOCKED --> COMPLETED_OVERRIDE: COUNTER_MANUAL_OVERRIDE
    AWAITING_OTP --> COMPLETED_OVERRIDE: COUNTER_MANUAL_OVERRIDE
    ASSIGNED --> COMPLETED_OVERRIDE: COUNTER_RECORD_CASH_AND_OVERRIDE
    AWAITING_COD_SETTLEMENT --> COMPLETED_OVERRIDE: COUNTER_RECORD_CASH_AND_OVERRIDE
    ASSIGNED --> COMPLETED: COMPLETE_OFFLINE_HANDOVER
    AWAITING_COD_SETTLEMENT --> COMPLETED: COMPLETE_OFFLINE_HANDOVER
    ASSIGNED --> FAILURE_REQUESTED: RIDER_REQUEST_FAILURE
    AWAITING_COD_SETTLEMENT --> FAILURE_REQUESTED: RIDER_REQUEST_FAILURE
    AWAITING_OTP --> FAILURE_REQUESTED: RIDER_REQUEST_FAILURE
    OTP_LOCKED --> FAILURE_REQUESTED: RIDER_REQUEST_FAILURE
    FAILURE_REQUESTED --> AWAITING_COD_SETTLEMENT: COUNTER_RESUME_DELIVERY
    FAILURE_REQUESTED --> AWAITING_OTP: COUNTER_RESUME_DELIVERY
    FAILURE_REQUESTED --> FAILED: COUNTER_CONFIRM_FAILURE
    ASSIGNED --> REVOKED: COUNTER_REASSIGN_RIDER / ADMIN_DISPUTE_REASSIGN
    AWAITING_COD_SETTLEMENT --> REVOKED: COUNTER_REASSIGN_RIDER / ADMIN_DISPUTE_REASSIGN
    AWAITING_OTP --> REVOKED: COUNTER_REASSIGN_RIDER / ADMIN_DISPUTE_REASSIGN
    OTP_LOCKED --> REVOKED: COUNTER_REASSIGN_RIDER / ADMIN_DISPUTE_REASSIGN
    COMPLETED --> [*]
    COMPLETED_OVERRIDE --> [*]
    REVOKED --> [*]
    FAILED --> [*]

```

| From State | Event / Trigger | Actor | Pre-Condition / Guard | To State | Atomic Side Effects (Same Txn) | Timers / SLA | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `[*]` | `ASSIGN_RIDER_DISPATCH` | Counter | Partial unique index `uq_active_assignment_per_order` guarantees <= 1 active assignment | `ASSIGNED` | Generate `crypto.randomInt(1000,10000)` PIN, store `SHA-256(salt+pin)`, `otp_attempts=0`, `otp_expires_at = now+60m` | 60m OTP TTL | 
| `ASSIGNED` | `START_HANDOVER` (Unsettled COD) | Delivery Boy | `rider_id == jwt.sub`; `payment_mode == 'COD'` AND `cod_settlements.status NOT IN ('CASH_COLLECTED','UPI_CONFIRMED','SETTLED_VIA_PG')` | `AWAITING_COD_SETTLEMENT` | Opens Doorstep Wizard at Step 1 (Cash / Cashfree QR) | — | 
| `ASSIGNED` | `START_HANDOVER` (Prepaid / Settled COD) | Delivery Boy | `rider_id == jwt.sub`; `payment_mode == 'PREPAID'` OR `cod_settlements.status IN ('CASH_COLLECTED','UPI_CONFIRMED','SETTLED_VIA_PG')` | `AWAITING_OTP` | Opens Doorstep Wizard directly at 4-digit PIN keypad | — | 
| `AWAITING_COD_SETTLEMENT` | `COD_SETTLED` | System (`#5`) | `cod_settlements.status IN ('CASH_COLLECTED','UPI_CONFIRMED','SETTLED_VIA_PG')` | `AWAITING_OTP` | Unlocks 4-digit PIN keypad on `/delivery` | — | 
| `AWAITING_OTP` | `SUBMIT_OTP_VALID` | Delivery Boy | `rider_id == jwt.sub`; `otp_attempts < 5`; `now < otp_expires_at`; constant-time hash match | `COMPLETED` | Log PoD bundle (`verified_at`, `assignment_id`); transition `Order → DELIVERED` | — | 
| `AWAITING_OTP` | `SUBMIT_OTP_INVALID` (Retries Remaining) | Delivery Boy | Hash mismatch; `otp_attempts + 1 < 5` AND `now < otp_expires_at` | `AWAITING_OTP` | Increment `otp_attempts`; show remaining tries | 5-attempt cap | 
| `AWAITING_OTP` | `SUBMIT_OTP_INVALID` (5th Try / Expired) | Delivery Boy | Hash mismatch with `otp_attempts + 1 >= 5` OR `now >= otp_expires_at` | `OTP_LOCKED` | Increment `otp_attempts`; fire urgent Counter alert (`OTP_LOCKED`) | Non-terminal lock | 
| `OTP_LOCKED` / `AWAITING_OTP` | `COUNTER_RESEND_OTP` | Counter | Counter JWT; `otp_resend_count < 3` | `AWAITING_OTP` | Atomically rotate `otp_hash`, `otp_salt`, AND **`otp_ciphertext`** (`RT-19`), reset `otp_attempts=0`, increment `otp_resend_count`, `otp_expires_at = now+30m`; Outbox Customer WA #3 (`dedup_key = assign:{aid}:wa3:r{otp_resend_count}`, `RT-02`) | 30m TTL | 
| `OTP_LOCKED` / `AWAITING_OTP` | `COUNTER_MANUAL_OVERRIDE` | Counter | Counter JWT + `override_reason` + `voice_verified = true` + (if COD, `cod_settlements` already settled) | `COMPLETED_OVERRIDE` | Immutable audit event; transition `Order → DELIVERED` | — |
| `ASSIGNED` / `AWAITING_COD_SETTLEMENT` | `COUNTER_RECORD_CASH_AND_OVERRIDE` | Counter / Admin | Staff JWT + `voice_verified = true` + `reason = 'RIDER_DEVICE_DEAD'` + COD `cod_settlements.status == 'UNCOLLECTED'` (`RT-16`) | `COMPLETED_OVERRIDE` | Atomically set `cod_settlements → CASH_COLLECTED`, insert `cash_handover_ledger(PENDING_HANDOVER, rider_id = assignment.rider_id)`, transition `Order → DELIVERED` | — |
| `ASSIGNED` / `AWAITING_COD_SETTLEMENT` | `COMPLETE_OFFLINE_HANDOVER` | Delivery Boy | Atomic single-CAS basement sync (`POST /api/assignments/:aid/complete-offline-handover`, `expected_assignment_version`, `RT-04`): if COD cash matches `expected_paise` and OTP valid → `COMPLETED`; if cash matches but OTP invalid → **commit** `cod_settlements → CASH_COLLECTED` + `cash_handover_ledger(PENDING_HANDOVER)` + `otp_attempts++` (`AWAITING_OTP` / `OTP_LOCKED`) and return `422 INVALID_OTP_CASH_RECORDED` | `COMPLETED` *(or `AWAITING_OTP` / `OTP_LOCKED` on invalid OTP)* | Single-version Rank `2→4→5→7` txn; never rolls back recorded cash liability on OTP typo | — | 
| `ASSIGNED` / `AWAITING_COD_SETTLEMENT` / `AWAITING_OTP` / `OTP_LOCKED` | `COUNTER_REASSIGN_RIDER` (E5) | Counter | Counter JWT + `custody_confirmed = true` + `cod_settlements.status NOT IN ('CASH_COLLECTED','UPI_CONFIRMED','SETTLED_VIA_PG')` | `REVOKED` (old) + `ASSIGNED` (new) | If `cod_settlements.status == 'UPI_QR_PENDING'`: trigger `PaymentAttempt.REQUEST_TERMINATE` & reset `cod_settlements → UNCOLLECTED`. Insert new `delivery_assignments(ASSIGNED)` + fresh PIN + Outbox WA #3 & Boy WA; optional `REPRINT` | Old row retained | 
| `ASSIGNED` / `AWAITING_COD_SETTLEMENT` / `AWAITING_OTP` / `OTP_LOCKED` | `ADMIN_DISPUTE_REASSIGN` | Admin | Admin JWT + `cod_settlements.status IN ('CASH_COLLECTED','UPI_CONFIRMED','SETTLED_VIA_PG')` + mandatory `dispute_note` | `REVOKED` (old) + `ASSIGNED` (new) | **ONLY if `cod_settlements.status == 'CASH_COLLECTED'`:** insert/update `cash_handover_ledger(status='DISPUTED')` on old rider (never for `UPI_CONFIRMED`/`SETTLED_VIA_PG`). Insert new `delivery_assignments(ASSIGNED)` (skips COD collection on `START_HANDOVER`) | — | 
| `ASSIGNED` / `AWAITING_COD_SETTLEMENT` / `AWAITING_OTP` / `OTP_LOCKED` | `RIDER_REQUEST_FAILURE` | Delivery Boy | `rider_id == jwt.sub` + mandatory `reason` | `FAILURE_REQUESTED` | Urgent Counter alert | 5m callback SLA | 
| `FAILURE_REQUESTED` | `COUNTER_RESUME_DELIVERY` | Counter | Counter resolves via customer callback | `AWAITING_COD_SETTLEMENT` / `AWAITING_OTP` | Clears alert on `/delivery` | — | 
| `FAILURE_REQUESTED` | `COUNTER_CONFIRM_FAILURE` | Counter | Called atomically by `Order.COUNTER_CONFIRM_DELIVERY_FAILED` | `FAILED` | Closes assignment | — | 

* **CAS & Forbidden Rules:** Attempting `COUNTER_REASSIGN_RIDER` when COD is already settled returns `409 COD_ALREADY_SETTLED_ADMIN_DISPUTE_REQUIRED`. Any mutation by a `REVOKED` rider returns `409 ASSIGNMENT_REVOKED`, showing a locked red banner with 1-tap `Report Cash Taken Before Revoke` (`cash_handover_ledger(DISPUTED)`).

### 4.5 Sub-Machine 5: `DoorstepCODSettlement & CashHandover` (`cod_settlements`, `cash_handover_ledger`)

* **Initial State:** `UNCOLLECTED`

* **Intermediate States:** `UPI_QR_PENDING`, `CASH_COLLECTED`, `UPI_CONFIRMED`

* **Terminal States:** `HANDED_OVER_TO_COUNTER`, `SETTLED_VIA_PG`, `VOIDED_ON_FAILURE`

```mermaid
stateDiagram-v2
    [*] --> UNCOLLECTED: COD Order Dispatched
    UNCOLLECTED --> CASH_COLLECTED: CONFIRM_FIXED_CASH
    UNCOLLECTED --> UPI_QR_PENDING: GENERATE_DOORSTEP_QR
    UPI_QR_PENDING --> UPI_CONFIRMED: DOORSTEP_CF_CAPTURED
    UPI_CONFIRMED --> SETTLED_VIA_PG: AUTO_SETTLE_PG
    UPI_QR_PENDING --> CASH_COLLECTED: SWITCH_QR_TO_CASH (terminates QR)
    UPI_QR_PENDING --> UNCOLLECTED: RESET_ON_E5_REASSIGN / CF_CREATE_ERROR
    UNCOLLECTED --> CASH_COLLECTED: COUNTER_RECORD_CASH_AND_OVERRIDE
    CASH_COLLECTED --> HANDED_OVER_TO_COUNTER: COUNTER_ACK_CASH_HANDOVER
    UNCOLLECTED --> VOIDED_ON_FAILURE: ORDER_DELIVERY_FAILED
    UPI_QR_PENDING --> VOIDED_ON_FAILURE: ORDER_DELIVERY_FAILED
    HANDED_OVER_TO_COUNTER --> [*]
    SETTLED_VIA_PG --> [*]
    VOIDED_ON_FAILURE --> [*]

```

| From State | Event / Trigger | Actor | Pre-Condition / Guard | To State | Atomic Side Effects (Same Txn) | Timers / SLA | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `[*]` | `INIT_COD_SETTLEMENT` | System | COD `Order` enters `DISPATCHED` | `UNCOLLECTED` | Insert `cod_settlements(order_id, expected_paise = order.total_paise)` | — | 
| `UNCOLLECTED` | `CONFIRM_FIXED_CASH` | Delivery Boy | Active `rider_id == jwt.sub`; amount strictly locked to `expected_paise` | `CASH_COLLECTED` | Insert `cash_handover_ledger(rider_id, order_id, assignment_id, expected_paise, 'PENDING_HANDOVER')`; unlock `#4 → AWAITING_OTP` | Shift tally | 
| `UNCOLLECTED` | `GENERATE_DOORSTEP_QR` | Delivery Boy | Active `rider_id == jwt.sub`; `uq_one_inflight_doorstep_attempt` (`RT-03`) | `UPI_QR_PENDING` | Txn 1 inserts `PaymentAttempt(INITIATED)` (settlement stays `UNCOLLECTED`); Txn 2 on Cashfree 2xx flips `UPI_QR_PENDING` + links `payment_attempt_id`; if `CF_CREATE_ERROR`, remains/reverts to `UNCOLLECTED` | 5m QR / 17m recon | 
| `UPI_QR_PENDING` | `DOORSTEP_CF_CAPTURED` | System (`#2`) | `PaymentAttempt.status == CAPTURED` (webhook or manual poll) | `UPI_CONFIRMED` | Zero rider cash liability; immediately finalize to `SETTLED_VIA_PG` and unlock `#4 → AWAITING_OTP` via SSE (`< 200ms`) | — | 
| `UPI_CONFIRMED` | `AUTO_SETTLE_PG` | System | Same transaction as `DOORSTEP_CF_CAPTURED` | `SETTLED_VIA_PG` | Mark PG settlement complete | — | 
| `UPI_QR_PENDING` | `SWITCH_QR_TO_CASH` | Delivery Boy | Active `rider_id == jwt.sub`; calls `PaymentAttempt.REQUEST_TERMINATE` | `CASH_COLLECTED` | If CF returns `PAID` during terminate → abort switch and run `DOORSTEP_CF_CAPTURED`! Else record `cash_handover_ledger(PENDING_HANDOVER)` + unlock `#4 → AWAITING_OTP` | Late QR auto-refunds in `#2` | 
| `UPI_QR_PENDING` | `RESET_ON_E5_REASSIGN` / `CF_CREATE_ERROR` | Counter (`#4`) / System | Executed atomically inside `COUNTER_REASSIGN_RIDER` OR on confirmed Cashfree create error (`RT-03`) | `UNCOLLECTED` | Trigger `PaymentAttempt.REQUEST_TERMINATE` (if E5); clear `payment_attempt_id` | — |
| `UNCOLLECTED` | `COUNTER_RECORD_CASH_AND_OVERRIDE` | Counter / Admin (`#4`) | Executed atomically inside `DeliveryAssignment.COUNTER_RECORD_CASH_AND_OVERRIDE` (`RT-16`) | `CASH_COLLECTED` | Insert `cash_handover_ledger(PENDING_HANDOVER, rider_id = assignment.rider_id)` | Shift tally | 
| `CASH_COLLECTED` | `COUNTER_ACK_CASH_HANDOVER` | Counter | Counter JWT | `HANDED_OVER_TO_COUNTER` | Update `cash_handover_ledger.status = 'ACKNOWLEDGED'`, `acknowledged_by`, `acknowledged_at` | Daily close | 
| `UNCOLLECTED` / `UPI_QR_PENDING` | `ORDER_DELIVERY_FAILED` | System (`#3`) | `Order == DELIVERY_FAILED` | `VOIDED_ON_FAILURE` | Trigger `PaymentAttempt.REQUEST_TERMINATE` if `payment_attempt_id IS NOT NULL` | — | 

* **CAS & Forbidden Rules:** Partial Cash+UPI splits are forbidden. Riders cannot submit a custom `amount_paise`; `expected_paise` is strictly immutable.

### 4.6 Sub-Machine 6: `RefundLedger` (`refund_ledger`)

* **Initial State:** `REFUND_DUE`

* **Intermediate States:** `REFUND_INITIATED`, `REFUND_FAILED`

* **Terminal States:** `REFUND_CONFIRMED`, `MANUAL_DASHBOARD_CONFIRMED`

```mermaid
stateDiagram-v2
    [*] --> REFUND_DUE: CREATE_REFUND_OBLIGATION / ADMIN_DISCRETIONARY_REFUND
    REFUND_DUE --> REFUND_INITIATED: TRIGGER_CF_REFUND_API
    REFUND_INITIATED --> REFUND_CONFIRMED: REFUND_STATUS_WEBHOOK (SUCCESS)
    REFUND_INITIATED --> REFUND_FAILED: REFUND_STATUS_WEBHOOK (CANCELLED) / API_ERROR
    REFUND_FAILED --> REFUND_INITIATED: TRIGGER_CF_REFUND_API (retry)
    REFUND_DUE --> MANUAL_DASHBOARD_CONFIRMED: MANUAL_DASHBOARD_FALLBACK
    REFUND_FAILED --> MANUAL_DASHBOARD_CONFIRMED: MANUAL_DASHBOARD_FALLBACK
    REFUND_CONFIRMED --> [*]
    MANUAL_DASHBOARD_CONFIRMED --> [*]

```

| From State | Event / Trigger | Actor | Pre-Condition / Guard | To State | Atomic Side Effects (Same Txn) | Timers / SLA | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `[*]` | `CREATE_REFUND_OBLIGATION` | System | Atomic with Prepaid `COUNTER_REJECTED`, `CANCELLED_BY_COUNTER`, `DELIVERY_FAILED(RESTAURANT_OR_RIDER_FAULT)`, or `PaymentAttempt.LATE_CAPTURED` | `REFUND_DUE` | Insert `refund_ledger(payment_attempt_id, order_id?, refund_id='rf_'+short_uuid, amount_paise, refund_speed='STANDARD', reason)`. Auto-enqueue `pg-boss` refund job for all `LATE_CAPTURED` / `DOORSTEP_DUPLICATE_QR` / `SWITCHED_TO_COD_LATE_CAPTURE` rows. | 15m uninitiated alert on Counter | 
| `[*]` | `ADMIN_DISCRETIONARY_REFUND` | Admin | Admin JWT + `Order.status == 'DELIVERY_FAILED'` + `refund_eligibility == 'ADMIN_DISCRETION'` + `reason` | `REFUND_DUE` | Insert `refund_ledger(reason='ADMIN_DISCRETION')`; enables 1-click refund | — | 
| `REFUND_DUE` / `REFUND_FAILED` | `TRIGGER_CF_REFUND_API` | System / Counter / Admin | Calls `POST https://api.cashfree.com/pg/orders/{gateway_order_id}/refunds` (`x-api-version: 2026-01-01`, `x-idempotency-key: refund_id`, `refund_speed: 'STANDARD'` default; **`'INSTANT'` strictly Admin JWT only**, `RT-14`) | `REFUND_INITIATED` | Mutates existing `refund_ledger` row in place on retry; store `cf_refund_id`, `initiated_by`, `initiated_at`. (`409` treated as idempotent success → query `GET /pg/orders/{id}/refunds/{refund_id}`) | Poll `GET` at `+1h, +24h` | 
| `REFUND_INITIATED` | `REFUND_STATUS_WEBHOOK (SUCCESS)` | Cashfree | Valid HMAC; dedup `webhook_events`; `data.refund.refund_status == 'SUCCESS'` | `REFUND_CONFIRMED` | Store `refund_arn` (UPI RRN / Card ARN), `confirmed_at`; clear Counter refund checklist | — | 
| `REFUND_INITIATED` | `REFUND_STATUS_WEBHOOK (CANCELLED)` / `API_ERROR` | Cashfree / System | Cashfree cancelled refund after retries or API error | `REFUND_FAILED` | Store `failure_reason`; pin red alert on Counter & Admin | 30m escalation | 
| `REFUND_DUE` / `REFUND_FAILED` | `MANUAL_DASHBOARD_FALLBACK` | Counter / Admin | Staff JWT + mandatory `cf_refund_id` / `refund_arn` + `reason` | `MANUAL_DASHBOARD_CONFIRMED` | Audit-logged manual closure when Cashfree API is unavailable | — | 

* **CAS & Forbidden Rules:** Unique constraints on `refund_ledger(refund_id)` AND `uq_one_refund_per_attempt(payment_attempt_id)` (`RT-19`; safe because `REFUND_FAILED → REFUND_INITIATED` retries mutate the same row in place) plus Cashfree `x-idempotency-key` prevent duplicate refunds. Counter is restricted to `refund_speed = 'STANDARD'` (`INSTANT` requires Admin JWT; `RT-14`). Staff cannot close a `REFUND_DUE` item without either a confirmed Cashfree API call or an audited `cf_refund_id`/`refund_arn` entry.

### 4.7 Sub-Machine 7: `TransactionalOutbox` (`notification_outbox`, `print_jobs`)

* **Notification States:** Initial: `PENDING` | Intermediate: `SENT_ACCEPTED`, `FAILED_RETRYABLE` | Terminal: `DELIVERED`, `FAILED_TERMINAL`

* **Print Job States (Dual-Printer `v2.1.0`):** Initial: `PENDING` | Intermediate: `CLAIMED` | Terminal: `PRINTED`, `FAILED`, `STALE_SKIPPED`
  * **`printer_role`:** `'COUNTER_BILL'` (`192.168.1.200:9100`) | `'KITCHEN_KOT'` (`192.168.1.201:9100`)
  * **`job_type`:** `'ORDER_BILL'` | `'REPRINT'` | `'KOT_SLIP'` | `'KOT_REPRINT'` | `'KOT_CANCEL_SLIP'`

| From State | Event / Trigger | Actor | Pre-Condition / Guard | To State | Atomic Side Effects | Timers / SLA | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `[*]` | `ENQUEUE_NOTIFICATION` | System | Same DB txn as parent state transition; deterministic `dedup_key` (`UNIQUE NOT NULL`, `RT-02`) enforces exactly-once enqueue per event/resend/bucket | `PENDING` | Insert `notification_outbox` row with `dedup_key` | Immediate `pg-boss` pickup | 
| `PENDING` / `FAILED_RETRYABLE` | `WA_DISPATCH` | `pg-boss` | `attempts < 3`; `now >= next_retry_at` | `SENT_ACCEPTED` (on Meta 2xx) / `FAILED_RETRYABLE` (on 5xx/timeout) / `FAILED_TERMINAL` (on 4xx or 3rd failure) | Store `meta_message_id`; increment `attempts` | Backoff `5s, 15s, 45s`; 60s delivery watch | 
| `SENT_ACCEPTED` | `META_STATUS_WEBHOOK (delivered)` | Meta | Valid `X-Hub-Signature-256`; ignore out-of-order `sent` after `delivered` | `DELIVERED` | Set `delivered_at` | — | 
| `SENT_ACCEPTED` | `META_STATUS_WEBHOOK (failed)` | Meta | Valid HMAC; extracts `errors[].code` | `FAILED_TERMINAL` | If `131042` (`>= 2` in 5m): set `WA_BILLING_BLOCKED = true` + red Counter/Admin banner. If `out_for_delivery_dispatch`: flash red **OTP Delivery Failed** alert on Counter order card (and trigger optional SMS fallback if `sms_fallback_enabled && WA_BILLING_BLOCKED`). | Immediate SSE push | 
| `[*]` | `ENQUEUE_PRINT_JOB` | System | Same DB txn as `COUNTER_ACCEPT`/`COUNTER_APPROVE_EXCEPTION` (`KOT_SLIP` on `KITCHEN_KOT`, guarded by `uq_print_kot_slip`), `ASSIGN_RIDER_DISPATCH` (`ORDER_BILL` on `COUNTER_BILL`, guarded by `uq_print_order_bill`), `COUNTER_CANCEL_OVERRIDE` (`KOT_CANCEL_SLIP` on `KITCHEN_KOT` per `E25`), or `POST /api/orders/:id/reprint` (`REPRINT`/`KOT_REPRINT`/`KOT_CANCEL_SLIP` with optional `E26` `target_printer_role` fallback to `COUNTER_BILL`) | `PENDING` | Insert Base64 ESC/POS `print_jobs` row with explicit `printer_role` + `job_type` | Immediate WSS push | 
| `PENDING` | `WSS_PUSH_TO_ST13` | Print Hub | ST-13 Go Print Agent WSS connected; (`ORDER_BILL`/`KOT_SLIP` age `< 15m`) OR (`KOT_CANCEL_SLIP` age `< 30m`, `E23b`) | `CLAIMED` | Push `PRINT_JOB` frame with `printerRole` + `jobType` over WSS | 15s ACK timeout | 
| `PENDING` / `FAILED` | `CANCEL_PENDING_KOT_SKIP` (`E25`) | System (`#3`) | Inside `COUNTER_CANCEL_OVERRIDE` when `kitchen_mode_snapshot = 'PRINTER_KOT'` and `KOT_SLIP` has not reached `CLAIMED`/`PRINTED` | `STALE_SKIPPED` | Prevents ghost kitchen print on reconnect; suppresses `KOT_CANCEL_SLIP` | Immediate | 
| `PENDING` | `STALE_PRINT_SKIP` (`E23b`) | Print Hub | ST-13 reconnects after outage and (`ORDER_BILL`/`KOT_SLIP` age `>= 15m`) OR (`KOT_CANCEL_SLIP` age `>= 30m`) | `STALE_SKIPPED` | Surface 1-tap `Reprint` badge on Counter (prevents duplicate ghost kitchen cooking) | — | 
| `PENDING` / `CLAIMED` / `FAILED` | `KOT_PRINT_SLA_ALERT` (`E22b`) | `pg-boss` (`sla-timers`) | `job_type IN ('KOT_SLIP','KOT_CANCEL_SLIP')` AND `age > 90s` AND `alerted_at IS NULL` (non-terminal self-loop; uses `idx_print_jobs_kot_sla`) | *(unchanged)* | Set `alerted_at = now()`; broadcast flashing RED `KOT_PRINT_ALERT` SSE banner on `/counter`; push ST-13 Win32 `OVERLAY_SYNC(kotPrintAlertCount, severity='RED', chime=true)` + loud WASAPI alarm | Swept every `15s` | 
| `CLAIMED` | `PRINT_ACK` / `PRINT_FAIL` | ST-13 Agent | Go service confirms `TCP :9100` write on `printerRole` or reports jam/offline | `PRINTED` / `FAILED` | Update `printed_at`; if `PRINT_ACK` on `KOT_SLIP` → stamp `orders.kot_printed_at = now()`; on `PRINT_FAIL` → red Counter printer badge + `E26` 1-tap `Print on Counter` fallback (never blocks parent state) | Independent `10s` `DLE EOT` poll per printer | 

* **CAS & Forbidden Rules:** Outbox failures never roll back parent `orders` or `delivery_assignments` rows (Invariant #12). Independent Go goroutines isolate `COUNTER_BILL` and `KITCHEN_KOT` so a jammed/offline kitchen printer never blocks counter billing.

### 4.8 Sub-Machine 8: `StoreAvailability & Schedule` (`store_schedules`, `store_date_overrides`, `store_manual_overrides`)

* **Evaluated Effective States (Deterministic IST Pure Function):** `OPEN`, `CLOSING_SOON`, `CLOSED_SCHEDULED`, `CLOSED_HOLIDAY`, `FORCE_CLOSED`, `FORCE_OPEN`

| From State | Event / Trigger | Actor | Pre-Condition / Guard | To State | Atomic Side Effects (Same Txn) | Timers / SLA | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `OPEN` / `CLOSING_SOON` / `CLOSED_SCHEDULED` / `CLOSED_HOLIDAY` / `FORCE_CLOSED` / `FORCE_OPEN` | `SET_WEEKLY_SCHEDULE` | Admin | Admin JWT; `open_time_ist <> close_time_ist`; non-overlapping shifts per `day_of_week` | `OPEN` / `CLOSING_SOON` / `CLOSED_SCHEDULED` | Update `store_schedules`; invalidate `config:store`; SSE `STORE_STATUS_UPDATED` | Evaluated dynamically in IST | 
| `OPEN` / `CLOSING_SOON` / `CLOSED_SCHEDULED` / `CLOSED_HOLIDAY` / `FORCE_CLOSED` / `FORCE_OPEN` | `SET_DATE_OVERRIDE` | Admin | Admin JWT; valid `override_date_ist` + `reason` | `CLOSED_HOLIDAY` / `OPEN` / `CLOSING_SOON` / `CLOSED_SCHEDULED` | Upsert `store_date_overrides`; takes precedence over weekly schedule | Auto-expires `23:59:59 IST` | 
| `OPEN` / `CLOSING_SOON` / `CLOSED_SCHEDULED` / `CLOSED_HOLIDAY` / `FORCE_CLOSED` / `FORCE_OPEN` | `TRIGGER_MANUAL_OVERRIDE` | Counter / Admin | Staff JWT + `mode IN ('FORCE_CLOSED','FORCE_OPEN')` + mandatory `reason` + mandatory `expires_at` (`<= now + 12h`) | `FORCE_CLOSED` / `FORCE_OPEN` | Insert `store_manual_overrides`; **`FORCE_OPEN` bypasses `last_order_cutoff_min`**; `FORCE_CLOSED` never cancels in-flight `PaymentAttempt`s (captures route to `EXCEPTION_REVIEW`) | Mandatory auto-expiry at `expires_at` | 
| `OPEN` | `CUTOFF_REACHED` | Clock (IST) | `now_min >= shift_end - last_order_cutoff_min` | `CLOSING_SOON` | Blocks new `CART → DETAILS` and `PAYMENT_METHOD → AWAITING_PAYMENT/LOCKED`; read-only `MENU` stays open | Flips to `CLOSED_SCHEDULED` at `shift_end` | 
| `FORCE_CLOSED` / `FORCE_OPEN` | `OVERRIDE_EXPIRED` / `CLEAR_OVERRIDE` | Clock / Staff | `now >= expires_at` OR explicit clear | `OPEN` / `CLOSING_SOON` / `CLOSED_SCHEDULED` / `CLOSED_HOLIDAY` | Set `cleared_at`; revert cleanly to schedule/date evaluation | Zero forgotten closures | 

#### Deterministic IST Midnight-Crossing Evaluator (`packages/fsm/storeAvailability.ts`)

```ts
export type StoreEffectiveState =
  | 'OPEN' | 'CLOSING_SOON' | 'CLOSED_SCHEDULED'
  | 'CLOSED_HOLIDAY' | 'FORCE_CLOSED' | 'FORCE_OPEN';

export function evaluateStoreAvailability(
  nowIst: { dateIst: string; prevDateIst: string; dayOfWeek: number; hour: number; minute: number; epochMs: number },
  cfg: StoreScheduleConfig
): { state: StoreEffectiveState; checkoutAllowed: boolean; nextOpenIst?: string } {
  // 1. Active manual override takes highest precedence — live clock guard prevents stale LRU overrides (RT-11)
  if (cfg.activeManualOverride && cfg.activeManualOverride.expiresAtMs > nowIst.epochMs) {
    return cfg.activeManualOverride.mode === 'FORCE_OPEN'
      ? { state: 'FORCE_OPEN', checkoutAllowed: true }
      : { state: 'FORCE_CLOSED', checkoutAllowed: false };
  }

  const todayDow = nowIst.dayOfWeek;               // 0 = Sun .. 6 = Sat
  const prevDow  = (todayDow + 6) % 7;
  const todayShifts = getShiftsForDate(nowIst.dateIst, todayDow, cfg); // date_override ?? store_schedules
  const prevMidnightShifts = getShiftsForDate(nowIst.prevDateIst, prevDow, cfg)
    .filter(s => s.crossesMidnight);

  const nowMin = nowIst.hour * 60 + nowIst.minute; // 0..1439
  const windows: Array<{ start: number; end: number; cutoff: number }> = [
    // Yesterday's midnight-crossing shift (e.g. 18:30-00:30) runs 00:00..closeTimeIst today
    ...prevMidnightShifts.map(s => ({ start: 0, end: toMin(s.closeTimeIst), cutoff: s.lastOrderCutoffMin })),
    // Today's shifts: extend close past 1440 when crossesMidnight is true
    ...todayShifts.map(s => ({
      start: toMin(s.openTimeIst),
      end: s.crossesMidnight ? toMin(s.closeTimeIst) + 1440 : toMin(s.closeTimeIst),
      cutoff: s.lastOrderCutoffMin,
    })),
  ];

  // 2. OPEN-wins across all matching windows so touching midnight shifts never falsely return CLOSING_SOON (RT-17)
  let inClosingSoon = false;
  for (const w of windows) {
    if (nowMin >= w.start && nowMin < w.end) {
      if (nowMin < w.end - w.cutoff) {
        return { state: 'OPEN', checkoutAllowed: true };
      }
      inClosingSoon = true;
    }
  }
  if (inClosingSoon) {
    return { state: 'CLOSING_SOON', checkoutAllowed: false, nextOpenIst: computeNextOpen(nowIst, cfg) };
  }

  return cfg.todayDateOverride?.isClosed
    ? { state: 'CLOSED_HOLIDAY', checkoutAllowed: false, nextOpenIst: computeNextOpen(nowIst, cfg) }
    : { state: 'CLOSED_SCHEDULED', checkoutAllowed: false, nextOpenIst: computeNextOpen(nowIst, cfg) };
}

```

## 5. Unified Role-to-Canonical State Visibility, UI Clarity & Offline/Recovery Contract

| Canonical Order State | Customer `public_stage` (`PRINTER_KOT` Day-0 — Decision `2B`) | Customer `public_stage` (`KDS` Phase-2) | Counter ST-13 (`/counter`) | Kitchen ST-A18 (`/kot`, Phase-2 `KDS`) | Delivery Boy (`/delivery`) | Admin (`/admin`) | Forbidden / Misleading Labels | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `EXCEPTION_REVIEW` | `ORDER_RECEIVED` (*"Order Received"*) | `ORDER_RECEIVED` (*"Payment Received — Confirming"*) | **RED ALERT** showing `STOCK_CONFLICT` / `STORE_CLOSED` (`Accept & Print KOT` / `Reject & 1-Click Refund`) + Win32 chime | — | — | Read-only Red Alert | Never show *"Preparing"* | 
| `ORDER_PLACED` | `ORDER_RECEIVED` (*"Order Received"*, WA #1 sent) | `ORDER_RECEIVED` (*"Order Received"*, WA #1 sent) | Queue Card + Live Age Timer (`Accept & Print KOT` / `Reject`) + Win32 overlay | — | — | Live Board | Never show *"Preparing"* | 
| `KOT_SENT` *(KDS)* | *(bypassed in `PRINTER_KOT`)* | `ORDER_RECEIVED` (*"Confirming with Kitchen"*) | *"Sent to Kitchen"* + 5m timer | **New Order Card** (`Accept` / `Request Reject`) + chime | — | Live Board | Never show *"Preparing"* | 
| `KOT_REJECT_REQUESTED` *(KDS)* | *(bypassed in `PRINTER_KOT`)* | `ORDER_RECEIVED` (*"Confirming with Kitchen"*) | **URGENT OVERLAY:** `Verify & Reject` / `Re-send to Kitchen` | *"Waiting for Counter"* (locked) | — | Live Board | Never show *"Preparing"* or *"Cancelled"* yet | 
| `KOT_ACCEPTED` *(KDS)* / `KOT_PREPARING` | `ORDER_RECEIVED` (*"Order Received"* — hides internal KOT print/cooking) | `PREPARING` (*"Preparing Your Food"*) | **`PRINTER_KOT`:** Active Prep Card with KOT Print Status badge (`Printed`/`Pending`/`RED >90s`), 1-Tap Rider Chips (`Assign & Print Bill`), `Reprint KOT` / `Print on Counter (E26)`, `Cancel Override (Verbal Stop Checkbox)`. **`KDS`:** *"Kitchen Cooking"* | Active Cook Card (`Start` / `Packed [5s bar]` / `Flag Emergency`) | — | Live Board | Never show a Kitchen Cancel button; never show *"Preparing"* to customer in `PRINTER_KOT` | 
| `KOT_PACKED` *(KDS)* | *(bypassed in `PRINTER_KOT`)* | `PACKED` (*"Packed — Assigning Rider"*) | **Ready Column (`KDS`):** 1-Tap Rider Chips (`Ravi (1)`) + Auto-Print Bill | Clears (only after 5s client commit bar) | — | Live Board | Never send WA #3 before rider assigned | 
| `DISPATCHED` | `OUT_FOR_DELIVERY` (*"Out for Delivery with \[Rider\]"* + Cookie PIN) | `OUT_FOR_DELIVERY` (*"Out for Delivery with \[Rider\]"* + Cookie PIN) | Monitor Delivery (`Reassign` / `Resend PIN` / `Reprint Bill`) | — | **Color-Coded Card:** GREEN Prepaid / AMBER Collect ₹X + `display_code` + `area_tag` + Linear Wizard | Live Board | Never expose PIN on `?t=` URL | 
| `DELIVERED` | `DELIVERED` (*"Delivered! Rate Your Order"*, WA #4 sent) | `DELIVERED` (*"Delivered! Rate Your Order"*, WA #4 sent) | Moves to Shift Cash vs. PG Settlement Ledger | — | Clears active list | Gross vs. Net Ledger | Never show Gross Prepaid as Net Bank Credit | 
| `COUNTER_REJECTED` / `CANCELLED_BY_COUNTER` / `DELIVERY_FAILED` | `CANCELLED` / `DELIVERY_FAILED` + Refund Status (`Initiated` / `Confirmed + RRN` or neutral text on customer fault) | `CANCELLED` / `DELIVERY_FAILED` + Refund Status | **Non-Dismissible Refund Bar** (`1-Click Cashfree Refund`) + `KOT_CANCEL_SLIP` print status (`PRINTER_KOT`) | **Pinned Flashing Red `CANCELLED — STOP COOKING [ACK]`** + buzzer | Clears (or `REVOKED` red cash-dispute card) | Refund & Cancel Ledger | Never allow *"Mark Refunded"* without API or RRN | 

### Patch #3 — WebView Storage-Wipe & IDOR-Safe PIN Recovery Protocol

1. **`ngr_order_sess` (First-Time Prepaid & Returning):** Issued on `SELECT_PREPAID` and refreshed on Cashfree return (`HttpOnly; Secure; SameSite=Lax; Max-Age=86400`), backed by `order_view_sessions(token_hash, checkout_session_id, order_id NULL)`. `GET /api/orders/:id/pin` resolves `orders.checkout_session_id = order_view_sessions.checkout_session_id` (or `ngr_cust_sess` with strict guard `orders.customer_phone_e164 == ngr_cust_sess.phone_e164`, returning `403` on mismatch).

2. **Zero `?t=` PIN Exposure:** `GET /api/orders/:id/public-status?t=<status_token>` returns zero PII and zero Delivery PIN so forwarded links never leak proof-of-delivery.

3. **Separated Outage Fallbacks:**

   * *Lost WebView (Instagram/WhatsApp in-app browser) + Healthy WhatsApp:* Customer receives Delivery PIN via **WA #3** (or completes 1-tap WA re-auth on `/order/:id` to mint a fresh `ngr_order_sess`).

   * *Simultaneous Meta `131042` Outage (`WA_BILLING_BLOCKED = true`) + Lost WebView:* Outbox triggers optional transactional SMS fallback (`sms_fallback_enabled AND WA_BILLING_BLOCKED`), or Counter sees red `WA_FAILED(131042)` alert, calls customer by voice, and executes audited `COUNTER_MANUAL_OVERRIDE` (`reason='WA_OUTAGE_VOICE_VERIFIED'`).

### Patch #4 — Doorstep Zero-4G / Basement Protocol (`/delivery`)

* Persistent `OFFLINE — NO SIGNAL` banner appears when `navigator.onLine == false` or SSE heartbeat drops `> 10s`.

* Offline Cash + OTP handovers enqueue as a single atomic `POST /api/assignments/:aid/complete-offline-handover` mutation in Dexie.js IndexedDB (with stable `Idempotency-Key`, `dependsOnId` version chaining for any sequential mutations, and an explicit UI warning to double-check all 4 PIN digits before leaving the customer; if cash matches `expected_paise` but OTP is wrong, the server commits `CASH_COLLECTED` + `cash_handover_ledger(PENDING_HANDOVER)` and returns `422 INVALID_OTP_CASH_RECORDED`; `RT-04`).

* `UPI_QR_PENDING` provides a manual **"Check Payment Status"** button (`POST /api/payments/:attemptId/poll-cashfree`) so riders never stall waiting on SSE.

* `E5` Reassignment requires Counter's mandatory Custody Gate confirmation; if a revoked rider regains signal and submits, `409 ASSIGNMENT_REVOKED` locks the card and exposes 1-tap `Report Cash Taken Before Revoke`.

## 6. WhatsApp Template Compliance, Meta Risk Fallbacks & Reconciled Unit Economics

### 6.1 Meta WhatsApp Cloud API Template Spec (Verified Against Official Meta Docs)

| Touchpoint | Template Name | Meta Category | Compliant Wording & Positional Variables | Recategorization Risk & Fallback | 
| ----- | ----- | ----- | ----- | ----- | 
| **WA #1a** (Prepaid Placed) | `order_confirmed_prepaid` | **Utility** | *"Payment of ₹{{1}} received for Nagaraju Restaurant order {{2}}. Our counter is confirming your items now."* + URL Button (`Track Order`) | **Low.** Pure transactional receipt. | 
| **WA #1b** (COD Placed) | `order_placed_cod` | **Utility** | *"Your COD order {{1}} (₹{{2}}) at Nagaraju Restaurant has been received and sent to our counter."* + URL Button (`Track Order`) | **Low.** Pure transactional confirmation. | 
| **WA #2** (Exception / Refund) | `order_status_cancelled_refund` | **Utility** | *"Update on order {{1}}: {{2}}. {{3}}"* (covers `COUNTER_REJECTED`, `CANCELLED_BY_COUNTER`, `LATE_CAPTURED`, `DOORSTEP_DUPLICATE_QR`, `DELIVERY_FAILED`) | **Low.** Pure transactional status notice. | 
| **WA #3** (Dispatch + Handover PIN) | `out_for_delivery_dispatch` | **Utility** | *"Order {{1}} is packed and out for delivery with {{2}} ({{3}}). Please share Delivery Handover Code {{4}} with the rider upon receiving your order."* | **Medium:** Meta Authentication templates enforce fixed preset text (`<CODE> is your verification code`) and forbid rider details; omitting the word *"OTP"* keeps this **Utility**. *Fallback if Meta rejects:* Split into Utility `out_for_delivery_rider` + Auth `delivery_handover_otp` (`+₹0.1357/order`). | 
| **WA #4** (Delivered + Rating) | `order_delivered_feedback` | **Utility** *(High Marketing Risk)* | *"Your Nagaraju Restaurant order {{1}} has been delivered. Please rate your delivery experience using the link below."* + URL Button (`Rate Order`). **Zero promotional/compliment phrasing.** | **High Risk:** Meta frequently classifies post-delivery feedback/compliments as **Marketing** (`~₹0.95/msg` vs Utility `₹0.1357`) `[UNVERIFIED EXTERNAL DEPENDENCY: exact Oct 2026 Meta India INR Marketing rate CSV]`. Submit by Dec 11; if classified `MARKETING`, accept `+₹0.85/order` or disable WA #4 and collect ratings on `/order`. | 
| **Staff / COD Auth** | `delivery_boy_assigned` (Utility), `counter_offline_alert` (Utility), `returning_cod_otp` (**Authentication**) | Utility / Auth | `returning_cod_otp` uses Meta's preset Copy-Code Authentication template (strictly for D-04 new-device COD verification). | **Low.** Fully compliant. | 

### 6.2 Reconciled Monthly Cost Projection (v2.0.2 — Aligned with `ADR-01`–`ADR-03`)

* **Fixed Monthly Infrastructure (incl. 18% GST):** **AWS Lightsail 2 GB (`$12/mo` ≈ `₹1,232`)** (Caddy 2 SPA + Fastify 5 + `pg-boss` + 32 MB LRU) + **AWS RDS `db.t4g.micro` Mumbai (`~$17.30/mo` ≈ `₹1,776`)** + Cloudflare Free/R2 (`₹0`) = **`₹3,008 / month`**.

* **Variable WhatsApp (incl. 18% GST @ `₹0.1357/Utility msg`):** 4 Customer WAs + 1 Boy WA + \~10% overhead = **`~₹0.75/order`** (all Utility) OR **`~₹1.56/order`** (if Meta classifies WA #4 as Marketing).

* **Variable Cashfree PG (₹350 AOV, 60% Prepaid + 15% Doorstep COD-QR = 75% PG share, T+1 Free Settlement; add `+0.354%` if Instant Settlement enabled):**

  * *During ₹20L Promo (through Mar 31, 2027 — `0.351%` GST only):* `₹1.23` per PG order → **`₹0.92/blended order`**.

  * *Post-Promo Standard (`1.95% + 18% GST = 2.301%` gross / `1.95%` net of GST ITC):* `₹8.05` gross per PG order → **`₹6.04/blended order`** (`₹5.12` net of ITC).

  * *Instant UPI Refund Fee:* `[UNVERIFIED EXTERNAL DEPENDENCY: exact per-refund Instant UPI fee shown in Cashfree Dashboard; default API speed is STANDARD at ₹0 extra]`.

| Daily Volume (Orders/Mo) | Fixed Infra (2 GB) | Variable WA (Utility / Mktg-WA#4) | Cashfree PG (Promo / Post-Promo T+1) | Total Monthly (Promo) | Total Monthly (Post-Promo) | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| **50 / day** (1,500) | ₹3,008 | ₹1,125 / ₹2,340 | ₹1,380 / ₹9,060 | **₹5,513** *(₹6,728 w/ Mktg)* | **₹13,193** *(₹14,408 w/ Mktg)* | 
| **100 / day** (3,000) | ₹3,008 | ₹2,250 / ₹4,680 | ₹2,760 / ₹18,120 | **₹8,018** *(₹10,448 w/ Mktg)* | **₹23,378** *(₹25,808 w/ Mktg)* | 
| **150 / day** (4,500) | ₹3,008 | ₹3,375 / ₹7,020 | ₹4,140 / ₹27,180 | **₹10,523** *(₹14,168 w/ Mktg)* | **₹33,563** *(₹37,208 w/ Mktg)* | 

## 7. Complete Production PostgreSQL 16 DDL & Core API / Webhook Contracts

### 7.1 Complete Runnable PostgreSQL 16 Schema (`0001_init_v2.sql` — Frozen Untouched per Decision `4A`)

*Additive Layering Rule:* `0001_init_v2.sql` below is frozen verbatim. All subsequent deltas live in `0002_stage4b_deltas.sql` (`nagaraju_system_architecture_v2_1_0.md §5.5`), `0003_prd_deltas.sql` (`docs/01_PRD.md`), and `0004_dual_printer_kot_mode.sql` (`nagaraju_system_architecture_v2_1_0.md §5.6`).

```sql
-- PostgreSQL 16 (AWS RDS Mumbai) Production DDL — Topologically Ordered (Zero Forward FKs)
-- NOTE: Native uuidv7() is PostgreSQL 18+ only. On AWS RDS PostgreSQL 16, all UUIDv7 primary keys
-- are generated in Fastify/Node application code (using the 'uuidv7' npm package) before INSERT.

-- 1. Staff Users & Role Management
CREATE TABLE staff_users (
  id            UUID PRIMARY KEY,
  name          TEXT NOT NULL,
  phone_e164    TEXT UNIQUE NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('COUNTER','KOT','DELIVERY_BOY','ADMIN')),
  pin_hash      TEXT NOT NULL,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  token_version INTEGER NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Customers & Repeat-Order COD Eligibility
CREATE TABLE customers (
  id                     UUID PRIMARY KEY,
  phone_e164             TEXT UNIQUE NOT NULL,
  name                   TEXT,
  delivered_orders_count INTEGER NOT NULL DEFAULT 0,
  is_blocked             BOOLEAN NOT NULL DEFAULT FALSE,
  saved_addresses_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_customers_phone ON customers (phone_e164);

CREATE TABLE customer_sessions (
  id          UUID PRIMARY KEY,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  phone_e164  TEXT NOT NULL,
  token_hash  TEXT UNIQUE NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE cod_verification_otps (
  id          UUID PRIMARY KEY,
  phone_e164  TEXT NOT NULL,
  otp_hash    TEXT NOT NULL,
  otp_salt    TEXT NOT NULL,
  attempts    SMALLINT NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_cod_otps_phone ON cod_verification_otps (phone_e164, created_at DESC);

-- 3. Menu Categories, Items & Delivery Zones (Admin CRUD + Counter/KOT On/Off)
CREATE TABLE menu_categories (
  id           UUID PRIMARY KEY,
  name         TEXT UNIQUE NOT NULL,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  is_available BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE menu_items (
  id           UUID PRIMARY KEY,
  category_id  UUID NOT NULL REFERENCES menu_categories(id),
  name         TEXT NOT NULL,
  description  TEXT,
  price_paise  INTEGER NOT NULL CHECK (price_paise > 0),
  diet_type    TEXT NOT NULL CHECK (diet_type IN ('VEG','NON_VEG','EGG')),
  image_url    TEXT,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  menu_version INTEGER NOT NULL DEFAULT 1,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE delivery_zones (
  id                  UUID PRIMARY KEY,
  name                TEXT NOT NULL,
  zone_type           TEXT NOT NULL CHECK (zone_type IN ('POLYGON','RADIUS','LOCALITY_LIST')),
  geojson             JSONB NOT NULL,
  allow_manual_verify BOOLEAN NOT NULL DEFAULT FALSE,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by          UUID REFERENCES staff_users(id),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Store Availability & Schedules (Sub-Machine #8 — D-11)
CREATE TABLE store_schedules (
  id                    UUID PRIMARY KEY,
  day_of_week           SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  open_time_ist         TIME NOT NULL,
  close_time_ist        TIME NOT NULL,
  crosses_midnight      BOOLEAN GENERATED ALWAYS AS (close_time_ist <= open_time_ist) STORED,
  last_order_cutoff_min SMALLINT NOT NULL DEFAULT 15 CHECK (last_order_cutoff_min >= 0),
  is_active             BOOLEAN NOT NULL DEFAULT TRUE,
  CHECK (open_time_ist <> close_time_ist),
  CHECK (
    last_order_cutoff_min < CASE
      WHEN close_time_ist > open_time_ist
        THEN EXTRACT(EPOCH FROM (close_time_ist - open_time_ist)) / 60
      ELSE 1440 - EXTRACT(EPOCH FROM (open_time_ist - close_time_ist)) / 60
    END
  )
);

CREATE TABLE store_date_overrides (
  override_date_ist  DATE PRIMARY KEY,
  is_closed          BOOLEAN NOT NULL DEFAULT FALSE,
  custom_shifts_json JSONB,
  reason             TEXT NOT NULL,
  updated_by         UUID REFERENCES staff_users(id),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE store_manual_overrides (
  id         UUID PRIMARY KEY,
  mode       TEXT NOT NULL CHECK (mode IN ('FORCE_CLOSED','FORCE_OPEN')),
  reason     TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  cleared_at TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES staff_users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_store_manual_active ON store_manual_overrides (expires_at) WHERE cleared_at IS NULL;

CREATE TABLE store_settings (
  key        TEXT PRIMARY KEY,
  value_json JSONB NOT NULL,
  updated_by UUID REFERENCES staff_users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Checkout Sessions (Sub-Machine #1)
CREATE TABLE checkout_sessions (
  id                  UUID PRIMARY KEY,
  customer_phone_e164 TEXT,
  status              TEXT NOT NULL CHECK (status IN ('MENU','CART','DETAILS','ADDRESS_CHECK','PAYMENT_METHOD','COD_OTP_PENDING','AWAITING_PAYMENT','LOCKED','ABANDONED')),
  menu_version        INTEGER NOT NULL,
  zone_id             UUID REFERENCES delivery_zones(id),
  cart_snapshot_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
  delivery_addr_json  JSONB,
  total_paise         INTEGER CHECK (total_paise IS NULL OR total_paise > 0),
  expires_at          TIMESTAMPTZ NOT NULL,
  version             INTEGER NOT NULL DEFAULT 1,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Master Orders Table (Sub-Machine #3 — UUIDv7 PK + Sequential Display Code)
CREATE TABLE orders (
  id                    UUID PRIMARY KEY,
  display_code          TEXT UNIQUE NOT NULL,
  area_tag              TEXT NOT NULL,
  checkout_session_id   UUID UNIQUE NOT NULL REFERENCES checkout_sessions(id),
  status_token          TEXT UNIQUE NOT NULL,
  customer_id           UUID NOT NULL REFERENCES customers(id),
  customer_name         TEXT NOT NULL,
  customer_phone_e164   TEXT NOT NULL,
  delivery_address_json JSONB NOT NULL,
  items_snapshot_json   JSONB NOT NULL,
  total_paise           INTEGER NOT NULL CHECK (total_paise > 0),
  payment_mode          TEXT NOT NULL CHECK (payment_mode IN ('PREPAID','COD')),
  status                TEXT NOT NULL CHECK (status IN ('ORDER_PLACED','EXCEPTION_REVIEW','KOT_SENT','KOT_REJECT_REQUESTED','KOT_ACCEPTED','KOT_PREPARING','KOT_PACKED','DISPATCHED','DELIVERED','COUNTER_REJECTED','CANCELLED_BY_COUNTER','DELIVERY_FAILED')),
  exception_reasons     TEXT[] NOT NULL DEFAULT '{}' CHECK (exception_reasons <@ ARRAY['STOCK_CONFLICT','STORE_CLOSED']::TEXT[]),
  kot_emergency_flagged BOOLEAN NOT NULL DEFAULT FALSE,
  kds_cancel_acked_at   TIMESTAMPTZ,
  failure_fault_class   TEXT CHECK (failure_fault_class IN ('RESTAURANT_OR_RIDER_FAULT','CUSTOMER_FAULT')),
  refund_eligibility    TEXT CHECK (refund_eligibility IN ('NOT_APPLICABLE','AUTO_DUE','ADMIN_DISCRETION')),
  rating_score          SMALLINT CHECK (rating_score BETWEEN 1 AND 5),
  rating_note           TEXT,
  version               INTEGER NOT NULL DEFAULT 1,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'EXCEPTION_REVIEW' OR cardinality(exception_reasons) > 0)
);
CREATE INDEX idx_orders_active ON orders (status, created_at)
  WHERE status NOT IN ('DELIVERED','COUNTER_REJECTED','CANCELLED_BY_COUNTER','DELIVERY_FAILED');

-- Order-Scoped Cookie Sessions (First-Time Prepaid PIN Recovery — Micro-Fix #3)
CREATE TABLE order_view_sessions (
  id                  UUID PRIMARY KEY,
  token_hash          TEXT UNIQUE NOT NULL,
  checkout_session_id UUID NOT NULL REFERENCES checkout_sessions(id),
  order_id            UUID NULL REFERENCES orders(id),
  expires_at          TIMESTAMPTZ NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. Payment Attempts (Sub-Machine #2 — Checkout Prepaid + Doorstep COD-UPI)
CREATE TABLE payment_attempts (
  id                  UUID PRIMARY KEY,
  purpose             TEXT NOT NULL CHECK (purpose IN ('CHECKOUT_PREPAID','DOORSTEP_COD_UPI')),
  checkout_session_id UUID REFERENCES checkout_sessions(id),
  order_id            UUID REFERENCES orders(id),
  gateway_order_id    TEXT UNIQUE NOT NULL,
  cf_order_id         TEXT,
  cf_payment_id       TEXT UNIQUE,
  utr                 TEXT,
  payment_rail        TEXT CHECK (payment_rail IN ('UPI','CARD','NETBANKING','WALLET')),
  amount_paise        INTEGER NOT NULL CHECK (amount_paise > 0),
  status              TEXT NOT NULL CHECK (status IN ('INITIATED','PENDING','TERMINATION_PENDING','CAPTURED','FAILED','USER_DROPPED','TERMINATED','EXPIRED','LATE_CAPTURED')),
  failure_reason      TEXT,
  expires_at          TIMESTAMPTZ NOT NULL,
  version             INTEGER NOT NULL DEFAULT 1,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_one_captured_checkout ON payment_attempts (checkout_session_id)
  WHERE purpose = 'CHECKOUT_PREPAID' AND status = 'CAPTURED';
CREATE UNIQUE INDEX uq_one_captured_doorstep ON payment_attempts (order_id)
  WHERE purpose = 'DOORSTEP_COD_UPI' AND status = 'CAPTURED';

-- 8. Delivery Assignments & Per-Assignment OTPs (Sub-Machine #4)
CREATE TABLE delivery_assignments (
  id                   UUID PRIMARY KEY,
  order_id             UUID NOT NULL REFERENCES orders(id),
  rider_id             UUID NOT NULL REFERENCES staff_users(id),
  status               TEXT NOT NULL CHECK (status IN ('ASSIGNED','AWAITING_COD_SETTLEMENT','AWAITING_OTP','OTP_LOCKED','FAILURE_REQUESTED','COMPLETED','COMPLETED_OVERRIDE','REVOKED','FAILED')),
  otp_hash             TEXT NOT NULL,
  otp_salt             TEXT NOT NULL,
  otp_attempts         SMALLINT NOT NULL DEFAULT 0,
  otp_resend_count     SMALLINT NOT NULL DEFAULT 0,
  otp_expires_at       TIMESTAMPTZ NOT NULL,
  custody_confirmed_by UUID REFERENCES staff_users(id),
  override_reason      TEXT,
  verified_at          TIMESTAMPTZ,
  version              INTEGER NOT NULL DEFAULT 1,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_active_assignment_per_order ON delivery_assignments (order_id)
  WHERE status IN ('ASSIGNED','AWAITING_COD_SETTLEMENT','AWAITING_OTP','OTP_LOCKED','FAILURE_REQUESTED');
CREATE INDEX idx_assignments_rider ON delivery_assignments (rider_id, status);

-- 9. Doorstep COD Settlement & Cash Handover Ledger (Sub-Machine #5)
CREATE TABLE cod_settlements (
  order_id           UUID PRIMARY KEY REFERENCES orders(id),
  expected_paise     INTEGER NOT NULL CHECK (expected_paise > 0),
  status             TEXT NOT NULL CHECK (status IN ('UNCOLLECTED','UPI_QR_PENDING','CASH_COLLECTED','UPI_CONFIRMED','HANDED_OVER_TO_COUNTER','SETTLED_VIA_PG','VOIDED_ON_FAILURE')),
  payment_attempt_id UUID REFERENCES payment_attempts(id),
  version            INTEGER NOT NULL DEFAULT 1,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE cash_handover_ledger (
  id              UUID PRIMARY KEY,
  rider_id        UUID NOT NULL REFERENCES staff_users(id),
  order_id        UUID NOT NULL REFERENCES orders(id),
  assignment_id   UUID NOT NULL REFERENCES delivery_assignments(id),
  amount_paise    INTEGER NOT NULL CHECK (amount_paise > 0),
  status          TEXT NOT NULL CHECK (status IN ('PENDING_HANDOVER','ACKNOWLEDGED','DISPUTED')),
  acknowledged_by UUID REFERENCES staff_users(id),
  acknowledged_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 10. Refund Ledger (Sub-Machine #6 — Cashfree Create Refund API + Webhook)
CREATE TABLE refund_ledger (
  id                 UUID PRIMARY KEY,
  payment_attempt_id UUID NOT NULL REFERENCES payment_attempts(id),
  order_id           UUID NULL REFERENCES orders(id),
  refund_id          TEXT UNIQUE NOT NULL,
  cf_refund_id       TEXT UNIQUE,
  refund_arn         TEXT,
  amount_paise       INTEGER NOT NULL CHECK (amount_paise > 0),
  refund_speed       TEXT NOT NULL DEFAULT 'STANDARD' CHECK (refund_speed IN ('STANDARD','INSTANT')),
  reason             TEXT NOT NULL,
  failure_reason     TEXT,
  status             TEXT NOT NULL CHECK (status IN ('REFUND_DUE','REFUND_INITIATED','REFUND_CONFIRMED','REFUND_FAILED','MANUAL_DASHBOARD_CONFIRMED')),
  initiated_by       UUID REFERENCES staff_users(id),
  initiated_at       TIMESTAMPTZ,
  confirmed_at       TIMESTAMPTZ,
  version            INTEGER NOT NULL DEFAULT 1,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_refund_open ON refund_ledger (status) WHERE status IN ('REFUND_DUE','REFUND_FAILED');

-- 11. Append-Only Audit Ledger, Outbox, Idempotency & Webhooks (Sub-Machine #7)
CREATE TABLE order_state_events (
  event_seq     BIGSERIAL PRIMARY KEY,
  aggregate     TEXT NOT NULL,
  aggregate_id  UUID NOT NULL,
  order_id      UUID NULL REFERENCES orders(id),
  from_status   TEXT,
  to_status     TEXT NOT NULL,
  actor_role    TEXT NOT NULL,
  actor_id      UUID,
  reason        TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_events_order ON order_state_events (order_id, event_seq);

CREATE TABLE print_jobs (
  id             UUID PRIMARY KEY,
  order_id       UUID NOT NULL REFERENCES orders(id),
  job_type       TEXT NOT NULL CHECK (job_type IN ('ORDER_BILL','REPRINT')),
  payload_escpos TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('PENDING','CLAIMED','PRINTED','FAILED','STALE_SKIPPED')),
  attempts       SMALLINT NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  printed_at     TIMESTAMPTZ
);
CREATE UNIQUE INDEX uq_print_order_bill ON print_jobs (order_id) WHERE job_type = 'ORDER_BILL';

CREATE TABLE notification_outbox (
  id                 UUID PRIMARY KEY,
  dedup_key          TEXT UNIQUE NOT NULL,
  order_id           UUID NULL REFERENCES orders(id),
  assignment_id      UUID NULL REFERENCES delivery_assignments(id),
  recipient_phone    TEXT NOT NULL,
  template_name      TEXT NOT NULL,
  template_vars_json JSONB NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('PENDING','SENT_ACCEPTED','DELIVERED','FAILED_RETRYABLE','FAILED_TERMINAL')),
  meta_message_id    TEXT UNIQUE,
  attempts           SMALLINT NOT NULL DEFAULT 0,
  next_retry_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  error_code         TEXT,
  error_detail       TEXT,
  delivered_at       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_keys (
  key           TEXT PRIMARY KEY,
  actor_id      TEXT NOT NULL,
  request_hash  TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('IN_PROGRESS','COMPLETED')),
  response_code INTEGER,
  response_json JSONB,
  expires_at    TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE webhook_events (
  provider    TEXT NOT NULL CHECK (provider IN ('CASHFREE','META_WA')),
  event_id    TEXT NOT NULL,
  event_type  TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id)
);

CREATE TABLE daily_order_stats (
  stat_date_ist         DATE PRIMARY KEY,
  delivered_count       INTEGER NOT NULL DEFAULT 0,
  gross_prepaid_paise   BIGINT NOT NULL DEFAULT 0,
  gross_cod_cash_paise  BIGINT NOT NULL DEFAULT 0,
  gross_cod_upi_paise   BIGINT NOT NULL DEFAULT 0,
  est_pg_fee_paise      BIGINT NOT NULL DEFAULT 0,
  refund_confirmed_paise BIGINT NOT NULL DEFAULT 0,
  cash_handover_pending BIGINT NOT NULL DEFAULT 0
);

```

### 7.2 Core REST, Webhook, SSE & WSS API Contracts

| Endpoint | Method | Auth / Headers | Request / Response Contract | 
| ----- | ----- | ----- | ----- | 
| `/api/store/availability` | `GET` | Public | Returns `{ state, checkout_allowed, next_open_ist, active_override? }` | 
| `/api/checkout/sessions` | `POST` | Public | Creates `MENU` session (`checkout_sessions.id`, `menu_version`) | 
| `/api/checkout/sessions/:sid/prepaid` | `POST` | Public + `Idempotency-Key` | Validates store `OPEN`/`FORCE_OPEN` + stock; sets `ngr_order_sess` cookie; returns `201 { attempt_id, gateway_order_id, payment_session_id }` or `409` | 
| `/api/checkout/sessions/:sid/cod` | `POST` | Public + `Idempotency-Key` + `ngr_cust_sess` OR Cloudflare Turnstile | Places verified COD order, returns `202 { status: 'COD_OTP_PENDING' }`, or returns clean UPI-only prompt if `delivered_orders_count == 0` without sending WA (`RT-07`) | 
| `/api/orders/:id/public-status?t=...` | `GET` | 256-bit CSPRNG `status_token` (`base64url`) | Zero-PII, **zero-PIN** status JSON for `/order/:id` (`RT-19`), including explicit `public_stage` projection (`ORDER_RECEIVED` for `ORDER_PLACED`/`EXCEPTION_REVIEW`/`KOT_PREPARING` when `kitchen_mode_snapshot = 'PRINTER_KOT'`; granular stages when `'KDS'`, Decision `2B`) | 
| `/api/orders/:id/pin` | `GET` | `ngr_order_sess` OR `ngr_cust_sess` | Strictly verifies `checkout_session_id` match or `orders.customer_phone_e164 == ngr_cust_sess.phone_e164`; returns `200 { delivery_pin }` or `403` | 
| `/api/orders/:id/transition` | `POST` | Staff JWT + `Idempotency-Key` | Body `{ event, expected_version, reason?, verbal_kitchen_stop_confirmed?, rider_id?, custody_confirmed?, failure_fault_class?, override_reason? }` → `200` or `409 Conflict` |
| `/api/orders/:id/reprint` | `POST` | `COUNTER` / `ADMIN` JWT + `Idempotency-Key` | Body `{ job_type: 'REPRINT' \| 'KOT_REPRINT' \| 'KOT_CANCEL_SLIP', target_printer_role?: 'COUNTER_BILL' \| 'KITCHEN_KOT' }` → enqueues print job (supports `E26` Counter-printer fallback if `KITCHEN_KOT` fails) | 
| `/api/assignments/:aid/doorstep-qr` | `POST` | `DELIVERY_BOY` JWT + `Idempotency-Key` | Creates `DOORSTEP_COD_UPI` Cashfree attempt; returns `{ attempt_id, payment_link_url, qr_payload }` | 
| `/api/assignments/:aid/switch-cash` | `POST` | `DELIVERY_BOY` JWT + `Idempotency-Key` | Terminates open Cashfree QR (`PATCH /pg/orders/{id}`), settles fixed cash, unlocks `AWAITING_OTP` |
| `/api/assignments/:aid/complete-offline-handover` | `POST` | `DELIVERY_BOY` JWT + `Idempotency-Key` | Atomic basement COD+OTP completion (`expected_assignment_version`); commits cash + returns `422 INVALID_OTP_CASH_RECORDED` if OTP invalid (`RT-04`) | 
| `/api/payments/:attemptId/poll-cashfree` | `POST` | Staff / Customer cookie | Live `GET /pg/orders/{gateway_order_id}` sync for zero-4G / delayed-webhook recovery | 
| `/api/refunds/:rid/execute` | `POST` | `COUNTER` / `ADMIN` JWT + `Idempotency-Key` | Body `{ refund_speed: 'STANDARD' \| 'INSTANT' }` (`INSTANT` strictly `ADMIN` JWT only, `RT-14`) → calls Cashfree `POST /pg/orders/{id}/refunds` | 
| `/api/admin/store/schedules` & `/overrides` | `PUT` / `POST` | `ADMIN` (or `COUNTER` for manual override) | Manages weekly shifts, date overrides, and auto-expiring manual overrides | 
| `/api/webhooks/cashfree` | `POST` | Raw-body HMAC-SHA256 | Handles `PAYMENT_SUCCESS_WEBHOOK`, `PAYMENT_FAILED_WEBHOOK`, `PAYMENT_USER_DROPPED_WEBHOOK`, `REFUND_STATUS_WEBHOOK`, `AUTO_REFUND_STATUS_WEBHOOK` | 
| `/api/webhooks/whatsapp` | `GET` / `POST` | `hub.verify_token` / `X-Hub-Signature-256` | Tracks `delivered` / `failed` (`131042` triggers `WA_BILLING_BLOCKED` banner) | 
| `/api/sse/stream` | `GET` | Staff JWT + `Last-Event-ID` | HTTP/2 SSE stream (`ORDER_EVENT`, `MENU_UPDATED`, `STORE_STATUS_UPDATED`, `WA_BILLING_BLOCKED`, `PRINTER_HEALTH`, `KOT_PRINT_ALERT`, `HEARTBEAT`) | 
| `/api/wss/print-agent` | `WSS` | Machine API Token | Pushes dual-printer `PRINT_JOB` (`printerRole`, `jobType`) & `OVERLAY_SYNC` (`kotPrintAlertCount`, `severity`, `chime`); receives `HEARTBEAT` (`printers` map + WASAPI audio), `PRINT_ACK` (`printerRole`), `PRINT_FAIL` (`printerRole`) | 

## 8. Adversarial Verification Proof Matrix (Scenarios A–F + E1–E26 Coverage)

### 8.1 Six Stress-Scenario Proofs

| Scenario | Exact Sub-Machine Trace | Verdict | 
| ----- | ----- | ----- | 
| **A. Midnight Split-Shift + In-Flight UPI** | `22:58` `#8=OPEN` → `#1=AWAITING_PAYMENT` → `#2=PENDING (expires 23:20)`. `23:00` `#8=CLOSED_SCHEDULED`. `23:02` CF webhook → `#2=CAPTURED` + `#3=EXCEPTION_REVIEW(['STORE_CLOSED'])` + Counter/Admin alert. `23:09` CF retry → `webhook_events` PK dedup → `200 OK` no-op. | **PASS** | 
| **B. Doorstep QR → Cash Switchback → Late QR Capture** | `#4=AWAITING_COD_SETTLEMENT`, `#5=UPI_QR_PENDING`, `#2=PENDING`. Boy `SWITCH_QR_TO_CASH` → `PATCH /pg/orders/{id}` returns `TERMINATION_REQUESTED` (`#2=TERMINATION_PENDING`) → `#5=CASH_COLLECTED` → `#4=AWAITING_OTP → COMPLETED` → `#3=DELIVERED`. `t+3m` CF captures QR → `#2=LATE_CAPTURED` → `#6=REFUND_DUE → REFUND_INITIATED` (auto API) + `#7` sends WA #2 duplicate-refund notice. | **PASS** | 
| **C. 5 Wrong OTPs + WA `131042` + Closed Instagram WebView** | `#7` receives Meta `131042` → `FAILED_TERMINAL` + `WA_BILLING_BLOCKED` red banner + optional SMS fallback. Boy hits 5 wrong tries → `#4=OTP_LOCKED`. Counter calls customer by voice and executes `COUNTER_MANUAL_OVERRIDE` (`reason=WA_OUTAGE_VOICE_VERIFIED`, `voice_verified=true`) → `#4=COMPLETED_OVERRIDE`, `#3=DELIVERED`. | **PASS** | 
| **D. Counter Cancel vs. KDS Accept Race + 10s Wi-Fi Drop** | `t=0.0s` KDS wins CAS (`KOT_SENT→KOT_ACCEPTED`, `v=3`). `t=0.1s` Counter receives `409 (v=3)`, confirms Post-Accept Cancel (`v=4` → `CANCELLED_BY_COUNTER`) + `#6=REFUND_DUE` + WA #2. ST-A18 reconnects SSE after 10s via `Last-Event-ID`, replays `v=4`, pins flashing red `CANCELLED — STOP COOKING [ACK]` + buzzer. | **PASS** | 
| **E. Rider Reassignment Custody Split-Brain** | Rider A offline in basement (`#4-1=ASSIGNED`). Counter passes mandatory Custody Gate (`custody_confirmed=true`, COD unsettled) → `#4-1=REVOKED`, `#4-2=ASSIGNED` (new PIN + WA #3). If Rider A already collected cash offline and later submits → `409 ASSIGNMENT_REVOKED` + 1-tap `Report Cash Taken` logs `cash_handover_ledger(DISPUTED)`. If COD was already settled before reassign, Counter gets `409` and Admin runs `ADMIN_DISPUTE_REASSIGN` (dispute ledger written ONLY for `CASH_COLLECTED`). | **PASS** | 
| **F. Lightsail 2 GB Restart Mid-Rush (40 Live Orders)** | Container restarts in \~3s (`restart: always`). All 40 orders, `pg-boss` timers, and outbox rows survive in AWS RDS PostgreSQL 16 (Mumbai). In-process 32 MB LRU holds zero auth/OTP/heartbeat state. Clients reconnect SSE with jitter + `txid < snap_xmin` `Last-Event-ID` watermark; Print WSS drains `PENDING` bills `< 15m` old. | **PASS** | 

### 8.2 Legacy & Dual-Printer Edge-Case Coverage Map (E1–E26)

| Edge-Case ID | Scenario | Exact v2.1.0 Sub-Machine Resolution |
|---|---|---|
| **E1** | Counter ignores queued order | `#3 ORDER_PLACED`: Prepaid escalates indefinitely (3m amber, 5m red Win32 overlay + Admin alert, **never auto-rejects**, D-10); COD auto-rejects at 10m (`COD_QUEUE_TIMEOUT`). |
| **E2** | Two Counter devices open same order | Law #1: `expected_version` CAS (`409 Conflict` + SSE refresh). |
| **E3** | Kitchen stalls at `KOT_SENT` / `KOT_PREPARING` | `#3`: In `KDS` mode, 5m unaccepted timer routes `KOT_SENT → KOT_REJECT_REQUESTED` + 25m prep timer alerts Counter. In `PRINTER_KOT` mode, 5m unaccepted-KDS timer is bypassed (order enters `KOT_PREPARING` immediately on `COUNTER_ACCEPT`) while the 25m slow-prep Counter alert remains active. |
| **E4** | Stop order post-acceptance | `#3 COUNTER_CANCEL_OVERRIDE` (`KOT_SENT`..`KOT_PACKED → CANCELLED_BY_COUNTER`): in `PRINTER_KOT`, requires `verbal_kitchen_stop_confirmed: true` (`cancel_verbal_confirmed_at = now()`) + `E25` (`STALE_SKIPPED` if unprinted or `KOT_CANCEL_SLIP` with `ESC B` buzzer if claimed/printed); in `KDS`, pins ST-A18 red `[ACK]` card; both enqueue `#6 REFUND_DUE` (if Prepaid) + WA #2. |
| **E5** | Assigned rider cannot deliver | `#4 COUNTER_REASSIGN_RIDER` (Custody Gate + unsettled COD guard + open QR termination) or `ADMIN_DISPUTE_REASSIGN` (dispute ledger only when `CASH_COLLECTED`). |
| **E6** | Rider holds multiple orders | Independent `#4`/`#5` rows per order + `display_code` & `area_tag` on color-coded cards & bills + soft Counter warning `> 3` active orders. |
| **E7** | Delivery OTP fails / 5 wrong attempts / WA `131042` | `#4 SUBMIT_OTP_INVALID` locks at 5th wrong try (`OTP_LOCKED`, non-terminal); `#7` flags `WA_BILLING_BLOCKED` on `131042`; Counter executes `COUNTER_RESEND_OTP` or voice-verified `COUNTER_MANUAL_OVERRIDE`. |
| **E8** | OTP-issue loop (`CONTACT_COUNTER` orphan) | `#4 OTP_LOCKED` is strictly non-terminal and loops cleanly back to `AWAITING_OTP` via `COUNTER_RESEND_OTP` (or exits via `COUNTER_MANUAL_OVERRIDE` / `FAILURE_REQUESTED`). |
| **E9** | COD cash amount mismatch | `#5 CONFIRM_FIXED_CASH`: amount strictly locked to immutable `expected_paise` (no rider free-text edits) + `cash_handover_ledger` shift acknowledgement. |
| **E10** | Doorstep COD-to-UPI stuck or customer switches to cash | `#5 SWITCH_QR_TO_CASH` calls Cashfree Terminate Order (`PATCH /pg/orders/{id}`), unlocks cash handover; any late QR capture auto-refunds in `#2`/`#6`. |
| **E11** | Phone-number spoofing to unlock COD | `#1` + D-04: First-time users (`delivered_orders_count == 0`) are Prepaid-only; returning COD requires `HttpOnly` `ngr_cust_sess` cookie or `COD_OTP_PENDING` (`returning_cod_otp`). |
| **E12** | Abandoned `PENDING` payment or double submit | `#2`: `10m` CF expiry + `10m` TTL → `22m` internal expiry (`ATTEMPT_EXPIRY_TIMER`); Law #2 lock-first `idempotency_keys` + `uq_one_captured_checkout` prevent double orders. |
| **E13** | Menu price or delivery boundary changed mid-checkout | `#1` validates `menu_version` and `zone_id` before `AWAITING_PAYMENT`/`LOCKED` (`409 PRICE_OR_ZONE_CHANGED` forces cart refresh); totals frozen in `items_snapshot_json`. |
| **E14** | Invisible outside-app refunds | `#6 refund_ledger` + 1-click Cashfree Create Refund API (`POST /pg/orders/{id}/refunds`) + `REFUND_STATUS_WEBHOOK` (`REFUND_CONFIRMED` + RRN). |
| **E15** | Kitchen cancels after customer expects food | `#3`: Pre-accept routes through `KOT_REJECT_REQUESTED` (Counter verifies); post-accept uses non-terminal `FLAG_KITCHEN_EMERGENCY` → Counter `COUNTER_CANCEL_OVERRIDE` + WA #2. |
| **E16** | Customer anxious after GPay / browser close | D-01: Immediate **WA #1a/#1b** on `ORDER_PLACED` + persistent `/order/:id?t=` tracker + `HttpOnly` `ngr_order_sess` cookie for authenticated PIN view. |
| **E17** | Post-delivery rating collection | D-01: **WA #4** (`order_delivered_feedback`, neutral Utility wording) + `/order/:id` rating widget (`orders.rating_score`, `orders.rating_note`). |
| **E18** | Dedicated Counter LAN printer (`COUNTER_BILL`) fails on dispatch | `#7 print_jobs`: non-blocking outbox (`uq_print_order_bill`) + isolated Go goroutine worker (`counterBillCh`); `DISPATCHED` + WA #3 succeed immediately; 1-tap Counter `Reprint` button once paper/cover fixed. |
| **E19** | Counter WhatsApp offline fallback action path | `#7 counter_offline_alert` (when ST-13 heartbeat expires `> 45s`) includes direct deep link to `https://order.nagarajurestaurant.in/counter`. |
| **E20** | QR scanned outside operating hours | `#8 StoreAvailability`: Read-only `MENU` browsing with next-shift banner; checkout mutations strictly require `OPEN` / `FORCE_OPEN`. |
| **E21** | Late Cashfree webhook after checkout expiry or COD switch | `#2 LATE_PAYMENT_SUCCESS_WEBHOOK`: transitions to `LATE_CAPTURED` (never creates 2nd Order), atomically inserts `#6 refund_ledger(REFUND_DUE)` → auto Cashfree Refund API + WA #2. |
| **E22** | Doorstep UPI payment refused or fails at door *(plus **E22b** Unprinted KOT 90s Critical SLA)* | `#5` + `#4 RIDER_REQUEST_FAILURE` → Counter phone verification + food-return check → `#3 COUNTER_CONFIRM_DELIVERY_FAILED` → `#5 VOIDED_ON_FAILURE` (terminates open Cashfree QR). **`E22b`:** `sla-timers` sweeps every `15s` via `idx_print_jobs_kot_sla` for `KOT_SLIP`/`KOT_CANCEL_SLIP` in `('PENDING','CLAIMED','FAILED')` older than `90s` (`alerted_at IS NULL`) → sets `alerted_at = now()`, broadcasts flashing RED `KOT_PRINT_ALERT` SSE banner on `/counter`, and triggers ST-13 Win32 `OVERLAY_SYNC(kotPrintAlertCount, severity='RED', chime=true)` + loud WASAPI alarm. |
| **E23** | Power cut reboots ST-13, dual LAN printers, or ST-A18 mid-rush *(plus **E23b** Stale KOT / Cancel Reconnect Guard)* | Counter 1kVA UPS + Kitchen 600VA UPS hold `20–30m`; ST-13 Autologon cold-boots Go Print Agent + `/counter` in `<45s` (Phase-2 ST-A18 auto-boots `/kot` + `Last-Event-ID` SSE replay). **`E23b`:** On WSS reconnect, `ORDER_BILL` and `KOT_SLIP` jobs older than `15m` flip to `STALE_SKIPPED` (preventing duplicate ghost kitchen cooking) with 1-tap `Reprint`; **`KOT_CANCEL_SLIP` within `30m` STILL prints** if the order was cancelled while `KITCHEN_KOT` was offline. |
| **E24** | Item toggled off while customer is mid-UPI | `#2 PAYMENT_SUCCESS_WEBHOOK` re-checks live item availability; if any item is unavailable, routes atomically to `#3 EXCEPTION_REVIEW` with `exception_reasons = ['STOCK_CONFLICT']` for explicit Counter/Admin Accept vs. Reject+Refund. |
| **E25** | Cancel-Before-KOT-Print Race (`PRINTER_KOT` ghost print prevention) | Inside `#3 COUNTER_CANCEL_OVERRIDE` (`kitchen_mode_snapshot = 'PRINTER_KOT'`), server locks and inspects the order's `KOT_SLIP` row in `print_jobs`: if still `PENDING` or `FAILED` (never reached kitchen printer), atomically marks it `STALE_SKIPPED` and suppresses `KOT_CANCEL_SLIP`; if already `CLAIMED` or `PRINTED`, atomically enqueues `print_jobs(printer_role='KITCHEN_KOT', job_type='KOT_CANCEL_SLIP')` firing the printer's internal `ESC B` buzzer + inverted `*** CANCELLED — STOP COOKING ***` slip. |
| **E26** | Kitchen Printer (`KITCHEN_KOT`) Hardware Death Mid-Rush → Counter Printer Fallback | `POST /api/orders/:id/reprint` accepts optional `target_printer_role` (`'COUNTER_BILL' \| 'KITCHEN_KOT'`). If `KITCHEN_KOT` (`192.168.1.201`) dies mid-rush, Counter sees `E22b` RED alert + `KITCHEN_KOT: OFFLINE`, taps 1-click `Print KOT on Counter` (`target_printer_role='COUNTER_BILL'`, printing `KOT_REPRINT` or `KOT_CANCEL_SLIP` on `192.168.1.200`), and walks the slip to the kitchen with zero downtime. |
