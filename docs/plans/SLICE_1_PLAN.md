# Slice 1 Plan — contracts + live PG16 database + core domain engine

**Status:** DRAFT — awaiting owner approval (2026-12-10). Nothing in this plan has been executed.
**Database design review:** `docs/plans/DB_ANALYSIS.md` (2026-12-10) Owner approved D-B…D-E on 2026-12-10 as **BD-24…BD-27**, plus **BD-28** / **BD-08.1–3** (customer identity). **D-A (0006) and D-F remain open.** These change steps 1.1, 1.3b, 1.5, 1.9 and 1.10 as noted below.
**Branch:** `feat/slice-1-domain`, cut from `chore/slice-0-workspace` @ `c85a016`. Local commits only (BD-10).
**Basis:** blueprint §3 Slice 1 (approved in principle) + the locked owner answers BD-01…BD-11. Every
line range below was re-checked against the frozen files on 2026-12-10.

## 0. Preconditions (verified 2026-12-10)

| Check | Result |
|---|---|
| Docker daemon | PASS, 29.4.3 linux |
| Go | PASS, go1.27.5 windows/amd64 (Slice 3 precondition met early) |
| `preflight.ps1 -Slice 3 -Strict` | exit 0; 0 FAIL |
| Port 5432 | Native Windows Postgres (pid 8364) → dev container on **5433** (BD-20) |
| Node built-in Argon2id | `crypto.argon2Sync` available on v24.11.0 (used by A2 below) |

## 1. Approvals needed before execution (Rule 9)

| ID | Request | Recommendation |
|---|---|---|
| **A1** | **New dependencies.** These were not added in Slice 0. None of them runs an install script (`npm view`, 2026-12-10). | **Runtime:** `kysely@^0.29.9` + `pg@^8.23.1` (db); `zod@^4.6.7` (contracts, CONTRACTS_ALLOWED_RUNTIME); `uuidv7@^1.2.1` (fsm). **Dev:** `@types/pg@^8.23.1`, `kysely-codegen@^0.20.0` (peer kysely <1, pg <9 ✓), `fast-check@^4.11.0` (PRD 1,000+ property cases, OPS:L179), `libpg-query@16.8.3` (**`pg16` dist-tag**: the N-27 static parse gate, using the PG16 grammar and not `latest`'s PG18). The pnpm release-age policy stays on; versions inside the window resolve to the previous release, never to an exclusion (BD-13). |
| **A2** | **The dev seed needs Argon2id PIN hashes** (DX:L224), but the `argon2` package is server-only (denied in `db` by the DAG) and needs a build-script approval. | Seed hashes the dev PIN with **Node's built-in `crypto.argon2Sync`** using C2:L576 parameters (`m=19456, t=2, p=1`), encoded as a standard PHC string `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>`. No new dependency and no DAG change. Slice 2 adds a cross-check test: the `argon2` package must verify these hashes. |
| **A3** | **Test-database isolation for `test:pg16`.** The census must start from an empty schema, and schema grants are **per database**, so the role bootstrap must be repeatable. | Split dev bootstrap into `infra/dev/init-roles.sql` (cluster-wide: the 3 roles) and `infra/dev/init-db.sql` (per database: OPS:L67–75 grants + errata #1). Each pg16 test file gets a throwaway `bvr_t_<uuid>` database, created through the **dev-only** superuser URL from compose and dropped afterwards. The dev database `nagaraju_bvr` is never touched by tests. |
| **A4** | **CI PG16 job** (CI test topology, not a deploy target) | Enable a `pg16` job: a `postgres:16-alpine` service, a `psql` bootstrap with the same two SQL files, then `pnpm test:pg16`. Runs only once you approve a push. |
| **A5** | **`@bvr/contracts` exports** (keeping zod out of the customer bundle, BD-19) | Add a second export `@bvr/contracts/types` (types plus `as const` enums only, **no zod import**). An ESLint rule forbids `apps/web` from value-importing the root entry. This changes exports, not the DAG. |

The **0005 DDL** (BD-06) is shown to you at P1 before it is applied, as already agreed.

## 2. Sub-tasks (one Conventional Commit each; tests first, Rule 3)

| # | Commit | Tests written first (red) | Implementation | Sources |
|---|---|---|---|---|
| 1.1 | `chore(db): dev PG16 compose and role bootstrap` | `tools/test/compose.test.mjs`: the compose file matches DX §5.1 except for the documented port override; `init-db.sql` contains the **BD-27** lines (PUBLIC revoked on database + schema, CONNECT for the 3 roles, no TEMP for runtime); the bootstrap SQL contains every OPS grant + errata #1 line | `docker-compose.dev.yml` (DX verbatim; ports `127.0.0.1:${BVR_PG_PORT:-5432}:5432`), `infra/dev/init-roles.sql`, `infra/dev/init-db.sql`, `.env.example` ×3 (DX:L67–132 verbatim), real `db:up/down/reset` scripts | DX:L166–195, L67–132; OPS:L57–76; RM:L48–50; BD-20 |
| 1.2 | `feat(db): extract migrations 0001-0004 verbatim, checksum-locked` | `packages/db/test/migrations-frozen.test.ts`: each file equals the source **fence-content** bytes; first/last lines asserted; `CHECKSUMS` match | `tools/extract-migrations.mjs` → `packages/db/migrations/0001…0004_*.sql` + `CHECKSUMS` | **Content ranges:** 0001 = C1:L606–957 · 0002 = C2:L314–392 · 0003 = PRD:L401–511 · 0004 = C2:L399–456 |
| 1.3 | `feat(db): migration runner, pools, tx helper, pg16 test harness` | runner unit tests: ordering, changed-hash refusal, one txn per file, `lock_timeout`/`statement_timeout` set | `src/migrate.ts` (ledger `bvr_meta.schema_migrations`), `src/pools.ts` (api 12 / boss 6 / migrator 2), `src/tx.ts`, BIGINT parser; **pg16 harness**: `vitest.pg16.config.mjs` + real `test:pg16` script; per-file throwaway DB (A3) bootstrapped by running `init-db.sql` against it | BD-R06; C2:L148–157 |
| 1.4 | `test(db): schema census on live PG16 (0001–0004)` | `census.pg16.test.ts`: **BD-27**: PUBLIC has no CONNECT on the database and no USAGE on `public`; a live login by a fresh no-grant role fails with `permission denied for database`; runtime has no TEMP; the **FK map of DB_ANALYSIS §4 asserted edge by edge** (child → parent, delete rule); `server_version_num` ∈ [160000,169999]; 30 tables / 30 explicit indexes / 35 FKs / 67 CHECKs after 0004 (measured baseline); `app_runtime` has no UPDATE/DELETE on `order_state_events`; `pgboss` owner = `app_runtime`; migrate twice = no-op | — | RM:L9; C2:L386; RM:L49 |
| 1.5 | `feat(db): additive migration 0005 import keys and settings seeds` | static parse (libpg-query pg16) + census asserts the exact 0005 deltas | `0005_bvr_import_keys_and_settings.sql` | BD-06; PRD:L33–65, L177–260 |
| 1.6 | `feat(db): additive migration 0006 integrity hardening` (if D-A approved; census asserts the exact 0006 deltas, e.g. +1 FK, +7 explicit indexes, +15 CHECKs as measured in the scratch run) | `docs/plans/db-review/02_gap_probes.sql` + `04_flow_tests.sql` become permanent pg16 tests (red against 0001–0005, green after 0006) | `0006_bvr_integrity_hardening.sql` (from the tested draft) | DB_ANALYSIS §7–8 |
| **P1** | **Pause:** census output + 0005 (and 0006) DDL for your review — nothing touches the dev DB `nagaraju_bvr` before you approve | | | |
| 1.6b | `feat(db): generated Kysely schema + drift check` | `db:codegen:check` (regenerate → `git diff --exit-code`) | `src/schema.ts` | — |
| 1.7 | `feat(contracts): enums, errors, REST manifest, SSE/WSS frames` | enum↔CHECK parity vs `pg_get_constraintdef`; 45 error codes; 86-row manifest conformance against `docs/ROUTE_MANIFEST.md`; G4 role map | `enums.ts`, `errors.ts`, `rest.ts`, `sse.ts` (11), `wss.ts` (6 camelCase), `types` entry (A5) | API §3–6; BD-07d, BD-08, BD-R17/R18 |
| 1.8 | `feat(fsm): pure core` | 9 PRD pricing examples + property cases; AT-12 availability (00:50 IST, expired override, midnight crossing); phone, sanitize (ESC/GS bytes), displayCode, publicStage, eta | `fsm/src/pure/*.ts` | PRD §2 L29–115; C1 SM8; BD-05, BD-R28/R29 |
| 1.9 | `feat(fsm): 8 machines as transition tables` | one test per C1 transition row, per forbidden transition, per domain E-path; BD-02/03/04/07c encodings | `fsm/src/machines/*.ts` | C1 SM1–SM8; E-table L1000–1025 |
| **P2** | **Pause:** transition tables vs C1 + BD encodings | | | |
| 1.10 | `feat(fsm): transition gateway, lock ranks, idempotency` | lock-rank ascend assertion; CAS conflict → `{status, version}`; Class A replay / in-progress / hash-mismatch; Class B two-txn with fake `ExternalCall`; **AT-01b** before the BD-07a sequencing | `fsm/src/gateway.ts` | C2:L237–309; BD-07a/b, BD-R11/R12 |
| 1.11 | `feat(db): role-scoped SSE replay query` | AT-01 + AT-01b at DB level (interleaved xids, `LIMIT 201` → FULL_RESYNC) | `db/src/replay.ts` | C2:L463–474 |
| 1.12 | `feat(db): deterministic idempotent seed` | seed twice = identical row hashes (**`pin_hash` is excluded from `ON CONFLICT DO UPDATE`**, because Argon2 uses a random salt and re-hashing would change rows every run); UUIDv5 namespace; PIN hashes are valid PHC | `db/src/seed.ts`, `seed:menu --file` (template extracted from PRD:L178–260 into a fixture) | DX:L218–232; A2 |
| 1.13 | `test(db): concurrency and index suite` | 50× parallel races per lock path (0 `40P01`, 0 `lock_timeout`); `uq_one_inflight_*`; `EXPLAIN` index scans on the 5 hot indexes | — | AT-09 (DB subset), AT-12 |
| note | **1.9** SM1 encodes **BD-26(b)**: the `SESSION_EXPIRED` guard counts INITIATED + PENDING, TERMINATION_PENDING excluded. **1.10** encodes **BD-26(a)**: the Class B Txn 1 conditional `UPDATE … expires_at = GREATEST(expires_at, now()+27m) WHERE status=$s AND expires_at > now()`, rowcount 1 or `409 SESSION_EXPIRED` before any external call, proven by `checkout-classb-expiry-race.pg16.test.ts` (sweep during a blocked fake ExternalCall; sweep-first → 0 external calls). **1.10** also encodes **BD-24**: the outbox writer encrypts secret params with `OTP_ENC_KEY` via a key port (`outbox-secrets.test.ts`), plus the DB-22 cross-table guards | | | BD-24, BD-26; DB_ANALYSIS §7 |
| exit | `docs(state): Slice 1 exit gate` | | `verify:slice1`; SESSION_STATE, SECURITY_AUDIT_LOG (S4 SQL, S6 replay/race) | Rule 5–7 |

## 3. Adversarial notes already found (Rule 4)

- **Fence drift.** Earlier notes said "C1:L605–958", but L605/L958 are the ```` ```sql ```` fence lines themselves. The extractor takes the content between fences and asserts the opening comment line, so a fence can never leak into SQL.
- **Per-database grants.** `REVOKE … FROM PUBLIC` and `ALTER DEFAULT PRIVILEGES` live inside a database. If they are applied only to `nagaraju_bvr`, test databases silently get `PUBLIC` create rights and the REVOKE census passes for the wrong reason. Hence A3's split.
- **Default privileges are per granting role.** Migrations must run **as `app_migrator`**, not as `postgres`, or `app_runtime` gets no table grants. The census asserts `has_table_privilege(app_runtime, …, 'SELECT')`, which catches this.
- **0002's REVOKE is role-guarded** (`DO $$ … IF EXISTS role`). If `app_runtime` is missing it silently does nothing. Census asserts the privilege is absent **and** the role exists.
- **Crash mid-migration.** One transaction per file plus a ledger row inside the same transaction: a crash leaves the previous version, never a half-applied file. 0004's `pg_constraint` lookup is idempotent only inside that transaction.
- **Clock.** Availability and timers use an injected clock in `'Asia/Kolkata'`. Tests pin 00:50 IST, 23:59→00:00 and the 00:30 cutoff, and never read the host TZ.
- **BIGINT.** `event_seq` stays a string end to end (no `Number()` loss); the parser change is covered by a test with a value > 2^53.

## 4. Exit gate (Slice 1)

```powershell
docker info --format "{{.ServerVersion}}"; if ($LASTEXITCODE -ne 0) { throw "Docker not running" }
pnpm db:reset; pnpm db:migrate; pnpm db:migrate   # second run must be a no-op
pnpm db:seed; pnpm db:seed                         # idempotent
pnpm verify:slice1   # verify:slice0 + test:pg16 + db:migrations:checksum + db:codegen:check
```

## 5. Decisions to record when executed

BD-29 Slice 1 dependencies (A1) · BD-30 Argon2id dev-seed via `node:crypto` (A2) · BD-31 test-DB
isolation + bootstrap split (A3) · BD-32 migration fence-content ranges (§2, 1.2) · BD-33
`@bvr/contracts/types` entry (A5) · BD-34 CI pg16 job (A4) · BD-08.x DTO entries as written in 1.7.
(BD-23…BD-28 were taken by the DB review and the customer-identity decisions.)

## 6. Validation log (2026-12-10, before execution)

| # | Error found in this plan | Fix applied |
|---|---|---|
| V1 | §5 reused BD-23…BD-27, which the DB review and BD-24…28 had since taken | renumbered to BD-29…BD-34 |
| V2 | Branch base pointed at `32b0267`; HEAD is `c85a016` | updated |
| V3 | 0005/0006 steps ran census tests **before** the runner and pg16 harness existed | reordered: 1.3 runner + harness → 1.4 census (0001–0004) → 1.5 0005 → 1.6 0006 → P1 |
| V4 | Census baseline gave only tables/indexes | baseline is now the measured 30 / 30 / 35 FKs / 67 CHECKs; each later migration asserts its exact deltas |
| V5 | `init-db.sql` must also run in every per-test DB, but BD-27's `REVOKE … ON DATABASE nagaraju_bvr` hard-codes the name | the database-level statements use `current_database()` (`format(…) \gexec`), so one file serves the dev DB and every test DB |
| V6 | "Seed twice = identical rows" contradicts Argon2's random salt with `ON CONFLICT DO UPDATE` | `pin_hash` is excluded from the UPDATE set |
| V7 | If D-A is approved, 0006 revokes DELETE from runtime, but routes #53 (overrides), #62 (variants), #79 (device tokens) say `DELETE` | they are implemented as soft operations (`cleared_at`, `archived_at`, `is_active = false`). Categories (#56) are already specified as soft-delete (API:L213) |
| V8 | `test:pg16` is a stub, and vitest's default config excludes `*.pg16.test.ts` | the harness step creates `vitest.pg16.config.mjs` and the real script |

Environment re-checked: Docker 29.4.3 up; port 5433 free; all A1 versions unchanged on npm; `libpg-query@pg16` = 16.8.3; `crypto.argon2Sync` runs on Node 24.11.0 with no warning.
