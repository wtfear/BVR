# Security Audit Log (living, append-only)

**Rule 6 (CLAUDE.md).** Every slice or feature that touches auth, cookies, RBAC, webhooks, SQL, inputs,
file uploads, SSE/WSS or the `127.0.0.1:9191` loopback MUST pass the Red-Team Security Checklist
below **before it is declared done**. Append a dated entry that records each item as
**PASS / N/A / FAIL**, with the **test ID or command output** as proof. "Looks fine on reading" is
not proof (Rule 5). Never delete or rewrite earlier entries; add a correction entry instead.

## Red-Team Security Checklist

| # | Item | What must be proven (typical evidence) | Related controls |
|---|---|---|---|
| S1 | **IDOR / authorization** | Per-route `requireRoles` matches `docs/ROUTE_MANIFEST.md`. Cross-tenant/role probes (other customer's order, rider's foreign assignment, KOT on PII routes) return 403/404. | G3, RT-19b, BD-R23 |
| S2 | **PII leakage** | `?t=` responses are zero-PII and zero-PIN. KOT reads strip customer PII. `order_state_events.metadata_json`, logs and Sentry are redacted. Receipt follows the two-shape rule. | G2, RT-19c, BD-R22 |
| S3 | **CSRF / Origin** | State-changing cookie routes check `Origin` / `Sec-Fetch-Site`; `SameSite` is set; there is no CORS. | ADR-07, RT-07 |
| S4 | **SQL / injection** | Kysely parameterized queries only. No string-built SQL. Zod-validated inputs at every boundary. | ADR-04 |
| S5 | **ESC/POS control-byte injection** | Any customer- or staff-supplied text reaching a printer passes `sanitize.ts` (strips `[\x00-\x1F\x7F]`). Fixture tests include `ESC`/`GS` bytes. | PRD §3.5 (D1-05) |
| S6 | **Replay / race** | Idempotency (Class A/B) replay, in-progress and hash-mismatch tests. Version-CAS conflict tests. Webhook dedup (incl. stale > 5 m). Parallel race suites show zero `40P01`. | Inv. 1–2, RT-03, RT-11, RT-18a, AT-09 |
| S7 | **Secret leakage** | No secrets in git (scan). `.env*` ignored. No secrets in logs or responses. Dev uses mock adapters and test keys only. Device tokens stored hashed. | DX §4, RT-10 |
| S8 | **Rate limits / Argon2 DoS** | Route rate limits as in the manifest. Argon2id behind `Semaphore(2)` with a bounded queue. Login lockout. A flood test still lets a valid login through. | RT-09, AT-08 |
| S9 | **Supply chain** | `pnpm install --frozen-lockfile` passes the release-age policy. No unapproved build scripts. `pnpm audit` / `govulncheck` (from Slice 4 CI). | BD-13, N-16 |
| S10 | **Loopback / LAN (print agent)** | `127.0.0.1:9191` rejects foreign Host / cross-site / public IPs. Printer IPs are private-range only. | RT-05, RT-10, AT-05 |

---

## Entries

### 2026-12-10 — Slice 0 (workspace, standards, tooling) — branch `chore/slice-0-workspace`

**Scope.** Repo layout, EOL policy, pnpm workspace, TS/ESLint/dependency-cruiser config, Vitest,
doc-manifest verifier, preflight, bundle measurement, CI skeleton. No runtime surface exists yet: no
HTTP routes, no DB, no cookies, no printers.

| # | Result | Evidence |
|---|---|---|
| S1 IDOR | N/A | No routes yet. G3 per-route RBAC is pinned in `CLAUDE.md` + `docs/ROUTE_MANIFEST.md` for Slice 2. |
| S2 PII | N/A | No data paths yet. G2 / BD-R22 / BD-R23 recorded for Slice 1.7 + 2. |
| S3 CSRF | N/A | No cookie routes yet. |
| S4 SQL | N/A | No DB code yet. |
| S5 ESC/POS | N/A | No print path yet; `sanitize.ts` is planned in Slice 1.8 with control-byte fixtures. |
| S6 Replay/race | N/A | No state engine yet. BD-07a/b (event sequencing, extended lock ranks) locked for Slice 1.10. |
| S7 Secrets | **PASS** | Pattern scan of every tracked + untracked non-ignored file outside `archive/` and `docs/` (AWS keys, PEM private keys, Slack/GitHub tokens, `sk_live`, Meta `EAA…`, Cashfree prod secrets): **0 hits**. `git check-ignore` confirms `.env`, `.env.local`, `apps/api/.env` are ignored (`.gitignore:6–7`; `!.env.example` re-included). The CI gitleaks job is defined in `.github/workflows/ci.yml` (it runs once the branch is pushed, BD-10). |
| S8 Rate/DoS | N/A | No auth yet. |
| S9 Supply chain | **PASS** | `pnpm install --frozen-lockfile` passes pnpm 12's lockfile supply-chain verification. One violation was hit during setup (`@types/node@24.19.5` inside `minimumReleaseAge`); it was resolved by re-resolving to 24.19.4, **not** by adding an exclusion (BD-13). `pnpm-lock.yaml` has 0 `requiresBuild` / `hasInstallScript` entries, and no build scripts are approved. `pnpm peers check`: no issues. |
| S10 Loopback | N/A | Print agent not started (Slice 3). |

**Follow-ups opened.** None blocking. `pnpm audit` and `govulncheck` join CI in Slice 4 (N-16).

### 2026-12-10 — Pre-Slice 1 database design review (no runtime code yet) — branch `chore/slice-0-workspace`

**Scope.** Frozen migrations 0001–0004 applied to a throwaway PG16.16, plus a flow review of C1/C2.
Evidence: `docs/plans/DB_ANALYSIS.md`, `docs/plans/db-review/*.sql`. The four findings below were
**confirmed as real defects by the owner** on 2026-12-10. Status stays **OPEN** until the named
tests pass; each closure gets its own dated entry.

| # | Finding | Result | Proof now | Fix / closing test |
|---|---|---|---|---|
| S7 Secrets | **DB-04** plaintext delivery PIN + COD OTP in `notification_outbox.template_vars_json` (WA #3 `{{4}}`, `returning_cod_otp`), so also in backups | **FAIL → OPEN** | C1:L575 (template carries the code); outbox column is plain JSONB (0001 L311) | BD-24 · `outbox-secrets.test.ts` (1.10), `wa-dispatch.test.ts` (2) |
| S2 PII | **DB-08** erasure leaves phone/address in `checkout_sessions`, `notification_outbox`, `print_jobs.payload_escpos`; no retention for them | **FAIL → OPEN** | NFR §5.1 scrubs only `customers` + `orders` | BD-25 · `anonymize.pg16.test.ts`, `retention.pg16.test.ts` (2) |
| S6 Race | **DB-11** session can be ABANDONED during Class B Txn 1 / HTTP window, so a paid order turns into an auto-refund | **FAIL → OPEN** | C1 SM1 guard counts only PENDING; C2:L301–308 Txn 1 takes no session lock | BD-26 · `checkout-classb-expiry-race.pg16.test.ts` (1.10), sweep (2) |
| S1/S7 Access | **DB-16** PUBLIC may CONNECT/TEMP on `nagaraju_bvr` | **FAIL → OPEN** | live catalog: `public CONNECT=true TEMP=true` | BD-27 · `census.pg16.test.ts` (1.5) |
| S1 Least privilege | **DB-05** runtime may DELETE from 29 tables incl. money ledgers | **FAIL → OPEN** (fix drafted) | probe P9 | draft 0006 H8, pending owner decision D-A |
| S6 Integrity | DB-01/02/03/06/07/09/10/13: 8 constraint gaps | **FAIL → OPEN** (fix drafted) | probes P1–P8 | draft 0006 H1–H6, pending D-A |
| — Holds | Invariant 3, single active assignment, append-only events, no DDL by runtime, read-only backup role | **PASS** | probes P10–P13 + catalog | kept as permanent census/negative tests |

**Design decision with security weight (BD-28).** `ngr_cust_sess` is never issued for an unverified
phone. The proposal to issue it after a first Prepaid order was **rejected**: it would hand another
person's saved addresses and order history to anyone who types their number and pays.

### 2026-12-10 — Slice 1.3 migration runner, pools, pg16 harness — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| S4 SQL | **PASS** | Runner executes only checksum-verified repo files; no user input reaches SQL. Ledger and tx-helper values use bind parameters. The harness interpolates only its own generated `bvr_t_<uuid>` name. `search_path` pinned to `public` per migration txn (mutant caught by `migrate.pg16.test.ts`). |
| S4 Privilege | **PASS** | Runner refuses non-`app_migrator` roles (live test + mutant; CLI as `app_runtime` → exit 1). `bvr_meta`: PUBLIC revoked, backup read-only, runtime none (asserted). |
| S6 Race | **PASS** | Two parallel runners on an empty DB apply each file exactly once (advisory xact lock; removing it fails the test). A failed file leaves no partial objects and no ledger row. A held table lock fails the migration on `lock_timeout` instead of hanging. |
| S7 Secrets | **PASS** | Pool error handler omits the connection string. `packages/db/.env` is git-ignored. The harness refuses non-loopback admin hosts, so it can never create or drop databases on a shared server. |
| S9 Supply chain | **PASS** | BD-29 packages resolved to exactly the approved versions; `pnpm-lock.yaml` has 0 `requiresBuild`/`hasInstallScript`; `pnpm install --frozen-lockfile` OK; `pnpm peers check`: no issues. |

### 2026-12-10 — Slice 1.4 schema census (0001–0004) — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| S4 Privilege / BD-27 | **PASS** | `census.pg16.test.ts` (19 tests): PUBLIC has no CONNECT/TEMP on the database, no USAGE/CREATE on `public`, no table privileges; a live login by a no-grant role fails with `42501`; `app_runtime` cannot create TEMP or tables, TRUNCATE, or UPDATE `order_state_events` (live); no app role is superuser/createrole/createdb/bypassrls/replication. |
| S4 Integrity | **PASS** | All 35 FKs asserted edge by edge (columns, target, delete rule, nullability) from the DDL text; only `customer_sessions` and `staff_refresh_tokens` cascade; no order-side FK to menu tables. |
| Test strength | **PASS** | 7 deliberate breakages via the test-only `BVR_CENSUS_MUTATION` hook (runtime TEMP, PUBLIC CONNECT, cascading/nullable `orders.customer_id`, runtime UPDATE on events, PUBLIC SELECT on orders, wrong `pgboss` owner) each fail the matching test. The hook runs only inside a throwaway loopback test DB. |

### 2026-12-10 — Slice 1.5 migration 0005 (draft) + PG16 parse gate — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| S4 SQL / inputs | **PASS** | `chk_menu_items_image_key_safe` blocks path traversal, absolute paths, scheme/protocol-relative URLs, backslashes and whitespace in `image_key` before it is ever joined to `MEDIA_PUBLIC_BASE_URL` (6 live negative cases). Import keys reject ':' (UUIDv5 key collision), whitespace, control chars, empty and over-long values. |
| S4 Integrity | **PASS** | Exact 0004→0005 catalog delta asserted (4 nullable columns, 3 partial unique indexes, 4 CHECKs, 3 seeds; nothing removed). Seeds equal the PRD JSON parsed independently; an admin-set value survives the migration. |
| Toolchain | **PASS** | N-27 parse gate: every migration parses with the PG16 grammar (libpg-query 16.8.3); PG17-only `MERGE … RETURNING` and `JSON_TABLE … COLUMNS` are rejected. |
| Test strength | **PASS** | 5 deliberate weakenings of 0005 (':' allowed, '..' allowed, DO UPDATE seeds, GST 18 %, narrower slug uniqueness) each fail a test. |

### 2026-12-10 — Slice 1.6 migration 0006 integrity hardening (draft) — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| S4 Integrity | **PASS** | All 10 DB-review gap probes (P1–P9b) are **accepted at 0005** (each really hits a gap) and **rejected at 0006** by the named constraint or `42501`; N1–N7 rejected; P10–P13 rejected before and after; C1 flows F1–F6 still commit as `app_runtime`. Exact catalog delta asserted. Closes DB-01…DB-09 class findings (DB_ANALYSIS §7) pending P1. |
| S4 Privilege | **PASS** | `app_runtime` DELETE only on the 6 retention tables; no UPDATE on events, `rider_shift_settlements`, `webhook_events`; a future migrator table grants no DELETE, **even after re-running `init-db.sql`** (new guard, BD-39; removing it fails the test). |
| Test hygiene | **PASS** | Fixed a test-database leak (setup failing after CREATE DATABASE); a forced failing run now leaves 0 `bvr_t_*` databases. |

### 2026-12-10 — P1 approved: migrations 0001–0006 applied to dev `nagaraju_bvr` — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| Apply | **PASS** | `pnpm db:migrate` as `app_migrator` on 127.0.0.1:5433: 6 applied; re-run 0 applied. Ledger sha256 equals every file's sha256. |
| Equivalence | **PASS** | `pg_dump --schema-only` of the dev DB is identical (1,413 lines, incl. grants and default privileges) to a fresh throwaway DB bootstrapped and migrated the same way, which is the configuration the 92 live tests verified. |
| Privilege | **PASS** | Dev: 30 tables, 36 FKs, 86 CHECKs; runtime DELETE only on the 6 retention tables; PUBLIC no CONNECT; runtime no TEMP. Re-running the guarded `init-db.sql` leaves future-table defaults at runtime `arw` (no DELETE), backup `r`. |

### 2026-12-10 — Slice 1.6b generated schema + DATE parsing — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| Correctness (time) | **PASS** | Live test: `DATE '2026-12-10'` returns `'2026-12-10'` through the api pool and Kysely (was a host-TZ-shifted Date before the fix: test was red on this IST box); `timestamptz` still a correct `Date`. |
| Drift | **PASS** | `db:codegen:check` regenerates from a fresh loopback-only throwaway DB; a hand-edited `schema.ts` and an un-regenerated new migration both fail with exit 1. No test DBs left; dev ledger unchanged (0001–0006). |

### 2026-12-10 — Slice 1.7 contracts (inputs, RBAC map, SSE/WSS frames) — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| RBAC (G3/G4) | **PASS** | `rest.test.ts` re-parses ROUTE_MANIFEST: 86 rows cell-for-cell; roles never exceed the auth cell; #52/#53 admit COUNTER; #28 carries G4 + BD-07c guards; #33 BD-R24. Mutant "drop COUNTER from overrides" caught. |
| Privacy (SSE/WSS) | **PASS** | Strict schemas: an extra `customer_name` on ORDER_EVENT and a snake_case WSS key are rejected (mutants caught); `KOT_PRINT_ALERT`/`RIDER_DEACTIVATED_WITH_BAGS` never on `kot`/`delivery` (mutant caught). BD-08.1 phone must be masked; BD-08.2 items reject `delivery_pin`. |
| Inputs / enums | **PASS** | `enum-parity.pg16.test.ts`: all 26 enum-style CHECKs equal the contracts enums (mutant dropping `LATE_CAPTURED` caught). Error catalog equals API §3.1 (44) + BD-07d. |
| Bundle (BD-33/BD-19) | **PASS** | `@bvr/contracts/types` re-exports values only from zod-free modules (mutant caught); ESLint `@typescript-eslint/no-restricted-imports` on `apps/web/src` rejects value imports of `@bvr/contracts` and `zod` (mutant caught). |

### 2026-12-10 — Slice 1.8 pure core (inputs: phone, free text, money) — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| Printer injection | **PASS** | `sanitizeFreeText` removes every C0/DEL/C1 control (ESC 0x1B, GS 0x1D, DLE 0x10, CSI U+009B); `toThermalAscii` emits printable ASCII only. fast-check over 2,000 binary strings; mutant keeping C1 controls caught. |
| Input bounds | **PASS** | Phone normaliser rejects inputs > 32 chars before scanning, landlines and bad prefixes; a 10-digit mobile starting with 91 is kept (mutant caught). Pricing/ETA/display code throw on non-integer, unsafe or out-of-range inputs. |
| Money | **PASS** | All 9 PRD §2.3 examples (parsed from the PRD) + 2,000 random carts: reconciliation identity, odd paisa to SGST, |round_off| ≤ 50, integers only; `roundHalfUp` equals exact BigInt arithmetic. 9 pricing/rounding mutants caught (1 equivalent within the overflow guard). |
| Time | **PASS** | IST derived via explicit `Asia/Kolkata`; unit tests run under `America/New_York`, so a host-TZ mutant is caught on the IST box. |

### 2026-12-10 — Slice 1.9 machine guards (RBAC, state-transition authority) — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| RBAC (G4/BD-R24) | **PASS** | `ADMIN_DISCRETIONARY_REFUND` Admin-only; INSTANT refund refused for COUNTER and SYSTEM (body-level guard receives the actor; mutant caught). `ADMIN_DISPUTE_REASSIGN` Admin-only; the kitchen (KOT) has no cancel row (E15, Invariant 8). |
| Object ownership | **PASS** | Every Delivery Boy row checks `rider_id == jwt.sub` (FORBIDDEN_ROLE); a revoked rider gets `ASSIGNMENT_REVOKED` on any action. |
| Forbidden transitions | **PASS** | Exhaustive sweep: every (state, event) pair without a row is refused (INVALID_STATE_TRANSITION or the machine code); terminal states have zero exits; KDS-only events refused on PRINTER_KOT orders (mutant caught). |
| Money paths | **PASS** | Refunds are fault-gated (Invariant 9); Prepaid never auto-rejects (D-10); late captures always create a refund; BD-02 cash never silently voided (mutants caught). 24 guard mutants, 24 caught. |

### 2026-12-10 — Slice 1.10a gateway core (SQL, idempotency, event log) — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| SQL injection | **PASS** | Every value is a bind parameter (Kysely `sql` tag). `sql.raw` only ever receives table/key names from the closed `VersionedTable` map in `cas.ts`; no caller string reaches it. |
| Idempotency (replay / tamper) | **PASS** | Same key with another body **or another actor** → `IDEMPOTENCY_HASH_MISMATCH` (BD-R12; mutant dropping the actor check caught). A stale Class B lease is reclaimed only by the identical request (mutant caught). Concurrent duplicates run the mutation once. |
| Payment double-call | **PASS** | Live lease → `IDEMPOTENCY_IN_PROGRESS`, Cashfree called once; Txn 1 refusal → 0 calls; expired / swept / sweeping session → `SESSION_EXPIRED`, 0 calls (BD-26(a), 4 race cases incl. lock wait). |
| Event log integrity | **PASS** | Runs as `app_runtime` (no UPDATE/DELETE on `order_state_events`). AT-01b: event_seq follows commit order (mutant removing the advisory lock caught). Metadata allow-list refuses phone numbers, e-mail and unknown keys (CLAUDE.md §5). |
| Leak on rollback | **PASS** | Post-commit effects (SSE, print push, cache, jobs) never run for a rolled-back transaction. |
| Deadlock discipline | **PASS** | Lock-rank tracker throws on descending rank / key and on any lock after event_seq (BD-07b, BD-07a; mutants caught). |

### 2026-12-11 — Migration 0007 (BD-45) + `pnpm bench:db` (BD-47) — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| Migration safety | **PASS** | Additive only (3 indexes, 1 CHECK); nothing removed; no grants changed. Applies in one transaction; with a negative total present it fails and leaves no object and no ledger row (`migration-0007.pg16.test.ts`). 0001–0006 untouched; frozen checksums green. |
| DPDP erasure availability | **PASS** | Anonymize revoke / view-session delete use the new indexes (plan assertions as `app_runtime`), so erasure stays fast at scale (NFR:L106). |
| Retention purge (availability) | **PASS** | Token purge is no longer quadratic: 28.8 s → 0.77 s at 40k tokens; without the fix it would exceed the 120 s statement timeout and leave expired refresh tokens in place. Mutant with a wrong partial predicate caught. |
| Ledger integrity | **PASS** | `daily_order_stats` totals can never be negative (7 columns, each tested). |
| Bench tool | **PASS** | Loopback-only; creates/drops only a generated `bvr_t_<hex>` DB; dev passwords from `infra/dev/init-roles.sql` only; never touches the dev DB. |

### 2026-12-11 — Slice 1.10b effect writers (crypto, PII, SQL, money) — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| Secrets at rest (BD-24) | **PASS** | Handover PIN and COD OTP are AES-256-GCM sealed before insert; tests grep the stored row for the digits. Tamper / wrong key / wrong purpose / unknown key id all throw. Random IV (mutant with a fixed IV caught). |
| Bearer token at rest (BD-36/48) | **PASS** | `orders.status_token` holds SHA-256(token); the outbox stores only a `STATUS_LINK` marker; a lookup by the raw token finds nothing. Token sub-key is HKDF-separated from the encryption key (mutant using the raw key caught). |
| Key handling | **PASS** | fsm reads no env vars; keys arrive as strings via the api. Parse errors never echo key material; the placeholder in `.env.example` is refused. |
| PII on kitchen slips (BD-R22/R23) | **PASS** | KOT/KOT_REPRINT/KOT_CANCEL_SLIP payloads with the customer name, any address value or the phone (even spaced) are refused, on both printers. |
| Money integrity (DB-22) | **PASS** | Cash ledger amount comes from the settlement, never the caller; refunds ≤ captured, > 0, captured attempt of the same order only; settlement only for COD. |
| SQL injection | **PASS** | All values are bind parameters; no `sql.raw` in the writers. |
| Rollback safety | **PASS** | A rolled-back command leaves no outbox row, no print push, and no display-code gap. |

### 2026-12-11 — Slice 1.10c command executor (auth-adjacent guards, secrets, SQL, money, concurrency) — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| Caller cannot assert DB facts | **PASS** | Guard data (statuses, amounts, attempts, rider, cash expected) is read from locked rows; caller facts are allow-listed per machine and default to refusing values. Mutants making the amount check or rider-is-self always true were caught. |
| Rider identity (IDOR) | **PASS** | A rider acting on another rider's assignment → `FORBIDDEN_ROLE NOT_ASSIGNED_RIDER`; a revoked rider → `ASSIGNMENT_REVOKED`. |
| Handover PIN / COD OTP at rest | **PASS** | Keyed HMAC-SHA256 (HKDF sub-keys), bound to salt and row id; a stolen hash cannot be checked without the key (test). PIN ciphertext sealed for RT-19. Plaintext only in the sealed outbox param. |
| COD OTP brute force | **PASS** | A guess spends an attempt before comparison in one UPDATE; refusals are committed; 8 parallel guesses → attempts = 3; the right code after 3 misses is refused. |
| Money | **PASS** | Webhook amount must equal the attempt (Invariant 4); refunds = captured amount of the order's captured attempt; cash must equal `expected_paise` (RT-04) and a typo never rolls recorded cash back; integer tax split. |
| Concurrency | **PASS** | Duplicate webhooks → one order; double dispatch → one assignment; bag cap holds under a race; every command runs under the BD-07b tracker. |
| SQL injection | **PASS** | Bind parameters throughout; `sql.raw` only on constant table/key names. |
| Open | NOTE | `cod_verification_otps` lock has no BD-07b rank yet (BD-49 m1, owner). |

### 2026-12-11 — Slice 1 red-team pass and completeness audit (at `d07f45e` + fixes) — branch `feat/slice-1-domain`

New suite `packages/fsm/test/executor/redteam.pg16.test.ts` (35 attacks, live PG16, as `app_runtime`). Each attack must fail for the attacker.

| Attack | Result | Evidence |
|---|---|---|
| Handover PIN brute force (C1:L349–350, 5 tries) | **PASS** | 5 wrong PINs → `OTP_LOCKED`, `otp_attempts = 5` persisted; the right PIN is then refused. 20 parallel wrong guesses → exactly `OTP_LOCKED` / 5, no completion. |
| SQL / script injection in name and address | **PASS** | Stored verbatim; no other rows or tables changed (bound parameters). |
| Malformed / hostile ids (`x' OR '1'='1`, empty, path, bad hex) | **FIXED** | Before: raw Postgres `invalid input syntax for type uuid` (would be a 500). Now `assertIds` refuses with `VALIDATION_ERROR` before any SQL, for `id`, `actorId`, `riderId`, `zoneId`, `orderId`, `paymentAttemptId`. |
| Prototype-key machine / event names (`constructor`, `__proto__`, …) | **PASS** | Clean refusal; the session is unchanged. |
| Malformed webhook amounts (float, string, negative, NaN, +1 paisa, 1e21, null) | **PASS** | No order is ever created. |
| Capture webhook replayed 3× after success | **PASS** | 1 order, 0 refunds, 1 confirmation. |
| Actor forging (customer / rider / Cashfree running Counter cancel; rider without id) | **PASS** | Refused; the order stays `DISPATCHED`. |
| PII in `order_state_events` after a full delivery | **PASS** | No phone, name, address or PIN in `metadata_json` / `actor_id`. |
| DB abuse as `app_runtime` (TRUNCATE/DELETE/UPDATE events, edit migration ledger, DROP, disable triggers, CREATE in public, TEMP, SET ROLE migrator, COPY TO PROGRAM, pg_read_file, CREATE EXTENSION) | **PASS** | All 12 refused by Postgres. |
| NOTE (low) | OPEN | A capture webhook carrying a `cf_payment_id` already used by another attempt hits the unique constraint as a raw DB error (money is safe: the insert is refused). The Slice 2 webhook route must verify the signature first and map `23505` to a typed refusal. |

Completeness audit: Slice 1 sub-tasks 1.1–1.10c verified against the plan's test promises; **1.11 SSE replay, 1.12 seed (`db:seed` is still a stub), 1.13 concurrency/index suite, the exit gate and BD-34's CI pg16 job are NOT done**. A flaky 5 s timeout on the ESLint guard test was found in a fresh-clone run and fixed. Gate after fixes: `verify:slice1` ALL PASS (395 unit / 245 pg16).

### 2026-12-11 — Slice 1.11 SSE replay (S6 replay/race, S4 SQL, role scoping) — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| Zero PII on every channel | **PASS** | Payload built field by field and parsed by the strict `ORDER_EVENT` schema; test asserts no name, phone or address in the result. |
| Rider isolation (IDOR) | **PASS** | A rider never receives another rider's orders, nor another rider's assignment rows on a reassigned order; payment/refund events never reach riders (mutants M5–M8 caught). |
| Kitchen least privilege | **PASS** | Only `order` aggregate events (mutant M4 caught). |
| Gapless replay (AT-01, RT-01) | **PASS** | An uncommitted lower seq holds the watermark; after it commits, both rows arrive, union exact, no loss (mutants M1, M11 caught). First-connect / FULL_RESYNC head is MVCC-safe too (M10). |
| Input | **PASS** | Last-Event-ID digits-only ≤ 2^63−1, rider UUID, channel allow-list; bound parameters only. |
| Availability | NOTE | Cluster-wide `snap_xmin`: a long transaction anywhere delays watermarks (bounded by 8 s / 10 s pool timeouts; BD-50 e1). |

### 2026-12-11 — Slice 1.12 dev seed (staff credentials, inputs, SQL) — branch `feat/slice-1-domain`

| Check | Result | Evidence |
|---|---|---|
| Dev PIN can never reach production | **PASS** | CLI refuses non-loopback hosts and `NODE_ENV=production` before creating a pool (tested; mutants S9/S10 caught; live: `db.example.com` and production both refused with exit 1). |
| PIN storage | **PASS** | Argon2id m=19456 t=2 p=1 (C2:L576), 16-byte random salt per account, PHC string; 5/5 seeded hashes verify 123456 and reject a wrong PIN; re-seed never re-hashes or resets a changed PIN (S1 caught). |
| PHC parsing | **PASS** | Only the C2 parameters are accepted; a tampered `m`/`t`/`p` or algorithm is refused without computing (S11 caught). Constant-time compare. |
| Menu file input | **PASS** | Strict schema (unknown fields, fractional/negative/huge paise, path-like image keys, duplicate keys, default-variant rule all refused); validated before any write; whole import is one transaction (S8, S15, C1–C5 caught). |
| SQL | **PASS** | Bound parameters only. |
| NOTE | OPEN | Slice 2 must cross-check the PHC strings with the `argon2` package (BD-30) and force a PIN change on first login for seeded accounts. |

### 2026-12-11 — Deep security audit after Slice 1 close (at `d75cdde`) + three fixes — branch `main`

Read-only audit first: live `pg_catalog` queries on `nagaraju_bvr`, write probes as `app_runtime` in rolled-back transactions, 291 security tests run. No exploitable hole; three items fixed before Slice 2:

| Check | Result | Evidence |
|---|---|---|
| Machine name before `sql.raw` | **FIXED** | `cmd.machine` was never checked against the six machines. With `constructor`/`__proto__`/`toString`/… and a real refund id, `anchor()` succeeded and the inherited value reached `sql.raw(MACHINE_TABLE[m])`: live `DatabaseError: syntax error at or near ")"` / `relation "undefined"` (a raw 500, not injectable: the text was not attacker-chosen). `assertIds` now refuses any name outside `EXEC_MACHINES` with `VALIDATION_ERROR` before SQL; red-team test (6 names × real refund id) red before, green after. |
| Red-team assertion strength | **FIXED** | RT-F expected only "not ALLOWED" (any error passed); now exactly `42501` for 12 + 9 probes, and 5 currently-accepted probes are pinned (see notes). RT-D was vacuous: it sent the non-existent event `COUNTER_CANCEL` to a DISPATCHED order, which every actor fails; now `COUNTER_ACCEPT` on ORDER_PLACED → exactly `FORBIDDEN_ROLE` for CUSTOMER/DELIVERY_BOY/CASHFREE/SYSTEM, a positive control, and a mutant (customer allowed) is caught. RT-E now also rejects the PIN as a bare value in any metadata leaf. |
| Pool timeouts | **FIXED (test)** | Server defaults are 0 and no role default exists. New `packages/db/test/pools.pg16.test.ts`: api + boss connections are `app_runtime` with 8 s / 3 s / 10 s; `lock_timeout` fires `55P03` after ~3 s; `statement_timeout` fires `57014` after ~8 s. Mutant (api pool without timeouts) caught. |
| Roles / PUBLIC / grants | **PASS** | No app role has SUPER/CREATEDB/CREATEROLE/BYPASSRLS/REPLICATION; PUBLIC has no CONNECT/TEMP/schema rights; `order_state_events` SELECT+INSERT only; DELETE on the 6 retention tables only; no TRUNCATE/REFERENCES/TRIGGER; no SECURITY DEFINER functions, no triggers; only the two session/token FKs cascade. |
| NOTE (P2) | OPEN | `app_runtime` can UPDATE money columns (`orders.total_paise`, `payment_attempts/refund_ledger/cash_handover_ledger.amount_paise`): the FSM guards them, the DB does not. Column grants or a trigger need migration 0008 (Rule 9). |
| NOTE (P2) | OPEN | Default privileges give every future `app_migrator` table INSERT/SELECT/UPDATE to `app_runtime`: a new append-only table must revoke UPDATE in its migration. |
| NOTE (P2, by design) | OPEN | `app_runtime` owns `pgboss` (errata #1) so it can create tables/functions there, and may `ALTER ROLE` itself (PostgreSQL). Pinned by tests. |
| NOTE (Slice 4) | OPEN | Dev cluster: `app_runtime` may CONNECT + TEMP in `postgres` and CONNECT `template1` (PUBLIC defaults); no role-level timeouts; ssl off. The production bootstrap (BD-27) must revoke and set these. |
| NOTE (Slice 2) | OPEN | `sanitizeFreeText` is not on the executor write path and the address JSON is unchecked: a NUL becomes a raw `22P05`. Slice 2 schemas must reject control characters. The KOT PII guard matches substrings, so a customer name inside a menu item name (e.g. "Pal" / "Palak Paneer") would block KOT enqueue. The API error handler must never echo PostgreSQL error detail. `seed-isolation` misses dynamic `import()`. |

### 2026-12-11 — Slice 2.1 app factory: error envelope, logging, config, health — branch `main`

| Check | Result | Evidence |
|---|---|---|
| Error leakage | **PASS** | Every catalog code (47) yields the exact API §3 envelope. A pg `23505` / `22P05` / `22P02`, an `InvariantViolation` and a thrown string all become 500 `INTERNAL_ERROR` with no PostgreSQL text, value, internal name or stack; lower-case gateway details (table names) are not sent (`apps/api/test/errors.test.ts`; mutants M4, M6 caught). |
| Log redaction (C2:L579, G2) | **PASS** | Exactly the C2:L579 paths; cookies, authorization, PIN, OTP, ciphertext, token hash, UTR, phones and address never appear; query values are `[REDACTED]` so a `?t=` status token is never logged (`logging.test.ts`; mutant M2 caught). Unexpected pg errors are logged by SQLSTATE/constraint/table only, never message/detail (M3 caught). |
| Input / CSRF | **PASS** | Only `application/json` is parsed; `text/plain`, form-urlencoded, multipart and XML on a JSON route → 415 (M1 caught); malformed, empty or prototype-poisoning JSON → 400; > 64 KiB → 413. |
| Request id | **PASS** | Server-generated UUIDv7 in the envelope and `x-request-id`; client-sent `request-id` / `x-request-id` ignored (no log or trace injection). |
| Config | **PASS** | Production refuses mock adapters, Cloudflare Turnstile test secrets, `dev_*` placeholders, a plain-http origin and debug/trace logging; malformed secrets and equal current/previous keys are refused; a config error names variables, never values (`config.test.ts`; M5 caught). |
| Readiness | **PASS** | readyz 503 from the start of the drain without touching the DB, and 503 with no driver/host text when the DB is unreachable; 200 against live PG16 (`health.test.ts`, `health.pg16.test.ts`). |
| NOTE (2.2) | OPEN | Rate limits, CSRF `Origin` check, role guards and the manifest-driven registry are 2.2; health routes move into the registry then. |

### 2026-12-11 — Slice 2.2 route registry: role guards, CSRF, rate limits, client IP, input rules — branch `main`

| Check | Result | Evidence |
|---|---|---|
| RBAC (G3) | **PASS** | All 86 manifest routes registered with trivial handlers: every staff route is 401 with no staff, 403 `FORBIDDEN_ROLE` for each unlisted role, through for each listed role; #52/#53 admit COUNTER; #12/#16 ignore an unlisted role; public routes never attach a principal (`guards.test.ts`; mutants M1, M5 caught). |
| CSRF (C2:L577) | **PASS** | Missing, `null`, cross-site, look-alike host, other port/scheme and trailing-slash origins → 403; wrong media type → 415; both refused before the body is parsed; #63 needs multipart; GETs and webhooks exempt (`csrf.test.ts`; M2, M9 caught). |
| Rate limits | **PASS** | Every cell parses; 121st/min → 429 + Retry-After; window resets; #9 three tiers (phone spellings share a bucket, 6th/IP, 81st global); a request refused by its IP tier does not spend the victim phone's quota; user tier per staff id (`ratelimit.test.ts`; M4, M6, M8 caught). |
| Client IP spoofing | **PASS** | `X-Real-IP` from a non-private peer is ignored (rotating spoofed IPs cannot pass the limit); malformed values fall back to the peer (M3 caught). |
| Input | **PASS** | NUL, ESC, BEL, DEL, C1 (U+009B, U+0085), lone surrogates and over-length text refused; Telugu and emoji kept; phones per PRD §4.2 → `INVALID_PHONE_NUMBER` without echoing the value (`input.test.ts`, `errors.test.ts`; M7 caught). |
| NOTE (Slice 4) | OPEN | N-31: C2's Caddyfile copies the raw `CF-Connecting-IP` header into `X-Real-IP`; origin firewalling + Caddy's trusted client IP needed at deploy. |
| NOTE (2.3) | OPEN | `authenticateStaff` is null-only until the JWT verifier lands; RT-09 lockout and the forced first PIN change are 2.3. |

### 2026-12-11 — Slice 2.3 staff auth #21–#25 (RT-08, RT-09, BD-55, BD-62) — branch `main` — awaiting P1 review

| Check | Result | Evidence |
|---|---|---|
| PIN storage | **PASS** | Argon2id m=19456,t=2,p=1 PHC; Node `crypto.argon2` matches the RFC 9106 §5.3 vector; api and seed hashes verify each other; a stored hash with other parameters is refused without computing (no memory-exhaustion lever) (`auth.test.ts`). |
| Brute force (RT-09) | **PASS** | 5 failures in 5 min → 429 `AUTH_LOCKED_COOLDOWN` with Retry-After, even for the right PIN, checked before the semaphore; unknown phones lock alike; `Semaphore(2)`/4/1500 ms → 429 Retry-After 2; a 40-request flood never stalls a good login past 2 s (mutant M5 caught). |
| Enumeration | **PASS** | Wrong PIN, unknown/malformed phone, malformed PIN and an inactive account return a byte-identical 401 body; paths that skip Argon2 wait the verify estimate + U(0,15) ms (M6 caught). |
| JWT (BD-55) | **PASS** | HS256 allow-list: `alg:none`, HS512 with the same key, a tampered payload, missing/ill-typed claims and expiry at exactly 15 min refused; `JWT_SECRET_PREV` accepted only while configured; token_version/role/active checked against the DB on every request (M1, M4 caught). |
| Refresh (RT-08, AT-08) | **PASS** | SHA-256 at rest (M12); rotation links the old row to the new one; 2 concurrent refreshes both succeed, one rotates (M3); +9 s grace, +11 s replay revokes the family incl. deeper chain links (M2, M10); no grace once the replacement is revoked (M11); expired/unknown/missing → 401. |
| Cookies | **PASS** | `ngr_staff_at` HttpOnly Secure SameSite=Lax Path=/api Max-Age 900; `ngr_staff_rt` HttpOnly Secure SameSite=Strict Path=/api/auth/staff/refresh Max-Age 604800 (C2:L576, M7); logout clears both on their own paths. |
| Session kill | **PASS** | Deactivation (token_version++) kills access and refresh at once; change-pin bumps the version, revokes every RT row (M9, after adding a row-level assertion) and issues a fresh session after commit. |
| Forced PIN change | **PASS** | Seeded accounts reach only #23–#25 until they change PIN (403 `PIN_CHANGE_REQUIRED`); weak/same/malformed new PINs → 400 (M8 caught). |
| For P1 review | OPEN | (1) Per-phone lockout lets anyone who knows a staff number block that login for 5 min (C2's design; Counter can still use a logged-in device). (2) Lock state is in-process and lost on restart; an LRU spray of 10 000 phones could evict a lock (needs many IPs past the 10/m/IP tier and Cloudflare). (3) An access JWT stays valid up to 15 min after logout on a copied cookie; token_version is the kill switch. (4) `Secure` cookies in dev rely on browsers treating http://localhost as a secure context. (5) The "uniform 15ms jitter" reading in BD-62(e). |

### 2026-12-11 — P1 auth red-team review (Slice 2.3) — owner decision

| Item | Decision |
|---|---|
| Slice 2.3 entry, OPEN items 1–5 (per-phone lockout DoS, in-process lock state, 15 min access token after logout, `Secure` cookies on http://localhost in dev, BD-62(e) timing reading) | **ACCEPTED by the owner** ("Accept, start 2.4"). Routes that trust the staff JWT may proceed. Items 1–2 are revisited if the api ever runs more than one process. |

### 2026-12-11 — Slice 2.4 command bridge, Class A/B idempotency (BD-63) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| Idempotency-Key input | **PASS** | Class A/B routes refuse a missing, empty, non-UUID, UUIDv7, braced or over-long key with 400 before parsing the body; other routes ignore it (`bridge.test.ts`; M2 caught). |
| Replay confusion | **PASS** | The hash binds route, actor, path params and canonical body: another route, order id, actor or body → 422 `IDEMPOTENCY_HASH_MISMATCH` (M1, M9 caught). |
| Secrets at rest | **PASS** | Session tokens are never written to `idempotency_keys.response_json`; only the session row ref (M4 caught); a replay mints a fresh token (M3). |
| Atomicity | **PASS** | Key + command + cookie rows in one transaction; a failing command or a missing minter leaves no key and no row; 5 concurrent duplicates → one commit (M8 caught). |
| Class B | **PASS** | No open transaction during the external call; client disconnect mid-call still completes Txn 2; ambiguous → 503 Retry-After 2 with the lease released; failed → key deleted. |

### 2026-12-11 — Slice 2.5 external adapters (BD-65) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| Secrets in transit / logs | **PASS** | Credentials only in request headers; the adapters log nothing; failure values carry only HTTP status and the vendor's error code (no body text, no message). |
| Ambiguous outcomes | **PASS** | Timeout, network error, 429, 5xx and unreadable 2xx bodies are all `unknown`, so Class B releases the lease instead of committing a guess (M1, M8, M14 caught). |
| Money on the wire | **PASS** | Rupee literals built from integer paise; UPI-only and the ₹5000 cap enforced before any call (RT-14; M3, M4, M6 caught). |
| Idempotent refunds | **PASS** | Deterministic UUID `x-idempotency-key` from refund_id; 409 = success (M2 caught). |
| Turnstile | **PASS** | Fails closed; strict `success === true` on HTTP 200; oversized/empty tokens never leave the process (M12, M13 caught). |
| Open | NOTE | Meta's error-body shape and 131042 were not verified against Meta's error reference; re-check before the 2.13 breaker. Real-vendor smoke tests (Cashfree sandbox, Meta test number) wait for credentials. |

### 2026-12-11 — Slice 2.3b staff auth v2 (BD-64, BD-66, migration 0008) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| Second factor for the Admin | **PASS** | A correct PIN yields only a challenge (no cookie); the session needs the WhatsApp OTP or a recovery code (`auth.pg16` "Admin WhatsApp OTP"; M6, M7 caught). OTP bound to its challenge (M25 caught), single use under a CAS (race test; M8 caught), 5 min, 5 tries (M9 caught). |
| Brute force | **PASS** | PIN, OTP, recovery and step-up failures share the Admin's RT-09 count and a correct PIN does not clear it (M23 caught); pairing codes are 40-bit, single-use, 10 min, 5 wrong per IP → 5 min lock (M13 caught). |
| Single device / kick-out | **PASS** | Login, verify, pair, PIN change and revoke bump token_version and revoke every open refresh token in one transaction; racing logins leave exactly one session; the old device's refresh says SESSION_REPLACED (M2, M3 caught). |
| Session lifetime | **PASS** | People: 7 d idle, 30 d absolute carried through rotation (M4, M5 caught); terminals: 30 d idle, renewed indefinitely by use. |
| Secrets at rest | **PASS** | OTPs, pairing codes and recovery codes are stored only as HMACs under HKDF sub-keys of OTP_ENC_KEY; tests assert the plaintext appears in no row and in no log line. |
| Terminals | **PASS** | COUNTER/KOT refused on #21 exactly like a wrong PIN (M1 caught), never forced to change a PIN (M17 caught), no PIN change (M24 caught); device DTOs never carry the placeholder phone or hash. |
| Abuse of the WhatsApp channel | **PASS** | ≤ 3 sends per challenge, 30 s cooldown, ≤ 10 per 24 h counted under the staff row lock (M10, M11, M12 caught); a WhatsApp failure is 503 OTP_SEND_FAILED and a recovery code still works (M22 caught). |
| Recovery codes | **PASS** | Shown once after an OTP step-up of its own kind (M20 caught); a set replaces the old one (M19 caught); each code works once (M18 equivalent: the in-transaction `used_at` CAS refuses a reuse even without the lookup filter). An expired challenge cannot be revived by a resend (M26 caught). `pnpm admin:reset-2fa` signs the Admin out and issues a new set. |
| Grants | **PASS** | `migration-0008.pg16`: app_runtime S/I/U/D on the two tables (DELETE for the 2.15 purge), app_backup SELECT, PUBLIC nothing; FKs NO ACTION. |
| Open | NOTE | The 2.12 SSE hub must subscribe to `staffAuth.onSessionsRevoked` and re-check every 60 s (BD-64(1)); the 2.15 purge removes challenges consumed or expired over 1 d. The 503 message text is Cashfree's ("Payment gateway…"): the Slice 3 client must show copy from `details.reason`. |

### 2026-12-11 — Slice 2.6a public checkout routes #1–#6 (BD-67) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| Price tampering | **PASS** | Bodies are strict (a `unit_price_paise` or `zone_id` in a body is 400); line prices, packaging, fees, MOV and tax come only from rows and `store_settings` (`checkout.pg16` "prices the cart from the database"; `contracts/checkout.test`). |
| COD-eligibility oracle (AT-07, RT-07) | **PASS** | 50 random phones (a third of them eligible returning customers) on `/details` get byte-identical bodies with no cookie; `cod_unlocked_via_cookie` needs a live, unrevoked `ngr_cust_sess` of the same, eligible phone (M1–M4 caught). |
| Zone check | **PASS** | `radius_m` from the row, haversine; a row failing `RadiusZoneGeojsonSchema` never matches (M13 caught); a pin outside is never rescued by manual verification (M12 caught); no pin only with `allow_manual_verify` (owner decision). |
| Inputs | **PASS** | Free text rejects C0/C1 controls at the schema and is sanitized again before storage (PRD §3.5; M15 equivalent: the executor also collapses whitespace); phones normalized (PRD §4.2); ids are UUIDs before SQL (bad id 400); all SQL bound. |
| State integrity | **PASS** | Every change is an SM1 command; pricing, stock and blocked checks run before the first transition (state unchanged on refusal); expired/ABANDONED is 410 on the database clock; a session stuck in ADDRESS_CHECK is recovered (M7–M9 caught). |
| Data exposure | **PASS** | #3 leaves out geometry and `allow_manual_verify`; #1–#3 carry no customer data; `CUSTOMER_BLOCKED` is the documented API:L140 answer. |
| Rate limits | **PASS** | #4 30/m/IP and #6 30/m/IP answer 429 on the 31st request (manifest cells through the registry). |
| Open | NOTE | 2.6b: session minters (`ngr_order_sess`, `ngr_cust_sess`), Turnstile on #9/#11, BD-26 before Cashfree, per-phone and global COD tiers, #12 ownership. Menu/zone caching waits for the 2.14 invalidation hooks. |

### 2026-12-11 — Slice 2.6b payment routes #7–#12 (BD-68) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| Cookies (C2:L577, BD-28) | **PASS** | `ngr_order_sess` 24 h and `ngr_cust_sess` 90 d are HttpOnly, Secure, SameSite=Lax, Path=/api; 256-bit random tokens, only SHA-256 stored; `ngr_cust_sess` only after a correct OTP (`payment.pg16` #9 "a returning phone with Turnstile" asserts no `ngr_cust_sess`, #10 "the right OTP"); expiry and revocation checked on every read (M10, M11, M14 in the commit body). |
| COD oracle / bypass (RT-07) | **PASS** | No bound cookie → Turnstile required, verified before the claim and fail-closed on errors (403); a cookie for another phone does not bind (M4); a first-time phone gets the UPI-only answer with **0** WA rows; caps `COD_VALUE_CAP_EXCEEDED` / `OPEN_COD_LIMIT_REACHED` (M8). |
| Rate limits (RT-07) | **PASS** | #9: 6th/h from one IP, 4th/h for one session phone (new registry `phoneOf`), 81st/h overall → 429. |
| IDOR (#12) | **PASS** | Another session's attempt is 404, no or expired cookie 401, staff any (M6, M7). No PII in the answer (status, order id, G2 status token). |
| Money integrity | **PASS** | Frozen total recomputed from rows at selection; stale menu version, menu change or zone edit → 409 `PRICE_OR_ZONE_CHANGED` (M2, M3); GST always inclusive whatever `tax_config` says (owner, M9); amount sent to Cashfree = frozen total. |
| External-call safety (BD-26, Class B) | **PASS** | Extension runs first: an expired session makes **0** Cashfree calls (M1); ambiguous → 503 and the identical retry reuses the same attempt (M13); definite failure → attempt FAILED and the key freed; G1 `return_url` asserted through the real adapter. |
| Inputs | **PASS** | Strict bodies (`menu_version` int, `turnstile_token` ≤ 2048, OTP exactly 6 digits), UUID params before SQL, all SQL bound, cookie tokens > 256 chars not looked up. |
| Open | NOTE | 2.7: #12 live Cashfree sync, `order_view_sessions.order_id` bound on capture, the webhook path for `INITIATED` attempts left by an ambiguous create. |

### 2026-12-11 — Slice 2.7 Cashfree webhook #80, cf-recon, #12 live sync (BD-69) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| Webhook authenticity (C2:L506) | **PASS** | Base64 HMAC-SHA256 with the client secret over `timestamp + exact raw bytes`, constant-time compare, checked in `preParsing` before any JSON parse; bad, missing, hex-encoded, other-key, other-body and non-numeric-timestamp signatures are 401 `INVALID_SIGNATURE` with nothing written (`cf-webhook.pg16`; W1, W2). |
| Replay / amplification (RT-18a) | **PASS** | Read-only dedup pre-check before any lock or call: a duplicate (even re-signed and stale) makes **0** Cashfree calls (W3); the in-transaction `ON CONFLICT DO NOTHING` serialises concurrent duplicates (3 at once → one order). |
| Stale / future-dated (Invariant 2) | **PASS** | > 5 min either way → exactly one `GET /pg/orders`; the event applies only if Cashfree's state agrees; unreachable → 503, nothing written (W4, W5, W10). |
| Money integrity (Invariant 4) | **PASS** | Amount from the decimal text, ≤ 2 decimals, compared by the guard; ±1 paisa creates no order; a reused `cf_payment_id` (23505) is a typed refusal, not a 500 (W8); late capture → one refund row. |
| Lost-event safety | **PASS** | Deterministic refusals are acknowledged (no retry storm, W7); transient errors and an attempt still INITIATED (payment before #7's Txn 2) answer 503 so Cashfree retries (W6). |
| Recon (Invariant 2) | **PASS** | Acts only on an understood Cashfree answer; expiry needs Cashfree EXPIRED/TERMINATED **and** the attempt's own expiry (R2); PAID only from PENDING (R1); create-error only on a definite 404 (R3). |
| IDOR (#12) | **PASS** | Ownership before any Cashfree call; terminal attempts never call out (P1). |
| Secrets / config | **PASS** | `CASHFREE_WEBHOOK_SECRET` removed; the client secret stays in the production placeholder check (`config.test`). |
| Open | NOTE | `tools/sign-cf-webhook.mjs` (DX §6) is not built yet: it must sign with the client secret. The owner's untracked `docs/09_production_deployment_runbook.md` still lists `CASHFREE_WEBHOOK_SECRET` (owner to update). Server entry must start the cf-recon worker (2.16). |

### 2026-12-11 — Slice 2.8a customer tracking #13, #14, #16, #17 (BD-70) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| Token reads leak nothing (G2, RT-19c) | **PASS** | #13 and the `?t=` receipt contain no phone, name, address or PIN (asserted on the raw body); `status` mirrors `public_stage` so PRINTER_KOT never shows a kitchen state (O2). |
| Token oracle | **PASS** | Unknown order, missing, wrong, over-long, other order's token: one identical 404 (O1); SHA-256 then constant-time compare (BD-36). |
| PIN IDOR (RT-19b, C2:L578) | **PASS** | Only the order's own `ngr_order_sess` or a `ngr_cust_sess` of the order's phone; `?t=`, staff, forged, revoked, other checkout/phone and unknown orders → same 403 (O5–O7); rotated PIN served after 2× resend and accepted by the keypad (AT-02); dead assignments never serve a PIN (O8); `Cache-Control: no-store` (O15). |
| Receipt shapes (BD-R22/R23) | **PASS** | Customer block only for COUNTER/ADMIN or `?t=` + this order's cookie (O9); KOT/rider sessions ignored; statutory BILL OF SUPPLY / GSTIN rules (O10, O11). |
| Rating integrity | **PASS** | One guarded UPDATE: 5 concurrent → one 201; window 7 d from `delivered_at` (O13); note sanitised (O14); strict body (unknown keys, tags enum/max 4/unique, note ≤ 300, control chars) → 400 with nothing written; CSRF Origin required. |
| Open | NOTE | #15 (WhatsApp re-login) and the customer account routes are 2.8b. |

### 2026-12-11 — Slice 2.8b WhatsApp re-login #15 and customer account routes (BD-71) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| Re-login proof (C1:L552) | **PASS** | Turnstile fail-closed first (C1), then `?t=` (C2), then the code (C5); only the order's phone is ever messaged (C3); a code sent to WhatsApp unsuccessfully is never kept (C4); the minted `ngr_order_sess` is bound to that order (C6) and opens #14. |
| OTP brute force | **PASS** | 6 digits, HMAC only in memory, 5 min (R1), single use (R3), 5 wrong tries (R2), newer replaces older; the 3/h/ph tier counts every attempt; bounded map (R4). |
| Phone / order oracles | **PASS** | Same 202 for any phone; same 404 for any bad token. |
| Account IDOR | **PASS** | A-11 lists only `customer_id` of the session (C9) with a validated keyset cursor (C10, C11); #20 deletes only the owner's address (C19); A-10 masks the phone (C7), COD eligibility honours the block (C8). |
| Logout | **PASS** | Revokes the customer session (C12), ends the order-cookie session (C13), clears both cookies; CSRF Origin required. |
| Saved addresses | **PASS** | ≤ 3 newest first (C14, C15), row lock against lost updates (C16), zone required (C17), text sanitised (C18). |

### 2026-12-12 — #15 rate-limit split and Admin OTP resend lock (BD-72) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| WA billing cap on #15 | **PASS** | Still 3 sends/h per normalised phone; the 4th is 429 and unsent, also after 5 code checks; `otp: null`, `""`, `0`, `[]` or `"12345"` is a 400 and sends nothing (mutant L3 killed). |
| Code guessing on #15 | **PASS** | 5 wrong tries burn the code; 10 checks/h per phone across codes, the 11th 429 even with the right code (mutants L1, L2 killed). |
| RT-09 on A-14 resend | **FIXED** | Before: a locked Admin could still make the server send a fresh code (200, red test). Now 429 `AUTH_LOCKED_COOLDOWN`, no send, challenge row unchanged (mutant L5 killed). |

### 2026-12-12 — P2 money-path and customer-PII audit over 2.6a–2.8b, and BD-73 fixes — branch `main`

| Check | Result | Evidence |
|---|---|---|
| Server pricing, zone check, Class B lease, #12 IDOR | **PASS** | Read with file:line; no client price accepted; `uq_one_captured_checkout`, `orders.checkout_session_id UNIQUE`, `uq_one_refund_per_attempt`. |
| Webhook HMAC, dedup, amount, late capture | **PASS** | Raw-body HMAC, constant time; a mismatch never creates an order; a late capture makes one `REFUND_DUE` row and a cf-refund job, never an order. |
| Tracking and account PII (#13–#20) | **PASS** | No PII or PIN through `?t=`; #14 cookie-only; kitchen stages hidden in PRINTER_KOT. |
| Open-COD cap (RT-07) | **FIXED (BD-73)** | Two simultaneous checkouts of one phone both got a COD order (8 of 8 runs); now exactly one, on #9, #10 and #11. |
| Unconfirmed Cashfree create (RT-03) | **FIXED (BD-73)** | A new key gave 409 on #7 and 500 on #8 and the attempt never settled; #8 now resumes it. The cookie rule was checked against a leaked sid: no session once a payment session was handed out. |
| Owner decision | **OPEN** | (1) A failed try then a success on the SAME Cashfree order is refunded with no order (C1:L228, L233 as written). (2) `order_expiry_time` is sent as 22 m; C1:L225 and C2 §7.2 say 10 m. (3) An amount mismatch is only logged: no refund, no staff alert. |
| Unbuilt | **OPEN** | `REFUND_STATUS_WEBHOOK` is acknowledged and dropped, and no plan row owns it; WA #2 for an order-less late capture (BD-58, 2.13); `turnstile_token` on #6 (BD-R20); workers start in 2.16. |
| Low | **OPEN** | No `Cache-Control: no-store` on #16 full and A-11; #10 honours the shown price instead of 409 `PRICE_OR_ZONE_CHANGED` (C1:L187); a late webhook that never arrives leaves a TERMINATION_PENDING capture unrefunded (accepted, BD-69 g). |

### 2026-12-12 — Slice 2.9 thermal slips and print-agent WSS #84 (BD-74) — branch `main` — awaiting P3 review

| Check | Result | Evidence |
|---|---|---|
| S1 authentication | **PASS** | Missing, malformed, over-long, unknown, inactive and expired tokens get 401 before any upgrade; a plain GET with a good token is 400; a third device is 429, checked again when the socket attaches. A token switched off or expired while connected is closed (4401) on the next ping or heartbeat and its frame is not recorded (`print-wss.pg16`). |
| S2 PII on kitchen slips | **PASS** | The KOT renderer's input type has no customer fields. Notes and cancel reasons that hold the phone's 10 digits or a whole name/address value are withheld and the Counter is alerted; the finished slip is scanned again before it is stored (`kotPrivacy.test`, `slips.pg16`, end-to-end KOT without the customer's name). `print_job` events carry refs and codes only. |
| S3 CSRF / cross-site | **N/A** | The socket needs an `Authorization` header, which a browser page cannot set on a WebSocket; no cookie is read. |
| S4 SQL | **PASS** | Parameterised `sql` only. |
| S5 ESC/POS injection | **PASS** | All text passes `toThermalAscii`; ESC, GS, NUL, TAB and newline in customer text never reach the byte stream (`slips.test`). |
| S6 race / replay | **PASS** | 50 races of claim + ACK against a Counter cancel: no deadlock, a sent KOT always gets its cancel slip, an unsent one never prints. Repeated, unknown, wrong-printer and out-of-state answers change nothing. Each job goes to one socket. |
| S7 secrets | **PASS** | Tokens stored as SHA-256, never logged (asserted on the captured log). Bad frames are logged without content; `PRINT_FAIL.detail` is dropped. |
| S8 resource limits | **PASS** | 16 KiB frames (1009), 100 unprocessed frames (1008), 2 devices, no compression, ping 20 s / pong 10 s. |
| Owner review (P3) | **OPEN** | Phone masked on the bill; `NOT SET` for an empty FSSAI/GSTIN; BD-59 refinement: printed-anyway text is not treated as a leak. |
| Unbuilt | **OPEN** | 90 s KOT alert and `OVERLAY_SYNC` (2.13); device-token provisioning (Slice 3); the live screens need the SSE hub (2.12). |

### 2026-12-12 — P3 passed; Cashfree expiry and editable slip template (BD-75) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| P3 print + PII review (2.9) | **PASS** | Owner approved the masked phone on the bill and the BD-59 relaxation on 2026-12-12. The payment box uses `*` on every side, checked on the raw bytes (`slips.test`). |
| Payment window | **FIXED** | Cashfree got 22 min; now 10 min (checkout) and 5 min (doorstep), while our attempt keeps 22 min (`cashfree.test`, `payment.pg16` through the real adapter). **Sandbox check of both values is still open.** |
| S5 template text into ESC/POS | **PASS** | Refused on save unless printable ASCII; sanitised again when drawn (`settings.test`, `slips.test`). |
| S2 KOT stays free of prices and customer data | **PASS** | Template text with a price or phone number is refused on save and ignored on print; the finished slip is still scanned (`settings.test`, `print-wss.pg16`). |
| Statutory lines cannot be edited away | **PASS** | No switch exists, unknown keys are refused, and template text cannot repeat FSSAI, GSTIN, document type or payment instructions. |
| Printer routing | **PASS** | On two real TCP printers: KOT and cancel slip on the kitchen printer only, bill on the counter printer only; wrong-printer mutants caught. |

### 2026-12-12 — Slice 2.10 staff order, rider, refund and availability routes #26–#39 (BD-76) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| S1 authorization | **PASS** | Route roles come from the manifest; #28 also checks the event against the C1 rows (Counter `ADMIN_DISCRETIONARY_REFUND` → 403, KOT cannot accept, Counter cannot cook). `INSTANT` with a Counter token is 403 before anything is written or sent. A rider can switch only their own duty (`staff-orders.pg16`; a mutant of each check was caught). |
| S2 PII to the kitchen | **PASS** | KOT answers on #26, #27 and #28 are built from their own field list: no name, phone, address, rider, price or status token anywhere in the body. A note naming the customer is withheld and flagged. |
| S2 PII at rest | **PASS** | The stored replay answer of #28 holds the order id only. A typed reason naming the customer is not written to the append-only event log. |
| S4 SQL / input | **PASS** | Parameterised `sql` only (one table name, from a constant list); strict bodies, unknown keys refused; amounts bounded to int4; NUL and control characters refused. |
| S3 CSRF | **PASS** | Origin and media type are checked by the registry before the body is read, as on every staff route. |
| S6 refunds | **PASS** | Two parallel clicks → one `REFUND_INITIATED`; Cashfree 409 counts as sent; a refusal and an unknown outcome both stay retryable; no second send is queued after a successful call; rows moving after Cashfree accepted → 503, recovery job, next click finishes (was a 500, found in this pass). |
| S6 cash tally | **PASS** | Two parallel settlements → one 201, the other `NOTHING_TO_SETTLE`; a changed total is refused; a gap needs a note; DISPUTED cash and doorstep UPI are excluded. |
| Wrong collection | **PASS** | A bill reprinted after COD was collected says `COD - PAID - DO NOT COLLECT`. |
| Mutants | **PASS** | 29: 28 caught (two after adding the missing assertion), 1 equivalent (the print queue refuses a bill on the kitchen printer as well). |
| Unbuilt | **OPEN** | The `cf-refund` worker, the sweep for a `REFUND_DUE` row whose job was lost, and the 30-minute `REFUND_FAILED` reminder (BD-R11) are 2.13; live screens need 2.12. |

### 2026-12-12 — Slice 2.11 Delivery Boy routes #40–#49 (BD-77) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| S1 authorization (IDOR) | **PASS** | All eight actions, tried by another rider (403), the Counter (403) and with an unknown bag (404), change nothing. #40 and #41 are keyed on the signed-in rider; another rider's bag, phone or id never appears (`delivery.pg16`). |
| S1 revoked rider | **PASS** | Every late action is 409 `ASSIGNMENT_REVOKED` whatever version it sends, also when the bag is taken back while Cashfree is answering; no cash is recorded. |
| S2 PII | **PASS** | The PIN, its hash and ciphertext and the status token are in no answer. History has no customer data. A failure reason or cash note naming the customer is not written to the event log. |
| S3 CSRF / S8 limits | **PASS** | Registry defaults; the QR and cash-switch routes are 20/min per rider (the suite itself hit it). |
| S4 SQL / input | **PASS** | Parameterised `sql` only; strict bodies. An amount in any body is refused: the cash is always the settlement's. |
| S6 money | **PASS** | Two cash taps → one ledger row; two QR taps → one attempt; a resent wrong PIN is not a second try; the offline sync replays its answer. Cash and QR cannot both be kept: paid first → captured, paid later → refunded, unreadable → no cash. |
| S7 secrets | **PASS** | The Order Pay call carries the payment session only, not the client id or secret; the answer must be a PNG data URL (`cashfree.test`). |
| Found in this pass | **FIXED** | Recon would have moved an unseen doorstep attempt to `PENDING`, so the rider could neither show a QR nor open another one. |
| Mutants | **PASS** | 28 mutants: 26 caught (two after adding the missing assertion: another rider's history, a cash note with a phone number), 1 equivalent (Txn 2 checks the QR state again), 1 showed a duplicate check, which was removed. |
| Unbuilt | **OPEN** | Cashfree server-to-server access for the QR (owner, before launch); sandbox check of the QR call; sweep of unseen `INITIATED` attempts (2.13); live screens (2.12). |

### 2026-12-12 — Hosted doorstep checkout and public lookup A-23 (BD-78) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| S1 public access | **PASS** | A-23 opens only a doorstep attempt that was shown to a rider. An unknown id, a checkout attempt and an unshown QR are the same 404. It can only lead to paying that order. |
| S2 PII | **PASS** | The strict response has the payment session, amount and expiry only; the QR address has the attempt id only (`delivery.pg16`). |
| S6 money | **PASS** | Paid but not yet reported → settled once by the normal recon path. After expiry, cash or a failed try the page is closed. A failed try also closes the Cashfree order, so a second try is not paid into a closed attempt. |
| S8 limits | **PASS** | 30/min per IP; only a `PENDING` attempt costs a Cashfree call; `no-store`. |
| S3 / S4 / S7 | **PASS** | Read by GET, no cookies; the id is validated as a UUID and passed as a parameter; no Cashfree credential leaves the server (a payment session is made for the browser). |
| Found in this pass | **FIXED** | An open order returned without its session showed the customer "closed"; now it asks to retry. |
| Mutants | **PASS** | 10: all caught (one after adding the missing return-page assertion). |
| Unbuilt | **OPEN** | The `/pay/doorstep` page (Slice 3): until then the hosted QR opens nothing. Cashfree sandbox run and domain whitelisting before launch. |

### 2026-12-12 — Slice 2.12 live staff screens #83 (BD-79) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| S1 authorization | **PASS** | Every role against every channel: own portals only, 403 otherwise, 401 without a session. A rider receives only orders they hold and their own assignment rows; after a reassignment they see their own `REVOKED` and nothing later (`sse.pg16`). |
| S1 ended sessions | **PASS** | New login and logout close that person's streams within a second and nobody else's; revoked while opening → 401; a change made straight in the database is caught by the re-check. |
| S2 PII | **PASS** | Payloads pass the strict contract schemas; a staff event with an extra field is dropped and its value is not logged. The raw bytes of all five screens for a full order hold no name, phone, address, UTR or status token. |
| S3 CSRF | **PASS** | Read-only GET, `SameSite=Lax` cookie, no CORS header: another site cannot read the stream. |
| S4 SQL / input | **PASS** | Parameterised only; channel is an enum, unknown or repeated query keys → 400; `Last-Event-ID` must be a BIGINT in digits. |
| S6 races | **PASS** | AT-01 end to end; events committed while a screen opens arrive exactly once in both interleavings; swapped or lost commit signals cannot skip an event. |
| S8 limits | **PASS** | 20 streams, 4 per person (oldest replaced), 64 KB slow-reader cut-off, bounded queue while opening. |
| Found in this pass | **FIXED** | A live read that began before a replay could finish after it and send the same events twice. Logout did not signal the revoke. A first screen got events from before it connected as live ones while any other write transaction was open. |
| Mutants | **PASS** | Mutation check: every seeded fault that changes behaviour is caught (survivors of the first run got stronger tests and were re-run); one is equivalent (revoke with the new session's own version). |
| Unbuilt | **OPEN** | Place in the 12 s SIGTERM drain (2.16); load test with 20 screens on staging (AT-13). |

### 2026-12-12 — Slice 2.13a WhatsApp sending, Meta webhook #81/#82, dev routes (BD-80) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| S6 webhook signature | **PASS** | HMAC-SHA256 over the exact bytes, constant time, before the JSON is parsed. Missing, unprefixed, altered, other-secret and empty signatures → 401 and nothing written (`wa-dispatch.pg16`). The GET token is compared as digests; the challenge must be plain letters and digits, so it cannot carry HTML. |
| S6 replay / race | **PASS** | A repeated call changes nothing. Three workers on one message send once. Two billing failures at the same moment block once. A status that arrives before our own bookkeeping is applied. |
| S7 secrets | **PASS** | The stored row holds ciphertext until the message is accepted or final, then `[REDACTED]`; the status link is never stored. No PIN, token or phone in any captured log line; Meta's error text is not logged. |
| S2 PII | **PASS** | `STAFF_ALERT` has the order id and code only; the strict schema refuses extra fields. |
| S1 dev routes | **PASS** | Registered only outside production and only with the mock adapter; 404 on a production build of the app. |
| S4 SQL / input | **PASS** | Parameterised only; malformed statuses are skipped, not trusted; ids over 256 characters are ignored. |
| S8 limits | **PASS** | 1 MiB on this route only; the early-status wait is at most 1.2 s per call. |
| Found in this pass | **FIXED** | The mock reused message ids after a restart, and the UNIQUE column refused the next message. |
| Mutants | **PASS** | 26 mutants: 21 killed at once, 4 after stronger scenarios (a stalled worker's late answer, two billing failures with the flag row present, `read` without `delivered`, a message the adapter refuses to build). The 26th, without the `webhook_events` row, is equivalent: the C1 state table already refuses a repeat. |
| Unbuilt | **OPEN** | Re-queue of a `PENDING` row whose job was lost (2.13b); workers start with the server in 2.16; a real Meta test number before launch. |

### 2026-12-12 — Slice 2.13b refund worker, refund webhook, timers, Counter PC alarm (BD-81) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| S6 no double refund | **PASS** | One `refund_id` per payment is sent on every try; `409` counts as accepted. Three copies of the webhook and a look at the same moment confirm once (`cf-refund.pg16`). |
| S6 forged or replayed refund news | **PASS** | The #80 signature check covers it (401). A wrong order or amount, or an unknown refund, changes nothing. Older than 5 min: Cashfree's live record decides; a replay of a handled event costs no Cashfree call. A closed refund cannot be re-opened. |
| S6 timers vs payments | **PASS** | 50 races of two timer rounds and recon against the capture webhook: no deadlock, no lock timeout, every payment makes the order or is refunded once, and both sides won some (`sla-timers.pg16`, BD-52(b)). |
| S1 authorization | **PASS** | INSTANT is recorded only for a refund an Admin clicked (#33 checks it). Timers act as `SCHEDULER` through the C1 rows only; no status is written directly. |
| S2 PII | **PASS** | `STAFF_ALERT`, `KOT_PRINT_ALERT` and `OVERLAY_SYNC` carry ids, codes and counts only. |
| S4 SQL | **PASS** | Parameterised; the one dynamic table name comes from constants in the file. |
| S7 secrets | **PASS** | Only Cashfree's error code is stored or logged, cut to letters and digits. |
| Found in this pass | **FIXED** | (1) The kitchen alarm went quiet when the unprinted slip was skipped as stale. (2) An INSTANT refund could never be recorded if the Admin's role had changed. (3) #33 answered 409 for a refund Cashfree confirmed during the click. Each had a failing test first. |
| Mutants | **PASS** | 37 mutants: 31 killed at once, 2 after stronger scenarios (a row that moves under the webhook, an override cleared early), 4 equivalent (a timer pre-filter loosened, where the FSM guard refuses the same rows). |
| Unbuilt | **OPEN** | Workers start with the server, and the 12 s drain, in 2.16; Cashfree sandbox check of the refund calls before launch. |

### 2026-12-12 — Slice 2.14a admin menu, photo upload, import, zones (BD-82) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| S1 authorization | **PASS** | All 15 routes answer 401 without a session and 403 to the Counter (`admin-menu.pg16`). The upload checks the role before it reads the body. |
| Upload (RT-18b, AT-11) | **PASS** | 2 MiB passes, one byte more is 413. PNG, wrong RIFF size, a script or an unknown chunk behind the image, no image data, a cut-off file and an empty file are 415. Two files, another field, no file and a broken body are 400. Nothing is written in any of these cases. The stored name never comes from the client (`../../evil.php` is ignored). |
| Serving photos | **PASS** | Development only: `image/webp` and `nosniff`; path tricks answer 404. |
| S3 CSRF | **PASS** | JSON routes still need the JSON content type and our origin; multipart is accepted on #63 only. |
| S4 SQL | **PASS** | Values are bound. Column names in an edit come from the strict schema; table names from constants. |
| Input | **PASS** | NUL, printer control codes and blank names are refused in edits and in the import file; prices are whole paise up to ₹5,000. |
| S6 replay and races | **PASS** | The same import click twice answers the stored result and changes nothing. Eight rounds of six simultaneous edits never leave two defaults or no portion. Three imports at once end as one whole file. |
| Found in this pass | **FIXED** | (1) An import met a hand-made default portion with a 500. (2) An import without a photo name wiped the uploaded photo's name. (3) A NUL in an import file was a 500. (4) A category name already in use was a 500. (5) `DELETE` without a body was a 400 on every route. (6) A long wait for a row was a 500. (7) The import held the menu for seconds, and three at once failed on a busy machine (found by the first full gate); it now takes one statement per level. |
| Mutants | **PASS** | 39 mutants: 35 killed at once, 3 after stronger scenarios (two edits held at the same row, crumbs behind an image, who edited a zone). 1 not reproduced by a test: the key order of dishes inside one import statement, kept as a guard against two imports that share dishes but no category. |
| Unbuilt | **OPEN** | Cloudflare R2 storage for photos (Slice 4); until then production uploads answer 503. |

### 2026-12-12 — Cookie access to #13 and #17 (BD-83) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| S1 IDOR | **PASS** | No cookie, another customer, another checkout, a signed-out session, a staff session and a forged cookie are all 404 on both routes; a wrong or empty `?t=` is 404 even with the right cookie (`tracking.pg16`). |
| S2 PII | **PASS** | The #13 body with a cookie has no name, phone, address or PIN. `no-store` is set. |
| S3 CSRF | **PASS** | #17 still refuses a request without our origin or with another content type (registry, `tracking.pg16`). |
| Mutants | **PASS** | 3 of 3 killed: ownership not checked, an empty `?t=` rescued, a wrong `?t=` rescued. |

### 2026-12-14 — Slice 2.14b store hours, staff, settings, print agent tokens (BD-84) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| S1 authorization | **PASS** | All 16 routes answer 401 without a session and 403 to a rider; the Counter gets only A-3, #52 and #53 and 403 elsewhere; reads are `no-store` (`admin-store.pg16`). Each staff change locks every active Admin and refuses a caller who stopped being one (401). Nobody changes their own role or PIN here or deactivates themselves; two Admins removing each other at once leave exactly one (3 rounds). |
| Sessions and sign-in | **PASS** | A new PIN, phone or role, and deactivation, raise `token_version`, revoke refresh tokens and void half-finished sign-ins; a role change and deactivation also delete recovery codes. A sign-in whose PIN was checked before the PIN or account changed gets `INVALID_CREDENTIALS` and no session or WhatsApp code, for a rider and an Admin (held row lock). A code sent before deactivation does not open the account after a re-hire. `admin:reset-2fa` needs the phone when there are two Admins (`devices.pg16`). |
| S2 PII | **PASS** | A-4 never returns a token or its hash, and the token is never logged. Staff logs carry ids and changed field names only. `RIDER_DEACTIVATED_WITH_BAGS` carries order ids, no customer data. |
| S3 CSRF | **PASS** | JSON routes still need the JSON content type and our origin (registry). |
| S4 SQL | **PASS** | Values are bound. Column names in a staff edit come from the strict schema; settings keys from a fixed list, written in key order. |
| S5 printer text | **PASS** | Names go through `menuText` (control codes refused); bill and KOT text through printable-ASCII `line` (Telugu and prices on the KOT are refused). |
| S6 races | **PASS** | Six override taps at once leave exactly one in force. Week saves queue on a table lock. A role change and a bag assignment lock the same rider row. |
| S7 secrets | **PASS** | Device tokens are 256 random bits, shown once, stored as SHA-256; switching one off hangs up the live agent within 2 s, not at the next 20 s heartbeat. |
| S8 Argon2 | **FIXED** | #68 and #69 hashed new PINs outside `Semaphore(2)`. With the queue held full both now answer 429 `Retry-After: 2` and save nothing; the test failed before the fix. |
| Mutants | **PASS** | 19 planted faults: 16 caught at once (3 rewritten after they failed to compile), 2 after stronger tests (a code from before deactivation used after a re-hire; the hang-up timed at 2 s), 1 equivalent (settings read without the key filter: the answer is built from the known keys only). The S8 fix was proven the same way. |
| Unbuilt | **OPEN** | The owner should confirm BD-84 (e) re-hiring by phone, (h) the sign-in re-check and (i) the reset-2fa phone argument. |

### 2026-12-14 — Slice 2.14c reports, ratings, health, refunds list, customers (BD-85) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| S1 authorization | **PASS** | All 7 routes answer 401 without a session and 403 to a rider; the Counter gets only A-7 and 403 elsewhere; reads are `no-store` (`admin-reports.pg16`). |
| S2 PII | **PASS** | A-7 carries no customer data (asserted: no phone digits, no name). A-8 is a POST, so a phone never sits in a URL or access log; its log line has the staff id, the lookup kind and the customer id only (asserted: the phone is not in the logs). A-8 shows a masked phone; an erased customer shows no name or phone and cannot be found by phone. #75 shows the full phone of low ratings to the Admin only, for the call-back (BD-85 d), and nothing for an erased customer. A-26 writes an event with no order and no PII: a reason that names the customer or holds a phone is stored as `WITHHELD - CUSTOMER DETAILS` (BD-76 c), and metadata is the event name only. |
| S3 CSRF | **PASS** | A-8 and A-26 still need the JSON content type and our origin (registry). |
| S4 SQL | **PASS** | Every value is bound; the only `sql.ref` names are fixed column names in the code. Report ranges are capped at 366 days and refused when reversed. |
| S5 CSV injection | **PASS** | #74 puts `'` before any text cell starting with `=`, `+`, `-`, `@`, tab or CR, and quotes per RFC 4180; numbers such as `-0.20` stay numbers (`csv.test`). The file name is built from validated dates only. |
| S6 races | **PASS** | A-26 locks the customer row (rank 7) and writes one event per real change: repeating the same value writes nothing. The A-7 cursor is the A-11 microsecond keyset, so pages never repeat or skip rows created in the same instant. |
| Mutants | **PASS** | 19 planted faults: 17 caught, 2 equivalent (#73 without the refund status filter: only the confirm transition sets `confirmed_at`, `machines/refund.ts:37`; A-8 by phone without the erased filter: erasure replaces the phone). |
| Open | NOTE | BD-85 (c): the accountant should confirm the GST CSV columns, and how credit notes for refunds are wanted. |

### 2026-12-14 — Slice 2.15 DPDP erasure #76, retention, rollup, digest (BD-86) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| S1 authorization | **PASS** | #76 answers 401 without a session and 403 to the Counter; Class A, 10/m/user (`anonymize.pg16`). The worker has no route. |
| S2 erasure completeness | **PASS** | After #76, no text, varchar, array or JSON column of any table in `public` holds the old phone (BD-25 test rule): customers, orders (name, phone, address, rating note, special instructions), checkout sessions, COD OTPs, customer and order view sessions, outbox, print payloads. GST columns, display code, dates and payment mode are unchanged (CGST s.36). The customer's cookie stops working at once. |
| S2 PII in events and logs | **PASS** | The erasure event has no order, metadata is the event name only, and a reason that names the customer is stored as `WITHHELD - CUSTOMER DETAILS`. The digest holds ids, order codes and amounts, no phone (asserted). Worker logs carry counts and ids. |
| S6 races and partial failure | **PASS** | Locks ascend (BD-07b); nothing is written before the last check, so a refusal changes nothing. Two Admins at once: one 200, one 409. An order committed while the erasure waits for the customer row: 409 `VERSION_CONFLICT`, nothing half done, and the retry erases that order too. A customer with an order open or a checkout still live is refused (no stranded rider, no paid order without details). |
| Retention | **PASS** | Each C2:L580 window tested on both sides of its boundary; a refresh token still in use is kept however old (devices: 30 d idle); a rotated chain is deleted oldest first without `23503`; a second run the same night changes nothing; batches of 2 in the test. |
| S4 SQL | **PASS** | Values are bound; table names in the batch helpers are fixed strings in the code. |
| Mutants | **PASS** | 27 planted faults, all caught; 3 only after the tests gained print jobs (the test orders had none, so the print-payload checks were empty). |
| Open | NOTE | The 2.16 server entry must call `startMaintenance` after pg-boss starts. The digest is read in #77; no WhatsApp to the Admin until a template exists (Slice 4). |

### 2026-12-14 — Slice 2.16 server entry and 12 s drain (BD-87) — branch `main`

| Check | Result | Evidence |
|---|---|---|
| Grants | **PASS** | Owner-approved: the migrator grants `app_runtime` USAGE on `bvr_meta` and SELECT on `bvr_meta.schema_migrations` only. `migrate.pg16` asserts no INSERT, UPDATE, DELETE or TRUNCATE and no CREATE on the schema; applied to the dev DB with `db:migrate` (0 migrations, grants only). |
| Start-up refusals | **PASS** | A build whose migration is missing or changed in the ledger refuses to start and names the versions (`drain.pg16`). A bad configuration names the variables and rules, never the values (zod `reportInput: false`; seen live: `JWT_SECRET: must be 64 hex characters`). An unreachable database fails the start and leaves nothing open. |
| Drain | **PASS** | Over a real listener: readyz 503 before the listener closes; `SERVER_RESTART` with `retry: 1500` to an SSE client; close 1001 to the print agent; a request held by a table lock finishes with 200 after the drain began; pg-boss stopped; no connection of the server left in `pg_stat_activity`; exit 0. A request that never ends is cut at the hard deadline (exit 1). A second signal does not start a second drain. |
| Crashes | **PASS** | `uncaughtException` and `unhandledRejection` log `fatal` with the error name and message only (no request data), drain, and exit 1 even when the drain itself succeeded; systemd restarts the process. No Sentry until Slice 4 (owner). |
| Smoke | **PASS** | `dev:api` (built `server.js` with `.env.example` mocks, dev DB on 5433, throwaway secrets): `/api/healthz` and `/api/readyz` `{"status":"ok"}`, `/api/store/availability` 200, no error lines. |
| Mutants | **PASS** | 10 planted faults, all caught; the pool-close fault only after the test counted real connections instead of trusting the server's own flag. |
| Open | NOTE | On Windows a signal sent to another process ends it without a drain, so the drain is proven in-process; on the Linux server systemd sends SIGTERM. The systemd unit (`TimeoutStopSec` ≥ 12 s) is Slice 4 infra. |

### 2026-12-14 — Slice 2 exit audit (read-only) and fixes (BD-88) — branch `main`

Read-only audit over `packages/{contracts,db,fsm}` and `apps/api` before Slice 3: no P0. Two P1s and three P2s, fixed here with red-first tests.

| Check | Result | Evidence |
|---|---|---|
| Route policy (G3, CSRF, idempotency, PIN change) | **PASS** | Policies come from the manifest and addendum rows (`registry.ts`); the role sweep now covers all addendum rows with roles (`guards.test`), and the real server entry registers every route (`drain.pg16`). |
| Class B (no external call inside a transaction) | **PASS** | Cashfree calls run in the Class B call step (#7, #8, #11, #33); OTP sends, webhook GETs and recon run with no transaction open. |
| Webhooks | **PASS** | Raw-body HMAC in constant time before parsing; dedup before the stale GET (RT-18a); unlocked pre-lookup (RT-11a); exact two-decimal amounts. |
| #6 Turnstile (RT-07, BD-R20) | **FIXED (P1)** | An optional token is verified when sent, fail closed; before, a client sending one got 400. |
| #10 price change (C1:L187) | **FIXED (P1)** | A menu or zone change after the OTP was sent is 409 `PRICE_OR_ZONE_CHANGED`; before, the COD order was placed at a price never shown. |
| `no-store` on #16, A-10, A-11 | **FIXED (P2)** | Asserted in `tracking.pg16` and `customer.pg16`. |
| Erasure completeness | **FIXED (P2)** | `checkout_sessions.special_instructions` is cleared by #76 and the 30-day scrub (`anonymize.pg16`, `retention.pg16`). |
| PII and errors | **PASS** | No personal data or PIN in `?t=`, KOT slips, the `kot` SSE channel or event metadata; responses carry catalog text only; logs redact cookies, OTP, PIN and phone fields. |
| Uploads and CSV | **PASS** | #63 ≤ 2 MB and WEBP magic bytes; CSV cells starting `= + - @ tab CR` are neutralised. |
| Open | NOTE | Accepted: a TERMINATION_PENDING capture whose webhook never arrives (BD-69 g, recon watches). `verify:slice2` is the exit-gate commit. |

### 2026-12-14 — Slice 2 exit gate: AT ledger and Slice 2 summary (BD-89) — branch `main`

**AT ledger** (C2 §10.7 L834–L851; server clauses only, BD-89 b). Each clause names the test that proves it; `verify:slice2` fails if a gate AT is no longer cited by any test.

| AT | Clause | Test |
|---|---|---|
| AT-01 | Lower `event_seq` committing after a higher one: both delivered, `id:` waits, reconnect loses nothing | `sse.pg16` "AT-01: B commits while the lower A is open…"; DB level `replay.pg16` "AT-01 MVCC-safe watermark" |
| AT-02 | Two `returning_cod_otp` to one phone: no 23505 | `payment.pg16` "AT-02: two returning_cod_otp messages to one phone in a row…" |
| AT-02 | Two `COUNTER_RESEND_OTP`: the route serves the rotated PIN | `tracking.pg16` "AT-02: after two COUNTER_RESEND_OTP…" |
| AT-02 | Two `counter_offline_alert` rows | `sla-timers.pg16` "messages and the Counter PC (… AT-02)" |
| AT-03 | Create timeout during `SELECT_PREPAID`: 503, no second INITIATED attempt | `payment.pg16` "AT-03 (SELECT_PREPAID)…" (real adapter, late answer); adapter limit `cashfree.test` "a 5 s timeout…→ unknown" |
| AT-03 | Doorstep QR timeout and parallel QR; `SWITCH_QR_TO_CASH` | `delivery.pg16` "#44 doorstep QR (RT-03, AT-03)", "#45 switch to cash (C1:L397, AT-03)" |
| AT-07 | `/details` never reveals COD eligibility | `checkout.pg16` "AT-07 / RT-07: no COD-eligibility oracle" |
| AT-07 | First-time phone: 0 WhatsApp, UPI-only answer | `payment.pg16` "a first-time phone gets 200 UPI_REQUIRED_FIRST_ORDER and 0 WhatsApp rows" |
| AT-07 | More than 5/h from one IP → 429 | `payment.pg16` "rate tiers (RT-07): the 6th from one IP in an hour…" |
| AT-08 | Two concurrent refreshes inside the grace; replay at +11 s revokes the family | `auth.pg16` "two concurrent refreshes with the same RT…", "a replay at +9 s is still grace; at +11 s…" |
| AT-08 | Login flood → 429 while a good login stays < 2 s | `auth.pg16` "a flood of 40 concurrent bad logins cannot stall a good one" |
| AT-11 | 10-min-old webhook replayed 5×: 0 Cashfree GETs after the first dedup | `cf-webhook.pg16` "a duplicate delivery … (RT-18a, AT-11: 5 replays)" |
| AT-11 | 5 MB non-WebP polyglot → 413/415 | `admin-menu.pg16` "refuses what is too large, not WebP…" ("a 5 MB polyglot") |
| AT-11 | Counter `INSTANT` refund → 403 | `staff-orders.pg16` "INSTANT is Admin-only…" |
| AT-14 | Parts 1–6 (server side) | `print-wss.pg16` part 1; `staff-orders.pg16` parts 2, 4, 5; `sla-timers.pg16` part 3; `tracking.pg16` part 6 |

**Slice 2 summary.** Auth (2.3/2.3b/2.4, P1 accepted; BD-62/64/66), checkout and payments (2.6a–2.8b, P2 + BD-73), webhooks (2.7, BD-69), print WSS (2.9, P3), staff and delivery routes (2.10–2.11), SSE (2.12), WhatsApp, refunds and timers (2.13a/b), Admin routes and uploads (2.14a–c), retention and erasure (2.15), server entry and drain (2.16), exit audit and fixes (BD-88). Each has its dated entry above. The gate: `verify:slice2` ALL PASS on a dev DB rebuilt from nothing.

| Open | NOTE | Carried forward: money columns still writable by `app_runtime` (N-30, needs a migration and Rule 9); the production bootstrap revokes (BD-27, Slice 4); Cloudflare rules and Caddy's trusted client IP (N-31, Slice 4); real-vendor sandbox smoke tests (Cashfree 10/5 min expiry, Meta) once credentials exist. |

### 2026-12-14 — Slice 3.2–3.4 web client: checkout draft storage, cross-tab refresh, SSE resume, Kitchen audio (BD-90) — branch `claude/project-onboarding-plan-09477b`

**Scope.** `apps/web` only. No API, SQL or route changes.
- 3.2: the checkout name, phone and address moved from `localStorage` to `sessionStorage` until #6 succeeds with DPDP consent (BD-28).
- 3.4: `refreshStaffSession` with a cross-tab Web Lock (RT-08). The SSE client gains the resume grace (RT-13a), refresh-then-reconnect after a fatal close, and a refresh due every 12 min. Kitchen audio arm/re-arm (RT-12). Telugu copy for all error codes. Dev-server `/dev-media` proxy.

| # | Result | Evidence |
|---|---|---|
| S1 IDOR | N/A | No route or role change. A 401 on `/kot` still goes to `/pair` (`kotRoute.test.tsx`). |
| S2 PII | PASS | Checkout PII stays out of `localStorage` before #6 + consent: `contractAlignment.test.tsx` "BD-28", plus a mutant (draft back in localStorage) caught. The new `bvr_staff_refreshed_at` key holds only a timestamp; tokens stay in HttpOnly cookies. The Kitchen overlay renders no order data. |
| S3 CSRF | PASS | The refresh is a same-origin `POST` with `credentials: 'include'`; the API's Origin check is unchanged. The dev proxy keeps `changeOrigin: false`, so Origin still equals `APP_ORIGIN`. `/dev-media` is a dev-server-only GET proxy, absent from the build (`check:bundle-budget` also fails on any localhost URL in built JS). |
| S4 SQL | N/A | No SQL. |
| S5 ESC/POS | N/A | No print path. |
| S6 Replay / race | PASS | `realtimeHardening.test.tsx` RT-08: (1) one flight per tab under the shared lock; (2) a tab that waited skips its own rotation when another tab succeeded after it asked (mutant without the skip caught); (3) an older stamp does not count; (4) no Web Locks → in-tab single flight; (5) 401 → refresh → one retry. The server's 10 s grace and family revoke are unchanged (AT-08, `auth.pg16.test.ts`). |
| S7 Secrets | PASS | No secrets or merchant details added; P1 placeholders kept (BD-90 e). |
| S8 Rate limits | PASS | No refresh storm. A fatal SSE close retries with backoff 1 s → 30 s (≤ 2 refreshes/min/tab at the cap; #22 allows 30/m/IP). The routine refresh runs only when the last refresh in any tab is ≥ 12 min old, and the clock starts at connect. `close()` stops the loop (test "close() stops the reconnect loop"). |
| S9 Supply chain | N/A | No new packages. |
| S10 Loopback | N/A | No print agent change. |

**Edge cases recorded.**
- `AudioContext.resume()` with no user gesture can stay pending forever in Chrome, so `arm()` waits at most 400 ms (test "cold boot without autoplay").
- A browser that suspends audio by itself is told apart from a cook muting on purpose: only the browser case gets the full-screen overlay (test "muting by choice").
- An outage that starts while the tab is hidden is timed from the resume, so a real outage is still reported (stale at 10 s, offline at 25 s; test "a real outage after resume").

### 2026-12-14 — Slice 3.6a/3.6b audit fixes: offline shell, rider-scoped delivery cache (BD-91, BD-92) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| Service worker cache | **FIXED** | `sw.js` stored any navigation as the offline shell; since 3.5 that included the KYC pages. It now stores only the SPA shell (empty `#root`). `/api/*`, `/order*` and `/pay*` stay uncached (`pwa.test.ts`). |
| S2 PII at rest (delivery) | **FIXED** | The Dexie bag cache (customer name, phone, address) was not cleared at logout and not tied to a rider. It is now stamped with the rider id, hidden and purged when another rider reads it, dropped if a fetch lands after a logout or switch, and cleared at logout before the session ends (`deliveryRiderScope.test.tsx`, 4). |
| Cash evidence | **PASS** | Logout keeps queued offline handovers: they record cash taken and replay with their stored `Idempotency-Key` (RT-04) when their rider signs in again. Another rider never sees or flushes them. |
| A11y (delivery AAA) | **FIXED** | Red alert text was 4.39–5.37:1; it is now `dark-espresso` with the red border kept as the signal. A scan of every delivery `text-*` token against the theme enforces >= 7:1 (`deliveryContrast.test.ts`). |
| Mutants | **PASS** | 9 planted faults, all caught: shell check removed; red non-veg mark; footer line removed; unscoped cache read; logout without the clear; unscoped queue; unguarded save; red delivery text. |
| Open | **OPEN** | Untagged queue rows from before 3.6b stay visible to any rider until synced (none exist outside dev). P2 items left for 3.7/3.8: a11y tests for the other portals, a checkout E2E, hand-written response DTOs, relative `core.hooksPath`. |

### 2026-12-14 — Slice 3.7b/3.7c print agent: printer pipelines, WSS client (BD-93, BD-94) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| S1 IDOR | N/A | The agent is a client; no routes. |
| S2 PII | PASS | The agent forwards the api-drawn slip bytes and never logs them, a frame or the display code. A bad frame is logged by error kind only (`client.go` dispatch). KOT PII stays the api's concern (BD-R22/R23). |
| S3 CSRF | N/A | No browser surface until 3.7d. |
| S4 SQL | N/A | No SQL. |
| S5 ESC/POS | PASS | Slips are rendered and sanitised by the api (BD-74); the agent writes the decoded bytes unchanged (`TestPrintsBytesUnchanged`, `TestBuzzerBytesReachThePrinter`). Status bytes are validated before use (`TestDecodeRejectsGarbage`). |
| S6 Replay / race | PASS | A resent job prints once and is ACKed again, also across a reconnect (`TestReconnectResendPrintsOnce`); the ring is written before the ACK (`TestRingWrittenBeforeTheAck`); concurrent ring use is safe (`dedup_test.go`). |
| S7 Secrets | PASS | The token is sent only as `Authorization: Bearer` to `wss_url`; redirects are not followed (`TestRedirectIsNotFollowed`); it is never logged (`TestRunStopsWithExit3WhenTheTokenIsRejected` checks the log). ws:// only to loopback (3.7a config). |
| S8 Rate limits | PASS | No retry storm: 401/4401 stop the agent; 1013/429 honour Retry-After or 30 s; 4001 waits 60 s; other drops back off 1 s → 30 s with jitter (`TestCloseCodesSetTheRetryDelay`, `TestTooManyRequestsHonoursRetryAfter`, `TestUnauthorizedStopsForGood`). Read limit 1 MiB per frame. |
| S9 Supply chain | PASS | `github.com/coder/websocket` v1.8.16 (owner-approved for 3.7); `go tool govulncheck ./...`: "No vulnerabilities found." |
| S10 Loopback / LAN | PASS | Printer IPs stay private or loopback (3.7a). The :9191 UI is 3.7d. |
| Wire format | PASS | One fixture, 8 valid and 24 invalid server frames, checked by zod and by Go: neither side accepts what the other rejects (`wss-fixture.test.ts`, `frames_test.go`). |
| Mutants | PASS | 3.7b: 7 of 8 caught, the 8th (no fsync) is not observable. 3.7c: 16 caught, plus 1 equivalent (key-count check alone; the unknown-key loop still rejects) (401 / 4401 retried, redirects followed, 1013 / 4001 / Retry-After delays ignored, no watchdog, pings not counted, blocking reporter, key checks off ×2, RED rule, negative count, lax base64, uuid, detail not cut). |

**Edge cases recorded.**
- A hub that is silent while the TCP link looks open (sleeping router) is dropped after 45 s; a pinging but otherwise idle hub is kept (`TestWatchdog`).
- An answer produced while the link is down waits in the buffer and goes out on the next connection; if the buffer is full the hub's resend recovers it.
- `-race` cannot run on the dev box (no gcc); the windows-latest CI job runs `go test -race`.

### 2026-12-14 — Slice 3.7d1 print agent: DPAPI token at rest, config ACL (BD-94 n-q) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| S7 Secrets | PASS | The token is DPAPI-encrypted in user scope with agent entropy (`TestDPAPIRoundTrip`). Tampered, foreign or entropy-less blobs are refused (`TestDPAPIRejectsTamperAndForeignBlobs`). It is decrypted per dial and never logged or echoed (`TestDPAPITokenReachesTheHub`, `TestProtectToken`). |
| RT-10 ACL | PASS | A config readable by Everyone, Authenticated Users or Users refuses to start with the DPAPI token (`TestConfigACLCheck`, `TestWorldReadableConfigRefusesToStart`); a deny entry is not a grant. The null-DACL branch is untested (`icacls` cannot create one). |
| Header injection | PASS | A token outside the hub rule (32-256 of `A-Za-z0-9._~-`) is refused at load and after decryption, so CR/LF never reaches `Authorization` (`TestDevTokenMatchesTheHubTokenRule`, `TestMalformedDecryptedTokenRefusesToStart`). |
| S9 Supply chain | PASS | `golang.org/x/sys` v0.51.0 (owner-approved for 3.7); govulncheck: "No vulnerabilities found." |
| Mutants | PASS | 7 caught: no entropy, Users group not checked, deny entries counted, prod ACL check skipped, dev token rule off, decrypted token unchecked, no startup decrypt check. The prod-ACL mutant first hung (the test had no deadline); the start-up tests now fail within 3 s. 1 untestable: null DACL accepted. |

### 2026-12-14 — Slice 3.7d2 print agent: loopback page 127.0.0.1:9191 (RT-05, BD-94 r-w) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| S1 Authorization | PASS | Every `/api` call needs the per-boot 32-byte token, compared in constant time; it is random each start (`TestPageCarriesThePerBootTokenAndHardHeaders`, `TestRequestGate`). |
| S3 CSRF / rebinding | PASS | AT-05: evil Host, cross-site and a public printer IP are 403 (`TestAT05`). Also 403: a rebinding Host, a wrong port, `[::1]`, `0.0.0.0`, same-site (`localhost:3000`), a foreign or `null` Origin, a missing or wrong token (`TestRequestGate`). Form and text/plain posts are 415. Live check on the built agent: evil Host, no token and cross-site page are 403; the port is bound to 127.0.0.1 only. |
| S2 PII / S7 Secrets | PASS | The status never returns the device token (`TestActions`). Internal errors are not echoed. Refusals log only the reason. Rotation stores the token only DPAPI-encrypted, and only after the hub accepted it (`TestControlRotateSavesOnlyAnAcceptedToken`, `TestRotateKeepsTheNewTokenOnlyWhenTheHubAcceptsIt`). |
| SSRF (RT-05) | PASS | Printer IPs are private IPv4 (or loopback for the dev mock); config re-validation stops a bypass (`TestControlSetPrinterPersistsAndMoves`). The scan is limited to at most 2 private /24s and counts only DLE EOT answers (`TestScanIsBounded`, `TestFindsOnlyRealPrinters`). |
| XSS / CSP | PASS | `default-src 'none'`, no inline script or style, `frame-ancestors 'none'`, nosniff, no-store; the page writes only through `textContent`. Live browser run: status, Test Print (the mock printer decoded 3 buzzer beeps) and a refused public IP, with no CSP violations in the console. |
| Input | PASS | Strict JSON, unknown keys and trailing data refused, 4 KiB cap, roles, ports and the token rule (`TestInputValidation`). |
| S9 Supply chain | PASS | No new module (stdlib `net/http`, `html/template`, `embed`); govulncheck: "No vulnerabilities found." |
| Mutants | PASS | 20 caught: no Host allowlist, same-site allowed, any Origin, any token, token not random, any content type, public IP 400, public IP allowed, token unchecked, extra keys, no body limit, no frame header, scan unbounded, every host counts, test print deduped, test print remembered, blob not swapped, address not applied, rotation 401 not reported, never committed. On the first run, 3 survived or hung because of weak tests (a body that also broke another rule, an unseeded ring, a receive with no timeout), and 2 did not compile; all were fixed and rerun. |

### 2026-12-15 — Slice 3.7e print agent: signed updater (RT-06, RT-10, BD-95) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| Signature | PASS | Ed25519 over version, URL and SHA-256 with a domain tag; another key, an edited version or URL, and a garbage signature are refused (`TestTamperedReleasesAreRefused`). No key means no install (`TestNoKeyMeansNoUpdates`); two different keys switch updates off (`TestReleaseKey`). |
| Downgrade (AT-05) | PASS | Validly signed older versions are refused with `errDowngradeBlocked`; equal is a no-op; nothing is downloaded (`TestDowngradeAndEqualVersionsAreRefused`). Pre-release and `v`-prefixed versions are refused. |
| Integrity | PASS | Swapped bytes fail the signed SHA-256; a failed self-check or one reporting another version leaves the old binary, and no `agent.new.exe` remains. A real built binary passes `--self-check` (`TestBuiltBinarySelfCheck`). |
| Transport | PASS | https only, no userinfo, https-only redirects, 64 KiB manifest and 64 MiB binary caps, strict manifest JSON (`TestManifestShapeAndLimits`). |
| Crash safety | PASS | A failed second rename rolls back, so `agent.exe` always exists (`TestSwapRollsBack`); `agent.old.exe` is removed only after the link has stayed up for 15 s. |
| S9 Supply chain | PASS | `golang.org/x/mod` v0.44.0 (owner-approved for 3.7) is now a direct dependency; govulncheck: "No vulnerabilities found." |
| Mutants | PASS | 17 caught, including 1 pair: signature not verified, version/URL unsigned, downgrade allowed, equal reinstalled, lax version, hash not checked, self-check version ignored, no rollback, http allowed, credentials allowed, extra manifest keys, same-minute rerun, no key accepted, key mismatch trusted, no wait for parent, plus the size-limit pair (limit and cap removed together). Each half of that pair alone is masked by the other or by the hash check. The first run exposed 2 weak tests (the self-check masked the hash and size checks) and a duplicate https check (removed); 6 mutants needed rewriting to compile. |

### 2026-12-15 — Slice 4.3 first-Admin CLI `pnpm admin:bootstrap` (BD-106) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| S1 Authorization | PASS | Server-shell only (needs DATABASE_URL + OTP_ENC_KEY); no route. Refuses once any Admin exists, active or not, changing nothing (`bootstrapAdmin.pg16.test.ts` "refuses once any Admin exists"). |
| S6 Race / partial failure | PASS | `LOCK TABLE staff_users IN SHARE ROW EXCLUSIVE MODE` (rank 7) then check-and-insert in one transaction: two parallel runs give exactly one Admin and 10 codes; without the lock the test fails 3/3. A failure while making the codes rolls the Admin back ("a failure halfway"). |
| S7 Secrets | PASS | The PIN is typed with echo off (raw TTY), twice; never an argument. Refuses without a TTY (image-smoke "first-Admin command ships"). Stored only as Argon2id PHC; codes stored only as keyed hashes (BD-64(3)) and printed once; the function itself writes nothing ("writes nothing to stdout or stderr"). |
| Input | PASS | Name 1-60 without control characters, Indian mobile (normalized E.164), 6-digit PIN that BD-62 `isWeakPin` accepts; each refusal writes nothing (5 cases). |
| A-13 | PASS | A printed code passes the second factor once; reuse is 401 INVALID_CREDENTIALS. |
| S2, S3, S4, S5, S8, S9, S10 | N/A | No HTTP surface, Kysely only (one fixed LOCK statement), no printer path, no new dependency. |

### 2026-12-15 — Slice 4.4 production ingress: Caddyfile + compose (BD-107, N-31) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| Client IP (N-31) | PASS | From a non-Cloudflare peer, spoofed `CF-Connecting-IP` and `X-Real-IP` are both ignored: the api sees the peer (`caddy:check` "N-31"); with the peer trusted, `CF-Connecting-IP` is used ("control"). The C2 raw-header form fails the check (mutant). |
| CSP / headers | PASS | Exact policy asserted on pages and `/api`: no inline script, Turnstile (BD-R32) and Cloudinary only, `object-src 'none'`, `frame-ancestors 'none'`; HSTS, nosniff, DENY, Referrer-Policy; no `Server`. |
| S2 PII / S7 Secrets in logs | PASS | Access log is JSON; the `?t=` status token never appears, `t=REDACTED` does ("access log"); `sid`/`aid` filtered the same way; Caddy redacts cookies and Authorization by default. |
| Cache poisoning | PASS | A missing `/assets/*` file is 404 without the immutable header and never the SPA shell ("assets"); found and fixed by the check. |
| SSE / WSS | PASS | First SSE event in ms while the upstream holds the stream, not compressed; websocket upgrade 101. Site-wide encode fails the check (mutant). |
| Container hardening | PASS | Both services `no-new-privileges`, `cap_drop: ALL` (Caddy adds only `NET_BIND_SERVICE`); api port bound to 127.0.0.1; compose refuses without `IMAGE_TAG`. |
| S9 Supply chain | PASS | Caddy 2.11.9 (latest release, 2026-11-05) pinned by digest. |
| S1, S3, S4, S5, S6, S8, S10 | N/A | No application code changed. Origin firewall to Cloudflare ranges is a provisioning step (README errata #2), checked at go-live. |

### 2026-12-15 — A-27 `GET /api/menu/popular` + customer GST display (BD-08.13) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| S2 PII / G2 | PASS | Public route answers `{ item_ids }` only (strict schema, ≤ 6 uuids): no names, prices, phones or order data ("answers ids only", `popular-menu.pg16`). The order page no longer loads #16 `/receipt` (customer test asserts no `/receipt` call). |
| S3 SQL / inputs | PASS | No request input reaches the query (no params, no body). Snapshot JSON is read defensively: non-object lines, non-number `qty`, non-uuid `item_id` are skipped and the uuid cast sits behind a CASE + regex, so a malformed historical snapshot cannot 500 the page ("a broken snapshot line…"). |
| S5 Abuse / rate | PASS | Registry tier `120/m/IP` (same as #2 `/api/menu`); one indexed 30-day aggregate, LIMIT 6. Routes conformance 5/5 with the new addendum row. |
| Business rule | PASS | Rejected / counter-cancelled orders are not demand; sold-out dishes never offered; mutant (status filter removed) fails 1 test. |
| Statutory | PASS | Dish cards carry the FSSAI veg/non-veg mark (`FssaiIcon`); the GST split stays on the printed bill (owner 2026-12-15) and on-screen only when GST is added on top (EXCLUSIVE). |
| S1, S4, S6–S10 | N/A | No auth, cookie, upload, SSE/WSS, secret or dependency change. |

### 2026-12-15 — Slice 4.5 host scripts: backup, audit archive, Cloudflare-only firewall (BD-110) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| Origin exposure (errata #2) | PASS | 80/443 from the outside interface only from Cloudflare, in `DOCKER-USER` (Docker NAT bypasses UFW) and `INPUT`, IPv4 + IPv6; first rule of `DOCKER-USER`; exactly one jump after repeated runs; mutant that keeps old jumps fails. |
| Fail-safe | PASS | HTML, too-short or mixed-garbage downloads are rejected whole; the last good list is used (WARN); with none the script exits 1 and `iptables -S` is unchanged. New chain is live before the old one is removed. |
| S7 Secrets | PASS | Backups and audit archives are `age`-encrypted with a public key on the host (ciphertext header checked, canary row absent); the private key never goes to the host. The DB password is not in script output; settings live in root-only `/etc/bvr/host.env`. |
| S2 PII | PASS | Audit archive copies already-redacted logs (pino redaction, Caddy `t`/`sid`/`aid` REDACTED, BD-107); nothing is added. |
| Least privilege (AWS) | PASS | Read with the read-only key: both buckets private (4/4 Block Public Access), SSE AES256; backup IAM user has List/Get/Put/abort-multipart on the two buckets only, no delete. **Open:** lifecycle 30 d / 365 d not set (owner). |
| Integrity | PASS | `pipefail`: a failed `pg_dump` uploads nothing (wrong-password test); an upload failure leaves no temp file; audit days are deleted only after a successful upload. |
| S1, S3–S6, S8 | N/A | No application code, routes, SQL, uploads, SSE/WSS or auth changed. |
| S9 Supply chain | PASS | shellcheck v0.10.0 pinned by digest; host packages from the Ubuntu archive (BD-R40). |

### 2026-12-15 — Slice 4.7 production deploy pipeline (BD-112) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| Untrusted triggers | PASS | `workflow_run` only for a successful `push` run of `ci` on `main` from this repository; the commit must be the tip of `main`; top-level `permissions: {}`, per-job minimum (`decide`: contents/deployments read; `deploy`: contents read, packages write, id-token write); `persist-credentials: false`; actionlint clean. Environment `production` restricted to `main` (owner setting). |
| S7 Secrets | PASS | No long-lived AWS keys in GitHub (OIDC, 1 h session, masked); role trust pinned to `repo:wtfear/BVR:environment:production`; the SSH key lives only in the job and is deleted at the end; host key pinned (`StrictHostKeyChecking=yes`); `VITE_*` are public values by design. |
| Exposure window | PASS | Port 22 opened to the runner /32 only; the firewall snapshot is restored under `always()` and compared; a snapshot without a 443 rule aborts before any change. |
| Integrity / rollback | PASS | Migrations before the api, web flipped only after `/api/readyz` 200 (RT-15), EXIT-trap rollback, one deploy at a time; 8 host checks + mutant. |
| Supply chain | NOTE | Actions pinned by major tag like `ci.yml` (SHA pinning is N-16, open); no third-party AWS action used. |
| S1–S6, S8–S10 | N/A | No application code, routes, SQL, uploads or auth changed. |

### 2026-12-15 — Slice 4.6 Cloudinary menu photos (BD-113) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| S5 Uploads | PASS | Route #63 checks unchanged (BD-53 key, RT-18b WebP, 2 MB, one file); the adapter re-checks WebP and the key schema before any network call (test: zero fetch calls on a PNG). Public id is derived from the validated key only: no path or folder injection. |
| S7 Secrets | PASS | `CLOUDINARY_API_SECRET` only signs (SHA-1 per Cloudinary docs) and is never sent, never in a URL, never in an error or log (tests assert the request has no secret); half-set credentials are refused at boot; `.env.deploy` stays git-ignored. |
| Upstream errors | PASS | Every Cloudinary failure maps to `503 SERVICE_UNAVAILABLE` with no upstream text; the normalize tool scrubs its own errors. |
| Data changes | PASS | `cloudinary:normalize` is dry-run by default; `--apply` renames with `overwrite=false` and only for owner-reviewed map rows. |
| S1–S4, S6, S8–S10 | N/A | No auth, cookie, RBAC, SQL schema, webhook or realtime change. |

### 2026-12-15 — Slice 4.6 Sentry error reporting (BD-114) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| Personal data to a third party (DPDP) | PASS | Allowlist of fields only; bodies, headers, IPs, hostnames never sent; free text scrubbed of phones, emails, ≥4-digit codes and tokens; URL query never sent (G2 `?t=`). Test with a leak list (IP, name, address, phone, hostname, `customer_phone`) + 2 mutants. |
| S7 Secrets | PASS | Only the DSN public key is sent (it is public by design); no secret field; DSN validated at boot. |
| Availability | PASS | Never throws or logs, 5 s timeout, drop on failure, 429 honoured, 30/min cap: Sentry being down or an error loop cannot slow or break the API. |
| S1–S6, S8–S10 | N/A | No route, auth, SQL, upload or realtime change. |

### 2026-12-15 — Deploy user least privilege (BD-115) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| Privilege | PASS | The SSH deploy user has one sudo rule (the deploy script) instead of `rm`/`mkdir`/`mv`/`chown`; sudo env_reset drops `BVR_*` overrides. |
| Uploads as root input | PASS | Upload renamed under root before any read (no TOCTOU), owned by root, links/special files refused, tar entries limited to plain files and folders with safe relative names, extracted without owners/modes. Tests + 2 mutants (`host-scripts:check`). |
| Public repo | PASS | The setup guide names no IPs, keys or current firewall state; values stay in `.env.deploy` and GitHub/AWS. |
| Residual | ACCEPTED | `deploy` can deploy any commit (its purpose); key only in the `production` Environment secret, Environment limited to `main`. |

### 2026-12-16: BD-117 deploy role trust on the immutable OIDC subject
| Check | Result | Evidence |
|---|---|---|
| S7 Secrets / federation | PASS | Trust pinned to `repo:wtfear@357245942/BVR@1489967714:environment:production` + `aud=sts.amazonaws.com` (StringEquals, no wildcards); owner and repo numeric ids stop a renamed or recreated namesake from assuming the role. |
| Fail-closed | PASS | With the old name-only trust, run 49623405035 stopped at the OIDC step: AccessDenied, firewall and host untouched. |
| Public repo | PASS | Numeric GitHub ids are public metadata; no account id or IP committed (`<ACCOUNT_ID>` placeholder kept). |

### 2026-12-16: BD-120 photo links set by the menu import (#64)
| Check | Result | Evidence |
|---|---|---|
| S4 SQL / inputs | PASS | One parameterised UPDATE inside the existing Admin-only Class A transaction; `image_key` already passed `MenuImageKeySchema`, the URL is built by `publicUrl` from that key only, never taken from the file. |
| Data changes | PASS | Only rows with no `image_url` and the same `image_key` are written; an uploaded photo survives a re-import (`admin-menu.pg16`). `--photos-only` keeps `overwrite=false` and is still a dry run without `--apply`. |
| S1-S3, S6-S10 | N/A | No auth, cookie, RBAC, webhook or realtime change. |

### 2026-12-16: BD-123 CSP frame-src for Cashfree's phone checkout
| Check | Result | Evidence |
|---|---|---|
| CSP | PASS | Two exact https hosts of the payment provider added to `frame-src`, no wildcard; `script-src`, `object-src`, `base-uri` and `frame-ancestors 'none'` unchanged. `caddy:check` pins the exact header (failed before, ALL PASS after). |
| Need | PASS | Real Cashfree script at 375 px in Chromium: the old rule blocks the checkout frame in sandbox and production mode, the new one loads it. |
| S1-S6, S8-S10 | N/A | No auth, SQL, webhook, upload or realtime change. |

### 2026-12-16: BD-125 deploy script: full rollback and archive check
| Check | Result | Evidence |
|---|---|---|
| Uploads as root input | PASS | A large web.tar.gz with a link at the start was accepted (pipefail with `grep -q`); now refused, as is an unreadable archive. Test failed first (`host-scripts:check`). |
| Fail-closed | PASS | Migration, readyz, Caddy reload and tag failures, and TERM, HUP or a closed pipe, all end with api, web, tags and Caddyfile on the old release. |
| Security headers | PASS | A new CSP can no longer be left on disk but not loaded: every deploy reloads Caddy. |
| Residual | ACCEPTED | As in BD-115, the deploy key can ship any commit, including host scripts run as root. |
| S1-S6, S8-S10 | N/A | No auth, SQL, webhook or realtime change. |

## 2026-12-16: Admin settings and staff edit forms (BD-128)

| Check | Result | Evidence |
|---|---|---|
| Inputs | PASS | Web only. The server contract (`SettingsPutBodySchema`, `StaffPatchBodySchema`) is unchanged and still refuses unknown fields; the forms are now typed with it. Tests failed first (`contractAlignment.test.tsx`). |
| Privacy | PASS | No real GSTIN, licence or phone in code, tests or docs; the real values go into live settings and GitHub environment variables. |
| Auth, SQL, webhooks, uploads, realtime | N/A | Not touched. |

## 2026-12-16: staff apps, in-app sign-in pages and short links (BD-131)

| Check | Result | Evidence |
|---|---|---|
| Auth, RBAC | PASS | Web routes only; no API, cookie, role or CSRF change. A new sign-in path is the same form calling #21 and A-13 to A-15, and the server still checks the role of every request. |
| Redirects | PASS | Sign-in, pairing and change-PIN targets come from a fixed table (`staffApps.ts`), never from the URL or the server's answer, so there is no open redirect. The Cloudflare rules have fixed targets too. |
| Cache | PASS | The service worker still never stores `/api`, `/order` or `/pay`. It stores a staff page only with that app's own manifest; staff shells are empty HTML with no data (`pwa.test.ts`). |
| CSP | PASS | No inline script; manifests and icons are same-origin. `caddy:check` ALL PASS with the exact CSP. |
| Exposure | NOTE | `admin.` is an easy name to guess. The page was already public; the API's login limits and the Admin WhatsApp code are unchanged. A Cloudflare rate rule on the login API is still open (owner). |

## 2026-12-16: Admin and Counter screens, Refunds at the Counter (BD-132)

| Check | Result | Evidence |
|---|---|---|
| Auth, RBAC | PASS | Web only: no API, role, cookie or CSRF change. The Counter's Refunds page uses the same calls as Admin; the server checks the role of each one, and the instant choice is shown only to an Admin (BD-R24, `counterPortal.test.tsx`). |
| Privacy | PASS | The bell keeps order codes, amounts and rider names on the device, never a customer's name, phone or address (`staffNotices.test.tsx`). The sold-out list keeps dish names and prices only. Admin still sees customer phones masked. |
| Secrets | PASS | A pairing code or print key is shown once, is never stored by the page, and never goes into a pop-up or the bell. |
| Errors | PASS | Staff pages print no server sentence, code or rule number (`friendlyError.test.tsx`, `tools/e2e/a11y.e2e.test.mjs`). |
| Cache, CSP | PASS | `/logo.webp` is same-origin and the only new file the service worker stores; `/api` is still never stored (`pwa.test.ts`). |
| SQL, webhooks, print agent | N/A | Not touched. |

## 2026-12-17: Admin order limits and cookie choice (BD-133)

| Check | Result | Proof |
|---|---|---|
| Limits stay server-side | PASS | The website no longer decides the minimum or the cash limit; #5, #6, #9, #10 and #11 refuse. `checkout`, `payment`, `admin-store` pg16 100/100 |
| Input bounds | PASS | `max_order_value_paise` above 500,000 is refused (RT-14 adapter cap); cash limit above it and a minimum above it stay refused by `PricingDefaultsSchema` |
| Error details | PASS | Only public amounts (`minimum_paise`, `shortfall_paise`, `maximum_paise`); no PII |
| Delivery details on the phone | PASS | Written to localStorage only after consent, a successful #6 and "Accept recommended"; no answer counts as no (`adminAmounts.test.tsx`) |

### 2026-12-17 — Rider PIN window and remembered address (BD-135, BD-136)

**Scope.** Web only: which version the rider app sends, and how long the customer's own details stay on the customer's phone. No route, cookie or role changed.

| # | Result | Evidence |
|---|---|---|
| S1 IDOR | N/A | No route changed. |
| S2 PII | PASS | Details stay in `localStorage` only with the customer's own choice; "Only needed" keeps none after an order (`customerAddressMemory` 2). "Clear saved details" still removes both copies (`customerCheckout`). |
| S6 Replay / race | PASS | A dropped PIN request is sent again with the same key and version (`deliveryPinScreen`); #47 from the PIN step stays 409 and the cash is counted once (`delivery.pg16` #47). Five wrong PINs still lock. |
| S3–S5, S7–S10 | N/A | Not touched. |

### 2026-12-19 — Rider "Start delivery" route A-28 (BD-139)

**Scope.** One new rider route `POST /api/assignments/:aid/start-trip` (DELIVERY_BOY, Class A, 60/m/user), one nullable column, the Counter board text and notice.

| # | Result | Evidence |
|---|---|---|
| S1 IDOR | PASS | Another rider and the Counter get 403 and nothing changes; an unknown bag 404; unknown body fields 400 (`delivery.pg16` IDOR list now includes `start-trip`). |
| S2 PII | PASS | The answer is `{status, version, started_at}`; the event row carries no metadata (`assertEventMetadata`); the Counter notice has the order code and rider name only, kept on the Counter device like other notices. |
| S6 Replay / race | PASS | Double tap: one request (UI lock, `deliveryPortal`) and a second start is 409 (`delivery.pg16`); a retry uses the same Idempotency-Key (Class A replay); version CAS stops a stale tap. |
| S3–S5, S7–S10 | N/A | No cookie, upload, webhook, SSE/WSS shape or loopback change. |

### 2026-12-19 — GST mode, price change route A-29, bill copies and QR (BD-140, BD-141, BD-142)

**Scope.** One new ADMIN route `POST /api/admin/menu/reprice` (Class A, 10/m/user); two new Admin settings fields (`tax_config.gst_mode`, `print_slip_config.bill.copies/qr_url`); one nullable column `checkout_sessions.gst_mode`; new ESC/POS bytes on the bill.

| # | Result | Evidence |
|---|---|---|
| S1 IDOR / RBAC | PASS | A-29 is ADMIN only: Counter 403, no session 401, unknown fields 400 (`admin-menu.pg16` who-may list and A-29 refusals). Settings stay ADMIN only (#72 unchanged). |
| S4 Inputs | PASS | A-29 body strict: whole basis points −5000..5000, not 0, a menu version, an optional uuid; an unknown category, a price above ₹5,000 and a stale preview are refused and change nothing. `qr_url` only `https://(www.)whatsapp.com/channel/<letters/digits>` ≤ 120 (no query, no other host); the QR writer also refuses anything but 1–120 printable ASCII. `gst_mode` only INCLUSIVE/EXCLUSIVE (COMPOSITION refused). |
| S6 Replay / race | PASS | A-29 Class A replay answers the same and raises once; menu-version check after locking every item row (ascending id) stops a change on a preview nobody saw. GST mode is frozen with the session's amounts, so a switch mid-checkout never mislabels an order (`checkout.pg16`). |
| S2 PII | PASS | No customer data added to any slip, event or response; the QR holds only the channel link. |
| S3, S5, S7–S10 | N/A | No cookie, upload, webhook, SSE/WSS or loopback change. |

### 2026-12-19 — Dish notes on cart, KOT, bill and staff views (BD-143)

**Scope.** New optional customer free text `items[].note` on `#5 PATCH /api/checkout/sessions/:sid/cart`, stored in the cart/order snapshot and printed on kitchen slips and bills.

| # | Result | Evidence |
|---|---|---|
| S4 Inputs | PASS | Strict body: `note` is free text ≤ 60 (the contract's `freeText`), a number or 61 letters is 400 (`checkout.pg16`); the server cleans it with `sanitizeFreeText` (control bytes, tabs, runs of spaces) and the slip writer passes it through `toThermalAscii`, so no printer command can be smuggled in (escpos byte allow-list test in `slips.test`). |
| S2 PII on KOT | PASS | Dish notes are screened with the order note (BD-59): a dish note naming the customer withholds every note on the KOT and the kitchen view, the order still goes, the Counter is alerted (`slips.pg16`, `staff-orders.pg16`). The public receipt (`?t=`) shows no notes (G2 unchanged). |
| S1, S3, S5–S10 | N/A | No route, role, cookie, upload, webhook, SSE/WSS or loopback change. |

### 2026-12-20 — Food-only KOT, leaner Counter bill (BD-144)

| # | Result | Evidence |
|---|---|---|
| S2 PII on KOT | PASS | The order note no longer reaches the KOT or the kitchen view at all; dish notes are screened (BD-59) and a name hidden in a word too long for one line is now caught before printing (`kotPrivacy.test`, `slips.pg16` long-word case). |
| S2 PII on bill | PASS (reduced) | The bill view has no address, landmark, note or rider field and the query no longer reads them; only the name and the masked phone remain (`slips.test`, `slips.pg16`). |
| S1, S3–S10 | N/A | No route, role, input, cookie, upload, webhook, SSE/WSS or loopback change. |

### 2026-12-20 — Order note in the rider app (BD-145)

| # | Result | Evidence |
|---|---|---|
| S1 IDOR / scope | PASS | The note rides inside the rider's own live bags only (existing `rider_id` filter); another rider's order and history never carry it (`delivery.pg16` #40/#41). |
| S2 PII | PASS | Same audience that already sees the customer's name, phone and address; history stays free of customer data. Rendered as text by React (no HTML). |
| S3–S10 | N/A | No new route, input, cookie, upload, webhook, SSE/WSS or loopback change. |

### 2026-12-20 — Mutation-test pass and print-agent WSS close codes (BD-146)

| # | Result | Evidence |
|---|---|---|
| S1 Input / SSRF | PASS | Map links: look-alike hosts (`evilgoogle.com`, `google.com.evil.in`) and broken % codes give no pin; client only, no server fetch (`mutationEdges`). |
| S2 PII on KOT / kitchen | PASS | One naming dish note among plain ones withholds every note on the KOT and the kitchen screen (`slips.pg16`, `staff-orders.pg16`); address lists and nested objects are screened (`kotPrivacy`). |
| S3 WSS (print agent) | PASS | A write failing on a hub close keeps the hub's close code, so 1013/4001 delays and 4401 stop are honoured; waits at most 1 s, no new input parsed (`go test ./...`, `TestCloseCodesSetTheRetryDelay` 150/150). |
| S4 Supply chain | PASS | Stryker 10.2.0 is a dev-only exact pin from npm; the api image drops HIGH busybox CVE-2026-124747 (Trivy 0.77.0: 0 HIGH/CRITICAL). |
| S5–S10 | N/A | No route, auth, cookie, upload, webhook or loopback change. |

### 2026-12-20 — The Admin may take the Counter's steps, asked twice (BD-154)

| # | Result | Evidence |
|---|---|---|
| S1 RBAC widened only as approved | PASS | One rule (`actorMayTake`): ADMIN may take a row whose actors list COUNTER; used by the route check (#28 `mayStaffSend`), `resolveTransition` (a row naming ADMIN still wins) and follow-on steps. Kitchen (KOT), rider (DELIVERY_BOY) and SYSTEM rows stay closed to ADMIN; the Counter gains nothing (`adminAsCounter.test`, `staff-orders.pg16` role table). |
| S2 Guards unchanged | PASS | The Counter's guards run for the Admin: no bag tick → VALIDATION_ERROR; settled cash → COD_ALREADY_SETTLED_ADMIN_DISPUTE_REQUIRED; wrong state → INVALID_STATE_TRANSITION (`adminAsCounter.test`, `staff-orders.pg16`). |
| S3 Audit trail | PASS | Every event an Admin causes, follow-on steps included, is stored with `actor_role = ADMIN` and the Admin's id (`staff-orders.pg16` "the Admin accepts…"). |
| S4 Accidental taps | PASS | On the Counter screen an Admin must answer "Are you sure?" before any order, cash or menu change is sent; "No" sends nothing (`counterPortal` "an Admin on the Counter screen…", proved by switching the ask off). |
| S5–S10 | N/A | No new route, input field, cookie, upload, webhook, SSE/WSS or loopback change; route roles in `ROUTE_MANIFEST.md` already admit ADMIN on #28/#36/#37–#39. |

### 2026-12-20 — Error-handling audit before push; crash screen (BD-155)

| # | Result | Evidence |
|---|---|---|
| S1 Inputs | PASS | Local built API (mock adapters), 46 hostile requests: broken JSON 400, text/form bodies 415, 3 MB body 413, arrays/`__proto__`/5,000-deep nesting 400, non-UUID ids 400, negative and 1e308 quantities 400, NUL and SQL-like login fields 401, 20 KB header 431, traversal and unknown routes 404. Zero 500s, zero "unexpected error" log lines, no stack or path in any body. |
| S2 Auth / RBAC | PASS | No token, garbage token, `alg:none` token → 401; admin routes 401; `/api/dev/*` and `/api/admin/sql` 404; webhooks with bad signatures 401 INVALID_SIGNATURE. |
| S3 CSRF | PASS | Every write without the app origin → 403 CSRF_ORIGIN_MISMATCH before the body is read. |
| S4 Brute force / races | PASS | 16 wrong staff logins → 5 × 401 then 11 × 429 (RT-09); 20 parallel cart creates all 201, server healthy after. |
| S5 Screens | FIXED | No React error boundary existed: a render crash left a blank page. `crashScreen.ts` (`onUncaughtError`) now shows "Something went wrong" in English and Telugu with a plain Reload link (no inline script, CSP-safe) (`crashScreen.test`, proved by removing the message). Customer bundle 89.98/90.00 KiB brotli. |
| S6–S10 | N/A | No new route, cookie, upload, webhook, SSE/WSS or loopback change. |

### 2026-12-21 — A-30 `GET /api/menu/festival` + Admin festival look (BD-08.16, BD-158) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| S2 PII / G2 | PASS | Public route answers the public festival fields only; `enabled` and `starts_at` never appear (`festival.pg16` "needs no sign-in and carries no Admin-only field"). No customer, order or staff data is read. |
| S3 SQL / inputs | PASS | A-30 takes no input: one fixed `SELECT value_json FROM store_settings WHERE key = 'festivals'`. The stored value is parsed with `FestivalsSettingSchema` before use; a damaged value answers `null` (3 damaged shapes tested). Saving goes through #72 (ADMIN only, unchanged guard) with a strict schema: unknown fields, control characters, overlong text, too many dishes or festivals, bad zones and overlaps are refused with 400 VALIDATION_ERROR and nothing changes ("a refused save changes nothing that is on show"). |
| S5 Abuse / rate | PASS | Registry tier `120/m/IP`, the same as #2 and A-27; one primary-key read. |
| XSS | PASS | Admin text is rendered by React as text (no `dangerouslySetInnerHTML`); colours come from a fixed list, never from the Admin. |
| S1, S4, S6–S10 | N/A | No new auth, cookie, upload, webhook, SSE/WSS, secret, dependency or loopback change. Counter, print agent and slips untouched. |

### 2026-12-21 — Coupon codes: A-31 check, A-32..A-34 Admin, #7 `coupon_code`, migration 0011 (BD-08.17, BD-159) — branch `claude/project-onboarding-plan-09477b`

| Check | Result | Evidence |
|---|---|---|
| S1 RBAC | PASS | A-32..A-34 are `ADMIN` in the manifest and registry; no cookie is 401 (`coupons.pg16` "Admin only"). A-31 is public by session id, like #5–#7, and answers only that session's price. |
| S2 PII / G2 | PASS | A-31 returns the code, the discount and the price breakdown: no name, phone or address. `coupon_redemptions` stores `customer_id`, not the phone. Admin logs carry staff id, coupon id and code only. |
| S3 SQL / inputs | PASS | Every query is a tagged `sql` template (bound values). Codes are trimmed, upper-cased and must be 4–16 letters or digits, in zod and in a DB CHECK; amounts are whole rupees with caps; % off is 1–90 %; windows need a zone and end after start; DB CHECKs repeat the FLAT/PERCENT shape. A malformed code is 400 naming the field. |
| Money / races | PASS | The discount is recomputed on the server; #7 checks again inside the transaction with the coupon row locked (rank 2c, after the session, before the attempt) and the use reserved in the same transaction as the frozen price. 6 concurrent payers for the last use: exactly 1 succeeds, 5 get `USED_UP` with no attempt (`coupons.pg16` race). MOV and free delivery are judged before the discount; the discount never brings food below ₹1 (fsm `coupon.test`, property test). Cash switch (#11) of a coupon price is refused. |
| S5 Abuse / rate | PASS | A-31 `10/m/IP` (guessing codes is slow); A-32 60/m, A-33/A-34 20/m per user. A switched-off code answers like an unknown one. |
| S4, S6–S10 | N/A | No new auth, cookie, upload, webhook, SSE/WSS, secret, dependency or loopback change. Counter, print agent and slips untouched in this step. |

### 2026-12-21 — Red-team pass: coupon routes + supply chain (BD-159) — branch `claude/project-onboarding-plan-09477b`

Local only (throwaway PG16, mock adapters). No printer, Counter PC, print agent or live server was contacted (owner: "do not distrub the counter pc set up and printer connection").

| Check | Result | Evidence |
|---|---|---|
| S1 RBAC | PASS | A-32/A-33/A-34: no cookie, a garbage token and an `alg:none` "ADMIN" token are all 401; a paired Counter terminal is 403 `FORBIDDEN_ROLE` (`coupons-security.pg16` S1). |
| S2 PII | PASS | The A-31 answer holds no name, phone or address (body scanned for `+91`, the customer's name/street, `phone`, `address`, `customer`). |
| S3 CSRF | PASS | A-31, A-33, A-34 from another origin → 403 `CSRF_ORIGIN_MISMATCH`. |
| S4 Inputs / SQL | PASS | 11 hostile A-31 bodies (SQL-like, NUL, ESC, 5,000 chars, number, array, extra key, empty, `__proto__`, `[]`, `null`) and 12 hostile A-33 bodies (1e308, negative, fractional, string amount, bad date, unknown kind, injected `created_by`…) are all 4xx, never 500; the coupon table is unchanged after. Non-UUID session 400, unknown session 404. |
| Money tampering | PASS | #7 with a browser-sent `discount_paise`, `total_paise` or `pricing` → 400 (strict body); no payment attempt is created. The discount is always recomputed on the server. |
| S5 ESC/POS | PASS | The printed coupon code is limited to `[A-Z0-9]{4,16}` by zod and a DB CHECK, and passes the slip text filter. |
| S8 Rate | PASS | 12 A-31 guesses from one IP in a minute: 10 × 422, then 429 × 2. |
| S7 Secrets | PASS | `gitleaks git --redact`: 237 commits, no leaks. |
| S9 Supply chain | PASS | `pnpm audit --prod`: no known vulnerabilities. Go `govulncheck` runs in the Slice 3/4 gate (`agent:vuln`). |

### 2026-12-21 — Dish offers phase 1 foundation: A-35..A-37, chosen-dishes codes, #7 cuts, migration 0012 (BD-08.18, BD-160) — branch `claude/project-onboarding-plan-09477b`

Local only (dev PG16 on 5433, mock adapters). No printer, Counter PC, print agent or live server was contacted.

| Check | Result | Evidence |
|---|---|---|
| S1 RBAC | PASS | A-35..A-37 are `ADMIN` in the manifest and registry: no cookie 401, a paired Counter terminal 403 `FORBIDDEN_ROLE` on each (`dish-offers.pg16` "RBAC"). |
| S2 PII | PASS | #2 gains only `offer {price_after_paise, ends_at}` per plate; #5/#6 gain `online_pricing` (amounts only). Order lines gain `offer_id`/`offer_cut_paise` (no personal data). Admin logs carry staff id and offer id only. |
| S3 CSRF | PASS | A-36/A-37 from another origin → `CSRF_ORIGIN_MISMATCH` before the body is read. |
| S4 Inputs / SQL | PASS | Tagged `sql` templates only. 14 hostile A-36 bodies (1e308, negative, fractional, string amount, 95 %, 0 or 1.5 plates, SQL-like id, bad uuid, unknown kind, bad date, injected `created_by`, `__proto__`) and 4 hostile coupon `dishes` lists are 400, never 500; nothing is written. A dish, or a portion of another dish, that does not exist → 400 `UNKNOWN_DISH`. Non-uuid cart ids never reach a `::uuid` cast. DB CHECKs repeat the zod limits. |
| Money tampering | PASS | The cut is never taken from the browser (#7 body is strict). SELECT_PREPAID works the cuts out again from the session cart and the live offers: a forged `offer_discount_paise` → `PRICE_OR_ZONE_CHANGED` `OFFER_CHANGED`, nothing frozen (`redteam.pg16`); negative/fractional → `VALIDATION_ERROR`; a cash price with a cut → `VALIDATION_ERROR`; #11 switch to cash with a frozen cut → `COUPON_NOT_VALID` `ONLINE_ONLY`. An offer switched off between price shown and Pay is charged at the live (higher) price, never the stale cut. |
| Races | PASS | No use counter, so no lock (BD-160 h): two payers read the same live offers; the cut is frozen with the price in #7's transaction. |
| S5–S10 | N/A | No new auth, cookie, upload, webhook, SSE/WSS, secret, dependency or loopback change. Counter, print agent and slip formats untouched in this step. |

Commands: `pnpm verify:fast` (119 files, 1636 tests pass); `BVR_PG_PORT=5433 pnpm test:pg16` (52 files, 840 pass, 3 skipped); `dish-offers.pg16` 10/10; `redteam.pg16` 59/59.

### 2026-12-21 — Dish offers phase 1 screens and bill line (BD-160 j, k) — branch `claude/project-onboarding-plan-09477b`

Local only (dev PG16 on 5433, mock adapters, jsdom). No printer, Counter PC, print agent or live server was contacted. The printed bill gains one line ("Dish offers -51.00" above the coupon); the owner is asked before the deploy that brings it to the Counter.

| Check | Result | Evidence |
|---|---|---|
| S1 RBAC | PASS | The Admin "Dish price cuts" tab calls only A-35..A-37 with the staff token; the server checks ADMIN on each (`dish-offers.pg16` "RBAC"). |
| S2 PII | PASS | The menu note, cart line and bill line show amounts and dish names only. NOT_FOR_THESE_DISHES details carry at most 10 dish/portion names (menu data, no personal data). |
| S4 Inputs | PASS | The Admin form checks rupees, percent (1–90), plates (1–99) and dates before sending (`adminDishOffers.test` "says what is wrong"); the server checks again (14 hostile bodies, S4 above). Dishes come only from the live Admin menu; archived dishes are not offered. React escapes every name. |
| Money tampering | PASS | The browser only shows `online_pricing`; Pay online sends no amount. A failed payment retried (#8) is charged the frozen amount even after the offer is switched off (`dish-offers.pg16` "retried"). |
| Races | PASS | Five sessions racing for the last use of a chosen-dishes code: one attempt, the rest USED_UP (`dish-offers.pg16` "race"). |
| S3, S5–S10 | N/A | No new route, cookie, upload, webhook, SSE/WSS, secret, dependency or loopback change. |

Commands: `pnpm verify:fast` (121 files, 1656 pass); `BVR_PG_PORT=5433 pnpm test:pg16` (52 files, 843 pass, 3 skipped); `pnpm build:web` + `check:bundle-budget` PASS (gzip 102.64/105, br 88.54/90 KiB).

### 2026-12-23 — Handover PIN by WhatsApp, channel button, rider phone with the PIN (BD-163) — branch `claude/project-onboarding-plan-09477b`

Local only (dev PG16 on 5433, mock WhatsApp and Cashfree adapters, jsdom). Meta was not contacted; no template was submitted. Counter PC, printers and print agent untouched; printed slips unchanged.

| Check | Result | Evidence |
|---|---|---|
| S2 PII / secrets | PASS | The PIN is sealed in the outbox (BD-24) and replaced by `[REDACTED]` once the row settles (`wa-dispatch.pg16` "sent then wiped"); it is not in logs (same test) or in `order_state_events.metadata_json` (`flows.pg16` resend). It goes only to the order's customer phone (`writers.pg16`, `wa-dispatch.pg16`). |
| S3 Access (IDOR) | PASS | `rider_phone_e164` is returned only by #14, behind the same cookie gate as the PIN; `?t=`, other customers, forged/revoked cookies and staff tokens still get 403 `PIN_ACCESS_DENIED` (`tracking.pg16` #14, 21/21). The `?t=` status keeps the rider's first name only (G2). |
| Stale codes | PASS | After a Counter resend the old PIN message is dropped as SUPERSEDED, never sent (`wa-dispatch.pg16`); each queued PIN equals the live hashed PIN (`flows.pg16`). |
| S4 Inputs | PASS | The writer refuses a PIN that is not exactly 4 digits, a 4th resend and a missing order lock (`writers.pg16`); the adapter refuses a link suffix or a second value on the PIN template (`whatsapp.test`). The channel button takes only `https://whatsapp.com/channel/<id>` (`wa-templates.test`). |
| S1, S5–S10 | N/A | No new route, role, cookie, upload, webhook, SSE/WSS, dependency or loopback change. |
