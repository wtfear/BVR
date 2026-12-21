# BVR — Bangaru Vakili / Nagaraju Restaurant Direct-Delivery (Nalgonda) · Engineering Rules

Read this file, then `docs/SESSION_STATE.md`, then ONLY the files the router (§3) names for your task.

## 1. Authority (highest first) — resolve every conflict in this order
1. `docs/canonical/nagaraju_delivery_state_machines_v2_1_0.md` (**C1**: 8 FSMs, 12 Invariants, D-01..D-11, E1..E26, 0001 DDL)
2. `docs/canonical/nagaraju_system_architecture_v2_1_0.md` (**C2**: ADR-01..07, RT controls, 0002/0004 DDL, AT-01..14, gates). Inside C1/C2: transition tables > state labels > prose.
3. `README.md` §4 Day-0 errata (beat unpatched 05/06/C2 bodies).
4. Strictly additive, each owns its domain (explicit rule text > illustrative samples):
   `docs/01_PRD.md` · `docs/02_NFR_COMPLIANCE.md` · `docs/03_UI_UX_DESIGN_SYSTEM.md` · `docs/04_API_CONTRACTS.md` ·
   `docs/05_DEVEX_LOCAL_SETUP.md` · `docs/06_DEPLOYMENT_SECOPS_QA.md` · `docs/07_LAUNCH_OPS_LEGAL_SOPS.md`
5. `docs/08_STITCH_UI_PROMPTS.md`: VISUAL THEME ONLY. Never overrides statutory (FSSAI/DPDP), a11y, routes, copy, enums, limits.
6. `docs/DECISIONS.md` (`BD-xx`): approved amendments. **Check it before asking or guessing.**
- NEVER read, cite or copy from `archive/`, and never follow C2's stale "v2_0" references (sole exception, already done: `docs/ops/COMPANION_EXTRACT_NONNORMATIVE.md`).
- Frozen docs are never edited; amendments go to `docs/DECISIONS.md`. `docs/MANIFEST.sha256` must stay green (`pnpm verify:docs`).

## 2. Operating Rules (mandatory, every session)
1. **Resume protocol.** At session start or after compaction read ONLY `CLAUDE.md` + `docs/SESSION_STATE.md` + the §3 router files for the task.
2. **Selective reading.** Never bulk-read unrelated docs, `archive/` or untouched packages. Read targeted line ranges (grep / section anchors in §3), not whole 1,000-line specs.
3. **Test-first.** Write a failing test that cites doc+line (`C1:L292`) or `BD-xx` BEFORE implementation. Cover happy path, boundaries, invalid transitions, concurrency races and failure recovery. Smoke-only is not acceptable.
4. **Adversarial check before any non-trivial sub-task.** Ask (a) what race, retry, partial failure or clock boundary breaks this? (b) what unverified assumption am I making about locks, types, nullability or external payloads? (c) what if the process crashes halfway? Record any edge case found in the commit body or `docs/DECISIONS.md`.
5. **Completion gate.** Never declare done from code inspection. Re-verify every checklist item and record the actual passing command output (typecheck / lint / lint:dag / test:unit / test:pg16 …) before updating `docs/SESSION_STATE.md`.
6. **Red-team gate.** Anything touching auth, cookies, RBAC, webhooks, SQL, inputs, uploads, SSE/WSS or loopback `:9191` must pass the checklist in `docs/SECURITY_AUDIT_LOG.md`, with a dated entry and test proof.
7. **Checkpoint & decision logging.** After EVERY milestone/commit update `docs/SESSION_STATE.md`: active slice + branch, last verified SHA, completed milestones, exact passing commands, blockers, exact next sub-task + files. Log every architectural/contract/schema decision as `BD-xx` in `docs/DECISIONS.md`, with rationale, files and test IDs.
8. **Zero hallucination.** Never invent endpoints, env vars, library APIs, CLI flags, SQL columns or test results. Verify from repo files, installed package definitions (`node_modules/<pkg>`) or a real command, or stop and ask.
9. **Hard approval gate. STOP AND ASK** before you:
   - change any frozen contract, migration (0005+ content), state transition, money/tax rule or lock rank;
   - add or upgrade a major dependency, or alter the import DAG;
   - push, open a PR, change CI/CD deploy targets or provision paid resources;
   - delete or refactor working modules outside the current sub-task.

## 3. Task → minimal files router (C1/C2 line anchors are stable: frozen + checksum-locked)
| Task | Read only |
|---|---|
| DB / migrations | `docs/DECISIONS.md` (BD-06, BD-07b, BD-R06) · C1 §7.1 L601–959 (0001 DDL L605–958) · C2 §5.5 L310–394 (0002) · C2 §5.6 L395–460 (0004) · PRD §8 L390–512 (0003) · `packages/db/` |
| FSM machine *n* | C1 §2 L41–66 (Invariants) · the machine's section: SM1 L129–188 · SM2 L189–236 · SM3 L237–298 · SM4 L299–362 · SM5 L363–404 · SM6 L405–437 · SM7 L438–460 · SM8 L461–529 · E-table L1000–1025 · `docs/DECISIONS.md` |
| Gateway / locks / idempotency | C2 §5.2–5.4 L237–309 · BD-07a/b · `packages/fsm/src/gateway/` (locks.ts, cas.ts, transaction.ts) · `packages/fsm/src/executor/graph.ts` |
| Pricing / GST / fees | PRD §2 L29–115 · BD-05, BD-R28/R29 · `packages/fsm/src/pure/pricing.ts` |
| Menu / import / variants | PRD §3 L116–264 · BD-06 |
| API routes / DTOs / errors | `docs/ROUTE_MANIFEST.md` · API §1.1 L15–34 · §3 L63–128 · §4 L129–232 · §5 L233–283 · BD-08 |
| SSE / Print-WSS | C2 §6 L461–489 · API §6 L284–302 · BD-07a, BD-R17/R18 |
| Workers / Cashfree / WhatsApp | C2 §7 L490–518 · DX §6 L233–244 · N-08…N-11 |
| Auth / security / CSP | C2 §8 L519–583 · `docs/RT_REGISTER.md` · `docs/SECURITY_AUDIT_LOG.md` |
| UI / theme | UX (all, 243 lines) · ST theme tokens (grep `#302314`) · NFR §3–4 L32–75 · BD-19, N-01…N-07 |
| Print agent (Go) | C2 §9.2 L636–668 · C2 §6.3 L476–489 · NFR §6.4 L198–252 (KOT slips) |
| Infra / CI / deploy | C2 §10 L675–851 · OPS L13–172 · README §4 errata · BD-R30…R32, N-13…N-16 |
| Local dev / env | DX §4–5 L53–232 · BD-18, BD-20 · `tools/preflight.ps1` |

## 4. Workspace & import DAG (CI-enforced, zero cycles)
`contracts`(zod only) ← `db`(contracts, kysely, pg) ← `fsm`(contracts, db, uuidv7, node:crypto) ← `api`; `web` → `contracts` ONLY.
- `fsm`: NO fastify / undici / pg-boss / lru-cache. `fsm/src/pure/**`: NO `@bvr/db`, `pg`, `kysely`. `tools/mock-printer`: no workspace imports. `apps/print-agent` (Go) shares wire formats only.
- Deny-lists live in `tools/lib/dag-policy.mjs`. Changing them is a Rule 9 change. Run `pnpm lint:dag` + `pnpm lint:dag:selftest` before any commit that touches imports.

## 5. Database (PostgreSQL 16 only)
- No PG17/18 features (no native `uuidv7()`, `JSON_TABLE`, `MERGE … RETURNING`). UUIDv7 is generated in the app; UUIDv5 for seeds.
- Migrations 0001–0004 are FROZEN, extracted verbatim and checksum-locked: never edit. 0005+ are additive and hand-reviewed (BD-06).
- Every state change goes through `fsm` `runTransition` (version CAS + `order_state_events` append). No raw status UPDATEs.
- Lock order (BD-07b, ascending only, ascending PK within a rank): 0 `idempotency_keys` · 1 `checkout_sessions` · 1b `cod_verification_otps` (BD-49(m)(1)) · 2 `orders` · 2b `print_jobs` · 2c `coupons` (BD-159) · 3 `payment_attempts` · 4 `delivery_assignments` · 5 `cod_settlements` · 5b `cash_handover_ledger` · 6 `refund_ledger` · 7 `customers`/`display_code_sequences`/`store_*`/`staff_users` · 8 `notification_outbox` · 9 advisory `bvr:event_seq` → event insert (always last, BD-07a).
- Webhooks: unlocked pre-lookup first. Sweeps: `FOR UPDATE SKIP LOCKED LIMIT 25`, one txn per row.
- No PII in `order_state_events.metadata_json`. `app_runtime` has no UPDATE/DELETE on `order_state_events`.

## 6. Money & time
- Integer paise only: no floats, no unrounded division (`roundHalfUp`). Totals are computed server-side and frozen in snapshots.
- Business time is IST via an explicit `'Asia/Kolkata'` tz, never the host TZ. The DB stores `timestamptz`.

## 7. API & security guardrails (DX:L17–20 + decisions)
- G3: every route declares `preHandler: [requireRoles([...])]` from `docs/ROUTE_MANIFEST.md`. NEVER a blanket `/api/admin/*` hook (Counter needs `/api/admin/store/overrides`).
- G1: Cashfree `return_url = ${APP_ORIGIN}/order/return?sid={sid}&aid={attempt_id}`.
- G2: `?t=` receipt/status = zero PII, zero PIN. Full PII only via `ngr_order_sess` / `ngr_cust_sess` / COUNTER|ADMIN JWT. KOT gets zero PII everywhere (BD-R22/R23).
- G4: `ADMIN_DISCRETIONARY_REFUND` is ADMIN-only on `/api/orders/:id/transition`. INSTANT refunds are ADMIN-only (body-level check, BD-R24).
- PRINTER_KOT cancel requires `verbal_kitchen_stop_confirmed === true` (else `422 VERBAL_KITCHEN_STOP_REQUIRED`), then E25 per BD-07c.
- Error catalog = 44 + `INVALID_STATE_TRANSITION` (BD-07d) + `INTERNAL_ERROR` 500, `UNSUPPORTED_CONTENT_TYPE` 415 (BD-60), `COUPON_NOT_VALID` 422 (BD-159). Routes = 86 + approved BD-08 addendum; `/api/dev/*` only when `NODE_ENV !== 'production'`.
- Never commit or paste secrets. Dev uses `CASHFREE_ADAPTER=mock`, `WA_ADAPTER=mock` and Turnstile test keys.

## 8. Frontend
- Customer `/` (entry JS + initial CSS + the `/` menu chunk) ≤ **105 KiB gzip / 90 KiB Brotli**, hard CI fail, ratchet-only downward (BD-19 closed by BD-90 a; 65 KB is unreachable with React). Customer code never imports zod at runtime.
- **Privacy (BD-90 e):** never commit `.env.local`, KYC PDFs or real merchant details; legal pages read `VITE_*` env at build time with non-sensitive fallbacks.
- Telugu via system Noto Sans Telugu. FSSAI marks per 02 (statutory). Contrast tiers: Customer AA, Delivery AAA (≥ 7:1), KDS ≥ 64 px targets, Counter/Admin AA + 2 px focus ring.

## 9. Commands (Windows PowerShell 5.1: no `&&` at the prompt; use pnpm scripts, or `;` + `$LASTEXITCODE`)
```
pnpm install --frozen-lockfile
pnpm verify:slice0            # verify:docs, verify:eol, typecheck, lint, lint:dag, lint:dag:selftest, test:unit
pnpm verify:fast              # per-commit: typecheck, lint, lint:dag, test:unit
pnpm verify:slice1            # full gate (needs pnpm db:up): verify:slice0 + frozen checksums + test:pg16 + codegen drift + dev ledger
pnpm verify:slice2            # Slice 2 exit gate: verify:slice1 + routes conformance + AT ledger + RT register + dev:api boot smoke (BD-89)
node tools/smart-prepush.mjs  # what the pre-push hook runs: only the suites the push can break; --full = verify:slice4 (BD-134)
pnpm verify:slice3            # Slice 3 gate: verify:slice2 + build:web (KYC pre-render) + check:bundle-budget + db:seed + Chromium E2E (BD-90)
pnpm verify:slice4            # everything, on one PC (CI runs the same steps in parallel jobs, tools/ci-job.mjs): verify:slice3 + api image + Trivy + prod-db/caddy/host-scripts checks + signed agent release + actionlint + gitleaks (BD-124)
pnpm build:web ; pnpm measure:web
powershell -NoProfile -ExecutionPolicy Bypass -File tools\preflight.ps1 -Slice 1 -Strict
```
- `test:pg16` and `db:*` are real since Slice 1 (`db:reset` wipes the dev DB volume: owner OK first). Stub still exiting 1 until its slice lands: `dev`. `check:bundle-budget` is real since Slice 3.3 (run after `pnpm build:web`). A stub is never a passing gate.
- Use `curl.exe`, not `curl`. Local dev Postgres: `BVR_PG_PORT=5433`, because native PG holds 5432 on the dev box (BD-20).
- Go (Slice 3+): `go vet ./...` ; `go test ./...` ; `govulncheck ./...`

## 10. Git
- One numbered sub-task = one Conventional Commit. Solo workflow (owner, 2026-12-11): committing directly on `main` is allowed; a feature branch is optional. Every push to `main` must pass the pre-push hook (`tools/smart-prepush.mjs`, BD-134), and `main` must stay green in GitHub CI. Push (fast-forward only, never force) or open a PR only with owner approval (BD-10).
- Pure moves/renames and EOL changes get their own commits. Commit bodies cite doc lines / `BD-xx` and end with the Co-Authored-By trailer.
