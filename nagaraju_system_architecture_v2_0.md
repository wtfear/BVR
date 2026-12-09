# End-to-End System Architecture & Production Engineering Specification (v2.0)

## 1. Document Metadata, Authority Hierarchy, Locked ADRs & Reconciled Cost Model

* **Project:** Nagaraju Restaurant Direct-Delivery System (`wtfear/BVR`)
* **Location:** Near Shivaji Statue, Nalgonda, Telangana (`Asia/Kolkata`, IST)
* **Specification Version:** `v2.0` (Canonical Production Freeze — Stages 4A–4D reconciled)
* **Date:** 9 December 2026
* **Status:** Frozen Implementation Baseline (Build-Ready)
* **Companion Canonical Spec:** `nagaraju_delivery_state_machines_v2_0.md` (**Single Canonical Source of Truth** for all 8 orthogonal sub-machines, 11 Founder Decisions `D-01`–`D-11`, 12 Frozen Invariants, 25 PostgreSQL 16 tables, API/Webhook contracts, WhatsApp templates, and `E1`–`E24` exception handling).
* **Supersedes:** Replaces all architecture, infrastructure, deployment, database hosting, caching, frontend hosting, ingress, and commissioning sections of `nagaraju_direct_delivery_master_spec_v0_5.md` (retaining only its verified Nalgonda hardware inventory: Scantech ST-13, Scantech ST-A18, and dedicated 80mm RJ45 LAN printer). Whenever any older file conflicts with `nagaraju_delivery_state_machines_v2_0.md` or this document, `v2.0` strictly wins.
* **Scope:** Direct delivery orders only. Petpooja POS continues separately for dine-in on the Counter Windows PC (ST-13) and is **not** integrated.

### 1.1 Locked Architecture Decision Records (`ADR-01`–`ADR-07`)

| ADR | Subsystem | Locked Production Decision | Monthly INR Delta (incl. 18% GST) | Architectural Rationale |
| :---: | ----- | ----- | ----- | ----- |
| **ADR-01** | **Frontend Framework & Hosting** | **Vite + React 19 TypeScript SPA** served as static assets by Caddy 2 on Lightsail behind Cloudflare Free CDN | `-₹2,053/mo` (`₹0` vs. Vercel Pro) | Cuts customer mobile JS payload in half (`<= 65 KB` gz on Jio 4G), eliminates SSR overhead, and enables single-origin cookies across iOS Safari & Instagram/WhatsApp WebViews. |
| **ADR-02** | **Caching Layer** | **Drop Redis 7** for Phase 1; use Fastify in-process `lru-cache` (32 MB cap) behind a `CacheStore` interface + PostgreSQL for durable state | `₹0` (`-160 MB` RAM) | Reclaims `160 MB` RAM on the 2 GB node, removes one container/failure surface, and enforces Invariant #11 (zero auth/OTP/heartbeat state in evicting caches). |
| **ADR-03** | **PostgreSQL 16 Hosting** | **AWS RDS PostgreSQL 16 (`db.t4g.micro`, Mumbai `ap-south-1a`)** via Lightsail VPC Peering, KMS encrypted, 7-day PITR | `~₹1,776/mo` (`~$17.30/mo` incl. 20 GB `gp3`) | Neon has no AWS Mumbai region (closest is Singapore `ap-southeast-1`, adding `~360–455 ms` RTT per multi-query CAS txn and costing `~₹2,258–₹2,566/mo` always-on with `pg-boss`). RDS Mumbai delivers `~1 ms` private RTT, zero cold starts, KMS encryption, and direct session support for `pg-boss`. |
| **ADR-04** | **Data Access & Migrations** | **Kysely + `pg` (`node-postgres`) + Zod** + hand-reviewed numbered `.sql` migrations (`dbmate` / custom runner) | `₹0` | 1:1 PostgreSQL 16 fidelity (`FOR UPDATE`, partial unique indexes, `BIGSERIAL`, `GENERATED ALWAYS AS`) with zero ORM auto-migration surprises. |
| **ADR-05** | **Lightsail 2 GB Process Topology** | **Single Fastify 5 Container** (REST API + Partitioned SSE Hub + Print WSS Hub + `pg-boss` Workers) with graceful `SIGTERM` drain | `₹0` (`-150 MB` RAM vs. split) | Single V8 heap (`--max-old-space-size=768`), `<1 ms` in-process post-commit SSE fan-out, and lossless 3s restarts via `Last-Event-ID` replay. |
| **ADR-06** | **ST-13 Go Print Agent Execution** | **Interactive Session 1 Scheduled Task (`ONLOGON`)** with 1-minute failure watchdog + Ed25519 signed auto-updater | `₹0` | Solves Windows Session 0 service isolation so native Win32 `WS_EX_TOPMOST` alert pills and WASAPI audio work reliably over maximized Petpooja. |
| **ADR-07** | **Domain & Ingress Topology** | **Unified Single-Origin** `order.nagarajurestaurant.in` (Cloudflare Free `Full (Strict)` → Caddy `/` + `/api/*`) + `media.nagarajurestaurant.in` (Cloudflare R2) | `₹0` | Zero CORS preflights on Jio 4G and bulletproof first-party `HttpOnly; Secure; SameSite=Lax` cookies (`ngr_cust_sess`, `ngr_order_sess`, `ngr_staff_at`). |

### 1.2 Reconciled Monthly Infrastructure & Operating Cost Model (Dec 2026)

*FX & Tax Basis:* `₹87/USD + 18% GST` (consistent with `nagaraju_delivery_state_machines_v2_0.md`). All live platform rates verified Dec 2026.

| Component | Service & Tier (Locked v2.0) | Monthly USD | Monthly INR (incl. 18% GST) | Key Platform Limits |
| ----- | ----- | :---: | :---: | ----- |
| **Stateful Compute & Edge Web** | AWS Lightsail Mumbai (`ap-south-1a`, 2 GB RAM, 2 vCPU, 60 GB SSD, 1.5 TB Mumbai transfer) | `$12.00` | `₹1,232` | Mumbai transfer is 1.5 TB (50% of US allowance; >100x peak need) |
| **Managed PostgreSQL 16** | AWS RDS `db.t4g.micro` Mumbai (`ap-south-1a`, 2 vCPU, 1 GiB RAM, 20 GB `gp3`, KMS, 7d PITR) | `~$17.30` | `₹1,776` | `$15/mo` On-Demand (`$11/mo` 1-yr Reserved) + `~$2.30/mo` `gp3`; `~100` usable conns |
| **CDN, WAF, TLS & Object Storage** | Cloudflare Free + Cloudflare R2 Free (`10 GB`, 1M writes, 10M reads, `$0` egress) | `$0.00` | `₹0` | Dish WebP images (`~20 MB`) + 30d encrypted DB dumps (`~2 GB`) |
| **Observability & Alerts** | Sentry Free + UptimeRobot / Better Stack Free + AWS CloudWatch Free Tier | `$0.00` | `₹0` | 1-min `/api/readyz` checks + RDS CPU/storage alarms |
| **Total Fixed Infrastructure** | **v2.0 Locked Baseline (Down 37.7% from `₹4,825/mo`)** | **`~$29.30`** | **`₹3,008 / mo`** | **Zero Vercel Pro, zero Neon Singapore RTT, zero Redis RAM tax** |

| Daily Volume (Orders/Mo) | Fixed Infra | Variable WA (Utility / Mktg WA #4) | Cashfree PG (Promo / Post-Promo T+1) | Total Monthly (Promo) | Total Monthly (Post-Promo) |
| ----- | :---: | :---: | :---: | :---: | :---: |
| **50 / day** (1,500) | `₹3,008` | `₹1,125` / `₹2,340` | `₹1,380` / `₹9,060` | **`₹5,513`** *(₹6,728 w/ Mktg)* | **`₹13,193`** *(₹14,408 w/ Mktg)* |
| **100 / day** (3,000) | `₹3,008` | `₹2,250` / `₹4,680` | `₹2,760` / `₹18,120` | **`₹8,018`** *(₹10,448 w/ Mktg)* | **`₹23,378`** *(₹25,808 w/ Mktg)* |
| **150 / day** (4,500) | `₹3,008` | `₹3,375` / `₹7,020` | `₹4,140` / `₹27,180` | **`₹10,523`** *(₹14,168 w/ Mktg)* | **`₹33,563`** *(₹37,208 w/ Mktg)* |

*(Variable WA & Cashfree PG rates mirror `v2.0.md §6.2`: Utility `₹0.1357/msg` incl. GST; WA #4 Marketing rate `[UNVERIFIED EXTERNAL DEPENDENCY: exact Oct 2026 Meta India INR Marketing rate CSV]`; Cashfree ₹350 AOV, 75% PG share, `0.351%` promo through Mar 31, 2027, `2.301%` gross post-promo; Instant UPI Refund fee `[UNVERIFIED EXTERNAL DEPENDENCY: exact per-refund Instant UPI fee in Cashfree Dashboard; default API speed is STANDARD at ₹0 extra]`.)*

---

## 2. End-to-End 5-Plane High-Level System Design (HLD)

### 2.1 Master 5-Plane Topology Diagram

```mermaid
flowchart TB
    subgraph Clients["Clients & Restaurant Edge (Nalgonda, Telangana)"]
        CUST["Customer Mobile Web\nQR -> / & /order/:id"]
        BOY["Delivery Boy PWA\n/delivery + Dexie.js Offline"]
        ADMIN["Admin PWA\n/admin"]
        subgraph LAN["Restaurant LAN (JioFiber + 4G Failover + 1kVA UPS)"]
            ST13["Counter ST-13 (Win10)\nEdge PWA /counter\n+ Go Agent (Session 1)\nWin32 Overlay + WASAPI"]
            PRN["Dedicated 80mm LAN Printer\nStatic DHCP 192.168.1.200:9100"]
            STA18["Kitchen ST-A18 (Android 11)\nZero-Touch Kiosk /kot\nPaperless + 5s Commit Bar"]
            ST13 -->|"Raw TCP :9100"| PRN
        end
    end

    subgraph Edge["Plane 5 & Ingress — Cloudflare Free"]
        CF["Cloudflare WAF / CDN / TLS\norder.nagarajurestaurant.in"]
        R2[("Cloudflare R2\nmedia.* WebP/AVIF\n+ Encrypted Backups")]
    end

    subgraph Lightsail["AWS Lightsail Mumbai (ap-south-1a, 2 GB RAM, 2 vCPU)"]
        CADDY["Caddy 2 (Origin CA TLS)\nStatic SPA /srv/web/current\n+ Reverse Proxy -> api:3000"]
        subgraph Fastify["Single Fastify 5 Container (--max-old-space-size=768)"]
            API["Plane 1: REST + CAS FSM Engine\nZod + Kysely + Argon2id Sem(2)\nIn-Process LRU (32 MB)"]
            RT["Plane 2: Real-Time Hub\nPartitioned SSE (Last-Event-ID)\n+ Print WSS Hub"]
            BOSS["Plane 3: pg-boss Workers\nWA Outbox | CF Recon | Refunds\nSLA Timers | Outbox Sweep"]
        end
        CADDY -->|"bvr_net api:3000"| API
        CADDY -->|"bvr_net api:3000"| RT
        API -->|"Post-Commit Emit"| RT
        BOSS -->|"Post-Commit Emit"| RT
    end

    subgraph Data["AWS Mumbai VPC Peering (ap-south-1a, ~1ms RTT)"]
        PG[("AWS RDS PostgreSQL 16\ndb.t4g.micro (1 GiB RAM)\n25 + 3 Tables | 7d PITR | KMS")]
    end

    subgraph External["External Gateways"]
        CFPG["Cashfree PG API (2026-01-01)\nCreate / Terminate / Refund\n+ HMAC Webhooks"]
        META["Meta WhatsApp Cloud API\n4-Touchpoint Utility + Auth\n+ 131042 Circuit Breaker"]
        SMS["Optional Transactional SMS\n(Only if 131042 + Enabled)"]
    end

    CUST & BOY & ADMIN & ST13 & STA18 -->|"HTTPS / HTTP2 SSE"| CF
    ST13 -->|"Outbound WSS + 20s PING"| CF
    CUST & ADMIN -->|"Dish Images"| R2
    CF -->|"Origin CA Full Strict"| CADDY
    API <-->|"Direct apiPool (12)"| PG
    BOSS <-->|"Direct bossPool (6)"| PG
    BOSS -->|"HTTPS 5s Timeout"| CFPG & META & SMS
    CFPG & META -->|"Inbound HMAC Webhooks"| CF
```

### 2.2 Plane-by-Plane Latency & Protocol Specifications

1. **Plane 1 — Control & Transaction Plane (Target p95 Mutation `~95–130 ms` on Nalgonda Jio 4G):**
   * Hop 1: Nalgonda client → Cloudflare Hyderabad PoP → Lightsail Mumbai Caddy → Fastify (`35–55 ms`).
   * Hop 2: Lock-first `idempotency_keys` check + rank-ordered `SELECT ... FOR UPDATE` + CAS `UPDATE` + `INSERT order_state_events` + atomic outbox inserts over Mumbai VPC Peering to RDS `ap-south-1a` (`6–10 ms` total for 5–6 statements at `~1 ms` RTT).
   * Hop 3: Post-commit in-process cache invalidation + Real-Time Hub emit (`<1 ms`) + HTTP response return (`35–55 ms`).
2. **Plane 2 — Real-Time Event Plane:**
   * Monotonic `order_state_events.event_seq` (`BIGSERIAL`) acts as the global SSE `id:`.
   * Partitioned SSE channels (`/counter`, `/kot`, `/delivery`, `/admin`) enforce strict role-scoped filtering, 20s `: heartbeat` frames, gapless `Last-Event-ID` replay, 64 KB slow-consumer backpressure kill, and proactive 12-minute JWT refresh.
   * Outbound ST-13 Print Agent WSS (`/api/wss/print-agent`) uses `20s` PING/PONG frames (well inside Cloudflare's 100s idle timeout) and `15s` `HEARTBEAT` frames reporting printer and WASAPI audio health.
3. **Plane 3 — Async Outbox & External Gateway Plane (`pg-boss`):**
   * Transactional outbox guarantees zero lost WhatsApp messages, print jobs, or refund obligations.
   * Five isolated `pg-boss` queues (`wa-dispatch`, `cf-recon`, `cf-refund`, `sla-timers`, `maintenance-sweep`) run on a dedicated direct `bossPool (max: 6)`, including a 30s Outbox Reconciliation Sweep catching any post-commit enqueue failures.
4. **Plane 4 — Restaurant LAN & Edge Hardware Plane:**
   * Counter ST-13 runs Edge PWA `/counter` alongside the Session 1 Go Print Agent (`~20 MB` RAM) driving a dedicated 80mm LAN printer (`192.168.1.200:9100`), non-focus-stealing Win32 overlays over Petpooja, and WASAPI audio chimes.
   * Kitchen ST-A18 (Android 11) runs paperless `/kot` in Zero-Touch Kiosk mode with WakeLock, silent audio keep-alive, 5-second local commit bar on `MARK_PACKED`, and flashing red `CANCELLED — STOP COOKING [ACK]` buzzer.
5. **Plane 5 — Media, Backup & Observability Plane:**
   * Admin browser resizes dish photos via `<canvas>` to WebP `600×400` (`<35 KB`) + `300×200` (`<15 KB`) before R2 upload (`media.nagarajurestaurant.in`).
   * RDS 7-day PITR + nightly `03:15 IST` `age`-encrypted `pg_dump` to private R2 bucket (30d retention).
   * Zero-bloat observability: Pino redacted JSON logs, Sentry Free, UptimeRobot 1-min `/api/readyz` checks, CloudWatch RDS alarms, and `/admin/health`.

---

## 3. Quantitative Capacity, 2 GB RAM, RDS Pool & Mobile/Accessibility Budgets

**Design Load (Peak Friday Dinner Rush):** 50 concurrent active orders, 600 browsing customers, 40 req/s peak bursts, 20 staff/kiosk SSE connections, 2 concurrent Argon2id logins, 10 Cashfree/Meta webhooks/sec.

### 3.1 AWS Lightsail 2 GB RAM Budget Table
Physical RAM: **2,048 MB** (+ `1,024 MB` emergency `/swapfile`, `vm.swappiness=10`).

| Component | Idle RAM | Peak Rush RAM | Docker `mem_limit` | Engineering Basis |
| ----- | :---: | :---: | :---: | ----- |
| Ubuntu 24.04 Kernel + `systemd` + `dockerd` | `240 MB` | `260 MB` | Host | Minimal headless install |
| **Caddy 2.8 Alpine** | `30 MB` | `45 MB` | `128 MB` | Go static binary, TLS + static SPA + proxy |
| **Fastify 5 + `pg-boss` + SSE + WSS** | `220 MB` | `580 MB` | `1,024 MB` | `--max-old-space-size=768`; 32 MB LRU; `2 × 19 MB` Argon2id (`38 MB` capped by `Semaphore(2)`); 20 SSE sockets (`<5 MB`) |
| **OS Page Cache + Safety Headroom** | `1,558 MB` | `1,163 MB` | — | Absorbs nightly `pg_dump` burst (`~90 MB`) with `>1 GB` free |
| **Total Resident Footprint** | **`490 MB`** | **`885 MB / 2,048 MB`** | — | **57% headroom at peak rush — zero OOM / zero swap thrash** |

### 3.2 AWS RDS `db.t4g.micro` Connection Pool Math
* **RDS Usable Ceiling:** `db.t4g.micro` (1 GiB RAM) provides `~112` `max_connections` (`~100` usable after RDS reserved slots).
* **PgBouncer Note:** Because `pg-boss` maintenance/supervision uses session-level advisory locks (which break under PgBouncer `pool_mode=transaction`), connecting directly to RDS from our single Fastify container is both simpler and 100% protocol-safe.

| Pool Name | `max` Conns | `idleTimeoutMillis` | `connectionTimeoutMillis` | Workload Basis |
| ----- | :---: | :---: | :---: | ----- |
| `apiPool` (Kysely / `pg`) | `12` | `30,000` | `3,000` | 40 req/s × 10 ms avg = 0.4 avg active conns; 12 absorbs 30× bursts |
| `bossPool` (`pg-boss`) | `6` | `30,000` | `5,000` | 5 queues (`teamSize` total 9, short claim-and-release txns) |
| `migrator` / `backup` (ephemeral) | `2` | — | `5,000` | CI pre-deploy migrations + `03:15 IST` `pg_dump` |
| **Total Allocated** | **`20 / 100`** | — | — | **80% headroom** (scales cleanly to 4 containers before RDS Proxy is needed) |

### 3.3 Nalgonda Jio 4G Network, Low-End Android & Accessibility Budgets
* **Customer QR Scan Critical Path (1.5 Mbps congested Jio 4G, 120 ms RTT — Target LCP `< 2.0s`):**
  * `index.html` (`<3 KB` gz) + Customer route JS/CSS chunk (**`<= 65 KB` gz**, CI-gated) + `GET /api/menu` & `/api/store/availability` (`<= 12 KB` gz, `<1 ms` LRU hit) + 4 visible WebP thumbnails (`60 KB` from Cloudflare Hyderabad R2 PoP) = **`~140 KB` total → `1.1–1.6s` LCP**.
* **₹8k Android Rider PWA (`/delivery`):** Isolated from Leaflet/Admin chunks; Dexie.js IndexedDB `< 2 MB`; CSS-only transitions keeping Chrome tab RAM `< 80 MB` to prevent MIUI/Realme background kills.
* **Kitchen & Outdoor Ergonomics:**
  * ST-A18 (`/kot`): `>= 64×64 px` touch targets (`16 px` spacing), `22 px` bold quantities, 5s local commit bar on `MARK_PACKED`.
  * Rider (`/delivery`): WCAG AAA (`>= 7:1`) sunlight contrast; color-blind-safe badges combining icons, patterns, and text (`✓ PREPAID — DO NOT COLLECT` solid green vs. `₹ COLLECT ₹640 (CASH / QR)` hatched amber).
  * Bilingual Readiness: All customer UI labels externalized in `apps/web/src/lib/i18n/{en,te}.json` for zero-refactor Telugu toggle.

---

## 4. Monorepo Architecture, Package Dependency DAG (`pnpm`) & Build Contracts

### 4.1 Repository Structure (`wtfear/BVR`)

```text
BVR/
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── package.json
├── docker-compose.yml              # Caddy 2 + single Fastify 5 on private bvr_net
├── infra/
│   ├── caddy/Caddyfile             # Origin CA TLS, single-origin proxy, immutable /assets/*
│   └── scripts/backup-pg-r2.sh     # 03:15 IST pipefail pg_dump -> age -> R2
├── packages/
│   ├── contracts/                  # Pure Zod schemas & TypeScript unions (0 runtime deps except zod)
│   │   └── src/{enums,errors,rest,sse,wss}.ts
│   ├── db/                         # Kysely + pg + numbered SQL migrations
│   │   ├── migrations/
│   │   │   ├── 0001_init_v2.sql    # Verbatim 25 tables from nagaraju_delivery_state_machines_v2_0.md
│   │   │   └── 0002_stage4b_deltas.sql # 6 additive Stage 4B/4D schema & grant deltas
│   │   └── src/{schema,pools,tx,migrate}.ts
│   └── fsm/                        # Pure domain state engine (ZERO Fastify/undici/pg-boss/lru imports)
│       └── src/
│           ├── gateway.ts          # CAS TransitionGateway + structural effect ports
│           ├── storeAvailability.ts# Pure IST midnight-crossing evaluator
│           ├── displayCode.ts      # Atomic NLG-YYMMDD-NNN generator
│           └── machines/{checkoutSession,paymentAttempt,orderFulfillment,deliveryAssignment,codSettlement,refundLedger,outbox,storeSchedule}.ts
└── apps/
    ├── api/                        # Single Fastify 5 process
    │   └── src/
    │       ├── server.ts           # Entrypoint + 12s SIGTERM drain orchestrator
    │       ├── app.ts              # Fastify factory (raw-body, cookie, rate-limit, Pino redact)
    │       ├── cache/store.ts      # CacheStore interface + 32 MB lru-cache impl
    │       ├── realtime/{sseHub,printWssHub}.ts
    │       ├── workers/{boss,waDispatch,cfRecon,cfRefund,slaTimers,maintenance}.ts
    │       ├── adapters/{cashfree,whatsapp,smsFallback}.ts
    │       ├── plugins/{auth,idempotency,csrf,errorHandler}.ts
    │       └── routes/{health,store,checkout,orders,assignments,refunds,admin,webhooks}.ts
    ├── web/                        # Vite + React 19 5-role PWA + KYC static pre-renderer
    └── print-agent/                # Go 1.23+ Session 1 Win10 agent + Win32 overlay + WASAPI
```

### 4.2 Strict Acyclic Import DAG (CI-Enforced via ESLint `no-restricted-imports`)

```text
packages/contracts  (imports: zod ONLY)
        ▲
packages/db         (imports: contracts, kysely, pg)
        ▲
packages/fsm        (imports: contracts, db, uuidv7, node:crypto — ZERO HTTP/queue/cache libs)
        ▲
apps/api            (imports: contracts, db, fsm, fastify, pg-boss, lru-cache, argon2, undici)
apps/web            (imports: contracts ONLY)
```

---

## 5. PostgreSQL 16 Runtime, Deadlock Proof, CAS Gateway & Schema Deltas

### 5.1 AWS Mumbai VPC & RDS `db.t4g.micro` Hardening
* **AZ Pinning & Peering:** Lightsail 2 GB and RDS `db.t4g.micro` both pinned to **`ap-south-1a`** connected via **Lightsail VPC Peering** (`~1 ms` RTT, `PubliclyAccessible = false`).
* **Security Group (`sg-nagaraju-rds-pg16`):** Inbound `TCP 5432` strictly from Lightsail VPC private CIDR (`172.26.0.0/16`); `rds.force_ssl = 1`.
* **Custom RDS Parameter Group (`nagaraju-pg16-params`):**
  * `timezone = 'UTC'` (explicit `Asia/Kolkata` conversion in `packages/fsm` and SQL).
  * `statement_timeout = 8000` (8s), `idle_in_transaction_session_timeout = 10000` (10s), `lock_timeout = 3000` (3s), `shared_preload_libraries = 'pg_stat_statements'`.
* **Least-Privilege Roles:** `app_migrator` (CI pre-deploy DDL only) vs. `app_runtime` (DML only, with `REVOKE UPDATE, DELETE ON order_state_events`).

### 5.2 Canonical 7-Rank Table Lock-Ordering Rule (Deadlock Proof)
Every transaction in `packages/fsm` MUST acquire row locks (`SELECT ... FOR UPDATE` / `UPDATE`) in strictly ascending rank order:

| Lock Rank | Table(s) | Contention Races Serialized |
| :---: | ----- | ----- |
| **1** | `checkout_sessions` | `PAYMENT_SUCCESS_WEBHOOK` vs. `SWITCH_TO_COD` vs. `SESSION_EXPIRED` |
| **2** | `orders` | `KOT_ACCEPT` vs. `COUNTER_CANCEL_OVERRIDE` vs. `ASSIGN_RIDER_DISPATCH` |
| **3** | `payment_attempts` | `PAYMENT_SUCCESS_WEBHOOK` vs. `SWITCH_QR_TO_CASH` vs. `ATTEMPT_EXPIRY_TIMER` |
| **4** | `delivery_assignments` | `SUBMIT_OTP_VALID` vs. `COUNTER_REASSIGN_RIDER` vs. `RIDER_REQUEST_FAILURE` |
| **5** | `cod_settlements` | `DOORSTEP_CF_CAPTURED` vs. `SWITCH_QR_TO_CASH` vs. `RESET_ON_E5_REASSIGN` |
| **6** | `refund_ledger` | `TRIGGER_CF_REFUND_API` vs. `REFUND_STATUS_WEBHOOK` |
| **7** | `customers` / `display_code_sequences` / `store_*` | `delivered_orders_count++`, `NLG-YYMMDD-NNN` counter, manual overrides |

Because all multi-table transactions follow a strictly increasing lock rank (`1→3→6` for checkout webhooks, `2→3→4→5` for doorstep QR/switchback/reassign), no cycle can form in the lock-wait graph — eliminating `40P01` circular deadlocks.

### 5.3 Acyclic CAS `TransitionGateway` Blueprint (`packages/fsm/src/gateway.ts`)

```ts
import type { Kysely, Transaction } from 'kysely';
import type { Database } from '@bvr/db';

// Structural ports keep packages/fsm 100% free of Fastify, pg-boss, and lru-cache imports
export interface RealtimePublisher {
  emitEvents(events: PostCommitEffects['events']): void;
  pushPrintJob(printJobId: string): void;
}
export interface CacheInvalidator { del(key: string): void; }
export interface JobEnqueuer {
  send(queue: string, data: Record<string, unknown>, opts?: { singletonKey?: string; startAfter?: number }): Promise<unknown>;
}

export interface PostCommitEffects {
  events: Array<{ eventSeq: string; aggregate: string; aggregateId: string; orderId: string | null; toStatus: string; payload: unknown }>;
  invalidateCacheKeys: string[];
  bossJobs: Array<{ queue: string; data: Record<string, unknown>; opts?: { singletonKey?: string; startAfter?: number } }>;
  printJobId?: string;
}

export async function runTransition<T>(
  db: Kysely<Database>,
  ports: { rt: RealtimePublisher; cache: CacheInvalidator; jobs: JobEnqueuer },
  fn: (trx: Transaction<Database>, effects: PostCommitEffects) => Promise<T>
): Promise<T> {
  const effects: PostCommitEffects = { events: [], invalidateCacheKeys: [], bossJobs: [] };

  const result = await db.transaction().execute((trx) => fn(trx, effects));

  // STRICTLY POST-COMMIT: rolled-back transactions never leak SSE, prints, or cache evictions
  for (const key of effects.invalidateCacheKeys) ports.cache.del(key);
  if (effects.events.length > 0) ports.rt.emitEvents(effects.events);
  if (effects.printJobId) ports.rt.pushPrintJob(effects.printJobId);
  for (const job of effects.bossJobs) {
    // Best-effort fast path; 30s Outbox Reconciliation Sweep guarantees durability if send fails
    await ports.jobs.send(job.queue, job.data, job.opts).catch(() => {});
  }
  return result;
}
```

### 5.4 Crash-Safe Lock-First Idempotency Protocol
* **Class A (Pure-DB Mutations):** `INSERT INTO idempotency_keys (key, actor_id, request_hash, status, response_code, response_json, expires_at) ... ON CONFLICT DO NOTHING` executes inside the same transaction as the CAS update. Matching hash replays stored response; mismatched hash returns `422`.
* **Class B (External Cashfree Mutations — `SELECT_PREPAID`, `RETRY_PREPAID`, `GENERATE_DOORSTEP_QR`, `SWITCH_QR_TO_CASH`, `TRIGGER_CF_REFUND_API`):**
  1. **Txn 1 (Pre-Call Lock & Intent Persistence):** Atomically acquire `idempotency_keys(status='IN_PROGRESS', locked_until=now()+30s)` (reclaiming stale leases where `locked_until < now()` and `request_hash` matches; active leases return `409 Retry-After: 1`) AND persist `payment_attempts(status='INITIATED', gateway_order_id)` **before** calling Cashfree.
  2. **External Call:** Call Cashfree with deterministic `gateway_order_id` or `x-idempotency-key: refund_id` (`5s` timeout).
  3. **Txn 2 (Finalize or Release):**
     * *On 2xx:* Transition `payment_attempts → PENDING` and update `idempotency_keys(status='COMPLETED', locked_until=NULL, response_code, response_json)`.
     * *On transient Cashfree 5xx/timeout:* Transition `payment_attempts → FAILED` and `DELETE FROM idempotency_keys WHERE key = $1 AND status = 'IN_PROGRESS'` so immediate customer retries never hit a 30s `409` lockout.

### 5.5 Additive Schema Migration (`packages/db/migrations/0002_stage4b_deltas.sql`)
Layered strictly on top of `0001_init_v2.sql` (verbatim 25 tables from `nagaraju_delivery_state_machines_v2_0.md`). Zero existing columns or constraints are modified or dropped.

```sql
-- 0002_stage4b_deltas.sql — Additive Stage 4B/4D Production Deltas on PostgreSQL 16
-- Depends strictly on 0001_init_v2.sql (all 25 canonical tables from v2.0.md).

-- 1. Crash-safe 30s lease reclamation for Class B external-API idempotency locks
ALTER TABLE idempotency_keys
  ADD COLUMN locked_until TIMESTAMPTZ;

-- 2. AES-256-GCM encrypted 4-digit PIN for cookie-authenticated GET /api/orders/:id/pin (Invariant #12)
ALTER TABLE delivery_assignments
  ADD COLUMN otp_ciphertext TEXT NOT NULL;

-- 3. Rotating 7-day Staff Refresh Tokens (15m JWT + offline rider token renewal)
CREATE TABLE staff_refresh_tokens (
  id             UUID PRIMARY KEY,
  staff_user_id  UUID NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  token_hash     TEXT UNIQUE NOT NULL,
  token_version  INTEGER NOT NULL,
  device_label   TEXT,
  expires_at     TIMESTAMPTZ NOT NULL,
  revoked_at     TIMESTAMPTZ,
  replaced_by_id UUID REFERENCES staff_refresh_tokens(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_staff_refresh_user ON staff_refresh_tokens (staff_user_id)
  WHERE revoked_at IS NULL;

-- 4. Durable Postgres-backed ST-13 Print Agent Tokens & Heartbeat (replaces Redis under ADR-02)
CREATE TABLE device_api_tokens (
  id             UUID PRIMARY KEY,
  device_name    TEXT NOT NULL,
  token_hash     TEXT UNIQUE NOT NULL,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at   TIMESTAMPTZ,
  printer_status TEXT CHECK (printer_status IN ('ONLINE','PAPER_OUT','COVER_OPEN','OFFLINE')),
  audio_muted    BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_device_tokens_active ON device_api_tokens (is_active)
  WHERE is_active = TRUE;

-- 5. Atomic gapless daily sequence for NLG-YYMMDD-NNN display codes (D-09)
CREATE TABLE display_code_sequences (
  date_ist DATE PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0)
);

-- 6. Engine-level append-only immutability on order_state_events (Invariant #1)
REVOKE UPDATE, DELETE ON order_state_events FROM app_runtime;
```

---

## 6. Real-Time Event Plane (Gapless SSE + Print WSS)

### 6.1 Gapless `Last-Event-ID` Reconnect Algorithm
To prevent lost events during the DB replay window:
1. **Subscribe First:** Register the new SSE client in `sseHub` with `state = 'BUFFERING'` and an in-memory `queue = []` capturing live post-commit emits.
2. **Replay from PostgreSQL:** Query `SELECT * FROM order_state_events WHERE event_seq > $lastId ORDER BY event_seq ASC LIMIT 201` (scoped by role). If `>200` rows, send `event: FULL_RESYNC\ndata: {}\n\n` and skip replay; otherwise stream rows in order tracking `maxSentSeq`.
3. **Drain & Deduplicate:** Drain `client.queue`, discarding any event with `event_seq <= maxSentSeq` and writing newer events.
4. **Stream Live:** Flip `state = 'STREAMING'`.

### 6.2 SSE Wire Protocol, Slow-Consumer Guard & 12s `SIGTERM` Drain
* **Frame Format:** `id: <event_seq>\nevent: ORDER_EVENT\ndata: <role-scoped JSON>\n\n` plus `: heartbeat <epoch>\n\n` every `20s`.
* **Role Scoping:** `DELIVERY_BOY` receives strictly events for `assignedRiderId === jwt.sub`; `KOT` receives zero customer PII/phone/address/UTR; public `?t=` tracker exposes zero PII and zero Delivery PIN.
* **Slow-Consumer Protection:** Before every `res.raw.write()`, if `res.raw.writableLength > 65536` (64 KB), immediately `res.raw.destroy()` and unregister so a dead 2G socket cannot bloat Node RSS.
* **Exact `SIGTERM` Drain (`<= 12s`):** `0.0s` flip `isShuttingDown = true` (`/api/readyz` → `503`) → `0.1s` close listener, flush `retry: 1500\nevent: SERVER_RESTART\ndata: {}\n\n` to SSE clients, send WS Close `1001` to ST-13 → `0.2s` `boss.stop({ graceful: true, timeout: 8000 })` → `<=10s` drain in-flight HTTP → `<=11s` close `apiPool`/`bossPool` → `process.exit(0)`.

### 6.3 Print Agent WSS Wire Protocol (`/api/wss/print-agent`)
Authenticated via `Authorization: Bearer <token>` (SHA-256 matched against active `device_api_tokens`, supporting 2 simultaneous tokens for zero-downtime rotation).

| Direction | `type` | Payload Contract | Behavior |
| ----- | ----- | ----- | ----- |
| **Agent → Server** | `HEARTBEAT` | `{"type":"HEARTBEAT","ts":1796826100,"agentVersion":"2.0.1","printerStatus":"ONLINE"\|"PAPER_OUT"\|"COVER_OPEN"\|"OFFLINE","audioMuted":false,"audioVolumePct":85}` | Sent every `15s`. Updates `device_api_tokens` + emits `PRINTER_HEALTH` SSE. Missed `>45s` triggers `counter_offline_alert` WA (E19). |
| **Server → Agent** | `PRINT_JOB` | `{"type":"PRINT_JOB","jobId":"019b...","orderId":"019b...","displayCode":"NLG-261209-042","jobType":"ORDER_BILL"\|"REPRINT","payloadEscposB64":"..."}` | On reconnect, drains `print_jobs WHERE status IN ('PENDING','CLAIMED') AND created_at > now() - interval '15 minutes'`; older rows flip to `STALE_SKIPPED` (E23). |
| **Agent → Server** | `PRINT_ACK` | `{"type":"PRINT_ACK","jobId":"019b...","printedAt":"..."}` | Marks `print_jobs.status = 'PRINTED'`. |
| **Agent → Server** | `PRINT_FAIL` | `{"type":"PRINT_FAIL","jobId":"019b...","errorCode":"TCP_REFUSED"\|"PAPER_OUT"\|"TIMEOUT","detail":"..."}` | Marks `print_jobs.status = 'FAILED'`; pushes red Counter badge (never blocks `DISPATCHED`). |
| **Server → Agent** | `OVERLAY_SYNC` | `{"type":"OVERLAY_SYNC","pendingCounterCount":2,"exceptionReviewCount":1,"kotEmergencyCount":0,"severity":"NORMAL"\|"AMBER"\|"RED","chime":true}` | Drives ST-13 Win32 always-on-top alert pill + WASAPI chime over Petpooja. |
| **Bi-directional** | `PING` / `PONG` | WebSocket control frame (`20s` interval, `10s` timeout) | Prevents Cloudflare 100s idle proxy disconnects. |

---

## 7. Async Outbox (`pg-boss`), Cashfree PG & Meta WhatsApp Adapters

### 7.1 `pg-boss` Queues (RDS CPU-Credit Safe)

| Queue | `teamSize` | Poll | Retry / Schedule | Singleton Key | Escalation |
| ----- | :---: | :---: | ----- | ----- | ----- |
| `wa-dispatch` | `3` | `2s` | 3 tries (`5s, 15s, 45s` via `next_retry_at`) | `outbox:{id}` | `FAILED_TERMINAL` + red Counter OTP alert |
| `cf-recon` | `2` | `5s` | `+2m, +5m, +12m, +21m` (checkout) / `+16m` (doorstep) | `recon:{attemptId}:{step}` | Final check before `ATTEMPT_EXPIRY_TIMER` |
| `cf-refund` | `2` | `5s` | 3 tries (`30s, 2m, 10m`); `409` = idempotent success | `refund:{refundId}` | `REFUND_FAILED` + Counter/Admin red alert |
| `sla-timers` | `1` | `15s` | Idempotent scan: `E1`, `E3`, expiries, override expiry, ST-13 HB (`>45s`), **+ 30s Outbox Reconciliation Sweep** re-enqueuing `notification_outbox(PENDING)` & `refund_ledger(REFUND_DUE)` older than `15s` | `sla:sweep` | Sentry alert; retries next tick |
| `maintenance-sweep` | `1` | `03:00 IST` | 2 tries (DPDP purge + `daily_order_stats` rollup) | `maint:{dateIst}` | Sentry alert |

### 7.2 Cashfree PG Adapter (`apps/api/src/adapters/cashfree.ts`)
* **HTTP Client:** `undici` `Agent` with `5s` connect/headers/body timeout. Headers: `x-api-version: ${process.env.CASHFREE_API_VERSION}` (verified latest **`2026-01-01`** per official Cashfree API Reference), `x-client-id`, `x-client-secret`.
* **Endpoints:** `POST /pg/orders` (`order_expiry_time`: `10m` checkout / `5m` doorstep), `PATCH /pg/orders/{id}` (`{"order_status":"TERMINATED"}`; if CF returns `PAID`, abort cash switch and process capture), `GET /pg/orders/{id}`, `POST /pg/orders/{id}/refunds` (`x-idempotency-key: refund_id`, `refund_speed: STANDARD` default).
* **Retry-Safe Webhook Pipeline (`/api/webhooks/cashfree`):**
  1. Verify `x-webhook-signature` via constant-time HMAC-SHA256 of `x-webhook-timestamp + rawBody`.
  2. If `|now - timestampMs| > 300_000` (5m), do **not** drop — call `GET /pg/orders/{gateway_order_id}` to confirm live state (Invariant #2).
  3. Execute `INSERT INTO webhook_events(provider, event_id, event_type) VALUES ('CASHFREE', $id, $type) ON CONFLICT DO NOTHING` **inside** the `TransitionGateway` commit transaction so transient errors roll back the dedup row and allow clean Cashfree retries.
  4. Verify `Math.round(webhookAmt * 100) === attempt.amount_paise` (Invariant #4).

### 7.3 Meta WhatsApp Cloud API Adapter & `131042` Circuit Breaker
* **Templates (`v2.0.md §6.1`):** `order_confirmed_prepaid`, `order_placed_cod`, `order_status_cancelled_refund`, `out_for_delivery_dispatch`, `order_delivered_feedback`, `delivery_boy_assigned`, `counter_offline_alert`, `returning_cod_otp`.
* **Webhook Verification:** `X-Hub-Signature-256` (`sha256=` + hex HMAC-SHA256 on raw body); `webhook_events` dedup inside commit txn; ignore out-of-order `sent` after `delivered`.
* **`131042` Circuit Breaker & Optional SMS Hook:** `>=2` `131042` failures within `5m` flips `store_settings['WA_BILLING_BLOCKED'] = true` + broadcasts red SSE banner + activates optional `SmsFallbackProvider.sendDeliveryPin(phoneE164, displayCode, pin)` strictly for `out_for_delivery_dispatch` when `sms_fallback_enabled` is true. Auto-clears on next `delivered` webhook.

---

## 8. Security, Single-Origin Ingress (`Caddyfile`), Auth & DPDP Compliance

### 8.1 Cloudflare Free → Caddy 2 → Fastify Trust Chain
* **Lightsail Firewall:** Restrict `TCP 80, 443` strictly to Cloudflare IPv4/IPv6 ranges (no direct origin IP bypass).
* **Cloudflare Rules (`order.nagarajurestaurant.in`):**
  * SSL/TLS: `Full (Strict)` with **15-year Cloudflare Origin CA cert** on Caddy (`/etc/caddy/certs/origin.pem`).
  * WAF Custom Skip Rule: Skip Bot Fight Mode / Managed Challenges on `URI Path in {"/api/webhooks/cashfree" "/api/webhooks/whatsapp"}`.
  * Cache Rules: Cache `/assets/*` (`1 year` edge TTL); Bypass Cache on `/api/*` and `/index.html`.

```caddyfile
{
    servers {
        trusted_proxies static <CLOUDFLARE_IPV4_AND_IPV6_CIDRS>
        client_ip_headers CF-Connecting-IP
    }
}

order.nagarajurestaurant.in {
    tls /etc/caddy/certs/origin.pem /etc/caddy/certs/origin.key
    encode zstd gzip

    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options "nosniff"
        X-Frame-Options "DENY"
        Referrer-Policy "strict-origin-when-cross-origin"
        Content-Security-Policy "default-src 'self'; script-src 'self' https://sdk.cashfree.com; connect-src 'self' https://api.cashfree.com https://sandbox.cashfree.com; img-src 'self' https://media.nagarajurestaurant.in https://*.tile.openstreetmap.org data: blob:; media-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src https://sdk.cashfree.com https://payments.cashfree.com;"
    }

    # SSE: zero response buffering over private Docker bridge (bvr_net)
    handle /api/sse/* {
        reverse_proxy api:3000 {
            flush_interval -1
            header_up X-Real-IP {http.request.header.CF-Connecting-IP}
        }
    }

    # REST API, Health (/api/healthz, /api/readyz), Webhooks & Print WSS
    handle /api/* {
        reverse_proxy api:3000 {
            header_up X-Real-IP {http.request.header.CF-Connecting-IP}
        }
    }

    # Static Vite SPA + Pre-rendered Cashfree KYC HTML (symlinked atomic releases)
    handle {
        root * /srv/web/current
        header Cache-Control "no-cache, no-store, must-revalidate"
        @assets path /assets/*
        header @assets Cache-Control "public, max-age=31536000, immutable"
        try_files {path} {path}/index.html /index.html
        file_server
    }
}
```

### 8.2 Auth, Refresh, CSRF, IDOR & DPDP Redaction
* **Staff Auth:** Argon2id (`m=19456 KiB, t=2, p=1`) behind `Semaphore(2)`. Issues 15m Access JWT (`ngr_staff_at`, `HttpOnly; Secure; SameSite=Lax; Path=/api`) + 7d rotating Refresh Token (`ngr_staff_rt`, `HttpOnly; Secure; SameSite=Strict; Path=/api/auth/staff/refresh`, SHA-256 hashed in `staff_refresh_tokens`). Staff deactivation increments `staff_users.token_version` and revokes refresh tokens immediately; reuse of a rotated token revokes the entire token family.
* **Customer Auth & CSRF:** `ngr_cust_sess` (90d) and `ngr_order_sess` (24h) set as `HttpOnly; Secure; SameSite=Lax; Path=/api`. All non-webhook state-changing routes enforce `Origin === 'https://order.nagarajurestaurant.in'` AND `Content-Type: application/json` — except `POST /api/admin/menu/:id/image` (`multipart/form-data`), which exempts the JSON content-type check while strictly enforcing `Origin` + Admin JWT.
* **IDOR-Safe PIN Recovery:** `GET /api/orders/:id/pin` rejects `?t=`, verifies `ngr_order_sess` (`checkout_session_id` match) OR `ngr_cust_sess` (`orders.customer_phone_e164 === session.phone_e164`), decrypts `delivery_assignments.otp_ciphertext` (AES-256-GCM via `OTP_ENC_KEY`), and returns `200 { delivery_pin }` or `403`.
* **Pino Redaction:** Redacts `req.headers.authorization`, `req.headers.cookie`, `res.headers["set-cookie"]`, `*.pin`, `*.delivery_pin`, `*.otp`, `*.otp_ciphertext`, `*.token_hash`, `*.password`, `*.utr`, `*.customer_phone_e164`, `*.phone_e164`, `*.recipient_phone`, `*.delivery_address_json`.
* **Nightly Retention (`03:00 IST`):** Purges expired `idempotency_keys`, `cod_verification_otps` (`>1d`), `order_view_sessions` (`>1d`), `staff_refresh_tokens` (`>7d`), and `webhook_events` (`>30d`), and rolls up `daily_order_stats`.

---

## 9. Frontend 5-Role PWAs, ST-13 Go Print Agent, ST-A18 Kiosk & LAN Hardening

### 9.1 5-Role Frontend PWA (`apps/web` — Vite + React 19 + TS)
* **Route-Split Chunks & KYC Pre-Renderer:** `React.lazy` splits `/`, `/order/:id`, `/counter`, `/kot`, `/delivery`, and `/admin`. Customer chunk is CI-gated to **`<= 65 KB` gzipped** (Leaflet/Geoman isolated to `/admin`; Dexie.js isolated to `/delivery`). Post-build `scripts/prerender-kyc.mjs` writes static HTML to `dist/{about,contact,privacy-policy,terms,refund-policy}/index.html` and `dist/index.html` so non-JS Cashfree/Meta KYC bots pass 100%.
* **Minimal PWA Service Worker Safety:** Strictly locked to **Network-First** for HTML navigation (`index.html`) and **zero caching** of `/api/*` or `/order/*` dynamic responses (preventing stale order/payment status or leaked PINs).
* **StrictMode-Safe Managed SSE Client (`apps/web/src/lib/sseClient.ts`):**

```ts
export class ManagedSseClient {
  private abortCtrl: AbortController | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private staleTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  connect(channel: 'counter' | 'kot' | 'delivery' | 'admin', onEvent: (e: SseEnvelope) => void) {
    this.stopped = false;
    this.abortCtrl = new AbortController();
    // Proactive 12-minute refresh prevents 15m ngr_staff_at expiry from killing long-lived SSE
    this.refreshTimer = setInterval(() => { void singleFlightRefresh(); }, 12 * 60_000);
    this.staleTimer = setInterval(() => this.checkStale(channel), 5_000);
    void this.loop(channel, onEvent); // Intercepts HTTP 401 -> singleFlightRefresh() -> retries with Last-Event-ID
  }

  disconnect() {
    this.stopped = true;
    this.abortCtrl?.abort();
    if (this.refreshTimer) { clearInterval(this.refreshTimer); this.refreshTimer = null; }
    if (this.staleTimer) { clearInterval(this.staleTimer); this.staleTimer = null; }
  }
}
```

* **Role UX Contracts:**
  * **Customer (`/` & `/order/:id`):** Read-only closed-store banner (`Next Shift: HH:MM IST`), first-time Prepaid-only vs. returning COD (`ngr_cust_sess` or `returning_cod_otp`), Cashfree JS Checkout + `/order/return?sid=...` active poll, Prepaid→COD switch on failure, and separate public status vs. cookie-gated PIN card.
  * **Counter ST-13 (`/counter`, 1366×768):** Pinned alerts (`EXCEPTION_REVIEW`, `KOT_REJECT_REQUESTED`, `KOT_EMERGENCY_FLAGGED`, `WA_BILLING_BLOCKED`, `PRINTER_HEALTH`), mandatory custody gate checkbox on `E5` reassign, 1-click Cashfree Refund trigger, and End-of-Shift Rider Settlement Card separating Cash Expected vs. Doorstep Cashfree QR Confirmed.
  * **Kitchen ST-A18 (`/kot`, 18.5"):** `>=64×64px` targets, 5s local commit bar on `MARK_PACKED`, pinned flashing red `CANCELLED — STOP COOKING [ACK]` + WebAudio buzzer, non-terminal `Flag Kitchen Problem`, and 1-tap Item On/Off toggle.
  * **Delivery Boy (`/delivery`):** Color-blind-safe Prepaid vs. COD cards (`display_code` + `area_tag`), linear doorstep wizard (`AWAITING_COD_SETTLEMENT` [Fixed Cash OR Cashfree Dynamic QR + manual `Check Payment Status` + `Switch to Cash`] → `AWAITING_OTP` [5-try `OTP_LOCKED`]), and **Dexie.js IndexedDB offline queue** (`pendingMutations`: `idempotencyKey`, `endpoint`, `bodyJson`) that calls `singleFlightRefresh()` before FIFO flush on 4G restore and handles `409 ASSIGNMENT_REVOKED` with 1-tap `Report Cash Taken`.
  * **Admin (`/admin`):** 7-day recurring split-shift + midnight-crossing Store Hours editor, Holiday/Date overrides, mandatory auto-expiring `FORCE_CLOSED`/`FORCE_OPEN` presets (`<=12h`), Menu CRUD + browser `<canvas>` WebP resize before R2 upload, Leaflet-Geoman Delivery Zones, Staff management, and Reconciled Financial Ledger.

### 9.2 ST-13 Go Print Agent & Win32 Overlay LLD (`apps/print-agent`)
* **Module Tree:** `cmd/agent/main.go`, `internal/{config,wss,printer/tcp9100,printer/dedup,win32/overlay,wasapi/audio,loopback/server,updater/updater}.go`.
* **Session 1 Commissioning Script (PowerShell Admin):**

```powershell
$dir = "C:\ProgramData\NagarajuPrintAgent"
New-Item -ItemType Directory -Force -Path $dir
Add-MpPreference -ExclusionPath $dir
Set-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings" -Name "ActiveHoursStart" -Value 10
Set-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings" -Name "ActiveHoursEnd" -Value 1
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0

$action   = New-ScheduledTaskAction -Execute "$dir\nagaraju-print-agent.exe"
$trigger  = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
            -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName "NagarajuPrintAgent" -Action $action -Trigger $trigger `
            -Settings $settings -User "$env:USERNAME" -RunLevel Highest -Force
```

* **80mm Receipt, Health & Dedup:** 48-column ESC/POS slip (`DIRECT DELIVERY BILL`, `NLG-YYMMDD-NNN`, bold `area_tag`, inverted `PREPAID UPI — DO NOT COLLECT` or `COD — COLLECT Rs. XXX`, frozen items, `GS V 66 0` partial cut). `4s` `TCP :9100` write timeout; `10s` `DLE EOT` health poll (`ONLINE`/`PAPER_OUT`/`COVER_OPEN`/`OFFLINE`); persistent `fsync`ed `printed_job_ids.json` ring buffer (last 500 IDs) prevents duplicate prints across reconnects.
* **Win32 Overlay & WASAPI:** Borderless top-right pill (`WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`) floats over maximized Petpooja without stealing focus; WASAPI polls mute/volume every `15s` and plays embedded WAV chimes.
* **Loopback UI (`http://127.0.0.1:9191`) & Signed Auto-Updater:** Provides token rotation, printer IP override + 1-click `:9100` LAN scanner, and `Test Print`. At startup and `03:30 IST`, verifies **Ed25519 signature + SHA-256** of `latest.json` from R2, runs `agent.new.exe --self-check`, atomically swaps `agent.exe → agent.old.exe` / `agent.new.exe → agent.exe`, and exits with **non-zero code `42` (`os.Exit(42)`)** so Windows Task Scheduler's failure-restart policy reliably relaunches the updated binary (deleting `agent.old.exe` only after a healthy 15-second boot).

### 9.3 ST-A18 Android 11 Kiosk & Restaurant LAN/UPS Hardening
* **ST-A18 Hardening:** Update Android System WebView to `>= v120`; configure Fully Kiosk Browser (or Chrome TWA Lock Task Mode) to auto-launch `https://order.nagarajurestaurant.in/kot` with 5-tap + Admin PIN escape; run ADB Doze whitelist (`adb shell dumpsys deviceidle whitelist +de.ozerov.fully`, `stay_on_while_plugged_in 7`); `/kot` holds `navigator.wakeLock`, plays `1s` silent audio every `45s`, and auto-reloads if frozen `>60s`.
* **LAN & UPS:** JioFiber + 4G USB/hotspot dual-WAN failover router (`10–30s` switchover), static DHCP MAC lease `192.168.1.200` for the 80mm LAN printer, and 1kVA APC UPS powering Router + ONT + 80mm Printer + ST-13 + ST-A18.

---

## 10. CI/CD, Backup/DR, Observability, Failure Matrix & Commissioning Gate

### 10.1 Production `docker-compose.yml` (Zero Circular Dependencies, Symlink Atomic Web)

```yaml
services:
  caddy:
    image: caddy:2.8-alpine
    restart: always
    ports:
      - "80:80"
      - "443:443"
    mem_limit: 128m
    networks:
      - bvr_net
    volumes:
      - ./infra/caddy/Caddyfile:/etc/caddy/Caddyfile:ro
      - /etc/caddy/certs:/etc/caddy/certs:ro
      - ./web-releases:/srv/web:ro
      - caddy_data:/data
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"

  api:
    image: ghcr.io/wtfear/bvr-api:${IMAGE_TAG}
    restart: always
    ports:
      - "127.0.0.1:3000:3000"
    mem_limit: 1024m
    stop_grace_period: 15s
    networks:
      - bvr_net
    env_file:
      - .env.production
    environment:
      NODE_ENV: production
      NODE_OPTIONS: "--max-old-space-size=768"
      CASHFREE_API_VERSION: "2026-01-01"
    logging:
      driver: json-file
      options:
        max-size: "20m"
        max-file: "5"
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:3000/api/healthz"]
      interval: 15s
      timeout: 3s
      retries: 3

networks:
  bvr_net:
    driver: bridge

volumes:
  caddy_data:
```

### 10.2 GitHub Actions Pipelines & Atomic Deploy
* **`ci.yml` (PR/Push):** Typecheck, ESLint DAG rule, `postgres:16-alpine` migration (`0001` + `0002`) + full `vitest` FSM/invariant/HMAC suite, Vite build + `prerender-kyc.mjs` + `<=65 KB` gz budget gate, and Go Win64 build/test.
* **`deploy-prod.yml` (Merge to `main`):**
  1. Push `ghcr.io/wtfear/bvr-api:<sha>` and upload `web-<sha>.tar.gz` to Lightsail.
  2. Run `pnpm --filter @bvr/db migrate` via `app_migrator` (aborts deploy cleanly on failure).
  3. Extract frontend into `./web-releases/releases/<sha>` and flip relative symlink atomically: `ln -sfn releases/<sha> ./web-releases/current` (zero stale Docker bind-mount inodes).
  4. Run `IMAGE_TAG=<sha> docker compose up -d --no-deps api`.
  5. Poll `http://127.0.0.1:3000/api/readyz` for up to `30s`; on non-200, **auto-rollback** both `IMAGE_TAG=$PREV_TAG` and `ln -sfn releases/$PREV_SHA ./web-releases/current`.
* **`release-print-agent.yml` (Tag `agent-v*`):** Cross-compiles `nagaraju-print-agent.exe`, signs SHA-256 with `AGENT_ED25519_PRIVATE_KEY`, and uploads `.exe` + `latest.json` to Cloudflare R2.

### 10.3 Hardened Backup, DR & Monthly Restore Verification (`infra/scripts/backup-pg-r2.sh`)

```bash
#!/usr/bin/env bash
set -euo pipefail

# Executed at 03:15 IST via systemd timer using postgresql-client-16 (or postgres:16-alpine)
TMP_DUMP="/tmp/bvr-$(date +%F).dump.age"
trap 'rm -f "$TMP_DUMP"' EXIT

docker run --rm --network host -e PGPASSWORD="$PG_BACKUP_PASSWORD" postgres:16-alpine \
  pg_dump -h "$PG_HOST" -U "$PG_BACKUP_USER" -d "$PG_DB" --format=custom --no-owner \
  | age -r "$BACKUP_AGE_PUBKEY" > "$TMP_DUMP"

test -s "$TMP_DUMP"
aws s3 cp "$TMP_DUMP" "s3://nagaraju-backups/pg/bvr-$(date +%F).dump.age" --endpoint-url "$R2_ENDPOINT"
```

* **RPO/RTO:** RDS 7-day PITR (`<=5m` RPO, `<=15m` RTO) + 30-day off-account encrypted R2 backups.
* **Monthly Restore Verification SQL (Zero Cross-Join):**
  ```sql
  SELECT (SELECT count(*) FROM orders) AS orders, (SELECT count(*) FROM order_state_events) AS events;
  ```
* **Observability:** Unified `/api/healthz` (event-loop liveness) and `/api/readyz` (`!isShuttingDown` + `SELECT 1` + `pg-boss` active), UptimeRobot 1-min external monitor on `https://order.nagarajurestaurant.in/api/readyz`, CloudWatch RDS `CPUCreditBalance < 20` & `FreeStorageSpace < 4 GB` alarms, Sentry Free, and `/admin/health`.

### 10.4 12-Scenario Adversarial Infrastructure Failure Matrix

| # | Failure Mode | Detection | Invariant-Safe Degraded Behavior | Recovery & SLA |
| :---: | ----- | ----- | ----- | ----- |
| **1** | Lightsail container crash / deploy restart | Docker `restart: always` + 1-min `/api/readyz` | `12s` `SIGTERM` drain; all orders & `pg-boss` rows safe in RDS | `~3s` restart; jittered `Last-Event-ID` replay; `<15m` bills drain |
| **2** | RDS PG unreachable / pool exhaustion | `/api/readyz` `503` + `3s` `connectionTimeout` | Stale LRU menu read-only; mutations fail-closed `503` | RDS auto-recovery `60–120s`; `8s` `statement_timeout` prevents leaks |
| **3** | JioFiber cut → 4G failover | WSS/SSE drop; `device_api_tokens.last_seen_at > 45s` | `counter_offline_alert` WA with `/counter` deep link (E19) | Dual-WAN failover `10–30s`; auto-reconnect + replay |
| **4** | Power cut / UPS depletion / DHCP drift | ST-13 WSS drop | 1kVA UPS holds `20–30m`; static DHCP `192.168.1.200` + loopback `:9100` scanner | Cold-boot `<45s`; bills `>15m` marked `STALE_SKIPPED` (E23) |
| **5** | 80mm printer paper-out / cover-open / jam | `10s` `DLE EOT` poll / `PRINT_FAIL` | `DISPATCHED` + WA #3 still succeed (Invariant #12); red Counter badge | Reload roll → 1-tap `Reprint` (`<30s`) |
| **6** | Defender quarantine / Win10 reboot on ST-13 | `last_seen_at > 45s` → red banner + WA | `/counter` PWA remains 100% usable in Edge | Defender exclusion + Task Scheduler `1m` restart + Active Hours |
| **7** | Petpooja focus-steal / Windows audio muted | Session 1 WASAPI `audioMuted` poll | `WS_EX_TOPMOST \| WS_EX_NOACTIVATE` pill floats cleanly; visual flash | Immediate (`<1s`); `E1` 5m Prepaid escalates to Admin WA |
| **8** | ST-A18 Android 11 sleep / WebView freeze | Heartbeat gap `>25s` / `60s` JS watchdog | ADB Doze whitelist + WakeLock + `45s` silent audio | Auto-reconnect `<3s` or watchdog reload at `60s` |
| **9** | Delivery Boy zero-4G basement + stale JWT | `navigator.onLine == false` or SSE `>10s` | Dexie.js queues Cash/OTP with stable `Idempotency-Key`; `409 ASSIGNMENT_REVOKED` exposes `Report Cash Taken` | Auto-refresh JWT + FIFO flush `<2s` on 4G restore |
| **10** | Cashfree 5xx / timeout on checkout or QR | `5s` `undici` timeout | `payment_attempts → FAILED`, `IN_PROGRESS` key deleted immediately; zero 30s lockout | Instant retry or COD switch; `cf-recon` catches delayed webhooks |
| **11** | Meta WhatsApp `131042` outage mid-rush | `>=2` `131042` webhooks in `5m` | Flips `WA_BILLING_BLOCKED`, red banner, optional SMS fallback, cookie PIN + voice override | Zero order blockage; auto-clears on next `delivered` webhook |
| **12** | Bad deploy / failed SQL migration | CI pre-deploy migration check + `/api/readyz` poll | Expand-and-contract SQL; failed migration aborts before swap | `<30s` auto-rollback of `IMAGE_TAG` + `web-releases/current` symlink |

### 10.5 12 Frozen Invariants Proof Matrix

| # | Frozen Invariant (`v2.0.md`) | Enforcing Mechanism in `nagaraju_system_architecture_v2_0.md` | Status |
| :---: | ----- | ----- | :---: |
| **1** | Single CAS Transition Gateway | `packages/fsm/gateway.ts` CAS `UPDATE` + `REVOKE UPDATE, DELETE ON order_state_events FROM app_runtime` | **PASS** |
| **2** | Lock-First Idempotency & Retry-Safe Webhooks | Class A/B `idempotency_keys` (`locked_until` + release on 5xx) + in-txn `webhook_events` dedup + `>5m` live CF `GET` | **PASS** |
| **3** | One Session, At Most One Order | `orders.checkout_session_id UNIQUE` + `uq_one_captured_checkout` + Rank-1 `checkout_sessions` lock | **PASS** |
| **4** | Immutable Integer-Paise Snapshots | Server-side `INTEGER` paise + `Math.round(webhookAmt*100) === attempt.amount_paise` | **PASS** |
| **5** | Cashfree TTL Supersedes Internal Expiry | `10m`/`5m` CF expiry, `22m`/`17m` internal expiry, `cf-recon` at `+2/5/12/21m` | **PASS** |
| **6** | No Unverified COD Unlock | `delivered_orders_count >= 1` + `ngr_cust_sess` or `cod_verification_otps` (`<5/hr`, 3 tries, 5m TTL) | **PASS** |
| **7** | Pay-First, OTP-Second & Single-Rail COD | Rank `2→3→4→5` locks; `SWITCH_QR_TO_CASH` terminates CF QR first; fixed `expected_paise` | **PASS** |
| **8** | Counter Is Sole Cancellation & Failure Authority | Role guard in `TransitionGateway`; zero Kitchen terminal cancel events; KDS `kds_cancel_acked_at` | **PASS** |
| **9** | Fault-Gated Zero-Silent Refunds | Atomic `refund_ledger(REFUND_DUE)` + `cf-refund` worker + 30s Outbox Reconciliation Sweep | **PASS** |
| **10** | Deterministic IST Store Availability | Pure `evaluateStoreAvailability()` in `packages/fsm`; UTC DB + explicit `Asia/Kolkata` | **PASS** |
| **11** | Non-Evicting Security & 2 GB Runtime Headroom | Redis dropped (ADR-02); 32 MB LRU disposable only; `Semaphore(2)` Argon2id; PG-backed tokens/HB | **PASS** |
| **12** | Non-Blocking Outbox & IDOR-Safe Cookie PIN Recovery | Post-commit outbox/WSS; zero PIN on `?t=`; cookie ownership check + AES-256-GCM `otp_ciphertext` | **PASS** |

### 10.6 15-Point Day-0 Nalgonda On-Site Commissioning & Go-Live Gate

| Category | # | Binary Pass / Fail Verification Gate |
| ----- | :---: | ----- |
| **External Accounts & KYC** | **1** | Cashfree KYC approved; `curl -s https://order.nagarajurestaurant.in/refund-policy` returns full static HTML without JS. |
| | **2** | Cashfree Dashboard Transaction TTL locked to `10 minutes` (D-07); production webhooks verified at `/api/webhooks/cashfree`. |
| | **3** | Meta WABA Business Verified; all 8 templates APPROVED (WA #4 category confirmed); `>= ₹2,000` prepaid balance loaded. |
| **Cloud & Security** | **4** | RDS PG 16 in `ap-south-1a` `PubliclyAccessible = false`; Lightsail ↔ RDS `<2 ms`; `REVOKE UPDATE, DELETE` on `order_state_events` verified. |
| | **5** | Cloudflare `Full (Strict)` Origin CA active; Lightsail blocks direct IP `:80/:443`; WAF Skip Rule passes live Cashfree & Meta webhooks. |
| | **6** | `03:15 IST` `backup-pg-r2.sh` run manually and test-restored cleanly using the non-cross-join count query. |
| **Live Hardware & Chaos Drills** | **7** | **₹1 Prepaid + Refund Drill:** Real ₹1 UPI order → WA #1a → Counter reject → 1-click Cashfree Refund → `REFUND_CONFIRMED` + RRN + WA #2. |
| | **8** | **₹1 Doorstep QR + Switchback Drill:** Returning COD order → Doorstep QR → `Switch to Cash` → CF terminate + OTP unlock + `cash_handover_ledger`. |
| | **9** | **COD Gate & PIN IDOR Drill:** First-time phone Prepaid-only; returning phone unlocks COD via `returning_cod_otp`; `?t=` hides PIN; `/pin` returns `403` in Incognito. |
| | **10** | **ST-13 Petpooja Focus & Audio Drill:** Maximized Petpooja → new order fires `WS_EX_TOPMOST \| WS_EX_NOACTIVATE` pill + WASAPI chime without stealing focus; mute detected. |
| | **11** | **Printer Cover-Open & Reprint Drill:** Open 80mm cover → dispatch succeeds + WA #3 + `COVER_OPEN` badge → close cover → 1-tap `Reprint` prints clean 48-col slip. |
| | **12** | **ST-A18 Wi-Fi Drop & Cancel Drill:** Disconnect ST-A18 15s during `COUNTER_CANCEL_OVERRIDE` → reconnect → `Last-Event-ID` replays flashing red `[ACK]` + buzzer; 5s `MARK_PACKED` bar verified. |
| | **13** | **JioFiber Cut → 4G Failover Drill:** Unplug JioFiber → `counter_offline_alert` WA fires at `45s` if offline; ST-13 WSS + ST-A18 SSE recover on 4G. |
| | **14** | **Power-Cut Cold-Boot Drill:** Cut & restore power → ST-A18 boots `/kot` & ST-13 launches Task Scheduler Go Agent + `/counter` in `<45s`. |
| | **15** | **Store Hours Midnight-Crossing Drill:** Test split shift + 2-minute `FORCE_CLOSED` override → read-only menu banner, blocked checkout, auto-return to `OPEN` at `expires_at`. |
