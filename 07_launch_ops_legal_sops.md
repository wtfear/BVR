# Launch Operations, Hardware BOM, Legal Copy & Laminated Staff SOPs (v2.1.0)

## 1. Document Metadata & Scope

* **Project:** Nagaraju Restaurant Direct-Delivery System (`wtfear/BVR`)
* **Location:** Near Shivaji Statue, Nalgonda, Telangana (`Asia/Kolkata`, IST)
* **Document Version:** `v2.1.0` (Synchronized with `v2.1.0` Dual-Mode Kitchen `PRINTER_KOT`/`KDS` & 4-Printer ST-13 Pivot — Domain 7 `D7-01`–`D7-04`)
* **Date:** 10 December 2026
* **Authority Alignment:** Strictly aligned with frozen `v2.1.0` (`D-01`–`D-11`, `RT-01`–`RT-19`, `E1`–`E26`), `docs/01_PRD.md`, `docs/02_NFR_COMPLIANCE.md`, `docs/04_API_CONTRACTS.md`, and `docs/06_DEPLOYMENT_SECOPS_QA.md`.

---

## 2. Merchant Onboarding, KYC & Critical-Path Launch Tracker (`D7-01`)

### 2.1 Nagaraju Restaurant Owner Document Collection Checklist

Collect **all 9 items** before T-14 so Cashfree KYC and Meta Business Verification run in parallel with Slice 1–3 coding:

| # | Document / Asset | Required For | Verification Trap to Avoid |
| :---: | :--- | :--- | :--- |
| **1** | **GST Registration Certificate** (or written CA confirmation of Composition / Unregistered status) | Cashfree KYB + `store_settings.tax_config.gst_mode` | Confirm **Regular 5% (no ITC)** vs. **Composition** with CA before Go-Live |
| **2** | **14-Digit FSSAI License PDF** (Active, Nalgonda premises) | Cashfree KYB + Mandatory website footer & 80mm thermal bill | Expired license blocks Cashfree activation and violates FSSAI 2022 Order |
| **3** | **Business / Proprietor PAN Card** | Cashfree KYB & Meta Business Verification | Legal name on PAN **must match** `{{MERCHANT_LEGAL_NAME}}` on `/about` verbatim |
| **4** | **Cancelled Current-Account Cheque / Bank Statement** | Cashfree T+1 Settlement Payouts | Account holder name must match PAN/GST entity |
| **5** | **Proprietor Aadhaar (Mobile Linked) / CKYC** | Cashfree Authorized Signatory Aadhaar OTP KYC | Keep proprietor phone handy for instant Aadhaar OTP / Video KYC |
| **6** | **Registered Nalgonda Premises Proof** (Electricity Bill / Rent Agreement) | Meta Business Manager + Cashfree address check | Address must match `Near Shivaji Statue, Nalgonda` on `/contact` |
| **7** | **Domain DNS Access (`nagarajurestaurant.in`)** | Cloudflare Free Proxy + R2 `media.*` + SPF/DKIM | Move nameservers to Cloudflare by T-10 |
| **8** | **Dedicated WABA Mobile SIM** (New prepaid/postpaid number) | Meta WhatsApp Cloud API | **TRAP:** Number MUST NOT be active on personal WhatsApp or WA Business App |
| **9** | **Meta Prepaid Billing Card / UPI Mandate** (`>= ₹2,000` initial top-up) | Live Utility/Auth WA sends | Prevents `131042` billing freeze on Day 1 |

### 2.2 T-14 to T-0 Critical-Path Lead-Time Schedule

| Day | Milestone | Owner | Blocking Dependency |
| :---: | :--- | :--- | :--- |
| **T-14** | Collect 9 owner KYC docs; order Hardware BOM; buy dedicated WABA SIM | Founder + Owner | None |
| **T-12** | Deploy static pre-rendered KYC pages (`/about`, `/contact`, `/privacy-policy`, `/terms`, `/refund-policy`) on `order.nagarajurestaurant.in` | Engineering | Domain DNS on Cloudflare |
| **T-11** | Submit **Cashfree Production KYC** (3–5 business days) & **Meta Business Verification + 8 WA Templates** (3–7 business days) | Founder | Live static KYC pages + Owner docs |
| **T-07** | Provision AWS Lightsail + RDS PG16 (`ap-south-1a`) + Cloudflare WAF/R2 (`docs/06_DEPLOYMENT_SECOPS_QA.md §2`) | DevOps | AWS & Cloudflare accounts |
| **T-05** | Confirm Cashfree KYC Approved (lock Transaction TTL = `10m` in Dashboard) + all 8 Meta WA Templates `APPROVED` | Founder | Cashfree + Meta review |
| **T-03** | Ingest real Nalgonda menu via `menu_import_template.json`; run **10 Owner UAT Scripts** on Staging (`06_DEPLOYMENT §4.2`) | Founder + Owner | Real menu + Staging live |
| **T-01** | Install 8-port Gigabit switch, **2 dedicated 80mm LAN `:9100` printers** (`COUNTER_BILL` `.200` + `KITCHEN_KOT` `.201` w/ buzzer & color tape), Cat6 kitchen run, Counter 1kVA UPS + Kitchen 600VA UPS, Dual-WAN router, ST-13 Go Print Agent; laminate SOP cards | On-Site Ops | Hardware delivered |
| **T-0** | Execute **16-Point Day-0 `PRINTER_KOT` Commissioning Gate** (`v2.1.0 §10.6.1`) + place Table/Parcel QR standees live | Founder + Staff | `16/16` binary pass |

### 2.3 Copy-Paste Meta WABA Template Submission Table (All 8 Exact `v2.1.0` Templates)

Submit all 8 templates in Meta Business Manager (`en` language, realistic Nalgonda sample variables, zero promotional phrasing):

| # | Exact Template Name | Meta Category | Exact Body Wording & Button | Realistic Sample Values for Meta Review | Approval Guard / Risk Note |
| :---: | :--- | :---: | :--- | :--- | :--- |
| **1** | `order_confirmed_prepaid` | `UTILITY` | `Payment of ₹{{1}} received for Nagaraju Restaurant order {{2}}. Our counter is confirming your items now.` + URL Button (`Track Order`: `https://order.nagarajurestaurant.in/order/{{1}}`) | `{{1}}=423`, `{{2}}=NLG-261210-042`, URL=`019b-id?t=sample` | Pure payment receipt |
| **2** | `order_placed_cod` | `UTILITY` | `Your COD order {{1}} (₹{{2}}) at Nagaraju Restaurant has been received and sent to our counter.` + URL Button (`Track Order`) | `{{1}}=NLG-261210-043`, `{{2}}=340` | Pure order receipt |
| **3** | `order_status_cancelled_refund` | `UTILITY` | `Update on order {{1}}: {{2}}. {{3}}` | `{{1}}=NLG-261210-042`, `{{2}}=Order could not be fulfilled`, `{{3}}=Full refund of ₹423 has been initiated to your original payment method.` | Covers all `D-01` WA #2 cancellations, late captures, duplicate QR |
| **4** | `out_for_delivery_dispatch` | `UTILITY` | `Order {{1}} is packed and out for delivery with {{2}} ({{3}}). Please share Delivery Handover Code {{4}} with the rider upon receiving your order.` | `{{1}}=NLG-261210-042`, `{{2}}=Ravi`, `{{3}}=+919000000004`, `{{4}}=4821` | **Omit word "OTP"** so Meta keeps this `UTILITY` (not `AUTHENTICATION`) |
| **5** | `order_delivered_feedback` | `UTILITY` | `Your Nagaraju Restaurant order {{1}} has been delivered. Please rate your delivery experience using the link below.` + URL Button (`Rate Order`) | `{{1}}=NLG-261210-042`, URL=`019b-id?t=sample` | **Zero promo/compliment words**; if Meta classifies `MARKETING`, accept `+₹0.85/order` or disable WA #4 and rely on `/order/:id` |
| **6** | `delivery_boy_assigned` | `UTILITY` | `New delivery assigned: {{1}} ({{2}}). Payment: {{3}}. Open /delivery app to begin.` | `{{1}}=NLG-261210-042`, `{{2}}=Ramagiri`, `{{3}}=COD ₹423` | Internal staff dispatch alert |
| **7** | `counter_offline_alert` | `UTILITY` | `Alert: Counter ST-13 print agent offline for {{1}}s. Open https://order.nagarajurestaurant.in/counter on mobile to manage live orders.` | `{{1}}=45` | `E19` Counter failover alert |
| **8** | `returning_cod_otp` | `AUTHENTICATION` | Meta preset Copy-Code template: `{{1}} is your verification code. For your security, do not share this code.` (5m expiry) | `{{1}}=619204` | Strict `D-04` returning-customer COD unlock |

---

## 3. Nalgonda Hardware Procurement BOM & Physical QR Print Specs (`D7-02`)

### 3.1 Hardware Procurement BOM (Day-0 `PRINTER_KOT` Dual-Printer + Phase-2 Optional KDS)

| Item | Mandatory Technical Specification | Trap to Avoid | Est. CapEx (INR) |
| :--- | :--- | :--- | :---: |
| **Counter 80mm LAN Printer (`COUNTER_BILL`)** | **RJ45 Ethernet LAN (`TCP :9100`)** ESC/POS auto-cutter (`192.168.1.200`, e.g., Epson TM-T82III LAN / Posiflex PP-8806 LAN / Everycom EC-80W LAN) | **NEVER** buy USB-only or Bluetooth-only (breaks ST-13 raw `:9100` & Petpooja Windows Spooler isolation) | `₹8,500 – ₹12,500` |
| **Kitchen 80mm LAN Printer w/ Buzzer (`KITCHEN_KOT`)** | **2nd RJ45 Ethernet LAN (`TCP :9100`)** ESC/POS auto-cutter with **built-in audible `ESC B` buzzer** (`192.168.1.201`) | Verify native `ESC B` (`0x1B 0x42`) buzzer support before purchase so cooks hear every KOT & Cancel slip over exhaust hoods | `₹9,000 – ₹13,000` |
| **8-Port Unmanaged Gigabit Ethernet Switch** | Metal-body 8-port Gigabit switch (TP-Link TL-SG108 / D-Link DGS-108) connecting ST-13 + `COUNTER_BILL` + `KITCHEN_KOT` + Petpooja LAN printer(s) off the Dual-WAN router | Router's 4 LAN ports run out once 4 printers + ST-13 are cabled | `₹1,800 – ₹2,400` |
| **Cat6 Ethernet Run to Kitchen + Color-Coded Tape** | Shielded Cat6 patch cable (Counter switch → Kitchen `KITCHEN_KOT`) + high-visibility **bright orange/green tape** on `KITCHEN_KOT` chassis & lid | Prevents cooks from confusing Direct Delivery KOT slips with Petpooja dine-in KOT slips | `₹800 – ₹1,200` |
| **Counter 1kVA UPS + Dedicated 600VA Kitchen UPS** | APC Back-UPS `BX1100C-IN` (1kVA Counter: ONT + Router + Switch + ST-13 + `COUNTER_BILL`) **+ APC `BX600C-IN` (600VA Kitchen: dedicated to `KITCHEN_KOT`)** | Without a dedicated 600VA Kitchen UPS, a 2-second mains blip drops mid-rush KOT prints | `₹6,200 + ₹3,100` |
| **80mm Thermal Paper Rolls** | 80mm × 80m BPA-free thermal paper (1 box = 50 rolls, shared by both printers) | Avoid 58mm narrow rolls (breaks 48-column receipt & KOT layouts) | `₹2,200` |
| **Dual-WAN / 4G Failover Router + Prepaid SIM** | TP-Link ER605 / Archer MR600 with static DHCP MAC leases (`.200` & `.201`) + Airtel/Vi 4G failover SIM (`10–30s` switchover) | Do not use Jio SIM as failover for JioFiber | `₹4,500 – ₹6,500` + `₹300/mo` |
| **Statutory Rider Photo ID Cards + Bags** | Laminated Photo ID cards showing rider photo, unique ID, and **Nagaraju Restaurant 14-digit FSSAI License No.** + 4 insulated thermal bags | Required by FSSAI Jul 2024 exemption order for own-fleet riders | `₹2,800` |

* **Phase-2 Optional KDS BOM (Only when flipping `store_settings['kitchen_mode'] = 'KDS'`):** **Fully Kiosk Browser PLUS License** (`₹850` one-time) for the existing Scantech ST-A18 Android 11 kitchen display (removes watermark & enables unattended boot lock).

### 3.2 Table & Parcel QR Standee / Sticker Print Specification

* **Target URLs:** Table standees → `https://order.nagarajurestaurant.in/?src=table`; Parcel box stickers → `https://order.nagarajurestaurant.in/?src=parcel`.
* **QR Print Hygiene:** Error Correction Level **`H` (30%)**, minimum printed QR module area **`>= 3.5 × 3.5 cm`** (4mm quiet white border), high-contrast matte lamination (zero glare under tubelights).
* **Bilingual Print Copy:**
  * Headline (EN): `Order Direct from Nagaraju Restaurant — Fast Delivery in Nalgonda!`
  * Headline (TE): `నాగరాజు రెస్టారెంట్ నుండి డైరెక్ట్ ఆర్డర్ చేయండి — తక్కువ ధర, వేగవంతమైన డెలివరీ!`
  * Footer: `Scan with Phone Camera / Google Lens • FSSAI Lic: {{MERCHANT_FSSAI}}`

---

## 4. Production-Ready Legal & Compliance Copy Pack (`D7-03`)

*Advisory Note: Have Nagaraju Restaurant's proprietor, Chartered Accountant (GST regime), and legal counsel review these 5 statutory pages before switching Cashfree live.*

`scripts/prerender-kyc.mjs` hydrates `{{MERCHANT_LEGAL_NAME}}`, `{{MERCHANT_ADDRESS}}`, `{{MERCHANT_FSSAI}}`, `{{MERCHANT_GSTIN}}`, `{{SUPPORT_PHONE}}`, `{{SUPPORT_EMAIL}}`, and `{{GRIEVANCE_OFFICER_NAME}}` at build time into static zero-JS HTML files.

### 4.1 `/about` — About Us
> **{{MERCHANT_LEGAL_NAME}}** operates our direct online food delivery portal (`order.nagarajurestaurant.in`) directly from our kitchen at **{{MERCHANT_ADDRESS}}**. Every order is prepared fresh in-house and delivered directly by our own Nalgonda delivery team without third-party aggregator markups.
> **Regulatory Registration:** FSSAI License No. `{{MERCHANT_FSSAI}}` | GSTIN: `{{MERCHANT_GSTIN}}`.

### 4.2 `/contact` — Contact & Grievance Redressal
> **Business Name:** {{MERCHANT_LEGAL_NAME}}
> **Kitchen & Registered Address:** {{MERCHANT_ADDRESS}}
> **Order Support Phone:** {{SUPPORT_PHONE}} (During active operating hours, IST)
> **Support Email:** {{SUPPORT_EMAIL}}
> **DPDP Act 2023 Grievance Officer:** {{GRIEVANCE_OFFICER_NAME}} — Email: `{{SUPPORT_EMAIL}}` | Phone: `{{SUPPORT_PHONE}}`. Data privacy and erasure requests are acknowledged within 48 hours and resolved within statutory timelines.

### 4.3 `/privacy-policy` — Privacy Policy (DPDP Act 2023 & Rules 2025)
> **{{MERCHANT_LEGAL_NAME}}** ("Data Fiduciary") collects only the personal data strictly necessary to fulfill your direct food delivery order: your name, 10-digit Indian mobile number (`+91`), delivery address/landmark, optional GPS pin, and order history.
> **Purpose & Consent (DPDP Rule 3):** Your data is used exclusively to prepare and deliver your order, send transactional WhatsApp order updates and Delivery Handover PINs, process digital payments/refunds, and maintain statutory tax records. We never sell your personal data or send unsolicited marketing messages.
> **Data Processors:** Payments are processed securely by **Cashfree Payments India Pvt. Ltd.** (we never store UPI PINs or card details); transactional notifications are sent via **Meta Platforms (WhatsApp Cloud API)**; infrastructure is hosted in Mumbai (`ap-south-1`, AWS) behind Cloudflare.
> **Retention & Your Rights (DPDP Rules 6, 8 & 14):** Active customer PII is retained for up to 3 years from your last order; redacted security/access logs are retained for 1 year per DPDP Rule 6; anonymized tax invoice totals are retained for 6 years as mandated by Section 36 of the CGST Act, 2017. You may withdraw consent or request erasure/anonymization of your personal data anytime by contacting our Grievance Officer at `{{SUPPORT_EMAIL}}`.

### 4.4 `/terms` — Terms & Conditions
> By placing an order on `order.nagarajurestaurant.in`, you agree to these Terms with **{{MERCHANT_LEGAL_NAME}}** (`{{MERCHANT_ADDRESS}}`):
> 1. **Service Area & Hours:** Direct delivery is available exclusively within our active Nalgonda delivery zones during published IST operating shifts. Orders cannot be placed when the store is closed or during emergency closures.
> 2. **Pricing, MOV & Fees:** Menu prices are listed in Indian Rupees (`₹`) inclusive of applicable 5% restaurant GST (where registered under regular scheme). Minimum Order Value is **`₹149`** (excluding delivery fee). Standard delivery fee is **`₹25`**, waived automatically on item subtotals of **`₹399`** or above (subject to zone configuration). Maximum online order value is **`₹5,000`**.
> 3. **Payment Modes:** First-time customers must pay online via UPI/Cashfree (Prepaid-only). Returning customers with at least 1 completed delivery may unlock Cash on Delivery (cash or doorstep Cashfree Dynamic UPI QR) for orders up to **`₹1,500`** (maximum `1` active open COD order at a time).
> 4. **Handover PIN Condition:** Every delivery requires sharing the 4-digit **Delivery Handover PIN** (sent via WhatsApp and shown in your authenticated order tracker) with our rider upon receiving your order.
> 5. **Jurisdiction:** All disputes are subject to the exclusive jurisdiction of competent courts in **Nalgonda, Telangana**.

### 4.5 `/refund-policy` — Cancellation & Refund Policy (`D-07`, `D-08`, `RT-14`, `RT-16`)
> **1. Customer Cancellations:** Once the restaurant counter accepts and dispatches your order to the kitchen — typically within 2–3 minutes of placement — preparation begins immediately and customer-initiated cancellation is no longer available. For urgent pre-acceptance cancellation requests, please call our Counter immediately at `{{SUPPORT_PHONE}}`.
> **2. Automatic Full Refunds (100%):** A full 100% refund is automatically initiated to your original payment method via **Cashfree Payments** in all of the following cases:
> * Order rejected by our Counter (`COUNTER_REJECTED`) or cancelled by Counter due to item unavailability or kitchen emergency (`CANCELLED_BY_COUNTER`).
> * Payment captured after checkout expiry (`10`–`22` minutes), after switching to COD, or duplicate payment during doorstep QR-to-Cash switchback (`LATE_CAPTURED` / `DOORSTEP_DUPLICATE_QR`).
> * In-flight prepaid payment received after store closing hours that remains unaccepted for `90` minutes (`EXCEPTION_REVIEW` auto-refund).
> * Failed delivery caused by restaurant or rider fault (`DELIVERY_FAILED — RESTAURANT_OR_RIDER_FAULT`).
> **3. Customer-Fault Non-Delivery:** If a prepaid delivery fails because the customer provided an incorrect/unreachable address, did not answer repeated calls, or refused delivery at the doorstep (`CUSTOMER_FAULT`), the order is **not eligible** for an automatic refund (any exception is strictly at restaurant management's discretion).
> **4. Refund Settlement Timeline:** Standard Cashfree refunds are initiated immediately and reflect in your UPI bank account or card within **5–7 business days** (tracked with your bank RRN/ARN on your order status page).

---

## 5. Printable One-Page Laminated Staff SOP Cards (`D7-04`)

### Card 1 — Counter Staff SOP (ST-13 Windows PC Alongside Petpooja — Day-0 `PRINTER_KOT`)
1. **Morning Open (`11:15 IST`):** Check top-right floating alert pill is visible over Petpooja; confirm **BOTH** printer pills in `/counter` header are **GREEN (`BILL: ONLINE | KOT: ONLINE`)** and Windows speaker volume is **ON (not muted)**; verify active riders are marked **On-Duty**.
2. **New Order (`ORDER_PLACED`):** Chime + floating pill appears → click `/counter` → check items & area → click **`Accept & Print KOT`** (Prepaid orders **never** auto-reject; act within `3` minutes!). `KITCHEN_KOT` prints immediately with 3 beeps.
3. **Sold-Out Dish (`Quick OOS`):** Whenever Kitchen shouts an item is finished, click the **`Quick OOS`** button right on the `/counter` header and toggle off the dish/portion in 3 seconds.
4. **Red Alerts (`EXCEPTION_REVIEW` / `90s` `KOT_PRINT_ALERT`):**
   * *Exception:* Call customer → **`Accept & Print KOT`** or **`Reject & 1-Click Refund`**.
   * *Red `90s` KOT Print Alarm (`E22b`):* Check Kitchen printer paper/power → tap **`Reprint KOT`** OR tap **`Fallback Print KOT on Counter Printer`** (`E26`) and hand the slip to the kitchen immediately!
5. **1-Tap Dispatch (`KOT_PREPARING → DISPATCHED`, Decision `3A`):** As soon as packed food reaches the counter, tap an On-Duty rider chip (`Ravi (2)`). `COUNTER_BILL` auto-prints and WhatsApp #3 (with PIN) goes to the customer automatically. *(If 0 riders On-Duty → **"Show Off-Duty → Mark On-Duty & Assign"**; hard cap = `5` bags.)*
6. **Cancelling After KOT Print:** Shout/call Kitchen FIRST to stop cooking → tick the mandatory **"I have verbally confirmed with Kitchen to STOP COOKING"** checkbox → submit cancel (`KOT_CANCEL_SLIP` fires 5 loud beeps in kitchen if KOT already printed).
7. **Reassigning (`E5`) & Shift Cash Tally (`/counter/settlements`):** Only reassign after confirming food bag is physically back (Custody Gate). At shift close, count physical cash per rider (exclude Cashfree QR) → enter exact amount (+ mandatory note if short/excess) → click **`Acknowledge Shift Cash`**.

### Card 2A — Day-0 Live: Kitchen Staff SOP (Paper KOT Printer — English + తెలుగు)
* **Identify Direct Delivery Printer (`కలర్ టేప్ ప్రింటర్`):** Look for the **bright color-coded tape** on our dedicated Direct Delivery KOT printer (`192.168.1.201`). **Never mix** its slips with Petpooja dine-in slips!
* **Listen for 3 Beeps (`3 బీప్స్ — కొత్త ఆర్డర్`):** Every new online order prints with **3 loud beeps** and giant header **`*** DIRECT DELIVERY KOT ***`** (`డైరెక్ట్ డెలివరీ కొత్త ఆర్డర్`).
* **Check Quantity, Portion & Special Note (`పరిమాణం & నోట్`):** Read the bold portion (`[Single]` / `[Full]` / `[Family Pack]`) and boxed **`SPECIAL NOTE`** carefully (zero prices or customer phone appear on KOT slips). Cook and pack cleanly, then pass the bag + KOT slip to Counter for dispatch.
* **5 Loud Beeps = STOP COOKING (`5 బీప్స్ — వండటం ఆపండి!`):** If a slip prints with **5 loud beeps** and giant header **`*** CANCELLED — STOP COOKING ***`** (`రద్దు చేయబడింది — వండటం ఆపండి`) AND Counter calls out the `NLG-...` number → **STOP COOKING IMMEDIATELY** and confirm back to Counter!
* **Item Finished (`ఐటెమ్ అయిపోయింది`):** Shout immediately to Counter (*"Family Pack Biryani అయిపోయింది!"*) so Counter turns it off in 3 seconds using the **`Quick OOS`** button.

### Card 2B — Phase-2 Activation Appendix: Kitchen Staff SOP (ST-A18 KDS — English + తెలుగు)
*(Use this card ONLY after Owner/Admin flips `store_settings['kitchen_mode'] = 'KDS'` on `/admin`.)*
* **Language Toggle:** Tap **`EN | తెలుగు`** at top-right anytime. If red **`TAP SCREEN TO ARM KITCHEN AUDIO`** appears, tap anywhere once.
* **Step 1 — Accept (`కొత్త ఆర్డర్`):** New card chimes → check dish & portion (`[Single]`/`[Full]`/`[Family Pack]`) → tap **`ACCEPT` (`అంగీకరించండి`)** *(or **`Request Reject`** if OOS)*.
* **Step 2 — Cook & Pack (`వండటం → ప్యాక్`):** Tap **`START COOKING` (`వండటం ప్రారంభించండి`)** → **`MARK PACKED` (`ప్యాక్ అయింది`)** (5-second Undo bar; tap **`UNDO`** if mistake). Use **`Flag Kitchen Problem`** for mid-cook accidents.
* **STOP COOKING ALERT:** Flashing **SOLID RED `CANCELLED — STOP COOKING [ACK]` (`రద్దు చేయబడింది — వండటం ఆపండి [సరే]`)** + buzzer → **STOP COOKING IMMEDIATELY** and tap **`ACK`** (`సరే`).

### Card 3 — Delivery Boy SOP (Mobile PWA — English + తెలుగు)
* **Shift Start / End:** Tap **`EN | తెలుగు`** if preferred. Flip **`ON DUTY` (`డ్యూటీలో ఉన్నాను`)** at shift start and **`OFF DUTY`** when going home *(existing bags stay active until delivered)*.
* **Before Leaving Counter:** Match the **`NLG-...` Order Code** and **Area Tag** on your phone with the printed 80mm bill stapled to the bag.
* **Check Payment Badge (NEVER GUESS!):**
  * **SOLID GREEN `✓ PREPAID — DO NOT COLLECT` (`ముందే చెల్లించారు — డబ్బు తీసుకోవద్దు`):** Hand over food → ask for 4-digit PIN → enter PIN.
  * **HATCHED AMBER `₹ COLLECT ₹X (CASH / QR)` (`₹X వసూలు చేయండి`):** Collect payment **FIRST**, then enter PIN!
    * *Cash:* Take exact cash → tap **`Collected Exact Cash`**.
    * *Customer wants UPI:* Tap **`Show Cashfree QR`** → customer scans → wait for green beep (or tap **`Check Payment Status`**). If customer's UPI hangs and they pay cash instead, tap **`Switch to Cash`**!
* **4-Digit PIN (`4-అంకెల పిన్`):** Ask customer for their 4-digit Delivery Handover Code (`5` tries max). **Basement / Zero-4G Rule:** If screen shows yellow **`OFFLINE`**, double-check all 4 PIN digits carefully with the customer before leaving the doorstep—the app saves and syncs automatically once 4G returns!
* **Shift End:** Hand all collected cash to Counter and verify your cash total drops to `₹0` on `/delivery`.

### Card 4 — Owner / Admin SOP (`/admin`)
* **Daily (`2` mins):** Check `/admin/health` (DB, **both** `COUNTER_BILL` & `KITCHEN_KOT` `ONLINE`, Meta WA not blocked); check `/admin/ratings` and call back any **`<= 2★`** customer; review any red short-cash discrepancy rows.
* **Operating Hours & Holidays (`/admin/hours`):** Schedule festival holidays in advance; use `FORCE_CLOSED` (`1h`/`2h`/`Until Tomorrow`) during unexpected power/kitchen halts (never leave the store closed indefinitely—overrides auto-expire cleanly).
* **Menu & Prices (`/admin/menu`):** Update prices, add Telugu names (`name_te`), or upload WebP dish photos anytime; never delete old items (archive instead).
* **Weekly (Every Monday):** Export `/admin/reports/gst-export` CSV for your Chartered Accountant; verify Meta Business Manager prepaid balance is **`>= ₹2,000`**; verify Cashfree T+1 bank payouts match Net Prepaid + Doorstep UPI totals.
* **Monthly (1st of Month):** Run 1 test restore of the latest `nagaraju-backups` R2 dump (`v2.1.0 §10.3`) and review active rider list (`/admin/staff`) to deactivate any departed staff immediately.

### Card 5 — L1 Non-Technical Emergency Troubleshooting Card (Tape Next to ST-13)

| # | Problem | 3-Step Instant Fix |
| :---: | :--- | :--- |
| **1** | **Counter Bill or Kitchen KOT Printer Red Light / Paper Out / Offline (`E22b` / `E26`)** | 1. Check which pill is red (`BILL` `.200` vs `KOT` `.201`); reload fresh 80mm roll (shiny side up) & snap cover firmly. 2. **If `KITCHEN_KOT` is dead mid-rush:** click **`Fallback Print KOT on Counter Printer`** (`E26`) on the red banner immediately and walk the slip to kitchen. 3. Check 8-port Gigabit switch LEDs & 600VA Kitchen UPS power plug. |
| **2** | **JioFiber Internet Cut** | 1. Wait `20` seconds for Dual-WAN router to auto-switch to 4G SIM. 2. If still offline after `45s`, open `order.nagarajurestaurant.in/counter` on mobile 4G using the WhatsApp alert link. 3. Never power-off ST-13 or the 8-port switch. |
| **3** | **Power Cut / UPS Beeping** | 1. Counter 1kVA UPS + Kitchen 600VA UPS keep Router + Switch + ST-13 + both printers running for `20–30` mins. 2. Finish active orders; if power stays out `>15m`, set `FORCE_CLOSED (2h)` in `/counter`. 3. When power returns, ST-13 auto-boots cleanly into Go Agent + `/counter` in `< 45s`. |
| **4** | **Customer Didn't Receive WhatsApp PIN** | 1. Ask customer to check `/order/:id` tracker page (PIN shows there if ordered on same phone). 2. On `/counter`, click **`Resend PIN`** (`max 3` times). 3. If WhatsApp is down (`WA_BILLING_BLOCKED`), call customer by phone to confirm delivery and click **`Manual Override (Voice Verified)`**. |
| **5** | **Rider Phone Battery Died After Taking Cash** | 1. Call customer from Counter phone to confirm they received food and paid cash. 2. Open order on `/counter` → click **`Record Cash & Voice Override`** (`COUNTER_RECORD_CASH_AND_OVERRIDE`). 3. Cash is automatically added to that rider's end-of-shift tally. |
| **6** | **Customer Paid Both Doorstep QR and Cash** | 1. Do **NOT** refund cash from the till. 2. The system detects the duplicate QR automatically (`LATE_CAPTURED`) and triggers an automatic Cashfree refund to the customer's bank (`5–7` business days) + sends WhatsApp #2 confirmation. |
| **7** | **Petpooja Covering Alerts or No Chime Sound** | 1. Check Windows taskbar speaker icon is **unmuted** and volume `>= 70%`. 2. Open `http://127.0.0.1:9191` on ST-13 to verify Print Agent status and click **`Test Print`**. 3. If agent stopped, restart Windows (auto-launches in Session 1). |
| **8** | **Store Accidentally Left Closed During Rush** | 1. Open `/counter` → click **`Clear Override`** on the red top banner (or trigger `FORCE_OPEN`). 2. Customer QR menu unlocks checkout immediately within `1` second. |
