# Offers, coupons and price changes: is it possible, and the plan (19 Dec 2026)

Owner request: in Admin, (1) raise or lower prices by a percentage, (2) coupon codes, (3) "order above ₹X and get a
coupon on WhatsApp, valid only for that phone number", (4) festival offers such as "free delivery for the first 100
orders", on a new Admin **Offers** page.

**Short answer: all four are possible, without touching the printers, pairing or logins.** They are server, database
and screen changes only. The bill prints from the server, so a "Discount" line needs no reinstall at the Counter.

## What stands in the way today (checked in the repo)

- The PRD left coupons out of version 1 on purpose: `docs/01_PRD.md:20` says "Coupons, Promo Codes & Loyalty Points
  … tax-apportionment complexity and discount abuse vectors … separate `promotions` module in v2". Adding them is a
  scope change, so it needs a new BD entry and the owner's yes (Rule 9: money rule).
- The price breakdown has **no discount field** (`packages/contracts/src/dto.ts` `PricingBreakdownSchema`:
  subtotal, packaging, delivery, taxable value, CGST, SGST, round-off, total). Every order freezes this breakdown, so
  a discount needs a new field, a new database column (an additive migration 0005+) and a "Discount" line on the
  bill, the receipt and the Admin reports.
- "First 100 orders" needs a counter that two customers can't both take as the 100th. That is a new locked row, so
  it needs a place in the lock order (BD-07b): a Rule 9 change.

## How each one would work

### 1. Raise or lower prices by a percentage (Admin → Menu)
- Pick all dishes or some menu groups, type +3 % or −5 %, see a **preview** of every old and new price, then confirm.
- Rounding: to the nearest rupee, half up (the rule already approved for the 3 % change).
- One database transaction; the menu version goes up, so customers with an old cart are asked to review it.
- Every change is logged (who, when, old and new price), with an "undo this change" button that restores the logged
  prices.
- **This replaces the one-time 3 % script planned for batch 2**: the owner does the 3 % themselves with this tool.
- Least risky of the four: it changes menu prices only, not the bill maths.

### 2. Coupon codes (Admin → Offers)
- Admin creates a code: `DIWALI50`, type (percent off or rupees off, with a maximum), minimum order, start and end
  date and time (IST), total uses allowed, uses per phone number, and whether it applies to cash orders.
- The customer types the code at checkout and sees the discount before paying. The server checks it again when the
  order is placed and freezes it in the order.
- **GST:** a discount shown on the bill at the time of sale lowers the taxable value (CGST Act s.15(3)(a)), so GST is
  worked out after the discount. A CA should confirm this once, along with GST on the delivery fee (already pending).
- A cancelled or refunded order gives its use back, so the customer can use the code again.
- Abuse limits: one code per order, a limit on wrong-code tries per phone and per IP, and codes are not case-sensitive
  but are unique.

### 3. "Order above ₹X, get a coupon on WhatsApp", valid only for that number
- Admin sets the rule: order total ≥ ₹X → after **delivery** (not at payment, so cancelled orders don't earn one), make
  a one-time code for that phone number, valid N days, and send it on WhatsApp.
- At checkout the code works only when the phone number matches and was verified (the existing WhatsApp sign-in or
  cash-order OTP).
- **WhatsApp:** this message is a **Marketing** template in Meta's rules. It needs Meta's approval, costs more per
  message than the order updates, and may be sent only to customers who agreed to offers. Today's consent text covers
  only "transactional WhatsApp order updates". So we need a separate, unticked "Send me offers on WhatsApp" box at
  checkout (DPDP: separate, freely given consent) and a way to stop them.
- Without that consent, the coupon can still be shown on the order page and the receipt instead.

### 4. Festival offers, e.g. "free delivery for the first 100 orders" (Admin → Offers)
- An automatic offer with no code: kind (free delivery / percent off / rupees off), start and end time, minimum order,
  and a limit ("first 100 orders").
- The 100 are counted safely with a locked counter row: the 101st order gets the normal price. If an order is cancelled
  before the kitchen accepts it, its place goes back.
- The checkout and the menu page show a banner: "Free delivery: 37 of 100 left". The terms are written next to it
  (Consumer Protection misleading-advertisement guidelines, 2022: the conditions must be clear).

## Order: batch 4, after batches 1 to 3 (owner approved as batch 4 on 19 Dec 2026; 4b–4d still need the owner's yes on the money rule)
1. **4a: Percentage price change tool**: no bill-maths change. Needs only the owner's yes.
2. **4b: Discount foundation**: the discount field in the breakdown, a migration (promotions, coupon codes,
   redemptions), GST after discount, a "Discount" line on the bill, receipt and reports, refunds checked. Needs a BD,
   the owner's yes (money rule), a new lock rank, and full tests on the local database.
3. **4c: Admin Offers page**: coupon codes and automatic festival offers with the "first N orders" limit.
4. **4d: WhatsApp coupon after a big order**: the marketing-consent box, a Meta marketing template, phone-locked
   one-time codes.

## Decisions the owner must make before 4b
- Can a coupon and a festival offer apply to the same order? (Suggested: no, the better one applies.)
- Do coupons work on cash orders? (Suggested: yes, but only after the OTP check.)
- Does a discount also reduce the delivery fee, or only the food? (Suggested: food only; free delivery is its own
  offer.)
- Earn the WhatsApp coupon on delivery (suggested) or on payment?
