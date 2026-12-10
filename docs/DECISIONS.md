# Decisions Log — `BD-xx` (living, append-only)

This file **amends** the frozen specs without editing them. On any conflict it ranks just below the
frozen authority chain in `CLAUDE.md`: check it **before** asking or guessing (CLAUDE.md Rule 8).

**Entry rules (CLAUDE.md Rule 7).** Every architectural, contract, schema, money/tax, lock-rank or
dependency decision gets an entry with: ID · date · status · decision · rationale + sources
(`C1:Lnnn`, `API:Lnnn`, …) · affected files · test IDs. Never renumber; supersede with a new entry.
Status values: `LOCKED` (owner-approved) · `APPLIED` (implemented + verified) · `OPEN` (needs owner
decision) · `PLANNED` (approved, not yet implemented).

**ID scheme.** `BD-01…BD-11` = the 11 owner decisions from the blueprint (B-01…B-11).
`BD-12+` = implementation decisions. `BD-Rnn` = precedence resolutions R-nn from blueprint §2.3.
`N-nn` = tracked non-blocking items. (The blueprint's informal "BD-14" for R-14 is **BD-R14**.)

Source of the blueprint: `reports/BVR master execution blueprint.md` (planning artefact, approved by
the owner 2026-12-10 with answers `1a`–`11a`). Citation keys: C1/C2 = the two canonical specs,
RM = README.md, PRD/NFR/UX/API/DX/OPS/LAUNCH = docs 01–07, ST = docs 08.

---

## A. Owner decisions (locked 2026-12-10, answers 1a–11a)

| ID | Status | Decision | Sources | Affects / tests |
|---|---|---|---|---|
| **BD-01** | APPLIED | The repo copies of C1 (1,025 lines, LF SHA-256 `25429d8c…`) and C2 (851 lines, `fc14ce55…`) **are** canonical. README's manifest rows for them are stale. `docs/MANIFEST.sha256` (11 frozen docs) is the new baseline. | RM:L21–22; blueprint B-01 | `docs/MANIFEST.sha256`, `tools/verify-docs.mjs`; `pnpm verify:docs`, `tools/test/docs-manifest.test.mjs` |
| **BD-02** | LOCKED | **COD money taken, then delivery fails.** Captured doorstep UPI → `refund_ledger(REFUND_DUE)`, fault-gated exactly like Prepaid. Collected cash → Counter must confirm "cash returned to customer"; otherwise write `cash_handover_ledger(DISPUTED)` for Admin. | C1:L295, L326–327, L382–383, L401, L59 | SM4/SM5/SM6 tables (Slice 1.9); review at P2 |
| **BD-03** | LOCKED | **Dead rider phone / Counter-initiated failure.** Allow `COUNTER_MANUAL_OVERRIDE` from `ASSIGNED` for Prepaid, and let the Counter raise `FAILURE_REQUESTED` on the rider's behalf; both require `voice_verified = true`. | C1:L295, L352–353 | SM4 table (Slice 1.9); P2 |
| **BD-04** | LOCKED | **Capture during `CLOSING_SOON`.** Owner wording: "clean `ORDER_PLACED` if the session passed the checkout gate before `CLOSING_SOON`". The **90-minute post-close auto-refund clock runs from the store's close time**, not order age. Exact guard encoding is shown for review at P2. | C1:L279, L282, L38, L509–521 | SM3 creation guard, RT-16 timer (Slice 1.9/2) |
| **BD-05** | LOCKED | `zones.free_delivery_above_paise = NULL` means **always charge the zone fee** (API reconciliation #5 wins over PRD's `?? 39900`). Seeded zones keep `39900`. | API:L33 vs PRD:L82 | `fsm/src/pure/pricing.ts` fixtures (Slice 1.8) |
| **BD-06** | LOCKED | Approve additive migration **`0005_bvr_import_keys_and_settings.sql`**: `slug`/`sku`/`sku_suffix`/`image_key` columns + partial unique indexes; `store_settings` seeds for `tax_config`, `pricing_defaults`, `merchant_legal` (`INSERT … ON CONFLICT DO NOTHING`, values from PRD:L33–65); optional integrity CHECKs (N-22). The concrete DDL is still shown at P1 before it is applied. | PRD:L177–260, L406–432; API:L33 | `packages/db/migrations/0005_*.sql` (Slice 1.3) |
| **BD-07a** | LOCKED | **SSE gapless sequencing.** Every event-writing transaction takes `pg_advisory_xact_lock(<bvr:event_seq>)` as its **last** lock (rank 9), immediately before inserting into `order_state_events`, so `event_seq` follows commit order. Keep the frozen `txid` column for diagnostics. New test **AT-01b** (interleaved xids). | C2:L463–474, L838; blueprint B-07(a) | `fsm/src/gateway.ts`, `db/src/replay.ts` (Slice 1.10–1.11) |
| **BD-07b** | LOCKED | **Extended lock ranks** (ascending only; within a rank, ascending PK): 0 `idempotency_keys` · 1 `checkout_sessions` · 2 `orders` · 2b `print_jobs` (UPDATE, parent `orders` already held) · 3 `payment_attempts` · 4 `delivery_assignments` · 5 `cod_settlements` · 5b `cash_handover_ledger` · 6 `refund_ledger` · 7 `customers`/`display_code_sequences`/`store_*`/`staff_users` · 8 `notification_outbox` (worker UPDATEs, SKIP LOCKED) · 9 advisory `bvr:event_seq` → `order_state_events` INSERT. | C2:L237–253; PRD:L353–360 | lock-rank helper + dev assertion (Slice 1.10); AT-09 race suite (1.13) |
| **BD-07c** | LOCKED | **E25 covers every KOT job.** On a PRINTER_KOT cancel, apply E25 to all `KOT_SLIP` **and** `KOT_REPRINT` jobs of the order (incl. E26 copies on `COUNTER_BILL`): skip every `PENDING`/`FAILED` job (→ `STALE_SKIPPED`); if any is `CLAIMED`/`PRINTED`, enqueue exactly one `KOT_CANCEL_SLIP`. | C1:L292, L1024; C2:L452 | SM3/SM7 (Slice 1.9); AT-14 (Slice 2/3) |
| **BD-07d** | LOCKED | Add the **45th error code `INVALID_STATE_TRANSITION`** (409), also used for kitchen-mode mismatches. | C1:L297; API:L84–127 (44 codes) | `contracts/src/errors.ts` (Slice 1.7) |
| **BD-08** | LOCKED | Approve an **additive API addendum recorded in this file** (frozen `04` is never edited): ~14 DTOs (`MenuResponse`, `CheckoutSummary`, `AddressInput`, `OrderDetailDTO`, `ReceiptDTO` two-shape, `RiderBagDTO`, `DailyLedgerRow`, `StoreShiftInput`, …), ~8 read endpoints (admin schedules/date-overrides/active-overrides/device-tokens GETs, full admin menu incl. archived, admin zones with GeoJSON, refunds list, customer lookup + block/unblock), the `/api/dev/*` appendix, and `turnstile_token` on `/details`. Each definition is appended here as **BD-08.x** when written. | API:L136–226; UX:L130–139; DX:L254 | `contracts/src/rest.ts` (Slice 1.7); `docs/ROUTE_MANIFEST.md` §B; P4 freeze |
| **BD-09** | LOCKED | Owner runs Docker Desktop (WSL2) before the Slice 1 gate and installs current stable Go before Slice 3. Preflight 2026-12-10: Docker daemon **reachable** (29.4.3 linux); Go **absent**. Update 2026-12-10: Go **installed** (go1.27.5 windows/amd64); `preflight.ps1 -Slice 3 -Strict` exit 0. | blueprint B-09 | `tools/preflight.ps1 -Slice N -Strict` |
| **BD-10** | LOCKED | Commit locally on slice branches (`chore/slice-0-workspace`, `feat/slice-1-domain`, …). Never commit to `main`. **Push / open a PR only on per-slice owner approval.** | DX:L247 | all slices |
| **BD-11** | LOCKED | No fixed 18 Dec 2026 launch date (the superseded CF doc's date is void). The T-14 launch-ops clock starts when the **Slice 2 exit gate** passes. | CF:L7 (archived), LAUNCH:L33–42 | launch ops |

## B. Implementation decisions (Slice 0)

| ID | Status | Decision | Rationale / evidence | Affects |
|---|---|---|---|---|
| **BD-12** | APPLIED | **TypeScript pinned `~6.0.3`**, not the npm `latest` 7.0.2. | `typescript-eslint@8.75.0` (latest) declares peer `typescript >=4.8.4 <6.1.0` (`npm view`, 2026-12-10). Revisit when typescript-eslint supports TS 7. | root `package.json` |
| **BD-13** | APPLIED | **pnpm 12 supply-chain policy kept at defaults, with no exclusions.** `@types/node@^24` resolved to `24.19.4` because `24.19.5` was inside the `minimumReleaseAge` window. Build-script approval in pnpm 12 is the **`allowBuilds`** setting (via `pnpm approve-builds`); the blueprint's `onlyBuiltDependencies` is the pnpm 9/10 name. **No build scripts are approved yet**; `argon2` approval comes with Slice 2 under Rule 9. | `pnpm help install` (`--allow-build … appended to allowBuilds`); `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` observed | `pnpm-workspace.yaml`, `pnpm-lock.yaml` |
| BD-14 | — | Reserved alias: the blueprint's "BD-14" means **BD-R14**. | — | — |
| **BD-15** | APPLIED | Tooling versions installed 2026-12-10 (lockfile is authoritative): eslint 10.16.0 · @eslint/js 10.0.1 · typescript-eslint 8.75.0 · dependency-cruiser 18.9.1 · vitest 5.1.2 · globals 17.15.0 · vite 8.4.2 · @vitejs/plugin-react 6.3.1 · react / react-dom 19.3.1 · @types/react 19.3.x. | `pnpm add` output; `pnpm peers check` clean | `pnpm-lock.yaml` |
| **BD-16** | APPLIED | **Import-DAG enforcement design.** One deny-list source (`tools/lib/dag-policy.mjs`) feeds ESLint `no-restricted-imports`. dependency-cruiser enforces `no-circular` plus forbidden cross-package paths with `tsPreCompilationDeps` (so type-only imports are caught). It has no `extensionAlias` option in v18, so it relies on its TS-aware resolution. `lint:dag:selftest` proves that 8 planted violations are detected, that the negative controls stay clean, and that real `@bvr/*` edges resolve. | blueprint 1.2; depcruise schema check | `eslint.config.mjs`, `.dependency-cruiser.cjs`, `tools/dag-*` |
| **BD-17** | APPLIED | **Workspace package convention.** `exports["."] = { types: ./src/index.ts, import: ./dist/index.js }`. `tsc -b tsconfig.build.json` builds the composite projects (contracts, db, fsm, api, mock-printer). `apps/web` is non-composite (`moduleResolution: Bundler`, `jsx: react-jsx`) and is typechecked with `--noEmit`. | C2:L172–223 | all `package.json` / `tsconfig.json` |
| **BD-18** | APPLIED | **Slice 0 scope follows the approved blueprint §3.** `docker-compose.dev.yml`, `infra/dev/init-roles.sql` (incl. README errata #1 `pgboss` schema + `app_backup` default privileges) and the `.env.example` files land in **Slice 1.1**, not Slice 0 (the pre-blueprint brief had listed them under Slice 0). | blueprint §3 Slice 0/1.1 | Slice 1.1 |
| **BD-19** | **OPEN** | **N-28 confirmed: React 19 alone exceeds the customer budget.** The empty React 19.3.1 + react-dom entry, built with Vite 8.4.2 in production mode, is **66.01 KiB gzip (101.6% of 65 KiB)** / 56.91 KiB brotli. It is over budget under either unit: 67,596 B at gzip-9 vs 65,000 B (KB) or 66,560 B (KiB); Vite's own reporter shows 68.47 kB. Spike variants (same entry): +react-router 95.63 KiB · +zod (full) 88.81 KiB · +zod/mini 71.04 KiB · terser minify 66.85 KiB (worse) · **Preact + preact/compat 6.66 KiB**. **Owner decision needed at P0, before Slice 3** (Rule 9: ADR-01 / major dependency). Options: (a) Preact + `preact/compat` for `apps/web` (ADR-01 amendment, keeps the React API); (b) restate the budget as brotli (Cloudflare serves br), which still busts once a router or validation is added; (c) split the customer portal into a separate lightweight entry. Whatever is chosen, customer code must never import zod at runtime (types only). | `pnpm build:web` + `pnpm measure:web` (2026-12-10); spike in session scratchpad | `apps/web` (Slice 3), ADR-01 |
| **BD-20** | PLANNED | **Dev Postgres port.** This workstation already has a native Windows `postgres` process listening on `5432` (preflight 2026-12-10). The `docker-compose.dev.yml` default stays `127.0.0.1:5432` per DX:L170–192, overridable via `BVR_PG_PORT`. Use `BVR_PG_PORT=5433` locally. | `tools/preflight.ps1` output | Slice 1.1 compose + `.env` |
| **BD-21** | APPLIED | **Operating model.** Root `CLAUDE.md` carries Operating Rules 1–9. The living docs are `docs/SESSION_STATE.md` (resume point), `docs/SECURITY_AUDIT_LOG.md` (red-team gate evidence), this file, `docs/RT_REGISTER.md` and `docs/ROUTE_MANIFEST.md`. `verify:docs` fails if any of them is missing. | owner directive 2026-12-10 | `CLAUDE.md`, `docs/*` |
| **BD-22** | APPLIED | Doc paths normalized with `git mv` only (pure renames, 0 content lines changed); README stays at the root. The two companion docs were archived per DX §3 after a non-normative extract (`docs/ops/COMPANION_EXTRACT_NONNORMATIVE.md`). | DX:L26–49; RM errata #3 | `tools/normalize-docs.ps1` |

| **BD-23** | **LOCKED** (2026-12-10: D-A→BD-35, D-B→BD-24, D-C→BD-25, D-D→BD-26, D-E→BD-27, D-F→BD-36) | **Database design review (pre-Slice 1).** The frozen 0001–0004 apply cleanly on PG16.16 (30 tables / 30 indexes / 35 FKs). 9 integrity gaps were proven by probe and closed by a tested **draft 0006**. 3 security/privacy issues (plaintext PIN/OTP in the outbox, incomplete DPDP erasure, PUBLIC database CONNECT) and 1 race (session expiry vs Class B Txn 1) are recorded. Owner decisions **D-A…D-F** are pending; each becomes its own BD entry once approved. | `docs/plans/DB_ANALYSIS.md`; `docs/plans/db-review/*.sql` | Slice 1.3b, 1.5, 1.9, 1.10 |
| **BD-24** | LOCKED | **Outbox secret protection (DB-04).** Secret WhatsApp template params never touch the DB in plain text. **Secret params:** `returning_cod_otp` param 1 (the OTP) and `out_for_delivery_dispatch` param `{{4}}` (handover PIN, also used by every `COUNTER_RESEND_OTP` resend; no separate `delivery_pin_resend` template exists).<br>**Writing:** each secret param is stored as `{"enc":"v1:<b64 iv‖ct‖tag>"}` inside `notification_outbox.template_vars_json`, encrypted AES-256-GCM with **`OTP_ENC_KEY`** (DX:L82; `OTP_ENC_KEY_PREV` for rotation, `v1:` = key id). Non-secret params stay readable. The key reaches `fsm` through a port, so `fsm` reads no env vars.<br>**Sending:** `waDispatch` decrypts **in memory only**, right before the Meta call (the SMS fallback too). It never logs the value.<br>**Scrubbing:** the same `UPDATE` that moves a row to `SENT_ACCEPTED` or `FAILED_TERMINAL` replaces each secret param with `"[REDACTED]"`. `FAILED_RETRYABLE` keeps the ciphertext, because a retry needs it. `DELIVERED` is reachable only from the already-scrubbed `SENT_ACCEPTED`. **Scheduling change from the owner's text:** the writer moves to Slice 1.10, because the FSM gateway inserts outbox rows in-txn from Slice 1; doing it later would mean Slice 1 writes plaintext and needs a refactor. Dispatch + scrub stay in Slice 2. | C1:L351, L575, L577; C2:L321, L578; DX:L82–83; Invariant 12 | `fsm` outbox writer (1.10); `apps/api` waDispatch (2) | `outbox-secrets.test.ts`: the stored row contains no 4/6-digit secret; decrypt round-trip; wrong key / tampered tag → throws. `wa-dispatch.test.ts`: scrub happens in the same UPDATE; retryable keeps ciphertext |
| **BD-25** | LOCKED | **DPDP erasure completeness (DB-08).** The owner confirmed the finding; the owner's message omitted item #2's text, so the DB_ANALYSIS D-C fix applies. `POST /api/admin/customers/:id/anonymize` also scrubs:<br>• `checkout_sessions.customer_phone_e164` / `delivery_addr_json` for that phone;<br>• `notification_outbox.recipient_phone` + `template_vars_json` for that customer's orders;<br>• `print_jobs.payload_escpos` (→ empty) for terminal jobs of those orders.<br>Nightly retention: PII nulled in `ABANDONED` checkout sessions after 30 d, and in terminal outbox rows / terminal print payloads after 30 d. GST totals are untouched. | NFR §5.1–5.2 | `apps/api` anonymize route + `maintenance` worker (Slice 2) | `anonymize.pg16.test.ts`: after erasure, a grep of every PII column for the old phone finds 0 rows; `retention.pg16.test.ts` |
| **BD-26** | LOCKED | **Checkout expiry vs first payment creation (DB-11). No new FSM state.**<br>(a) **Class B Txn 1 of `SELECT_PREPAID` / `RETRY_PREPAID`** starts with `UPDATE checkout_sessions SET expires_at = GREATEST(expires_at, now() + interval '27 minutes') WHERE id = $1 AND status = $expected AND expires_at > now()`. If rowcount ≠ 1 → `409 SESSION_EXPIRED`, and **Cashfree is never called**. The UPDATE takes the rank-1 row lock that serializes it against the sweep. A read-then-check would leave the race open.<br>(b) The **`SESSION_EXPIRED` guard / sweep** requires `NOT EXISTS (… pa.status IN ('INITIATED','PENDING'))` (C1 lists only PENDING). `TERMINATION_PENDING` still does not block, which preserves switchback.<br>**Refinement of the owner's 25 min:** 27 min = the attempt's 22 min internal expiry + 5 min, i.e. C1's own `GREATEST(expires_at, attempt.expires_at + 5m)` formula, so Txn 1 and Txn 2 agree. `version` is not bumped (no status change). | C1 Invariant 5, SM1 `SESSION_EXPIRED`; C2:L301–308 | SM1 table (1.9); Class B helper (1.10); sweep SQL (2) | `checkout-classb-expiry-race.pg16.test.ts`: (1) the sweep runs while a fake ExternalCall is blocked inside the HTTP window → session stays non-ABANDONED; (2) the sweep commits first → Txn 1 rejects and ExternalCall is called 0 times; (3) guard unit test: INITIATED blocks expiry, TERMINATION_PENDING does not |
| **BD-27** | LOCKED | **Database least privilege (DB-16).** Bootstrap (dev `infra/dev/init-db.sql` now; prod bootstrap in Slice 4, amending OPS:L57–76):<br>• `REVOKE ALL ON DATABASE nagaraju_bvr FROM PUBLIC`;<br>• `GRANT CONNECT ON DATABASE … TO app_migrator, app_runtime, app_backup`;<br>• `GRANT TEMP` **only to `app_migrator`** (the owner, implicit);<br>• `REVOKE ALL ON SCHEMA public FROM PUBLIC`; `USAGE` to runtime/backup; `ALL` to migrator.<br>**Refinement of the owner's text:** `app_runtime` gets **no TEMP**. Nothing in the planned stack is known to need temp tables, but this is unverified for pg-boss until Slice 2; if a test proves a need, grant it then with a BD. | OPS:L57–76; README errata #1 | `infra/dev/init-db.sql` (1.1); census (1.5); prod bootstrap (4) | `census.pg16.test.ts`: `has_database_privilege('public',db,'CONNECT')` = false; `has_schema_privilege('public','public','USAGE')` = false; a live login as a fresh no-grant role → `permission denied for database`; runtime TEMP = false |
| **BD-28** | LOCKED | **Customer identity: two layers.**<br>• **Browser = convenience only.** `localStorage`: cart draft + `en`/`te`. While typing, the details/address form lives in `sessionStorage`, which survives Jio reloads in the same tab. It is copied to `localStorage` **only after a successful `SUBMIT_DETAILS` with DPDP consent ticked**. Never stored: PIN, OTP, tokens, payment data (cookies are `HttpOnly`, so JS cannot read them anyway). Native `autocomplete` attributes (`name`, `tel`, `street-address`).<br>• **Identity = `ngr_cust_sess` + `customer_sessions` rows** (spec: `HttpOnly; Secure; SameSite=Lax; Path=/api`, **90 d fixed**, C2:L577). It is issued **only after phone proof**: COD OTP verify (API:L144). COD unlock, history and saved addresses never trust browser storage.<br>• "Not {name}? Clear details" clears both storages and calls logout.<br>**Rejected from the proposal:**<br>(1) new `saved_addresses_json` column: it already exists (0001; max 3, LRU, PRD §4.1);<br>(2) `session_version`: server-side `customer_sessions.revoked_at` already revokes per session, and block/erasure revoke all rows;<br>(3) **issuing `ngr_cust_sess` after a first Prepaid order**: the phone is unverified there, so anyone typing another person's number and paying ₹149 would get that person's addresses and history. First Prepaid keeps `ngr_order_sess` (24 h, order-scoped);<br>(4) standalone "login by WA OTP" on a new device: **deferred to P4**. The COD OTP flow already restores the cookie when it matters, and a login endpoint adds a WA-cost and enumeration surface. | C2:L26, L577–578; API:L140–159; PRD §4.1; NFR §5.1; RT-07 | `apps/web` (3); `apps/api` customer routes (2) | web: storage tests (no secret keys ever written; clear removes all); api: `customer-auth.test.ts` |
| **BD-08.1** | LOCKED | `GET /api/customer/me` — auth `ngr_cust_sess`; rate `60/m/IP`. → `200 { customer_id, name, phone_masked, saved_addresses: AddressRecord[] (≤3), cod_eligible }`, where `cod_eligible = delivered_orders_count ≥ 1 AND NOT is_blocked`. Errors `UNAUTHENTICATED`. Returned only to an authenticated session (RT-07 holds). | BD-28; N-04 | contracts (1.7), api (2) | route conformance |
| **BD-08.2** | LOCKED | `GET /api/customer/orders?cursor=&limit≤20` — auth `ngr_cust_sess`; rate `60/m/IP`. Returns the session's **own** orders by `orders.customer_id` (uses 0006 `idx_orders_customer`): `{ items: [{ order_id, display_code, created_at, public_stage, total_paise, payment_mode }], next_cursor }`. No address, no PIN. Errors `UNAUTHENTICATED`. | BD-28; N-04 | contracts (1.7), api (2) | IDOR test: another customer's cookie never sees the order |
| **BD-08.3** | LOCKED | `POST /api/customer/logout` — auth `ngr_cust_sess` (optional: idempotent `204` without one); rate `20/m/IP`; Origin check (S3). Sets `customer_sessions.revoked_at = now()` **and** expires `ngr_cust_sess` + `ngr_order_sess` (`Max-Age=0; Path=/api`). | BD-28 | contracts (1.7), api (2) | the revoked token is rejected on the next request |
| **BD-29** | LOCKED | **Slice 1 dependencies (A1)**, owner-approved 2026-12-10. Runtime: `kysely@^0.29.9`, `pg@^8.23.1` (db); `zod@^4.6.7` (contracts); `uuidv7@^1.2.1` (fsm). Dev: `@types/pg@^8.23.1`, `kysely-codegen@^0.20.0`, `fast-check@^4.11.0`, `libpg-query@16.8.3` (pg16 grammar). None runs an install script; the release-age policy stays on (BD-13). | `npm view` 2026-12-10 | package.json files | `pnpm install --frozen-lockfile` |
| **BD-30** | LOCKED | **Dev seed PIN hashing (A2)** with Node's built-in `crypto.argon2Sync` (`argon2id`, m=19456, t=2, p=1, C2:L576), stored as a PHC string. `pin_hash` is excluded from the seed's `ON CONFLICT DO UPDATE` (random salt). Slice 2 cross-checks with the `argon2` package. | C2:L576; DX:L224 | `db/src/seed.ts` (1.12) | seed tests |
| **BD-31** | LOCKED | **Test-DB isolation (A3).** Bootstrap is split into `infra/dev/init-roles.sql` (cluster: 3 roles) and `infra/dev/init-db.sql` (per database, name-independent via `current_database()`). Every pg16 test file runs in its own throwaway `bvr_t_<uuid>` database, created through the dev-only superuser URL and dropped afterwards. Tests never touch `nagaraju_bvr`. | plan A3, V5 | infra/dev, pg16 harness (1.1, 1.3) | census |
| **BD-32** | LOCKED | **Migration source ranges** = fence content: 0001 = C1:L606–957 · 0002 = C2:L314–392 · 0003 = PRD:L401–511 · 0004 = C2:L399–456 (verified byte-identical in the scratch run). | DB_ANALYSIS §2 | `tools/extract-migrations.mjs` (1.2) | `migrations-frozen.test.ts` |
| **BD-33** | LOCKED | **`@bvr/contracts/types`** export with types and `as const` enums only, no zod (A5). ESLint forbids `apps/web` from value-importing the root entry. | BD-19 | contracts (1.7) | lint rule test |
| **BD-34** | LOCKED | **CI pg16 job (A4)**: `postgres:16-alpine` service + the two bootstrap files + `pnpm test:pg16`. Runs only once a push is approved (BD-10). | — | `.github/workflows/ci.yml` | — |
| **BD-35** | LOCKED | **Adopt migration 0006 integrity hardening (D-A)**, built from the tested draft `docs/plans/db-review/03_DRAFT_0006_integrity_hardening.sql`; final SQL shown at P1. Consequence: routes #53 (overrides), #62 (variants), #79 (device tokens) are soft operations (`cleared_at` / `archived_at` / `is_active=false`); #56 is already soft (API:L213). | DB_ANALYSIS §7–8 | `0006_bvr_integrity_hardening.sql` (1.6) | probes + flow tests as permanent pg16 tests |
| **BD-36** | LOCKED | **`orders.status_token` stores SHA-256(token)** (D-F). The plaintext token goes to the customer once (WA/URL). `?t=` lookups hash first and compare in constant time. Same column, no DDL. | DB-18 | fsm order creation (1.10), api (2) | test: the DB row never equals the issued token |
| **BD-37** | APPLIED | **Migration runner, pools and tx helper details (Slice 1.3, refines BD-R06).** (a) Refuses any role but `app_migrator`, before creating anything. (b) Every step takes `pg_advisory_xact_lock(hashtextextended('bvr:migrate',0))` and re-reads the ledger in the same txn, so parallel runners apply each file once. (c) Per file: `lock_timeout 5s`, `statement_timeout 120s` (overrides the 8 s server default for DDL only), `search_path = public`. (d) Files must be `NNNN_snake.sql`, LF only, no own BEGIN/COMMIT; frozen files must match CHECKSUMS; a ledger row unknown to the code, a changed hash, or a pending file older than the newest applied one aborts. (e) `bvr_meta` gives `app_backup` USAGE + SELECT so `pg_dump` keeps working; `app_runtime` has no access. (f) Pools follow C2 §3.2 (api 12/30 s/3 s, boss 6/30 s/5 s, migrator 2/5 s), api/boss mirror C2:L234 timeouts client-side, idle-client errors are logged without the URL. (g) BIGINT stays a string (no Number parser installed). (h) `inTx` defaults to READ COMMITTED; per-txn `lock_timeout` via `set_config(…, true)` with a bind parameter, range 1–60000 ms. | C2:L148–157, L234; BD-R06; OPS:L70–75 | `packages/db/src/{migrate,pools,tx}.ts` | `migrate.test.ts` (14), `migrate.pg16.test.ts` (12); mutants for (a), (b), (c) each fail a test |

## C. Precedence resolutions `BD-R01…R43` (approved with the blueprint; applied in the slice shown)

| ID | Resolution (winner) | Slice |
|---|---|---|
| BD-R01 | Normalize to `docs/` + `docs/canonical/`; README at root (RM errata #3 + DX §3) — **APPLIED** | 0 |
| BD-R02 | Archive CF + WA companion docs after a non-normative ops extract (DX:L40–41) — **APPLIED** | 0 |
| BD-R03 | 08 governs tokens/fonts/chrome only; routes, states, copy, enums, limits come from 03/01/04/C1; statutory from 02/07 | 3 |
| BD-R04 | CI applies 0001–0004 (+0005) on `postgres:16-alpine` (C2 Gate #4 over C2:L736) | 1/4 |
| BD-R05 | Scaffold the C2 tree plus the DX paths (`tools/`, `infra/dev/`, 0003/0004) | 0/1 |
| BD-R06 | Custom `packages/db/src/migrate.ts`, `bvr_meta.schema_migrations(version, sha256, applied_at)` ledger, one txn per file, own `lock_timeout`/`statement_timeout`, refuses changed hashes | 1 |
| BD-R07 | `kitchen_mode` value = JSON `{mode, kot_print_sla_sec, kot_reprint_max_age_min}` (0004 seed C2:L451–456) | 1 |
| BD-R08 | Gateway overwrites `kitchen_mode_snapshot` at `COUNTER_ACCEPT`/`APPROVE_EXCEPTION`; pre-accept `public_stage` = `ORDER_RECEIVED` in both modes (C1:L245, L534) | 1 |
| BD-R09 | States are "closed except listed late events"; transition tables are the source of truth | 1 |
| BD-R10 | INITIATED siblings → `TERMINATION_PENDING` via the async terminate job; terminal siblings untouched | 1 |
| BD-R11 | Class B: write `REFUND_INITIATED` in Txn2 on 2xx/409; error → `REFUND_FAILED` + 30-min escalation | 1/2 |
| BD-R12 | Idempotency PK stays `key`; app compares `actor_id` + hash; mismatch → 422 `IDEMPOTENCY_HASH_MISMATCH` | 1 |
| BD-R13 | Use `cash_handover_ledger.amount_paise` (DDL over prose `expected_paise`) | 1 |
| BD-R14 | SM7 (`print_jobs`, `notification_outbox`) uses status-only CAS; SM7 hops write no `order_state_events` except `KOT_SLIP` ACK stamping `orders.kot_printed_at` | 1 |
| BD-R15 | Doorstep recon runs at +16m (before the 17m expiry) | 2 |
| BD-R16 | Adapter maps provider webhook names to FSM events; `AUTO_REFUND_STATUS_WEBHOOK` = log + alert only | 2 |
| BD-R17 | 11 typed SSE events with API's payloads; keep `retry: 1500` | 1/2 |
| BD-R18 | `contracts/wss.ts` keeps C2's camelCase frames (documented exception to snake_case) | 1 |
| BD-R19 | Reprint `job_type` is required (C1 over API's optional) | 1 |
| BD-R20 | Optional `turnstile_token` on `/details`; failure → `TURNSTILE_FAILED` | 1/2 |
| BD-R21 | `switch-cod` is Class A (terminate call is async) | 2 |
| BD-R22 | Two-shape `ReceiptDTO`; full PII only via `ngr_order_sess`/`ngr_cust_sess` or COUNTER/ADMIN JWT | 1/2 |
| BD-R23 | Strip customer PII for KOT on every order read | 2 |
| BD-R24 | INSTANT refund: body-level ADMIN check inside the handler; `requireRoles` stays per-route | 2 |
| BD-R25 | = BD-07d (45th code) | 1 |
| BD-R26 | Omit "(Standard)" on slips (rule text over sample) | 2/3 |
| BD-R27 | Full 10-digit rider phone on `COUNTER_BILL` only | 2/3 |
| BD-R28 | Generic GST formula `roundHalfUp(gross·bps, 10000+bps)`; all 9 PRD examples are fixtures | 1 |
| BD-R29 | `gst_mode` frozen with the items snapshot at `AWAITING_PAYMENT`/`LOCKED` | 1 |
| BD-R30 | Audit archive 03:20 IST → `nagaraju-audit-logs` (OPS) — 365-day retention | 4 |
| BD-R31 | Apply README errata #1/#2 everywhere (dev roles, prod bootstrap, backup, firewall) | 1/4 |
| BD-R32 | Add `challenges.cloudflare.com` to CSP `script-src`/`frame-src`/`connect-src` | 4 |
| BD-R33 | RT IDs: body usage wins; overloaded IDs get sub-IDs in `docs/RT_REGISTER.md` — **APPLIED** | 0 |
| BD-R34 | Never follow C2's stale v2_0 references; 0001 comes from C1:L605–958 | 1 |
| BD-R35 | KDS timers: 20m SLA from `KOT_ACCEPT`, 25m warning from `START_COOKING`; PRINTER_KOT 25m alert anchored at `COUNTER_ACCEPT` | 1/2 |
| BD-R36 | Mark Packed = tap + 5 s countdown bar (03 over NFR "hold") | 3 |
| BD-R37 | Statutory FSSAI marks from 02/03 (veg `#15803D`, non-veg brown `#92400E`); `#BF3E0A` is urgent-UI only | 3 |
| BD-R38 | Agent binary `nagaraju-print-agent.exe` (+`.new.exe`/`.old.exe`) | 3 |
| BD-R39 | 0002 SQL text is authoritative over its "6 deltas" prose | 1 |
| BD-R40 | Ubuntu: `docker.io docker-compose-v2` from the Ubuntu archive | 4 |
| BD-R41 | Creating a manual override clears the prior active one in the same txn | 1 |
| BD-R42 | Customer tracker = 10 s poll of `public-status` (no customer SSE) | 3 |
| BD-R43 | `display_code` via `display_code_sequences` UPSERT … RETURNING at rank 7 | 1 |

## D. Tracked non-blocking items (`N-xx`)

| ID | Item | Due | Status |
|---|---|---|---|
| N-01 | 08 webfonts vs "0 KB webfont" rule (UX:L20–21, NFR:L38) | P5 | OPEN (owner) |
| N-02 | Brand vs legal name in consent/manifest/invoice | P5 | OPEN (owner) |
| N-03 | 08 contrast failures on the Rider AAA tier | 3 | PLANNED |
| N-04 | 08 elements with no API backing | 3 / BD-08 | PLANNED |
| N-05 | 08 vs 03 layout conflicts (03 wins on function) | 3 | PLANNED |
| N-06 | Per-portal manifests (orientation, theme colours) | 3 | PLANNED |
| N-07 | KDS→PRINTER_KOT flip strands in-flight KDS orders | 3 / K1 | PLANNED |
| N-08 | Print-job gaps (CLAIMED timeout, FAILED retry, alarm clearing) | 2 | PLANNED |
| N-09 | 131042 breaker latch; manual clear + probe | 2 | PLANNED |
| N-10 | pg-boss 12.x: `createQueue`, self-rescheduling 15 s `sla:sweep` | 2 | PLANNED |
| N-11 | Cashfree webhook key/encoding (Base64 HMAC-SHA256(ts+body), client secret) | 2 (P3) | PLANNED |
| N-12 | `bossPool` sizing, `trustProxy`, RDS CA bundle | 2/4 | PLANNED |
| N-13 | RDS PG16 `SET ROLE` bootstrap workaround | 4 | PLANNED |
| N-14 | Deploy-time migrations from the Lightsail host | 4 | PLANNED |
| N-15 | Staging environment (cost) | P6 | OPEN (owner) |
| N-16 | CI supply chain ordering, scheduled history-wide gitleaks | 4 | PLANNED |
| N-17 | Early static KYC host | 3/4 | PLANNED |
| N-18 | UAT-01 "pay ₹1" vs MOV ₹149 | 4 | PLANNED |
| N-19 | Lighthouse CI for LCP; Playwright for journeys | 4 | PLANNED |
| N-20 | WA template 7 URL / template 1 params | launch | PLANNED |
| N-21 | D1-11 has no owner section → **assigned to PRD §7.4 (Dual-Mode Kitchen)** | 0 | **APPLIED** (this entry) |
| N-22 | App-only integrity → optional CHECKs in 0005 | 1 | PLANNED (BD-06) |
| N-23 | `display_code` > 999/day rolls to 4 digits; `area_tag` = zone name | 1 | PLANNED |
| N-24 | OTP-expiry precedence, Prepaid offline handover, missing settlement row = unsettled | 1 | PLANNED |
| N-25 | GST export: add `packaging_fee`, `gst_mode` | 2 | PLANNED |
| N-26 | Go semver `v` prefix; `"${env:USERNAME}:(OI)(CI)M"` | 3/4 | PLANNED |
| N-27 | No `pglast` (Python). Static gate = Node libpg_query parse; binding gate = apply to live PG16 | 1 | PLANNED |
| N-28 | Customer bundle baseline → **BD-19 (OPEN)** | 0 → P0 | **MEASURED** |
| N-29 | Windows port collisions → `tools/preflight.ps1`; native PG on 5432 → BD-20 | 0 | **APPLIED** |
