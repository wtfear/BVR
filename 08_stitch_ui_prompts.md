# Bangaru Vakili (Nagaraju Restaurant) — Google Stitch UI Prompt Pack (`v2.1.0` · Royal Editorial Express)

## 1. Document Metadata, Locked Design System & Stitch Usage Guide

* **Project:** Bangaru Vakili — Nagaraju Restaurant Direct-Delivery System (`wtfear/BVR`, Near Shivaji Statue, Nalgonda, Telangana)
* **Locked Visual Direction:** **"Royal Editorial Express" (Hybrid)** — Dark Espresso `#302314` royal header/rail chrome with `Playfair Display` `#F4D484` wordmark, uninterrupted Royal Ivory `#FBF4E9` editorial customer surfaces with `1px` `#C49C57/35` hairlines, crisp `#FFFFFF` Swiss-editorial operational cards on Warm Ivory `#EFE8D6` / `#FBF4E9`, `1.75px` unified line-stroke icons, and strict WCAG AA/AAA legibility.
* **Specification Alignment:** 100% synchronized with frozen **`v2.1.0`** (`docs/01_PRD.md`, `docs/02_NFR_COMPLIANCE.md`, `docs/03_UI_UX_DESIGN_SYSTEM.md`, `docs/04_API_CONTRACTS.md`, `docs/canonical/nagaraju_system_architecture_v2_1_0.md`).
* **Day-0 Live Mode:** `PRINTER_KOT` (2 dedicated RJ45 LAN `:9100` printers: `COUNTER_BILL` `192.168.1.200` + `KITCHEN_KOT` `192.168.1.201` alongside Petpooja's 2 printers on Counter ST-13). Kitchen KDS `/kot` (ST-A18) is built in Slice 3 and held for Phase-2 activation (`store_settings['kitchen_mode'] = 'KDS'`).
* **How to Use in Google Stitch:** Paste the **Global Style Anchor Header** (§1.1) into your Stitch Project Design System / Theme settings, then create **5 Stitch Projects** (1 per portal). Copy-paste any single ` ```text ` prompt block directly into Stitch — every prompt (`C-01`–`K-02`) is **100% standalone** and enforces all 9 anti-slop rules.

### 1.1 Global Style Anchor Header (Paste into Google Stitch Theme / Design System Settings)

```markdown
DESIGN SYSTEM: Bangaru Vakili — "Royal Editorial Express" (Hybrid, v2.1.0)
BRAND WORDMARK: Refined Playfair Display serif wordmark "BANGARU VAKILI" in Champagne Gold (#F4D484) on Dark Espresso (#302314) headers/rails. NEVER use generic fork-and-knife clipart.
TYPOGRAPHY: Playfair Display (brand wordmark & editorial titles) + Plus Jakarta Sans (UI labels, body copy, tabular INR numerals ₹149, ₹25, ₹399, ₹1,500) + Android system Noto Sans Telugu (line-height 1.5 for Telugu vowel signs).
ICONOGRAPHY: Unified 1.75px line-stroke icons across all 5 portals. No mixed filled/duotone clipart.
CORE PALETTE:
- Surfaces: Royal Ivory #FBF4E9 (customer/admin canvas), Warm Ivory #EFE8D6 (ops boards/secondary strips), Soft Cream #F3E7CF (supporting panels), Crisp White #FFFFFF (ops cards, modals, sheets, receipts with soft warm shadow 0 4px 20px rgba(48,35,20,0.08)).
- Ink & Primary Actions: Dark Espresso #302314 (all primary text, 13.97:1 on #FBF4E9, 15.26:1 on #FFFFFF), Dark Burnt Brown #643100 (primary CTAs with #FBF4E9 text, 9.70:1), Deep Royal Gold #8F641D & Rust Brown #974900 (secondary accents/links).
- Borders & Gold Detailing: Antique Gold #C49C57 (1px hairlines at 30%–35% opacity on light surfaces, 100% on dark header bottom hairline), Royal Bronze #B0812C, Champagne Gold #F4D484 & Golden Champagne #ECC164 (dark-surface headings, progress shimmers, or pill fills strictly with #302314 ink). NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Statutory Food & Status Markers: Vivid Vegetarian Green #16823B (explicitly vivid #16823B green, NOT muted olive — FSSAI circle-in-square + Veg toggle track + Prepaid/Online), Non-Vegetarian Red #BF3E0A (FSSAI TRIANGLE-in-square + urgent alerts), Burnt Orange #CA6302 + Rust Brown #974900 (color-blind-safe hatched COD badges).
NON-NEGOTIABLE ANTI-SLOP RULES:
1. NO bottom navigation tab bar on Customer screens (Orders is a receipt icon in top-right header; bottom holds ONLY the single floating Dark Espresso #302314 checkout dock when cart has items).
2. NO generic fork-and-knife clipart anywhere.
3. NO truncated Telugu toggle — ALWAYS render full "EN | తెలుగు".
4. NO overlapping buttons on food photos — ADD + and − 1 + sit cleanly below each 88x88px rounded food photo with an 8px gap (>=44px thumb target).
5. NO clipped inline portion pills on 360px/390px screens — multi-portion dishes place 3 inline 1-tap chips (Half ₹180 | Full ₹290 | Family ₹540) on a dedicated 100%-width sub-row beneath the dish row.
6. NO FSSAI square inside the Veg filter toggle — use a clean real sliding toggle switch (#16823B active track); reserve FSSAI markers strictly for dishes.
7. NO boxed card borders on Customer Menu/Cart rows — uninterrupted Royal Ivory #FBF4E9 canvas separated ONLY by 1px #C49C57 at 35% opacity horizontal hairlines.
8. NO light gold (#C49C57 / #F4D484) body text on light backgrounds.
9. Zero glassmorphism, zero generic SaaS neon gradients.
```

### 1.2 Official Bangaru Vakili Palette & Portal Inheritance Matrix

| Role | Name & Hex | Strict Usage Rule | Verified Contrast |
| :--- | :--- | :--- | :--- |
| **Header / Rail Chrome** | Dark Espresso `#302314` | Customer top header, Counter `52px` ops bar, Rider header, Admin `220px` left rail, KDS header (`#F4D484` wordmark, `1px` `#C49C57` edge) | Base Dark |
| **Main Canvas** | Royal Ivory `#FBF4E9` | Uninterrupted Customer menu/cart editorial canvas & Admin workspace | Base Light |
| **Ops Board / Panels** | Warm Ivory `#EFE8D6`, Soft Cream `#F3E7CF` | Counter & KDS board canvas (`#EFE8D6`), summary strips & secondary panels (`#F3E7CF`) | Base Light |
| **Tonal Cards / Sheets** | Crisp White `#FFFFFF` | Counter/Rider/Admin/KDS cards (`#C49C57/30` keylines) & Customer modals/sheets (`0 4px 20px rgba(48,35,20,0.08)`) | Base White |
| **Primary Ink** | Dark Espresso `#302314` | All headings, body copy, tabular INR prices, order codes (`NLG-...`) | `13.97:1` / `15.26:1` (`AAA`) |
| **Primary CTA** | Dark Burnt Brown `#643100` | Primary buttons with `#FBF4E9` text; Customer floating dock uses `#ECC164` CTA with `#302314` ink | `9.70:1` (`AAA`) |
| **Secondary Accents** | Deep Royal Gold `#8F641D`, Rust Brown `#974900` | Secondary links, active category underlines, `1.75px` icon strokes | `4.79:1` / `6.42:1` (`AA`) |
| **Borders & Gold Trim** | Antique Gold `#C49C57`, Royal Bronze `#B0812C` | `1px` `#C49C57/35` editorial hairlines, `#C49C57/30` ops keylines, dark-header border | **NEVER body text on light bg** |
| **Gold Highlights** | Champagne Gold `#F4D484`, Golden Champagne `#ECC164` | Wordmark on `#302314`, floating dock `2px` `#ECC164` shimmer & CTA, highlight pills with `#302314` ink | `10.61:1` (`#302314` on `#F4D484`) |
| **Veg / Prepaid / Online** | Vivid Vegetarian Green `#16823B` | **Explicitly vivid `#16823B` green, NOT muted olive**: FSSAI VEG circle-in-square, Veg toggle track, Prepaid/Online pills (`#0F5127` fill on outdoor Rider banners for `>=7:1` AAA) | `4.89:1` (`AA`) / `>=8:1` (`AAA`) |
| **Non-Veg / Urgent** | Non-Vegetarian Red `#BF3E0A` | FSSAI NON-VEG **triangle**-in-square + urgent cancel / `KOT_PRINT_ALERT` (`>90s`) banners | `5.37:1` (`AA`) |
| **COD Collect** | Burnt Orange `#CA6302` + Rust Brown `#974900` | Color-blind-safe hatched `₹ COLLECT CASH/QR` badges (`#302314` or `#FFFFFF` ink) | `6.42:1` (`AA+`) |

---

## Project 1 — Customer Mobile Web (`390×844`, Royal Editorial Express)

*Visual Inheritance:* Compact Dark Espresso `#302314` header (`1px` `#C49C57` bottom hairline, `Playfair Display` `#F4D484` `BANGARU VAKILI`, green live dot `• Open · 30 min · Free ₹399+`, full `EN | తెలుగు` pill, top-right receipt icon), uninterrupted `#FBF4E9` hairline editorial rows, **no bottom nav tab bar**, single floating `#302314` checkout dock with `2px` `#ECC164` top shimmer and `#ECC164` CTA.

### Prompt `C-01` — Menu Home (Open Store, Hairline Editorial Rows, 100%-Width Portion Sub-Row & Floating Dock)

```text
Design a mobile web menu screen (390x844px) for "Bangaru Vakili — Nagaraju Restaurant" (Nalgonda Direct Delivery) using the locked "Royal Editorial Express" (Hybrid) design system.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display wordmark "BANGARU VAKILI", Plus Jakarta Sans with tabular INR numerals, Android Noto Sans Telugu. Unified 1.75px line-stroke icons everywhere.
- Palette: Compact Dark Espresso (#302314) top header with 1px Antique Gold (#C49C57) bottom hairline and #F4D484 wordmark; uninterrupted Royal Ivory (#FBF4E9) canvas; Soft Cream (#F3E7CF) & Warm Ivory (#EFE8D6) secondary tints; Dark Burnt Brown (#643100) buttons (#FBF4E9 text); Deep Royal Gold (#8F641D) & Rust Brown (#974900) accents; Golden Champagne (#ECC164) & Champagne Gold (#F4D484) highlights; Vivid Vegetarian Green (#16823B — explicitly vivid #16823B green, NOT muted olive) for Veg FSSAI circle-in-square and Veg toggle track; Non-Vegetarian Red (#BF3E0A) for Non-Veg TRIANGLE-in-square. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO bottom navigation tab bar. NO generic fork-and-knife clipart. NO boxed card borders on menu rows (uninterrupted #FBF4E9 canvas separated ONLY by 1px #C49C57 at 35% opacity horizontal hairlines). NO overlapping buttons on food photos. NO FSSAI square inside Veg filter toggle. Always render full "EN | తెలుగు".

LAYOUT & CONTENT:
1. Compact Dark Espresso Header (#302314, 1px #C49C57 bottom hairline): Playfair Display "BANGARU VAKILI" (#F4D484) on left; full "EN | తెలుగు" bordered pill and 1.75px receipt icon (Orders) on right. Sub-line: vivid #16823B live dot "• Open · 30 min · Free ₹399+" (#FBF4E9).
2. #FBF4E9 Search & Veg Strip: Crisp #FFFFFF search input ("Search biryani, starters, naan...") beside a clean real sliding "Veg" toggle switch (vivid #16823B active track, NO FSSAI square inside).
3. Underline Category Tabs: "Biryani (8)" (active 2px #643100 underline), "Starters", "Curries", "Breads", "Meals".
4. Uninterrupted #FBF4E9 Hairline Dish Rows (1px #C49C57/35 dividers):
   - Row 1 (Multi-Portion): Non-Veg Red triangle (#BF3E0A), "Chicken Dum Biryani", #F4D484 pill "Bestseller" (#302314 ink), "Slow-cooked Nalgonda spiced basmati with bone-in chicken", "₹180–₹540". Right 88x88px rounded food photo with 44px #643100 "ADD +" button sitting cleanly 8px BELOW photo (zero overlap). Dedicated 100%-width sub-row beneath dish row holds 3 unclipped 1-tap portion chips: "Half ₹180" | "Full ₹290" (selected #643100) | "Family ₹540".
   - Row 2: Vivid #16823B Veg circle, "Paneer Butter Masala", "₹240", right 88x88px photo with 44px "− 1 +" stepper 8px BELOW photo.
   - Row 3: Vivid #16823B Veg circle, "Butter Naan", "₹45", right 88x88px photo with "ADD +" 8px below photo.
5. Single Floating Dark Espresso Checkout Dock (#302314, 2px #ECC164 top progress shimmer): Top caption "Add ₹159 more for Free Delivery (₹399+) · Std ₹25 · Min ₹149" (#F4D484); main row "1 Item · ₹240 (Incl. 5% GST)" (#FBF4E9) + #ECC164 CTA "View Cart →" (#302314 bold).
```

### Prompt `C-02` — Closed Store Read-Only Banner + Portion Variant Bottom Sheet (4+ Variants / Tap Sheet)

```text
Design a mobile web screen (390x844px) for "Bangaru Vakili — Nagaraju Restaurant" (Nalgonda Direct Delivery) using the locked "Royal Editorial Express" (Hybrid) design system, showcasing TWO clean states: the Closed Store read-only editorial menu in the background and an open Crisp White (#FFFFFF) Portion Variant Bottom Sheet in the foreground (used for dishes with 4+ variants or detailed portion selection).

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for the "BANGARU VAKILI" wordmark and sheet dish heading, Plus Jakarta Sans with tabular INR numerals for prices and labels, Noto Sans Telugu for Telugu text. Unified 1.75px line-stroke icons.
- Palette: Dark Espresso (#302314) header with 1px Antique Gold (#C49C57) bottom hairline and #F4D484 wordmark; Royal Ivory (#FBF4E9) uninterrupted menu canvas with 1px #C49C57/35 horizontal hairlines; Crisp White (#FFFFFF) foreground bottom sheet with soft warm shadow (0 4px 20px rgba(48,35,20,0.08)); Dark Burnt Brown (#643100) primary CTAs (#FBF4E9 text); Soft Cream (#F3E7CF) & Warm Ivory (#EFE8D6) selection tints; Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) & Non-Vegetarian Red (#BF3E0A) FSSAI marks. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO bottom navigation tab bar. NO generic fork-and-knife clipart. NO boxed card borders on background menu rows. NO overlapping buttons on food photos. Always render full "EN | తెలుగు".

LAYOUT & CONTENT:
1. Compact Dark Espresso Header (#302314, 1px #C49C57 bottom hairline): Left "BANGARU VAKILI" (#F4D484 Playfair Display); right full "EN | తెలుగు" pill + 1.75px receipt icon.
2. Un-Dismissible Closed Store Strip directly below header (Soft Cream #F3E7CF with 1px #C49C57 bottom rule, #302314 bold text, 1.75px clock icon in #974900): "Store Closed — Opens at 11:30 AM IST · Browse menu now; ordering unlocks at opening."
3. Background Editorial Menu (dimmed slightly beneath sheet, uninterrupted #FBF4E9 canvas with 1px #C49C57/35 hairlines): Dish rows display read-only prices and muted "Opens 11:30 AM" labels cleanly 8px below each 88x88px food photo (no overlap).
4. Foreground Portion Variant Bottom Sheet (62% viewport height, Crisp White #FFFFFF surface, soft warm shadow 0 4px 20px rgba(48,35,20,0.08), 20px top radius, 2px top #C49C57 accent):
   - Sheet Header: Non-Veg Red triangle-in-square (#BF3E0A), Playfair Display title "Chicken Dum Biryani" (#302314), subtitle "Choose portion size (Required)", 44x44px 1.75px close "×" button.
   - 4 Large Radio Option Rows (each >=56px tall, separated by 1px #C49C57/35 hairlines; selected row uses Soft Cream #F3E7CF tint and 2px #643100 indicator):
     * "Half (Single) — Serves 1" | "₹180"
     * "Full — Serves 2" | "₹290" (SELECTED, filled #643100 radio dot, Champagne Gold #F4D484 pill "Most Popular" with #302314 ink)
     * "Family Pack — Serves 4–5" | "₹540"
     * "Jumbo Handi — Serves 7–8" | "₹890" (subtle Rust Brown #974900 "Sold Out" status tag)
   - Bottom Action Bar: 44px quantity stepper "− 1 +" on left + full-width Dark Burnt Brown (#643100) CTA "Add Item · ₹290" (#FBF4E9 text) on right.
```

### Prompt `C-03` — Cart, Nalgonda Landmark-First Address Form & DPDP Rule 3 Consent

```text
Design a mobile web Checkout screen (390x844px) for "Bangaru Vakili — Nagaraju Restaurant" (Nalgonda Direct Delivery) using the locked "Royal Editorial Express" (Hybrid) design system: Hairline Cart Summary, Pricing Breakdown, Nalgonda Landmark-First Address Form, Cooking Note, and unchecked DPDP Act 2023 Rule 3 Consent.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" & section headers, Plus Jakarta Sans with tabular INR numerals, Noto Sans Telugu support. Unified 1.75px line-stroke icons.
- Palette: Compact Dark Espresso (#302314) top bar (1px #C49C57 bottom hairline); uninterrupted Royal Ivory (#FBF4E9) canvas separated ONLY by 1px #C49C57/35 horizontal hairlines (no boxed card borders on cart rows); Soft Cream (#F3E7CF) & Warm Ivory (#EFE8D6) summary/consent strips; Crisp White (#FFFFFF) 48px form inputs; Dark Burnt Brown (#643100) steppers; Golden Champagne (#ECC164) floating CTA; Vivid Vegetarian Green (#16823B — explicitly vivid #16823B green, NOT muted olive) & Non-Vegetarian Red (#BF3E0A) FSSAI marks. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO bottom navigation tab bar. NO generic fork-and-knife clipart. Always render full "EN | తెలుగు".

LAYOUT & CONTENT:
1. Compact Dark Espresso Top Bar (#302314, 1px #C49C57 bottom hairline): 1.75px back arrow + "Checkout · Your Cart" (#F4D484) + "Step 1 of 2" + full "EN | తెలుగు" pill.
2. Uninterrupted #FBF4E9 Cart Rows (1px #C49C57/35 hairlines):
   - Non-Veg triangle (#BF3E0A) "Chicken Dum Biryani [Full]" | 44px "− 1 +" | "₹290".
   - Vivid #16823B Veg circle "Paneer Butter Masala" | "− 1 +" | "₹240".
   - Cooking note input (#FFFFFF): "Cooking note (optional, max 150 chars)" — "e.g., Less spicy, extra raita".
3. Bill Summary Strip (Soft Cream #F3E7CF, 1px #C49C57/35 hairlines):
   - "Item Subtotal: ₹530" | "Delivery Fee: ₹0" + vivid #16823B pill "FREE (≥ ₹399)" (helper: "Min ₹149 · Std ₹25 below ₹399") | "GST (5% Included): ₹25.24" | Bold "Grand Total: ₹530".
4. Nalgonda Landmark-First Address Form (#FBF4E9):
   - Saved chips (#EFE8D6): "Home — Ramagiri (Opp. SBI)" | "Office — Prakasham Bazar".
   - 48px #FFFFFF inputs: "Customer Name *" ("Ramesh Kumar"), "10-Digit Mobile *" ("+91 98480 12345"), "House / Flat No *" ("H.No 4-2-118"), "Colony / Street *" ("Ramagiri Main Road"), prominent "Nearby Landmark (Required) *" ("Opposite SBI Main Branch"), "Locality *" dropdown ("Ramagiri", "Prakasham Bazar", "Clock Tower", "Devarakonda Road") + outlined #8F641D "Use My GPS Pin (Optional)".
5. Unchecked DPDP Rule 3 Consent (Soft Cream #F3E7CF): 24x24px unchecked box + #302314 text: "I consent to Bangaru Vakili collecting my name, mobile, and address to fulfill this order, send WhatsApp updates, and keep tax records. View Privacy Policy."
6. Floating Dark Espresso Dock (#302314, 2px #ECC164 top shimmer): "Total ₹530" (#FBF4E9) + #ECC164 CTA "Continue to Payment →" (#302314 bold).
```

### Prompt `C-04` — Payment Method Selection (UPI Primary, Returning COD Gate, Turnstile WA OTP & `>₹1,500` Cap)

```text
Design a mobile web Payment Selection screen (390x844px) for "Bangaru Vakili — Nagaraju Restaurant" (Nalgonda Direct Delivery) using the locked "Royal Editorial Express" (Hybrid) design system, clearly presenting UPI Primary Checkout alongside Returning-Customer COD verification and statutory guardrails.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for editorial headings, Plus Jakarta Sans with tabular INR numerals for totals, timers, and OTP digits, Noto Sans Telugu support. Unified 1.75px line-stroke icons.
- Palette: Dark Espresso (#302314) compact top bar with 1px #C49C57 bottom hairline; Royal Ivory (#FBF4E9) main canvas; Crisp White (#FFFFFF) payment sheets with soft warm shadow (0 4px 20px rgba(48,35,20,0.08)) and 1px #C49C57/35 keylines; Dark Burnt Brown (#643100) primary CTAs (#FBF4E9 text); Champagne Gold (#F4D484) & Golden Champagne (#ECC164) accent pills (#302314 ink); Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) trust checkmarks; Burnt Orange (#CA6302) & Rust Brown (#974900) COD markers. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO bottom navigation tab bar. NO generic fork-and-knife clipart. Always render full "EN | తెలుగు".

LAYOUT & CONTENT:
1. Compact Dark Espresso Header (#302314, 1px #C49C57 bottom hairline): 1.75px back arrow (#FBF4E9) + "Select Payment" (#F4D484 Playfair Display) + right pill "Ramagiri · ₹530" (#FBF4E9) + full "EN | తెలుగు" toggle.
2. Primary Payment Sheet — Pay Online via UPI (Selected, #FFFFFF with soft warm shadow, 2px #643100 active border):
   - Header: "Pay Online via UPI (Recommended)" (#302314 bold) + Champagne Gold (#F4D484) pill "Instant Confirmation" (#302314 ink).
   - Clean UPI rails row: PhonePe, Google Pay, Paytm, BHIM ("Powered by Cashfree Payments").
   - Primary CTA inside panel: Full-width 48px Dark Burnt Brown (#643100) button "Pay ₹530 via UPI" (#FBF4E9 bold).
3. Secondary Payment Sheet — Cash on Delivery / Doorstep QR (#FFFFFF, 1px #C49C57/35 border):
   - Header: "Cash on Delivery (Cash or Doorstep UPI QR)" with 1.75px Rust Brown (#974900) icon.
   - Rule line (#302314): "Returning customers only · Orders up to ₹1,500 · Max 1 active COD order."
   - Expanded Returning-Customer Verification Drawer inside sheet (Soft Cream #F3E7CF inset):
     * Compact Cloudflare Turnstile verification strip ("Verify you are human ✓" with vivid #16823B check).
     * WhatsApp OTP block: "Enter 6-digit WhatsApp OTP sent to +91 98480 12345" with 6 crisp #FFFFFF 44x48px digit boxes + live timer "Expires in 04:42" + 48px Dark Burnt Brown (#643100) button "Verify & Place COD Order".
4. Compact Eligibility Notices (Warm Ivory #EFE8D6 strips separated by 1px #C49C57/35 hairlines):
   - First-Time Customer rule: "First-time order? Pay via UPI — Cash on Delivery unlocks automatically after your first delivered order."
   - High-Value Cap rule: "Orders above ₹1,500 require online UPI payment."
5. Trust Footer on #FBF4E9: "100% Secure Payments · Auto-Refund on Unfulfilled Orders · FSSAI Lic: 13624000000000".
```

### Prompt `C-05` — Customer Order Tracker (`/order/:id`, `PRINTER_KOT` 2B Projection & Cookie-Gated 4-Digit PIN)

```text
Design a mobile web Order Tracking screen (390x844px) for "Bangaru Vakili — Nagaraju Restaurant" (Nalgonda Direct Delivery) using the locked "Royal Editorial Express" (Hybrid) design system, showing the v2.1.0 PRINTER_KOT customer tracker projection (Decision 2B) and the separate cookie-authenticated 4-digit Delivery Handover PIN card.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" & status headline, Plus Jakarta Sans with tabular INR numerals for order code and amounts, crisp bold monospace for the 4-digit PIN, Noto Sans Telugu support. Unified 1.75px line-stroke icons.
- Palette: Dark Espresso (#302314) compact header with 1px #C49C57 bottom hairline and #F4D484 wordmark; Royal Ivory (#FBF4E9) main canvas; Crisp White (#FFFFFF) status/summary sheets with soft warm shadow (0 4px 20px rgba(48,35,20,0.08)); Soft Cream (#F3E7CF) rider bar; Dark Burnt Brown (#643100) buttons (#FBF4E9 text); Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) for active/prepaid badges; Champagne Gold (#F4D484) PIN highlight box with 2px Deep Royal Gold (#8F641D) border and #302314 ink. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO bottom navigation tab bar. NO generic fork-and-knife clipart. Always render full "EN | తెలుగు".

LAYOUT & CONTENT:
1. Compact Dark Espresso Header (#302314, 1px #C49C57 bottom hairline): Left "BANGARU VAKILI" (#F4D484 Playfair Display) + order pill "NLG-261210-042" (#FBF4E9 tabular); right full "EN | తెలుగు" pill + 1.75px receipt icon.
2. Live Status Hero Sheet (#FFFFFF, soft warm shadow 0 4px 20px rgba(48,35,20,0.08), 1px #C49C57/35 keyline):
   - Status Badge (vivid #16823B pill, #FFFFFF bold): "OUT FOR DELIVERY"
   - Headline (#302314 Playfair Display): "Your order is out for delivery with Ravi"
   - Compact 3-Step PRINTER_KOT Progress Rail (Decision 2B — NO internal cooking or packed steps shown):
     * Step 1: "Order Received ✓" (completed, vivid #16823B)
     * Step 2: "Out for Delivery ●" (active, #643100)
     * Step 3: "Delivered" (upcoming, #EFE8D6)
   - Rider Contact Row (Soft Cream #F3E7CF): "Delivery Partner: Ravi" + 44px outlined #643100 button with 1.75px phone icon "Call Ravi".
   - Subtle inset caption explaining Decision 2B: "Prior stage before dispatch: Order Received (Confirming & preparing in kitchen)".
3. Cookie-Authenticated 4-Digit Delivery Handover PIN Card (Champagne Gold #F4D484 fill, 2px #8F641D border):
   - Label (#302314 bold): "DELIVERY HANDOVER PIN"
   - Giant spaced 4-digit code (#302314, 36px bold monospace): "4  8  2  1"
   - Helper (#302314): "Share this 4-digit PIN with Ravi only at doorstep handover. Hidden on forwarded public links."
   - Fallback recovery link (#643100 bold): "Opened in another browser? Verify via WhatsApp to view PIN".
4. Order & Payment Summary (#FFFFFF, soft warm shadow):
   - Solid vivid #16823B pill "✓ PREPAID UPI · ₹530 (Paid)"
   - Items: "1× Chicken Dum Biryani [Full], 1× Paneer Butter Masala"
   - Outlined #643100 button (44px): "View / Print GST Tax Invoice".
5. Footer on #FBF4E9: "Last updated 8s ago · Refresh" + "Need help? Call Counter: +91 90000 00000".
```

### Prompt `C-06` — Post-Delivery Screen (`DELIVERED`, Inline 7-Day 5-Star Rating + GST Tax Invoice Modal)

```text
Design a mobile web Post-Delivery screen (390x844px) for "Bangaru Vakili — Nagaraju Restaurant" (Nalgonda Direct Delivery) using the locked "Royal Editorial Express" (Hybrid) design system, showcasing the Delivered confirmation, the inline 1-time 5-star Rating widget (7-day window), and the Crisp White statutory GST Tax Invoice receipt sheet.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" & confirmation heading, Plus Jakarta Sans with tabular INR numerals for GST invoice breakdown, Noto Sans Telugu support. Unified 1.75px line-stroke icons.
- Palette: Dark Espresso (#302314) compact top header with 1px #C49C57 bottom hairline and #F4D484 wordmark; Royal Ivory (#FBF4E9) canvas; Crisp White (#FFFFFF) rating & receipt sheets with soft warm shadow (0 4px 20px rgba(48,35,20,0.08)); Soft Cream (#F3E7CF) & Warm Ivory (#EFE8D6) chips; Dark Burnt Brown (#643100) primary CTA (#FBF4E9 text); Deep Royal Gold (#8F641D) & Golden Champagne (#ECC164) star accents; Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) delivered checkmark. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO bottom navigation tab bar. NO generic fork-and-knife clipart. Always render full "EN | తెలుగు".

LAYOUT & CONTENT:
1. Compact Dark Espresso Header (#302314, 1px #C49C57 bottom hairline): "BANGARU VAKILI" (#F4D484) + "NLG-261210-042" (#FBF4E9) + full "EN | తెలుగు" pill + 1.75px receipt icon.
2. Delivered Confirmation Strip (Soft Cream #F3E7CF, 1px #16823B border):
   - Vivid #16823B 1.75px check-circle icon + Playfair Display title (#302314): "Delivered at 8:42 PM IST"
   - Subtitle: "Thank you for ordering directly from Bangaru Vakili, Nalgonda."
3. Inline 1-Time 5-Star Rating Sheet (#FFFFFF, soft warm shadow 0 4px 20px rgba(48,35,20,0.08), 1px #C49C57/35 keyline):
   - Heading: "Rate Your Delivery" (#302314 bold) + caption "One-time rating · Open for 7 days".
   - 5 Large Star Tap Targets (48x48px each): 4 stars filled in Deep Royal Gold (#8F641D) with #ECC164 highlight, 5th outlined in #C49C57.
   - Selectable Quick Tags (Warm Ivory #EFE8D6 pills; selected in #643100 with #FBF4E9 text): "Hot & Fresh ✓", "Fast Delivery ✓", "Good Packaging", "Tasty Food", "Polite Rider".
   - Optional note input (200 char max): "Share a quick note for our kitchen (optional)..."
   - Primary 48px CTA (#643100, #FBF4E9 bold): "Submit Rating".
4. Statutory GST Tax Invoice Receipt Modal Card (#FFFFFF, soft warm shadow, 1px #C49C57/35 keyline, tabular numerals):
   - Header: "TAX INVOICE — DIRECT DELIVERY" | "Bangaru Vakili (Nagaraju Restaurant), Near Shivaji Statue, Nalgonda"
   - Statutory Meta: "GSTIN: 36XXXXX0000X1Z5 · FSSAI Lic: 13624000000000 · SAC: 996331"
   - Line Items: "1× Chicken Dum Biryani [Full] ₹290.00", "1× Paneer Butter Masala ₹240.00", "Delivery Fee ₹0.00"
   - Tax Math: "Taxable Value ₹504.76 | CGST @ 2.5% ₹12.62 | SGST @ 2.5% ₹12.62 | Round Off ₹0.00"
   - Bold Total: "Grand Total (Incl. 5% GST): ₹530.00 · Paid via UPI (UTR: 634419820412)"
   - Outlined #643100 44px button: "Print / Save Invoice".
```

### Prompt `C-07` — Customer Telugu (`తెలుగు`) Language Mode Variant (Hairline Menu + 100%-Width Portion Sub-Row + Tracker)

```text
Design a mobile web screen (390x844px) for "Bangaru Vakili — Nagaraju Restaurant" (Nalgonda Direct Delivery) rendered natively in TELUGU (తెలుగు) using the locked "Royal Editorial Express" (Hybrid) design system and Android Noto Sans Telugu typography (line-height 1.5 so Telugu vowel signs and conjuncts never clip or collide).

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display + Noto Sans Telugu for header wordmark "బంగారు వాకిలి" / "BANGARU VAKILI", Noto Sans Telugu for all Telugu dish names and labels, Plus Jakarta Sans tabular Western Arabic numerals (₹180, ₹290, ₹540, ₹399, ₹149, NLG-261210-042, 4821) for instant legibility. Unified 1.75px line-stroke icons.
- Palette: Dark Espresso (#302314) compact top header with 1px Antique Gold (#C49C57) bottom hairline; uninterrupted Royal Ivory (#FBF4E9) menu canvas separated ONLY by 1px #C49C57/35 horizontal hairlines; Crisp White (#FFFFFF) tracker sheet with soft warm shadow (0 4px 20px rgba(48,35,20,0.08)); Dark Burnt Brown (#643100) buttons (#FBF4E9 text); Golden Champagne (#ECC164) dock CTA & Champagne Gold (#F4D484) PIN card (#302314 ink); Vivid Vegetarian Green (#16823B — explicitly vivid #16823B green, NOT muted olive) & Non-Vegetarian Red (#BF3E0A) FSSAI marks. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO bottom navigation tab bar. NO generic fork-and-knife clipart. NO boxed borders on menu rows. NO overlapping buttons on food photos. NO clipped inline portion pills. Always render full "EN | తెలుగు" (NEVER truncated).

LAYOUT & CONTENT (Top 62% Telugu Editorial Menu, Bottom 38% Telugu Tracker Preview):
1. Compact Dark Espresso Header (#302314, 1px #C49C57 bottom hairline): Left "బంగారు వాకిలి" (#F4D484) with subtitle "• ఓపెన్ · 30 నిమి · ₹399+ ఉచిత డెలివరీ" (vivid #16823B live dot); right full "EN | తెలుగు" pill ("తెలుగు" active in #ECC164 with #302314 ink) + 1.75px receipt icon.
2. Underline Category Tabs on #FBF4E9: "బిర్యానీ (8)" (active 2px #643100 underline), "స్టార్టర్స్", "కూరలు", "రోటీలు", "భోజనం".
3. Uninterrupted #FBF4E9 Editorial Dish Rows (1px #C49C57/35 horizontal hairlines):
   - Row 1 (Multi-Portion): Non-Veg Red triangle (#BF3E0A), "చికెన్ దమ్ బిర్యానీ" (20px bold Noto Sans Telugu), "₹180–₹540", right 88x88px food photo with "జోడించండి +" (44px, #643100) cleanly 8px BELOW the photo. Dedicated 100%-width sub-row beneath the dish row holding 3 unclipped 1-tap portion chips: "హాఫ్ ₹180" | "ఫుల్ ₹290" (selected #643100) | "ఫ్యామిలీ ₹540".
   - Row 2: Vivid #16823B Veg circle, "పనీర్ బటర్ మసాలా", "₹240", right 88x88px photo with "− 1 +" stepper cleanly 8px below photo.
4. Floating Dark Espresso MOV Strip (#302314, 2px #ECC164 top shimmer): "ఉచిత డెలివరీ (₹399+) కోసం ఇంకా ₹159 · కనీస ఆర్డర్ ₹149 · స్టాండర్డ్ ₹25".
5. Telugu Order Tracker Sheet (#FFFFFF, soft warm shadow): Order "NLG-261210-042" | Vivid #16823B pill "డెలివరీకి బయలుదేరింది" | 3-Step PRINTER_KOT Rail: "ఆర్డర్ అందింది ✓" → "డెలివరీకి బయలుదేరింది ●" → "డెలివరీ అయింది" | Champagne Gold (#F4D484) PIN box: "కస్టమర్ 4-అంకెల పిన్: 4 8 2 1" (#302314 bold).
```

---

## Project 2 — Counter ST-13 Desktop (`1366×768`, Royal Editorial Express Ops)

*Visual Inheritance:* Compact `52px` **Dark Espresso `#302314`** top operations bar (`#F4D484` `BANGARU VAKILI · COUNTER`, dual-printer pills `BILL: ONLINE` / `KOT: ONLINE`, 1-tap **`Quick OOS`** button, audio-armed indicator, staff badge) over a **Warm Ivory `#EFE8D6`** board with crisp **`#FFFFFF` tonal cards** (`#C49C57/30` keylines, zero heavy border clutter, `#302314` ink, `#643100` primary buttons).

### Prompt `CT-01` — Main 3-Column Rush Board (`PRINTER_KOT` Day-0 Mode, 1-Tap Dispatch)

```text
Design a high-density desktop operational dashboard (1366x768px) for the Counter Staff Portal (/counter) of "Bangaru Vakili — Nagaraju Restaurant" running on Counter PC ST-13 alongside Petpooja POS in Day-0 PRINTER_KOT mode, using the locked "Royal Editorial Express" (Hybrid) design system.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" wordmark, Plus Jakarta Sans with tabular numerals for order codes (NLG-...), timers, and INR totals. Unified 1.75px line-stroke icons everywhere.
- Palette: Compact 52px Dark Espresso (#302314) top bar with 1px Antique Gold (#C49C57) bottom hairline; Warm Ivory (#EFE8D6) 3-column board; Crisp White (#FFFFFF) tonal order cards with subtle 1px #C49C57/30 keylines (zero heavy border clutter); Soft Cream (#F3E7CF) column headers; Dark Espresso (#302314) ink; Dark Burnt Brown (#643100) primary buttons (#FBF4E9 text); Golden Champagne (#ECC164) & Champagne Gold (#F4D484) dark-bar accents; Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) for ONLINE & PREPAID pills; Burnt Orange (#CA6302) / Rust Brown (#974900) hatched COD badges; Non-Vegetarian Red (#BF3E0A) urgent tags. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO glassmorphism.

LAYOUT & CONTENT:
1. Compact 52px Dark Espresso Top Operations Bar (#302314, 1px #C49C57 bottom hairline):
   - Left: Playfair Display "BANGARU VAKILI" (#F4D484) + "· COUNTER" (#FBF4E9) + pill "PRINTER_KOT" (#F4D484, #302314 bold).
   - Center-Left Dual-Printer Pills: Vivid #16823B "● BILL: ONLINE" and "● KOT: ONLINE", plus 1.75px speaker icon "Audio Armed 85%".
   - Right: Golden Champagne (#ECC164, #302314 bold) 1-tap "Quick OOS" button, outlined "Store Open", links "Settlements" & "History", Staff Badge "ST-13 · Raju".
2. 3-Column Rush Board on Warm Ivory (#EFE8D6, 12px gaps):
   - COL 1 — "Incoming Queue (2)" (#F3E7CF header):
     * Card 1 (#FFFFFF, 2px #CA6302 amber SLA bar): "NLG-261210-044" | "CLOCK TOWER" | Timer "03:12" | Vivid #16823B "PREPAID ₹540" | "1× Chicken Dum Biryani [Family]". Actions: #643100 "Accept & Print KOT" + outlined "Reject".
     * Card 2 (#FFFFFF): "NLG-261210-045" | "RAMAGIRI" | "00:45" | Hatched COD "COD ₹365" | "1× Mutton Biryani [Full]". Actions: "Accept & Print KOT" / "Reject".
   - COL 2 — "Kitchen / KOT Printed (2)" (Decision 3A Direct 1-Tap Dispatch):
     * Card 3 (#FFFFFF): "NLG-261210-042" | "RAMAGIRI" | Vivid #16823B "kot_printed_at 20:14 ✓" | "PREPAID ₹530" | "1× Chicken Dum Biryani [Full], 1× Paneer Butter Masala".
     * Direct 1-Tap Rider Strip: "Assign Rider & Print Bill:" + chips "Ravi (1)" (#643100), "Suresh (4 ⚠)" (amber >3 bags), "Kiran (5 FULL)" (disabled). Links: "Reprint KOT" | "Cancel Override".
   - COL 3 — "Out for Delivery (2)" (DISPATCHED):
     * Card 4 (#FFFFFF): "NLG-261210-039" | "PRAKASHAM BAZAR" | "Rider: Ravi · 14m ago" | Hatched "COD ₹423" | Buttons: "Reassign", "Resend PIN", "Reprint Bill".
```

### Prompt `CT-02` — Critical Alerts (`EXCEPTION_REVIEW`, `>90s` `KOT_PRINT_ALERT` + `E26` Fallback) & Verbal-Stop Cancel Modal

```text
Design a desktop operational screen (1366x768px) for the Counter Staff Portal (/counter) of "Bangaru Vakili — Nagaraju Restaurant" using the locked "Royal Editorial Express" (Hybrid) design system, displaying the critical rush-hour failure & cancellation controls: flashing RED >90s KOT_PRINT_ALERT banner with E26 Counter-printer fallback, pinned EXCEPTION_REVIEW alert, and the mandatory verbal-stop COUNTER_CANCEL_OVERRIDE modal.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" wordmark, Plus Jakarta Sans with tabular numerals for elapsed timers, order codes, and refund amounts. Unified 1.75px line-stroke icons.
- Palette: Compact 52px Dark Espresso (#302314) top bar (#F4D484 wordmark, 1px #C49C57 bottom hairline); Warm Ivory (#EFE8D6) board canvas; Crisp White (#FFFFFF) tonal cards and centered modal (soft warm shadow 0 4px 20px rgba(48,35,20,0.08)); Dark Burnt Brown (#643100) buttons; Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) for BILL: ONLINE; Non-Vegetarian Red (#BF3E0A) for flashing alert banners & KOT: OFFLINE (#FFFFFF bold text); Champagne Gold (#F4D484) high-contrast fallback CTA (#302314 bold ink). NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO glassmorphism.

LAYOUT & CONTENT:
1. Compact 52px Dark Espresso Top Operations Bar (#302314): "BANGARU VAKILI · COUNTER" | Dual-printer pills showing vivid #16823B "● BILL: ONLINE" and pulsing Red #BF3E0A "● KOT: OFFLINE" | Golden Champagne "Quick OOS" button | Audio-armed indicator | Staff badge "ST-13 · Raju".
2. Stacked Pinned Critical Alert Banners directly below dark header:
   - Banner 1 (Flashing Solid Red #BF3E0A, #FFFFFF bold text): "⚠ KOT PRINT ALERT (>90s) — Order NLG-261210-043 KOT failed on KITCHEN_KOT (Elapsed: 104s)" | Right-side 1-tap recovery buttons: Crisp White (#FFFFFF, #BF3E0A bold) "Reprint KOT" AND Champagne Gold (#F4D484, #302314 bold) "Fallback Print on Counter Printer" (E26).
   - Banner 2 (Rust Brown #974900, #FFFFFF text): "EXCEPTION REVIEW (1) — NLG-261210-046 Prepaid ₹540 arrived with STOCK_CONFLICT" | Buttons: "Accept & Print KOT" / "Reject & 1-Click Cashfree Refund".
3. Foreground Centered Modal Overlay (540px wide, #FFFFFF, 2px #BF3E0A top accent, soft warm shadow):
   - Title (#BF3E0A bold): "Cancel Order NLG-261210-042 (After KOT Printed)"
   - Info strip (Soft Cream #F3E7CF, #302314): "Prepaid ₹530 — Cancelling automatically queues a 100% Cashfree Standard Refund and prints a 5-beep CANCELLED — STOP COOKING slip on KITCHEN_KOT."
   - Dropdown: "Cancellation Reason *" → "Customer called to cancel".
   - Mandatory Verbal-Stop Safety Checkbox (Warm Ivory #EFE8D6 box, 2px #BF3E0A border, 24x24px checkbox): "I have verbally confirmed with Kitchen to STOP COOKING NLG-261210-042 (verbal_kitchen_stop_confirmed — Required)".
   - Modal Footer: Outlined "Keep Order" + solid Red (#BF3E0A, #FFFFFF bold) "Confirm Cancel & Refund ₹530" (clearly shown disabled until checkbox is ticked).
```

### Prompt `CT-03` — Rider Allocation Fallback, `409 RIDER_OFF_DUTY`, `E5` Custody & Dead-Phone Override Modals

```text
Design a desktop operational reference screen (1366x768px) for Counter ST-13 (/counter) of "Bangaru Vakili — Nagaraju Restaurant" using the locked "Royal Editorial Express" (Hybrid) design system, showcasing a clean 2x2 grid of the 4 critical Counter Rider Dispatch & Exception Modals over the Warm Ivory operational canvas.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" wordmark, Plus Jakarta Sans with tabular INR numerals for order codes, bag counts, and locked cash amounts. Unified 1.75px line-stroke icons.
- Palette: Compact 52px Dark Espresso (#302314) top operations bar (#F4D484 wordmark, 1px #C49C57 bottom hairline, vivid #16823B BILL: ONLINE & KOT: ONLINE pills, Golden Champagne #ECC164 Quick OOS button, staff badge); Warm Ivory (#EFE8D6) background canvas; Crisp White (#FFFFFF) tonal modal cards with subtle #C49C57/30 keylines and soft warm shadow (0 4px 20px rgba(48,35,20,0.08)); Dark Espresso (#302314) ink; Dark Burnt Brown (#643100) primary actions (#FBF4E9 text); Burnt Orange (#CA6302) warnings; Non-Vegetarian Red (#BF3E0A) custody/dispute borders; Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) status pills. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO heavy border clutter. NO glassmorphism.

LAYOUT & CONTENT (4 Labeled Crisp White Modal Cards in a 2x2 Grid below the 52px Dark Espresso Bar):
1. Modal 1 (Top-Left) — "0 On-Duty Riders Fallback":
   - Header: "Assign Rider — NLG-261210-042"
   - Amber alert strip (Warm Ivory #EFE8D6, 2px #CA6302 left bar): "No riders are currently marked On-Duty."
   - Expandable "Off-Duty Riders (2)" list: Rows for "Ravi (0 bags)" and "Suresh (0 bags)", each with a 1-tap Dark Burnt Brown (#643100) button "Mark On-Duty & Assign".
2. Modal 2 (Top-Right) — "409 RIDER_OFF_DUTY Race Recovery":
   - Header: "Ravi Just Went Off-Duty"
   - Body (#302314): "Ravi toggled Off-Duty moments ago before dispatch completed. Choose another rider or override."
   - Footer: Outlined "Pick Another Rider" | #643100 "Mark On-Duty & Assign Anyway".
3. Modal 3 (Bottom-Left) — "E5 Rider Reassignment (Physical Custody Gate)":
   - Header: "Reassign Order NLG-261210-039"
   - Red-accented Custody Gate Checkbox (2px #BF3E0A border, 24x24px box): "I confirm the food bag for NLG-261210-039 is physically back at the Counter (Required before reassigning)."
   - Rider selector chips: "Suresh (1)", "Kiran (2)" + helper "New 4-digit PIN & WA #3 dispatch message will send automatically."
   - Footer: "Cancel" | #643100 "Confirm Reassign & Print Bill".
4. Modal 4 (Bottom-Right) — "Dead Rider Phone Recovery (COUNTER_RECORD_CASH_AND_OVERRIDE)":
   - Header: "Record Cash & Voice-Verified Delivery — NLG-261210-038"
   - Soft Cream (#F3E7CF) summary: "COD Order · Immutable Cash Amount: ₹423 (Assigned to Ravi)"
   - Checkbox: "Called customer & confirmed food delivered and ₹423 cash paid" + Reason dropdown ("RIDER_PHONE_DEAD").
   - Footer: #643100 button "Record ₹423 Cash to Ravi & Mark Delivered".
```

### Prompt `CT-04` — End-of-Shift Rider Cash Settlements (`/counter/settlements`)

```text
Design a desktop operational accounting screen (1366x768px) for "/counter/settlements" of "Bangaru Vakili — Nagaraju Restaurant" (Counter ST-13) using the locked "Royal Editorial Express" (Hybrid) design system, showing the End-of-Shift Batch Cash Tally separating Cash Expected vs. Doorstep Cashfree QR Confirmed, plus the Short-Cash Discrepancy Note panel.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" wordmark, Plus Jakarta Sans with strict tabular INR numerals for ledger columns and cash counts. Unified 1.75px line-stroke icons.
- Palette: Compact 52px Dark Espresso (#302314) top bar (#F4D484 wordmark, 1px #C49C57 bottom hairline, vivid #16823B BILL: ONLINE & KOT: ONLINE pills, Golden Champagne #ECC164 Quick OOS button, staff badge); Warm Ivory (#EFE8D6) workspace; Crisp White (#FFFFFF) tonal KPI cards, rider table, and tally drawer with subtle #C49C57/30 keylines; Soft Cream (#F3E7CF) table headers; Dark Espresso (#302314) ink; Dark Burnt Brown (#643100) primary actions (#FBF4E9 text); Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) for auto-settled QR pills; Non-Vegetarian Red (#BF3E0A) shortage alerts; Burnt Orange (#CA6302) / Rust Brown (#974900) pending cash indicators. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO glassmorphism.

LAYOUT & CONTENT:
1. Compact 52px Dark Espresso Top Operations Bar (#302314): "BANGARU VAKILI · SETTLEMENTS" (#F4D484/#FBF4E9) | Dual-printer pills "● BILL: ONLINE" & "● KOT: ONLINE" (#16823B) | "Quick OOS" | Back to "/counter" | Date pill "10 Dec 2026 (IST)" | Staff "ST-13 · Raju".
2. Executive Shift KPI Strip (3 Crisp White #FFFFFF tonal cards, #C49C57/30 keylines):
   - "Pending Rider Cash to Collect: ₹3,240" (#974900 bold tabular)
   - "Doorstep Cashfree UPI QR (Auto-Settled to Bank): ₹1,860" (vivid #16823B bold, caption "Excluded from cash till")
   - "Acknowledged Cash Today: ₹4,120" (#302314 bold).
3. Main Split Layout (Left 58% Rider Table, Right 42% Active Tally Drawer):
   - Left Table (#FFFFFF, Soft Cream #F3E7CF header): Columns Rider | Pending Cash Orders | Expected Cash | Doorstep QR (Bank) | Action.
     * Row 1 (Selected, Soft Cream tint): "Ravi" | "5 orders" | "₹2,140" | "₹1,120 (Bank)" | Active "Settling..."
     * Row 2: "Suresh" | "3 orders" | "₹1,100" | "₹740 (Bank)" | Outlined "Settle Cash"
   - Right Active Tally Panel (#FFFFFF, 2px #643100 top accent, soft warm shadow):
     * Header: "Settle Shift Cash — Ravi (5 COD Cash Orders)"
     * Compact itemized list: "NLG-261210-031 ₹420", "NLG-261210-035 ₹380", "NLG-261210-038 ₹423", "NLG-261210-040 ₹517", "NLG-261210-041 ₹400".
     * Expected Cash (locked read-only): "₹2,140" | Actual Cash Counted input: "2090".
     * Live Shortage Alert Box (2px #BF3E0A border, light warm tint): "Shortage Detected: −₹50 — Mandatory Discrepancy Note Required (min 5 chars)"
     * Textarea: "Reason for shortage/excess *" → "Ravi used ₹50 for emergency petrol refill; receipt attached."
     * Full-width #643100 CTA: "Acknowledge ₹2,090 & Log −₹50 Discrepancy".
```

### Prompt `CT-05` — Counter `Quick OOS` Slide-Over Drawer (Sub-3-Second Live Menu Sync)

```text
Design a desktop operational screen (1366x768px) for Counter ST-13 (/counter) of "Bangaru Vakili — Nagaraju Restaurant" using the locked "Royal Editorial Express" (Hybrid) design system, showing the persistent 1-tap "Quick OOS" (Out-of-Stock) Slide-Over Drawer open on the right side over the live 3-column Counter board so staff can mark dishes or individual portion variants Sold Out in under 3 seconds during Day-0 PRINTER_KOT rush.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" wordmark, Plus Jakarta Sans with tabular INR numerals for variant prices and menu version. Unified 1.75px line-stroke icons.
- Palette: Compact 52px Dark Espresso (#302314) top operations bar (#F4D484 wordmark, vivid #16823B BILL: ONLINE & KOT: ONLINE pills, highlighted Golden Champagne #ECC164 Quick OOS button, staff badge); Warm Ivory (#EFE8D6) background board dimmed 25%; Crisp White (#FFFFFF) 460px slide-over drawer with 2px #C49C57 left hairline and soft warm shadow (0 4px 20px rgba(48,35,20,0.08)); Soft Cream (#F3E7CF) drawer header; Dark Espresso (#302314) ink; Vivid Vegetarian Green (#16823B — explicitly vivid #16823B green, NOT muted olive) for real sliding "Available" switches & Veg FSSAI circles; Non-Vegetarian Red (#BF3E0A) for "SOLD OUT" pills & Non-Veg FSSAI triangles. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO glassmorphism.

LAYOUT & CONTENT:
1. Background (dimmed 25%): 52px Dark Espresso header + 3-column Warm Ivory Counter rush board with the Golden Champagne "Quick OOS" header button visibly active.
2. Right Slide-Over Drawer (460px wide, full 768px height, #FFFFFF):
   - Drawer Header (Soft Cream #F3E7CF, 1px #C49C57/35 bottom hairline): Title "Quick Out-of-Stock (Live Menu Sync)" (#302314 bold) | Subtitle "Updates Customer QR menu in < 1 second" | 1.75px close "×".
   - Search Bar + Filter Pills: Search input "Type dish name (e.g., Biryani, Naan)..." | Filter pills: "All (42)" (#643100 active) and "Currently Sold Out (2)" (#BF3E0A badge).
   - Category & Variant Toggle List (48px rows separated by 1px #C49C57/30 hairlines, real sliding toggle switches):
     * Category Row: "Biryanis" with category-level sliding toggle ON (vivid #16823B).
     * Dish Row 1: Non-Veg Red triangle (#BF3E0A) "Chicken Dum Biryani" (toggle ON) with indented portion sub-rows:
       - "Half (₹180)" → vivid #16823B toggle ON
       - "Full (₹290)" → vivid #16823B toggle ON
       - "Family Pack (₹540)" → toggle OFF with solid Red pill "SOLD OUT" (#BF3E0A, #FFFFFF text)
     * Dish Row 2: Non-Veg Red triangle (#BF3E0A) "Mutton Haleem" → toggle OFF with Red pill "SOLD OUT".
     * Dish Row 3: Vivid #16823B Veg circle "Butter Naan" → vivid #16823B toggle ON.
   - Drawer Footer (Warm Ivory #EFE8D6, 1px #C49C57/35 top rule): "menu_version: v18 · Synced live via SSE · PRINTER_KOT".
```

---

## Project 3 — Delivery Boy Mobile PWA (`360×800`, Outdoor Sunlight WCAG AAA)

*Visual Inheritance:* Compact **Dark Espresso `#302314`** header (`#F4D484` `BANGARU VAKILI · RIDER`, full `EN | తెలుగు` pill, high-visibility `On-Duty` sliding toggle) over `#FBF4E9`/`#FFFFFF` ultra-high-contrast cards (`>= 7:1` AAA), unmistakable color-blind-safe payment banners (`#16823B`/`#0F5127` solid Prepaid vs. bold hatched `#CA6302`/`#974900` COD), and `>= 56px` thumb targets.

### Prompt `D-01` — Rider Active Deliveries Dashboard (`EN | తెలుగు`, On-Duty Sliding Switch, Prepaid vs. COD Cards)

```text
Design a mobile PWA screen (360x800px) for the Delivery Boy Portal (/delivery) of "Bangaru Vakili — Nagaraju Restaurant" built for bright outdoor Nalgonda sunlight using the locked "Royal Editorial Express" (Hybrid) design system with strict WCAG AAA (>= 7:1 contrast) and >= 56px thumb targets.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" wordmark, Plus Jakarta Sans extra-bold with tabular INR numerals for order codes and collection amounts, Noto Sans Telugu support. Unified 1.75px line-stroke icons.
- Palette: Compact Dark Espresso (#302314) top header with 1px Antique Gold (#C49C57) bottom hairline and #F4D484 wordmark; Royal Ivory (#FBF4E9) canvas; Crisp White (#FFFFFF) ultra-high-contrast delivery cards (15.26:1 #302314 ink on #FFFFFF); Dark Burnt Brown (#643100) 56px primary buttons (#FBF4E9 text, 9.70:1 AAA); Prepaid Banner: solid deep green (#0F5127 fill paired with vivid #16823B accent — explicitly vivid green, NOT muted olive — and #FFFFFF extra-bold text, >= 8:1 AAA); COD Banner: bold diagonal-hatched Burnt Orange (#CA6302) + Rust Brown (#974900) border/pattern with crisp #FFF3E0 fill & #302314 extra-bold text (>= 12:1 AAA). NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO low-contrast grey text. Always render full "EN | తెలుగు" (NEVER truncated).

LAYOUT & CONTENT:
1. Compact Dark Espresso Header (#302314, 1px #C49C57 bottom hairline):
   - Left: "BANGARU VAKILI · RIDER" (#F4D484/#FBF4E9) with subtitle "Ravi".
   - Right: Full "EN | తెలుగు" bordered pill + high-visibility real sliding "On-Duty" toggle switch (vivid #16823B active track, "ON" label).
2. Cash-in-Hand Summary Strip (Soft Cream #F3E7CF, 1px #C49C57/35 bottom hairline):
   - Left: "Cash Owed to Counter:" (#302314) | Right extra-bold #302314: "₹1,240 (2 COD)" | Link "History".
3. Active Bag Cards (2 bags assigned, 14px gap):
   - BAG CARD 1 (COD — #FFFFFF, 3px #974900 border):
     * Top Color-Blind-Safe Payment Banner (bold diagonal-hatched #CA6302/#974900 header strip, #FFF3E0 fill, #302314 18px extra-bold): "₹ COLLECT ₹640 CASH/QR"
     * Order Header: Giant "NLG-261210-042" (22px bold #302314) + Champagne Gold (#F4D484) Area Pill "RAMAGIRI" (#302314 bold).
     * Address (#302314): "Ramesh Kumar · H.No 4-2-118, Opp. SBI Main Branch".
     * Quick Utility Row (two 56px outlined buttons with 1.75px icons): "Call Customer" | "Open Maps".
     * Primary 56px CTA (#643100 fill, #FBF4E9 bold): "Start Doorstep Handover →".
   - BAG CARD 2 (PREPAID — #FFFFFF, 3px #16823B border):
     * Top Payment Banner (solid #0F5127/#16823B, #FFFFFF 18px extra-bold): "✓ PREPAID — DO NOT COLLECT"
     * Order Header: "NLG-261210-043" + Area Pill "CLOCK TOWER" | 56px CTA "Start Doorstep Handover →".
```

### Prompt `D-02` — Doorstep Handover Wizard Step 1 (`AWAITING_COD_SETTLEMENT`: Fixed Cash OR Cashfree Dynamic QR)

```text
Design a mobile PWA screen (360x800px) for the Delivery Boy Portal (/delivery) of "Bangaru Vakili — Nagaraju Restaurant" using the locked "Royal Editorial Express" (Hybrid) design system with strict outdoor sunlight WCAG AAA (>= 7:1 contrast) and >= 56px thumb buttons, showing Doorstep Handover Wizard Step 1: COD Payment Settlement (Fixed ₹640 Cash OR Cashfree Dynamic UPI QR, Pay-First before PIN).

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" wordmark, Plus Jakarta Sans extra-bold with tabular INR numerals for the locked ₹640 amount and QR countdown timer. Unified 1.75px line-stroke icons.
- Palette: Compact Dark Espresso (#302314) top header with 1px #C49C57 bottom hairline and #F4D484 wordmark; Royal Ivory (#FBF4E9) canvas; Crisp White (#FFFFFF) QR card with soft warm shadow; Dark Espresso (#302314) primary text; Dark Burnt Brown (#643100) 56px primary CTAs (#FBF4E9 text); Hatched Burnt Orange (#CA6302) & Rust Brown (#974900) COD collection banner; Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) UPI live status accent; Non-Vegetarian Red (#BF3E0A) escape action. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO free-text amount edit box. Always render full "EN | తెలుగు".

LAYOUT & CONTENT:
1. Compact Dark Espresso Wizard Header (#302314, 1px #C49C57 bottom hairline): 1.75px back arrow (#FBF4E9) + "NLG-261210-042 · RAMAGIRI" (#F4D484 bold) + full "EN | తెలుగు" pill + sub-bar "Step 1: Collect ₹640  →  Step 2: 4-Digit PIN" (#FBF4E9).
2. Immutable Amount Banner (bold hatched #CA6302/#974900 border, #FFF3E0 fill, #302314 extra-bold):
   - "₹ COLLECT ₹640 CASH/QR (EXACT)" (22px extra-bold, locked — zero edit input)
   - Caption: "Single rail only: 100% Cash OR 100% Cashfree QR. 4-digit PIN unlocks after payment."
3. Active Cashfree Dynamic QR Card (#FFFFFF, 2px #643100 border):
   - Header: "Ask Customer to Scan UPI QR" (#302314 bold) + live countdown pill "Expires 04:28".
   - Centered crisp QR code (196x196px) with "Cashfree Dynamic UPI · ₹640.00" caption.
   - Two stacked 56px thumb buttons below QR:
     * Primary (#643100 fill, #FBF4E9 bold): "Check Payment Status" (manual poll for weak Nalgonda 4G)
     * Secondary (outlined 2px #974900, #302314 bold): "Switch to Cash"
4. Direct Cash Confirmation Strip (Soft Cream #F3E7CF, 1px #C49C57/35):
   - Full-width 56px button (#302314 fill, #FBF4E9 bold): "Collected Exact Cash ₹640 →"
5. Bottom Escape Button: 48px outlined #BF3E0A button "Customer Unreachable / Failed Delivery".
```

### Prompt `D-03` — Doorstep Handover Wizard Step 2 (`AWAITING_OTP` 4-Digit PIN Keypad + `OTP_LOCKED` State)

```text
Design a mobile PWA screen (360x800px) for the Delivery Boy Portal (/delivery) of "Bangaru Vakili — Nagaraju Restaurant" using the locked "Royal Editorial Express" (Hybrid) design system with strict outdoor sunlight WCAG AAA (>= 7:1 contrast) and >= 56px thumb targets, showing Doorstep Handover Wizard Step 2: the oversized 4-Digit Customer Delivery PIN Keypad plus an inset preview of the non-terminal OTP_LOCKED recovery state.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" wordmark, Plus Jakarta Sans extra-bold with tabular numerals for the 4-digit PIN boxes and keypad digits. Unified 1.75px line-stroke icons.
- Palette: Compact Dark Espresso (#302314) header with 1px #C49C57 bottom hairline; Royal Ivory (#FBF4E9) canvas; Crisp White (#FFFFFF) keypad keys with 1px #C49C57/35 keylines; Dark Espresso (#302314) bold ink; Dark Burnt Brown (#643100) 56px confirm CTA (#FBF4E9 text); Solid deep green (#0F5127 paired with vivid #16823B — vivid green, NOT muted olive) payment-settled banner (#FFFFFF bold text); Non-Vegetarian Red (#BF3E0A) OTP_LOCKED inset border. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO small keypad keys (<56px). Always render full "EN | తెలుగు".

LAYOUT & CONTENT:
1. Compact Dark Espresso Wizard Header (#302314, 1px #C49C57 bottom hairline): "NLG-261210-042 · RAMAGIRI" (#F4D484) + full "EN | తెలుగు" pill + sub-bar "Step 1: Paid ✓  →  Step 2: 4-Digit PIN" (#FBF4E9).
2. Payment Settled Confirmation Strip (solid #0F5127/#16823B, #FFFFFF extra-bold): "✓ ₹640 CASH COLLECTED — ENTER CUSTOMER PIN".
3. 4-Digit PIN Entry Row:
   - Prompt (#302314 bold): "Ask Customer for 4-Digit Handover PIN"
   - 4 Large Boxes (64x68px, #FFFFFF, 2px #643100 border, 28px bold #302314): "4", "8", "2", "_"
   - Attempts strip (Soft Cream #F3E7CF): "5 attempts remaining (locks after 5 wrong tries)".
4. Oversized Numeric Keypad (3x4 grid, each key >= 60x56px, #FFFFFF fill, 1px #C49C57/35 border, 24px bold #302314 digits): 1–9, Clear, 0, Backspace.
5. Full-Width 56px Primary CTA (#643100 fill, #FBF4E9 bold): "Verify PIN & Complete Delivery".
6. Compact Bottom Inset Card (labeled "Locked State — After 5 Wrong Tries", #FFFFFF, 2px #BF3E0A border):
   - Solid #BF3E0A badge "OTP_LOCKED (NON-TERMINAL)" + #302314 text: "PIN locked after 5 wrong tries. Call Counter to Resend PIN or confirm Voice Override." + 48px outlined #643100 button "Call Counter".
```

### Prompt `D-04` — Zero-4G Basement Offline Queue Banner & `409 ASSIGNMENT_REVOKED` Locked Red Card

```text
Design a mobile PWA screen (360x800px) for the Delivery Boy Portal (/delivery) of "Bangaru Vakili — Nagaraju Restaurant" using the locked "Royal Editorial Express" (Hybrid) design system with strict outdoor/basement WCAG AAA (>= 7:1 contrast) and >= 56px thumb buttons, illustrating the two critical doorstep recovery states: the Zero-4G Basement Offline Queue banner (with yellow OTP double-check warning) AND a 409 ASSIGNMENT_REVOKED locked red card with "Report Cash Taken".

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" wordmark, Plus Jakarta Sans extra-bold with tabular numerals for order codes, PINs, and INR amounts. Unified 1.75px line-stroke icons.
- Palette: Compact Dark Espresso (#302314) header with 1px #C49C57 bottom hairline and #F4D484 wordmark; Royal Ivory (#FBF4E9) canvas; Crisp White (#FFFFFF) recovery cards; Champagne Gold (#F4D484) offline warning strip with #302314 extra-bold ink (10.61:1 AAA); Non-Vegetarian Red (#BF3E0A) revoked lock banner & CTA (#FFFFFF bold text); Dark Burnt Brown (#643100) secondary actions; Vivid Vegetarian Green (#16823B — vivid green, NOT muted olive) for On-Duty switch. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. Always render full "EN | తెలుగు".

LAYOUT & CONTENT:
1. Compact Dark Espresso Header (#302314, 1px #C49C57 bottom hairline): "BANGARU VAKILI · RIDER" (#F4D484) | full "EN | తెలుగు" pill | real sliding "On-Duty" switch (#16823B).
2. Top Pinned Zero-4G Offline Banner (Champagne Gold #F4D484 fill, 2px #974900 bottom border, #302314 extra-bold):
   - "⚠ OFFLINE — NO 4G SIGNAL · 1 ACTION QUEUED (Auto-syncs on reconnect)"
3. Card 1 — Active Basement Offline Handover (#FFFFFF, 2px #974900 border):
   - Header: "NLG-261210-042 · RAMAGIRI · COD ₹640" (#302314 bold)
   - High-Contrast Yellow Double-Check Box (#F4D484 fill, #302314 extra-bold): "BASEMENT MODE: Double-check all 4 PIN digits carefully with the customer BEFORE leaving the doorstep!"
   - Queued Status Strip (Warm Ivory #EFE8D6, 1px #C49C57/35): "Atomic Cash ₹640 + PIN 4821 saved locally in IndexedDB — Waiting for 4G..."
4. Card 2 — 409 ASSIGNMENT_REVOKED Locked Red Card (#FFFFFF, 3px #BF3E0A border):
   - Solid Red Header (#BF3E0A, #FFFFFF extra-bold): "⛔ 409 ASSIGNMENT_REVOKED — ORDER REASSIGNED"
   - Order: "NLG-261210-039 · PRAKASHAM BAZAR" (#302314 bold)
   - Body (#302314): "Counter reassigned this order while you were offline. Do not deliver this bag."
   - Full-Width 56px Red CTA (#BF3E0A fill, #FFFFFF extra-bold): "Report Cash Taken" (logs DISPUTED in cash_handover_ledger) + 48px outlined #643100 button "Call Counter".
```

---

## Project 4 — Admin Desktop (`1440×900`, Royal Editorial Express Executive)

*Visual Inheritance:* **Dark Espresso `#302314`** left navigation rail (`220px`, `Playfair Display` `#F4D484` `BANGARU VAKILI`, active nav item `#643100` with `#ECC164` left bar) + **Royal Ivory `#FBF4E9`** workspace + crisp **`#FFFFFF` Swiss-editorial data panels** (`#C49C57/30` keylines, tabular INR numbers, unified `1.75px` line-stroke icons).

### Prompt `A-01` — Store Operating Hours, Midnight-Crossing Timeline, Overrides & `Kitchen Mode` Toggle (`/admin/hours`)

```text
Design a desktop Admin Control Center screen (1440x900px) for "/admin/hours" of "Bangaru Vakili — Nagaraju Restaurant" using the locked "Royal Editorial Express" (Hybrid) design system, featuring the 7-day split-shift & midnight-crossing schedule editor, auto-expiring FORCE_CLOSED / FORCE_OPEN presets, and the v2.1.0 Kitchen Mode (PRINTER_KOT | KDS) runtime toggle.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" rail wordmark & page heading, Plus Jakarta Sans with tabular numerals for IST times, SLA seconds, and shift durations. Unified 1.75px line-stroke icons.
- Palette: 220px Dark Espresso (#302314) left navigation rail (#F4D484 wordmark, #FBF4E9 nav links, active item #643100 fill with 3px Golden Champagne #ECC164 left bar); Royal Ivory (#FBF4E9) main workspace; Crisp White (#FFFFFF) Swiss-editorial data panels with subtle 1px #C49C57/30 keylines; Dark Espresso (#302314) ink; Dark Burnt Brown (#643100) primary CTAs (#FBF4E9 text); Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) open badges; Non-Vegetarian Red (#BF3E0A) force-close presets; Champagne Gold (#F4D484) mid-shift safety callout (#302314 ink). NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO glassmorphism. NO neon SaaS charts.

LAYOUT & CONTENT:
1. 220px Dark Espresso Left Navigation Rail (#302314): Playfair Display "BANGARU VAKILI" (#F4D484) + subtitle "ADMIN" | Nav items with 1.75px icons: Dashboard, Menu, Delivery Zones, "Hours & Kitchen Mode" (active #643100 with 3px #ECC164 left bar), Staff & Devices, GST & Reports, Ratings, System Health.
2. Top Workspace Header on #FBF4E9: Playfair Display "Store Operating Hours & Kitchen Mode" | Live IST Clock "10 Dec 2026 · 15:55 IST" | Vivid #16823B pill "STORE OPEN".
3. Top Split Row (2 Crisp White #FFFFFF panels, #C49C57/30 keylines):
   - Left Panel — Emergency Manual Overrides (Auto-Expiring <= 12h): Subtitle "All overrides auto-expire — zero forgotten closures." Preset buttons: Red outlined (#BF3E0A) "FORCE_CLOSED 1h", "FORCE_CLOSED 2h", "Close Until Tomorrow", and vivid green outlined (#16823B) "FORCE_OPEN 1h (Bypasses Cutoff)".
   - Right Panel — Kitchen Operations Mode (v2.1.0 Runtime Setting):
     * Segmented Control: "PRINTER_KOT (Day-0 Dual LAN :9100)" [SELECTED, #643100, #FBF4E9 text] | "KDS (Phase-2 ST-A18 Tablet)" [Unselected, #EFE8D6].
     * Champagne Gold (#F4D484) Safety Callout (#302314 ink): "Safe Mid-Shift Switch: 4 active orders are frozen to their own kitchen_mode_snapshot and finish without disruption."
     * Compact tabular inputs: "KOT Print Alert SLA (sec): 90" | "KOT Reconnect Max Age (min): 15".
4. Main Panel — 7-Day Split-Shift & Midnight-Crossing Schedule (#FFFFFF): Mon–Sun rows with 24h timeline bars showing Shift 1 "11:30–15:30 IST (Cutoff 15m)" + Shift 2 "18:30–00:30 IST (Crosses Midnight ☾, Cutoff 15m)" + Edit buttons.
5. Bottom Panel — Festival / Date Overrides: "14 Jan 2027 — Sankranti — Closed All Day" + #643100 button "Save Changes".
```

### Prompt `A-02` — Menu & Portion Variant Manager + Bulk JSON Import + WebP Upload (`/admin/menu`)

```text
Design a desktop Admin screen (1440x900px) for "/admin/menu" of "Bangaru Vakili — Nagaraju Restaurant" using the locked "Royal Editorial Express" (Hybrid) design system, showing Category & Dish CRUD, Universal Portion Variants (Half / Full / Family Pack + Telugu labels), Bulk JSON Import, and Client-Side WebP Image Upload.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" rail wordmark & page title, Plus Jakarta Sans with tabular INR numerals for variant prices, Noto Sans Telugu for Telugu dish & variant names. Unified 1.75px line-stroke icons.
- Palette: 220px Dark Espresso (#302314) left navigation rail (#F4D484 wordmark, active "Menu" item #643100 with 3px #ECC164 left bar); Royal Ivory (#FBF4E9) workspace; Crisp White (#FFFFFF) Swiss-editorial table & editor drawer with 1px #C49C57/30 keylines; Soft Cream (#F3E7CF) table headers; Dark Espresso (#302314) ink; Dark Burnt Brown (#643100) primary actions (#FBF4E9 text); Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) for Veg FSSAI circles & sliding availability toggles; Non-Vegetarian Red (#BF3E0A) for Non-Veg FSSAI triangles. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO glassmorphism.

LAYOUT & CONTENT:
1. 220px Dark Espresso Left Navigation Rail (#302314): "BANGARU VAKILI" (#F4D484) | "Menu" active (#643100 fill, 3px #ECC164 left bar).
2. Top Action Bar on #FBF4E9: Playfair Display "Menu & Portion Variants" + pill "menu_version: v18" | Right buttons: Outlined #643100 "Bulk Import JSON (menu_import_template.json)" + solid #643100 "+ Add Dish".
3. Split Layout (Left 58% Menu Table, Right 42% Selected Dish & Variant Editor):
   - Left Table (#FFFFFF, #C49C57/30 keyline): Underline category tabs ("Biryanis (8)", "Starters", "Curries", "Breads", "Meals") + rows showing 48x32px WebP thumb, FSSAI mark, English + Telugu name ("Chicken Dum Biryani / చికెన్ దమ్ బిర్యానీ"), Variant summary ("3 variants: ₹180–₹540"), vivid #16823B sliding availability toggle, 1.75px archive icon.
   - Right Editor Panel (#FFFFFF, #C49C57/30 keyline):
     * WebP Upload Zone (Warm Ivory #EFE8D6 dashed #C49C57 border): Food preview + badge "Auto-resized to WebP 600×400 (<35 KB) → Cloudflare R2".
     * Inputs: Name (EN) "Chicken Dum Biryani", Name (TE) "చికెన్ దమ్ బిర్యానీ", Diet Type radio (Veg / Non-Veg / Egg), Prep Time "20 min".
     * Portion Variants Sub-Table (each dish has >= 1 variant):
       - "Half (హాఫ్)" | "₹180" | Default [ ] | Available [ON]
       - "Full (ఫుల్)" | "₹290" | Default [●] | Available [ON]
       - "Family Pack (ఫ్యామిలీ ప్యాక్)" | "₹540" | Default [ ] | Available [ON]
       - "+ Add Variant" button.
     * Footer: Subtle #BF3E0A "Archive Dish" | #643100 "Save Dish & Bump Menu Version".
```

### Prompt `A-03` — Nalgonda Delivery Zones Map (`₹25` / Free `>=₹399` / `₹149` MOV) & Staff PIN/Device Management (`/admin/zones` & `/admin/staff`)

```text
Design a desktop Admin operations screen (1440x900px) for "Bangaru Vakili — Nagaraju Restaurant" using the locked "Royal Editorial Express" (Hybrid) design system, combining two clean administrative panels in a split showcase: Leaflet-Geoman Nalgonda Delivery Zones Polygon/Radius Map (left 55%) and Staff PIN / ST-13 Device Token Management (right 45%).

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" rail wordmark & section titles, Plus Jakarta Sans with tabular INR numerals for pricing rules and device heartbeat timings. Unified 1.75px line-stroke icons.
- Palette: 220px Dark Espresso (#302314) left navigation rail (#F4D484 wordmark, active item #643100 with 3px #ECC164 left bar); Royal Ivory (#FBF4E9) workspace; Crisp White (#FFFFFF) Swiss-editorial panels with 1px #C49C57/30 keylines; Dark Espresso (#302314) ink; Dark Burnt Brown (#643100) primary actions (#FBF4E9 text); Deep Royal Gold (#8F641D) Leaflet-Geoman polygon stroke with #F4D484 20% fill; Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) for On-Duty & active pills; Non-Vegetarian Red (#BF3E0A) revoke buttons. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO glassmorphism.

LAYOUT & CONTENT:
1. 220px Dark Espresso Left Navigation Rail (#302314): "BANGARU VAKILI" (#F4D484) | "Delivery Zones" active (#643100, 3px #ECC164 left bar) & "Staff & Devices" visible below.
2. Left Panel — Nalgonda Delivery Zones (/admin/zones, #FFFFFF, #C49C57/30 keyline):
   - Interactive Leaflet-Geoman Map Box centered on "Shivaji Statue, Nalgonda (17.0575, 79.2684)" with a 5 km polygon overlay (#8F641D stroke, #F4D484 20% fill) clearly labeling Ramagiri, Prakasham Bazar, Clock Tower, and Devarakonda Road.
   - Zone Pricing Form directly below map (tabular inputs):
     * "Zone Name: Nalgonda Town Core (5 km Radius)"
     * "Minimum Order Value (MOV): ₹149" | "Standard Delivery Fee: ₹25" | "Free Delivery Threshold: ≥ ₹399" | "Est. Delivery Time: 20 min"
     * Primary #643100 button "Save Zone Rules".
3. Right Panel — Staff Accounts & ST-13 Device Tokens (/admin/staff, #FFFFFF, #C49C57/30 keyline):
   - Header: "Staff Accounts & 6-Digit PINs" + #643100 "+ Add Staff".
   - Staff Table (Soft Cream #F3E7CF header):
     * "Counter ST-13" | Role: `COUNTER` | Vivid #16823B "Active" | "Reset PIN", "Deactivate"
     * "Ravi" | Role: `DELIVERY_BOY` | Vivid #16823B "On-Duty (2 bags)" | "Reset PIN", "Deactivate"
     * "Suresh" | Role: `DELIVERY_BOY` | Warm Ivory "Off-Duty" | "Reset PIN", "Deactivate"
   - Bottom Sub-Panel — ST-13 Print Agent Machine Tokens:
     * "ST-13 Counter PC (Active Token #1) · Last Heartbeat 6s ago" + #643100 "Rotate Token (Zero-Downtime)" + Red outlined (#BF3E0A) "Revoke".
```

### Prompt `A-04` — Financial / GST CSV Ledger, `<=2★` Ratings Queue & System Health (`/admin/reports`, `/admin/ratings`, `/admin/health`)

```text
Design a desktop Admin Executive Dashboard (1440x900px) for "Bangaru Vakili — Nagaraju Restaurant" using the locked "Royal Editorial Express" (Hybrid) design system, combining Financial & GST Reconciliation, the Low-Rating (<= 2★) Customer Follow-Up Queue, and Dual-Printer System Health in one Swiss-editorial console.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" rail wordmark & executive heading, Plus Jakarta Sans with strict tabular INR numerals for KPIs and GST ledger columns. Unified 1.75px line-stroke icons.
- Palette: 220px Dark Espresso (#302314) left navigation rail (#F4D484 wordmark, active "GST & Reports" item #643100 with 3px #ECC164 left bar); Royal Ivory (#FBF4E9) workspace; Crisp White (#FFFFFF) Swiss-editorial panels with 1px #C49C57/30 keylines; Soft Cream (#F3E7CF) table headers; Dark Espresso (#302314) ink; Dark Burnt Brown (#643100) CTAs (#FBF4E9 text); Vivid Vegetarian Green (#16823B — vivid #16823B green, NOT muted olive) for healthy/settled badges; Non-Vegetarian Red (#BF3E0A) shortages & <=2★ alerts. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO glassmorphism. NO neon charts.

LAYOUT & CONTENT:
1. 220px Dark Espresso Left Navigation Rail (#302314): "BANGARU VAKILI" (#F4D484) | "GST & Reports" active (#643100, 3px #ECC164 left bar).
2. Top Executive KPI Strip (4 Crisp White #FFFFFF panels, #C49C57/30 keylines):
   - "Gross Prepaid + Doorstep UPI: ₹28,450" (sub: "Net Bank Credit est. ₹28,350 after PG fee")
   - "COD Cash Collected: ₹11,620" (sub: "1 Short-Cash Discrepancy: −₹50" in #BF3E0A)
   - "GST Collected (5% Inclusive): ₹1,908.10" (sub: "CGST ₹954.05 + SGST ₹954.05")
   - "Avg Delivery Rating (30d): 4.7 ★" (sub: "2 Low Ratings <= 2★ need callback").
3. Middle Panel — Daily Financial & GST Ledger (#FFFFFF, #C49C57/30 keyline):
   - Header: "Daily Financial & GST Ledger (Dec 2026)" | Date Range picker | #643100 "Export GST CSV (For CA)" | Outlined "Tax & FSSAI Settings" | Outlined "DPDP Anonymize User".
   - 6-column tabular table: Date (IST) | Delivered | Gross Prepaid | COD Cash | Doorstep QR | Refunds Confirmed.
4. Bottom Split Row (2 Crisp White #FFFFFF panels):
   - Left Panel — Low-Rating Follow-Up Queue (<= 2★): Row "NLG-261209-018 · 2★" (#BF3E0A badge) | "Biryani arrived lukewarm" | Outlined #643100 "Call Customer".
   - Right Panel — Live System Health (/admin/health): 5 vivid #16823B status pills: "RDS PG16: OK (1.2ms)", "pg-boss Queues: OK", "ST-13 COUNTER_BILL (.200): ONLINE", "ST-13 KITCHEN_KOT (.201): ONLINE", "Meta WABA: Active (No 131042)" + "Lightsail RSS: 412 MB / 900 MB" + "Mode: PRINTER_KOT".
```

---

## Project 5 — Kitchen ST-A18 Phase-2 KDS (`1366×768`, Built in Slice 3 — Held for Phase-2)

*Visual Inheritance:* Compact **Dark Espresso `#302314`** header (`#F4D484` `BANGARU VAKILI · KITCHEN KDS`, full `EN | తెలుగు` pill, subtle `Phase-2 Activation Mode` badge) over **Warm Ivory `#EFE8D6`** ticket grid with crisp **`#FFFFFF` KOT cards**, `>= 64×64px` (`16px` gap) greasy-hand action buttons, 5-second `MARK_PACKED` commit bar (`[UNDO] / [CONFIRM NOW]`), flashing `#BF3E0A` `CANCELLED — STOP COOKING [ACKNOWLEDGE]`, and `TAP SCREEN TO ARM AUDIO` (`RT-12`).

### Prompt `K-01` — Paperless KOT Grid (`>= 64×64px` Buttons, `EN | తెలుగు`, 5-Second `MARK_PACKED` Commit Bar)

```text
Design an 18.5-inch touch kiosk screen (1366x768px) for the Kitchen Display System (/kot on Scantech ST-A18 Android 11) of "Bangaru Vakili — Nagaraju Restaurant" (Built in Slice 3 — Held for Phase-2 Activation) using the locked "Royal Editorial Express" (Hybrid) design system, optimized for greasy-hand kitchen operation (>= 64x64px touch buttons, >= 16px button spacing, >= 22px bold dish quantities, zero customer phone/prices shown).

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" wordmark, Plus Jakarta Sans extra-bold with tabular numerals for order codes and prep timers, Noto Sans Telugu support. Unified 1.75px line-stroke icons.
- Palette: Compact Dark Espresso (#302314) top KDS header with 1px Antique Gold (#C49C57) bottom hairline and #F4D484 wordmark; Warm Ivory (#EFE8D6) ticket grid canvas; Crisp White (#FFFFFF) KOT cards with subtle #C49C57/30 keylines; Dark Espresso (#302314) extra-bold ink; Dark Burnt Brown (#643100) cooking accents; Vivid Vegetarian Green (#16823B — explicitly vivid #16823B green, NOT muted olive) for 64px ACCEPT & MARK PACKED buttons (#FFFFFF bold text); Champagne Gold (#F4D484) portion badges (#302314 bold); Burnt Orange (#CA6302) Request Reject / Emergency buttons. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO glassmorphism. Always render full "EN | తెలుగు" (NEVER truncated).

LAYOUT & CONTENT:
1. Compact Dark Espresso KDS Header (#302314, 1px #C49C57 bottom hairline):
   - Left: Playfair Display "BANGARU VAKILI" (#F4D484) + "· KITCHEN KDS" (#FBF4E9) + subtle Champagne Gold (#F4D484, #302314 bold) badge "Phase-2 Activation Mode" + Live Clock "20:18 IST".
   - Right: Large 56px full "EN | తెలుగు" toggle pill, large "Item Availability" button, vivid #16823B "● SSE LIVE" pill.
2. 3-Column Large KOT Ticket Grid on #EFE8D6 (3 equal #FFFFFF cards across 1366px):
   - CARD 1 — New Order (`KOT_SENT`, 3px #CA6302 top border): Header "NLG-261210-044" (26px bold) | Timer "01:18" | Items (22px bold #302314): "1× Chicken Dum Biryani" + Champagne Gold pill "[FAMILY PACK]" | Boxed Cooking Note: "Less spicy, extra raita". Bottom 64px Action Row (16px gap): Vivid #16823B "ACCEPT" | Amber #CA6302 "REQUEST REJECT".
   - CARD 2 — Cooking (`KOT_PREPARING`, 3px #643100 top border): Header "NLG-261210-042" | Timer "11:40" | Items (22px bold): "1× Chicken Dum Biryani [FULL]", "2× Butter Naan [STANDARD]". Bottom 64px Action Row (16px gap): Vivid #16823B "MARK PACKED (5s)" | Outlined "Flag Emergency".
   - CARD 3 — Active 5-Second Local Commit Bar (`MARK_PACKED` countdown, 3px #16823B border): Header "NLG-261210-041" | Items: "2× Paneer Butter Masala [FULL]" | Prominent 64px animated vivid #16823B progress strip "PACKING IN 3s..." with two oversized 64px buttons (16px gap): Dark Espresso (#302314) "UNDO" and vivid #16823B "CONFIRM NOW".
```

### Prompt `K-02` — Urgent KDS Alert States (Pinned Flashing Red `CANCELLED — STOP COOKING [ACKNOWLEDGE]` + Audio Arm Banner)

```text
Design an 18.5-inch touch kiosk screen (1366x768px) for the Kitchen Display System (/kot on Scantech ST-A18 Android 11) of "Bangaru Vakili — Nagaraju Restaurant" (Phase-2 Activation Mode) using the locked "Royal Editorial Express" (Hybrid) design system, displaying the two mandatory safety-critical KDS overlays: the full-width Audio Arm Banner (RT-12) and a pinned flashing red CANCELLED — STOP COOKING [ACKNOWLEDGE] card in English + Telugu.

DESIGN SYSTEM & ANTI-SLOP RULES:
- Typography: Playfair Display for "BANGARU VAKILI" wordmark, Plus Jakarta Sans extra-bold for urgent alerts and order IDs, Android Noto Sans Telugu (line-height 1.5) for the Telugu stop-cooking headline. Unified 1.75px line-stroke icons.
- Palette: Compact Dark Espresso (#302314) top KDS header with 1px Antique Gold (#C49C57) bottom hairline and #F4D484 wordmark; Warm Ivory (#EFE8D6) ticket grid canvas; Crisp White (#FFFFFF) standard KOT cards with #C49C57/30 keylines; Non-Vegetarian Red (#BF3E0A) full-card emergency alert with #FFFFFF extra-bold ink; Champagne Gold (#F4D484) full-width audio-arm banner with #302314 extra-bold ink (10.61:1 AAA); Vivid Vegetarian Green (#16823B — vivid green, NOT muted olive) for SSE LIVE badge. NEVER use #C49C57 or #F4D484 as body text on light backgrounds.
- Strict Bans: NO generic fork-and-knife clipart. NO glassmorphism. Always render full "EN | తెలుగు" (NEVER truncated). Every touch button >= 64x64px with >= 16px gap.

LAYOUT & CONTENT:
1. Compact Dark Espresso KDS Header (#302314, 1px #C49C57 bottom hairline): "BANGARU VAKILI · KITCHEN KDS" (#F4D484/#FBF4E9) | subtle "Phase-2 Activation Mode" badge | full "EN | తెలుగు" pill | "20:22 IST" | vivid #16823B "● SSE LIVE".
2. Full-Width Pinned Audio-Arm Banner directly below header (56px tall, Champagne Gold #F4D484 fill, 2px #BF3E0A border, #302314 20px extra-bold):
   - "🔊 TAP SCREEN TO ARM AUDIO (KOT Bells & Cancel Sirens — RT-12)"
3. 3-Column KOT Ticket Grid on #EFE8D6:
   - CARD 1 (Left — URGENT PINNED CANCEL ALERT, Solid #BF3E0A Red background, 4px #302314 border, 1.75px pulsing siren icon):
     * Giant White Headline (28px extra-bold): "⛔ CANCELLED — STOP COOKING!"
     * Telugu Sub-Headline (22px bold Noto Sans Telugu, #FFFFFF): "రద్దు చేయబడింది — వండటం ఆపండి!"
     * Order ID & Items (#FFFFFF): "NLG-261210-042 · 1× Chicken Dum Biryani [FULL], 2× Butter Naan"
     * Reason Strip (Dark Espresso #302314 fill, #F4D484 text): "Counter Cancel: Customer requested stop"
     * Oversized 72px Acknowledge Button (Crisp White #FFFFFF fill, #BF3E0A 22px extra-bold ink): "ACKNOWLEDGE / సరే (SILENCE BUZZER)"
   - CARDS 2 & 3 (Middle & Right): Standard active cooking cards (#FFFFFF, #C49C57/30 keylines) for "NLG-261210-044" and "NLG-261210-045" remaining clearly visible alongside the pinned red cancel card.
```