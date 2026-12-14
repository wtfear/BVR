# Slice 2 exit gate: draft plan

Status: **APPROVED by the owner on 2026-12-14** (reset the dev DB; CI runs `verify:slice2`; plan as drafted). Recorded as BD-89. Sources: SLICE_2_PLAN row `exit` and §6; C2 §10.7 L834–L851 (AT matrix); BD-11 (the T-14 launch-ops clock starts when this gate passes). One commit: `docs(state): Slice 2 exit gate`. No migration, no new dependency, no contract change.

## 1. What the gate asks (SLICE_2_PLAN §6)

1. `pnpm db:reset; pnpm db:migrate; pnpm db:seed`: the dev database rebuilt from nothing.
2. `pnpm verify:slice2` = `verify:slice1` + the API unit and pg16 suites + routes conformance.
3. `pnpm dev:api` boots with mocks; `/api/healthz` and `/api/readyz` answer 200.
4. AT-01 (HTTP), AT-02, AT-03, AT-07, AT-08, AT-11 and the server parts of AT-14 pass.
5. RT-01, -03, -04, -07, -08, -09, -11a/b, -14, -16, -18a/b, -19b/c are IMPLEMENTED in `docs/RT_REGISTER.md`.
6. SESSION_STATE, SECURITY_AUDIT_LOG (auth, webhooks, uploads, SSE/WSS, workers) and RT_REGISTER are rolled up.

## 2. What already exists

- `verify:slice1` already runs every API unit and pg16 suite (unit 898, pg16 767 on `4344059`).
- Route coverage (BD-88): the real server entry registers all 86 manifest routes and every addendum row (`drain.pg16`), and the 401/403 role sweep covers the manifest and the addendum (`guards.test`).
- The 2026-12-14 exit audit found no P0, and its fixes are pushed (BD-88).
- RT rows: everything in item 5 is IMPLEMENTED except RT-04 (PARTIAL: the server side is done, the offline Dexie replay is Slice 3) and RT-08/RT-09 (marked "API part"; their web halves are Slice 3).

## 3. New work

**`apps/api/test/routes-conformance.test.ts`** (the row's named test). It builds the full app and checks, for every manifest route and addendum row:
- the exact method and path Fastify serves;
- nothing else is served under `/api` (no stray route outside the manifest);
- the policy the registry derives (access, CSRF mode, idempotency class, rate tiers) equals the row.

`drain.pg16` keeps its own registration check: it proves the production entry (`server.ts`), while this test proves the app builder, including production mode without the developer rows.

**`tools/verify-slice2.mjs`, script `verify:slice2`.** It runs `verify:slice1` first, then adds three steps:
1. **AT ledger:** every AT this gate names has at least one test that cites it, read from the test sources. A missing citation fails the gate.
2. **RT register:** each row in item 5 has status IMPLEMENTED, or PARTIAL with only Slice 3 work named. It also checks that every file the row cites exists.
3. **dev:api smoke:** start the built server against the dev database, with the mock adapters from `.env.example`, throwaway secrets and a free port. Check that `healthz` and `readyz` answer 200 and a public route answers 200, then stop the server. CI skips this step with `--no-dev-db`, as it already does for the ledger step.

A self-test (`tools/test/verify-slice2.test.mjs`, like the existing `verify-slice1.test.mjs`) pins the step list.

**AT ledger (§5 of `SECURITY_AUDIT_LOG`, new entry).** Every clause of each AT is mapped to the exact test that proves it. Clauses with no test yet get one before the gate passes. Three are already known (see §4).

**Docs roll-up:**
- `SESSION_STATE`: Slice 2 CLOSED, with the date, SHA and commands.
- `SECURITY_AUDIT_LOG`: Slice 2 summary across auth, webhooks, uploads, SSE/WSS and workers.
- `RT_REGISTER`: final pass.
- `DECISIONS`: BD-89 (the readings below), plus the T-14 start date (BD-11).

## 4. AT clauses to confirm or add (found while planning)

| AT | Clause | Where it stands |
|---|---|---|
| AT-02 | Two `returning_cod_otp` messages to one phone in a row: no `23505` | Not found under an AT tag; probably covered by #9/#15 OTP tests. Confirm, or add one test. |
| AT-03 | 5.5 s timeout on the Cashfree create during `SELECT_PREPAID` | Split today: the adapter turns a timeout into `unknown` (`cashfree.test`), and the route turns `unknown` into 503 (`payment.pg16`). Cite both, or add one end-to-end test with a real 5.5 s delay. |
| AT-11 | 10-minute-old webhook replayed **5 times**; a **5 MB** non-WebP file | Tests replay once and use 2 MB + 1 byte. Extend the replay to 5×, and add the 5 MB polyglot to the upload test. |

The rest are cited by name: AT-01 `sse.pg16`; AT-02 `tracking.pg16`, `sla-timers.pg16`; AT-03 `delivery.pg16`; AT-07 `checkout.pg16` + `payment.pg16`; AT-08 `auth.pg16`; AT-11 `cf-webhook.pg16`, `staff-orders.pg16`; AT-14 parts 1–6 `print-wss.pg16`, `staff-orders.pg16`, `sla-timers.pg16`, `tracking.pg16`.

## 5. Readings (recorded as BD-89)

- **(a)** RT-04, RT-08 and RT-09 count as passed for Slice 2 when their server halves are IMPLEMENTED; the register keeps naming the Slice 3 halves.
- **(b)** "AT passes" means every clause the server can prove has a named, passing test. Browser, Go agent and staging clauses (AT-04, -05, -06, -10, -13; AT-14 Go side) stay with Slice 3 and Slice 4.

## 6. Owner decisions (approved 2026-12-14, all as recommended)

1. **`pnpm db:reset`** wipes the dev database volume (CLAUDE.md §9: owner OK first). The dev data is the seed plus anything you created by hand.
2. **CI:** switch the CI job from `verify:slice1 --no-dev-db` to `verify:slice2 --no-dev-db`, so main stays gated by the slice-2 checks. This changes CI steps, not deploy targets.
3. **T-14 clock (BD-11, locked):** passing the gate starts the launch-ops countdown (LAUNCH:L33–42). This is only a heads-up: the gate commit records the date.
