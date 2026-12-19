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

### 5. Festival highlight (Admin → Offers → Festival look), like Flipkart's sale pages (owner asked 19 Dec 2026)
**What big apps do.** Flipkart's Big Billion Days turns the whole home page into a sale page: a big top banner, a
"sale ends in" countdown, deals grouped by category, and early access for members. Swiggy runs time-limited festivals
(the Great Indian Restaurant Festival) with dishes made only for that festival, and festive picks such as Diwali
thalis. The common pieces are: (1) a top banner with the festival's picture and colours, (2) a countdown, (3) a
festival collection of dishes, (4) badges on dishes, (5) a start and end time that switch it on and off by
themselves. Sources: Flipkart's Big Billion Days pages and Social Samosa's write-up of its campaign; Swiggy's blog on
the Great Indian Restaurant Festival. None of them publish how they build it, so the design below is ours.

**Today in BVR.** The customer menu has no banner or festival look; it has the store open/closing-soon bars and a
"Popular" row (A-27). Dish photos already go to Cloudinary through Admin.

**Suggested for BVR (one restaurant, small phones, slow networks):**
- **Festival card at the top of the menu**: title in English and Telugu (e.g. "Sankranti Special"), one line of
  text, one picture uploaded in Admin (Cloudinary, resized small, loaded after the menu so the page stays fast), and
  one of 4–5 ready colour sets checked for contrast (AA). No free colour picker: a bad colour could make text unreadable.
- **Countdown** "Ends in 2 days 4 h" shown only in the last 3 days, computed from the end time in IST.
- **Festival dishes**: Admin ticks dishes (and can add festival-only dishes using the normal dish editor, hidden
  outside the dates). They show as a row under the card, like "Popular".
- **Badges** on dish cards: "Festival special", "New", "Limited". Plain words, no prices invented (BD-103).
- **Link to an offer**: the card can show a festival offer from item 4 ("Free delivery on the first 100 orders"),
  with a live "63 left" count. The money part stays in 4b/4c; the card only shows it.
- **Schedule**: start and end date-time in IST; it switches on and off by itself; one festival at a time; Admin can
  end it early. **Preview** button shows the card on the menu before it goes live.
- **Also on the bill and WhatsApp?** A one-line festival greeting on the Counter bill is cheap (batch 2 layout).
  WhatsApp festival messages need a Meta marketing template and the customer's consent (same as 4d), so later.

**Owner choices (19 Dec 2026):** ready-made festivals **Christmas, New Year and Sankranti**, and "open style": the Admin can also add any other festival. Each festival has an **on/off switch** (plus its dates). Christmas is 25 Dec, so the owner decides whether this moves ahead of the rest of batch 4.

**Cost and limits.** One small table (festival: titles, text, picture, colour set, start, end, dish ids), a
public read in the existing menu answer (no new customer request), one Admin page. The customer page budget
(105 KiB gzip for `/`) must still pass: the card is small, the picture is not counted but must be lazy and sized.
Needs a BD (new table = migration 0010+, menu answer gains a field) and the owner's yes before building.
**Suggested order:** after 4a, before or with 4c (the card is most useful with a festival offer behind it).

## Order: batch 4, after batches 1 to 3 (owner approved as batch 4 on 19 Dec 2026; 4b–4d still need the owner's yes on the money rule)
1. **4a: Percentage price change tool**: no bill-maths change. Needs only the owner's yes.
2. **4b: Discount foundation**: the discount field in the breakdown, a migration (promotions, coupon codes,
   redemptions), GST after discount, a "Discount" line on the bill, receipt and reports, refunds checked. Needs a BD,
   the owner's yes (money rule), a new lock rank, and full tests on the local database.
3. **4c: Admin Offers page**: coupon codes and automatic festival offers with the "first N orders" limit, plus the
   festival highlight (item 5: banner, countdown, festival dishes, badges, schedule, preview).
4. **4d: WhatsApp coupon after a big order**: the marketing-consent box, a Meta marketing template, phone-locked
   one-time codes.

## Decisions the owner must make before 4b
- Can a coupon and a festival offer apply to the same order? (Suggested: no, the better one applies.)
- Do coupons work on cash orders? (Suggested: yes, but only after the OTP check.)
- Does a discount also reduce the delivery fee, or only the food? (Suggested: food only; free delivery is its own
  offer.)
- Earn the WhatsApp coupon on delivery (suggested) or on payment?
