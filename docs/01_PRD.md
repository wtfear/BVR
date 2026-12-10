# Product Requirements Document (PRD) & Business Logic Specification (v2.1.0)

## 1. Document Metadata, Authority Hierarchy & Explicit v1 Non-Goals

* **Project:** Nagaraju Restaurant Direct-Delivery System (`wtfear/BVR`)
* **Location:** Near Shivaji Statue, Nalgonda, Telangana (`Asia/Kolkata`, IST)
* **Document Version:** `v2.1.0` (Synchronized with `v2.1.0` Dual-Mode Kitchen `PRINTER_KOT`/`KDS` Pivot — Locked Founder Decisions `Q1`–`Q7` & `1A`/`2B`/`3A`/`4A`)
* **Date:** 10 December 2026
* **Status:** Build-Ready Pre-Code Baseline
* **Authority Hierarchy (Zero Drift):**
  * `docs/canonical/nagaraju_delivery_state_machines_v2_1_0.md` and `docs/canonical/nagaraju_system_architecture_v2_1_0.md` remain the **strict supreme authority** for all 8 orthogonal sub-machines, 12 Frozen Invariants, 11 Founder Decisions (`D-01`–`D-11`), 7 ADRs (`ADR-01`–`ADR-07`), 19 Red-Team controls (`RT-01`–`RT-19`), `E1`–`E26`, and the 4-migration PostgreSQL 16 schema (`0001_init_v2.sql` + `0002_stage4b_deltas.sql` + `0003_prd_deltas.sql` + `0004_dual_printer_kot_mode.sql`).
  * This PRD is **strictly additive**: it locks every Domain 1 commerce, pricing/GST, menu-variant, address, rating, COD-cap, rider-shift, and dual-mode kitchen rule (`D1-01`–`D1-11`) plus the frozen `0003_prd_deltas.sql` migration (100% untouched per Decision `4A`; dual-printer schema deltas live in `0004_dual_printer_kot_mode.sql` in `nagaraju_system_architecture_v2_1_0.md §5.6`).

### 1.1 Explicit v1 Scope Boundary (Non-Goals)

To protect launch velocity, budget (`₹3,008/mo` fixed infra), and operational simplicity at the Nalgonda counter, the following features are **explicitly OUT OF SCOPE** for v1:

| Non-Goal | Rationale | Future Path (v2+) |
| :--- | :--- | :--- |
| **Coupons, Promo Codes & Loyalty Points** | Adds tax-apportionment complexity and discount abuse vectors on direct orders | Separate `promotions` module in v2 |
| **Rider Tips (In-App)** | Uncommon in Nalgonda direct delivery; complicates GST/PG reconciliation | Optional post-delivery tip rail in v2 |
| **Counter Phone-In / Walk-In Manual Order Entry (`Q6`)** | Strictly **web-only** in v1; all orders enter via `CheckoutSession` to preserve Invariants #3, #4, #6, and #10 | Dedicated phone-order wizard in v2 if demand warrants |
| **Petpooja POS Integration** | Petpooja remains strictly for dine-in on ST-13 alongside its 2 printers; our app drives 2 dedicated raw `TCP :9100` LAN printers bypassing Windows Print Spooler (`v2.1.0` Scope) | Independent by design |
| **Scheduled / Pre-Orders for Future Dates** | All orders are immediate on-demand within active `StoreAvailability` shifts | Scheduled slot engine in v2 |
| **Multi-Branch / Cloud-Kitchen Routing** | Single outlet at Shivaji Statue, Nalgonda | Multi-tenant `outlet_id` in v2 |

---

## 2. Pricing, Tax (GST), Delivery Fee & MOV Engine (`D1-01`, `D1-02`, `Q1`, `Q2`)

### 2.1 Runtime-Configurable Tax & Statutory Settings (`store_settings`)

All statutory identity and tax-regime parameters live in `store_settings` (cached in the 32 MB LRU under `config:store` and invalidated immediately on Admin update) so switching regimes on Day 0 (e.g., if the restaurant's CA confirms Composition vs. Regular 5% GST) requires **zero code deploys**:

```json
{
  "tax_config": {
    "gst_mode": "INCLUSIVE",
    "gst_rate_bps": 500,
    "sac_code": "996331"
  },
  "pricing_defaults": {
    "default_packaging_fee_paise": 0,
    "default_delivery_fee_paise": 2500,
    "default_free_delivery_above_paise": 39900,
    "default_min_order_value_paise": 14900,
    "max_order_value_paise": 500000,
    "max_cod_order_value_paise": 150000,
    "max_open_cod_orders_per_customer": 1
  },
  "merchant_legal": {
    "legal_name": "Nagaraju Restaurant",
    "trade_name": "Nagaraju Restaurant",
    "address_line": "Near Shivaji Statue, Nalgonda, Telangana 508001",
    "gstin": "",
    "fssai_number": "",
    "support_phone_e164": "+919000000000",
    "grievance_officer": {
      "name": "Proprietor, Nagaraju Restaurant",
      "email": "privacy@nagarajurestaurant.in",
      "phone_e164": "+919000000000"
    }
  }
}
```

### 2.2 Locked Pricing & Composite-Supply GST Rules

1. **Integer-Paise Only (Invariant #4):** Every monetary quantity is computed and stored strictly as an `INTEGER` in paise (`100` paise = `₹1.00`). Floating-point arithmetic (`Number` division/multiplication with decimals) is **forbidden** in pricing code.
2. **Exact Half-Up Integer Rounding Helper:**
   ```ts
   export function roundHalfUp(numerator: number, denominator: number): number {
     return Math.floor((2 * numerator + denominator) / (2 * denominator));
   }
   ```
3. **Fee & MOV Resolution Order:**
   * `subtotal_paise = SUM(variant.price_paise * qty)` across all cart lines.
   * **MOV Gate:** Reject `CART → DETAILS` and checkout lock with `422 BELOW_MINIMUM_ORDER_VALUE` if `subtotal_paise < effective_mov_paise`, where `effective_mov_paise = zone.min_order_value_paise ?? pricing_defaults.default_min_order_value_paise` (default **`14900` = ₹149**). MOV is checked strictly against `subtotal_paise` **before** delivery fee.
   * **Max Order Value Gate (`RT-14`):** Reject with `422 ORDER_VALUE_EXCEEDS_MAX` if `total_paise > 500000` (`₹5,000`).
   * **Packaging Fee:** Default **`0`** paise (`₹0`). Schema retains `menu_items.packaging_fee_paise` (default `0`) and `orders.packaging_fee_paise` (default `0`) for future Admin activation without migrations.
   * **Delivery Fee & Free-Delivery Cutoff:**
     * `free_threshold = zone.free_delivery_above_paise ?? 39900` (`₹399`).
     * If `subtotal_paise >= free_threshold`: `delivery_fee_paise = 0`.
     * Else: `delivery_fee_paise = zone.delivery_fee_paise` (default **`2500` = ₹25**).
4. **Composite Supply Basis (CGST Act Section 8):** Because Nagaraju Restaurant delivers its own food directly via its own riders (not through an E-Commerce Operator), bundled own-delivery and packaging charges form a composite supply with the principal restaurant food supply at **5% GST without ITC (`2.5% CGST + 2.5% SGST`, SAC `996331`)**. Let `gross_supply_paise = subtotal_paise + packaging_fee_paise + delivery_fee_paise`.
5. **Exact Formulas Across All 4 `gst_mode` Values:**

| `gst_mode` | Invoice Header | `total_paise` | `total_gst_paise` | `cgst_paise` / `sgst_paise` Split | `taxable_value_paise` | `round_off_paise` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`INCLUSIVE`** *(Default)* | `TAX INVOICE` | `gross_supply_paise` | `roundHalfUp(gross_supply_paise * 5, 105)` | `cgst = floor(gst / 2)`; `sgst = gst - cgst` | `total_paise - cgst - sgst` | `0` |
| **`EXCLUSIVE`** | `TAX INVOICE` | `roundHalfUp(gross + gst, 100) * 100` | `roundHalfUp(gross_supply_paise * 5, 100)` | `cgst = floor(gst / 2)`; `sgst = gst - cgst` | `gross_supply_paise` | `total_paise - (taxable + cgst + sgst)` |
| **`COMPOSITION`** | `BILL OF SUPPLY` | `gross_supply_paise` | `0` | `0` / `0` | `gross_supply_paise` | `0` |
| **`UNREGISTERED`** | `BILL OF SUPPLY` | `gross_supply_paise` | `0` | `0` / `0` | `gross_supply_paise` | `0` |

6. **Mathematical Reconciliation Invariant (Engine-Enforced):**
   For every order across all 4 modes, PostgreSQL enforces:
   $$\text{taxable\_value\_paise} + \text{cgst\_paise} + \text{sgst\_paise} + \text{round\_off\_paise} = \text{total\_paise}$$
   When `total_gst_paise` is odd, the 1-paise remainder deterministically goes to `sgst_paise` (`|sgst_paise - cgst_paise| <= 1`), eliminating 1-paise drift in GST monthly filings.

### 2.3 Worked Integer-Paise Examples (Default `₹25` Delivery, Free `>= ₹399`, `₹149` MOV)

| Scenario | Subtotal (₹) | Deliv Fee (₹) | Gross (₹) | Mode | Taxable (₹) | CGST 2.5% (₹) | SGST 2.5% (₹) | Round-Off (₹) | Final Total (₹) | Gate Result |
| :--- | :---: | :---: | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| Below MOV | 148.00 | — | — | `INCLUSIVE` | — | — | — | — | — | **Blocked (`422 MOV`)** |
| Exact MOV | 149.00 | 25.00 | 174.00 | `INCLUSIVE` | 165.71 | 4.14 | 4.15 | 0.00 | **174.00** | Pass (Prepaid/COD) |
| Odd Subtotal | 151.00 | 25.00 | 176.00 | `INCLUSIVE` | 167.62 | 4.19 | 4.19 | 0.00 | **176.00** | Pass |
| Just Under Free | 398.00 | 25.00 | 423.00 | `INCLUSIVE` | 402.86 | 10.07 | 10.07 | 0.00 | **423.00** | Pass |
| Exact Free Cutoff | 399.00 | 0.00 | 399.00 | `INCLUSIVE` | 380.00 | 9.50 | 9.50 | 0.00 | **399.00** | Pass (Free Delivery) |
| Exclusive Mode | 399.00 | 0.00 | 399.00 | `EXCLUSIVE` | 399.00 | 9.97 | 9.98 | +0.05 | **419.00** | Pass (`+5%` rounded) |
| Max COD Cutoff | 1500.00 | 0.00 | 1500.00 | `INCLUSIVE` | 1428.57 | 35.71 | 35.72 | 0.00 | **1500.00** | Pass (COD Eligible) |
| Above COD Cap | 1501.00 | 0.00 | 1501.00 | `INCLUSIVE` | 1429.52 | 35.74 | 35.74 | 0.00 | **1501.00** | **Prepaid-Only** |
| Composition Mode | 299.00 | 25.00 | 324.00 | `COMPOSITION` | 324.00 | 0.00 | 0.00 | 0.00 | **324.00** | `BILL OF SUPPLY` |

---

## 3. Menu, Portion Variants, ETA, Mid-Cart OOS & Import Contract (`D1-04`, `D1-05`, `D1-06`, `Q3`)

### 3.1 Universal Variant Architecture (Zero Branching Bugs)

To prevent dual-path bugs across Cart, Checkout, KDS (`/kot`), and 80mm ESC/POS receipts:
1. **Universal Variant Rule:** Every row in `menu_items` **MUST** have at least `1` active row in `menu_item_variants`, with exactly `1` row marked `is_default = TRUE` (enforced by partial unique index `uq_one_default_variant_per_item`).
2. **Single-Option Items** (e.g., *Butter Naan*, *Thumbs Up 500ml*) store `1` variant row with `label = 'Standard'`, `label_te = 'స్టాండర్డ్'`, `is_default = TRUE`.
   * **UI/Print Suppression Rule:** When an item has only `1` active variant whose `label === 'Standard'`, the Customer UI hides the radio selector, and `/kot` + 80mm bills omit `(Standard)` (printing `2x Butter Naan`). Multi-portion items (`Single`, `Full`, `Family Pack`) always display and print the variant label prominently (e.g., `1x Chicken Dum Biryani [Family Pack]`).
3. **`menu_items.price_paise` Sync Rule:** `menu_items.price_paise` (from `0001_init_v2.sql`, retained intact) is automatically updated by the Admin Menu service to `MIN(price_paise)` of its active non-archived variants (`"Starts at ₹X"`). Carts and orders **always** price from `menu_item_variants.price_paise`.
4. **`diet_type` Verification:** Confirmed against canonical `0001_init_v2.sql` line 639: `menu_items.diet_type` already enforces `CHECK (diet_type IN ('VEG','NON_VEG','EGG'))`. No constraint migration is needed.

### 3.2 Variant-Aware Stock Validation & `EXCEPTION_REVIEW` Sync

Every availability check—`CART → DETAILS`, `SELECT_PREPAID`, `RETRY_PREPAID`, `SELECT_COD_*`, and Cashfree `PAYMENT_SUCCESS_WEBHOOK` (`E24` → `EXCEPTION_REVIEW(['STOCK_CONFLICT'])`)—MUST verify **all three** conditions atomically:
1. `menu_categories.is_available = TRUE AND menu_categories.archived_at IS NULL`
2. `menu_items.is_available = TRUE AND menu_items.archived_at IS NULL`
3. `menu_item_variants.is_available = TRUE AND menu_item_variants.archived_at IS NULL`

On `AWAITING_PAYMENT` / `LOCKED`, `items_snapshot_json` freezes an immutable array of line objects:
```json
[
  {
    "item_id": "019b...",
    "variant_id": "019b...",
    "name": "Chicken Dum Biryani",
    "name_te": "చికెన్ దమ్ బిర్యానీ",
    "variant_label": "Family Pack",
    "variant_label_te": "ఫ్యామిలీ ప్యాక్",
    "diet_type": "NON_VEG",
    "qty": 1,
    "unit_price_paise": 62000,
    "line_total_paise": 62000
  }
]
```

### 3.3 Mid-Cart Out-of-Stock (OOS) UX, Search & Filtering

* **Search & Filters:** Client-side instant substring match across `name`, `name_te`, and `category.name`; 1-tap `Veg Only` toggle (shows `diet_type === 'VEG'` only; excludes `EGG` and `NON_VEG`); horizontal sticky category pill bar ordered by `menu_categories.sort_order ASC`.
* **Mid-Cart OOS Handling:** When Kitchen/Counter toggles an item or variant off while it sits in a customer's cart, `PROCEED_DETAILS` or `SELECT_*` returns `409 ITEM_OUT_OF_STOCK` with `{ unavailable_variant_ids: [...] }`. The Cart drawer highlights affected rows in amber with a **"Sold Out"** badge and a 1-tap **"Remove Unavailable Items"** button; checkout stays disabled until cleared (never silently drops items without user visibility).
* **Soft-Delete Only:** Admin item/category/variant deletion sets `archived_at = now()` and `is_available = FALSE` (never `DELETE`), preserving foreign-key integrity and historical reporting.

### 3.4 Customer ETA Calculation Formula (`D1-06`)

Displayed as a 10-minute range (e.g., **`35–45 mins`**) on Menu header, Checkout summary, and `/order/:id`:
* `max_prep_min = MAX(item.prep_time_min)` across items in cart (default `15` min if cart empty).
* `kitchen_queue_buffer_min = MIN(25, active_kot_count * 3)` where `active_kot_count` is count of orders in `('KOT_SENT','KOT_ACCEPTED','KOT_PREPARING')` (cached 30s in LRU).
* `zone_travel_min = zone.est_delivery_min` (default `20` min).
* `eta_min = max_prep_min + kitchen_queue_buffer_min + zone_travel_min` (stored in `orders.estimated_delivery_min`); UI displays `${eta_min}–${eta_min + 10} mins`.

### 3.5 Input Sanitization & ESC/POS Control-Byte Stripping (`D1-05`)

All customer free-text fields (`special_instructions`, `customer_name`, `delivery_addr_json.*`, `rating_note`) are sanitized server-side in Zod transforms **and** again in the ESC/POS receipt builder:
1. Strip ASCII control characters (`[\x00-\x1F\x7F]`) so user text can **never** inject raw `ESC` (`0x1B`), `GS` (`0x1D`), or `DLE` (`0x10`) printer commands.
2. Collapse repeated whitespace and enforce strict length ceilings: `special_instructions <= 150` chars, `customer_name <= 60` chars, `rating_note <= 300` chars.
3. For 80mm thermal slip rendering (`apps/api` ESC/POS builder), transliterate or replace any non-printable-ASCII characters (`[^\x20-\x7E]`) with `?` (or ASCII equivalent) so 48-column thermal printers never emit garbled glyph streams.

### 3.6 `menu_import_template.json` Schema & Admin Bulk-Import Contract (`Q3`)

When Nagaraju Restaurant's full menu is finalized, it ingests via `pnpm --filter @bvr/db seed:menu --file menu.json` or Admin Bulk Import with **zero schema changes**:

```json
{
  "schema_version": "1.0",
  "restaurant_code": "NLG-NAGARAJU",
  "categories": [
    {
      "slug": "biryanis",
      "name": "Biryanis",
      "name_te": "బిర్యానీలు",
      "sort_order": 1,
      "is_available": true,
      "items": [
        {
          "sku": "BRY-CHK-DUM",
          "name": "Chicken Dum Biryani",
          "name_te": "చికెన్ దమ్ బిర్యానీ",
          "description": "Slow-cooked Hyderabadi style basmati rice with spiced bone-in chicken, served with mirchi ka salan and raita.",
          "description_te": "హైదరాబాదీ స్టైల్ చికెన్ దమ్ బిర్యానీ, మిర్చి కా సాలన్ మరియు రైతాతో.",
          "diet_type": "NON_VEG",
          "prep_time_min": 20,
          "packaging_fee_paise": 0,
          "allergens": ["DAIRY"],
          "sort_order": 1,
          "is_available": true,
          "image_key": "menu/bry-chk-dum.webp",
          "variants": [
            {
              "sku_suffix": "SGL",
              "label": "Single",
              "label_te": "సింగిల్",
              "price_paise": 22000,
              "is_default": true,
              "sort_order": 1,
              "is_available": true
            },
            {
              "sku_suffix": "FULL",
              "label": "Full",
              "label_te": "ఫుల్",
              "price_paise": 34000,
              "is_default": false,
              "sort_order": 2,
              "is_available": true
            },
            {
              "sku_suffix": "FAM",
              "label": "Family Pack",
              "label_te": "ఫ్యామిలీ ప్యాక్",
              "price_paise": 62000,
              "is_default": false,
              "sort_order": 3,
              "is_available": true
            }
          ]
        },
        {
          "sku": "BRD-BTR-NAAN",
          "name": "Butter Naan",
          "name_te": "బటర్ నాన్",
          "description": "Soft tandoor-baked flatbread brushed with butter.",
          "description_te": "వెన్న రాసిన మృదువైన తందూరీ నాన్.",
          "diet_type": "VEG",
          "prep_time_min": 10,
          "packaging_fee_paise": 0,
          "allergens": ["GLUTEN", "DAIRY"],
          "sort_order": 2,
          "is_available": true,
          "image_key": "menu/brd-btr-naan.webp",
          "variants": [
            {
              "sku_suffix": "STD",
              "label": "Standard",
              "label_te": "స్టాండర్డ్",
              "price_paise": 4500,
              "is_default": true,
              "sort_order": 1,
              "is_available": true
            }
          ]
        }
      ]
    }
  ]
}
```

---

## 4. Nalgonda Address Schema, Saved Addresses & `+91` Normalization (`D1-07`)

### 4.1 Structured Address JSONB Contract (`delivery_addr_json` & `saved_addresses_json`)

Because OpenStreetMap and Google Maps street numbering in Nalgonda colonies is sparse, **Landmark + Colony/Area** are mandatory primary fields while GPS pin coordinates are optional enhancers:

```json
{
  "id": "019b...",
  "label": "Home",
  "house_no": "H.No 4-2-118",
  "colony_or_street": "Prakasham Bazar, Ramagiri",
  "landmark": "Opposite SBI Main Branch",
  "area_tag": "Ramagiri",
  "zone_id": "019b...",
  "lat": 17.0575,
  "lng": 79.2684
}
```

* **Validation Rules:** `label IN ('Home','Work','Other')`; `house_no` (`1..40` chars, required); `colony_or_street` (`3..80` chars, required); `landmark` (`3..80` chars, **mandatory**); `lat`/`lng` optional (if omitted or GPS permission denied, customer selects Nalgonda locality from active `LOCALITY_LIST`/`POLYGON` zone picker).
* **Saved Addresses:** Returning customers authenticated via `ngr_cust_sess` auto-load up to **3** saved addresses from `customers.saved_addresses_json` (LRU eviction on 4th save, plus 1-tap delete).
* **Out-of-Zone Rejection UX (`BOUNDARY_FAILED`):** Displays clear bilingual notice (*"Sorry, we currently deliver within 5 km of Shivaji Statue, Nalgonda"*), lists active serviceable Nalgonda areas, and provides a 1-tap `tel:` button to call the Counter for takeaway pickup.

### 4.2 Indian Mobile (`+91`) Normalization

1. Strip all non-digits (`[^0-9]`).
2. Strip leading `0` or leading `91` when length is `11` or `12`.
3. Must match strict Indian mobile regex `/^[6-9]\d{9}$/`. Reject landline/invalid prefixes with `400 INVALID_PHONE_NUMBER`.
4. Store canonically as `+91<10-digits>` in `phone_e164` / `customer_phone_e164`.

---

## 5. WA #4 Post-Delivery Rating Capture & Admin KPIs (`D1-08`, `Q4`)

1. **Zero-Friction Capture Route:** WA #4 (`order_delivered_feedback`) URL button links directly to `https://order.nagarajurestaurant.in/order/:id?t=<status_token>`. When `status === 'DELIVERED'` and `rated_at === NULL` and within 7 days of `delivered_at`, the tracker renders an inline **"Rate Your Order"** card (no cookie required inside WhatsApp's in-app browser).
2. **Input Schema (`POST /api/orders/:id/rating?t=<status_token>`):**
   * `rating_score`: integer `1..5` (required).
   * `rating_tags`: optional array (max 4) from fixed enum `['HOT_AND_FRESH','TASTY','FAST_DELIVERY','POLITE_RIDER','SPILL_OR_PACKING','LATE_DELIVERY','WRONG_OR_MISSING_ITEM','COLD_FOOD']`.
   * `rating_note`: optional sanitized string (`<= 300` chars).
3. **Atomic Single-Write DB Guard:**
   ```sql
   UPDATE orders
      SET rating_score = $2,
          rating_note  = $3,
          rating_tags  = $4,
          rated_at     = now(),
          updated_at   = now()
    WHERE id = $1
      AND status_token = $5
      AND status = 'DELIVERED'
      AND rated_at IS NULL
      AND delivered_at > now() - INTERVAL '7 days'
   RETURNING id, rating_score, rated_at;
   ```
   * `rowcount === 0` checks whether already rated (`409 ALREADY_RATED`), expired >7 days (`410 RATING_WINDOW_EXPIRED`), or invalid token (`403`).
   * Rate-limited to `5 req/min/IP`.
4. **Admin Surfacing (`/admin/ratings`):** 7-day / 30-day rolling average score, total rated %, tag frequency bar, and a highlighted **"Low Ratings (`<= 2★`) Follow-Up Queue"** showing `display_code`, items, rider name, and customer phone for owner callback.

---

## 6. COD Anti-Abuse Caps (`D1-03`, `Q6`)

In addition to `v2.1.0` D-04 (`delivered_orders_count >= 1`, `!is_blocked`, Turnstile + 3-tier OTP rate limits):
1. **Max Active Open COD Orders = `1`:** Inside `SELECT_COD_VERIFIED`, `SWITCH_TO_COD_VERIFIED`, and `VERIFY_COD_OTP`, verify:
   ```sql
   SELECT count(*) FROM orders
    WHERE customer_phone_e164 = $1
      AND payment_mode = 'COD'
      AND status NOT IN ('DELIVERED','COUNTER_REJECTED','CANCELLED_BY_COUNTER','DELIVERY_FAILED');
   ```
   If `count >= 1`, block COD with `409 OPEN_COD_LIMIT_REACHED` (*"You already have an active COD order. Please pay via UPI for this order."*).
2. **Max COD Order Value = `₹1,500` (`150000` paise):** If `total_paise > 150000`, hide/disable COD on `/checkout` with notice (*"Orders above ₹1,500 require UPI payment"*) and enforce server-side with `422 COD_VALUE_CAP_EXCEEDED`.

---

## 7. Rider Shift Availability, Seamless Counter Allocation & Cash Tally (`D1-09`, `D1-10`, `Q7`)

### 7.1 Duty Toggle & Bag Capacity Rules

* **Dual Authority Toggle:** Both Rider (`/delivery` header switch) and Counter (`/counter` Riders drawer) can call `PATCH /api/riders/:id/duty` (`{ is_on_duty: boolean }`). Updates `staff_users.is_on_duty` and `duty_updated_at = now()`, broadcasting `RIDER_DUTY_UPDATED` over SSE to `/counter`, `/delivery`, and `/admin`.
* **Multi-Bag Thresholds (`E6`):** Active bag count = count of `delivery_assignments` for `rider_id` where `status IN ('ASSIGNED','AWAITING_COD_SETTLEMENT','AWAITING_OTP','OTP_LOCKED','FAILURE_REQUESTED')`.
  * `0–3` bags: Normal green chip (`Ravi (2)`).
  * `4` bags: Amber soft warning chip (`Ravi (4) — Heavy Load`); Counter can still assign.
  * `5` bags: **Hard Cap** (`5` active bags max); disabled in UI and rejected server-side with `409 RIDER_BAG_CAP_REACHED`.

### 7.2 Mandatory 6-Scenario Rider Availability & Allocation Fallback Matrix

| # | Failure Mode | Exact Server Guard & Lock Order | HTTP Status & Error Code | Counter / Rider UI Recovery Flow |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **Zero On-Duty Riders at Dispatch** | `GET /api/riders/dispatchable` returns `on_duty: []`, `off_duty: [...]` | `200 OK` (empty `on_duty`) | Counter Ready column shows *"No riders marked On-Duty"* + 1-tap **"Show Off-Duty Riders"** expanding a **"Mark On-Duty & Assign"** button (`ASSIGN_RIDER_DISPATCH` with `force_mark_on_duty: true` atomically sets `is_on_duty = true` + dispatches) |
| **2** | **Rider Toggles Off-Duty While Holding Active Bags** | `PATCH /api/riders/:id/duty` sets `is_on_duty = false` (permitted unconditionally; never revokes active assignments) | `200 OK` `{ is_on_duty: false, active_bags: N }` | Blocks *new* assignments immediately; existing bags remain live on `/delivery` until delivered/reassigned; Counter displays badge `Going Off-Duty (N active bags)` |
| **3** | **Concurrent Counter Dispatch vs. Rider Toggle Off-Duty** | `ASSIGN_RIDER_DISPATCH` locks `orders` (Rank 2) → locks `staff_users` (Rank 7) → checks `is_active = true AND is_on_duty = true` (unless `force_mark_on_duty = true`) | `409 RIDER_OFF_DUTY` | Counter modal shows *"[Rider] just went Off-Duty"* with 2 buttons: **"Mark On-Duty & Assign Anyway"** (re-submits with `force_mark_on_duty: true`) or **"Pick Another Rider"** |
| **4** | **Concurrent Dispatch Hitting Hard Cap (5 Bags)** | Inside same Rank `2 → 4 → 7` txn, locks rider row (`staff_users FOR UPDATE`) and counts active `delivery_assignments`; if `count >= 5`, aborts | `409 RIDER_BAG_CAP_REACHED` | Losing Counter tab refreshes rider chips via SSE and highlights alternative riders |
| **5** | **Admin Deactivates Rider (`is_active = false`) While On-Duty / Holding Bags** | Admin deactivation txn locks `staff_users` (Rank 7): sets `is_active = false, is_on_duty = false, token_version = token_version + 1`, revokes `staff_refresh_tokens`, queries active assignments | `200 OK` `{ deactivated: true, active_order_ids: [...] }` | Emits high-priority `RIDER_DEACTIVATED_WITH_BAGS` SSE alert to Counter forcing immediate `E5` Reassign (or `ADMIN_DISPUTE_REASSIGN` if COD already settled) |
| **6** | **Rider Phone Dead / No 4G During Duty Toggle** | Counter holds authoritative override on `PATCH /api/riders/:id/duty` (`COUNTER` or `ADMIN` JWT) | `200 OK` | Counter flips rider On-Duty or Off-Duty in 1 tap from `/counter` without needing the rider's device online |

### 7.3 End-of-Shift Batch Cash Tally & Short-Cash Discrepancy (`rider_shift_settlements`)

1. Counter opens `/counter/settlements` and selects a rider showing all unacknowledged `cash_handover_ledger` rows (`status = 'PENDING_HANDOVER' AND shift_settlement_id IS NULL`) plus total `expected_paise` (strictly excluding `SETTLED_VIA_PG` doorstep UPI orders).
2. Counter enters `actual_collected_paise` counted in hand. If `actual_collected_paise !== expected_paise`, `discrepancy_note` (`>= 5` chars) is **mandatory**.
3. **Mandatory Double-Settlement Lock Transaction (`POST /api/counter/settlements/ack` + `Idempotency-Key`):**
   * Acquire `idempotency_keys` (Class A).
   * Lock `SELECT id, order_id, amount_paise FROM cash_handover_ledger WHERE rider_id = $1 AND status = 'PENDING_HANDOVER' AND shift_settlement_id IS NULL FOR UPDATE`.
   * Verify `rowcount > 0` (else `409 NOTHING_TO_SETTLE`) and verify `SUM(amount_paise) === request.expected_paise` (else `409 SETTLEMENT_AMOUNT_CHANGED` forcing UI refresh if a new cash order just landed).
   * Insert `rider_shift_settlements` (`discrepancy_paise` auto-computed as `actual_collected_paise - expected_paise`).
   * Update locked `cash_handover_ledger` rows to `status = 'ACKNOWLEDGED', shift_settlement_id = $sid, acknowledged_by = $counter_id, acknowledged_at = now()`, and update corresponding `cod_settlements` rows to `HANDED_OVER_TO_COUNTER`.
   * Append immutable `order_state_events` audit entry; if `discrepancy_paise <> 0`, surface red badge on `/admin` Financial Ledger.

---

### 7.4 Kitchen Mode & Dual-Printer Operations (`v2.1.0` — Decisions `1A`, `2B`, `3A`, `4A`)

* **Runtime Kitchen Mode (`store_settings['kitchen_mode']`):** Defaults to `'PRINTER_KOT'` on Day-0 (driving 2 dedicated 80mm RJ45 LAN `:9100` printers: `COUNTER_BILL` `192.168.1.200` and `KITCHEN_KOT` `192.168.1.201`, completely bypassing Windows Print Spooler alongside Petpooja's 2 printers on ST-13). `/kot` KDS (ST-A18 Android 11) is built in Slice 3 and activated anytime by flipping `store_settings['kitchen_mode'].mode = 'KDS'` with zero code or schema changes.
* **Mid-Shift Switch Safety (`orders.kitchen_mode_snapshot`):** Frozen atomically at `COUNTER_ACCEPT` / `COUNTER_APPROVE_EXCEPTION` from `store_settings['kitchen_mode']`. All downstream transitions, timers, and tracker projections honor the order's own `kitchen_mode_snapshot`, so switching modes mid-rush never strands active orders.
* **Decision `1A` (WhatsApp Cadence):** **WA #1** (`order_confirmed_prepaid` / `order_placed_cod`) fires immediately on `ORDER_PLACED` → **zero WA while cooking** → **WA #3** (`out_for_delivery_dispatch` + 4-digit PIN) fires on `DISPATCHED` → **WA #4** (`order_delivered_feedback`) fires on `DELIVERED`.
* **Decision `2B` (`public_stage` Tracker Projection):** When `orders.kitchen_mode_snapshot = 'PRINTER_KOT'`, `GET /api/orders/:id/public-status?t=` projects `ORDER_PLACED`, `EXCEPTION_REVIEW`, and `KOT_PREPARING` externally as **`ORDER_RECEIVED`** (*"Order Received"* — hiding internal KOT print/cooking) and jumps directly to **`OUT_FOR_DELIVERY`** on `DISPATCHED`. In `'KDS'` mode, granular stages (`ORDER_RECEIVED`, `PREPARING`, `PACKED`, `OUT_FOR_DELIVERY`, `DELIVERED`) remain intact.
* **Decision `3A` (1-Tap Counter Rush-Hour Dispatch):** In `'PRINTER_KOT'` mode, `COUNTER_ACCEPT` transitions `ORDER_PLACED → KOT_PREPARING` (enqueueing `KOT_SLIP` on `KITCHEN_KOT`), and Counter executes `ASSIGN_RIDER_DISPATCH` directly from `KOT_PREPARING → DISPATCHED` in 1 tap (enqueueing `ORDER_BILL` on `COUNTER_BILL` + WA #3 + `delivery_boy_assigned`).
* **Verbal Stop Cancel, Quick OOS & Print Resilience (`E22b`, `E25`, `E26`):**
  * `COUNTER_CANCEL_OVERRIDE` in `'PRINTER_KOT'` mode requires `verbal_kitchen_stop_confirmed: true` (persisted in `orders.cancel_verbal_confirmed_at = now()`). Per **`E25`**, if the order's `KOT_SLIP` is still `PENDING`/`FAILED`, it flips to `STALE_SKIPPED` (preventing ghost kitchen prints); if `CLAIMED`/`PRINTED`, the server enqueues `KOT_CANCEL_SLIP` firing the printer's `ESC B` buzzer.
  * Counter `/counter` exposes a persistent **`Quick OOS`** drawer button in the top header so staff disable sold-out items/variants in `<= 3s` without a kitchen KDS tablet.
  * Per **`E22b`**, any `KOT_SLIP`/`KOT_CANCEL_SLIP` unprinted for `> 90s` triggers a flashing RED `KOT_PRINT_ALERT` SSE banner + Win32 overlay + loud WASAPI alarm; per **`E26`**, Counter can 1-tap `Fallback Print KOT on Counter Printer` (`target_printer_role = 'COUNTER_BILL'`).

---

## 8. Complete Runnable Additive Migration (`packages/db/migrations/0003_prd_deltas.sql`)

*Decision `4A` Freeze Note:* `0003_prd_deltas.sql` below is frozen **100% untouched**. All `v2.1.0` dual-printer and `kitchen_mode_snapshot` DDL additions live strictly in `packages/db/migrations/0004_dual_printer_kot_mode.sql` (`docs/canonical/nagaraju_system_architecture_v2_1_0.md §5.6`).

Strictly layered on top of `0001_init_v2.sql` and `0002_stage4b_deltas.sql`. Zero existing columns, enums, or constraints are modified or dropped.

**Lock-Rank Alignment (Preserving `v2.1.0` 7-Rank Deadlock Proof):**
* `menu_item_variants`: Read-only during checkout/webhook; Admin writes at Rank 7.
* `rider_shift_settlements`: Acquired strictly after locking `cash_handover_ledger` / `cod_settlements` (Rank 5 → Rank 7).

```sql
-- 0003_prd_deltas.sql — Additive Round 2 PRD & Localization Deltas on PostgreSQL 16
-- Depends strictly on 0001_init_v2.sql (25 tables) + 0002_stage4b_deltas.sql (3 tables + RT indexes).
-- Verified: menu_items.diet_type already enforces CHECK (diet_type IN ('VEG','NON_VEG','EGG')) in 0001_init_v2.sql.

-- 1. Menu Categories: Telugu name + soft-delete archive
ALTER TABLE menu_categories
  ADD COLUMN name_te     TEXT,
  ADD COLUMN archived_at TIMESTAMPTZ;

-- 2. Menu Items: Telugu localization, sort order, prep time, allergens, packaging fee, soft-delete
ALTER TABLE menu_items
  ADD COLUMN name_te             TEXT,
  ADD COLUMN description_te      TEXT,
  ADD COLUMN sort_order          INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN prep_time_min       SMALLINT NOT NULL DEFAULT 15 CHECK (prep_time_min > 0),
  ADD COLUMN allergens           TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN packaging_fee_paise INTEGER NOT NULL DEFAULT 0 CHECK (packaging_fee_paise >= 0),
  ADD COLUMN archived_at         TIMESTAMPTZ;

-- 3. Menu Portion Variants (Universal Variant Invariant: >= 1 variant per menu_item)
CREATE TABLE menu_item_variants (
  id           UUID PRIMARY KEY,
  menu_item_id UUID NOT NULL REFERENCES menu_items(id),
  label        TEXT NOT NULL,
  label_te     TEXT,
  price_paise  INTEGER NOT NULL CHECK (price_paise > 0),
  is_default   BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  archived_at  TIMESTAMPTZ,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_variants_item ON menu_item_variants (menu_item_id, sort_order)
  WHERE archived_at IS NULL;
CREATE UNIQUE INDEX uq_one_default_variant_per_item ON menu_item_variants (menu_item_id)
  WHERE is_default = TRUE AND archived_at IS NULL;

-- 4. Delivery Zones: Per-zone delivery fee (default Rs.25), MOV (Rs.149), free cutoff (Rs.399), ETA
ALTER TABLE delivery_zones
  ADD COLUMN delivery_fee_paise        INTEGER NOT NULL DEFAULT 2500 CHECK (delivery_fee_paise >= 0),
  ADD COLUMN min_order_value_paise     INTEGER NOT NULL DEFAULT 14900 CHECK (min_order_value_paise >= 0),
  ADD COLUMN free_delivery_above_paise INTEGER DEFAULT 39900 CHECK (free_delivery_above_paise IS NULL OR free_delivery_above_paise >= 0),
  ADD COLUMN est_delivery_min          SMALLINT NOT NULL DEFAULT 20 CHECK (est_delivery_min > 0);

-- 5. Checkout Sessions: Itemized pricing breakdown + sanitized cooking instructions
ALTER TABLE checkout_sessions
  ADD COLUMN subtotal_paise       INTEGER CHECK (subtotal_paise IS NULL OR subtotal_paise > 0),
  ADD COLUMN packaging_fee_paise  INTEGER NOT NULL DEFAULT 0 CHECK (packaging_fee_paise >= 0),
  ADD COLUMN delivery_fee_paise   INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_paise >= 0),
  ADD COLUMN gst_paise            INTEGER NOT NULL DEFAULT 0 CHECK (gst_paise >= 0),
  ADD COLUMN round_off_paise      INTEGER NOT NULL DEFAULT 0 CHECK (round_off_paise BETWEEN -50 AND 50),
  ADD COLUMN special_instructions TEXT CHECK (special_instructions IS NULL OR char_length(special_instructions) <= 150);

-- 6. Orders: Frozen tax/fee breakdown, delivered_at (for 7d rating window), rating metadata, ETA
ALTER TABLE orders
  ADD COLUMN subtotal_paise       INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_paise >= 0),
  ADD COLUMN packaging_fee_paise  INTEGER NOT NULL DEFAULT 0 CHECK (packaging_fee_paise >= 0),
  ADD COLUMN delivery_fee_paise   INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_paise >= 0),
  ADD COLUMN taxable_value_paise  INTEGER NOT NULL DEFAULT 0 CHECK (taxable_value_paise >= 0),
  ADD COLUMN cgst_paise           INTEGER NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0),
  ADD COLUMN sgst_paise           INTEGER NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0),
  ADD COLUMN round_off_paise      INTEGER NOT NULL DEFAULT 0 CHECK (round_off_paise BETWEEN -50 AND 50),
  ADD COLUMN gst_mode             TEXT NOT NULL DEFAULT 'INCLUSIVE' CHECK (gst_mode IN ('INCLUSIVE','EXCLUSIVE','COMPOSITION','UNREGISTERED')),
  ADD COLUMN special_instructions TEXT CHECK (special_instructions IS NULL OR char_length(special_instructions) <= 150),
  ADD COLUMN estimated_delivery_min SMALLINT CHECK (estimated_delivery_min IS NULL OR estimated_delivery_min > 0),
  ADD COLUMN delivered_at         TIMESTAMPTZ,
  ADD COLUMN rated_at             TIMESTAMPTZ,
  ADD COLUMN rating_tags          TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE orders
  ADD CONSTRAINT chk_orders_tax_reconciliation
  CHECK (subtotal_paise = 0 OR (taxable_value_paise + cgst_paise + sgst_paise + round_off_paise = total_paise));

CREATE INDEX idx_orders_open_cod_phone ON orders (customer_phone_e164)
  WHERE payment_mode = 'COD'
    AND status NOT IN ('DELIVERED','COUNTER_REJECTED','CANCELLED_BY_COUNTER','DELIVERY_FAILED');

-- 7. Staff Users: Rider On-Duty toggle + PIN rotation timestamp
ALTER TABLE staff_users
  ADD COLUMN is_on_duty      BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN duty_updated_at TIMESTAMPTZ,
  ADD COLUMN pin_changed_at  TIMESTAMPTZ;

CREATE INDEX idx_staff_active_riders ON staff_users (role, is_on_duty)
  WHERE role = 'DELIVERY_BOY' AND is_active = TRUE;

-- 8. End-of-Shift Rider Batch Cash Tally & Short-Cash Discrepancy Ledger
CREATE TABLE rider_shift_settlements (
  id                     UUID PRIMARY KEY,
  rider_id               UUID NOT NULL REFERENCES staff_users(id),
  counter_staff_id       UUID NOT NULL REFERENCES staff_users(id),
  expected_paise         INTEGER NOT NULL CHECK (expected_paise >= 0),
  actual_collected_paise INTEGER NOT NULL CHECK (actual_collected_paise >= 0),
  discrepancy_paise      INTEGER GENERATED ALWAYS AS (actual_collected_paise - expected_paise) STORED,
  discrepancy_note       TEXT,
  settled_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (actual_collected_paise = expected_paise OR (discrepancy_note IS NOT NULL AND char_length(trim(discrepancy_note)) >= 5))
);
CREATE INDEX idx_shift_settlements_rider ON rider_shift_settlements (rider_id, settled_at DESC);

ALTER TABLE cash_handover_ledger
  ADD COLUMN shift_settlement_id UUID REFERENCES rider_shift_settlements(id);

CREATE INDEX idx_cash_handover_pending_rider ON cash_handover_ledger (rider_id)
  WHERE status = 'PENDING_HANDOVER' AND shift_settlement_id IS NULL;

-- 9. Customers: DPDP Act 2023 / Rules 2025 Consent Audit & Erasure Timestamp
ALTER TABLE customers
  ADD COLUMN dpdp_consent_at      TIMESTAMPTZ,
  ADD COLUMN dpdp_consent_version TEXT,
  ADD COLUMN anonymized_at        TIMESTAMPTZ;
```
