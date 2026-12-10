# Developer Experience, Local Environment & Coding Standards (v2.1.0)

## 1. Document Metadata & Workstation Prerequisites

* **Project:** Nagaraju Restaurant Direct-Delivery System (`wtfear/BVR`)
* **Document Version:** `v2.1.0` (Synchronized with `v2.1.0` Dual-Mode Kitchen & Dual-Printer LAN Pivot — Domain 5 `D5-01`–`D5-04`)
* **Date:** 10 December 2026
* **Target Workstation:** Windows 10/11 (PowerShell 5.1+), **Node.js `v24+`**, **pnpm `9+`**, **Docker Desktop** (WSL2 backend), and **Go `1.23+`**.
* **Goal:** A new engineer or coding agent clones `wtfear/BVR` and runs the entire 5-portal PWA + Fastify 5 API + PostgreSQL 16 (`0001`–`0004`) + Dual Virtual 80mm ESC/POS Printers (`:9100` Counter Bill + `:9101` Kitchen KOT) + Go Print Agent locally in **under 15 minutes** with zero live Cashfree/Meta keys required.

---

## 2. Mandatory Round 3 Implementation Guardrails (Slice 1–3 Non-Negotiables)

Every backend and frontend developer MUST enforce these 4 guardrails from Day 1:

1. **WebView-Safe Cashfree Return URL:** `POST /api/checkout/sessions/:sid/prepaid` MUST set Cashfree `order_meta.return_url = "https://order.nagarajurestaurant.in/order/return?sid={sid}&aid={attempt_id}"` so `/order/return` can always call `POST /api/payments/:attemptId/poll-cashfree` even when Instagram/WhatsApp in-app browsers wipe `sessionStorage`.
2. **Zero-PII `?t=` Receipt Guard:** `GET /api/orders/:id/receipt?t=<status_token>` MUST omit customer phone number and full street address when accessed solely via unauthenticated `?t=` (preserving strict zero-PII `?t=` per Invariant #12); return full customer phone and address **only** when authenticated via `ngr_order_sess`, `ngr_cust_sess`, or Staff JWT.
3. **Explicit Per-Route Role Middleware (No Blanket `/api/admin/*` Hook):** Fastify MUST attach explicit per-route `preHandler: [requireRoles(['COUNTER', 'ADMIN'])]` (or `['ADMIN']`) rather than a blanket `/api/admin/*` `ADMIN`-only prefix hook, ensuring Counter staff are never blocked from `POST`/`DELETE /api/admin/store/overrides`.
4. **Admin Discretionary Refund Event Registration:** `POST /api/orders/:id/transition` MUST explicitly register `event: 'ADMIN_DISCRETIONARY_REFUND'` (guarded by `requireRoles(['ADMIN'])`) for `DELIVERY_FAILED` (`failure_fault_class = 'CUSTOMER_FAULT'`, `refund_eligibility = 'ADMIN_DISCRETION'`) orders.

---

## 3. Repo Root Normalization Script (`D5-01`)

Before starting Slice 1 coding, run these PowerShell commands from the repository root to archive all superseded legacy specs (`v0.5`, `v0.6`, `v1.0`, stale `v2_0`) into `archive/` and confirm the frozen `v2.1.0` canonical files sit in `docs/canonical/`:

```powershell
New-Item -ItemType Directory -Force -Path "archive", "docs/canonical" | Out-Null

# Archive all superseded legacy & pre-v2.1.0 root files
foreach ($old in @(
  "nagaraju_direct_delivery_master_spec_v0_5.md",
  "nagaraju_restaurant_delivery_order_state_machines_v0_6_final.html",
  "nagaraju_delivery_state_machines_v1_0.md",
  "nagaraju_delivery_state_machines_v2_0.md",
  "nagaraju_system_architecture_v2_0.md",
  "nagaraju_delivery_state_machines_v2_0 (1).md",
  "nagaraju_system_architecture_v2_0 (1).md",
  "payment_integration_cashfree_gateway_architecture.md",
  "whatsapp_api.md"
)) {
  if (Test-Path $old) { git mv $old "archive/$old" }
}

# Verify canonical v2.1.0 files exist under docs/canonical/
Get-ChildItem "docs/canonical/*_v2_1_0.md"
git status -s
```

---

## 4. Complete Secrets & `.env.example` Catalog (`D5-02`)

### 4.1 Cryptographic Key Generation One-Liners (Windows PowerShell + Node 24)

Never reuse dev keys in production. Generate all secrets locally with Node's CSPRNG:

```powershell
# 32-byte hex (JWT_SECRET, OTP_ENC_KEY payload, META_WEBHOOK_VERIFY_TOKEN)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# Ed25519 keypair for ST-13 Print Agent signed auto-updates (outputs base64 raw/PKCS8/SPKI)
node -e "const c=require('crypto'); const k=c.generateKeyPairSync('ed25519'); console.log('PUB:', k.publicKey.export({type:'spki',format:'der'}).toString('base64')); console.log('PRIV:', k.privateKey.export({type:'pkcs8',format:'der'}).toString('base64'));"
```

### 4.2 `apps/api/.env.example`

```dotenv
NODE_ENV=development
PORT=3000
HOST=127.0.0.1
APP_ORIGIN=http://localhost:5173
MEDIA_PUBLIC_BASE_URL=http://127.0.0.1:3000/dev-media

# PostgreSQL 16 (app_runtime role in prod; local Docker PG16 in dev)
DATABASE_URL=postgres://app_runtime:dev_runtime_pw@127.0.0.1:5432/nagaraju_bvr?sslmode=disable

# Auth & Encryption (supports zero-downtime dual-key rotation)
JWT_SECRET=replace_with_64_hex_chars_from_node_crypto
JWT_SECRET_PREV=
OTP_ENC_KEY=v1:replace_with_64_hex_chars_from_node_crypto
OTP_ENC_KEY_PREV=

# External Adapters (dev defaults use local mocks; prod uses cashfree + meta)
CASHFREE_ADAPTER=mock
CASHFREE_API_VERSION=2026-01-01
CASHFREE_ENV=sandbox
CASHFREE_CLIENT_ID=dev_cf_client_id
CASHFREE_CLIENT_SECRET=dev_cf_client_secret
CASHFREE_WEBHOOK_SECRET=dev_cf_webhook_secret

WA_ADAPTER=mock
META_WA_ACCESS_TOKEN=dev_meta_token
META_WA_PHONE_NUMBER_ID=000000000000000
META_WA_APP_SECRET=dev_meta_app_secret
META_WEBHOOK_VERIFY_TOKEN=dev_meta_verify_token

# Optional SMS fallback (strictly active ONLY when WA_BILLING_BLOCKED=true)
SMS_FALLBACK_ENABLED=false
SMS_PROVIDER_API_KEY=
SMS_SENDER_ID=NGRJRS

# Cloudflare Turnstile (Cloudflare always-pass dev secret: 1x0000000000000000000000000000000AA)
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA

# Cloudflare R2 Media Storage (blank in dev uses local disk /dev-media)
R2_ENDPOINT=
R2_BUCKET_MEDIA=nagaraju-media
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=

# Observability
SENTRY_DSN=
LOG_LEVEL=debug
```

### 4.3 `packages/db/.env.example` & `apps/web/.env.example`

```dotenv
# packages/db/.env.example (app_migrator role — DDL privileges only)
MIGRATOR_DATABASE_URL=postgres://app_migrator:dev_migrator_pw@127.0.0.1:5432/nagaraju_bvr?sslmode=disable
```

```dotenv
# apps/web/.env.example (Vite public env vars — NEVER put secrets here)
VITE_API_BASE_URL=/api
VITE_CASHFREE_MODE=sandbox
# Cloudflare always-pass dev site key: 1x00000000000000000000AA
VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA
```

### 4.4 `apps/print-agent` Local Config Schema (`%ProgramData%\NagarajuPrintAgent\config.json`)

```json
{
  "wss_url": "ws://127.0.0.1:3000/api/wss/print-agent",
  "counter_bill_ip": "127.0.0.1",
  "counter_bill_port": 9100,
  "kitchen_kot_ip": "127.0.0.1",
  "kitchen_kot_port": 9101,
  "device_api_token_dpapi_b64": "",
  "dev_plaintext_token": "dev_st13_print_token_local_only",
  "update_manifest_url": "",
  "agent_ed25519_public_key": ""
}
```
*(In Nalgonda production: `counter_bill_ip = "192.168.1.200"`, `counter_bill_port = 9100`, `kitchen_kot_ip = "192.168.1.201"`, `kitchen_kot_port = 9100`.)*

### 4.5 GitHub Actions & Lightsail Ops Secrets Registry

| Secret / Env Var | Scope | Purpose |
| :--- | :--- | :--- |
| `LIGHTSAIL_HOST` | GitHub Actions (`production`) | Static IP of AWS Lightsail Mumbai node |
| `LIGHTSAIL_SSH_KEY` | GitHub Actions (`production`) | Dedicated ed25519 deploy key (non-root `deploy` user) |
| `MIGRATOR_DATABASE_URL` | GitHub Actions / Lightsail | RDS PG16 `app_migrator` connection string (SSL required) |
| `IMAGE_TAG` | `deploy-prod.yml` | Git commit SHA tag for `ghcr.io/wtfear/bvr-api:${IMAGE_TAG}` |
| `AGENT_ED25519_PRIVATE_KEY` | GitHub Actions (`release-print-agent.yml`) | Signs `nagaraju-print-agent.exe` SHA-256 manifest |
| `AGENT_ED25519_PUBLIC_KEY` | Build-time (`apps/print-agent`) | Embedded public key verifying `latest.json` updates |
| `PG_HOST`, `PG_DB`, `PG_BACKUP_USER`, `PG_BACKUP_PASSWORD` | Lightsail `systemd` backup timer | Read-only RDS `app_backup` role for `03:15 IST` `pg_dump` |
| `BACKUP_AGE_PUBKEY` | Lightsail `systemd` backup/audit timers | Public `age` key encrypting DB dumps and 365d DPDP audit logs |
| `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Lightsail `systemd` timers & R2 upload | Private R2 buckets (`nagaraju-backups`, `nagaraju-audit-logs`) |

---

## 5. 15-Minute Local Bootstrap & `docker-compose.dev.yml` (`D5-04`)

### 5.1 `docker-compose.dev.yml`

```yaml
services:
  postgres:
    image: postgres:16-alpine
    container_name: bvr_pg16_dev
    ports:
      - "127.0.0.1:5432:5432"
    environment:
      POSTGRES_DB: nagaraju_bvr
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: dev_super_pw
    volumes:
      - bvr_pg16_data:/var/lib/postgresql/data
      - ./infra/dev/init-roles.sql:/docker-entrypoint-initdb.d/01-init-roles.sql:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d nagaraju_bvr"]
      interval: 5s
      timeout: 3s
      retries: 10

volumes:
  bvr_pg16_data:
```

`infra/dev/init-roles.sql` creates `app_migrator` (owner of `nagaraju_bvr`) and `app_runtime` (DML-only role) so `0002_stage4b_deltas.sql`'s `REVOKE UPDATE, DELETE ON order_state_events FROM app_runtime` is tested identically in dev and production.

### 5.2 PowerShell 5-Command Quickstart

```powershell
# 1. Install workspace dependencies
pnpm install

# 2. Copy local .env files
Copy-Item apps/api/.env.example apps/api/.env
Copy-Item packages/db/.env.example packages/db/.env
Copy-Item apps/web/.env.example apps/web/.env

# 3. Boot local PostgreSQL 16
docker compose -f docker-compose.dev.yml up -d

# 4. Run 0001 + 0002 + 0003 + 0004 migrations and deterministic idempotent seed (seeds kitchen_mode='PRINTER_KOT')
pnpm --filter @bvr/db migrate
pnpm --filter @bvr/db seed

# 5. Start API (:3000), Vite Web (:5173), and Dual Virtual Printers (:9100 BILL + :9101 KOT / UI :9199)
pnpm dev
```

### 5.3 Deterministic Idempotent `packages/db/src/seed.ts` Contract

Re-running `pnpm --filter @bvr/db seed` is 100% idempotent via `ON CONFLICT DO UPDATE` using deterministic UUIDv5 keys (namespace `b9a7f310-7c4d-5e1a-9a11-000000000001`):
* **Delivery Zone:** `Nalgonda Town Core` (`RADIUS` 5 km around Shivaji Statue `17.0575, 79.2684`, `delivery_fee_paise = 2500`, `min_order_value_paise = 14900`, `free_delivery_above_paise = 39900`, `est_delivery_min = 20`).
* **Store Schedules & Kitchen Mode:** Daily lunch (`11:30–15:30 IST`, `15m` cutoff) + dinner (`18:30–00:30 IST`, midnight-crossing, `15m` cutoff); seeds `store_settings['kitchen_mode'] = {"mode":"PRINTER_KOT","kot_print_sla_sec":90,"kot_reprint_max_age_min":15}`.
* **Menu:** Ingests `menu_import_template.json` (`Biryanis` with `Single`/`Full`/`Family Pack` variants + `Butter Naan` with single `'Standard'` variant + beverages).
* **Staff Accounts (Argon2id hashed dev PIN `123456`):**
  * `ADMIN`: `+919000000001` (`Owner Admin`)
  * `COUNTER`: `+919000000002` (`Counter ST-13`)
  * `KOT`: `+919000000003` (`Kitchen ST-A18`)
  * `DELIVERY_BOY`: `+919000000004` (`Ravi Rider`, `is_on_duty = TRUE`) and `+919000000005` (`Suresh Rider`, `is_on_duty = FALSE`)
* **Test Customers:** `+919848000001` (`First-Timer`, `delivered_orders_count = 0`, Prepaid-only) and `+919848000002` (`Returning Customer`, `delivered_orders_count = 3`, COD-eligible with 1 saved Nalgonda address).

---

## 6. Local Hardware & External Gateway Mocking Suite (`D5-03`)

1. **Dual Virtual TCP ESC/POS Printers (`tools/mock-printer`):**
   * Runs **two independent virtual TCP printers**: `127.0.0.1:9100` (`COUNTER_BILL`) and `127.0.0.1:9101` (`KITCHEN_KOT`), each handling `DLE EOT 1`/`2`/`4` real-time status bytes independently. Serves a side-by-side live browser console at `http://127.0.0.1:9199` displaying live 48-column slip previews (`ORDER_BILL`, `KOT_SLIP`, `KOT_CANCEL_SLIP`), **`ESC B` buzzer chime indicators** (`3 beeps` for KOT / `5 beeps` for Cancel), and independent `ONLINE`/`PAPER_OUT`/`COVER_OPEN`/`OFFLINE` fault toggles per printer to test `RT-13`, `E22b`, `E25`, `E26`, and `AT-14` without physical hardware.
2. **Local Meta WhatsApp Sink (`WA_ADAPTER=mock`):**
   * Writes every dispatched template (`order_confirmed_prepaid`, `out_for_delivery_dispatch` with raw 4-digit PIN, `returning_cod_otp`, etc.) into an in-memory ring buffer exposed at `GET /api/dev/mock-wa` (hard-disabled with `404` when `NODE_ENV === 'production'`), plus `POST /api/dev/mock-wa/simulate-131042` to test the billing circuit breaker.
3. **Cashfree Sandbox Tunnel & Offline Webhook Signer (`tools/sign-cf-webhook.mjs`):**
   * For live Cashfree Sandbox testing: `cloudflared tunnel --url http://127.0.0.1:3000` (configure temporary URL in Cashfree Sandbox Dashboard).
   * For offline deterministic testing: `node tools/sign-cf-webhook.mjs --event PAYMENT_SUCCESS --gateway-order-id CS-... --amount-paise 42300 [--stale-minutes 10]` computes exact HMAC-SHA256 (`x-webhook-timestamp + rawBody`) using `CASHFREE_WEBHOOK_SECRET` and POSTs to `http://127.0.0.1:3000/api/webhooks/cashfree`.

---

## 7. Coding Standards, Git Workflow & PR Merge Gates (`D5-04`)

* **Branching & Commits:** `main` is protected (PR required, linear history). Branches follow `feat/<scope>-<slug>`, `fix/<scope>-<slug>`, `ops/<slug>`. Commits follow Conventional Commits (`feat(fsm): ...`, `fix(api): ...`, `test(at): ...`).
* **Mandatory Root `pnpm` Scripts:**
  * `pnpm typecheck` (`tsc --noEmit` across all workspaces)
  * `pnpm lint` (ESLint including strict acyclic import DAG `no-restricted-imports`)
  * `pnpm test:unit` (Vitest FSM, pricing/GST, sanitization)
  * `pnpm test:pg16` (Vitest against real PG16 container covering `AT-01`–`AT-12` + `AT-14`)
  * `pnpm build:web && pnpm check:bundle-budget` (Vite build + `prerender-kyc.mjs` + hard fail if `chunk-customer > 65 KB` gz)
* **8-Point PR Reviewer Checklist:** (1) Acyclic DAG respected (`packages/fsm` has zero Fastify/pg-boss imports); (2) Lock order strictly Rank `1 → 7`; (3) All mutations use `expected_version` CAS + `Idempotency-Key`; (4) Zero PII in `order_state_events.metadata_json` or `?t=` endpoints; (5) All new routes exist in `docs/04_API_CONTRACTS.md`; (6) `0001`–`0004` migrations pass `pglast`; (7) Customer chunk `<= 65 KB` gz; (8) Relevant `AT-*` / unit tests added and passing.
