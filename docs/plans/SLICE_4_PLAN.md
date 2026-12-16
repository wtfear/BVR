# Slice 4 plan: production deploy, release signing, launch readiness

**APPROVED by the owner 2026-12-15** (with the domain, naming, Cloudinary and deploy-filter changes in §5–§6;
recorded as BD-99). Drafted 2026-12-15 after Slice 3 closed (BD-98).
Sources: C2 §10 L675–851, OPS (`docs/06_DEPLOYMENT_SECOPS_QA.md`) L13–172, README §4 errata, BD-27, BD-39, BD-53,
BD-56, BD-64, BD-69, BD-90, BD-95, BD-R30–R32, BD-R40, N-12–N-19, N-26, N-31, `docs/plans/SLICE_3_EXIT_CHECKLIST.md` §3.
The untracked `docs/09_production_deployment_runbook.md` was read as input only; §2 lists where it disagrees with
the repo. The repo and the canonical docs win.

## 1. Goal and exit

Slice 4 ends when a commit on `main` can be deployed to production by a gated pipeline, rolls back by itself on a
failed health check, and a signed print-agent release can be installed and updated on the Counter PC. Go-live itself
(the 16 Day-0 gates, C2 §10.6.1) needs the vendor accounts and the shop hardware, so it is a separate checklist the
owner runs, not a code gate.

## 2. Where the untracked runbook disagrees with the repo (fix in Slice 4 docs, never copy as is)

| # | Runbook says | Repo says | Effect if copied |
|---|---|---|---|
| R1 | `CASHFREE_WEBHOOK_SECRET` env var | There is none: Cashfree signs webhooks with the client secret (BD-69) | Unknown env var; operator hunts for a secret that does not exist |
| R2 | Customer bundle ≤ 65 KB gz | 105 KiB gz / 90 KiB Brotli, ratchet-only (BD-90 a) | Branch protection names a gate that can never pass |
| R3 | Migrations 0001–0004, "30 tables" checks | 0001–0008 are live (0005–0008 additive, BD-06) | Post-migration checks fail; wrong counts |
| R4 | `node packages/db/dist/migrate.js` | `packages/db/dist/cli/migrate.js` | Deploy migration step fails |
| R5 | Prod role SQL copies OPS:L57–76 (default privileges incl. DELETE on every future table) | BD-27 (CONNECT revoked from PUBLIC, no TEMP for runtime) and BD-39 (DELETE only on the 6 retention tables; re-running the OPS grant after 0006 silently re-adds DELETE) | Weaker least privilege than tested in dev |
| R6 | Admin bootstrap: `gen_random_uuid()` insert as `app_runtime`, hashed with the npm `argon2` package | Ids are UUIDv7 from the app; PINs use `hashPin` (node:crypto Argon2id, BD-30); Admin login needs WhatsApp OTP or a recovery code (BD-64) | Image has no `argon2` package; Admin has no recovery codes |
| R7 | Agent: paste the token into the 9191 page, which stores it with DPAPI; config written with `Set-Content -Encoding UTF8` | The agent will not start without a token; first token comes from `--protect-token`; 9191 only *rotates* a DPAPI token. PowerShell 5.1 UTF8 writes a BOM the strict reader rejects | Agent never starts on install day |
| R8 | Caddy sets `X-Real-IP` from the raw `CF-Connecting-IP` header | N-31: use Caddy's trusted client IP | A client that reaches the origin directly picks its own rate-limit IP |
| R9 | CSP `connect-src` lacks `challenges.cloudflare.com` | BD-R32 adds it to `script-src`, `frame-src`, `connect-src` | Turnstile can break on checkout |
| R10 | `apt-get install docker-compose-plugin awscli` | BD-R40: `docker.io docker-compose-v2` from the Ubuntu archive | apt fails on a stock Ubuntu 24.04 |
| R11 | `deploy-prod.yml` runs on every push to `main`, with no dependency on CI, no Node/pnpm setup and no Trivy install | CI must be green first (CLAUDE.md §10); N-16 orders supply-chain checks | A red commit can reach production |
| R12 | Branch protection: "require a pull request" | Owner's solo direct-to-main workflow (CLAUDE.md §10, BD-10) | Blocks the owner's own pushes |
| R13 | Logging driver `journald` | C2:L695 `json-file` | Needed for the 03:20 audit archive (BD-R30): record as a BD, not a silent change |

The runbook's domain (`nagarajurestaurant.in`) and resource names (`nagaraju-*`) are also replaced by §6.

## 3. Sub-steps (each one Conventional Commit, test-first where code)

| Step | What | Key files | Proof |
|---|---|---|---|
| 4.0 | This plan, approved; BD-99 for the owner's decisions | `docs/plans/SLICE_4_PLAN.md`, `docs/DECISIONS.md` | Owner OK |
| 4.1 | Production api image: multi-stage `apps/api/Dockerfile` (Node 24, prod deps only, non-root, `packages/db` migrations + compiled CLIs), `.dockerignore` | `apps/api/Dockerfile` | `docker build` in CI; container boots against PG16 in CI and answers `/api/healthz` + `/api/readyz`; migrate CLI runs from the image; Trivy HIGH/CRITICAL = 0 |
| 4.2 | Prod DB bootstrap SQL mirroring `infra/dev/init-db.sql` (BD-27, BD-39, errata #1, N-13 RDS `SET ROLE` workaround) + idempotency guard; database `bangaruvakili_bvr` | `infra/prod/bootstrap-roles.sql` | Run on a fresh PG16 in CI, then migrate, then the census test asserts the same privileges as dev |
| 4.3 | Production first-Admin CLI: UUIDv7, `hashPin`, **prints 10 one-time recovery codes** so the owner can sign in before Meta WhatsApp is approved (owner 2026-12-15), refuses if an Admin exists, reads the PIN without echo | `apps/api/src/cli/bootstrapAdmin.ts` | pg16 tests: creates once, second run refuses, a recovery code signs in (A-13), no PIN or code in logs |
| 4.4 | Caddyfile + compose for production on `order.bangaruvakili.in`: CSP per BD-R32 plus Cloudinary images (`img-src https://res.cloudinary.com`), `X-Real-IP` from the trusted client IP (N-31), SSE path `/api/sse/stream` unbuffered, `try_files` like `vite preview`; logging decision R13 | `infra/prod/Caddyfile`, `infra/prod/docker-compose.yml` | `caddy validate` in CI; a test that a spoofed `CF-Connecting-IP` from a non-Cloudflare peer does not change the client IP |
| 4.5 | **DONE (BD-110)** Host scripts: Cloudflare-only `DOCKER-USER` refresh (fail-safe), systemd units, backup (`--exclude-schema=pgboss`) and audit archive to **AWS S3** in `ap-south-1` (BD-101; private buckets, Block Public Access, SSE, lifecycle 30 d / 365 d). Lightsail cannot take an IAM role, so the host uses a separate IAM user that may only `PutObject` / `GetObject` on those two buckets; restore drill | `infra/prod/scripts/*.sh`, `infra/prod/systemd/*` | `shellcheck`; backup + restore round trip against a scratch PG16 in CI (age-encrypted, count query) |
| 4.6 | **CODE DONE (BD-113 Cloudinary, BD-114 Sentry)**; live proof at the first real upload. **Cloudinary image storage** (owner 2026-12-15, replaces R2 for menu images; amends BD-56): `CloudinaryMedia` implements `ImageStoragePort` with a signed REST upload over `fetch` + `node:crypto`, **no new npm SDK**; `overwrite: true`, `invalidate: true`; **reuse the existing 267 menu photos, normalized once** (owner 2026-12-15: Claude may change existing Cloudinary data as the requirements need; BD-102 supersedes BD-101 (c)). One photo per dish, no duplicates (inventory `docs/ops/cloudinary-menu-inventory.csv`). After the real menu import (T-03), `tools/cloudinary-normalize.mjs` (dry run by default, `--apply` only after the owner reviews the dry-run table) **renames** each photo to `bangaruvakili/menu/<sku lower-case>` from a reviewed `sku → public_id` map (rename keeps the asset: no re-upload, no quality loss) and sets `image_key = menu/<sku>.jpg` (a BD-53 key) and `image_url` from `publicUrl(key)`. So every photo, old or uploaded later, resolves through one rule: `publicUrl(menu/<slug>.<ext>)` = `https://res.cloudinary.com/<cloud>/image/upload/f_auto,q_auto,c_limit,w_<cap>/bangaruvakili/menu/<slug>` (the extension only records the stored format; `f_auto` serves WebP/AVIF to phones). Photos with no menu item stay where they are and are listed for the owner; Cloudinary's demo `samples/*`, `sample` and `main-sample` may be deleted with the owner's OK; env `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` (secret; never logged); route #63 keeps RT-18b (`isWebp`, 2 MB, one file) and the BD-53 key rule before any upload. The signature algorithm and parameter rules are read from Cloudinary's own docs at 4.6 and cited, not assumed. Plus **Sentry at launch** (`SENTRY_DSN`) with PII scrubbing | `apps/api/src/adapters/media.ts`, `apps/api/src/config.ts` | Unit tests with a stubbed `fetch`: exact signed form fields, secret never in the request URL or logs, non-WebP refused before any network call, a Cloudinary 4xx/5xx maps to a clean API error; config refuses half-set Cloudinary vars in production |
| 4.7 | **CODE DONE (BD-112)**; live proof at the first real deploy. `deploy-prod.yml`, triggered by `workflow_run` of `ci` completing with success on `main` (owner D3), environment `production` limited to `main`: build → push image → migrate from the host → flip api → poll `/api/readyz` → flip web symlink (RT-15) → auto-rollback; SSH per D4. **`concurrency: { group: deploy-prod, cancel-in-progress: false }`** (owner): a running deploy is never cut off, and while one runs only the newest waiting run is kept, which then deploys the tip. **Skip filter (owner's `paths-ignore`):** GitHub ignores `paths`/`paths-ignore` on `workflow_run` triggers, so the first job compares the new commit with the last successful `production` deployment (GitHub Deployments API) and skips the deploy when every changed file matches `docs/**`, `**/*.md` or `apps/print-agent/**`. Comparing with the last *deployed* commit, not the previous push, means a code change is never skipped because a docs-only push came after it | `.github/workflows/deploy-prod.yml`, `tools/deploy-filter.mjs` | Unit tests for the filter (docs-only skips; docs + code deploys; first deploy with no history deploys); a forced failed health check rolls back on the first real deploy |
| 4.8 | `release-print-agent.yml` (tag `agent-v*`): build with `-X main.Version` and `-X main.UpdateKey`, SHA-256, Ed25519-sign the BD-95 manifest, publish exe + `latest.json` as assets of a **GitHub Release** (BD-101; the repo is public, so the counter PC downloads over https with no keys); 4.8 checks the agent updater's manifest URL and changes it only through a tested BD | `.github/workflows/release-print-agent.yml`, `tools/sign-agent-manifest.mjs` | The built agent verifies the signed manifest (existing updater tests + one CI round trip); a tampered manifest is refused |
| 4.9 | Counter PC install script (folder ACL, Defender exclusion, `--protect-token`, Task Scheduler at logon, 1-min restart) and the drill doc for RT-06 / AT-06 | `infra/counter/install-agent.ps1` (ASCII, CRLF) | Run on a Windows CI runner up to the Task Scheduler step; RT-06 drill on the real PC (install day) |
| 4.10 | **DONE (BD-122)** Slice 3 carry-overs: Chromium checkout E2E (COD + prepaid via mock Cashfree), a11y tests for Counter/Admin/Delivery, last hand-written DTOs, customer AA token decision; fix the AdminMenuPage `loadMenu` double-load race found 2026-12-15 | `tools/e2e/`, `apps/web` | New E2E scenarios in `verify:slice3`; the race gets a failing test first |
| 4.11 | Ops docs: corrected production runbook as `docs/ops/PRODUCTION_RUNBOOK.md` (fixes R1–R13, uses §6 names), Day-0 gate sheet, secret rotation playbooks checked against the code, first-login steps (admin:bootstrap, then set store hours 11:00–23:00 per BD-108) | `docs/ops/` | verify:docs; every command checked against repo files |
| 4.12 | **GATE DONE (BD-124)**; Slice 4 closes after 4.11. Slice 4 exit gate: `verify:slice4` = verify:slice3 + image build + bootstrap/migrate/census on fresh PG16 + backup/restore round trip + agent release round trip | `tools/verify-slice4.mjs` | ALL PASS locally and in CI |

## 4. Not in Slice 4 (owner or go-live)

Creating vendor accounts, KYC, template approval, buying hardware, the 16 Day-0 gates, UAT-01…10 and the M1–M6
drills. The plan gives exact steps for each; the owner runs them. Until the printers are bought, printing is proven
with `tools/mock-printer` and `docs/ops/PRINTER_SETUP_AND_VERIFICATION.md` Part A.

## 5. Owner decisions (2026-12-15, BD-99)

| # | Question | Answer |
|---|---|---|
| D1 | Hosting | **As specified:** Lightsail 2 GB + RDS PostgreSQL 16 `db.t4g.micro`, `ap-south-1a` (C2 §10). The owner creates the paid resources; Claude never provisions them. |
| D2 | Staging (N-15) | **No staging.** Before launch the production box runs with Cashfree and Meta sandbox keys; switch to live keys at go-live. Closes N-15. |
| D3 | Deploy trigger | **Automatic** after CI is green on `main`, with auto-rollback on a failed `/api/readyz`. No manual approval step. |
| D4 | Deploy SSH | **AWS OIDC**, port 22 opened to the runner's IP for the run and always closed (`if: always()`). No long-lived AWS keys in GitHub. |
| D5 | Domain | `order.bangaruvakili.in` (root `bangaruvakili.in`) on Cloudflare Free: proxied, SSL Full (strict), Turnstile. Replaces `nagarajurestaurant.in` everywhere Slice 4 writes. |
| D6 | Names | AWS resources `bvr-prod-*` (§6; owner 2026-12-15, BD-104, reverting BD-101 (b)); database `bangaruvakili_bvr`. |
| D7 | Menu images | **Cloudinary** (Free plan) instead of R2 (step 4.6), reusing the photos already in the account (BD-101). |
| D11 | R2 (owner 2026-12-15, BD-101) | **Not used at all.** Backups and audit logs go to AWS S3 in `ap-south-1`; print-agent releases go to GitHub Releases. |
| D12 | WhatsApp templates (owner 2026-12-15, BD-101) | Brand **Bangaru Vakili** in all 8 (Udyam legal name), links on `order.bangaruvakili.in`, #3 ends `- Bangaru Vakili.` (Meta rejects a body ending in a parameter). `pnpm wa:templates`; `--create` only after the owner reviews `--status`. |
| D8 | Sentry | At launch. |
| D9 | First Admin | 4.3 prints one-time recovery codes so the store can be set up before Meta WhatsApp is approved. |
| D10 | Deploy filter | Skip deploys when only `docs/**`, `**/*.md` or `apps/print-agent/**` changed; `concurrency` with `cancel-in-progress: false` (4.7 says how, given the `workflow_run` trigger). |

Consequences: because D3 has no human gate, `deploy-prod.yml` must (a) trigger only from a successful `ci` run on
`main` (never from forks or other branches: the repo is public), (b) refuse to deploy a commit that is not the tip of
`main`, and (c) keep the previous image and web release for one-command rollback.

## 6. Names and inputs

| Thing | Name |
|---|---|
| Public site | `https://order.bangaruvakili.in` (`APP_ORIGIN`) |
| Lightsail instance / static IP / key pair | `bvr-prod-app` / `bvr-prod-ip` / `bvr-prod-key` |
| RDS instance / parameter group / security group | `bvr-prod-pg16` / `bvr-prod-pg16-params` / `bvr-prod-rds-sg` |
| SNS topic / CloudWatch alarms | `bvr-prod-alerts` / `bvr-prod-rds-cpu-credits-low`, `bvr-prod-rds-free-storage-low` |
| IAM deploy role / backup user / AWS CLI profile | `bvr-prod-deploy-role` / `bvr-prod-backup-writer` / `bvr-prod` |
| Database | `bangaruvakili_bvr` (roles `app_migrator`, `app_runtime`, `app_backup` as in dev) |
| S3 buckets (`ap-south-1`) | `bvr-prod-backups` (private, 30 d), `bvr-prod-audit-logs` (private, 365 d); bucket names are global, so 4.5 checks they are free |
| Print-agent releases | GitHub Releases of `wtfear/BVR`, tags `agent-v*` |
| Cloudinary | existing folder `bangaruvakili/menu/` (267 photos, reused); uploads as `bangaruvakili/menu/<sku>` |

Prefix `bvr-prod` (`RESOURCE_PREFIX`, BD-104).
| Container image | `ghcr.io/wtfear/bvr-api:<sha>` |

Account status (owner, 2026-12-15): AWS yes (Mumbai), Cloudflare yes (setting up the domain and Turnstile), Cloudinary
yes (Free), Sentry yes. **Not given yet:** Cashfree status, Meta Business / WhatsApp status, target go-live date.
Shop hardware: not bought yet.

Secrets (passwords, keys, tokens) are never pasted into chat or committed. The owner puts them straight into the
GitHub Environment `production` or the server's `.env.production`; 4.11 lists each one.
