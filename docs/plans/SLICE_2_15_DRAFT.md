# Slice 2.15 draft: maintenance worker, anonymize, retention (#76)

Status: **APPROVED by the owner on 2026-12-14** (all three decisions in §3 as recommended). Sources: SLICE_2_PLAN row 2.15; C2:L500 (`maintenance-sweep`), C2:L580 (nightly retention); NFR §5.1 item 4 and §5.2; API:L29, L224; BD-25, BD-45, BD-64. One commit: `feat(api): maintenance worker, anonymize, retention (#76) (Slice 2.15, BD-86)`.

No migration: `app_runtime` already has every DELETE and UPDATE this needs (checked on the dev DB: DELETE on `idempotency_keys`, `cod_verification_otps`, `order_view_sessions`, `staff_refresh_tokens`, `webhook_events`, `staff_auth_challenges`, `customer_sessions`; UPDATE on `customers`, `orders`, `checkout_sessions`, `notification_outbox`, `print_jobs`, `daily_order_stats`).

## 1. #76 `POST /api/admin/customers/:id/anonymize` (ADMIN, Class A, 10/m/user)

Body `{ reason }` (`menuText(200)`). Answer `200 { customer_id, anonymized_at, orders_scrubbed }`. One transaction, locks in BD-07b order:

1. `checkout_sessions` (rank 1) for that phone: `customer_phone_e164 = NULL`, `delivery_addr_json = NULL` (BD-25).
2. `orders` (rank 2) of the customer: `customer_name = 'DELETED_USER'`, `customer_phone_e164 = 'REDACTED'`, `delivery_address_json = '{"redacted":true}'`, `rating_note = NULL` (NFR §5.1 item 4). GST columns, `display_code`, `created_at`, `payment_mode` untouched.
3. `print_jobs` (rank 2b) of those orders in a final status: `payload_escpos = ''` (BD-25).
4. `customers` (rank 7): `name = 'DELETED_USER'`, `phone_e164 = 'anon_' || id`, `saved_addresses_json = '[]'`, `anonymized_at = now()`; revoke `customer_sessions`, delete `order_view_sessions` of those orders (NFR §5.1 item 4).
5. `notification_outbox` (rank 8) of those orders: `recipient_phone = 'REDACTED'`, `template_vars_json = '{}'` (BD-25).
6. Event last: aggregate `customer`, `ACTIVE|BLOCKED → ANONYMIZED`, reason screened as A-26 (BD-76 c), no PII in metadata.

Readings (mine, recorded as BD-86):
- **(a)** A customer with an order still open is refused with `409 INVALID_STATE_TRANSITION` and nothing changes: scrubbing the address of an order on its way would strand the rider. Erase after it ends.
- **(b)** Anonymizing twice: the second call is `409 INVALID_STATE_TRANSITION` (a new idempotency key), or the cached first answer (the same key).
- **(c)** `rating_note` is the customer's own words and often names them, so it goes too; the score and tags stay for the ratings report.
- **(d)** The test greps every PII column of every table for the old phone and name and expects 0 rows (BD-25 test rule).

## 2. `maintenance-sweep` worker (C2:L500)

Scheduled with pg-boss cron in IST, singleton `maint:{dateIst}`, one short transaction per batch (the purge deletes in batches of 1,000 so no statement nears the 120 s limit).

**03:00 IST purge** (C2:L580, NFR §5.2, BD-25, BD-64):

| What | Rule |
|---|---|
| `idempotency_keys` | `expires_at < now()` (and `COMPLETED`; an `IN_PROGRESS` key is left for its request) |
| `cod_verification_otps`, `order_view_sessions` | `expires_at < now() - 1 d` |
| `staff_refresh_tokens` | `created_at < now() - 7 d` and expired or revoked, newest first so no `replaced_by_id` points at a deleted row (BD-45 note, no `23503`) |
| `webhook_events` | `received_at < now() - 30 d` |
| `staff_auth_challenges` | consumed or expired more than 1 d ago (BD-64) |
| `customer_sessions` | expired or revoked more than 1 d ago |
| `checkout_sessions` `ABANDONED` | PII nulled after 30 d (BD-25) |
| `notification_outbox` final, `print_jobs` final | PII / payload scrubbed after 30 d (BD-25) |

**03:00 IST rollup:** `daily_order_stats` for yesterday (IST), recomputed and upserted (a rerun gives the same row), using the same sums as #73 so the two never disagree.

**02:00 IST digest** (RT-16): lingering `OTP_LOCKED`, `FAILURE_REQUESTED`, `REFUND_FAILED`.

## 3. Owner decisions (approved 2026-12-14)

1. **Digest delivery.** At 02:00 nobody is signed in, so an SSE alert reaches no one. Recommended: store it and show it in #77 health as `digest`.
2. **`est_pg_fee_paise`.** A money rule. Recommended: C1:L586–L588 by date: 0.351% until 31 Mar 2027, then 2.301%, on money taken through Cashfree, rounded half up per day.
3. **Three-year erasure** (NFR §5.2: customer data kept 3 years from the last order). Recommended: build it now in the 03:00 run (nothing qualifies before 2029), reusing #76's scrub.

## 4. Tests

`anonymize.pg16.test.ts`, `retention.pg16.test.ts` (each boundary on both sides; a rerun is a no-op; a crash halfway leaves no half-scrubbed customer), worker scheduling with the IST clock. Then a mutation check, a SECURITY_AUDIT_LOG entry and `pnpm verify:slice1`.
