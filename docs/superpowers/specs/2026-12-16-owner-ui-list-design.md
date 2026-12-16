# Owner's screen list: customer, Admin, Counter (design)

Approved by the owner in chat on 2026-12-16 ("Stop the offer" = start). Error wording was added by the owner the same day.

**Why.** The owner and staff use phones and cannot follow the technical words; customers wait for oversized photos.

**Goals.** Every screen fits 320 px to 1366 px without sideways scrolling. Plain words. Pop-ups plus a bell with history. Errors say what happened and what to do next.
**Not in this work.** Alerts on a closed phone (push), polygon delivery areas, new refund rights, the logo (waiting for the owner's file), the rider's layout.
**Must not change.** Database, state machine, money rules, route permissions (INSTANT refund stays ADMIN-only), FSSAI marks, consent text, frozen docs, import DAG, dependencies. Customer bundle stays within 105 KiB gzip / 90 KiB Brotli.

## Approaches
1. **Change the web screens on the existing server routes (chosen).** Every item can be met with routes that already exist (`GET /api/refunds` already allows COUNTER; `GET /api/orders` already serves Admin). No server risk on a live shop.
2. Add server-side notification storage. History would follow the person across devices, but it needs a migration and new routes. Left out; a later job.
3. A component library. Faster looking UI, but a new dependency and a bigger customer download. Rejected.

## Customer
- Photos: the tile asks Cloudinary for about its own size (`imageSized`), never the stored 800 px one. Non-Cloudinary URLs are untouched.
- Cart icon in the header. Dish photo on each checkout line (looked up from the menu; letter tile if none).
- Filters: Veg / Non-veg / Egg, and Under ₹150 / ₹150–300 / Above ₹300 (by the cheapest portion). They combine with search and category.
- My Orders is always visible. Signed out, it explains how orders get there; orders placed on this phone stay reachable.
- Desktop: two columns of dishes from 1024 px, checkout up to 640 px wide.
- Pop-ups for order updates and for checkout problems. One cookie notice with OK (necessary cookies only, so no refuse button).
- **₹399 free delivery is stopped.** The owner unticks it in Admin → Delivery Zones (live setting, existing rule "null = always charge"). The code stops assuming ₹399 when the area is not loaded, and the Terms page no longer promises it.

## Admin
- Plain titles; no `#66`, `A-8`, `ST-13`, `pg-boss`, JSON, UUID or path text on the screens.
- Store: status, Open / Close, emergency close for 30 min, 1, 2, 4, 12 hours (12 h is the server's limit). Festival days: closed all day or special hours with time pickers.
- Menu: one filter bar (search, category, type, stock). Lists become cards on a phone.
- Delivery area: landmark + distance slider. Coordinates stay under the hood.
- Staff & Devices: "Staff logins", "Counter & kitchen devices", "Printer connection".
- Customers: recent orders first, then search. "Delete customer data" and "Login backup codes" stay (law, account recovery).
- Bell with history, pop-ups. Admin who opens the Counter gets "Back to Admin".

## Counter
- Phone layout (header no longer wider than the screen), icons, plain words, bell and pop-ups.
- Refunds page: list, "Refund now" (STANDARD), "Already refunded by hand". INSTANT is not offered to the Counter.

## Errors (all screens)
- One translator. Network down, server down, unknown failure and each server code give a plain sentence with the next step. Codes are never shown; the code stays as a `data-error-code` attribute for support.
- A validation error names the fields.

## Notifications
- Kept on the device (last 50, no customer name, phone or address), per app. They are made from events the screen already receives.
