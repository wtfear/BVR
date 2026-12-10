# UI/UX Design System & 5-Portal PWA Specification (v2.1.0)

## 1. Document Metadata & Design Philosophy

* **Project:** Nagaraju Restaurant Direct-Delivery System (`wtfear/BVR`)
* **Location:** Near Shivaji Statue, Nalgonda, Telangana (`Asia/Kolkata`, IST)
* **Document Version:** `v2.1.0` (Synchronized with `v2.1.0` Dual-Mode Kitchen `PRINTER_KOT`/`KDS` Pivot — Domain 3 `D3-01`–`D3-04`)
* **Date:** 10 December 2026
* **Authority Alignment:** Strictly additive to frozen `v2.1.0`, `docs/01_PRD.md`, and `docs/02_NFR_COMPLIANCE.md`.
* **Design Philosophy:** **Swiss-editorial, high-contrast, zero-slop utility.** Zero decorative gradients, zero glassmorphism, zero blur filters, and zero non-essential animations. Every pixel optimizes for four real Nalgonda operating environments: ₹8k Android phones on congested Jio 4G (`<= 65 KB` gz initial Customer bundle), Counter ST-13 (`1366×768`) running alongside maximized Petpooja, greasy-hand touch targets (`>= 64×64 px`) on Kitchen ST-A18, and bright outdoor Telangana sunlight (`>= 7:1` WCAG AAA) for Delivery Boys.

---

## 2. Design Tokens, Color-Blind-Safe Palette & FSSAI SVGs (`D3-03`)

### 2.1 CSS Custom Properties / Tailwind v4 `@theme` Tokens

```css
@theme {
  /* Typography: zero external webfont download; uses Android built-in Noto Sans Telugu */
  --font-sans: "Inter", system-ui, -apple-system, "Noto Sans Telugu", "Segoe UI", Roboto, sans-serif;
  --font-mono: ui-monospace, "Cascadia Code", "SFMono-Regular", Menlo, monospace;

  /* Neutral Surfaces */
  --color-canvas: #F8FAFC;
  --color-surface: #FFFFFF;
  --color-subtle: #F1F5F9;
  --color-border: #CBD5E1;

  /* Ink Hierarchy */
  --color-ink-primary: #0F172A;
  --color-ink-secondary: #475569;

  /* Brand Action (Deep Terracotta — appetizing, crisp, zero neon) */
  --color-brand: #9A3412;
  --color-brand-hover: #7C2D12;
  --color-brand-ink: #FFFFFF;

  /* Semantic Operational Tokens (Color-Blind Safe — Always Paired With Icons/Patterns) */
  --color-prepaid-bg: #14532D;
  --color-prepaid-ink: #FFFFFF;
  --color-prepaid-soft-bg: #DCFCE7;
  --color-prepaid-soft-ink: #14532D;

  --color-cod-bg: #FEF3C7;
  --color-cod-stripe: #FDE68A;
  --color-cod-border: #B45309;
  --color-cod-ink: #78350F;

  --color-danger-bg: #991B1B;
  --color-danger-ink: #FFFFFF;
  --color-danger-soft-bg: #FEE2E2;
  --color-danger-soft-ink: #7F1D1D;

  --color-info-bg: #1E40AF;
  --color-info-ink: #FFFFFF;
  --color-info-soft-bg: #DBEAFE;
  --color-info-soft-ink: #1E3A8A;

  --color-offline-bg: #1E293B;
  --color-offline-ink: #F8FAFC;

  /* FSSAI Statutory Marks */
  --color-fssai-veg: #15803D;
  --color-fssai-nonveg: #92400E;
  --color-fssai-egg: #B45309;

  /* Spacing & Radii */
  --radius-card: 10px;
  --radius-btn: 8px;
  --radius-pill: 9999px;
}
```

### 2.2 Verified Contrast Matrix (WCAG AA `>= 4.5:1` / Rider AAA `>= 7.0:1`)

| Token Pair | Foreground | Background | Target Tier | Usage |
| :--- | :---: | :---: | :---: | :--- |
| **Primary Body Ink** | `#0F172A` | `#FFFFFF` | AAA (`>= 7.0:1`) | Menu titles, order cards, tables |
| **Primary Ink on Canvas** | `#0F172A` | `#F8FAFC` | AAA (`>= 7.0:1`) | Page headers, summaries |
| **Secondary Body Ink** | `#475569` | `#FFFFFF` | AAA (`>= 7.0:1`) | Descriptions, timestamps, metadata |
| **Primary Brand CTA** | `#FFFFFF` | `#9A3412` | AAA (`>= 7.0:1`) | Add to Cart, Pay via UPI, Dispatch |
| **Brand CTA Hover** | `#FFFFFF` | `#7C2D12` | AAA (`>= 7.0:1`) | Active/hover CTA states |
| **Rider Prepaid Solid Badge** | `#FFFFFF` | `#14532D` | AAA (`>= 7.0:1`) | `✓ PREPAID — DO NOT COLLECT` |
| **Rider Prepaid Soft Pill** | `#14532D` | `#DCFCE7` | AAA (`>= 7.0:1`) | Order status confirmed pill |
| **Rider COD Hatched Badge** | `#78350F` | `#FEF3C7` | AAA (`>= 7.0:1`) | `₹ COLLECT ₹X (CASH / QR)` + diagonal hatch |
| **Exception / Cancel Crimson** | `#FFFFFF` | `#991B1B` | AAA (`>= 7.0:1`) | `CANCELLED — STOP COOKING [ACK]`, `EXCEPTION_REVIEW` |
| **Danger Soft Banner** | `#7F1D1D` | `#FEE2E2` | AAA (`>= 7.0:1`) | `WA_BILLING_BLOCKED`, `PRINTER_HEALTH` paper-out |
| **Info / In-Progress Cobalt** | `#FFFFFF` | `#1E40AF` | AAA (`>= 7.0:1`) | `KOT_PREPARING`, active tabs |
| **Offline / Stale Charcoal** | `#F8FAFC` | `#1E293B` | AAA (`>= 7.0:1`) | `OFFLINE — NO SIGNAL`, Stale SSE banner |
| **FSSAI Veg Symbol** | `#15803D` | `#FFFFFF` | AA (`>= 4.5:1`) | Green circle inside green square |
| **FSSAI Non-Veg Symbol** | `#92400E` | `#FFFFFF` | AA (`>= 4.5:1`) | Brown triangle inside brown square |
| **FSSAI Egg Symbol** | `#B45309` | `#FFFFFF` | AA (`>= 4.5:1`) | Amber-brown circle + `Egg` text micro-label |

### 2.3 Statutory FSSAI Inline SVG Components

```html
<!-- VEG: Green filled circle inside green square (16x16px) -->
<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="Vegetarian">
  <rect x="1" y="1" width="14" height="14" rx="2" fill="#FFFFFF" stroke="#15803D" stroke-width="1.5" />
  <circle cx="8" cy="8" r="4" fill="#15803D" />
</svg>

<!-- NON_VEG: Brown filled triangle inside brown square (FSSAI 2020 Reg. 5(4)) -->
<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="Non-Vegetarian">
  <rect x="1" y="1" width="14" height="14" rx="2" fill="#FFFFFF" stroke="#92400E" stroke-width="1.5" />
  <polygon points="8,3.5 12.5,12 3.5,12" fill="#92400E" />
</svg>

<!-- EGG: Amber-brown circle inside square + explicit micro-label -->
<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="Contains Egg">
  <rect x="1" y="1" width="14" height="14" rx="2" fill="#FFFFFF" stroke="#B45309" stroke-width="1.5" />
  <circle cx="8" cy="8" r="4" fill="#B45309" />
</svg>
```

---

## 3. Complete 5-Portal Screen Inventory & Route Map (`D3-01`)

| Route | Portal | Auth Guard | Lazy Chunk | i18n | Primary APIs Called | SSE Channel |
| :--- | :--- | :--- | :--- | :---: | :--- | :---: |
| `/` | Customer | Public (`ngr_cust_sess` opt) | `chunk-customer` (`<=65KB` gz) | `en`/`te` | `GET /api/store/availability`, `GET /api/menu`, `GET /api/zones`, `POST /api/checkout/sessions`, `PATCH /api/checkout/sessions/:sid/cart`, `POST /api/checkout/sessions/:sid/details`, `POST /api/checkout/sessions/:sid/prepaid`, `POST /api/checkout/sessions/:sid/prepaid/retry`, `POST /api/checkout/sessions/:sid/cod`, `POST /api/checkout/sessions/:sid/cod/verify-otp`, `POST /api/checkout/sessions/:sid/switch-cod`, `GET /api/customer/addresses`, `POST /api/customer/addresses`, `DELETE /api/customer/addresses/:addrId` | None |
| `/order/return` | Customer | `ngr_order_sess` | `chunk-customer` | `en`/`te` | `POST /api/payments/:attemptId/poll-cashfree` | None |
| `/order/:id` | Customer | `?t=` (status/rating) + cookie (PIN) | `chunk-customer` | `en`/`te` | `GET /api/orders/:id/public-status`, `GET /api/orders/:id/pin`, `POST /api/orders/:id/reauth-wa`, `GET /api/orders/:id/receipt`, `POST /api/orders/:id/rating` | None (10s poll) |
| `/about`, `/contact`, `/privacy-policy`, `/terms`, `/refund-policy` | Public KYC | Public (Static Pre-Rendered HTML) | Static HTML | `en` | None (zero-JS Cashfree/Meta KYC bot crawlable) | None |
| `/staff/login` | Shared Staff | Public | `chunk-auth` | `en` | `POST /api/auth/staff/login`, `GET /api/auth/staff/me` | None |
| `/staff/change-pin` | Shared Staff | Any Staff JWT | `chunk-auth` | `en` | `POST /api/auth/staff/change-pin`, `POST /api/auth/staff/logout` | None |
| `/counter` | Counter ST-13 | `COUNTER` \| `ADMIN` | `chunk-counter` | `en` | `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/transition`, `POST /api/orders/:id/reprint`, `GET /api/riders/dispatchable`, `PATCH /api/riders/:id/duty`, `POST /api/refunds/:rid/execute`, `POST /api/refunds/:rid/manual-confirm`, `POST /api/admin/store/overrides`, `DELETE /api/admin/store/overrides/:id`, `PATCH /api/menu/items/:id/availability`, `PATCH /api/menu/variants/:id/availability`, `PATCH /api/menu/categories/:id/availability` | `counter` |
| `/counter/settlements` | Counter ST-13 | `COUNTER` \| `ADMIN` | `chunk-counter` | `en` | `GET /api/counter/settlements`, `POST /api/counter/settlements/ack` | `counter` |
| `/counter/menu` | Counter ST-13 | `COUNTER` \| `ADMIN` | `chunk-counter` | `en` | `GET /api/menu`, `PATCH /api/menu/items/:id/availability`, `PATCH /api/menu/variants/:id/availability`, `PATCH /api/menu/categories/:id/availability` | `counter` |
| `/counter/history` | Counter ST-13 | `COUNTER` \| `ADMIN` | `chunk-counter` | `en` | `GET /api/orders`, `POST /api/orders/:id/reprint` | `counter` |
| `/kot` | Kitchen ST-A18 *(Built Slice 3 — Phase-2 `KDS`)* | `KOT` \| `ADMIN` | `chunk-kot` | `en`/`te` | `GET /api/orders`, `POST /api/orders/:id/transition`, `POST /api/orders/:id/ack-cancel`, `GET /api/menu`, `PATCH /api/menu/items/:id/availability`, `PATCH /api/menu/variants/:id/availability`, `PATCH /api/menu/categories/:id/availability` | `kot` |
| `/delivery` | Delivery Boy | `DELIVERY_BOY` | `chunk-delivery` (Dexie) | `en`/`te` | `GET /api/delivery/assignments`, `PATCH /api/riders/:id/duty`, `POST /api/assignments/:aid/start-handover`, `POST /api/assignments/:aid/confirm-cash`, `POST /api/assignments/:aid/doorstep-qr`, `POST /api/assignments/:aid/switch-cash`, `POST /api/assignments/:aid/submit-otp`, `POST /api/assignments/:aid/complete-offline-handover`, `POST /api/assignments/:aid/request-failure`, `POST /api/assignments/:aid/report-revoked-cash`, `POST /api/payments/:attemptId/poll-cashfree` | `delivery` |
| `/delivery/history` | Delivery Boy | `DELIVERY_BOY` | `chunk-delivery` | `en`/`te` | `GET /api/delivery/history` | `delivery` |
| `/admin` | Admin | `ADMIN` | `chunk-admin` | `en` | `GET /api/orders`, `GET /api/admin/reports/daily-ledger`, `GET /api/admin/health` | `admin` |
| `/admin/menu` | Admin | `ADMIN` | `chunk-admin` | `en` | `GET /api/menu`, `POST /api/admin/menu/categories`, `PATCH /api/admin/menu/categories/:id`, `DELETE /api/admin/menu/categories/:id`, `POST /api/admin/menu/items`, `PATCH /api/admin/menu/items/:id`, `DELETE /api/admin/menu/items/:id`, `POST /api/admin/menu/items/:id/variants`, `PATCH /api/admin/menu/variants/:id`, `DELETE /api/admin/menu/variants/:id`, `POST /api/admin/menu/:id/image`, `POST /api/admin/menu/bulk-import` | `admin` |
| `/admin/zones` | Admin | `ADMIN` | `chunk-admin-map` (Leaflet) | `en` | `GET /api/zones`, `POST /api/admin/zones`, `PATCH /api/admin/zones/:id` | None |
| `/admin/hours` | Admin | `ADMIN` | `chunk-admin` | `en` | `GET /api/store/availability`, `PUT /api/admin/store/schedules`, `PUT /api/admin/store/date-overrides/:dateIst`, `POST /api/admin/store/overrides`, `DELETE /api/admin/store/overrides/:id` | `admin` |
| `/admin/staff` | Admin | `ADMIN` | `chunk-admin` | `en` | `GET /api/admin/staff`, `POST /api/admin/staff`, `PATCH /api/admin/staff/:id`, `POST /api/admin/staff/:id/deactivate`, `POST /api/admin/device-tokens`, `DELETE /api/admin/device-tokens/:id` | None |
| `/admin/reports` | Admin | `ADMIN` | `chunk-admin` | `en` | `GET /api/admin/reports/daily-ledger`, `GET /api/admin/reports/gst-export`, `GET /api/admin/settings`, `PUT /api/admin/settings`, `POST /api/admin/customers/:id/anonymize` | None |
| `/admin/ratings` | Admin | `ADMIN` | `chunk-admin` | `en` | `GET /api/admin/ratings` | None |
| `/admin/health` | Admin | `ADMIN` | `chunk-admin` | `en` | `GET /api/admin/health`, `GET /api/healthz`, `GET /api/readyz` | `admin` |

---

## 4. Viewport Ergonomics & Concrete Portal Layouts (`D3-03`)

### 4.1 Customer Portal (`/` & `/order/:id` — `360px` Mobile-First)
* **Top Bar (`52px` sticky):** Restaurant wordmark, live ETA pill (`35–45 mins`), `EN | తెలుగు` toggle pill. When closed (`CLOSING_SOON` / `CLOSED_*` / `FORCE_CLOSED`), an un-dismissible charcoal banner pins directly beneath (`Store Closed — Next Shift: 18:30 IST`) and disables all checkout CTAs while keeping menu browsing 100% open.
* **Menu Controls:** Sticky `Veg Only` switch + instant search input + horizontal category tabs. Dish cards show FSSAI SVG mark, `600×400` lazy WebP thumbnail, dish name (`name_te || name`), `"Starts at ₹X"`, and `ADD` button. Items with `1` `'Standard'` variant add immediately; multi-portion items open a clean bottom sheet radio selector (`Single ₹220`, `Full ₹340`, `Family Pack ₹620`).
* **Sticky Bottom Cart Bar:** Shows live MOV / Free-Delivery progress (`"Add ₹49 more to order (Min ₹149)"` → `"Add ₹120 more for FREE delivery (₹399+)"` → `"FREE Delivery Unlocked ✓"`).
* **Checkout Drawer (`DETAILS` → `PAYMENT_METHOD`):**
  * Saved address pills (up to 3 for `ngr_cust_sess` returning users) + Nalgonda landmark-first inputs (`House/Flat No`, `Colony / Street`, mandatory `Landmark`, locality picker + optional `Use My GPS` button).
  * `special_instructions` textarea (`150` char counter) + unchecked DPDP Rule 3 consent checkbox (localized `en`/`te`).
  * Payment Selector: UPI Primary CTA (`Pay ₹X via UPI` — Cashfree JS SDK). COD card shows `"Cash / Doorstep UPI"` when `total_paise <= 150000` (if no valid `ngr_cust_sess`, tapping triggers Cloudflare Turnstile + `returning_cod_otp` flow; first-time users receive a clean *"First orders require UPI — COD unlocks after your first delivery"* prompt without leaking prior phone history).
* **Order Tracker (`/order/:id?t=`):** Renders `public_stage` from `GET /api/orders/:id/public-status?t=` (Decision `2B`): in **Day-0 `PRINTER_KOT`** mode, internal `ORDER_PLACED`, `EXCEPTION_REVIEW`, and `KOT_PREPARING` all display as **`Order Received`** (`ORDER_RECEIVED`), jumping directly to **`Out for Delivery`** (`OUT_FOR_DELIVERY`) on `DISPATCHED` and **`Delivered`** (`DELIVERED`) on completion (3-step rail); in **Phase-2 `KDS`** mode, renders the full granular 5-step rail (`Order Received → Preparing → Packed → Out for Delivery → Delivered`). Includes separate cookie-gated **Delivery Handover PIN** card (with 1-tap *"Verify via WhatsApp"* button if WebView dropped cookies), **"View / Print Bill"** modal (`GET /api/orders/:id/receipt`), and inline **Rate Your Order** card (`1–5★` + quick tags + note) when `DELIVERED` within 7 days.

### 4.2 Counter ST-13 (`/counter` — `1366×768` Alongside Petpooja)
* **Pinned Top Alert & Control Strip (`48px`):**
  * **Dual-Printer Health Pills:** Persistent **`BILL: ONLINE | KOT: ONLINE`** pills (color-coded green `ONLINE`, amber `PAPER_OUT`/`COVER_OPEN`, red `OFFLINE`).
  * **Persistent 1-Tap `Quick OOS` Drawer Button:** Opens slide-over item/variant availability drawer directly from the `/counter` header so Counter staff disable sold-out dishes/variants in `<= 3s` without a kitchen KDS tablet.
  * Alert chips for `EXCEPTION_REVIEW`, `KOT_REJECT_REQUESTED` *(KDS)*, `KOT_EMERGENCY_FLAGGED` *(KDS)*, `WA_BILLING_BLOCKED` (`131042`), and quick `Store Hours Override` button.
* **Flashing RED `KOT_PRINT_ALERT` Banner (`E22b` / `E26`):** Pins directly below the header whenever any `KOT_SLIP` or `KOT_CANCEL_SLIP` fails or exceeds `90s` unprinted, displaying elapsed seconds + 1-tap **`Reprint KOT`** (`KITCHEN_KOT`) AND 1-tap **`Fallback Print KOT on Counter Printer`** (`target_printer_role = 'COUNTER_BILL'`).
* **3-Column Operational Board:**
  1. **New / Exceptions (`ORDER_PLACED`, `EXCEPTION_REVIEW`, `KOT_REJECT_REQUESTED`):** Live age timer (`3m` amber, `5m` red), `Accept & Print KOT` (`PRINTER_KOT` → `KOT_PREPARING`) / `Accept → KDS` (`KDS` → `KOT_SENT`) and `Reject` buttons (Prepaid reject triggers immediate 1-click refund bar).
  2. **Kitchen / Preparing (`KOT_PREPARING`; plus `KOT_SENT`/`KOT_ACCEPTED` in `KDS`):**
     * *In `PRINTER_KOT` Mode (Decision `3A`):* Shows **`KOT Printed HH:MM`** pill (`kot_printed_at`) or amber/red print status, **direct 1-tap On-Duty Rider chips (`Assign Rider & Print Bill` from `KOT_PREPARING → DISPATCHED`)**, `Reprint KOT` / `Print on Counter` (`E26`), and `Cancel Override` button (opens modal with **mandatory checkbox**: *"I have verbally confirmed with Kitchen to STOP COOKING `NLG-...`"* sending `verbal_kitchen_stop_confirmed: true`).
     * *In `KDS` Mode:* Read-only cook progress + `Cancel Override` button.
  3. **Ready & Dispatched (`KOT_PACKED` [KDS], `DISPATCHED`):** 1-tap On-Duty Rider chips (`Ravi (2)`, `Suresh (4) ⚠`, `Kiran (5 FULL)`). Includes all 6 Rider Allocation Fallback modals: *"No riders marked On-Duty → Show Off-Duty → Mark On-Duty & Assign"*, `409 RIDER_OFF_DUTY` override modal, `E5` mandatory Custody Gate checkbox, and `COUNTER_RECORD_CASH_AND_OVERRIDE` (dead rider phone).
* **Sub-Views:** `/counter/settlements` (rider batch cash tally + mandatory `discrepancy_note` on shortage), `/counter/menu` (full 1-tap category/item/variant toggles), `/counter/history` (today's closed orders + 1-tap `Reprint`).

### 4.3 Kitchen KDS ST-A18 (`/kot` — `18.5" 1366×768` Touch Kiosk — Built in Slice 3 / Held for Phase-2 Activation `kitchen_mode = 'KDS'`)
* Top bar: `EN | తెలుగు` toggle, live clock, `Item Availability` drawer button, and full-width `TAP SCREEN TO ARM KITCHEN AUDIO` banner whenever `AudioContext.state === 'suspended'` (`RT-12`).
* Card Grid (3 columns, `>= 64×64 px` buttons, `16 px` spacing, `22 px` bold quantities + prominent `[Family Pack]` variant pills):
  * `KOT_SENT`: `[ACCEPT]` (green) / `[REQUEST REJECT]` (amber).
  * `KOT_ACCEPTED` / `KOT_PREPARING`: `[START COOKING]` → `[MARK PACKED]` (starts 5-second local progress bar with `[UNDO]` / `[CONFIRM NOW]`; auto-aborted immediately on SSE `CANCELLED_BY_COUNTER`, `RT-13`) + non-terminal `[FLAG EMERGENCY]`.
  * `CANCELLED_BY_COUNTER` (`kds_cancel_acked_at IS NULL`): Full-card flashing crimson overlay **`CANCELLED — STOP COOKING [ACKNOWLEDGE]`** (`రద్దు చేయబడింది — వండటం ఆపండి [సరే]`) with looping buzzer until tapped (`POST /api/orders/:id/ack-cancel`).

### 4.4 Delivery Boy (`/delivery` — `360px` Outdoor Sunlight PWA)
* Top bar: `EN | తెలుగు` toggle, **`ON DUTY` / `OFF DUTY`** switch, today's Cash-in-Hand chip (`Cash Owed: ₹1,240`).
* Active Bag Cards: Huge `display_code` (`NLG-261210-042`), bold `area_tag` (`RAMAGIRI`), 1-tap `Call Customer` + `Google Maps` pin link, and unmistakable WCAG AAA payment banner (`✓ PREPAID — DO NOT COLLECT` solid green vs. `₹ COLLECT ₹423 (CASH / QR)` hatched amber).
* Linear Doorstep Wizard:
  1. `START_HANDOVER`
  2. *(COD only)* Choose **`Collected Exact Cash ₹423`** OR **`Show Cashfree Dynamic QR`** (renders QR + manual `Check Payment Status` + `Switch to Cash` button).
  3. 4-digit large PIN keypad (`>= 56×56 px` keys) with remaining attempts (`5` max) and `OTP_LOCKED` state (*"Contact Counter for PIN resend or voice override"*).
* Offline Queue: Persistent yellow `OFFLINE — N ACTIONS QUEUED` bar; on signal restore, flushes `complete-offline-handover` atomically. If `409 ASSIGNMENT_REVOKED`, locks card red with 1-tap `Report Cash Taken Before Revoke`.

### 4.5 Admin (`/admin` — `1280px+` Desktop/Tablet)
* Left navigation rail (`Dashboard`, `Menu`, `Zones`, `Hours`, `Staff`, `Reports & GST`, `Ratings`, `System Health`).
* `/admin/menu`: Category/Item/Variant editor + browser `<canvas>` WebP resize (`600×400 < 35 KB`) + `Bulk Import JSON` uploader validating `menu_import_template.json`.
* `/admin/hours`: 7-day recurring split-shift + midnight-crossing visual timeline, Date/Holiday overrides, and preset manual overrides (`Close 1h`, `Close 2h`, `Close Until Tomorrow`, `Force Open 1h`).
* `/admin/reports`: Gross vs. Net Cashfree ledger, Rider Short-Cash Discrepancy table, Date-Range GST CSV export, `store_settings` Tax/FSSAI/Legal + **`Kitchen Mode` (`PRINTER_KOT` | `KDS`) toggle** (displays live warning banner showing active order count honoring frozen `orders.kitchen_mode_snapshot` during a mid-shift switch), and DPDP Customer Anonymize tool.

---

## 5. Mandatory 7-State UI Matrix Across All 5 Portals (`D3-02`)

| UI State | Customer (`/`, `/order/:id`) | Counter (`/counter`) | Kitchen KDS (`/kot`) | Delivery Boy (`/delivery`) | Admin (`/admin`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Loading / Skeleton** | Shimmer cards matching exact dish height (`0` CLS) | 3-column board skeleton | 3-card KDS skeleton | Bag card skeleton | KPI + table skeleton |
| **2. Empty** | *"No dishes match your filter"* + `Clear Filters` button | *"No active orders — Ready for rush"* | *"Kitchen clear — Waiting for KOT"* | *"No assigned deliveries — You are On-Duty"* | *"No records for selected date range"* |
| **3. Populated** | Sticky cart bar + live ETA + category scroll | Live 3-col board + timers + rider chips | Active cook cards + `5s` commit bar | Color-coded bag cards + Doorstep Wizard | Full CRUD tables + KPI strip |
| **4. Validation / Business Error** | Inline field errors; amber OOS highlight with `Remove Unavailable`; MOV progress bar | Toast + modal with exact recovery CTA (`409` CAS auto-refreshes state) | Red inline toast (`409` auto-syncs card) | Inline PIN error (`3 tries left`); `422 INVALID_OTP_CASH_RECORDED` moves straight to PIN step; `409 ASSIGNMENT_REVOKED` red card | Field-level Zod validation summary |
| **5. Network Offline** | Charcoal top banner *"No internet — Check connection"* + checkout disabled | Red banner *"Offline — Reconnecting..."* + disable mutations | Charcoal banner *"Wi-Fi Lost — Reconnecting..."* | Yellow **`OFFLINE — NO SIGNAL`** banner; Cash+OTP queues in Dexie.js | Read-only banner; disable saves |
| **6. Stale SSE (`>10s` / `>25s`)** | N/A (10s HTTP poll on `/order/:id` shows *"Last updated Xs ago"* + `Refresh`) | `>25s` gap shows amber **`Live Sync Delayed — Tap to Refresh`** + auto `Last-Event-ID` reconnect | `>25s` gap shows amber banner + auto-reload watchdog at `60s` (`RT-12`) | `>10s` gap (after `5s` `visibilitychange` grace, `RT-13`) shows offline banner + `Check Payment Status` button | `>25s` gap shows amber sync pill + manual `Sync Now` |
| **7. Closed Store / Maintenance** | Charcoal banner *"Store Closed — Next Shift: HH:MM IST"*; menu read-only, checkout locked | Top pill `STORE CLOSED` (or `FORCE CLOSED until HH:MM`) + `Resume Open` button | Calm `STORE CLOSED` footer pill; active in-flight KOTs remain actionable | Active bags remain completable; header notes store closed | Red override banner + `Clear Override` button |

---

## 6. Audio, Vibration & PWA Manifest Specification (`D3-04`)

### 6.1 Audio & Haptic Feedback Matrix

| Event | Portal | Audio / Haptic Behavior | Escalation / Stop Rule |
| :--- | :--- | :--- | :--- |
| **New Order (`ORDER_PLACED`)** | Counter ST-13 | 2-tone chime (`chime_new.wav`, 1.2s) via Go WASAPI + Win32 pill | Repeats every 60s; switches to urgent alarm at `3m` amber / `5m` red (`E1`) |
| **`EXCEPTION_REVIEW` / `KOT_PRINT_ALERT` (`>90s`, `E22b`) / `KOT_REJECT_REQUESTED` / `KOT_EMERGENCY`** | Counter ST-13 | Urgent 3-pulse siren (`alarm_urgent.wav`, 2.0s) + flashing red Win32 pill (`kotPrintAlertCount`) | Repeats every 30s until Counter acts or reprints/falls back (`E26`) |
| **New KOT (`KOT_SLIP` Day-0 / `KOT_SENT` Phase-2)** | `KITCHEN_KOT` / ST-A18 | Day-0: Printer internal `ESC B` 3-beep buzzer (`0x1B 0x42 0x03 0x02`); Phase-2 KDS: `kot_bell.wav` (1.0s) | Day-0: fires on print; Phase-2: plays on arrival + `3m` unaccepted |
| **`CANCELLED_BY_COUNTER`** | `KITCHEN_KOT` / ST-A18 | Day-0: `KOT_CANCEL_SLIP` `ESC B` 5-beep buzzer (`0x1B 0x42 0x05 0x03`) + Counter verbal stop; Phase-2 KDS: `kot_cancel.wav` loop | Day-0: fires on cancel slip; Phase-2: loops until `[ACKNOWLEDGE]` |
| **New Bag Assigned (`DISPATCHED`)** | Delivery Boy | `navigator.vibrate([200, 100, 200])` + gentle ding | Single alert on arrival |
| **Doorstep QR Paid (`SETTLED_VIA_PG`)** | Delivery Boy | `navigator.vibrate([120, 60, 250])` + success chime | Unlocks 4-digit PIN keypad immediately (`< 200ms`) |

### 6.2 `manifest.webmanifest` & Non-Disruptive SW Update Policy

```json
{
  "name": "Nagaraju Restaurant Direct Delivery",
  "short_name": "Nagaraju",
  "start_url": "/",
  "scope": "/",
  "display": "standalone",
  "orientation": "portrait-primary",
  "background_color": "#F8FAFC",
  "theme_color": "#9A3412",
  "icons": [
    { "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable" }
  ]
}
```

* **Service Worker Safety (`v2.1.0 §9.1`):** Strictly **Network-First** for HTML navigation, **zero caching** of `/api/*` or `/order/*`, and non-disruptive update toast (`"Update ready — Tap to refresh"`). The app **never** calls `window.location.reload()` automatically while a customer is in checkout/payment or a rider is inside the Doorstep Wizard.
