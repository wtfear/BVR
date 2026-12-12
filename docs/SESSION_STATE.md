# Session State (living — update after EVERY milestone, CLAUDE.md Rule 7)

## Now
- **Active slice:** **2 — IN PROGRESS** (plan `docs/plans/SLICE_2_PLAN.md` owner-approved 2026-12-11: A1–A5, D1–D6 → BD-30 amendment, BD-54…BD-65, N-30, N-31). Done: 2.0–2.3. **P1 passed 2026-12-11** (owner accepted OPEN items 1–5). Done: 2.4 (BD-63). Staff auth v2 locked as BD-64 (owner-approved, all 8 items). Done: 2.5 adapters (BD-65), 2.3b staff auth v2 (BD-64, BD-66, migration 0008, BD-08.4). Done: 2.6a public checkout #1–#6 (BD-67; 2.6 split into 2.6a/2.6b by the owner), 2.6b payment routes #7–#12 (BD-68; GST always inclusive per owner; #12 live sync moved to 2.7). Done: 2.7 Cashfree webhook #80, cf-recon, #12 live sync (BD-69). P2 (money-path review): owner moved straight on to 2.8 on 2026-12-11; the audit ran 2026-12-12 (SECURITY_AUDIT_LOG): two defects fixed in BD-73, three items await the owner's decision. Done: 2.8a tracking #13/#14/#16/#17 (BD-70), 2.8b re-login and customer account routes (BD-71). Done: 2.9 thermal slips and print-agent WSS #84 (BD-74). **P3 passed 2026-12-12 (BD-75).** Done: 2.10 staff order, rider, refund and availability routes #26–#39 (BD-76, BD-08.5). Done: 2.11 delivery routes #40–#49 (BD-77, BD-08.6). Done: 2.12 live screens #83 (BD-79), 2.13a WhatsApp (BD-80), 2.13b refunds and timers (BD-81). **Next: 2.14** (see `docs/plans/SLICE_2_PLAN.md`). **Slice 1 CLOSED 2026-12-11** (1.1–1.13, BD-38…BD-53).
- **Branch:** `main`, pushed to `origin/main` (`wtfear/BVR`). The owner chose a solo direct-to-main workflow on 2026-12-11 (CLAUDE.md §10): fast-forward pushes only, never force, each push needs `verify:slice1` (pre-push hook) and GitHub CI green. `feat/slice-1-domain` is merged and no longer used.
- **Last verified commit:** Slice 2.13b (this commit) — `pnpm verify:slice1` ALL PASS (unit 878, pg16 709). `origin/main` is at `d180447` (BD-75, CI green, run 48954796159); everything after it is not pushed (owner said "Not now" on 2026-12-12; each push needs owner approval, BD-10).
- **Base:** `main` @ `3753e28` ("Stitch prompts Updated").

## Slice 2 progress
| # | Commit | Milestone |
|---|---|---|
| plan | `518dcd4` | `SLICE_2_PLAN.md` approved; A1–A5, D1–D6 recorded (BD-30 amendment, BD-54…BD-60, N-30) |
| 2.0 | `e2acbf0` | api dependencies (exact approved versions, no install scripts); pg-boss 12 on the boss pool, `pgboss` schema, 5 `stately` queues; BD-27 TEMP check closed (8 pg16 tests, 2 mutants caught) |
| 2.1 | `bcf15b7` | `config.ts` (DX §4.2; production refuses dev values), `app.ts` factory (UUIDv7 request ids, 64 KiB JSON only, C2:L579 redaction + query-value redaction), error envelope for all 47 codes (BD-60: 500 / 400 / 415, no pg text), #85/#86 health; 97 unit + 2 pg16 tests, 6 mutants caught |
| 2.2 | `74f5e4d` | Manifest-driven registry (all 86 routes register; method/path/roles/CSRF/limits from `ROUTES`), staff guard (401/403, #12/#16 optional), CSRF Origin + media type before parsing, per-tier rate limits (IP → global → user/phone), trusted-peer `X-Real-IP`, contracts `freeText`/`PhoneInSchema`/`UuidSchema` (BD-61, N-31); 130 new tests, 9 mutants caught |
| 2.3 | `1700709` | Staff auth #21–#25: Argon2id behind `Semaphore(2)`, per-phone lockout, uniform-time rejects, HS256 JWT with key rotation and token_version kill, rotating SHA-256-stored refresh tokens with 10 s grace and family revoke, forced first PIN change, cookie attributes per C2:L576 (BD-62; RT-08/RT-09 API part); 12 mutants caught. **P1 pause follows.** |
| 2.4 | `78b31a6` | Command bridge: `executeCommandInTx` (fsm) so a Class A key and its command share one transaction; Idempotency-Key gate (UUIDv4); hash over route + actor + path params + body; ExecResult → HTTP; session cookies minted in-txn with refs only stored; Class B wrapper (no txn across the call, disconnect-safe); 32 MiB CacheStore; never-throwing job port (BD-63); 9 mutants caught. P1 accepted by the owner before this. |
| docs | `1292eb3` | BD-64 staff auth v2 locked (single-device Admin/rider, Admin WhatsApp OTP + recovery codes, device-paired Counter/KOT, migration 0008 approved); SLICE_2_PLAN gains 2.3b after 2.5; ROUTE_MANIFEST §B A-13…A-22 pending until 2.3b. |
| 2.5 | `148ebee` | Cashfree / WhatsApp / Turnstile adapters, real + mock, selected by config and injectable (BD-65): undici 5 s, ambiguous = unknown, exact rupee literals, UPI-only + ₹5000 cap, UUID refund idempotency key, copy-code auth template, Turnstile fails closed; 15 mutants caught. |
| 2.3b | `6cd82cc` | Staff auth v2 (BD-64, BD-66): migration 0008 (`staff_auth_challenges`, `staff_recovery_codes`, `family_started_at`), single device per account with `SESSION_REPLACED`, role lifetimes, Admin WhatsApp OTP + resend + recovery codes + `pnpm admin:reset-2fa`, device accounts paired by one-time code (A-13…A-22 registered as BD-08.4), revoke signal for the 2.12 SSE hub; 24 mutants: 23 caught, 1 equivalent (M18: the in-transaction `used_at` CAS still refuses a reused recovery code). |
| 2.6a | `33902a2` | Public checkout #1–#6 (BD-67): store availability (SM8 over live rows, override named with expiry), menu orderable at three levels with `menu_version = SUM(menu_items.menu_version)`, zones without geometry, session create, cart priced from rows (EDIT_BACK walk, MOV/max/stock/expiry), details (consent, blocked, zone check by haversine against the row radius, no-GPS only via `allow_manual_verify`, ADDRESS_CHECK recovery), AT-07 identical answers; fsm `UPDATE_CART` also stores the note and menu version. 35 pg16 + 21 unit tests; 16 mutants: 15 caught, 1 equivalent |
| 2.6b | `f8dc116` | Payment routes #7–#12 (BD-68): prepaid/retry Class B with BD-26 extension before Cashfree, G1 URL, `ngr_order_sess` on `SELECT_PREPAID`; COD Class A behind a bound `ngr_cust_sess` or fail-closed Turnstile, UPI-only first order with 0 WA rows, caps, 3 rate tiers (registry `phoneOf`); OTP verify issues `ngr_cust_sess` 90 d; switch-cod Class B with best-effort sibling terminate; #12 DB-only poll with ownership. GST fixed INCLUSIVE (owner). `payment.pg16` 31. |
| test cleanup | `cfde503` | Owner-requested removal of confirmed duplicate tests (2026-12-11): `migrate` pool test folded into `pools` (now asserts `application_name` bvr-api / bvr-boss); `classa` hash-mismatch, concurrent-duplicates, failed-command and `classb` throw/failed cases (covered by `gateway.pg16`); duplicate 415 `it.each` in `errors.test` (covered by `csrf.test`); seed non-export line in `menu-import.test` (covered by `seed-isolation`); second-`migrate()` no-ops in `census`, `migration-0007`, `migration-0008` (covered by `migrate.pg16`). Kept by owner choice: `flows.pg16` amount-mismatch (only test of the `AMOUNT_MISMATCH` code and unchanged states) and concurrent success webhooks (only same-attempt double-delivery race). Unit 779→775, pg16 494→486, test LOC 9,895→9,823. |
| 2.7 | `d8311f5` | Cashfree webhook #80 + cf-recon + #12 live sync (BD-69): client-secret Base64 HMAC over raw bytes in preParsing (owner), payload-derived dedup id (owner), dedup pre-check → unlocked lookup → stale GET → one txn with webhook_events first; deterministic refusals acked, transient and early (INITIATED) → 503; recon acts only on understood Cashfree answers (new `getPayments`); #12 syncs open attempts after ownership. `CASHFREE_WEBHOOK_SECRET` removed (N-11 done). `cf-webhook.pg16` 20, `cf-recon.pg16` 15. |
| 2.8a | `fa2371f` | Customer tracking #13 public status, #14 delivery PIN, #16 receipt, #17 rating (BD-70). Owner split 2.8 into 2.8a/2.8b and chose an in-memory OTP for #15 (2.8b). `?t=` hashed + constant-time, uniform 404; `status` mirrors `public_stage` (C1:L534); #14 cookie-only, uniform 403, rotated PIN (AT-02), no-store; two-shape receipt; one-shot guarded rating UPDATE. RT-19b/c IMPLEMENTED. `tracking.pg16` 20. |
| 2.8b | `6667ee2` | #15 WhatsApp re-login (in-memory HMAC code, owner; Turnstile → ?t= → code; no phone oracle; order-bound ngr_order_sess), A-10 me, A-11 own orders (µs keyset cursor), A-12 logout (revoke + end order session + clear cookies), #18–#20 saved addresses (zone-checked, sanitised, ≤ 3 LRU under a row lock) (BD-71). `customer.pg16` 22, `reauthStore.test` 5. |
| BD-72 | `cdc90b1` | Owner request before 2.9: #15 sends 3/h and code checks 10/h per phone in separate buckets; A-14 resend refuses a locked Admin. `customer.pg16` 25, `auth.pg16` +1, `ratelimit.test` +2. |
| BD-73 | `e0abe50` | P2 audit fixes: the customer row is locked before the open-COD count; #8 resumes an unconfirmed (`INITIATED`) attempt, +15 s recon, `ngr_order_sess` delivered on #8 when #7 never did. `payment.pg16` 47, `cf-recon.pg16` 16. **2.13 must sweep `INITIATED` attempts past expiry.** |
| 2.9 | `c4c0702` | Thermal slips A–D and print-agent WSS #84 (BD-74): byte-exact renderers, KOT privacy guard with `NOTE WITHHELD`, print queue transitions (order locked before the job), hub with token rotation, stale skip, resend, heartbeat health, RED alert on a kitchen failure; `tools/mock-printer` now holds two real TCP printers and an end-to-end test drives them. `slips` 32, `slips.pg16` 10, `kotPrivacy` 21, `print-wss.pg16` 21; 20 mutants caught. **P3 pause follows (print + PII review).** For 2.10: #30 uses `queueSlip`; a reprint of a paid COD bill must not say COLLECT; a cancel-slip reprint needs its reason. |
| BD-75 | `d180447` | P3 passed. Cashfree `order_expiry_time` 10 / 5 min (ours stays 22 / 17); `print_slip_config` template for bill and KOT; legal name on the bill when it differs; support phone on #16; printer-routing and live-edit tests on two real TCP printers. **Before launch: create a 10 min and a 5 min order on the Cashfree sandbox.** |
| 2.10 | `059b838`, tests `4a0a3f4` | Staff routes #26–#39 (BD-76, DTOs BD-08.5): kitchen-safe order reads, #28 transitions with roles taken from the C1 rows and version checks, KDS cancel ack, reprints with the E26 fallback and `COD - PAID` bills, rider duty, Class B refunds with recovery, manual refund confirm, shift cash tally, sold-out switches. Typed reasons are kept in the audit log unless they name the customer. `staff-orders.pg16` 17 after the owner's testing rule (was 28); all 29 mutants caught. **For 2.13:** `cf-refund` worker, sweep of `REFUND_DUE` rows with a lost job, 30 min `REFUND_FAILED` reminder. |
| 2.11 | `8a7807f` | Delivery Boy routes #40–#49 (BD-77, DTOs BD-08.6): own bags and history, doorstep wizard, Class B dynamic QR through Cashfree Order Pay (one attempt per order, COD stays `UNCOLLECTED` until a QR can be shown), switch to cash that survives a Cashfree timeout (AT-03), offline COD + PIN sync with replay (RT-04 server side), `ASSIGNMENT_REVOKED` + cash report. `delivery.pg16` 18; 28 mutants: 26 caught (two after adding the missing assertion: another rider's history, a cash note with a phone number), 1 equivalent (Txn 2 checks the QR state again), 1 showed a duplicate check, which was removed. Server-to-server access is now optional (BD-78). **Gate note:** one run of the gate failed (8 lock or time limits; 168 s instead of 87 s, database checkpoints above 3 s); the same files passed alone and the whole gate passed on the next runs, so it was a slow disk, not the code. |
| BD-78 | `3b0bbc9` | Owner request before 2.12: the doorstep QR works without Cashfree S2S approval. `CASHFREE_DOORSTEP_QR_MODE=hosted_url` (default) shows our page address, `s2s_qrcode` the native UPI QR; public lookup A-23; a failed hosted try also closes the Cashfree order (owner). `delivery.pg16` 21; 10 mutants caught. **The `/pay/doorstep` page is Slice 3; until then the hosted QR opens nothing.** |
| 2.12 | `8f3743d` | Live staff screens, SSE #83 (BD-79, `PAYMENT_ALERT` BD-08.8): one reader in `event_seq` order for all screens, gapless resume (AT-01), role-scoped, streams end with their session, 20 in all / 4 per person, 64 KB slow-reader cut-off; a wrong payment amount alerts Counter and Admin. `sse.pg16` 17. Mutation check: every seeded fault that changes behaviour is caught (survivors of the first run got stronger tests and were re-run); one is equivalent (revoke with the new session's own version). |
| 2.13a | `68d8f7f` | WhatsApp (BD-80, `STAFF_ALERT` BD-08.9, dev routes BD-08.10): `wa-dispatch` with decrypt-at-send and `[REDACTED]` scrub, 5 / 15 s retries, replaced PINs never sent, Meta webhook #81/#82, 131042 breaker, WA #2 for a late payment without an order (BD-58). `wa-dispatch.pg16` 12. 26 mutants: 21 killed at once, 4 after stronger scenarios (a stalled worker's late answer, two billing failures with the flag row present, `read` without `delivered`, a message the adapter refuses to build). The 26th, without the `webhook_events` row, is equivalent: the C1 state table already refuses a repeat. |
| 2.13b | (this commit) | Refunds and timers (BD-81): `cf-refund` (409 = accepted, 30 s / 2 min / 10 min, looks after 1 h and 24 h), `REFUND_STATUS_WEBHOOK` on #80, `sla-timers` every 15 s (sessions, expired attempts, COD 10 min, KDS 5 min, 90 min post-close RT-16, lost jobs, reminders, agent offline), 90 s kitchen alarm with `OVERLAY_SYNC`. `cf-refund.pg16` 11, `sla-timers.pg16` 10 with its own 50× race. 37 mutants: 31 killed at once, 2 after stronger scenarios (a row that moves under the webhook, an override cleared early), 4 equivalent (a timer pre-filter loosened, where the FSM guard refuses the same rows). |

## Completed milestones (Slice 0)
| # | Commit | Milestone |
|---|---|---|
| 0.1 | — | `git clone -c core.autocrlf=false` into `Documents\BVR`; branch `chore/slice-0-workspace`; HEAD verified `3753e28` |
| 0.2 | `9348442` | `.gitattributes` (LF; `.ps1` CRLF working copy) + `.editorconfig`; renormalize = no content change |
| 0.3 | `9b5b144`, `e57c768` | Non-normative companion extract (BD-R02); `git mv`-only doc normalization via idempotent `tools/normalize-docs.ps1` (BD-22) |
| 0.4 | `09590a5` | `docs/MANIFEST.sha256` (11 frozen docs, BD-01) + `tools/verify-docs.mjs` + 12 tests |
| 0.5 | `0f2ff48` | Root pnpm workspace (pnpm 12.21.0 pin, Node ≥24.11 <25), strict TS base, vitest config, stubs (BD-12, BD-13) |
| 0.6 | `2cb279d` | Skeletons `@bvr/{contracts,db,fsm,api,web,mock-printer}` + print-agent README (BD-17) |
| 0.7 | `583886c` | 4-layer import-DAG enforcement + self-test fixtures (BD-16) |
| 0.8 | `af80f6d` | EOL / PS-5.1 ASCII gate, `verify:slice0` wired |
| 0.10 | `f8846af` | `tools/preflight.ps1` + bundle measurement; N-28 baseline (BD-19) — committed before 0.9 so the measurement could feed DECISIONS |
| 0.9 | `9f87a51` | `CLAUDE.md` (Rules 1–9 + router), `DECISIONS.md`, `RT_REGISTER.md`, `ROUTE_MANIFEST.md` (86 ops), `SECURITY_AUDIT_LOG.md`, this file |
| 0.11 | `8c81500` | `.github/workflows/ci.yml` (verify:slice0, bundle baseline, gitleaks). Executed on GitHub since the first push (2026-12-11) and green on every push since; the PG16 job was added by BD-34 |

## Exact passing verification (Slice 0 exit gate @ `8c81500`)
```
pnpm install --frozen-lockfile        -> lockfile passes supply-chain policies; +177 packages
pnpm verify:slice0                     -> exit 0
  verify:docs        OK (11 frozen docs, 2 known-stale README warnings = BD-01)
  verify:eol         OK (94 tracked files LF in index; .ps1 ASCII-only)
  typecheck          tsc -b (5 composite projects) + apps/web --noEmit: 0 errors
  lint               eslint . --max-warnings 0: clean
  lint:dag           depcruise: no dependency violations (7 modules, 6 dependencies)
  lint:dag:selftest  OK (8 planted violations detected, controls clean, 3 real edges resolved)
  test:unit          vitest 5.1.2: 4 files, 28 tests passed
CRLF entries in index (excluding .ps1): 0
dirty entries: 0
preflight: 14 checks; 0 FAIL needed by Slice <= 0; 1 FAIL needed later (Go, Slice 3)
N-28: empty React 19 customer entry = 66.01 KiB gzip / 56.91 KiB brotli (101.6% of 65 KiB)
```
Full transcript of the run: `%TEMP%\bvr-slice0-exit-gate.txt` (ephemeral).

## Active blockers / deferred
- **BD-23:** D-A applied as migration 0006 (BD-35); D-F resolved as BD-36 + BD-48(a) (derived, hashed status token). Nothing open here.
- **BD-19 (OPEN, owner):** React 19 alone exceeds the 65 KB gz customer budget. Decision needed before Slice 3 (not blocking Slice 1).
- ~~Go not installed~~: resolved 2026-12-10, go1.27.5; `preflight.ps1 -Slice 3 -Strict` exit 0 (BD-09).
- **Native Windows PostgreSQL on :5432:** Slice 1.1 uses `BVR_PG_PORT=5433` (BD-20).
- Docker daemon is reachable (29.4.3), so the Slice 1 precondition is met.
- Deferred to Slice 1.1 per the approved blueprint (BD-18): `docker-compose.dev.yml`, `infra/dev/init-roles.sql` (+ README errata #1), `.env.example` files.

## Scheduled work by slice (owner-approved 2026-12-10)
**Slice 1 (in plan):**
- [x] BD-27 `init-db.sql` least privilege (1.1, `30503e0`; verified live) · [x] census assertions (1.4)
- [x] BD-26(b) SM1 `SESSION_EXPIRED` guard counts INITIATED + PENDING (1.9; mutant caught)
- [x] BD-26(a) Class B Txn 1 conditional expiry-extend UPDATE + `checkout-classb-expiry-race.pg16.test.ts` (1.10a; 4 race cases, mutants caught)
- [x] BD-24 outbox writer seals secret params via `OTP_ENC_KEY` (1.10b; `effects/writers.pg16.test.ts` "outbox writer (BD-24)")
- [x] BD-08.1–3 DTOs + route rows in `contracts/rest.ts` (1.7) · owner may replace the interim `INVALID_STATE_TRANSITION` copy (BD-41c)

**Slice 2 checklist:**
- [ ] #1 BD-24 `waDispatch`: in-memory decrypt right before Meta/SMS; `[REDACTED]` scrub in the same UPDATE → `SENT_ACCEPTED` / `FAILED_TERMINAL`; `FAILED_RETRYABLE` keeps ciphertext; never logged (`wa-dispatch.test.ts`)
- [ ] #2 BD-25 anonymize also scrubs `checkout_sessions`, `notification_outbox`, `print_jobs` payloads; 30-day PII purges (`anonymize.pg16.test.ts`, `retention.pg16.test.ts`)
- [ ] #3 BD-26 sla-timers session-expiry sweep: `FOR UPDATE SKIP LOCKED LIMIT 25` + `NOT EXISTS (… status IN ('INITIATED','PENDING'))`
- [ ] BD-28 / BD-08.1–3 `/api/customer/me`, `/orders`, `/logout` (IDOR + revocation tests); `ngr_cust_sess` only after phone proof
- [x] BD-27 check: pg-boss 12 needs no TEMP, no CREATE, no extension (2.0, BD-54; `apps/api/test/workers/boss.pg16.test.ts`)

**Slice 3 checklist:**
- [ ] BD-28 web storage model: cart + language in `localStorage`; details form in `sessionStorage` → `localStorage` only after consented `SUBMIT_DETAILS`; "Not {name}? Clear details"; no secrets in web storage (tests)
- [ ] BD-78 `/pay/doorstep?aid=` page (public, en/te): A-23 → `OPEN` opens Cashfree hosted checkout (JS SDK v3, `_self`), `PAID` "show the rider", `CLOSED` "pay cash; money already taken is returned". The rider app draws `qr_payload` as a QR when `qr_mode = HOSTED_URL`. Whitelist the domain at Cashfree; try it on the sandbox.

**Slice 4 checklist:**
- [ ] BD-27 production bootstrap mirrors `init-db.sql` (amends OPS:L57–76)

## Next sub-task
**Every session: run `pnpm verify:slice1` first (needs `pnpm db:up`); it must print ALL PASS.** Performance check (optional, machine-dependent): `pnpm bench:db` (add `--scale stress` for 10× volume).

P2 approved 2026-12-10. 1.10a, 1.10b, 1.10c, 1.11, 1.12, 1.13 done. Dev DB `nagaraju_bvr` is seeded (`pnpm db:seed`; staff PIN 123456, DX:L223).
**Slice 1 is CLOSED (2026-12-11).** Clean-slate exit gate (plan §4), run live on `f1ad7fa` during the cold-context exit audit: `pnpm db:reset` exit 0 (dev volume wiped, container Healthy) · `pnpm db:migrate` ×2 → `OK (7 applied)` then `OK (0 applied)` · `pnpm db:seed` ×2 → second run a strict no-op (row contents AND `xmin` identical in all 8 seeded tables; `pin_hash` unchanged) · `pnpm verify:slice1` ALL PASS (439 / 304) · `pnpm bench:db` 11/11 within budget (status change p95 13.6 ms ≤ 60; 8 workers 265 txn/s ≥ 100) · 0 leftover `bvr_t_*` DBs. `bench:db` is **not in CI by design** (timings depend on the machine; the stable guarantees, index plans, are in `verify:slice1`). Every Slice 1 plan row 1.1–1.13 has its commits.
**Exit-audit fixes (owner-approved 2026-12-11), re-verified at `72decf6`:** P1-1 menu import moved to `packages/db/src/menu-import.ts` and exported from `@bvr/db` (`d6f7074`) · P2-1 `cod_verification_otps` locked at BD-07b rank 1b inside the command graph (BD-49(m)(1) LOCKED, `648bb2e`) · P2-2/P2-3 doorstep in-flight race E + both-interleavings assertions in races A/B (`9c1d394`) · P2-5 BD-53 image_key / zone-write rules (`72decf6`) · P3 docs (this file, RT register, CLAUDE.md §9/§10).
**Deep security audit (2026-12-11, read-only, then 3 owner-approved fixes):** `cmd.machine` allow-list before `sql.raw` (live-confirmed raw 500 before), exact-SQLSTATE red-team RT-F, non-vacuous RT-D, bare-PIN RT-E, live pool-timeout test `packages/db/test/pools.pg16.test.ts`. Open notes for Slice 2/4 are in `docs/SECURITY_AUDIT_LOG.md` (money-column UPDATE needs 0008 + Rule 9; KOT PII substring guard; free-text control chars; prod bootstrap).
**Next: Slice 2 (`apps/api`).** Plan first: draft `docs/plans/SLICE_2_PLAN.md` from C2 §5–§8 and `docs/ROUTE_MANIFEST.md`, owner approval before code. Carried into Slice 2 (all recorded): BD-52(b) the real `sla-timers` sweep keeps the RT-11b query shapes and gets its own race test; BD-53 rules for routes #63/#65/#66; route #64 uses `importMenu` from `@bvr/db`; RT-11a webhook unlocked pre-lookup. Owner items still open, none blocking Slice 2 start: BD-48(e) WA #2 copy and BD-49(m)(3) WA #2 for an order-less late capture (before the WhatsApp dispatcher); BD-49(m)(4) `gst_mode` timing (before the checkout routes); BD-49(m)(2) informational; BD-41/42/44 review notes; BD-19 (Slice 3.3); N-01/N-02 (P5); N-15 (P6).
Never edit 0001–0007; schema changes need a new 0008+ migration (Rule 9), then `pnpm db:codegen`. Slice 2 purge must delete refresh tokens by `created_at` (BD-45 note).
