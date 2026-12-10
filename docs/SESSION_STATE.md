# Session State (living — update after EVERY milestone, CLAUDE.md Rule 7)

## Now
- **Active slice:** **1 — IN PROGRESS.** Plan validated (V1–V8) and approved 2026-12-10: A1–A5 → BD-29…34, D-A (0006) → BD-35, D-F (hashed status_token) → BD-36. **1.1 done** (`30503e0`), **1.2 done** (migrations 0001–0004 extracted verbatim + CHECKSUMS), **1.3 done** (A1 deps installed; runner, pools, tx helper, live pg16 harness — BD-37), **1.4 done** (schema census: 19 live checks, 7 mutants caught), **1.5 drafted** (0005 + PG16 parse gate, BD-38; applied only in throwaway DBs until P1): dev PG16 `bvr_pg16_dev` runs on 127.0.0.1:5433 with least-privilege roles (BD-27) verified live. Migrations not yet applied to `nagaraju_bvr` (proven only in a throwaway DB: 30 tables / 35 FKs / 67 CHECKs).
- **Branch:** `feat/slice-1-domain` (from `chore/slice-0-workspace` @ `c85a016`), local only. Nothing pushed (BD-10).
- **Last verified commit:** Slice 1.5 — `pnpm verify:slice0` exit 0 (79 tests, 8 files) + `pnpm test:pg16` 47/47 (3 files) + `pnpm db:migrations:checksum` OK.
- **Base:** `main` @ `3753e28` ("Stitch prompts Updated").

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
| 0.11 | `8c81500` | `.github/workflows/ci.yml` (verify:slice0, bundle baseline, gitleaks). **Not executed**: nothing pushed, and its YAML has not been machine-validated locally (no YAML linter installed) |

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
- **BD-23 (partly open, owner):** D-B…D-E approved as BD-24…27; **D-A (0006 hardening) and D-F (hashed status_token) still need a decision**. Evidence reproducible from `docs/plans/db-review/` (scratch container removed after the run; `postgres:16-alpine` image kept).
- **BD-19 (OPEN, owner):** React 19 alone exceeds the 65 KB gz customer budget. Decision needed before Slice 3 (not blocking Slice 1).
- ~~Go not installed~~: resolved 2026-12-10, go1.27.5; `preflight.ps1 -Slice 3 -Strict` exit 0 (BD-09).
- **Native Windows PostgreSQL on :5432:** Slice 1.1 uses `BVR_PG_PORT=5433` (BD-20).
- Docker daemon is reachable (29.4.3), so the Slice 1 precondition is met.
- Deferred to Slice 1.1 per the approved blueprint (BD-18): `docker-compose.dev.yml`, `infra/dev/init-roles.sql` (+ README errata #1), `.env.example` files.

## Scheduled work by slice (owner-approved 2026-12-10)
**Slice 1 (in plan):**
- [x] BD-27 `init-db.sql` least privilege (1.1, `30503e0`; verified live) · [x] census assertions (1.4)
- [ ] BD-26(b) SM1 `SESSION_EXPIRED` guard counts INITIATED + PENDING (1.9)
- [ ] BD-26(a) Class B Txn 1 conditional expiry-extend UPDATE + `checkout-classb-expiry-race.pg16.test.ts` (1.10)
- [ ] BD-24 outbox writer encrypts secret params via `OTP_ENC_KEY` port + `outbox-secrets.test.ts` (1.10)
- [ ] BD-08.1–3 DTOs + route rows in `contracts/rest.ts` (1.7)

**Slice 2 checklist:**
- [ ] #1 BD-24 `waDispatch`: in-memory decrypt right before Meta/SMS; `[REDACTED]` scrub in the same UPDATE → `SENT_ACCEPTED` / `FAILED_TERMINAL`; `FAILED_RETRYABLE` keeps ciphertext; never logged (`wa-dispatch.test.ts`)
- [ ] #2 BD-25 anonymize also scrubs `checkout_sessions`, `notification_outbox`, `print_jobs` payloads; 30-day PII purges (`anonymize.pg16.test.ts`, `retention.pg16.test.ts`)
- [ ] #3 BD-26 sla-timers session-expiry sweep: `FOR UPDATE SKIP LOCKED LIMIT 25` + `NOT EXISTS (… status IN ('INITIATED','PENDING'))`
- [ ] BD-28 / BD-08.1–3 `/api/customer/me`, `/orders`, `/logout` (IDOR + revocation tests); `ngr_cust_sess` only after phone proof
- [ ] BD-27 check: confirm pg-boss needs no TEMP (grant via a new BD only if a test proves a need)

**Slice 3 checklist:**
- [ ] BD-28 web storage model: cart + language in `localStorage`; details form in `sessionStorage` → `localStorage` only after consented `SUBMIT_DETAILS`; "Not {name}? Clear details"; no secrets in web storage (tests)

**Slice 4 checklist:**
- [ ] BD-27 production bootstrap mirrors `init-db.sql` (amends OPS:L57–76)

## Next sub-task
**Slice 1.6 — additive migration 0006 integrity hardening** (plan row 1.6; BD-35, DB_ANALYSIS §7–8).
1. Tests first: turn `docs/plans/db-review/02_gap_probes.sql` (P1–P13) and `04_flow_tests.sql` (N1–N6 negative, F1–F6 positive) into `packages/db/test/migration-0006.pg16.test.ts`: red at target 0005, green at 0006; exact catalog delta; runtime DELETE only on the 6 retention tables; future-table default privilege has no DELETE.
2. Build `packages/db/migrations/0006_bvr_integrity_hardening.sql` from `03_DRAFT_0006_integrity_hardening.sql`; it must parse under PG16 and keep 0005's partial uniques intact.
3. Then **Pause P1**: show the owner the 0005 + 0006 SQL and the census output; only after approval run `pnpm db:migrate` against `nagaraju_bvr`.
Live suites: `pnpm db:up` then `pnpm test:pg16`.
