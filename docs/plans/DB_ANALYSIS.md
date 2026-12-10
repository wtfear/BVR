# Database Design Review — tables, relationships, transactions, security (pre-Slice 1)

**Status:** REVIEW COMPLETE, fixes DRAFTED and tested in a throwaway database. **Nothing applied to any
real database. Awaiting owner approval** (§9).
**Date:** 2026-12-10 · **Scope:** migrations 0001–0004 exactly as written in the frozen specs, plus
every flow in C1 SM1–SM8 / E1–E26 and C2 §5.2–5.4.

## 1. Verdict

The spec's schema is **sound at its core**. All four migrations apply cleanly on PostgreSQL 16, and
the protections the spec relies on most all hold under test:
- one order per checkout session;
- one active rider per order;
- order history the app cannot edit or delete;
- no table creation by the app.

But testing found **9 places where the database accepts data the business rules forbid**. Reading
the flows found **3 security/privacy issues and 1 race** that need app-level or spec-level fixes.
Every database gap is closed by one additive draft migration (`0006`). That draft was tested: all
bad writes are rejected, and all legitimate flows still commit.

## 2. Method and evidence

| Step | What was done | Result |
|---|---|---|
| Extract | 0001 = C1:L606–957 · 0002 = C2:L314–392 · 0003 = PRD:L401–511 · 0004 = C2:L399–456 (content between the code fences) | 600 lines; byte-identical inside the container (md5) |
| Apply | Throwaway `postgres:16-alpine` (PG **16.16**) on `127.0.0.1:5434`, in-memory storage. Roles bootstrapped per OPS:L57–76 + README errata #1. Each migration run **as `app_migrator`**, one transaction per file. | 4/4 applied, 0 errors |
| Census | Live catalog queries | **30 tables · 30 explicit indexes · 35 foreign keys · 67 CHECKs · 16 UNIQUE** (matches RM:L9) |
| Privileges | `has_table_privilege` for every role × table | runtime: SELECT/INSERT on 30, UPDATE/DELETE on 29 (not `order_state_events`); backup: SELECT only; `pgboss` owned by runtime |
| Probe | 13 SQL probes as `app_runtime` ([02_gap_probes.sql](db-review/02_gap_probes.sql)) | **9 gaps confirmed**, 4 protections confirmed |
| Deadlock | Two concurrent sessions replaying the E25-cancel vs PRINT_ACK lock orders | naive order → **`40P01 deadlock detected`**; BD-07b order → both commit |
| Fix + retest | Draft [03_DRAFT_0006_integrity_hardening.sql](db-review/03_DRAFT_0006_integrity_hardening.sql) applied, then probes + [04_flow_tests.sql](db-review/04_flow_tests.sql) | 9/9 gaps blocked · 6 negative + 6 positive flow groups behave correctly · post-draft: 30 tables, 36 FKs, 82 CHECKs |

The container was removed afterwards. To reproduce the review, run the four files in `docs/plans/db-review/` in order.

## 3. The 30 tables by domain

Rank = lock rank (BD-07b). Runtime = what `app_runtime` may do **after** the proposed hardening
(S = select, I = insert, U = update, D = delete). PII = holds personal data.

| Domain | Table | Machine | Rank | Key relationships | PII | Retention | Runtime |
|---|---|---|---|---|---|---|---|
| **Staff & devices** | `staff_users` | auth | 7 | parent of 12 FKs | name, phone | life of employment | SIU |
| | `staff_refresh_tokens` | auth | — | → staff_users (CASCADE), self → replaced_by | — | 7 d | SIUD |
| | `device_api_tokens` | print agent | — | none | — | until revoked | SIU |
| **Customers** | `customers` | SM1/SM3 | 7 | parent of orders, sessions | name, phone, addresses | 3 y / erasure | SIU |
| | `customer_sessions` | auth | — | → customers (CASCADE) | phone | expiry | SIUD |
| | `cod_verification_otps` | SM1 | — | none (by phone) | phone | 24 h | SIUD |
| **Menu & zones** | `menu_categories` | admin | 7 | parent of items | — | soft-delete | SIU |
| | `menu_items` | admin | 7 | → categories | — | soft-delete | SIU |
| | `menu_item_variants` | admin | 7 | → items | — | soft-delete | SIU |
| | `delivery_zones` | SM1 | 7 | parent of checkout_sessions | — | — | SIU |
| **Store availability** | `store_schedules` | SM8 | 7 | none | — | — | SIU |
| | `store_date_overrides` | SM8 | 7 | → staff (updated_by) | — | — | SIU |
| | `store_manual_overrides` | SM8 | 7 | → staff (created_by) | — | audit | SIU |
| | `store_settings` | config | 7 | → staff | merchant legal | — | SIU |
| **Checkout** | `checkout_sessions` | SM1 | 1 | → zones; parent of orders, attempts, view sessions | phone, address | **none defined** (DB-08) | SIU |
| | `order_view_sessions` | SM1 | — | → checkout_sessions, → orders | — | 24 h | SIUD |
| | `display_code_sequences` | SM3 | 7 | none | — | — | SIU |
| **Orders** | `orders` | SM3 | 2 | → checkout_sessions (UNIQUE), → customers; parent of 9 FKs | name, phone, address | 3 y PII / 6 y GST | SIU |
| **Payments** | `payment_attempts` | SM2 | 3 | → checkout_sessions **or** → orders | — | 6 y | SIU |
| | `webhook_events` | SM2/SM7 | — | none | — | 30 d | SID |
| **Delivery** | `delivery_assignments` | SM4 | 4 | → orders, → staff (rider) | — (PIN hashed + encrypted) | 6 y | SIU |
| | `cod_settlements` | SM5 | 5 | → orders (PK), → payment_attempts | — | 6 y | SIU |
| | `cash_handover_ledger` | SM5 | 5b | → orders, → assignments, → riders, → shift settlements | — | 6 y | SIU |
| | `rider_shift_settlements` | SM5 | 5b | → staff ×2 | — | 6 y | SI (immutable) |
| **Refunds** | `refund_ledger` | SM6 | 6 | → payment_attempts (1 per attempt), → orders | — | 6 y | SIU |
| **Audit & outbox** | `order_state_events` | all | 9 | → orders | **must stay none** | 6 y | SI (append-only) |
| | `print_jobs` | SM7 | 2b | → orders | bill payload has name/phone/address | **none defined** (DB-08) | SIU |
| | `notification_outbox` | SM7 | 8 | → orders, → assignments | phone, **template vars incl. PIN/OTP** (DB-04) | **none defined** (DB-08) | SIU |
| | `idempotency_keys` | gateway | 0 | none | — | 24 h | SIUD |
| | `daily_order_stats` | reports | — | none | — | 6 y | SIU |

## 4. Relationship map (35 foreign keys)

```mermaid
flowchart LR
  zones[delivery_zones] --> cs[checkout_sessions]
  cs -->|UNIQUE: 1 order per session| ord[orders]
  cust[customers] --> ord
  cust -->|CASCADE| csess[customer_sessions]
  cs --> pa[payment_attempts]
  ord --> pa
  cs --> ovs[order_view_sessions]
  ord --> ovs
  ord -->|partial UNIQUE: 1 active| da[delivery_assignments]
  ord -->|PK: 1 per order| cod[cod_settlements]
  pa --> cod
  ord --> chl[cash_handover_ledger]
  da --> chl
  rss[rider_shift_settlements] --> chl
  pa -->|UNIQUE: 1 per attempt| rl[refund_ledger]
  ord --> rl
  ord --> ev[order_state_events]
  ord --> pj[print_jobs]
  ord --> nob[notification_outbox]
  da --> nob
  cat[menu_categories] --> mi[menu_items] --> mv[menu_item_variants]
  staff[staff_users] -. 12 FKs: riders, actors, approvers .-> da
  staff -->|CASCADE| srt[staff_refresh_tokens]
```

- **Delete behaviour.** Only 2 of the 35 FKs cascade (`customer_sessions`, `staff_refresh_tokens`).
  Every other FK blocks deletion. This is correct: orders, payments and ledgers are never deleted;
  customers are anonymized (NFR §5.1), not deleted; staff are deactivated (`is_active`).
- **Menu items are not FK-linked to orders.** Orders freeze `items_snapshot_json` (Invariant 4), so
  archiving a menu item can never break history.
- **Payment attempts belong to exactly one parent**, decided by `purpose`. The database did not
  enforce that (DB-01).

## 5. Flow → transaction map (lock order, BD-07b)

**Rules applied to every flow:**
- Locks are taken in ascending rank only.
- An INSERT of a brand-new row (fresh UUIDv7) takes no contested lock, so it may happen at any point.
- An endpoint addressed by a child row (assignment, attempt, print job) does an **unlocked
  pre-lookup** of its parent `order_id`, then locks the parent first.

| Flow (C1) | Txn | Locks / writes in order | Tested |
|---|---|---|---|
| Prepaid checkout `SELECT_PREPAID` | Class B | T1: idem(0) → **session(1) FOR UPDATE** (DB-11) → INSERT attempt · Cashfree · T2: session(1) → attempt(3) → idem(0 update) | F4 |
| Prepaid capture webhook | single | pre-lookup attempt → session(1) → INSERT order → attempt(3) → customers(7) + display_code(7) → INSERT outbox, events (9) | F4 |
| Late capture (E21) | single | pre-lookup → session(1) → attempt(3) → INSERT refund(DUE) | design |
| COD verified checkout | Class A | idem(0) → session(1) → INSERT order → customers(7) + display_code(7) → outbox | design |
| Counter accept (PRINTER_KOT) | Class A | idem(0) → order(2) → INSERT print_job KOT_SLIP → events(9) | design |
| Counter cancel + E25 | Class A | idem(0) → order(2) → print_jobs(2b) skip/cancel-slip → INSERT refund(DUE) → outbox → events | F4, deadlock test |
| PRINT_ACK on KOT_SLIP | single | **order(2) → print_job(2b)** → stamp `kot_printed_at` | deadlock test |
| Dispatch | Class A | idem(0) → order(2) → INSERT assignment, cod_settlement, bill job, outbox | fixtures |
| Doorstep cash | Class A | pre-lookup → order(2) → assignment(4) → settlement(5) → INSERT ledger(5b) | F1 |
| Doorstep QR | Class B | idem(0) → order(2) → INSERT attempt · Cashfree · T2: attempt(3) → settlement(5) | design |
| Offline handover (RT-04) | single CAS | order(2) → assignment(4) → settlement(5) → INSERT ledger → customers(7) | F1+F3 |
| OTP valid → delivered | single | order(2) → assignment(4) → customers(7) → outbox → events | F3 |
| Reassign rider (E5) | Class A | order(2) → attempt(3) terminate → assignment(4) old→REVOKED, INSERT new → settlement(5) reset | design |
| Delivery failed | Class A | order(2) → attempt(3) → assignment(4) → settlement(5) → ledger(5b) per BD-02 → INSERT refund | design |
| Refund execute | Class B | idem(0) → refund(6) · Cashfree · refund(6) | F4 |
| Shift cash tally | single | settlements(5) asc → ledger(5b) asc → INSERT shift settlement | design |
| Manual override | Class A | overrides(7): clear all uncleared → INSERT new (BD-R41) | F5 |
| Sweeps (expiry, SLA, outbox) | per row | `FOR UPDATE SKIP LOCKED LIMIT 25`, one row per txn | design |
| DPDP erasure | single | customers(7) + orders(2)… **must lock orders(2) before customers(7)** | F6 |

## 6. What already holds (verified on live PG16)

| Protection | Evidence |
|---|---|
| One order per checkout session (Invariant 3) | P12: `orders_checkout_session_id_key` violation |
| One active rider assignment per order | P13: `uq_active_assignment_per_order` violation |
| Order history is append-only for the app (Invariant 1, RT-17a) | P10: UPDATE and DELETE denied; INSERT allowed |
| App cannot create schema objects | P11: `permission denied for schema public` |
| Backup role is read-only | 30 tables SELECT, 0 write |
| `pgboss` schema owned by runtime (errata #1) | catalog |
| `kitchen_mode` seed present (0004) | `{"mode":"PRINTER_KOT","kot_print_sla_sec":90,"kot_reprint_max_age_min":15}` |
| Lock-order fix BD-07b is necessary and sufficient for PRINT_ACK | deadlock reproduced, then eliminated |

## 7. Findings

Severity: **High** = money, security or privacy can go wrong · **Medium** = wrong state can be
recorded · **Low** = hardening / operability.

| ID | Sev | Finding | Evidence | Fix | Where |
|---|---|---|---|---|---|
| **DB-01** | High | A payment attempt can be saved without its parent key. NULL escapes `uq_one_inflight_*` and `uq_one_captured_*`, so two in-flight or two captured attempts become possible. | P1 | CHECK purpose ↔ parent key | 0006 H1 |
| **DB-02** | High | The same COD cash can be recorded twice as owed by the rider (e.g. an offline-handover replay). | P2 | one live (`PENDING_HANDOVER`/`ACKNOWLEDGED`) ledger row per order; `DISPUTED` rows may coexist | 0006 H2 |
| **DB-03** | High | A cash ledger row can name a different rider or order than its assignment. | P3, N1 | composite FK `(assignment_id, order_id, rider_id)` → assignment | 0006 H2 |
| **DB-04** | High | **Delivery PIN and COD OTP stored in plain text** in `notification_outbox.template_vars_json` (WA #3 `{{4}}` = handover code, C1:L575; `returning_cod_otp`). Readable by the backup role and present in nightly R2 dumps. This contradicts Invariant 12's intent. | C1:L575, NFR §5.2 | encrypt sensitive template vars with the same AES-256-GCM key as `otp_ciphertext`, and null them once the message reaches a terminal status | app (worker + gateway), **BD needed** |
| **DB-05** | High | The app role can DELETE from 29 tables, including orders, payments, refunds and cash ledgers. | P9 | runtime DELETE only on the 6 retention-purge tables; tally table immutable; default privileges changed for future tables | 0006 H8 |
| **DB-06** | Med | Tax reconciliation CHECK is skipped whenever `subtotal_paise = 0` (the default). | P4 | require `subtotal_paise > 0` | 0006 H3 |
| **DB-07** | Med | DELIVERED without `delivered_at`, DELIVERY_FAILED without fault class, ratings on undelivered orders, and PRINTER_KOT cancels without verbal confirmation are all accepted. | P5, N2, N4 | 4 state ↔ column CHECKs | 0006 H3 |
| **DB-08** | Med | **DPDP erasure is incomplete.** NFR §5.1 scrubs `customers` + `orders`, but copies of phone/address also live in `checkout_sessions`, `notification_outbox` and `print_jobs.payload_escpos` (the bill), with no retention rule for any of them. | NFR §5.1–5.2 vs §3 | extend anonymize to those 3 tables; nightly purge of PII in abandoned sessions (30 d) and of sent outbox/print payloads (30 d) | app + **BD needed** |
| **DB-09** | Med | Two opposite manual overrides can be active at once, and an override can last 30 days (spec: ≤ 12 h). | P7, N3 | 12 h window CHECK; at most one uncleared override (creation clears all prior, BD-R41) | 0006 H5 |
| **DB-10** | Med | A refund can be closed "manually" with no Cashfree evidence; confirmed/initiated timestamps are optional. | P8 | 3 evidence CHECKs. Refund ≤ captured amount is cross-table: checked in the gateway + test. | 0006 H6 + app |
| **DB-11** | Med | **Race:** the session-expiry sweep only treats `PENDING` attempts as active, and Class B Txn 1 does not lock the session. A session can be ABANDONED while its first Cashfree order is being created; the customer then pays and gets an automatic refund instead of food. | C1 SM1 `SESSION_EXPIRED`, C2:L301–308 | Txn 1 takes `checkout_sessions FOR UPDATE` (rank 1); expiry treats `INITIATED` and `PENDING` as active | gateway; **guard change → P2** |
| DB-12 | Med | PRINT_ACK vs E25 cancel deadlock | reproduced | already fixed by BD-07b; regression test in Slice 1.13 | gateway |
| DB-13 | Low | OTP attempts/resends unbounded in the DB (spec: 5 / 3 / 3) | P6 | bound CHECKs | 0006 H4 |
| DB-14 | Low | 0002's REVOKE is silently skipped if `app_runtime` doesn't exist yet | 0002 L74–79 | runner refuses to start unless the 3 roles exist; census asserts the REVOKE | runner (1.4) + census |
| DB-15 | Low | 0002 adds `otp_ciphertext NOT NULL` with no default, so it only works on an empty table | 0002 L9–10 | runner applies 0001+ only to a fresh database; never on legacy data | runner |
| DB-16 | Low | Every cluster role can CONNECT to the database and create TEMP objects (PUBLIC default) | catalog | `REVOKE CONNECT, TEMP ON DATABASE … FROM PUBLIC`; grant CONNECT to the 3 roles | `init-db.sql` + prod BD |
| DB-17 | Low | 22 FK columns have no index; 5 sit on real lookup paths (customer history, refunds by order, cash by order, outbox by order, view session by checkout) | FK map | 5 indexes; the other 17 point at tiny, never-deleted parents | 0006 H7 |
| DB-18 | Info | `orders.status_token` is a bearer token stored in plain text (zero-PII route) | 0001 L152 | store its SHA-256 in the same column | app |
| DB-19 | Info | `idx_customers_phone` duplicates the UNIQUE index | 0001 L28 | leave (frozen, harmless) | — |
| DB-20 | Info | `menu_categories.name` is UNIQUE including archived rows | 0001 L55 | menu import un-archives instead of re-creating | import (1.12) |
| DB-21 | Info | Overlapping weekly shifts are not DB-enforced | 0001 L85–101 | validate in `SET_WEEKLY_SCHEDULE` + tests (an exclusion constraint is not worth the midnight complexity) | app |
| DB-22 | Info | Cross-table rules the DB cannot express: settlement only for COD orders; assigned rider has role DELIVERY_BOY; ledger amount = `expected_paise`; refund ≤ captured | — | gateway guards + one test each | fsm (1.9–1.10) |

## 8. Draft migration 0006 — tested, not approved

[03_DRAFT_0006_integrity_hardening.sql](db-review/03_DRAFT_0006_integrity_hardening.sql) is
additive only: no frozen file changes, no column type changes, no data rewrite. It is kept separate
from BD-06's `0005` (import keys + settings seeds) so each can be reviewed and approved on its own.

| Part | Adds | Closes |
|---|---|---|
| H1 | 1 CHECK | DB-01 |
| H2 | 1 partial UNIQUE, 1 UNIQUE (on assignments), 1 composite FK, 1 CHECK | DB-02, DB-03 |
| H3 | 5 CHECKs | DB-06, DB-07 |
| H4 | 4 CHECKs | DB-13 |
| H5 | 1 CHECK, 1 partial UNIQUE | DB-09 |
| H6 | 3 CHECKs | DB-10 |
| H7 | 5 indexes | DB-17 |
| H8 | REVOKE DELETE (all) + GRANT DELETE (6); REVOKE UPDATE (2); default privileges | DB-05 |

**Test result on PG16.16:**
- Negative: P1–P9 and N1–N6 are all rejected.
- Positive, all commit:
  - F1–F3: cash collection → handover ack → dispute row coexisting → 4 wrong OTPs → resend → valid OTP → delivered → rated.
  - F4: prepaid fail → retry → capture → PRINTER_KOT cancel with verbal confirmation → refund DUE → INITIATED → CONFIRMED.
  - F5: override replace within 12 h.
  - F6: all retention purges and DPDP anonymize.
- Tables created later by `app_migrator` give runtime S/I/U but **no D**.

## 9. Decisions requested (Rule 9: schema, contract and security changes)

| # | Decision | Recommendation |
|---|---|---|
| D-A | Adopt migration **0006 integrity hardening** (H1–H8) alongside BD-06's 0005 | **Yes.** All tested; closes DB-01…DB-03, DB-05…DB-07, DB-09, DB-10, DB-13, DB-17 |
| D-B | **DB-04:** encrypt PIN/OTP template vars at rest and null them after the terminal send | **Yes.** Becomes a BD entry + gateway/worker tests in Slice 1.10/2 |
| D-C | **DB-08:** extend DPDP anonymize and add 30-day PII purges for `checkout_sessions`, `notification_outbox` and `print_jobs` payloads | **Yes.** BD entry; implement with the anonymize route (Slice 2) |
| D-D | **DB-11:** Class B Txn 1 locks the session; expiry treats `INITIATED` as active | **Yes.** Encoded at P2 with a race test |
| D-E | **DB-16:** revoke database CONNECT/TEMP from PUBLIC (dev bootstrap now, prod bootstrap via BD) | **Yes** |
| D-F | **DB-18:** store `status_token` hashed | **Yes** (no DDL) |

**Decision status (2026-12-10):** D-B → **BD-24**, D-C → **BD-25**, D-D → **BD-26** (refined: conditional UPDATE + 27 min), D-E → **BD-27** (refined: no TEMP for runtime) are **approved**. **D-A and D-F are still open.**

## 10. How the build proceeds after approval (your requested order)

1. **Freeze the design.** You approve §9. Each decision becomes a `BD-xx` entry; 0005 and 0006 are
   finalized and shown again at P1 before first use.
2. **Build and prove in test databases only.** Every `test:pg16` run creates a fresh `bvr_t_<uuid>`
   database, applies 0001→0006 as `app_migrator`, and runs:
   - census (counts, privileges, the FK map of §4 asserted edge by edge);
   - the probes as permanent negative tests;
   - the flows as positive tests;
   - the 50× race suite.

   The database is dropped afterwards.
3. **Apply to the dev database.** Only when step 2 is fully green does `pnpm db:migrate` touch
   `nagaraju_bvr` (dev, port 5433). It is then migrated twice (the second run must be a no-op),
   seeded twice (idempotent), and re-checked by the same census.
4. **Production** is provisioned in Slice 4 with the same files and the same census. Nothing here
   provisions or spends anything.
