# Dish offers, phase 1: plan for the owner's yes (21 Dec 2026)

Phase 1 = **dish price cut** and **code for chosen dishes**. Phase 2 (buy X get Y, free dish above ₹X, happy-hour
times) and phase 3 (combos, free delivery above ₹X) come later, each with its own plan.

**Owner answers already given (21 Dec 2026):** all four dish offer kinds wanted (phase 1 = the first two);
**online payment only**; a dish offer and a cart coupon **can both apply** (amends BD-159 (d) "one offer per order");
**Admin only** sets offers. Not built yet: this changes money rules, the database and the printed bill (Rule 9).

## What the customer sees
- **Menu:** a dish on offer shows `~~₹250~~ ₹199` with a small "Pay online" tag, and a short line such as
  "₹51 off when you pay online · till 31 Dec". Both prices are shown, so a cash customer is never surprised.
- **Cart and checkout:** each dish shows its normal price. Under the food: **"Dish offers −₹51 (pay online)"**.
  Choosing cash shows the full price; choosing online takes the offer off.
- **Code for chosen dishes:** typed in the existing "Have a coupon?" box. If the cart has none of those dishes the box
  says "This code is for Chicken Biryani. Add it to use the code."
- **Receipt / order page:** the same "Dish offers" line, then the coupon line if any.

## What the Admin sees: Admin → Menu → Offers
The Offers window gets two tabs:
1. **Dish price cuts** (new): pick a dish (all portions, or one portion), ₹ off or % off each plate, start and end
   (IST), optional "at most N plates per order", on/off switch. The list shows "Chicken Biryani (Full): ₹51 off each,
   21–31 Dec, used on 12 orders".
2. **Codes** (today's list) gains **"Applies to: all food / chosen dishes"** with a dish picker. All today's code
   limits stay (uses per phone, total uses, first order only, minimum).

## The money rules (to be written as BD-160)
- (a) **Food only.** Delivery and packing never change.
- (b) **Order of working:** food subtotal at menu prices → dish price cuts → coupon (a chosen-dishes code works on
  those dishes' prices **after** their price cut; an all-food code works on the food total after all price cuts).
- (c) **Per plate:** a cut is worked out per plate (`roundHalfUp` for %), times the plates, never leaving a plate
  under ₹1. "At most N plates" takes the cut on the dearest N plates of that dish.
- (d) **Thresholds before any discount:** the shop minimum, the zone free-delivery amount and the coupon minimum use
  the food at menu prices (same as BD-159 a).
- (e) **Never below ₹1 of food:** all discounts together stay at most food − ₹1 (BD-159 a, now for the sum).
- (f) **GST after the discounts**, which are shown on the bill (s.15(3)(a), same as BD-159 b; CA to confirm).
- (g) **Online only:** the price is frozen with the offers at SELECT_PREPAID; cash selections never price an offer.
  A retry keeps the frozen price (as coupons, RETRY_PREPAID).
- (h) **Offer changed or ended mid-checkout:** the frozen price wins once online payment is chosen. Before that, the
  next price check shows the new price (the existing PRICE_OR_ZONE_CHANGED path).
- (i) **Price cuts have no use counter**, so they need **no lock** and no new lock rank. Chosen-dishes codes reuse the
  coupon lock (rank 2c) and redemptions unchanged.

## How it works inside
- **Migration 0012 (additive):** `dish_offers` (menu item, optional variant, FLAT/PERCENT, amount or percent,
  max plates, starts/ends, enabled, never deleted once used); `coupon_dishes` (coupon → menu item, optional variant)
  and `coupons.applies_to` ('ALL_FOOD' default | 'DISHES'); `offer_discount_paise INTEGER NOT NULL DEFAULT 0` on
  `checkout_sessions` and `orders`. Old rows read 0: nothing existing changes meaning.
- **Pure pricing (`fsm/src/pure/pricing.ts`):** a new `dishOfferDiscounts(lines, offers)` gives the cut per line;
  `computePricing` takes `offerDiscountPaise` beside `discountPaise` and checks (e). `couponDiscountPaise` gets the
  qualifying food amount for a chosen-dishes code.
- **Frozen snapshot:** each line in `items_snapshot_json` records its offer id and cut, so bills and refunds read
  what was charged, not today's offers.
- **Contracts (Rule 9, frozen-contract fields):** `PricingBreakdownSchema.offer_discount_paise` (optional, 0 when
  none); the public menu DTO gains an optional `offer` per variant (`price_after_paise`, `ends_at`); a new coupon
  refusal reason **`NOT_FOR_THESE_DISHES`** (details carry the dish names).
- **New Admin routes (BD-08.18):** `GET/POST /api/admin/dish-offers`, `PATCH /api/admin/dish-offers/:id` (ADMIN, same
  shape and rate limits as the coupon routes A-32..A-34).
- **SELECT_PREPAID pricing effect:** reads live offers for the cart's dishes, works out the cuts, re-checks the code
  with the lock as today, and refuses a forged price (`PRICE_OR_ZONE_CHANGED`) exactly as for coupons (RT-G tests).
- **Customer bundle:** the menu tag and cart line are small; `check:bundle-budget` (105/90 KiB) must stay green.

## The Counter PC (owner rule)
The printed bill gains one line **"Dish offers  -51.00"** above the coupon line, only on orders with an offer; the
Counter "See bill" screen shows the same. No change to the print program, pairing, KOT (the kitchen slip has no
prices) or slip format. The owner is asked again before the deploy that carries this.

## Tests first (local test database only)
- **Pure:** per-plate ₹ and % cuts, rounding, the ₹1 floor per plate and for the order, "at most N plates" picking
  the dearest, order of working with an all-food code and a chosen-dishes code, thresholds before discounts,
  bad inputs named; mutation run on the new code (Stryker node group).
- **pg16:** a price cut frozen at SELECT_PREPAID and on the order; cash never gets it; retry keeps it; offer ended
  between cart and payment; offer edited during checkout; forged `offer_discount_paise` refused (RT-G); chosen-dishes
  code with and without the dish; code + cut together; total and per-phone limits under a race (two sessions, one
  use left); refund and cancel give the code use back as today.
- **Web:** menu tag and both prices, cart line, coupon refusal text (English and Telugu), Admin forms and every refusal
  message; bill and "See bill" line.
- **Security (Rule 6):** RBAC on the new Admin routes (anon, Counter, forged tokens), hostile bodies, a dated
  `SECURITY_AUDIT_LOG` entry.
- Gates: `verify:fast` each commit, `verify:slice4` before asking to push.

## Questions for the owner (recommended answer first)
1. **Cash customers on the menu:** show both prices with "Pay online" (recommended), or hide the offer from people who
   later choose cash?
2. **"At most N plates per order"** on a price cut: offer it as an option, default no limit (recommended)?
3. **Chosen-dishes code:** money off **each plate** of those dishes, with an optional cap per order (recommended), or
   once per order?
4. **Printed bill:** one "Dish offers" total line (recommended, fits the 48-column paper), or one line per dish?
5. **Switching to cash after choosing online:** same as coupons today, the customer goes back and the offer is dropped
   (recommended)?
6. Approve migration **0012**, the breakdown field, the menu DTO field, the new refusal reason and the three Admin
   routes (Rule 9)?

## Order of work after the yes
1. **6a, the foundation:** BD-160 + BD-08.18, migration 0012, pure pricing, SELECT_PREPAID effect, contracts, all
   tests on the local database.
2. **6b, screens:** Admin Offers tabs, menu tag, cart and checkout lines, receipt, bill and "See bill" line.
3. **6c, checks:** security tests and audit entry, mutation run, `verify:slice4`; then ask before pushing (the bill
   changes at the Counter).
