# Nagaraju Restaurant Direct-Delivery System (`wtfear/BVR`) — Master Pre-Code Documentation Index (`v2.1.0`)

## 1. Authority Hierarchy, Operating Mode & Conflict Resolution Precedence

This directory contains the **complete, compiler-verified, pre-code canonical specification suite** (**10** documents total: `2` supreme canonical `v2.1.0` specs + `7` domain specifications + this Master Index) for the Nagaraju Restaurant Direct-Delivery System in Nalgonda, Telangana (`Asia/Kolkata`, IST).

* **Day-0 Live Kitchen Mode (`PRINTER_KOT`):** Active on Day-0 using **2 dedicated 80mm RJ45 Ethernet LAN (`:9100`) printers** (`COUNTER_BILL` `192.168.1.200` + `KITCHEN_KOT` `192.168.1.201` with `ESC B` buzzer & 600VA Kitchen UPS), driven via direct raw `TCP :9100` by the Counter ST-13 Go Print Agent — completely bypassing Windows Print Spooler so Petpooja POS's 2 printers on ST-13 never interfere.
* **Phase-2 KDS Mode (`KDS`):** Scantech ST-A18 Android 11 `/kot` KDS is **built in Slice 3** and activates anytime via Admin `store_settings['kitchen_mode'] = 'KDS'` with zero code or schema changes (in-flight orders honor their frozen `orders.kitchen_mode_snapshot`).
* **Database Migrations (4 Layered PG16 Files):** `0001_init_v2.sql` (25 tables, frozen untouched) → `0002_stage4b_deltas.sql` (+3 tables, frozen untouched) → `0003_prd_deltas.sql` (+2 tables = 30 tables total, frozen untouched) → `0004_dual_printer_kot_mode.sql` (dual-printer + `kitchen_mode_snapshot` deltas, 30 indexes total).

**Strict Conflict Precedence Rule:**

1. **`docs/canonical/*_v2_1_0.md`** (Frozen Supreme Authority) — governs all 8 orthogonal sub-machines, 12 Frozen Invariants, 11 Founder Decisions (`D-01`–`D-11`), 7 ADRs (`ADR-01`–`ADR-07`), 19 Red-Team controls (`RT-01`–`RT-19`), `E1`–`E26`, `AT-01`–`AT-14`, and migrations `0001`, `0002`, and `0004`.
2. **`docs/01_PRD.md` through `docs/07_LAUNCH_OPS_LEGAL_SOPS.md`** (Strictly Additive Pre-Code Specs) — lock all Domain 1–7 requirements, `0003_prd_deltas.sql`, Founder Decisions `Q1`–`Q7` + `1A`/`2B`/`3A`/`4A`, UI/UX, REST/SSE/WSS contracts, DevEx, SecOps, Legal Copy, and Laminated Staff SOPs.
3. **`archive/`** — Historical/superseded specs (`v0.5`, `v0.6`, `v1.0`, `v2.0`, `v2.0.2`). Never read `archive/` as an implementation source.

## 2. Master Canonical Document Index (All 10 Files — `v2.1.0`)

| # | Canonical Repo Path | Authority Scope | Size (Lines / Bytes) | SHA-256 (Prefix) |
| :---: | :--- | :--- | :---: | :---: |
| **C1** | `docs/canonical/nagaraju_delivery_state_machines_v2_1_0.md` | **Supreme FSM Authority:** 8 sub-machines (dual-mode `PRINTER_KOT`/`KDS`), 12 Invariants, `D-01`–`D-11`, `E1`–`E26`, WA templates, `0001_init_v2.sql` (25 tables) | `1,039` / `112,671 B` | `be1852ce673ab577` |
| **C2** | `docs/canonical/nagaraju_system_architecture_v2_1_0.md` | **Supreme Architecture Authority:** `ADR-01`–`ADR-07`, 5-Plane HLD (4-printer ST-13 LAN), 2 GB RAM & RDS math, 7-Rank deadlock proof, `0002_stage4b_deltas.sql` (+3 tables), `0004_dual_printer_kot_mode.sql`, `RT-01`–`RT-19`, `AT-01`–`AT-14`, 16+3 Commissioning Gates | `959` / `83,206 B` | `e6f2acab3c691fb8` |
| **1** | `docs/01_PRD.md` | **Domain 1 PRD:** GST/Fee/MOV integer-paise engine (`Q1`/`Q2`), `menu_item_variants` + `menu_import_template.json` (`Q3`), Nalgonda Address, WA #4 Rating (`Q4`), COD caps (`Q6`), 6-Scenario Rider Allocation & `rider_shift_settlements` (`Q7`), Dual-Mode Kitchen (`1A`/`2B`/`3A`/`4A`), frozen **`0003_prd_deltas.sql`** (+2 tables) | `512` / `36,944 B` | `3b0441cecf7eee39` |
| **2** | `docs/02_NFR_COMPLIANCE.md` | **Domain 2 NFR & Compliance:** SLOs incl. `<3s` KOT print & `90s` `E22b` SLA, `en`/`te` localization (`Q5`), WCAG AA/AAA + FSSAI SVGs, DPDP 2023/2025 lifecycle, 48-col 80mm `TAX INVOICE`, `BILL OF SUPPLY`, `KOT_SLIP` & `KOT_CANCEL_SLIP` layouts | `252` / `18,945 B` | `7d247ec8c1bea272` |
| **3** | `docs/03_UI_UX_DESIGN_SYSTEM.md` | **Domain 3 UI/UX & 5-Portal PWA:** Swiss-editorial tokens (`>=7.31:1` AAA / `>=5.02:1` AA), 5-portal route map, `2B` tracker projection, Counter dual-printer pills + header `Quick OOS` + `KOT_PRINT_ALERT` + `E26` fallback, Phase-2 `/kot` badge, Admin `Kitchen Mode` toggle | `243` / `24,703 B` | `4f904be1911028f6` |
| **4** | `docs/04_API_CONTRACTS.md` | **Domain 4 API & Events:** 5 schema reconciliations, `KOT_PREPARING` enum alignment, `44` error codes (incl. `VERBAL_KITCHEN_STOP_REQUIRED`, `INVALID_PRINTER_ROLE`), exhaustive REST registry (Groups A–H), Zod DTOs, and `11` typed SSE events (incl. `KOT_PRINT_ALERT`) | `302` / `34,983 B` | `9ce67f6ef0e5801e` |
| **5** | `docs/05_DEVEX_LOCAL_SETUP.md` | **Domain 5 DevEx:** 4 Round-3 coding guardrails, full legacy archive script, `.env.example` & secrets catalog, `docker-compose.dev.yml`, `0001`–`0004` migrate + `seed.ts`, dual virtual printers (`:9100`/`:9101` + `ESC B` UI `:9199`), WA sink, offline CF HMAC signer, PR gates | `254` / `14,040 B` | `db1162914c18b75b` |
| **6** | `docs/06_DEPLOYMENT_SECOPS_QA.md` | **Domain 6 Deploy, SecOps & QA:** 6-phase AWS Lightsail + RDS + Cloudflare + 3-bucket R2 provisioning runbook, STRIDE model, 6 zero-downtime secret rotation playbooks, CI vuln gates, breach/DR playbooks, `AT-01`–`AT-14` Test Pyramid, 10 Day-0 `PRINTER_KOT` + Phase-2 UAT scripts | `199` / `17,622 B` | `ab5982c5f528651b` |
| **7** | `docs/07_LAUNCH_OPS_LEGAL_SOPS.md` | **Domain 7 Launch & Ops:** Merchant KYC checklist, T-14 to T-0 schedule, 8 Meta WABA templates, Dual-Printer + 600VA Kitchen UPS + 8-Port Switch BOM & Phase-2 KDS BOM, 5 Cashfree KYC/DPDP legal pages, Laminated SOP Cards (`1`, `2A` Paper KOT + `te`, `2B` Phase-2 KDS + `te`, `3`, `4`, `5`) | `188` / `27,202 B` | `6fcb7016952d94c9` |
| **8** | `docs/README.md` | **Master Authority Index:** Conflict hierarchy, 10-file checksum manifest, Domain 1–7 closure matrix, and Day-0 Implementation Errata | *Self (see QA table)* | *Self* |

## 3. Domain 1–7 Round 1 Audit Gap Closure Matrix (100% Closed)

| Domain | Audit Gap IDs | Status | Closed By |
| :--- | :--- | :---: | :--- |
| **Domain 1: Functional PRD & Business Logic** | `D1-01` through `D1-11` | **100% CLOSED** | `docs/01_PRD.md` + `0003_prd_deltas.sql` + `0004_dual_printer_kot_mode.sql` |
| **Domain 2: NFRs, Localization & Compliance** | `D2-01` through `D2-05` | **100% CLOSED** | `docs/02_NFR_COMPLIANCE.md` |
| **Domain 3: UI/UX, Design System & 5-Portal PWA** | `D3-01` through `D3-04` | **100% CLOSED** | `docs/03_UI_UX_DESIGN_SYSTEM.md` |
| **Domain 4: Exhaustive API, Event & Error Contracts** | `D4-01` through `D4-03` | **100% CLOSED** | `docs/04_API_CONTRACTS.md` |
| **Domain 5: DevEx, Local Env & Coding Standards** | `D5-01` through `D5-04` | **100% CLOSED** | `docs/05_DEVEX_LOCAL_SETUP.md` |
| **Domain 6: Deployment, SecOps & Full Testing** | `D6-01` through `D6-03` | **100% CLOSED** | `docs/06_DEPLOYMENT_SECOPS_QA.md` |
| **Domain 7: Launch Ops, BOM, Legal Copy & SOPs** | `D7-01` through `D7-04` | **100% CLOSED** | `docs/07_LAUNCH_OPS_LEGAL_SOPS.md` |

## 4. Implementation Errata (Apply During Slice 1 & Provisioning)

Apply these **3 concrete Day-0 operational errata** verbatim when executing `docs/05_DEVEX_LOCAL_SETUP.md` and `docs/06_DEPLOYMENT_SECOPS_QA.md`:

1. **`pg-boss` Schema Ownership & `app_backup` Sequence Grants (`06_DEPLOYMENT §2 Phase 2` & `infra/dev/init-roles.sql`):**
   * Add `CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION app_runtime;` during DB role bootstrap so `pg-boss` initializes its internal queue tables cleanly on first boot without requiring `app_runtime` to own `public`.
   * Add `ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_backup;` so `pg_dump` can read `BIGSERIAL` sequences (`order_state_events_event_seq_seq`), and pass `--exclude-schema=pgboss` to `pg_dump` in `infra/scripts/backup-pg-r2.sh` so transient queue tables never bloat nightly encrypted R2 dumps.
2. **Docker vs. Ubuntu UFW Firewall Trap (`06_DEPLOYMENT §2 Phase 1`):**
   * Docker's `ports: ["80:80", "443:443"]` inserts `iptables` NAT rules that **bypass Ubuntu UFW**. Restricting origin `TCP 80/443` strictly to Cloudflare IPv4/IPv6 ranges MUST be enforced in the **AWS Lightsail Networking Firewall** (instance-level cloud firewall) and/or via the `DOCKER-USER` iptables chain — never rely on UFW alone.
3. **Full Legacy File Archive (`05_DEVEX §3`):**
   * When normalizing the repository root, move **all** superseded legacy files — `nagaraju_direct_delivery_master_spec_v0_5.md`, `nagaraju_restaurant_delivery_order_state_machines_v0_6_final.html`, `nagaraju_delivery_state_machines_v1_0.md`, plus the stale pre-Red-Team `v2_0` and superseded `v2_0_2` root files — into `archive/` so only `README.md`, monorepo config, and `docs/` remain active at root.
