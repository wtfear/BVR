# Nagaraju Restaurant Direct-Delivery System (`wtfear/BVR`) — Master Pre-Code Documentation Index

## 1. Authority Hierarchy & Conflict Resolution Precedence

This directory contains the **complete, compiler-verified, pre-code canonical specification suite** (`9` documents total) for the Nagaraju Restaurant Direct-Delivery System in Nalgonda, Telangana (`Asia/Kolkata`, IST).

**Strict Conflict Precedence Rule:**
1. **`docs/canonical/*_v2_0_2.md`** (Frozen Supreme Authority) — governs all 8 Vorthogonal sub-machines, 12 Frozen Invariants, 11 Founder Decisions (`D-01`–`D-11`), 7 ADRs (`ADR-01`–`ADR-07`), 19 Red-Team controls (`RT-01`–`RT-19`), `AT-01`–`AT-13`, and the 28-table base schema (`0001_init_v2.sql` + `0002_stage4b_deltas.sql`).
2. **`docs/01_PRD.md` through `docs/07_LAUNCH_OPS_LEGAL_SOPS.md`** (Strictly Additive Pre-Code Specs) — lock all remaining Domain 1–7 requirements, `0003_prd_deltas.sql` (+2 tables = 30 tables total), Founder Decisions `Q1`–`Q7`, UI/UX, ~74 REST/SSE/WSS endpoints, DevEx, SecOps, Legal Copy, and Staff SOPs.
3. **`archive/`** — Historical/superseded specs (`v0.5`, `v0.6`, `v1.0`, stale pre-Red-Team `v2.0`). Never read `archive/` as an implementation source.

---

## 2. Master Canonical Document Index (All 9 Specifications)

| # | Canonical Repo Path | Authority Scope | Size (Lines / Bytes) |
| :---: | :--- | :--- | :---: |
| **C1** | `docs/canonical/nagaraju_delivery_state_machines_v2_0_2.md` | **Supreme FSM Authority:** 8 sub-machines, 12 Invariants, `D-01`–`D-11`, `E1`–`E24`, WA templates, `0001_init_v2.sql` (25 tables) | `1,005` / `99,399 B` |
| **C2** | `docs/canonical/nagaraju_system_architecture_v2_0_2.md` | **Supreme Architecture Authority:** `ADR-01`–`ADR-07`, 5-Plane HLD, 2 GB RAM & RDS pool math, 7-Rank deadlock proof, `0002_stage4b_deltas.sql` (+3 tables), `RT-01`–`RT-19`, `AT-01`–`AT-13`, Day-0 15-Point Gate | `766` / `70,251 B` |
| **1** | `docs/01_PRD.md` | **Domain 1 PRD:** GST/Fee/MOV integer-paise engine (`Q1`/`Q2`), Universal `menu_item_variants` + `menu_import_template.json` (`Q3`), Nalgonda Address schema, WA #4 inline Rating (`Q4`), COD caps (`Q6`), 6-Scenario Rider Allocation & `rider_shift_settlements` (`Q7`), runnable **`0003_prd_deltas.sql`** (+2 tables) | `496` / `33,262 B` |
| **2** | `docs/02_NFR_COMPLIANCE.md` | **Domain 2 NFR & Compliance:** SLOs/Error budgets, `en`/`te` localization across Customer/KDS/Rider (`Q5`), WCAG AA/AAA + FSSAI SVGs, DPDP 2023/2025 lifecycle (Rule 3/6/7/8/14), 48-col 80mm `TAX INVOICE` & `BILL OF SUPPLY` layouts | `195` / `15,994 B` |
| **3** | `docs/03_UI_UX_DESIGN_SYSTEM.md` | **Domain 3 UI/UX & 5-Portal PWA:** Swiss-editorial tokens (WCAG verified `>= 7.31:1` AAA / `>= 5.02:1` AA), complete 5-portal route map (`74` API links), viewport ergonomics, 7-State UI matrix, audio/vibration & `manifest.webmanifest` | `237` / `22,238 B` |
| **4** | `docs/04_API_CONTRACTS.md` | **Domain 4 API & Events:** 5 schema reconciliations, `snake_case` conventions, canonical error envelope (`42` codes), exhaustive REST registry (Groups A–H), Zod DTOs, and `10` typed role-scoped SSE events | `299` / `32,832 B` |
| **5** | `docs/05_DEVEX_LOCAL_SETUP.md` | **Domain 5 DevEx:** 4 Round-3 coding guardrails, repo cleanup script, `.env.example` & secrets catalog (`100%` env coverage), `docker-compose.dev.yml`, deterministic UUIDv5 `seed.ts`, virtual `:9100` mock printer, WA sink, offline Cashfree HMAC signer, PR gates | `252` / `13,213 B` |
| **6** | `docs/06_DEPLOYMENT_SECOPS_QA.md` | **Domain 6 Deploy, SecOps & QA:** 6-phase AWS Lightsail + RDS + Cloudflare + 3-bucket R2 provisioning runbook, STRIDE model, 6 zero-downtime secret rotation playbooks, CI vuln gates, breach/DR playbooks, `AT-01`–`AT-13` Test Pyramid, 10 Owner UAT scripts | `199` / `16,286 B` |
| **7** | `docs/07_LAUNCH_OPS_LEGAL_SOPS.md` | **Domain 7 Launch & Ops:** Merchant KYC checklist, T-14 to T-0 schedule, copy-paste 8 Meta WABA templates, Hardware BOM & QR print specs, 5 production-ready Cashfree KYC/DPDP legal pages, and `4+1` laminated Staff SOP & L1 Troubleshooting cards | ``179` / `23,734 B`` |

---

## 3. Domain 1–7 Round 1 Audit Gap Closure Matrix (100% Closed)

| Domain | Audit Gap IDs | Status | Closed By |
| :--- | :--- | :---: | :--- |
| **Domain 1: Functional PRD & Business Logic** | `D1-01` through `D1-11` | **100% CLOSED** | `docs/01_PRD.md` + `0003_prd_deltas.sql` |
| **Domain 2: NFRs, Localization & Compliance** | `D2-01` through `D2-05` | **100% CLOSED** | `docs/02_NFR_COMPLIANCE.md` |
| **Domain 3: UI/UX, Design System & 5-Portal PWA** | `D3-01` through `D3-04` | **100% CLOSED** | `docs/03_UI_UX_DESIGN_SYSTEM.md` |
| **Domain 4: Exhaustive API, Event & Error Contracts** | `D4-01` through `D4-03` | **100% CLOSED** | `docs/04_API_CONTRACTS.md` |
| **Domain 5: DevEx, Local Env & Coding Standards** | `D5-01` through `D5-04` | **100% CLOSED** | `docs/05_DEVEX_LOCAL_SETUP.md` |
| **Domain 6: Deployment, SecOps & Full Testing** | `D6-01` through `D6-03` | **100% CLOSED** | `docs/06_DEPLOYMENT_SECOPS_QA.md` |
| **Domain 7: Launch Ops, BOM, Legal Copy & SOPs** | `D7-01` through `D7-04` | **100% CLOSED** | `docs/07_LAUNCH_OPS_LEGAL_SOPS.md` |

---

## 4. Implementation Errata (Apply During Slice 1 & Provisioning)

Apply these **3 concrete Day-0 operational errata** verbatim when executing `docs/05_DEVEX_LOCAL_SETUP.md` and `docs/06_DEPLOYMENT_SECOPS_QA.md`:

1. **`pg-boss` Schema Ownership & `app_backup` Sequence Grants (`06_DEPLOYMENT §2 Phase 2` & `infra/dev/init-roles.sql`):**
   * Add `CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION app_runtime;` during DB role bootstrap so `pg-boss` initializes its internal queue tables cleanly on first boot without requiring `app_runtime` to own `public`.
   * Add `ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_backup;` so `pg_dump` can read `BIGSERIAL` sequences (`order_state_events_event_seq_seq`), and pass `--exclude-schema=pgboss` to `pg_dump` in `infra/scripts/backup-pg-r2.sh` so transient queue tables never bloat nightly encrypted R2 dumps.
2. **Docker vs. Ubuntu UFW Firewall Trap (`06_DEPLOYMENT §2 Phase 1`):**
   * Docker's `ports: ["80:80", "443:443"]` inserts `iptables` NAT rules that **bypass Ubuntu UFW**. Restricting origin `TCP 80/443` strictly to Cloudflare IPv4/IPv6 ranges MUST be enforced in the **AWS Lightsail Networking Firewall** (instance-level cloud firewall) and/or via the `DOCKER-USER` iptables chain—never rely on UFW alone.
3. **Full Legacy File Archive (`05_DEVEX §3`):**
   * When normalizing the repository root, move **all** superseded legacy files—`nagaraju_direct_delivery_master_spec_v0_5.md`, `nagaraju_restaurant_delivery_order_state_machines_v0_6_final.html`, `nagaraju_delivery_state_machines_v1_0.md`, plus the stale pre-Red-Team `v2_0` root files—into `archive/` so only `README.md`, monorepo config, and `docs/` remain active at root.
