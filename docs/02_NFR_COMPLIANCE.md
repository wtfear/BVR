# Non-Functional Requirements (NFRs), Localization & Regulatory Compliance Specification (v2.1.0)

## 1. Document Metadata & Scope

* **Project:** Nagaraju Restaurant Direct-Delivery System (`wtfear/BVR`)

* **Location:** Near Shivaji Statue, Nalgonda, Telangana (`Asia/Kolkata`, IST)

* **Document Version:** `v2.1.0` (Synchronized with `v2.1.0` Dual-Mode Kitchen & Dual-Printer LAN Pivot — Domain 2 `D2-01`–`D2-05`)

* **Date:** 10 December 2026

* **Authority Alignment:** Strictly additive to frozen `v2.1.0` (`nagaraju_delivery_state_machines_v2_1_0.md`, `nagaraju_system_architecture_v2_1_0.md`) and `docs/01_PRD.md`.

## 2. Service Level Objectives (SLOs), SLIs & Error Budgets (`D2-01`)

Aligned with `v2.1.0` Section 3 (2 GB Lightsail + RDS `db.t4g.micro` Mumbai) and `AT-13`–`AT-14` load & dual-printer gates. Availability is measured strictly during active IST restaurant operating hours (`StoreAvailability IN ('OPEN','FORCE_OPEN')`).

| Metric / SLI | Target SLO | Measurement Source | Monthly Error Budget / Alert Threshold | 
| ----- | ----- | ----- | ----- | 
| **Operating-Hours Availability** | **`>= 99.5%`** | UptimeRobot 1-min probe on `/api/readyz` | Max `~1.8h` unplanned downtime/month (at 12h/day ops); page Admin on 2 consecutive `503`s | 
| **API Mutation Latency (p95 / p99)** | **`<= 150 ms` / `<= 400 ms`** | Fastify Pino structured response-time logs + `AT-13` `k6` | Alert if 5-min rolling p95 `> 250 ms` or `5xx` rate `> 1%` | 
| **Menu Read Latency (`GET /api/menu`)** | **`<= 25 ms` (p95, LRU hit)** | Fastify metrics | Alert if LRU hit ratio `< 85%` during rush | 
| **SSE Post-Commit Fan-Out** | **`<= 500 ms` (p95)** | `order_state_events.created_at` → client receipt | Stale banner triggers on client at `> 25s` heartbeat gap | 
| **Counter Bill Print Dispatch-to-Paper (`COUNTER_BILL`)** | **`<= 3.0 s` (p95)** | `print_jobs.created_at` → `PRINT_ACK` (`printed_at`) | Red Counter badge on `PRINT_FAIL` or `> 15s` unacked |
| **Kitchen KOT Print Dispatch-to-Paper (`KITCHEN_KOT`)** | **`<= 3.0 s` (p95)** / **`90 s` Hard SLA (`E22b`)** | `print_jobs.created_at` → `orders.kot_printed_at` | Hard `90s` `E22b` alert: flashing RED `KOT_PRINT_ALERT` SSE + Win32 pill + loud WASAPI alarm + `E26` Counter fallback | 
| **Webhook Ingestion Ack (Cashfree / Meta)** | **`<= 500 ms` (p95)** | Fastify webhook route timing | Must stay `< 2s` to prevent Cashfree/Meta retry storms | 
| **Customer Mobile LCP (Jio 4G 1.5 Mbps)** | **`<= 2.0 s`** | Lighthouse CI throttled + `<= 65 KB` gz JS/CSS gate | PR CI hard-fail if initial Customer chunk `> 65 KB` gz | 
| **Peak Container Memory (`api`)** | **`<= 900 MB` RSS** | Docker stats / `AT-13` `k6` (hard cap `1,024 MB`) | Alert if RSS `> 820 MB` sustained for `> 5m` | 
| **RPO / RTO (Database)** | **`<= 5 min` / `<= 15 min`** | AWS RDS 7-day PITR + nightly `03:15 IST` R2 encrypted dump | Monthly restore verification drill (`v2.1.0 §10.3`) | 

## 3. Bilingual Localization Architecture — English & Telugu (`D2-02`, `Q5`)

### 3.1 Portal Scope & Bundle Budget Compliance

| Portal / Surface | Languages (v1) | Toggle UX & Persistence | Typography & Bundle Impact | 
| ----- | ----- | ----- | ----- | 
| **Customer (`/` & `/order/:id`)** | **`en` + `te`** | Persistent 1-tap `EN \| తెలుగు` pill in top header (`localStorage['bvr_lang']`; default `en`) | Lazy-loaded `te.json` (`~6 KB` gz, loaded **only** when `te` selected) + Android system font stack (`'Noto Sans Telugu', sans-serif`, `0 KB` webfont download) — preserves **`<= 65 KB` gz** initial JS/CSS CI gate | 
| **Kitchen KDS (`/kot` on ST-A18 — Built Slice 3, Phase-2 Activation)** | **`en` + `te`** | 1-tap `EN \| తెలుగు` toggle in KDS top bar (`localStorage['bvr_lang']`) | Built in Slice 3 and ready for Phase-2 `KDS` activation using ST-A18 `Noto Sans Telugu`; Day-0 `PRINTER_KOT` paper slips are strictly English ASCII | 
| **Delivery Boy (`/delivery`)** | **`en` + `te`** | 1-tap `EN \| తెలుగు` toggle in Rider header (`localStorage['bvr_lang']`) | Uses Android system `Noto Sans Telugu`; preserves WCAG AAA (`>= 7:1`) contrast | 
| **Counter (`/counter`) & Admin (`/admin`)** | **`en` only** | English-only in v1 (Admin Menu CRUD provides optional Telugu input fields `name_te`, `description_te`, `label_te`) | Zero extra staff UI complexity | 
| **80mm ESC/POS Thermal Slips (`COUNTER_BILL` & `KITCHEN_KOT`)** | **`en` only** | Strictly ASCII 48-column English (both Customer Bills and Kitchen KOT/Cancel slips) | Eliminates Telugu bitmap rasterization lag and printer firmware compatibility failures | 

### 3.2 Graceful Fallback Hierarchy

1. Static UI labels: `i18n[lang][key] ?? i18n['en'][key]`.

2. Dynamic menu entities (`menu_categories`, `menu_items`, `menu_item_variants`): when `lang === 'te'`, render `name_te?.trim() || name` (same for `description_te` and `label_te`). Blank Telugu fields never render empty strings or broken UI.

3. Numbers, currency (`₹399`), `display_code` (`NLG-261210-042`), Delivery PINs (`4821`), and phone numbers always render in Western Arabic numerals (`0–9`) for unambiguous reading across portals.

### 3.3 Canonical Safety-Critical Telugu Terminology Table

| Domain Context | English (`en`) | Telugu (`te`) | 
| ----- | ----- | ----- | 
| **Prepaid Rider Badge** | `PREPAID — DO NOT COLLECT` | `ముందే చెల్లించారు — డబ్బు తీసుకోవద్దు` | 
| **COD Rider Badge** | `COLLECT ₹{amt} (CASH / QR)` | `₹{amt} వసూలు చేయండి (నగదు / QR)` | 
| **Handover PIN Prompt** | `Enter 4-Digit Customer PIN` | `కస్టమర్ 4-అంకెల పిన్ నమోదు చేయండి` | 
| **Kitchen Cancel Banner** | `CANCELLED — STOP COOKING [ACK]` | `రద్దు చేయబడింది — వండటం ఆపండి [సరే]` | 
| **Kitchen Packed Action** | `Mark Packed (Hold 5s)` | `ప్యాక్ అయింది` | 
| **Store Closed Banner** | `Store Closed — Next Shift: {time} IST` | `రెస్టారెంట్ మూసి ఉంది — తదుపరి సమయం: {time}` | 
| **Order Status: Preparing** | `Preparing Your Food` | `మీ ఆహారం తయారవుతోంది` | 
| **Order Status: Out for Delivery** | `Out for Delivery` | `డెలివరీకి బయలుదేరింది` | 
| **Order Status: Delivered** | `Delivered — Rate Your Order` | `డెలివరీ అయింది — రేటింగ్ ఇవ్వండి` | 

## 4. Accessibility Contract (WCAG 2.1 AA / AAA) (`D2-03`)

| Portal | Target Level | Mandatory Concrete Requirements | 
| ----- | ----- | ----- | 
| **Customer (`/`, `/order/:id`)** | **WCAG 2.1 AA** | Contrast `>= 4.5:1` normal text, `>= 3:1` large text; `>= 44×44 px` tap targets; semantic `<main>`, `<nav>`, `<button>`; `aria-live="polite"` for cart updates and order status changes; zero color-only state indicators | 
| **Delivery Boy (`/delivery`)** | **WCAG 2.1 AAA (Sunlight)** | Contrast `>= 7:1` on Prepaid/COD badges and PIN keypad; `>= 56×56 px` buttons; color-blind-safe icon + pattern + text (`✓` solid green vs. `₹` hatched amber) | 
| **Kitchen KDS (`/kot`)** | **Greasy-Hand Industrial** | `>= 64×64 px` touch targets with `>= 16 px` spacing; `>= 22 px` bold quantities; flashing red cancel card paired with audible buzzer (`RT-12`) | 
| **Counter (`/counter`) & Admin (`/admin`)** | **WCAG 2.1 AA + Keyboard** | Visible `2px` focus rings; full keyboard navigation (`Tab`/`Enter`/`Esc`) on modals so ST-13 staff can operate alongside Petpooja without mouse hunting | 
| **FSSAI Veg / Non-Veg / Egg Marks** | **Statutory + A11y** | Inline SVG icons with `role="img"` and localized `aria-label` (`Vegetarian` / `Non-Vegetarian` / `Contains Egg`): **Veg** = green circle (`#15803D`) inside green square outline; **Non-Veg** = brown **triangle** (`#92400E`) inside brown square outline (never two circles, per FSSAI 2020 Reg. 5(4)); **Egg** = amber-brown circle inside square outline with explicit `Egg` micro-label | 

## 5. Indian Legal & Regulatory Compliance (`D2-04`, `D2-05`)

### 5.1 DPDP Act 2023 & DPDP Rules 2025 Lifecycle

Notified on 13 November 2025 (core Data Principal notice, consent, and rights provisions enforceable 13 May 2027), the system implements DPDP compliance from Day 1:

1. **Rule 3 — Plain-Language Itemized Consent Notice:**

   * Displayed on the Checkout `DETAILS` step (in `en` or `te` matching active language) with an **unchecked-by-default** checkbox before `SUBMIT_DETAILS`:

     > *"I consent to Nagaraju Restaurant collecting my name, mobile number, and delivery address to fulfill this food delivery order, send transactional WhatsApp order updates, and maintain statutory tax records. I can request data erasure anytime via `/privacy-policy`."*

   * Server records `customers.dpdp_consent_at = now()` and `customers.dpdp_consent_version = 'v1.0'` atomically on `SUBMIT_DETAILS`.

2. **Rule 6 — Reasonable Security Safeguards & 1-Year Log Retention (Reconciled with `v2.1.0`):**

   * `v2.1.0` keeps AWS RDS `db.t4g.micro` lean by purging ephemeral tables (`webhook_events` at 30d, `staff_refresh_tokens` at 7d, `cod_verification_otps`/`order_view_sessions`/`idempotency_keys` at 1d).

   * To satisfy **DPDP Rule 6(1)(e)** (mandatory **1-year** retention of security and access logs for unauthorized-access detection/investigation) without bloating RDS or Lightsail disk, a nightly `03:30 IST` `systemd` timer compresses the prior day's **Pino-redacted** Caddy access logs + Fastify security/auth audit logs (zero raw PII/PINs/OTPs), encrypts them with `age` (`$BACKUP_AGE_PUBKEY`), and uploads them to private Cloudflare R2 (`s3://nagaraju-backups/sec-logs/YYYY-MM-DD.jsonl.gz.age`) with an R2 Bucket Lifecycle Rule set to **`365 days`** (`~150 MB/year`, `₹0/mo` within R2's 10 GB free tier).

3. **Rule 7 — Personal Data Breach Intimation:**

   * Confirmed unauthorized PII disclosure triggers immediate incident escalation (documented in `docs/06_DEPLOYMENT_SECOPS_QA.md`): notify affected customers without delay and file the statutory breach report with the Data Protection Board of India within **72 hours**.

4. **Rule 8 & Rule 14 — Customer Erasure vs. 6-Year Statutory GST Retention:**

   * Under CGST Act Section 36, tax invoices and accounting records must be retained for **72 months (6 years)** from the due date of the annual return.

   * When a customer submits an erasure request (via `privacy@nagarajurestaurant.in` or Counter/Admin verification), Admin executes `POST /api/admin/customers/:id/anonymize`, which atomically:

     1. Scrubs `customers` (`name = 'DELETED_USER'`, `phone_e164 = 'anon_' || id`, `saved_addresses_json = '[]'`, `anonymized_at = now()`), revokes all `customer_sessions`, and deletes `order_view_sessions`.

     2. Scrubs PII columns on historical `orders` (`customer_name = 'DELETED_USER'`, `customer_phone_e164 = 'REDACTED'`, `delivery_address_json = '{"redacted":true}'`) while **preserving** `display_code`, `created_at`, `subtotal_paise`, `taxable_value_paise`, `cgst_paise`, `sgst_paise`, `total_paise`, and `payment_mode` for 6-year GST statutory audits.

### 5.2 Data Retention Schedule Matrix

| Data Category / Table | Active Storage | Retention Window | Statutory / Operational Basis | 
| ----- | ----- | ----- | ----- | 
| `cod_verification_otps`, `order_view_sessions`, `idempotency_keys` | AWS RDS PG16 | **24 hours** | Ephemeral security/idempotency (`v2.1.0 §8.2`) | 
| `staff_refresh_tokens` (expired/revoked) | AWS RDS PG16 | **7 days** | Token family replay detection (`RT-08`) | 
| `webhook_events` | AWS RDS PG16 | **30 days** | Gateway retry deduplication (`v2.1.0 §8.2`) | 
| Encrypted PG Nightly Backups (`pg_dump`) | Cloudflare R2 | **30 days** | Disaster Recovery (`v2.1.0 §10.3`) | 
| Redacted Security & Auth Logs (`sec-logs/`) | Cloudflare R2 | **365 days** | DPDP Rules 2025 Rule 6(1)(e) | 
| Customer PII (`customers`, `orders` PII) | AWS RDS PG16 | **3 years** from last order (or earlier on erasure request) | DPDP Rules 2025 Third Schedule / Rule 8 | 
| Anonymized Financial / GST Ledger (`orders` totals, `refund_ledger`, `daily_order_stats`) | AWS RDS PG16 | **6 years (72 months)** | CGST Act 2017 Section 36 | 

### 5.3 FSSAI & GST Compliance Checklist

1. **14-Digit FSSAI License Number:** Mandatory on the Customer website footer, `/about`, Web Order Receipt (`/order/:id`), and **every 80mm thermal delivery bill** (FSSAI Order dated 13 Sep 2022). Configured once in `store_settings.merchant_legal.fssai_number`.

2. **Digital Menu Veg / Non-Veg Symbols:** Mandatory shape-distinct FSSAI marks rendered beside every dish on `/` (FSS Labelling & Display Regulations 2020). Calorie display is **not** required (single outlet `< 10` locations).

3. **Delivery Rider FSSAI Exemption Compliance:** Under FSSAI Order dated 16 Jul 2024, last-mile riders do not require individual FSSAI registrations provided Nagaraju Restaurant maintains a rider register, issues Photo ID cards showing the restaurant's 14-digit FSSAI license number, and maintains annual hygiene/medical records (tracked in `docs/07_LAUNCH_OPS_LEGAL_SOPS.md`).

## 6. Statutory 48-Column 80mm Thermal Slip & Web Receipt Specification (`D2-05`)

All 80mm thermal receipts are rendered server-side in strict 48-column ASCII (Font A, 12×24 dots) with control-byte sanitization (`docs/01_PRD.md §3.5`) and `GS V 66 0` partial cut.

### 6.1 Layout A — `TAX INVOICE` (`gst_mode IN ('INCLUSIVE','EXCLUSIVE')`)

```text
================================================
              NAGARAJU RESTAURANT
    Near Shivaji Statue, Nalgonda, TS 508001
             Phone: +91 90000 00000
          GSTIN: 36XXXXX0000X1Z5
         FSSAI Lic: 13624000000000
------------------------------------------------
          DIRECT DELIVERY - TAX INVOICE
------------------------------------------------
Order : NLG-261210-042       Date: 10-Dec 20:14
Area  : RAMAGIRI             SAC : 996331
Rider : Ravi
------------------------------------------------
************************************************
*       COD - COLLECT RS. 423.00               *
*       (OR DOORSTEP CASHFREE QR)              *
************************************************
(For Prepaid: ** PREPAID UPI - DO NOT COLLECT **)
------------------------------------------------
Customer : Ramesh Kumar (+91 98480 XXXXX)
Address  : H.No 4-2-118, Prakasham Bazar
Landmark : Opp. SBI Main Branch
Note     : Less spicy, extra raita
------------------------------------------------
QTY ITEM                                  AMOUNT
------------------------------------------------
 1  Chicken Dum Biryani [Full]            340.00
 1  Butter Naan                            45.00
 1  Thumbs Up 500ml                        13.00
------------------------------------------------
Item Subtotal                             398.00
Delivery Fee                               25.00
------------------------------------------------
Taxable Value                             402.86
CGST @ 2.5%                                10.07
SGST @ 2.5%                                10.07
Round Off                                   0.00
================================================
GRAND TOTAL (Incl. 5% GST)            RS. 423.00
================================================
       Thank you for ordering direct!
    Support: order.nagarajurestaurant.in

```

### 6.2 Layout B — `BILL OF SUPPLY` (`gst_mode IN ('COMPOSITION','UNREGISTERED')`)

When `gst_mode` is switched to `COMPOSITION` or `UNREGISTERED` in `store_settings`:

* Header prints **`DIRECT DELIVERY - BILL OF SUPPLY`** (and if `COMPOSITION`, adds line `Composition Taxable Person - Not Eligible to Collect Tax on Supplies`).

* `GSTIN` prints only if non-empty (`COMPOSITION`), omitted if `UNREGISTERED`.

* `Taxable Value`, `CGST`, `SGST`, and `Round Off` lines are omitted; slip prints `Item Subtotal`, `Delivery Fee`, and `GRAND TOTAL`.

* `FSSAI Lic: <14-digit number>` remains **mandatory** on both layouts.

### 6.3 Web Order Receipt (`/order/:id`)

The Customer tracker exposes a **"View / Print Bill"** modal populated from `GET /api/orders/:id/receipt` containing identical frozen statutory fields (`legal_name`, `gstin`, `fssai_number`, `display_code`, `sac_code`, itemized `items_snapshot_json`, `taxable_value_paise`, `cgst_paise`, `sgst_paise`, `round_off_paise`, `total_paise`, `payment_mode`, and `utr` for Prepaid/Doorstep UPI).

### 6.4 Kitchen 48-Column English ASCII Thermal Slips (`KITCHEN_KOT` — Day-0 `PRINTER_KOT`)

Both kitchen slips print strictly in 48-column English ASCII with ESC/POS control-byte sanitization (`docs/01_PRD.md §3.5`), **zero prices**, **zero customer phone/address**, and internal printer audible buzzer (`ESC B`) followed by `GS V 66 0` partial cut:

#### Layout C — `KOT_SLIP` / `KOT_REPRINT` (Buzzer: `0x1B 0x42 0x03 0x02` — 3 Beeps × 200ms)

```text
================================================
*******    DIRECT DELIVERY KOT           *******
================================================
Order : NLG-261210-042       Time: 20:14 IST
Area  : RAMAGIRI             Copy: ORIGINAL KOT
------------------------------------------------
QTY  ITEM & PORTION VARIANT
------------------------------------------------
 1   CHICKEN DUM BIRYANI
     >>> [FULL] <<<
 2   BUTTER NAAN
     >>> [STANDARD] <<<
 1   THUMBS UP 500ML
     >>> [STANDARD] <<<
------------------------------------------------
+----------------------------------------------+
| SPECIAL NOTE:                                |
| Less spicy, extra raita                      |
+----------------------------------------------+
================================================
  NO PRICES / NO PHONE — DIRECT DELIVERY ONLY
================================================
[ESC B: 0x1B 0x42 0x03 0x02]  [GS V 66 0: CUT]
```

*(When printed via `E26` Counter-printer fallback on `COUNTER_BILL`, line `Copy:` reads `FALLBACK ON COUNTER — WALK TO KITCHEN`.)*

#### Layout D — `KOT_CANCEL_SLIP` (Buzzer: `0x1B 0x42 0x05 0x03` — 5 Beeps × 300ms)

```text
================================================
************************************************
***       CANCELLED - STOP COOKING!          ***
************************************************
================================================
Order : NLG-261210-042       Time: 20:19 IST
Reason: Customer requested stop / Item OOS
Verbal Counter Stop Confirmed: YES
------------------------------------------------
DO NOT COOK / DO NOT PACK THESE ITEMS:
 1   CHICKEN DUM BIRYANI [FULL]
 2   BUTTER NAAN [STANDARD]
 1   THUMBS UP 500ML [STANDARD]
================================================
***       CANCELLED - STOP COOKING!          ***
================================================
[ESC B: 0x1B 0x42 0x05 0x03]  [GS V 66 0: CUT]
```
