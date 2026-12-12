# Slice 2.14 draft: admin routes (D5, A-1 to A-8)

Status: **APPROVED by the owner on 2026-12-12.** Part 1 is BD-08.11, part 2 is BD-82. Find customer: phone or order code. Photo name without an item code: the item's id. Three commits.

## 1. New routes

The frozen API has the routes that save admin data, but not the ones that read it back. All times are ISO with offset, all money is whole paise, every answer is `no-store`. Errors use existing codes only. Unless noted: ADMIN only, `60/m/user`, no Idempotency-Key.

| Id | Route | Answer |
|---|---|---|
| A-1 | `GET /api/admin/store/schedules` | `{ shifts: [{ day_of_week (0 = Sunday), open_time_ist "HH:MM", close_time_ist "HH:MM", last_order_cutoff_min, is_active }] }`, the same shape #50 takes |
| A-2 | `GET /api/admin/store/date-overrides?from_ist=` | `{ overrides: [{ date_ist, is_closed, custom_shifts_json, reason, updated_at }] }`, from today by default |
| A-3 | `GET /api/admin/store/overrides` (**COUNTER**, ADMIN) | `{ override: { id, mode, reason, expires_at, created_at, created_by_name } \| null }`: the one in force, with the id #53 needs |
| A-4 | `GET /api/admin/device-tokens` | `{ tokens: [{ id, device_name, is_active, online, last_seen_at, expires_at, created_at }] }`, **never the token or its hash** |
| A-5 | `GET /api/admin/menu` | `{ menu_version, categories: [{ id, slug, name, name_te, sort_order, is_available, archived_at, items: [{ id, sku, name, name_te, description, description_te, diet_type, prep_time_min, packaging_fee_paise, allergens, image_url, sort_order, is_available, archived_at, price_paise, variants: [{ id, sku_suffix, label, label_te, price_paise, is_default, sort_order, is_available, archived_at }] }] }] }`, everything, including sold-out and archived |
| A-6 | `GET /api/admin/zones` | `{ zones: [{ id, name, zone_type, geojson, delivery_fee_paise, min_order_value_paise, free_delivery_above_paise, est_delivery_min, allow_manual_verify, is_active, updated_at }] }` |
| A-7 | `GET /api/refunds?status=&limit=&cursor=` (**COUNTER**, ADMIN) | `{ data: [{ id, refund_id, order_id, display_code, gateway_order_id, amount_paise, status, refund_speed, reason, failure_reason, cf_refund_id, refund_arn, created_at, initiated_at, confirmed_at }], pagination: { limit, next_cursor, has_more } }`. Without `status`: everything not finished (`REFUND_DUE`, `REFUND_FAILED`, `REFUND_INITIATED`). No customer data. `gateway_order_id` is there so staff can find the payment on the Cashfree dashboard before #34. |
| A-8 | `POST /api/admin/customers/lookup` `{ phone }` or `{ display_code }`, `20/m/user` | `{ customer: { id, name, phone_masked, delivered_orders_count, open_orders, is_blocked, created_at, last_order_at } \| null }`. Exact match only, no list and no search by name. |
| A-26 | `PATCH /api/admin/customers/:id` `{ is_blocked, reason }`, `20/m/user` | `{ id, is_blocked }`. `reason` is required and goes to the event log, with customer details withheld as in BD-76 (c). |

**A-8 is a POST on purpose.** A phone number in a web address ends up in server logs and browser history.

**What blocking does today:** a blocked number gets `CUSTOMER_BLOCKED` when it enters its address, so it cannot order at all, prepaid or COD. Orders already placed are not touched.

## 2. How I read the frozen routes #50 to #79 where they are silent

1. **Weekly hours (#50)** replace the whole week in one step. Overlapping shifts are refused, including a late shift that runs into the next morning's. An empty week is refused; closing is what overrides are for.
2. **Manual override (#52)** replaces the one in force, so the Counter never has to clear first.
3. **Menu deletes** only archive. The last live portion of an item cannot be archived, and the default portion must be changed before it is archived (PRD:L121). Archiving a category also takes its items off the menu.
4. **Menu edits** raise the menu version, so open carts are priced again. `menu_items.price_paise` always follows the cheapest live portion.
5. **Photos (#63)** are named after the item's code (BD-53). Items made by hand have no code, so **their photo is named after the item's id**: `menu/<id>.webp`. This passes the same two checks. The bytes must be a real WebP, at most 2 MB, with nothing after the image.
6. **Staff (#68, #69)** handle Admins and Delivery Boys only. Counter and Kitchen are paired devices (BD-64). A PIN is required when adding someone, and they must change it at first sign-in (BD-62). Changing a PIN, phone or role signs that person out everywhere.
7. **Deactivating (#70)** signs the person out at once and lists their bags. You cannot deactivate yourself or the last active Admin.
8. **Settings (#72)** save only the parts sent, each checked strictly. `gst_mode` stays `INCLUSIVE` (BD-68); anything else is refused. `merchant_legal` needs a 14-digit FSSAI and a 15-character GSTIN, or empty. `print_slip_config` as in BD-75. Changing the kitchen mode does not change orders already accepted.
9. **Reports (#73, #74)** cover at most 366 days per request, by IST delivery date. CSV cells that a spreadsheet could run as a formula are neutralised.
10. **#76 (erase a customer)** stays in 2.15, as planned.

## 3. Order of work

That is 38 routes (29 frozen, 9 new), too many for one careful review. I suggest three commits:

| Part | Routes |
|---|---|
| 2.14a Menu and zones | #54 to #66, A-5, A-6 |
| 2.14b Store hours, staff, settings, devices | #50 to #53, #67 to #72, #78, #79, A-1 to A-4 |
| 2.14c Reports, ratings, health, refunds list, customers | #73 to #75, #77, A-7, A-8, A-26 |
