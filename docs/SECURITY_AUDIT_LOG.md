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
