# Offers section with coupon codes: design for the owner's yes (21 Dec 2026)

Owner request (21 Dec 2026): "design offer section in that give coupon code option for the customer how order some
amount on the occasion". Example: **NEWYEAR100: ₹100 off when the food comes to ₹600 or more, 31 Dec 6 pm to 2 Jan.**

This builds on `docs/research/2026-12-19-offers-plan.md` (items 2, 4b, 4c) and the owner's answers there: **the
better offer applies (no stacking), online payment only, discount on the food only.** Nothing here is built yet.
Coupons change the bill maths, add a migration, a lock rank and error codes, so they need the owner's yes first
(CLAUDE.md Rule 9). The festival highlight (BD-158) is look only and does not depend on this.

## What the customer sees
1. **Menu:** the festival card can carry the offer line, for example "Use NEWYEAR100: ₹100 off above ₹600". The terms
   are written in full next to it (validity, minimum, online payment only, one use per phone). The Consumer Protection
   misleading-advertisement guidelines (2022) need the conditions to be clear where the offer is shown.
2. **Checkout, step 2 (payment):** a "Have a coupon?" box. The customer types the code and taps Apply. The bill
   shows a **Discount** line straight away, and the new total. A refused code says why in plain words: "This code
   needs food worth ₹600; add ₹45 more", "This code ended on 2 Jan", "You have already used this code",
   "Coupons work with online payment only".
3. Choosing cash on delivery removes the coupon, with a note saying so. Removing the coupon is always one tap.
4. **Receipt, order page and the printed bill:** a "Discount (NEWYEAR100) −₹100" line.

## What the Admin sees: Admin → Offers
- A list of codes with on/off switches, "used 37 of 200", and the dates.
- New code: code (letters and digits, 4–16, not case-sensitive, unique), kind (**₹ off** or **% off up to ₹**),
  minimum food amount, start and end (IST), total uses (optional), uses per phone (default 1), first order only
  (yes/no), on/off.
- A code that has been used cannot be deleted, only switched off (the old bills keep pointing at it).

## The money rules (to be written into a BD)
- The discount comes off the **food subtotal only**: never packaging or delivery (owner).
- **Minimum order and free delivery** are checked on the food subtotal **before** the discount, so a coupon never
  makes an order fall below the minimum. *(Owner to confirm.)*
- % off: `roundHalfUp(subtotal × bps, 10000)`, capped at the "up to ₹" amount; never more than the subtotal minus ₹1.
- **GST after the discount:** a discount shown on the invoice at the time of sale lowers the taxable value (CGST Act
  s.15(3)(a)). So in INCLUSIVE mode GST is worked out on (subtotal − discount + packaging + delivery). **A CA should
  confirm this once**, together with GST on the delivery fee (already pending).
- Integer paise everywhere; the discount is computed by the server, frozen in the order snapshot, and the customer's
  screen only shows what the server sent.
- **One offer per order:** if an automatic festival offer and a coupon both apply, the bigger saving wins, shown as
  "Best offer applied".
- **Online payment only** (owner): a coupon on a cash order is refused.

## How it works inside
- **Migration 0011 (additive):** `coupons` (code, kind, amount or bps + cap, minimum, start, end, total limit,
  per-phone limit, first-order-only, enabled, used count, created by/at) and `coupon_redemptions` (coupon, order
  unique, customer, discount paise, status TAKEN/RELEASED, times).
- **Breakdown:** `PricingBreakdownSchema` gains `discount_paise` (0 when none) and the coupon code;
  `computePricing` takes an optional discount. Older orders read 0. This is a frozen-contract change (Rule 9).
- **When a use is taken:** only when the order is created (online payment confirmed), in the same transaction, with
  the coupon row locked (`FOR UPDATE`) and the limits re-checked. Two customers racing for the last use: one gets it,
  the other's checkout is re-priced without the coupon and asked to confirm, never charged the wrong amount. Before
  payment the code is only checked, not held.
- **New lock rank:** `coupons` must have a place in the BD-07b order. Proposed: **2c**, after `print_jobs` (2b) and
  before `payment_attempts` (3). Rule 9 change.
- **Use given back:** if the order is cancelled or refunded in full, the redemption becomes RELEASED and the count
  goes down, so the customer may use the code again. A partial refund keeps the use.
- **Refunds:** refunds are already capped at what was paid; the paid total already includes the discount, so the cap
  stays right. Tested again.
- **Reports:** a discount column in the daily report and a total "discount given" per code.
- **New API routes (BD-08 addendum):** check a code for the current checkout (public with the checkout session,
  10/min per IP and per phone), and Admin list/create/change (ADMIN only, Class A). New error codes (e.g.
  `COUPON_NOT_VALID` with a `reason`) are an error-catalogue change (BD-60), also Rule 9.
- **Abuse:** wrong-code tries limited per phone and per IP; codes are never listed publicly; per-phone limits use the
  verified phone (WhatsApp sign-in), so a new name does not give a new use.

## The Counter PC (owner rule, 21 Dec 2026)
The printed bill would gain a "Discount" line. That is a slip layout change that reaches the Counter printers on
deploy. The agent, pairing and printers stay untouched, but **the owner will be asked before that change goes live**.

## Tests (written first, on the local test database)
Pricing: ₹ off, % off with cap, exact minimum, ₹1 below the minimum, discount never above subtotal − ₹1, GST in all
four modes, round-off. Coupon rules: before start, at start, at end (end not included), switched off, limit reached,
per-phone limit, first order only, cash refused. Races: 20 checkouts for the last use, only one wins. Recovery: a
crash between payment and order creation does not take a use; cancel and full refund give it back; a partial refund
does not. Screens: Telugu and English, refusal reasons, screen-reader labels.

## Questions for the owner before building
1. Minimum order and free delivery checked **before** the discount? (Suggested: yes.)
2. Should a coupon be able to give **free delivery** instead of money off, or keep that for the automatic festival
   offer? (Suggested: keep it separate.)
3. Per-phone limit default **1**? First-order-only codes wanted at launch?
4. Approve the new lock rank **2c `coupons`**, migration **0011**, the breakdown field and the new error code?
5. Is a "Discount" line on the Counter's printed bill OK, deployed together with the coupons?

## Order of work after the yes
1. **4b, the foundation:** BD entry, migration 0011, pricing with a discount, the lock rank, redemption take and
   give back, error code, all tests on the local database.
2. **4c, Admin → Offers page** and the checkout "Have a coupon?" box, receipt and bill lines, reports.
3. Then link the festival card to the offer line. The WhatsApp coupon (item 3 of the plan) comes later; it needs a
   marketing consent box and a Meta marketing template.
