# Session State (living — update after EVERY milestone, CLAUDE.md Rule 7)

## Now
- **Active slice:** **1 — IN PROGRESS.** 1.1–1.6 done; **P1 approved 2026-12-10**: migrations 0001–0006 applied to the dev DB `nagaraju_bvr` (127.0.0.1:5433), schema identical to the tested reference. BD-38/BD-39 LOCKED. **1.6b done** (generated schema + drift check + IST DATE fix, BD-40). **1.7 done** (contracts: enums, errors, REST registry, SSE/WSS frames, zod-free types entry + web guard, BD-41). **1.8 done** (fsm pure core: pricing/GST, IST store availability, phone, sanitize, display code, public stage, ETA; BD-42). **1.9 done** (fsm 8 machines as transition tables, 90 C1 rows + BD-02/03/R10 rows; BD-43). **P2 approved 2026-12-10** (BD-43 a–l and the BD-02/03/04/07c encodings LOCKED). **1.10a done** (gateway core: lock ranks, CAS, event log, Class A/B idempotency, BD-26(a); BD-44). **Slice 1 verification gate** `pnpm verify:slice1` + git hooks + schema-hygiene suite (BD-46). **Migration 0007** (BD-45, owner-approved 2026-12-11; applied to the dev DB) + `pnpm bench:db` (BD-47). **1.10b done** (effect writers, BD-48). **1.10c done** (command executor; BD-49). **1.11 done** (SSE replay; BD-50). **1.12 done** (dev seed + seed:menu; dev DB seeded; BD-51). **1.13 done** (50× races per lock path, 0 deadlocks; 5 hot indexes verified; BD-52). **Next: Slice 1 exit gate.**
- **Branch:** `feat/slice-1-domain` (from `chore/slice-0-workspace` @ `c85a016`), local only. Nothing pushed (BD-10).
- **Last verified commit:** `b5286fb` (Slice 1.13) — `pnpm verify:slice1` **ALL PASS** (verify:slice0 439 tests / 30 files; test:pg16 304/304 / 18 files; codegen OK; 0 leftover test DBs; dev ledger 7/7). Race suite: 0 deadlocks / lock timeouts in 200 races; mutants 7/7 + index drops 5/5. GitHub CI green at b9dc278.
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
- [ ] BD-27 check: confirm pg-boss needs no TEMP (grant via a new BD only if a test proves a need)

**Slice 3 checklist:**
- [ ] BD-28 web storage model: cart + language in `localStorage`; details form in `sessionStorage` → `localStorage` only after consented `SUBMIT_DETAILS`; "Not {name}? Clear details"; no secrets in web storage (tests)

**Slice 4 checklist:**
- [ ] BD-27 production bootstrap mirrors `init-db.sql` (amends OPS:L57–76)

## Next sub-task
**Every session: run `pnpm verify:slice1` first (needs `pnpm db:up`); it must print ALL PASS.** Performance check (optional, machine-dependent): `pnpm bench:db` (add `--scale stress` for 10× volume).

P2 approved 2026-12-10. 1.10a, 1.10b, 1.10c, 1.11, 1.12, 1.13 done. Dev DB `nagaraju_bvr` is seeded (`pnpm db:seed`; staff PIN 123456, DX:L223).
**Slice 1 is NOT complete (red-team audit 2026-12-11).** Still open: the exit gate. Slice 2 starts only after these.
**Slice 1 exit gate** (plan §4): `pnpm db:reset` (real script: `docker compose down -v` + `up --wait`, so it WIPES the dev DB volume; owner OK before running), `pnpm db:migrate` ×2 (second = 0 applied), `pnpm db:seed` ×2 (idempotent), `pnpm verify:slice1`; then an audit that every Slice 1 plan row and its exit criteria are met, before Slice 2. Owner items waiting: BD-48(e) WA #2 copy; BD-49(m) four notes. BD-51 (a)–(d) LOCKED by the owner 2026-12-11.
Never edit 0001–0007; schema changes need a new 0008+ migration (Rule 9), then `pnpm db:codegen`. Slice 2 purge must delete refresh tokens by `created_at` (BD-45 note).
