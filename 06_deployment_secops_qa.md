# Production Deployment, Security Operations & QA Test Pyramid (v2.1.0)

## 1. Document Metadata & Scope

* **Project:** Nagaraju Restaurant Direct-Delivery System (`wtfear/BVR`)

* **Document Version:** `v2.1.0` (Synchronized with `v2.1.0` Dual-Mode Kitchen & Dual-Printer LAN Pivot — Domain 6 `D6-01`–`D6-03`)

* **Date:** 10 December 2026

* **Authority Alignment:** Operationalizes frozen `v2.1.0` (`ADR-01`–`ADR-07`, `RT-01`–`RT-19`, `AT-01`–`AT-14`, `E1`–`E26`), `docs/01_PRD.md`, `docs/02_NFR_COMPLIANCE.md`, `docs/04_API_CONTRACTS.md`, and `docs/05_DEVEX_LOCAL_SETUP.md`.

## 2. Step-by-Step Production Infrastructure Provisioning Runbook (`D6-01`)

Execute these 6 phases in strict order before Day-0 commissioning:

### Phase 1 — AWS Lightsail 2 GB (`ap-south-1a`, Mumbai)

1. Provision Ubuntu 24.04 LTS instance (`2 GB RAM, 2 vCPU, 60 GB SSD`, AZ **`ap-south-1a`**) and attach a Lightsail Static IP.

2. Harden host, allocate `1 GB` emergency swap (`vm.swappiness=10`), and install Docker Engine + Compose plugin + `age` + `awscli`:

```bash
   sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
   echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-bvr.conf && sudo sysctl --system
   sudo apt-get update && sudo apt-get install -y docker.io docker-compose-plugin age awscli ufw unattended-upgrades
   
   ```

3. Configure UFW + Lightsail Firewall: allow `TCP 22` (admin IP only), and restrict `TCP 80, 443` **strictly** to Cloudflare IPv4/IPv6 ranges (updated weekly via `/etc/cron.weekly/refresh-cf-ips.sh` pulling `https://www.cloudflare.com/ips-v4` & `ips-v6`).

### Phase 2 — AWS RDS PostgreSQL 16 (`db.t4g.micro`, `ap-south-1a`)

1. Enable **Lightsail VPC Peering** in `ap-south-1` (Account → Advanced → Enable VPC Peering).

2. Create RDS Parameter Group **`nagaraju-pg16-params`** (`postgres16`):

   * `timezone = 'UTC'`

   * `statement_timeout = 8000`

   * `idle_in_transaction_session_timeout = 10000`

   * `lock_timeout = 3000`

   * `rds.force_ssl = 1`

   * `shared_preload_libraries = 'pg_stat_statements'`

3. Create RDS PostgreSQL 16.x instance (`db.t4g.micro`, `20 GB gp3`, AZ **`ap-south-1a`**, `PubliclyAccessible = false`, KMS encryption enabled, Automated Backups `7` days, parameter group `nagaraju-pg16-params`).

4. Attach Security Group `sg-nagaraju-rds-pg16` allowing inbound `TCP 5432` **only** from Lightsail VPC private CIDR (`172.26.0.0/16`).

5. From Lightsail, connect as RDS master and bootstrap least-privilege roles:

```sql
   CREATE ROLE app_migrator LOGIN PASSWORD '<STRONG_MIGRATOR_PW>';
   CREATE ROLE app_runtime  LOGIN PASSWORD '<STRONG_RUNTIME_PW>';
   CREATE ROLE app_backup   LOGIN PASSWORD '<STRONG_BACKUP_PW>';
   
   CREATE DATABASE nagaraju_bvr OWNER app_migrator;
   \c nagaraju_bvr
   
   REVOKE ALL ON SCHEMA public FROM PUBLIC;
   GRANT USAGE, CREATE ON SCHEMA public TO app_migrator;
   GRANT USAGE ON SCHEMA public TO app_runtime, app_backup;
   
   ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public
     GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
   ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public
     GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;
   ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public
     GRANT SELECT ON TABLES TO app_backup;
   
   ```

   *(Running `0002_stage4b_deltas.sql` then executes `REVOKE UPDATE, DELETE ON order_state_events FROM app_runtime`.)*

### Phase 3 — AWS CloudWatch & SNS Alarms

Create SNS topic `nagaraju-ops-alerts` (Admin email + SMS) and 2 CloudWatch alarms on the RDS instance:

* `CPUCreditBalance < 20` for 3 consecutive 5-min periods.

* `FreeStorageSpace < 4294967296` (`4 GB`) for 1 period.

### Phase 4 — Cloudflare Free, Origin CA, WAF, Turnstile & 3 R2 Buckets

1. Point `order.nagarajurestaurant.in` A record (Proxied) to Lightsail Static IP; set SSL/TLS to **`Full (Strict)`**.

2. Mint 15-year **Cloudflare Origin CA** cert/key and install at `/etc/caddy/certs/origin.pem` and `/etc/caddy/certs/origin.key` (`chmod 600`).

3. **WAF Custom Skip Rule:** Expression `(http.request.uri.path in {"/api/webhooks/cashfree" "/api/webhooks/whatsapp"})` → Skip Bot Fight Mode & Managed Challenges.

4. **WAF Rate Limiting Rule (`RT-09`):** `http.request.uri.path eq "/api/auth/staff/login"` → `10` requests / `60s` per IP → Block (`429`).

5. **Cache Rules:** Cache `/assets/*` (`Edge TTL: 1 year`); Bypass Cache on `/api/*` and `/index.html`.

6. Create **Cloudflare Turnstile** widget (`Managed` / `Invisible`) bound to `order.nagarajurestaurant.in`.

7. Provision **3 Cloudflare R2 buckets**:

   * `nagaraju-media`: Public custom domain `media.nagarajurestaurant.in` (dish WebP images).

   * `nagaraju-backups`: Private, Object Lifecycle Rule = **`30 days`** (nightly `age`-encrypted `pg_dump`).

   * `nagaraju-audit-logs`: Private, Object Lifecycle Rule = **`365 days`** (DPDP Rules 2025 Rule 6 redacted security/access log archive).

### Phase 5 — Lightsail Nightly `systemd` Timers (`03:15 IST` & `03:20 IST`)

* `bvr-backup.timer` (`03:15 IST`): Runs `infra/scripts/backup-pg-r2.sh` (`set -euo pipefail`, `postgres:16-alpine` `pg_dump` → `age -r "$BACKUP_AGE_PUBKEY"` → `s3://nagaraju-backups/pg/`).

* `bvr-audit-archive.timer` (`03:20 IST`): Compresses prior day's Pino-redacted Caddy access + Fastify auth/security logs (`gzip`) → `age -r "$BACKUP_AGE_PUBKEY"` → `s3://nagaraju-audit-logs/sec-logs/YYYY-MM-DD.jsonl.gz.age` (365-day retention).

### Phase 6 — GitHub Actions Secrets & First Deploy Smoke Check

Configure all secrets from `docs/05_DEVEX_LOCAL_SETUP.md §4.5` in GitHub Environment `production`, merge to `main`, and verify:

```bash
curl -fsS https://order.nagarajurestaurant.in/api/healthz
curl -fsS https://order.nagarajurestaurant.in/api/readyz
curl -fsS https://order.nagarajurestaurant.in/refund-policy | grep -i "Nagaraju Restaurant"

```

## 3. Security Operations Pack (`D6-02`)

### 3.1 STRIDE Threat Model Summary

| STRIDE Threat | Concrete Attack Vector | Enforced Control (`v2.1.0` + Rounds 2–3) | 
| ----- | ----- | ----- | 
| **Spoofing** | Fake Cashfree/Meta webhooks; phone spoofing to unlock COD; ST-13 loopback DNS rebinding | Raw-body HMAC-SHA256 + `>5m` live CF `GET`; `ngr_cust_sess` / Turnstile + `returning_cod_otp` (`RT-07`); `Host` allowlist + `Sec-Fetch-Site` + `X-Agent-Local-Token` (`RT-05`) | 
| **Tampering** | Client price manipulation; ESC/POS command injection in cooking notes; unsigned agent binary | Server-side integer-paise calculation + `webhook.amount == attempt.amount` (Invariant #4); `[\x00-\x1F\x7F]` stripping; Ed25519 + SHA-256 + monotonic SemVer updater (`RT-10`) | 
| **Repudiation** | Staff denying order cancellation, cash collection, or manual override | Immutable `order_state_events` (`REVOKE UPDATE, DELETE` from `app_runtime`); `rider_shift_settlements` with mandatory `discrepancy_note` | 
| **Info Disclosure** | Forwarded `?t=` leaking PIN/PII; cross-rider SSE leak; log PII leak | Zero PII/PIN on `?t=` and `?t=` receipt; IDOR-checked `/pin` with AES-256-GCM `otp_ciphertext`; role-scoped SSE; Pino redaction | 
| **Denial of Service** | Argon2id login flood; stale webhook amplification; 2G slow-consumer SSE memory bloat | `Semaphore(2)` (`maxQueue=4`) + pre-semaphore lockout (`RT-09`); pre-check `webhook_events` dedup (`RT-18`); 64 KB SSE backpressure kill | 
| **Elevation of Privilege** | Counter triggering `INSTANT` refund fees; Kitchen cancelling paid orders; polyglot image upload | Explicit per-route `requireRoles` (`INSTANT` = `ADMIN` only, `RT-14`); zero Kitchen terminal cancel transitions; `RIFF....WEBP` magic-byte check (`RT-18`) | 

### 3.2 Zero-Downtime Secret Rotation Playbooks (All 6 Critical Secrets)

| \# | Secret | Rotation Cadence | Zero-Downtime Procedure | 
| ----- | ----- | ----- | ----- | 
| **1** | **`JWT_SECRET`** | Every 90 days (or on incident) | Move current `JWT_SECRET` → `JWT_SECRET_PREV`; set new 64-hex `JWT_SECRET`; deploy (`api` signs with new, verifies both); wait `> 20 min` (past 15m `ngr_staff_at` TTL); clear `JWT_SECRET_PREV` | 
| **2** | **`OTP_ENC_KEY`** | Every 180 days | Move current `v1:<hex>` → `OTP_ENC_KEY_PREV`; set `OTP_ENC_KEY=v2:<new-hex>`; deploy (new PINs encrypt with `v2:`, active `v1:` rows decrypt via prefix lookup); wait `> 2h` until all active deliveries finish; clear `OTP_ENC_KEY_PREV` | 
| **3** | **`device_api_tokens`** (ST-13) | Every 90 days | Mint 2nd active token via `POST /api/admin/device-tokens`; paste into ST-13 loopback UI (`http://127.0.0.1:9191`, stored via Windows DPAPI); confirm green WSS `HEARTBEAT`; revoke old token via `DELETE /api/admin/device-tokens/:id` | 
| **4** | **Cashfree Secret & Meta WABA Token** | Every 180 days / on leak | Generate new Meta Permanent System User Token or Cashfree secret; update `.env.production` on Lightsail; `docker compose up -d --no-deps api` (`12s` `SIGTERM` drain); revoke old key in provider dashboard | 
| **5** | **RDS `app_runtime` Password** | Every 180 days | During closed hours (`02:00 IST`): `ALTER ROLE app_runtime WITH PASSWORD '<NEW_PW>'`; update `DATABASE_URL` in `.env.production`; restart `api` container; verify `/api/readyz` `200 OK` | 
| **6** | **`AGENT_ED25519` Signing Key** | Annually / on compromise | Ship transitional `agent-vX.Y` embedding **both** old + new public keys; wait for ST-13 `03:30 IST` auto-update; switch `AGENT_ED25519_PRIVATE_KEY` in GitHub Secrets to new key; drop old pubkey in next release | 

### 3.3 Automated CI Vulnerability & Supply-Chain Gates (`ci.yml`)

* `pnpm audit --audit-level=high` (fails PR on high/critical Node vulns).

* `govulncheck ./...` inside `apps/print-agent` (fails PR on known Go stdlib/dep CVEs).

* `trivy image --exit-code 1 --severity HIGH,CRITICAL ghcr.io/wtfear/bvr-api:${IMAGE_TAG}` before deploy.

* `gitleaks detect --no-git` blocking accidental secret commits.

### 3.4 Live Incident & Breach Response Playbooks

1. **DPDP Rule 7 Data Breach (72-Hour Clock):** Immediately revoke compromised tokens/keys (`staff_users.token_version++`, rotate secrets), snapshot `nagaraju-audit-logs` + RDS logs, assess affected `customer_id` scope, notify affected customers without delay, and submit statutory breach report to the Data Protection Board of India within **72 hours**.

2. **Meta `131042` Billing Freeze:** Top up Meta Business Manager prepaid balance (`>= ₹2,000`); while blocked, `WA_BILLING_BLOCKED` banner activates optional SMS fallback (`SMS_FALLBACK_ENABLED`) and Counter voice-verified `COUNTER_MANUAL_OVERRIDE`. Banner auto-clears on next `delivered` webhook.

3. **Cashfree Outage / Delayed Webhooks:** `cf-recon` automatically polls `+2m/+5m/+12m/+21m`; customers/riders tap `Check Payment Status` (`POST /api/payments/:attemptId/poll-cashfree`); late captures auto-refund via `refund_ledger`.

4. **RDS Disaster Recovery (PITR or R2 `age` Restore):** For accidental data loss `< 7d`, launch RDS Point-in-Time Recovery in `ap-south-1a` (`RTO <= 15m`). For off-account restore, fetch `s3://nagaraju-backups/pg/bvr-YYYY-MM-DD.dump.age`, decrypt via `age -d -i private.key`, run `pg_restore`, and verify row counts (`v2.1.0 §10.3`).

5. **Compromised ST-13 Machine:** Immediately `DELETE /api/admin/device-tokens/:id` from `/admin/staff`, force-logout Counter user (`token_version++`), and operate `/counter` from Admin tablet/phone until ST-13 is wiped and re-commissioned.

## 4. Full QA Test Pyramid & Owner UAT Sign-Off Scripts (`D6-03`)

### 4.1 Complete Test Pyramid (`AT-01`–`AT-14` Mapped to Execution Gates)

| Layer | Tooling | Exact Scope & `AT-*` Coverage | Execution Stage | Binary Exit Gate | 
| ----- | ----- | ----- | ----- | ----- | 
| **1. Unit & Pure FSM** | Vitest | Pricing/GST (`4` modes, 1,000+ cases), `evaluateStoreAvailability()` midnight shifts, ESC/POS sanitizer, Zod schemas | **PR CI** | `100%` pass, `0` warnings | 
| **2. PG16 Integration & Concurrency** | Vitest + `postgres:16-alpine` | Migrations `0001`+`0002`+`0003`+`0004`; **`AT-01`** (`RT-01` MVCC SSE), **`AT-02`** (`RT-02`/`RT-19` outbox + PIN rotate), **`AT-03`** (`RT-03` Cashfree timeout/probe), **`AT-04`** (`RT-04` offline handover), **`AT-07`** (`RT-07` Turnstile/anti-enum), **`AT-08`** (`RT-08`/`RT-09` refresh grace + login flood), **`AT-09`** (`RT-11`/`RT-15` 50x race + `EXPLAIN` index scan), **`AT-11`** (`RT-14`/`RT-18` replay/WebP/INSTANT guard), **`AT-12`** (`RT-16`/`RT-17` dead-phone override + midnight checks), **`AT-14` (API/DB)** (`E25` cancel-before-KOT-print, `E22b` 90s `idx_print_jobs_kot_sla` sweep, `E26` Counter fallback, mid-shift `kitchen_mode` switch safety, Decision `2B` `public_stage='ORDER_RECEIVED'` projection), plus 6 Rider Allocation Fallbacks & double-settlement lock | **PR CI** | `0` failures, `0` `40P01` deadlocks, `0` `Seq Scan` on worker tables |
| **3. Go Print Agent & Hardware Mock** | Go `testing` + `httptest` + `net.Listen` Mock `:9100`/`:9101` | **`AT-05`** (`RT-05`/`RT-10` loopback Host/CSRF/SSRF + SemVer downgrade), **`AT-14` (Go)** (Dual-printer goroutine isolation: blocked `KITCHEN_KOT` never blocks `COUNTER_BILL`; `ESC B` buzzer bytes; `1,000`-entry dedup ring), `DLE EOT` pre/post verify (`RT-13`) | **PR CI** | `100%` pass + `govulncheck` clean |
| **4. 5-Portal E2E, Jio 4G & A11y** | Playwright + Axe-core | **`AT-10`** (`RT-12`/`RT-13` ST-A18 Phase-2 autoplay + 5s cancel abort + `/delivery` background resume), Day-0 `PRINTER_KOT` + Prepaid/COD/Rating/Telugu `en`/`te` journeys, Jio 4G throttle (`1.5 Mbps / 120 ms` LCP `< 2.0s`), Axe-core WCAG AA/AAA (`0` critical violations) | **Nightly / Staging** | `100%` pass, LCP `< 2.0s`, `0` critical A11y |
| **5. Load & `SIGTERM` Chaos** | `k6` (Staging Lightsail 2 GB) | **`AT-13`** (600 VU browse + 20 SSE + 50 active orders + mid-test `docker compose restart api`) | **Staging / Pre-Release** | RSS `< 900 MB`, p95 `< 150 ms`, `0` lost SSE events |
| **6. Hardware Cold-Boot & Live Drills** | PowerShell + Physical ST-13 + Dual LAN Printers (+ Phase-2 ST-A18) | **`AT-06`** (`RT-06` signed update `< 3s` + Autologon power-cut `< 45s`) + **`AT-14` (Live)** + **16-Point Day-0 `PRINTER_KOT` Commissioning Gate** (`v2.1.0 §10.6.1`) + **3-Point Phase-2 KDS Gate** (`§10.6.2`) | **Day-0 On-Site** | `16/16` Day-0 binary pass (`+ 3/3` on Phase-2 KDS flip) | 

### 4.2 10 Structured Owner & Staff UAT Sign-Off Scripts (Nalgonda Staging)

| UAT # | Journey | Non-Developer Steps | Expected Pass Observation | 
| ----- | ----- | ----- | ----- | 
| **UAT-01** | First-Time Prepaid UPI + Receipt | Scan QR on fresh phone → add `₹149+` items → enter Nalgonda landmark + check DPDP consent → verify COD blocked → pay ₹1 Sandbox UPI | Order lands on `/counter` with chime + WA #1a; `/order/:id` shows Delivery PIN & GST Tax Invoice | 
| **UAT-02** | Returning COD + Turnstile OTP | Use returning phone in Incognito → select COD → complete Turnstile → enter WA OTP | Order placed; 90d cookie set (2nd order skips OTP) | 
| **UAT-03** | Variants + MOV + Free Delivery | Add `Single` Biryani (`₹220`) → check `₹25` delivery fee → switch to `Family Pack` (`₹620`) | Delivery fee drops to `₹0` automatically at `>= ₹399`; bill shows `[Family Pack]` | 
| **UAT-04** | Day-0 `PRINTER_KOT` Flow, `2B` Tracker & `Quick OOS` | Counter taps `Accept & Print KOT` on ST-13 → check `KITCHEN_KOT` buzzer slip (zero prices/phone) → check Customer `/order/:id` shows `Order Received` (not Preparing) → test header `Quick OOS` toggle → 1-tap `Assign Rider & Print Bill` directly from `KOT_PREPARING` | `KOT_SLIP` prints `<3s` with `ESC B` 3-beep buzzer; Customer tracker jumps directly `Order Received → Out for Delivery`; `ORDER_BILL` prints on `COUNTER_BILL`; `Quick OOS` blocks item on `/` in `<3s` |
| **UAT-05** | `PRINTER_KOT` Cancel Buzzer, `E26` Fallback & *(Phase-2 KDS)* | (a) Unplug `KITCHEN_KOT` → verify `E22b` RED `90s` alert + 1-tap `Fallback Print KOT on Counter Printer` (`E26`); (b) Reconnect `KITCHEN_KOT` → cancel printed order via mandatory verbal-stop checkbox → verify 5-beep `KOT_CANCEL_SLIP`; *(Phase-2 KDS UAT: flip `kitchen_mode='KDS'` → test ST-A18 Telugu + 5s `MARK_PACKED` cancel abort)* | `E26` prints `KOT_REPRINT` on `.200` immediately; `KOT_CANCEL_SLIP` fires 5-beep buzzer on `.201`; verbal-stop checkbox enforced (`422` if unchecked) | 
| **UAT-06** | Seamless Rider Off-Duty Override | Set all riders Off-Duty → Counter dispatches packed order | Counter clicks *"Show Off-Duty → Mark On-Duty & Assign"* → rider activated + bill prints + WA #3 sent | 
| **UAT-07** | Doorstep QR → Cash Switchback | Rider generates Cashfree QR → customer UPI hangs → Rider taps `Switch to Cash` → enters 4-digit PIN | QR terminates, exact cash logged to rider ledger, PIN unlocks and closes order to `DELIVERED` | 
| **UAT-08** | Dead Rider Phone Override | Simulate dead rider phone on COD order → Counter calls customer & runs `COUNTER_RECORD_CASH_AND_OVERRIDE` | Order closes `DELIVERED` and cash liability posts to rider's shift ledger | 
| **UAT-09** | Shift Close Short-Cash Tally | Open `/counter/settlements` → enter `₹50` less than expected cash → submit | Requires discrepancy note (`>= 5` chars); saves `-₹50` shortage visible on `/admin/reports` | 
| **UAT-10** | Midnight Split-Shift & Override | Trigger 2-min `FORCE_CLOSED` override → scan QR → wait 2 min | Menu stays browsable with closed banner, checkout blocked; auto-reopens cleanly at `expires_at` | 
