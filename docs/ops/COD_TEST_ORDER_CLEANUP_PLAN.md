# Cash (COD) test-order cleanup — plan for the owner's approval

Status: **DRAFT, nothing has run.** Owner asked on 2026-12-20 to delete the cash-on-delivery test orders.
Nothing below runs until the owner approves this plan, and steps 3 and 5 each need their own "yes".

## 1. What gets deleted (8 cash test orders)

| Order | State today |
|---|---|
| NLG-261218-005 | Delivered, cash collected |
| NLG-261218-004 | Delivered, cash collected |
| NLG-261218-003 | Out for delivery, cash collected |
| NLG-261218-002 | Handed to Counter |
| NLG-261218-001 | Handed to Counter |
| NLG-261217-006 | Handed to Counter |
| NLG-261217-004 | Handed to Counter |
| NLG-261217-003 | Handed to Counter |

**Not touched:** the 4 prepaid orders (NLG-261217-001, -002, -005, NLG-261216-001), the menu, staff, riders,
zones, settings, customers (the test phone numbers stay as customers; say so if they should go too).

## 2. Why it needs a one-off manual step

- The app's database login has no DELETE right at all (0006), and the order history log `order_state_events`
  is append-only (C1 Invariant #1, 0002 RT-17). This is deliberate and stays: the delete runs once, by hand,
  with the owner login `app_migrator`, from the server (the same login the deploy uses for migrations).
- Deleting order history is a one-time exception to "history is never changed", for test data only. It is
  recorded as a decision (BD-153) with the list above.
- Bill numbers: NLG-…-001 to -006 on 17–18 Dec will have gaps. These were test orders with no real sale; the
  decision record and this plan are the written explanation of the gap.

## 3. Rehearse on a copy first (no live change)

1. Restore last night's encrypted backup into the local test database (`infra/prod/scripts/restore-check.sh`).
2. Run the delete script below on that copy, inside a transaction.
3. Check: the 8 orders and every row that points to them are gone; the 4 prepaid orders and their rows are
   unchanged; row counts before/after per table match the expected numbers; Admin reports for 17–18 Dec
   recompute without the test cash.
4. Show the owner the before/after counts. **Owner "yes" needed to go live.**

## 4. The delete (one transaction, all or nothing)

Rows that point at the 8 orders are removed first, then the orders, then their checkout sessions:

1. `cash_handover_ledger` (cash the rider handed over)
2. `cod_settlements` (cash collected)
3. `refund_ledger` (none expected; checked anyway)
4. `notification_outbox` (WhatsApp messages for these orders or their delivery assignments)
5. `print_jobs` (bills and kitchen slips)
6. `order_state_events` (the order history)
7. `delivery_assignments` (rider trips)
8. `payment_attempts` (for these orders or their checkout sessions)
9. `order_view_sessions` (order-page sign-ins)
10. `orders` (the 8 orders)
11. `checkout_sessions` (the carts the 8 orders came from)

Then: `rider_shift_settlements` rows from 17–18 Dec that only settled this test cash (listed and shown to
the owner first; left alone if they also hold real cash), and the `daily_order_stats` rows for 17 and
18 Dec are rebuilt with the same sums the nightly job uses (`apps/api/src/reports/ledger.ts`).

The script stops with no change if: the order count is not exactly 8, any of them is a prepaid order, or any
count differs from the rehearsal.

## 5. On the live database (at closing time, after the owner's second "yes")

1. **Backup first:** a manual AWS RDS snapshot named `bvr-before-cod-test-cleanup-2026-12-20`, and wait until
   it says *available*. (Small storage cost; it can be deleted after a week.)
2. Run the same script as in the rehearsal, over SSH on the server, as `app_migrator`.
3. Check live (read only): the 8 orders are gone from Counter history and Admin reports; the 4 prepaid orders
   are still there; `/api/healthz` ok; the Counter board and printers are unaffected.

## 6. If something is wrong

The transaction either does everything or nothing. If the result is wrong after it commits, the database is
restored from the snapshot taken in step 5.1 (any real orders placed after the snapshot would have to be
re-entered, which is why this runs at closing time).
