# Nagaraju Restaurant Direct-Delivery System (WTFearB) — Master Engineering & Architecture Specification (v0.5 Final)

**Author:** WTFearB Engineering

**Date:** 9 December 2026

**Status:** Build-Ready (Audited & Reconciled)

# Executive Overview & Locked Scope

**Project:** Nagaraju Restaurant Direct-Delivery System (Nalgonda, Telangana)
**Engineering Partner:** WTFearB
**Specification Version:** v0.5 Final (Build-Ready — Audited & Reconciled)
**Concurrency & Volume Target:** Up to 500 concurrent users (\~485 customers + \~15–25 staff devices); 50–150 orders/day launch profile (headroom up to 40–60 checkouts/min).
**Core Boundaries:** Direct delivery orders only. Petpooja POS remains untouched for dine-in on the Counter Windows PC (no Petpooja integration). No in-app billing/refund engine—the system prints a dedicated Counter delivery bill on assignment, tracks manual `refund_due` flags, and reconciles `DELIVERED` revenue.

# Deliverable 1: Master & Per-Role State Machines (v0.5 Final)

## 1.1 Locked Operational Rules

* **Order ID Format:** `NLG-YYMMDD-NNN` (14 characters, alphanumeric + hyphen, Cashfree-safe, human-readable for kitchen and Counter Soundbox verification).

* **Customer WhatsApp Cadence (2 Normal Messages + Rejection):** No WhatsApp message at `ORDER_PLACED` or `COUNTER_ACCEPTED` (customer sees a live, PII-free On-Page Order Status Receipt via signed token). **WhatsApp #1** fires at `KOT_PACKED` (order freshly packed and ready for dispatch; no OTP). **WhatsApp #2** fires at `OUT_FOR_DELIVERY` (Delivery Boy name, phone, and 4-digit Delivery OTP). A separate `order_rejected` template fires automatically on `COUNTER_REJECTED` and via 1-tap Counter send on `KOT_REJECTED` / `COUNTER_CANCELLED`.

* **Paperless Kitchen + Dedicated Counter LAN Print:** The Kitchen Scantech ST-A18 operates 100% digitally with no paper KOT printer. The dedicated Counter LAN thermal printer prints strictly on **Delivery Boy Assignment** (`KOT_PACKED` → `OUT_FOR_DELIVERY`).

* **Admin Authority:** Strictly read-only on live orders; full edit authority over Menu & Prices, Visual Delivery Boundary, Alert Settings, and Staff Role Assignment. Counter is the sole live operational authority.

* **Ratings:** Stored as a nullable attribute on `DELIVERED` orders (accessible via on-page receipt link or next QR visit); `DELIVERED` is the operational terminal state.

## 1.2 Master Order Lifecycle (v0.5)

```
stateDiagram-v2
    [*] --> CART: QR scanned
    CART --> DETAILS: items selected
    DETAILS --> ADDRESS_CHECK: details submitted
    ADDRESS_CHECK --> DETAILS: outside boundary
    ADDRESS_CHECK --> PAYMENT_METHOD: valid boundary + stock check
    PAYMENT_METHOD --> PAYMENT_PENDING: prepaid UPI (Cashfree)
    PAYMENT_METHOD --> ORDER_PLACED: COD (verified returning user)
    PAYMENT_PENDING --> PAYMENT_FAILED: gateway failure / dropped
    PAYMENT_FAILED --> PAYMENT_PENDING: retry (max 3)
    PAYMENT_FAILED --> ORDER_PLACED: switch to COD (returning user)
    PAYMENT_PENDING --> PAYMENT_EXPIRED: 15m pg-boss timer
    PAYMENT_EXPIRED --> LATE_PAYMENT_REFUND_NEEDED: late Cashfree webhook (refund_due=true)
    PAYMENT_PENDING --> PAYMENT_SUCCESS: Cashfree webhook / recon poll
    PAYMENT_SUCCESS --> ORDER_PLACED: live stock valid
    PAYMENT_SUCCESS --> STOCK_CONFLICT_REVIEW: item toggled off mid-pay
    STOCK_CONFLICT_REVIEW --> ORDER_PLACED: counter proceeds
    STOCK_CONFLICT_REVIEW --> COUNTER_REJECTED: counter rejects (refund_due=true)
    ORDER_PLACED --> COUNTER_ACCEPTED: counter accepts from queue
    ORDER_PLACED --> COUNTER_REJECTED: counter rejects (refund_due=true)
    COUNTER_ACCEPTED --> KOT_SENT: digital push to ST-A18 KDS
    KOT_SENT --> KOT_ACCEPTED: kitchen accepts
    KOT_SENT --> KOT_REJECTED: kitchen rejects (refund_due=true)
    KOT_ACCEPTED --> KOT_PREPARING: cooking starts
    KOT_ACCEPTED --> KOT_REJECTED: kitchen cancels in-process (refund_due=true)
    KOT_PREPARING --> KOT_PACKED: kitchen marks packed (Customer WA #1)
    KOT_PREPARING --> KOT_REJECTED: kitchen cancels in-process (refund_due=true)
    KOT_PACKED --> OUT_FOR_DELIVERY: counter assigns boy (LAN bill + OTP + WA #2 + Boy WA)
    OUT_FOR_DELIVERY --> OUT_FOR_DELIVERY: counter reassigns boy (new OTP + WA #2 + Boy WA)
    OUT_FOR_DELIVERY --> DELIVERED: OTP valid (prepaid)
    OUT_FOR_DELIVERY --> COD_COLLECTION: OTP valid (COD)
    OUT_FOR_DELIVERY --> DELIVERY_FAILED: boy reports issue to counter
    COD_COLLECTION --> DELIVERED: cash recorded (mismatch flagged)
    COD_COLLECTION --> UPI_AWAITING_CONFIRMATION: boy shows signed UPI QR
    UPI_AWAITING_CONFIRMATION --> COD_COLLECTION: switch back to cash
    UPI_AWAITING_CONFIRMATION --> DELIVERED: counter confirms UPI + amount
    UPI_AWAITING_CONFIRMATION --> DELIVERY_FAILED: payment refused/failed
    COUNTER_ACCEPTED --> COUNTER_CANCELLED: counter audited override (E4)
    KOT_SENT --> COUNTER_CANCELLED: counter audited override (E4)
    KOT_ACCEPTED --> COUNTER_CANCELLED: counter audited override (E4)
    KOT_PREPARING --> COUNTER_CANCELLED: counter audited override (E4)
    KOT_PACKED --> COUNTER_CANCELLED: counter audited override (E4)
    DELIVERED --> [*]
    COUNTER_REJECTED --> [*]
    COUNTER_CANCELLED --> [*]
    KOT_REJECTED --> [*]
    DELIVERY_FAILED --> [*]
    PAYMENT_EXPIRED --> [*]
    LATE_PAYMENT_REFUND_NEEDED --> [*]

```

## 1.3 Master Transition, Guard & Timer Matrix

| From State | Event / Trigger | Server-Side Guard | To State | Actor | Side Effects & Timers | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| `ADDRESS_CHECK` | Boundary valid | Within Admin polygon/radius/locality; store `OPEN` | `PAYMENT_METHOD` | System | Evaluates `delivered_orders_count >= 1` + `ngr_cust_sess` cookie | 
| `PAYMENT_METHOD` | Prepaid UPI | Live stock valid; Cashfree session created | `PAYMENT_PENDING` | User | Cashfree `order_expiry_time = 14m`; `pg-boss` recon at +2m, +5m, +14.5m; expiry timer at 15m | 
| `PAYMENT_METHOD` | COD selected | Verified returning user (cookie or 1-tap WA OTP); stock valid | `ORDER_PLACED` | User | Joins Counter queue; POS chime; 45s offline WA fallback timer; on-page receipt shown | 
| `PAYMENT_PENDING` | 15m expiry timer | Still `PAYMENT_PENDING` | `PAYMENT_EXPIRED` | System | Terminal unless late webhook arrives | 
| `PAYMENT_EXPIRED` | Late Cashfree webhook | Valid Cashfree HMAC-SHA256 | `LATE_PAYMENT_REFUND_NEEDED` | System | Sets `refund_due=true`, stores `cf_payment_id` + UTR, red alert on Counter | 
| `PAYMENT_PENDING` | Cashfree success | Valid HMAC or recon poll | `ORDER_PLACED` or `STOCK_CONFLICT_REVIEW` | System | Routes to `ORDER_PLACED` if stock valid; else `STOCK_CONFLICT_REVIEW` | 
| `ORDER_PLACED` | Counter accepts | Counter auth + `expected_version` | `COUNTER_ACCEPTED` → `KOT_SENT` | Counter | Digital push to ST-A18 KDS; starts 5m Kitchen unaccepted timer; no customer WA | 
| `ORDER_PLACED` | Counter rejects | Counter auth + `reason` | `COUNTER_REJECTED` | Counter | Sends `order_rejected` WA to customer; sets `refund_due=true` if prepaid | 
| `KOT_SENT` / `KOT_ACCEPTED` / `KOT_PREPARING` | Kitchen rejects / cancels | KOT auth + `reason` | `KOT_REJECTED` | KOT | Alerts Counter only; sets `refund_due=true` if prepaid; 1-tap `order_rejected` WA button on Counter | 
| `KOT_ACCEPTED` | Start cooking | KOT auth | `KOT_PREPARING` | KOT | Starts 25m prep warning timer | 
| `KOT_PREPARING` | Mark packed | KOT auth | `KOT_PACKED` | KOT | Moves to Counter Ready column; **sends Customer WA #1 (Order Ready)**; 8s Undo toast | 
| `KOT_PACKED` | Assign Delivery Boy | Counter auth + active rider | `OUT_FOR_DELIVERY` | Counter | **Enqueues LAN bill print (`ORDER_BILL`)**; generates 4-digit OTP (60m TTL, 5 attempts); **sends Customer WA #2 (OTP + rider)** + **Boy WA deep link** | 
| `OUT_FOR_DELIVERY` | Reassign Boy (E5) | Counter auth | `OUT_FOR_DELIVERY` | Counter | Revokes old boy access; generates fresh OTP; resends WA #2 + new Boy WA; optional Reprint | 
| `OUT_FOR_DELIVERY` | OTP valid (Prepaid) | Salted SHA-256 match; `< 5` attempts; not expired | `DELIVERED` | Delivery Boy | Increments `delivered_orders_count`; updates `daily_order_stats`; refreshes repeat eligibility | 
| `OUT_FOR_DELIVERY` | OTP valid (COD) | Valid OTP | `COD_COLLECTION` | Delivery Boy | Boy PWA displays Cash (pre-filled expected ₹) or Online (backend-signed NPCI UPI QR) | 
| `COD_COLLECTION` | Cash recorded | Amount entered | `DELIVERED` | Delivery Boy | Flags `COD_MISMATCH` if `collected != expected`; updates stats & repeat eligibility | 
| `COD_COLLECTION` | Online UPI selected | — | `UPI_AWAITING_CONFIRMATION` | Delivery Boy | Displays signed UPI QR; pins Confirm UPI bar on Counter; starts 3m unconfirmed chime | 
| `UPI_AWAITING_CONFIRMATION` | Switch to Cash / Refused | Boy auth | `COD_COLLECTION` / `DELIVERY_FAILED` | Delivery Boy | Clears Counter UPI prompt cleanly | 
| `UPI_AWAITING_CONFIRMATION` | Counter confirms UPI | Counter auth + amount verified | `DELIVERED` | Counter | Unlocks Boy PWA in `< 200 ms`; updates stats & repeat eligibility | 
| `COUNTER_ACCEPTED` .. `KOT_PACKED` | Counter Cancel Override (E4) | Counter auth + mandatory `reason` | `COUNTER_CANCELLED` | Counter | Clears ST-A18 KDS card; sets `refund_due=true` if prepaid; 1-tap `order_rejected` WA button | 

## 1.4 Per-Role Flows & v0.5 Notification Matrix

* **Customer:** `QR_SCANNED` → `MENU` → `CART` → `DETAILS` → `ADDRESS_CHECK` → `PAYMENT_METHOD` (1st-time: Cashfree UPI only; returning: UPI or COD) → `ORDER_PLACED` (live On-Page Status Receipt, no WA) → `KOT_PACKED` (WA #1: Order Ready) → `OUT_FOR_DELIVERY` (WA #2: OTP + rider details) → `DELIVERED` (shares OTP + pays COD if applicable; optional rating).

* **Counter:** Works oldest-first Acceptance Queue (`QUEUED` → `REVIEW_ORDER` → Accept/Reject); monitors digital KDS status; performs 1-tap minimal-click Delivery Boy assignment on `KOT_PACKED` (auto-prints LAN bill); confirms doorstep UPI (`UPI_AWAITING_CONFIRMATION`); handles resends, E4 cancellations, reassignments, and manual `refund_due` reconciliation.

* **Kitchen (ST-A18):** Paperless KDS (`KOT_RECEIVED` → `KOT_ACCEPTED` → `KOT_PREPARING` → `KOT_PACKED`); can reject/cancel whole order in-process (`KOT_REJECTED`) and toggle items/categories off in 1 tap.

* **Delivery Boy:** Receives assignment via WhatsApp deep link + PWA (`OUT_FOR_DELIVERY`, no accept/reject step) → `OTP_ENTRY` (`CONTACT_COUNTER` loops back to `OTP_ENTRY` after Counter resend) → `DELIVERED` (prepaid) or `COD_COLLECTION` (Cash or signed UPI QR → `UPI_AWAITING_CONFIRMATION` with Switch-to-Cash escape). Escalates strictly to Counter.

* **Admin:** Read-only live order board & `DELIVERED`-based analytics; full configuration control over Menu/Prices, Visual Delivery Boundary, Alert Settings, and Staff Role Assignment.

| Event | Customer | Counter (ST-13 + 4G) | Kitchen (ST-A18) | Delivery Boy | Admin | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| `ORDER_PLACED` | On-page status receipt | Queue + chime; 45s offline WA fallback | — | — | Live board | 
| `COUNTER_ACCEPTED` → `KOT_SENT` | On-page update (no WA) | Leaves queue | Card + kiosk chime | — | Live board | 
| `COUNTER_REJECTED` | **WhatsApp (`order_rejected`)** | `refund_due` if prepaid | — | — | Live board | 
| `KOT_REJECTED` | Counter 1-tap `order_rejected` WA | Urgent alert + `refund_due` | Card clears | — | Live board | 
| `KOT_PACKED` | **WhatsApp #1 (Order Ready)** | Ready column + chime | Card clears | — | Live board | 
| `OUT_FOR_DELIVERY` | **WhatsApp #2 (OTP + Rider)** | **LAN Bill Prints** | — | **WhatsApp + PWA deep link** | Live board | 
| `UPI_AWAITING_CONFIRMATION` | Scans doorstep UPI QR | Pinned Confirm UPI bar (3m chime) | — | Shows signed QR | Live board | 
| `DELIVERED` | On-page receipt + rating | Clears active board | — | Clears active list | Sales stats | 

## 1.5 Role Permission Matrix (v0.5 Final)

| Action | Customer | Counter | Kitchen | Delivery Boy | Admin | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| Place order, retry prepaid payment | Yes | — | — | — | — | 
| Work acceptance queue, accept/reject, E4 cancel | — | Yes | — | — | No | 
| Accept/prepare/pack/cancel in-process KOT | — | — | Yes | — | No | 
| Toggle item-level & category availability | — | Yes | Yes | — | Yes | 
| Assign/reassign rider (prints LAN bill), reprint bill | — | Yes | — | — | No | 
| Enter OTP, record COD cash, show UPI QR, report issue | — | — | — | Yes | No | 
| Confirm doorstep UPI, resend OTP, mark `refund_due` done | — | Yes | — | — | No | 
| Toggle delivery `OPEN / CLOSED` | — | Yes | — | — | Yes | 
| Edit menu/prices, visual boundary, `ALERT_SETTINGS`, roles | — | — | — | — | Yes | 
| View live orders & `DELIVERED` sales reports | — | Yes (live) | — | — | Yes (read-only) | 

# Deliverable 2: Hardware Devices, Coexistence & Client Software Blueprint

## 2.1 Confirmed Hardware & Client Matrix

| Device | Hardware & OS | Coexistence | Client / Service Software | Production Hardening | 
| ----- | ----- | ----- | ----- | ----- | 
| **Counter POS — Scantech ST-13** | Windows 10, Intel Core i3, 8 GB RAM, 128 GB SSD, 15.6" touch (1366×768) | Shares PC with **Petpooja POS** | **Installed Edge/Chrome PWA** (`/counter`) + **Go Windows Service** (`nagaraju-print-agent.exe`, \~20 MB RAM) | Power plan = Never Sleep; `1366×768` layout (`≥ 56 px` targets); Go service fires native Win32 chimes & toasts over maximized Petpooja | 
| **Dedicated Counter Printer** | 80 mm ESC/POS Thermal Printer (**RJ45 LAN**) | **100% Dedicated** (zero Petpooja contention) | Driven exclusively by ST-13 Go Service via raw `TCP :9100` | Static DHCP IP reservation on router; zero Chrome Local Network Access (LNA) dependency | 
| **Kitchen KDS — Scantech ST-A18** | Android 11, RK3568, 4 GB RAM, 32 GB ROM, 18.5" touch (1366×768) | **100% Dedicated** (no Petpooja; paperless) | **Zero-Touch Android Kiosk Shell** (Fully Kiosk Browser or 50-line WebView Kiosk APK) loading `/kot` | Auto-boots on power restore; Wake Lock permanently on; hidden 5-tap + PIN Admin Escape Gesture; transpiled to `Chrome >= 83` | 
| **Customer Mobile** | Any Android/iOS smartphone | QR scan (Chrome, Safari, in-app WebViews) | **Mobile Web App** (`/`) + optional post-order PWA install | `< 2s` edge-cached load; first-party cookie on `.nagarajurestaurant.in` | 
| **Delivery Boy Mobile** | Personal Android smartphones | Budget OEMs (Xiaomi/Realme/Samsung) | **Installable PWA** (`/delivery`) + **WhatsApp deep links** | Zero APK churn; WhatsApp reliably wakes budget Android phones | 
| **Admin Devices** | Android smartphone & tablet | Live monitoring + configuration | **Installable PWA** (`/admin`) | Responsive touch UI + Leaflet-Geoman polygon editor | 

## 2.2 Dedicated Counter LAN Slip Layout (80 mm Thermal, 48 chars/line)

Triggered strictly on Delivery Boy Assignment (`UNIQUE (order_id, 'ORDER_BILL')` in `print_jobs`):

* **Banner (Inverted Double-Height):** `DIRECT DELIVERY BILL` (or `*** REPRINT ***`)

* **Header:** `Order: NLG-261209-042` | `Time: 08:42 PM` | `Rider: Ravi`

* **Payment Box (Bold):** `*** PREPAID UPI — DO NOT COLLECT ***` OR `*** COD — COLLECT Rs. 640.00 ***`

* **Customer Details:** Name, Phone, Nalgonda Address + Landmark

* **Item Checklist:** Qty × Name (from frozen `items_snapshot`) + Kitchen Notes + Total

* **Footer:** `OTP REQUIRED AT DELIVERY` + ESC/POS partial cut (`GS V 66 0`)

## 2.3 On-Site Nalgonda Commissioning SOP

1. **Router:** Reserve static DHCP IP (e.g., `192.168.1.200`) for the Counter LAN printer's MAC address; verify raw `TCP :9100` test print from ST-13.

2. **ST-13 (Windows 10):** Disable Sleep/Hibernate; add Windows Defender folder exclusion for `C:\Program Files\NagarajuPrintAgent\`; install Go binary via `sc.exe create NagarajuPrintAgent binPath= "..." start= auto` and `sc.exe failure NagarajuPrintAgent reset= 86400 actions= restart/5000`; verify loopback setup UI (`http://127.0.0.1:9191`); pin Edge PWA (`/counter`) to Startup; verify chimes with Petpooja maximized.

3. **ST-A18 (Android 11):** Check installed Android System WebView version (sideload updated compatible APK if `< v83`); configure Zero-Touch Kiosk Shell to auto-launch `https://order.nagarajurestaurant.in/kot`; verify cold-boot recovery by unplugging power; test speaker volume in live kitchen noise; verify 5-tap + PIN admin escape gesture.

# Deliverable 3: Deployment Architecture, CI/CD & Vercel → AWS Migration Guide

## 3.1 Production Deployment Topology (Case 2B Locked)

* **Domain & DNS (Cloudflare Free):**

  * `order.nagarajurestaurant.in` → **Vercel Pro (`bom1` Mumbai)** (`apps/web`).

  * `api.nagarajurestaurant.in` → **AWS Lightsail Mumbai (`ap-south-1`, Static IP)** (`apps/api` behind Caddy).

  * `media.nagarajurestaurant.in` → **Cloudflare R2** (public menu images + private encrypted backup bucket).

* **AWS Lightsail Mumbai (`1 GB RAM / 2 vCPU / 40 GB SSD`) Docker Compose Stack:**

  * `caddy`: Automatic Let's Encrypt TLS, HTTP/2 enabled for SSE, strict security headers, response buffering disabled on `/api/sse/*`.

  * `api`: Node 22 LTS Fastify, non-root user, `--max-old-space-size=384`, Docker `mem_limit: 512m`, `restart: always`.

  * `redis`: Redis 7 Alpine, `maxmemory 128mb`, `maxmemory-policy allkeys-lru`, `save ""`, Docker `mem_limit: 160m`.

  * **OS Hardening:** 1 GB Linux swap file (`/swapfile`), UFW firewall permitting only TCP `80` and `443` (SSH key-only / Lightsail console).

* **Managed Database:** **Neon Launch PostgreSQL 16** (built-in PgBouncer transaction pooler, 7-day PITR) + nightly encrypted `pg_dump` pushed to private Cloudflare R2 bucket.

## 3.2 CI/CD Pipeline (GitHub Actions)

* **Pull Requests:** `pnpm typecheck`, `pnpm lint`, `packages/fsm` exhaustive transition & guard tests, Cashfree/Meta HMAC verification tests.

* **Merge to `main`:**

  1. `apps/web` auto-deploys to Vercel Pro (`bom1`) with immutable preview/production rollbacks.

  2. `apps/api` builds multi-stage Alpine Docker image → pushes to GHCR → deploys over SSH via `docker compose pull && docker compose up -d` with `/healthz` verification and automatic rollback on non-200 health.

  3. `apps/print-agent` cross-compiles Windows `.exe` (`GOOS=windows GOARCH=amd64 go build -ldflags="-s -w"`) as a versioned GitHub Release with SHA-256 checksum.

## 3.3 Clean 1-Day Full-AWS Migration Runbook

Because zero Vercel-proprietary SDKs are used, migrating 100% onto AWS requires zero business-logic rewrites:

1. **Frontend:** Connect `apps/web` to **AWS Amplify** (or CloudFront + ECS Fargate) and flip `order.nagarajurestaurant.in` DNS.

2. **Database:** Provision **AWS RDS PostgreSQL 16 (Mumbai `ap-south-1`, Multi-AZ)**; migrate Neon via `pg_dump`/`pg_restore` during a 15-minute 2:00 AM IST window; swap `DATABASE_URL`.

3. **Storage:** Sync R2 to **AWS S3 Mumbai** (`aws s3 sync`); update `S3_ENDPOINT`.

4. **Compute & HA:** Move Lightsail Fastify container to **AWS ECS Fargate (2+ tasks behind ALB)** + **AWS ElastiCache Redis** (Redis Pub/Sub already fans out SSE/WSS across multiple instances).

# Deliverable 4: High-Level System Architecture (HLD)

## 4.1 End-to-End HLD Architecture Diagram

```
flowchart TB
    subgraph Edge["Edge Layer — Cloudflare + Vercel Pro (bom1)"]
        CF["Cloudflare DNS / WAF / Rate Limit"]
        WEB["Next.js 5-Role PWA\n/ | /counter | /kot | /delivery | /admin"]
        R2[("Cloudflare R2\nDish Photos + Encrypted DB Backups")]
    end

    subgraph Stateful["Stateful Core — AWS Lightsail Mumbai (ap-south-1)"]
        CADDY["Caddy Reverse Proxy\nAuto-TLS + HTTP/2 (No SSE Buffering)"]
        API["Fastify API + FSM Engine\nACID Locks, Idempotency, Cashfree/Meta Webhooks"]
        REDIS[("Local Redis 7 (128 MB)\nMenu/Zone/Alert/Status Cache + PubSub + Rate Limits")]
        BOSS["pg-boss Worker\n15m Expiry, Cashfree Recon, WA Outbox, Age Alerts"]
        HUB["Real-Time Hub\nStaff SSE (15-25) + Go Print WSS (1)"]
    end

    subgraph DB["Managed Database"]
        NEON[("Neon Launch Postgres 16\nBuilt-in PgBouncer + 7-Day PITR")]
    end

    subgraph Shop["Nagaraju Restaurant LAN (Nalgonda)"]
        ST13["Counter ST-13 (Win 10)\nEdge PWA + Petpooja POS"]
        GO["Go Print & Chime Service\nOutbound WSS + Win32 Audio"]
        PRT["Dedicated LAN Printer\nStatic IP :9100 RAW ESC/POS"]
        STA18["Kitchen ST-A18 (Android 11)\nZero-Touch Kiosk PWA"]
        GO -->|TCP :9100| PRT
    end

    subgraph Field["Mobile 4G/5G & External APIs"]
        CUST["Customer Browsers (<=485 concurrent)"]
        DBOY["Delivery Boy Android PWA"]
        ADMIN["Admin Phone/Tablet PWA"]
        CFPG["Cashfree PG (UPI Checkout + HMAC Webhooks)"]
        META["Meta WhatsApp Cloud API (Direct)"]
    end

    CUST -->|HTTPS| CF --> WEB
    WEB -.-> R2
    CUST -->|Checkout / Zone / Public Status| CADDY
    ST13 <-->|HTTPS + SSE| CADDY
    STA18 <-->|HTTPS + SSE| CADDY
    DBOY <-->|HTTPS + SSE| CADDY
    ADMIN <-->|HTTPS + SSE| CADDY
    GO <-->|Outbound WSS| CADDY
    CADDY <--> API
    API <--> HUB
    API <--> REDIS
    API <--> NEON
    BOSS <--> NEON
    API <--> CFPG
    BOSS <--> META

```

## 4.2 Traffic Isolation, Sync & Capacity Ceilings

| Metric | Safe Sustained Ceiling (Case 2B) | Target Load (Nagaraju) | Scaling Trigger | 
| ----- | ----- | ----- | ----- | 
| **Concurrent Browsing Users** | 1,500–2,500+ (Cloudflare + Vercel + Redis) | 500 peak | Monitor Vercel Pro usage credit | 
| **Peak Checkouts / Minute** | 40–60 checkouts/min | 3–5/min (20 in 30m burst) | Neon Launch CU autoscale (up to 16 CU) | 
| **Simultaneous Staff SSE / WSS** | 250–400 concurrent streams | 15–25 devices | Resize Lightsail `1 GB ($7)` → `2 GB ($12)` at `> 75%` sustained RAM | 
| **DB Pooled Connections** | 400–1,000+ via Neon PgBouncer | \~20–40 active | Move to AWS RDS Multi-AZ + ALB + ECS for multi-branch HA | 

# Deliverable 5: Detailed System Design & Low-Level Design (LLD)

## 5.1 Monorepo Module Layout (Turborepo + pnpm)

* `packages/fsm` — Pure TypeScript v0.5 state enum, transition matrix, role guards, Zod request/response schemas, and unit test suite (zero framework or vendor imports).

* `apps/web` — Next.js App Router (TypeScript + Tailwind + Dexie.js IndexedDB + Leaflet-Geoman). Route groups: `/` (Customer QR menu + `/order/[id]` live status receipt), `/counter` (Acceptance Queue, Ready/Dispatch, UPI Confirm bar, Refund Checklist), `/kot` (ST-A18 1366×768 zero-scroll KDS grid), `/delivery` (Assigned orders, OTP modal, Cash/UPI QR collection), `/admin` (Live orders, `DELIVERED` analytics, Menu CRUD, Visual Boundary editor, Alert Settings, Staff Roles).

* `apps/api` — Fastify 5 (Node 22 LTS, TypeScript) with modular plugins: `auth`, `menu`, `zones`, `orders`, `webhooks/cashfree`, `webhooks/whatsapp`, `realtime/sse`, `realtime/print-wss`, `workers/pg-boss`, and `analytics`.

* `apps/print-agent` — Go 1.23+ Windows Service (`cmd/agent`, `internal/wss`, `internal/escpos`, `internal/audio`, `internal/localui` on `127.0.0.1:9191`).

## 5.2 Complete PostgreSQL 16 Schema (Neon Launch)

```
-- 1. Staff Users & Role Management
CREATE TABLE staff_users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT NOT NULL,
  phone_e164      TEXT UNIQUE NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('COUNTER','KOT','DELIVERY_BOY','ADMIN')),
  pin_hash        TEXT NOT NULL,                 -- Argon2id hash
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  token_version   INTEGER NOT NULL DEFAULT 1,    -- Bump to revoke all sessions immediately
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Customers & Repeat-Order COD Eligibility
CREATE TABLE customers (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164             TEXT UNIQUE NOT NULL,
  name                   TEXT,
  delivered_orders_count INTEGER NOT NULL DEFAULT 0,
  is_blocked             BOOLEAN NOT NULL DEFAULT FALSE,
  saved_addresses_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_customers_phone ON customers (phone_e164);

-- 3. Persistent Customer Sessions (90-day HttpOnly Cookie Backing)
CREATE TABLE customer_sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  token_hash    TEXT UNIQUE NOT NULL,            -- SHA-256 of opaque 256-bit cookie token
  expires_at    TIMESTAMPTZ NOT NULL,
  revoked_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Menu Categories & Items (Admin CRUD + Counter/KOT 1-Tap Availability)
CREATE TABLE menu_categories (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT UNIQUE NOT NULL,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  is_available  BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE menu_items (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id   UUID NOT NULL REFERENCES menu_categories(id),
  name          TEXT NOT NULL,
  description   TEXT,
  price_paise   INTEGER NOT NULL CHECK (price_paise > 0),
  diet_type     TEXT NOT NULL CHECK (diet_type IN ('VEG','NON_VEG','EGG')),
  image_url     TEXT,
  is_available  BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Dynamic Delivery Zones & Store Config (Admin Editable)
CREATE TABLE delivery_zones (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL,
  zone_type     TEXT NOT NULL CHECK (zone_type IN ('POLYGON','RADIUS','LOCALITY_LIST')),
  geojson       JSONB NOT NULL,                  -- Polygon coords or center+radius_km or locality strings
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by    UUID REFERENCES staff_users(id),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE store_settings (
  key           TEXT PRIMARY KEY,                -- 'store_open', 'alert_settings', 'rider_soft_cap'
  value_json    JSONB NOT NULL,
  updated_by    UUID REFERENCES staff_users(id),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Master Orders Table (Single Source of Truth)
CREATE TABLE orders (
  id                       TEXT PRIMARY KEY,     -- Format: NLG-YYMMDD-NNN
  status_token             TEXT UNIQUE NOT NULL, -- 128-bit unguessable token for PII-free public status
  customer_id              UUID NOT NULL REFERENCES customers(id),
  customer_name            TEXT NOT NULL,
  customer_phone_e164      TEXT NOT NULL,
  delivery_address_json    JSONB NOT NULL,       -- { line1, landmark, lat, lng, manual_verify }
  items_snapshot_json      JSONB NOT NULL,       -- Frozen [{ item_id, name, qty, unit_price_paise, notes }]
  total_paise              INTEGER NOT NULL,
  payment_method           TEXT NOT NULL CHECK (payment_method IN ('PREPAID_UPI','COD')),
  status                   TEXT NOT NULL,        -- Enforced against packages/fsm v0.5 enum
  version                  INTEGER NOT NULL DEFAULT 1, -- Optimistic locking counter
  assigned_rider_id        UUID REFERENCES staff_users(id),
  otp_hash                 TEXT,                 -- SHA-256(salt + 4-digit OTP)
  otp_salt                 TEXT,
  otp_expires_at           TIMESTAMPTZ,
  otp_attempts             INTEGER NOT NULL DEFAULT 0,
  cod_mode                 TEXT CHECK (cod_mode IN ('CASH','DOORSTEP_UPI')),
  cod_collected_paise      INTEGER,
  cod_mismatch_flag        BOOLEAN NOT NULL DEFAULT FALSE,
  cf_order_id              TEXT,                 -- Cashfree order reference
  cf_payment_id            TEXT,                 -- Cashfree payment ID
  cf_utr                   TEXT,                 -- Bank UTR for manual refund verification
  refund_due               BOOLEAN NOT NULL DEFAULT FALSE,
  refund_reconciled_at     TIMESTAMPTZ,
  refund_reconciled_by     UUID REFERENCES staff_users(id),
  rating_score             SMALLINT CHECK (rating_score BETWEEN 1 AND 5),
  rating_note              TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_orders_active_status ON orders (status, created_at)
  WHERE status NOT IN ('DELIVERED','COUNTER_REJECTED','COUNTER_CANCELLED','KOT_REJECTED','DELIVERY_FAILED','PAYMENT_EXPIRED');
CREATE INDEX idx_orders_rider ON orders (assigned_rider_id, status);
CREATE INDEX idx_orders_refund_due ON orders (refund_due) WHERE refund_due = TRUE AND refund_reconciled_at IS NULL;

-- 7. Immutable State Event Ledger (Audit Trail + SSE Replay Cursor)
CREATE TABLE order_state_events (
  event_seq      BIGSERIAL PRIMARY KEY,          -- Monotonic Last-Event-ID for SSE replay
  order_id       TEXT NOT NULL REFERENCES orders(id),
  from_status    TEXT,
  to_status      TEXT NOT NULL,
  actor_role     TEXT NOT NULL,
  actor_id       UUID,
  reason         TEXT,
  metadata_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_events_order ON order_state_events (order_id, event_seq);

-- 8. Transactional Outbox Tables (LAN Print Jobs & Meta WhatsApp)
CREATE TABLE print_jobs (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id       TEXT NOT NULL REFERENCES orders(id),
  job_type       TEXT NOT NULL CHECK (job_type IN ('ORDER_BILL','REPRINT')),
  payload_escpos TEXT NOT NULL,                  -- Base64 ESC/POS byte stream
  status         TEXT NOT NULL CHECK (status IN ('PENDING','CLAIMED','PRINTED','FAILED','STALE_SKIPPED')),
  attempts       INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  printed_at     TIMESTAMPTZ
);
CREATE UNIQUE INDEX uq_print_order_bill ON print_jobs (order_id) WHERE job_type = 'ORDER_BILL';

CREATE TABLE notification_outbox (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id           TEXT REFERENCES orders(id),
  recipient_phone    TEXT NOT NULL,
  template_name      TEXT NOT NULL,
  template_vars_json JSONB NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('PENDING','SENT','DELIVERED','FAILED')),
  meta_message_id    TEXT UNIQUE,
  error_detail       TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 9. Idempotency Keys, Webhook Deduplication & Daily Analytics Rollup
CREATE TABLE idempotency_keys (
  key            TEXT PRIMARY KEY,
  response_code  INTEGER NOT NULL,
  response_json  JSONB NOT NULL,
  expires_at     TIMESTAMPTZ NOT NULL
);

CREATE TABLE webhook_events (
  provider       TEXT NOT NULL CHECK (provider IN ('CASHFREE','META_WA')),
  event_id       TEXT NOT NULL,
  event_type     TEXT NOT NULL,
  received_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id)
);

CREATE TABLE daily_order_stats (
  stat_date_ist         DATE PRIMARY KEY,
  delivered_count       INTEGER NOT NULL DEFAULT 0,
  prepaid_paise         BIGINT NOT NULL DEFAULT 0,
  cod_cash_paise        BIGINT NOT NULL DEFAULT 0,
  cod_upi_paise         BIGINT NOT NULL DEFAULT 0,
  rejected_count        INTEGER NOT NULL DEFAULT 0,
  refund_due_paise      BIGINT NOT NULL DEFAULT 0
);

```

## 5.3 Redis Key Schema, TTLs & Invalidation Rules (128 MB Cap, `allkeys-lru`)

| Redis Key Pattern | Value / Purpose | TTL | Invalidation Trigger | 
| ----- | ----- | ----- | ----- | 
| `menu:snapshot` | Serialized JSON menu + availability + `ETag` | 24h | Immediate `DEL` on Admin menu edit or Counter/KOT 1-tap toggle | 
| `zones:active` | Active GeoJSON polygons, radii & localities | 24h | Immediate `DEL` on Admin boundary update | 
| `config:store` | `store_open`, `alert_settings`, `rider_soft_cap` | 24h | Immediate `DEL` on Counter/Admin config change | 
| `order:public:{id}` | PII-free `{ status, updated_at, total_paise, payment_status }` | 6h | Updated atomically on every order state transition | 
| `cust:elig:{phone}` | `{ delivered_count, is_blocked }` | 10m | Immediate `DEL` when an order reaches `DELIVERED` | 
| `auth:revoked:{uid}` | Min valid `token_version` for staff revocation | 30d | Updated on Admin role/session revocation | 
| `cod:otp:{phone}` | Salted SHA-256 hash of 1-tap returning COD OTP | 5m | Deleted on successful verification (max 3 attempts) | 
| `rl:{scope}:{ip_or_phone}` | Sliding-window rate limit counter | 1m–15m | Auto-expires | 
| `hb:counter:st13` | Counter ST-13 SSE heartbeat timestamp | 45s | Refreshed every 15s; key expiry triggers 4G WA fallback on new orders | 
| `pubsub:events` | Redis Pub/Sub channel carrying `{ event_seq, role_targets, payload }` | N/A | Published after Postgres transaction commits | 

## 5.4 Core REST, SSE & WSS API Contracts

| Endpoint | Method | Auth / Role | Key Request / Response Contract | 
| ----- | ----- | ----- | ----- | 
| `/api/menu` | `GET` | Public | Returns cached menu + `ETag` (`304 Not Modified` supported) | 
| `/api/zones/check` | `POST` | Public | Body `{ lat, lng, locality }` → `{ in_boundary, matched_zone, allow_manual_verify }` | 
| `/api/customer/eligibility` | `POST` | Public + optional `ngr_cust_sess` | Body `{ phone_e164 }` → `{ is_returning, cod_unlocked, needs_wa_otp }` | 
| `/api/customer/cod-otp/send` & `/verify` | `POST` | Public (rate-limited) | Sends 1-tap WA OTP for returning customer on new device; sets 90-day `ngr_cust_sess` cookie | 
| `/api/orders` | `POST` | Public + `Idempotency-Key` | Validates live stock + COD eligibility; creates `ORDER_PLACED` (COD) or Cashfree `PAYMENT_PENDING` returning `{ order_id, status_token, payment_session_id }` | 
| `/api/orders/:id/public-status?t=...` | `GET` | Signed `status_token` | Zero-PII status JSON for On-Page Order Status Receipt (15s poll) | 
| `/api/orders/:id/transition` | `POST` | Staff JWT + `Idempotency-Key` | Body `{ event, expected_version, reason?, rider_id?, otp?, cod_mode?, cod_collected_paise? }` → `200 { order, version }` or `409 Conflict` | 
| `/api/orders/:id/upi-qr` | `GET` | `DELIVERY_BOY` JWT | Returns backend-signed NPCI `upi://pay?...` URI locked to immutable `total_paise` | 
| `/api/menu/items/:id/availability` | `PATCH` | `COUNTER` / `KOT` / `ADMIN` | Body `{ is_available }` → 1-row write, Redis `DEL menu:snapshot`, SSE `MENU_UPDATED` | 
| `/api/admin/analytics` | `GET` | `ADMIN` JWT | Reads `daily_order_stats` + open `refund_due` count (`< 50 ms`) | 
| `/api/webhooks/cashfree` | `POST` | Raw-body HMAC-SHA256 | Verifies `x-webhook-timestamp + rawBody`; updates `PAYMENT_PENDING` / `LATE_PAYMENT_REFUND_NEEDED` | 
| `/api/webhooks/whatsapp` | `POST` | Raw-body `X-Hub-Signature-256` | Tracks `sent`/`delivered`/`failed`; alerts Counter if `OUT_FOR_DELIVERY` OTP fails | 
| `/api/sse/stream` | `GET` | Staff JWT + `Last-Event-ID` | Persistent HTTP/2 SSE stream filtered by role (`ORDER_EVENT`, `MENU_UPDATED`, `CONFIG_UPDATED`, `PRINTER_HEALTH`, `HEARTBEAT`) | 
| `/api/wss/print-agent` | `WSS` | Machine API Token | Pushes `PRINT_JOB` (Base64 ESC/POS) & `PLAY_ALERT` to ST-13 Go Service; receives `PRINT_ACK`, `PRINT_FAIL`, and `PRINTER_STATUS` every 10s | 

## 5.5 Session & Cookie Lifecycle Contract

* **Customer Repeat Cookie (`ngr_cust_sess`):** Issued via `Set-Cookie: ngr_cust_sess=<256-bit-random>; Domain=.nagarajurestaurant.in; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=7776000` when a returning customer verifies via WA OTP or completes a delivered order. Server always cross-checks `customer_sessions.token_hash`, `customers.delivered_orders_count >= 1`, and `order.phone_e164 === session.phone_e164`.

* **Terminal & Mobile Staff Sessions:** Access JWT (15m, signed HS256/EdDSA, carries `{ sub, role, tv }`) + rotating `HttpOnly` Refresh Token (30d for ST-13/ST-A18, 14d for Delivery Boy/Admin). Every refresh checks `tv >= redis(auth:revoked:{uid})`.

# Deliverable 6: Complete Technology Stack, Libraries & Cost Breakdown

## 6.1 Finalized Stack & Library Justification

| Layer | Technology & Key Packages | Justification | 
| ----- | ----- | ----- | 
| **Frontend (All 5 Roles)** | Next.js (App Router, TypeScript), Tailwind CSS, `dexie` (IndexedDB), `leaflet` + `@geoman-io/leaflet-geoman-free`, `@cashfreepayments/cashfree-js` | Single unified web/PWA codebase; offline cache; visual Nalgonda polygon editor; native UPI Intent SDK | 
| **Backend & FSM** | Node.js 22 LTS, Fastify 5, `fastify-raw-body`, `zod`, `drizzle-orm` + `pg`, `pg-boss`, `ioredis`, `@turf/boolean-point-in-polygon`, `argon2` | High-throughput stateful API; strict raw-body webhook HMAC; zero external queue infra needed (`pg-boss` runs on Postgres) | 
| **Counter Print Agent** | Go 1.23+, `gorilla/websocket`, direct `net.Dial("tcp", "ip:9100")`, Win32 `PlaySound` + `golang.org/x/sys/windows/svc` | Single \~8 MB static `.exe`, \~20 MB RAM, bypasses Chrome LNA blocks, survives maximized Petpooja | 
| **Data, Cache & Edge** | Neon Launch Postgres 16, Local Redis 7 (128 MB cap), Cloudflare CDN/WAF + R2, Vercel Pro (`bom1`), AWS Lightsail Mumbai (`1 GB / 2 vCPU`) | Sub-40 ms latency to Nalgonda; 500-user read isolation; 1-day zero-rewrite AWS migration path | 
| **Payments & Comms** | Cashfree PG API (Prepaid UPI), Direct Meta WhatsApp Cloud API (INR billing), NPCI UPI QR (Doorstep COD) | 0% UPI MDR; \~₹0.41/order direct Meta cost; zero BSP monthly markup | 

## 6.2 Fixed Monthly Infrastructure Cost (Case 2B Locked)

| Component | Service & Tier | Monthly (USD) | Monthly (INR pre-GST) | Approx. INR (incl. 18% GST) | 
| ----- | ----- | ----- | ----- | ----- | 
| **Web / PWA Hosting** | Vercel Pro (1 seat, \$20 usage credit included) | \$20.00 | ₹1,740 | ₹2,053 | 
| **Stateful API / SSE / WSS / Redis** | AWS Lightsail Mumbai (`1 GB RAM, 2 vCPU, 40 GB SSD, 1 TB transfer`) | \$7.00 | ₹609 | ₹719 *(\~₹784 billed)* | 
| **Managed Postgres + Pooler** | Neon Launch (`$0.106/CU-hr`, 500 GB egress, 7-day PITR) | \~\$15.00 | ₹1,305 | ₹1,540 | 
| **CDN, R2 Storage & Monitoring** | Cloudflare Free + R2 Free (10 GB) + Sentry Free + UptimeRobot Free | \$0.00 | ₹0 | ₹0 | 
| **Total Fixed Infrastructure** | **Case 2B Production Baseline** | **\~\$42.00** | **\~₹3,654** | **\~₹4,312 / mo** | 

## 6.3 Variable Per-Order Costs & Monthly Totals (50 / 100 / 150 Orders/Day)

* **Cashfree Prepaid UPI:** **0% MDR** (RBI mandate). **Doorstep COD-to-UPI:** **0% MDR** (direct Counter VPA/Soundbox).

* **Meta WhatsApp Cloud API (India Q4 2026):** ₹0.115 + 18% GST = **₹0.1357/msg**. Happy path = 3 messages (`KOT_PACKED` + `OUT_FOR_DELIVERY` + Boy New Order) ≈ **₹0.41/order**; blended with \~12% overhead (rejections, resends, reassignments, offline fallbacks, new-device COD OTP) ≈ **₹0.46/order**.

| Daily Volume | Monthly Orders | Fixed Infra (incl. GST) | Variable WhatsApp (\~₹0.46/order) | **Total Monthly Cost** | Aggregator Commission Saved *(illustrative ₹350 AOV @ 30%)* | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| **50 / day** | 1,500 | ₹4,312 | ₹690 | **\~₹5,002 / mo** *(₹3.33/order)* | \~₹1,57,500 / mo | 
| **100 / day** | 3,000 | ₹4,312 | ₹1,380 | **\~₹5,692 / mo** *(₹1.90/order)* | \~₹3,15,000 / mo | 
| **150 / day** | 4,500 | ₹4,312 | ₹2,070 | **\~₹6,382 / mo** *(₹1.42/order)* | \~₹4,72,500 / mo | 

# Deliverable 7: Exhaustive Edge-Case Registry (E1–E24)

| ID | Edge Case | Exact Deterministic System Behavior | 
| ----- | ----- | ----- | 
| **E1** | Counter ignores a queued order | Queue card shows live timer; amber chime at 3m, red chime at 5m, WA escalation to Counter 4G phone at 5m (or 45s if ST-13 offline). Optional auto-reject configurable in `ALERT_SETTINGS`. | 
| **E2** | Two Counter devices open same queued order | Optimistic locking (`expected_version`) inside `SELECT ... FOR UPDATE`. First commit wins; second gets `409 Conflict` and refreshes via SSE. | 
| **E3** | Kitchen stalls at `KOT_SENT` or `KOT_PREPARING` | `pg-boss` timers (5m unaccepted, 25m preparing) highlight ST-A18 card amber/red and alert Counter ST-13. | 
| **E4** | Order must be stopped post-acceptance | Counter-only audited override (`COUNTER_CANCELLED`) from `COUNTER_ACCEPTED`..`KOT_PACKED` with mandatory `reason`; clears ST-A18 card; sets `refund_due=true` if prepaid. | 
| **E5** | Assigned Delivery Boy cannot deliver | Boy calls Counter; Counter taps **Reassign** → revokes old boy access, generates fresh OTP, resends Customer WA #2 (new boy + new OTP) and new Boy WA; optional `Reprint`. | 
| **E6** | Delivery Boy holds multiple orders | Independent state/OTP/COD per order in `/delivery`; Counter 1-tap dispatch chips show active load (`Ravi (2)`) with soft non-blocking warning at `> 3` active orders. | 
| **E7** | OTP WhatsApp fails / wrong number / 5 attempts hit | Meta `failed` webhook flashes red alert on Counter; 60m TTL & max 5 attempts; Counter can **Resend OTP** or execute audited **Manual Delivery Override** as last resort. | 
| **E8** | OTP-issue loop in Delivery Boy PWA | `CONTACT_COUNTER` does **not** terminate the order; after Counter resends OTP, boy remains in `OTP_ENTRY` for that order (or reports `DELIVERY_FAILED`). | 
| **E9** | COD cash collected differs from order total | Boy PWA pre-fills expected ₹; edited value stored alongside `total_paise` and flags `cod_mismatch_flag = true` on Counter & Admin reconciliation ledger. | 
| **E10 / E22** | Doorstep COD-to-UPI stuck, failed, or customer switches to cash | `UPI_AWAITING_CONFIRMATION` supports 3 exits: Counter **Confirm UPI** (`DELIVERED`), Boy **Switch to Cash** (`COD_COLLECTION`), or **Report Refused/Failed** (`DELIVERY_FAILED`). 3m unconfirmed chime alerts Counter. | 
| **E11** | Phone-number spoofing to unlock COD | Signed 90-day `HttpOnly` cookie on `.nagarajurestaurant.in` unlocks COD seamlessly; new browser/in-app WebView requires 1-tap WA OTP (`returning_cod_otp`) when selecting COD. | 
| **E12 / E21** | Abandoned `PAYMENT_PENDING`, retries, or late Cashfree webhook | Cashfree `order_expiry_time` = 14m; internal `PAYMENT_EXPIRED` = 15m; max 3 retries; returning users can switch `PAYMENT_FAILED` → `COD`; late `PAYMENT_SUCCESS_WEBHOOK` routes to `LATE_PAYMENT_REFUND_NEEDED` (`refund_due=true`). | 
| **E13 / E24** | Item toggled off or price/boundary edited mid-checkout | Prices frozen in `items_snapshot_json`; live stock re-checked before Cashfree session (`409 ITEM_UNAVAILABLE`); prepaid out-of-stock race routes to `STOCK_CONFLICT_REVIEW` for Counter. | 
| **E14** | Prepaid refund owed becomes invisible | Every prepaid rejection/cancel/late-payment auto-sets `refund_due = true` with `cf_payment_id` + UTR in a non-dismissible Counter checklist until marked refunded. Admin sales sum `DELIVERED` only. | 
| **E15** | Kitchen cancels in-process order (`KOT_REJECTED`) | Because no WA was sent at `COUNTER_ACCEPTED`, customer was never falsely confirmed; Counter receives urgent alert, `refund_due = true`, and 1-tap `order_rejected` WA button. | 
| **E16** | Customer anxious during kitchen prep (no WA until `KOT_PACKED`) | Immediate On-Page Order Status Receipt (`/order/:id?t=<status_token>`) polls Redis-cached PII-free status every 15s showing live 4-stage progress + Cashfree receipt ID. | 
| **E17** | Rating has no `DELIVERED` WhatsApp carrier | `DELIVERED` is terminal; optional `rating_score` / `rating_note` collected via on-page receipt link or gentle prompt on next QR visit. | 
| **E18** | Dedicated LAN printer fails at Delivery Boy assignment | Assignment succeeds immediately without blocking; job queues in `print_jobs` for retry + 1-tap `Reprint` button on Counter. | 
| **E19** | Counter WhatsApp fallback alert needs action path | Fallback alert contains direct deep link to `https://order.nagarajurestaurant.in/counter` for immediate 4G smartphone operation. | 
| **E20** | QR scanned outside operating hours | Counter/Admin `store_open` toggle (cached in Redis) blocks checkouts cleanly with a *"Currently Closed"* banner. | 
| **E23** | Power cut reboots ST-13 and ST-A18 mid-rush | ST-A18 Kiosk auto-boots into `/kot` and resyncs via SSE; ST-13 Go service auto-starts via `sc.exe`, prints `PENDING` bills `< 15m` old, marks older jobs `STALE_SKIPPED` with manual `Reprint`. | 

# Deliverable 8: Production Failure Modes & Recovery Matrix

| Subsystem | Failure Mode | Detection | Automated / Manual Recovery | 
| ----- | ----- | ----- | ----- | 
| **LAN Printer (RJ45)** | DHCP IP changes after router reboot | Go service `TCP :9100` dial error → `PRINTER_STATUS: OFFLINE` on Counter | Static DHCP reservation prevents recurrence; emergency IP update via `http://127.0.0.1:9191` on ST-13 in 10 seconds | 
| **LAN Printer (RJ45)** | Paper out / cover open at assignment | Go service 10s printer status poll → red Counter header badge | Assignment never blocks; load paper roll and tap 1-click `Reprint` (`*** REPRINT ***`) | 
| **Counter ST-13 (Win 10)** | Petpooja maximized covers Edge PWA | Go service receives `ORDER_PLACED` / `KOT_PACKED` / `UPI_AWAITING_CONFIRMATION` over WSS | Native Win32 `PlaySound` chime + Windows toast notification cuts through maximized Petpooja | 
| **Counter ST-13 (Win 10)** | Broadband cut `> 45s` | Redis `hb:counter:st13` TTL expires | Fastify sends Counter 4G WhatsApp alert with `/counter` link; ST-13 locks to `OFFLINE — READ ONLY` until broadband returns | 
| **Kitchen ST-A18 (Android 11)** | Power cut reboot or Wi-Fi drop | Kiosk shell boot trigger / SSE disconnect `> 15s` | Zero-touch Kiosk auto-launches `/kot`; `OFFLINE — READ ONLY` banner during drop; auto-resyncs active orders on reconnect | 
| **Cashfree PG** | Customer closes browser mid-UPI app switch | Order remains `PAYMENT_PENDING` | Signed `PAYMENT_SUCCESS_WEBHOOK` promotes order automatically; `pg-boss` polls Cashfree at +2m, +5m, +14.5m as backup | 
| **Meta WhatsApp Cloud API** | Transient 5xx outage or non-WhatsApp customer phone | `pg-boss` non-2xx error or Meta `failed` status webhook | `pg-boss` retries 5xx with exponential backoff; `failed` OTP delivery triggers immediate red Counter alert to call customer | 
| **AWS Lightsail 1 GB Node** | RAM spike / OOM or VM crash (SPOF) | UptimeRobot 60s `/healthz` alert + Sentry | Docker `restart: always` + 1 GB swap auto-recovers crashes; 5-minute snapshot restore or vertical upgrade to `2 GB ($12/mo)` | 
| **Neon Launch Postgres** | Accidental data corruption or region hiccup | Neon metrics + `/healthz` DB check | 7-day Neon Point-in-Time Recovery (PITR) + encrypted nightly `pg_dump` stored in private Cloudflare R2 | 

# Deliverable 9: End-to-End Security Protocols & Hardening Checklist

## 9.1 Authentication, Sessions & Cookies

* **First-Party Cookie Isolation:** Serve Web (`order.nagarajurestaurant.in`) and API (`api.nagarajurestaurant.in`) under one parent domain; set `ngr_cust_sess` and staff refresh cookies with `Domain=.nagarajurestaurant.in; HttpOnly; Secure; SameSite=Lax; Path=/`.

* **Password & PIN Hashing:** Hash all staff PINs/passwords with **Argon2id** (never bcrypt/SHA-256 for credentials).

* **Instant Revocation:** Store `token_version` per staff user in Postgres + Redis (`auth:revoked:{uid}`); Admin deactivating a terminated Delivery Boy invalidates all tokens within `< 1 second`.

* **Machine Token Isolation:** ST-13 Go Print Service authenticates with a separate 256-bit machine API token (stored in local `config.json` with Windows ACL restricted to `SYSTEM` / `Administrators`), revocable independently of Counter user logins.

## 9.2 Transport, CORS, CSRF & Input Security

* **TLS Everywhere:** Strict HTTPS (TLS 1.2/1.3) via Cloudflare + Caddy auto-TLS; HSTS (`max-age=31536000; includeSubDomains`) enabled.

* **Strict CORS & CSRF Defense:** Allowlist exact origins (`https://order.nagarajurestaurant.in`) with `credentials: true`; enforce `Origin`/`Referer` verification + custom `X-Requested-With: fetch` / double-submit CSRF token on all state-changing `POST`/`PATCH`/`DELETE` routes.

* **Schema Validation & SQL Safety:** Validate every request body, query param, and webhook payload with strict **Zod** schemas; use parameterized **Drizzle ORM** queries exclusively (zero string-interpolated SQL).

* **Security Headers:** Configure `Content-Security-Policy` (whitelisting Cashfree SDK & OSM/Leaflet tiles), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: strict-origin-when-cross-origin`.

## 9.3 Webhook, OTP, COD & PII Protection

* **Cashfree & Meta Webhook Verification:** Mount `fastify-raw-body` strictly on `/api/webhooks/*`. Verify Cashfree `Base64(HMAC-SHA256(x-webhook-timestamp + rawBody, CASHFREE_CLIENT_SECRET))` and Meta `X-Hub-Signature-256` using constant-time `crypto.timingSafeEqual`. Reject webhooks with timestamps `> 5 minutes` old and deduplicate via `webhook_events (provider, event_id)`.

* **OTP Cryptographic Hardening:** Generate 4-digit OTPs via `crypto.randomInt(1000, 10000)`; store only `SHA-256(salt + otp)` in Postgres; enforce 60-minute TTL, max 5 failed attempts, and per-order + per-rider rate limits.

* **Anti-Spoofing & Rate Limiting:** Enforce Cloudflare WAF + Redis sliding-window rate limits on `/api/orders`, `/api/customer/eligibility`, and `/api/customer/cod-otp/send` (e.g., max 5 OTP sends/phone/hour, 20 order attempts/IP/15m). Never trust client-supplied prices, `is_returning` flags, or doorstep UPI amounts.

* **PII Minimization:** Public order status endpoint (`GET /api/orders/:id/public-status?t=<128-bit-token>`) returns **zero PII** (no customer name, phone, or address). Mask phone numbers in application logs and Sentry breadcrumbs.

## 9.4 Infrastructure, Secrets & Pre-Launch Sign-Off Checklist

* **Secrets Management:** Zero secrets committed to Git; inject via Vercel encrypted env vars and GitHub Actions Secrets → Lightsail `.env` (`chmod 600`, root-owned). Rotate Cashfree/Meta/JWT signing secrets quarterly.

* **Pre-Launch Operational Items to Complete Before Go-Live:**

  1. Cashfree PG KYC (GSTIN, FSSAI, PAN, current bank account) → Production `CLIENT_ID` / `CLIENT_SECRET`.

  2. Meta Business Manager verification + dedicated brand-new SIM/number + approval of **6 Utility/Auth templates** (`order_ready`, `out_for_delivery_otp`, `order_rejected`, `delivery_boy_assigned`, `counter_offline_alert`, `returning_cod_otp`).

  3. Confirm Nagaraju Restaurant's exact Counter Soundbox UPI VPA (`pa=...`) for doorstep COD-to-UPI QRs.

  4. Execute Section 2.3 On-Site Commissioning SOP on Counter ST-13, Dedicated LAN Printer, and Kitchen ST-A18.