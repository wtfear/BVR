# Route Manifest — 86 REST/stream operations (+ approved addendum)

**Source of truth for routes.** `docs/04_API_CONTRACTS.md` §4 (API:L129–231) is frozen. This manifest
expands its 72 table rows into the **86 method+path operations** they describe. Rows that combine
several methods are split, and so is "healthz & readyz". 79 operations remain if you exclude the 3
webhook operations, SSE, WSS and the 2 probes. **No doc says "74"** (blueprint §1.9).
From Slice 1.7, `packages/contracts/src/rest.ts` mirrors this table one-to-one, and a conformance
test fails on any drift.

**Generation.** The table was produced mechanically from API:L131–231 (method/path tokens split on
`/` and `,`), then hand-reviewed. Counts by group: A 12 · B 8 · C 5 · D&E 14 · F 10 · G&H 37 = **86**.

**Mandatory guardrails per route (CLAUDE.md, DX:L17–20):**
- **G3.** Every route declares `preHandler: [requireRoles([...])]` from this manifest, never through a
  blanket `/api/admin/*` hook. #52/#53 (`/api/admin/store/overrides`) must admit **COUNTER**.
- **G4.** #28 `/transition` registers `ADMIN_DISCRETIONARY_REFUND` under `requireRoles(['ADMIN'])`. All
  other events carry their own per-event role map (`contracts`, Slice 1.7).
- **G2 + BD-R22/R23.** #16 `/receipt` serves two shapes: `?t=` → zero PII; `ngr_order_sess` /
  `ngr_cust_sess` / **COUNTER|ADMIN** JWT → full PII. KOT gets zero customer PII on every read
  (#26, #27).
- **BD-R24.** #33 `INSTANT` refunds also get a body-level ADMIN check.
- **G1.** #7/#8: Cashfree `order_meta.return_url = ${APP_ORIGIN}/order/return?sid={sid}&aid={attempt_id}`.

## A. Frozen registry (86 operations)

Auth column = API's Auth cell, copied verbatim.

| # | Grp | Method | Path | Auth / roles (verbatim) | Idemp. | Rate limit | Source |
|---|---|---|---|---|---|---|---|
| 1 | A | GET | `/api/store/availability` | Public | None | `120/m/IP` | API:L135 |
| 2 | A | GET | `/api/menu` | Public | None | `120/m/IP` | API:L136 |
| 3 | A | GET | `/api/zones` | Public | None | `60/m/IP` | API:L137 |
| 4 | A | POST | `/api/checkout/sessions` | Public | None | `30/m/IP` | API:L138 |
| 5 | A | PATCH | `/api/checkout/sessions/:sid/cart` | Public | None | `60/m/IP` | API:L139 |
| 6 | A | POST | `/api/checkout/sessions/:sid/details` | Public + Opt `ngr_cust_sess` | None | `30/m/IP` | API:L140 |
| 7 | A | POST | `/api/checkout/sessions/:sid/prepaid` | Public | **Class B** | `15/m/IP` | API:L141 |
| 8 | A | POST | `/api/checkout/sessions/:sid/prepaid/retry` | Public | **Class B** | `15/m/IP` | API:L142 |
| 9 | A | POST | `/api/checkout/sessions/:sid/cod` | Public + `ngr_cust_sess` OR Turnstile | **Class A** | `3/h/ph, 5/h/IP, 80/h glob` | API:L143 |
| 10 | A | POST | `/api/checkout/sessions/:sid/cod/verify-otp` | Public | **Class A** | `10/m/IP` | API:L144 |
| 11 | A | POST | `/api/checkout/sessions/:sid/switch-cod` | Public + `ngr_cust_sess` OR Turnstile | **Class B** | `10/m/IP` | API:L145 |
| 12 | A | POST | `/api/payments/:attemptId/poll-cashfree` | `ngr_order_sess` \| Staff JWT | None | `20/m/IP` | API:L146 |
| 13 | B | GET | `/api/orders/:id/public-status` | `?t=<status_token>` | None | `60/m/IP` | API:L152 |
| 14 | B | GET | `/api/orders/:id/pin` | `ngr_order_sess` \| `ngr_cust_sess` | None | `30/m/IP` | API:L153 |
| 15 | B | POST | `/api/orders/:id/reauth-wa` | `?t=<status_token>` + Turnstile | None | `3/h/ph` | API:L154 |
| 16 | B | GET | `/api/orders/:id/receipt` | `?t=<status_token>` \| Staff JWT | None | `30/m/IP` | API:L155 |
| 17 | B | POST | `/api/orders/:id/rating` | `?t=<status_token>` | None | `5/m/IP` | API:L156 |
| 18 | B | GET | `/api/customer/addresses` | `ngr_cust_sess` | None | `60/m/IP` | API:L157 |
| 19 | B | POST | `/api/customer/addresses` | `ngr_cust_sess` | None | `20/m/IP` | API:L158 |
| 20 | B | DELETE | `/api/customer/addresses/:addrId` | `ngr_cust_sess` | None | `20/m/IP` | API:L159 |
| 21 | C | POST | `/api/auth/staff/login` | Public | None | `10/m/IP` + `5` fails→`5m` lock (`RT-09`) | API:L165 |
| 22 | C | POST | `/api/auth/staff/refresh` | `ngr_staff_rt` | None | `30/m/IP` | API:L166 |
| 23 | C | POST | `/api/auth/staff/logout` | Staff JWT | None | `30/m/IP` | API:L167 |
| 24 | C | POST | `/api/auth/staff/change-pin` | Staff JWT | None | `5/h/user` | API:L168 |
| 25 | C | GET | `/api/auth/staff/me` | Staff JWT | None | `60/m/IP` | API:L169 |
| 26 | D & E | GET | `/api/orders` | `COUNTER` \| `KOT` \| `ADMIN` | None | `120/m/user` | API:L175 |
| 27 | D & E | GET | `/api/orders/:id` | `COUNTER` \| `KOT` \| `ADMIN` | None | `120/m/user` | API:L176 |
| 28 | D & E | POST | `/api/orders/:id/transition` | `COUNTER` \| `KOT` \| `ADMIN` | **Class A** | `120/m/user` | API:L177 |
| 29 | D & E | POST | `/api/orders/:id/ack-cancel` | `KOT` \| `ADMIN` | **Class A** | `60/m/user` | API:L178 |
| 30 | D & E | POST | `/api/orders/:id/reprint` | `COUNTER` \| `ADMIN` | **Class A** | `30/m/user` | API:L179 |
| 31 | D & E | GET | `/api/riders/dispatchable` | `COUNTER` \| `ADMIN` | None | `120/m/user` | API:L180 |
| 32 | D & E | PATCH | `/api/riders/:id/duty` | `DELIVERY_BOY` (self) \| `COUNTER` \| `ADMIN` | None | `30/m/user` | API:L181 |
| 33 | D & E | POST | `/api/refunds/:rid/execute` | `COUNTER` (`STANDARD`) \| `ADMIN` (`INSTANT`) | **Class B** | `20/m/user` | API:L182 |
| 34 | D & E | POST | `/api/refunds/:rid/manual-confirm` | `COUNTER` \| `ADMIN` | **Class A** | `20/m/user` | API:L183 |
| 35 | D & E | GET | `/api/counter/settlements` | `COUNTER` \| `ADMIN` | None | `60/m/user` | API:L184 |
| 36 | D & E | POST | `/api/counter/settlements/ack` | `COUNTER` \| `ADMIN` | **Class A** | `30/m/user` | API:L185 |
| 37 | D & E | PATCH | `/api/menu/items/:id/availability` | `COUNTER` \| `KOT` \| `ADMIN` | None | `60/m/user` | API:L186 |
| 38 | D & E | PATCH | `/api/menu/variants/:id/availability` | `COUNTER` \| `KOT` \| `ADMIN` | None | `60/m/user` | API:L187 |
| 39 | D & E | PATCH | `/api/menu/categories/:id/availability` | `COUNTER` \| `KOT` \| `ADMIN` | None | `60/m/user` | API:L188 |
| 40 | F | GET | `/api/delivery/assignments` | `DELIVERY_BOY` | None | `120/m/user` | API:L194 |
| 41 | F | GET | `/api/delivery/history` | `DELIVERY_BOY` | None | `60/m/user` | API:L195 |
| 42 | F | POST | `/api/assignments/:aid/start-handover` | `DELIVERY_BOY` | **Class A** | `60/m/user` | API:L196 |
| 43 | F | POST | `/api/assignments/:aid/confirm-cash` | `DELIVERY_BOY` | **Class A** | `60/m/user` | API:L197 |
| 44 | F | POST | `/api/assignments/:aid/doorstep-qr` | `DELIVERY_BOY` | **Class B** | `20/m/user` | API:L198 |
| 45 | F | POST | `/api/assignments/:aid/switch-cash` | `DELIVERY_BOY` | **Class B** | `20/m/user` | API:L199 |
| 46 | F | POST | `/api/assignments/:aid/submit-otp` | `DELIVERY_BOY` | **Class A** | `30/m/user` | API:L200 |
| 47 | F | POST | `/api/assignments/:aid/complete-offline-handover` | `DELIVERY_BOY` | **Class A** | `30/m/user` | API:L201 |
| 48 | F | POST | `/api/assignments/:aid/request-failure` | `DELIVERY_BOY` | **Class A** | `20/m/user` | API:L202 |
| 49 | F | POST | `/api/assignments/:aid/report-revoked-cash` | `DELIVERY_BOY` | **Class A** | `10/m/user` | API:L203 |
| 50 | G & H | PUT | `/api/admin/store/schedules` | `ADMIN` | None | `30/m/user` | API:L209 |
| 51 | G & H | PUT | `/api/admin/store/date-overrides/:dateIst` | `ADMIN` | None | `30/m/user` | API:L210 |
| 52 | G & H | POST | `/api/admin/store/overrides` | `COUNTER` \| `ADMIN` | None | `20/m/user` | API:L211 |
| 53 | G & H | DELETE | `/api/admin/store/overrides/:id` | `COUNTER` \| `ADMIN` | None | `20/m/user` | API:L212 |
| 54 | G & H | POST | `/api/admin/menu/categories` | `ADMIN` | None | `60/m/user` | API:L213 |
| 55 | G & H | PATCH | `/api/admin/menu/categories/:id` | `ADMIN` | None | `60/m/user` | API:L213 |
| 56 | G & H | DELETE | `/api/admin/menu/categories/:id` | `ADMIN` | None | `60/m/user` | API:L213 |
| 57 | G & H | POST | `/api/admin/menu/items` | `ADMIN` | None | `60/m/user` | API:L214 |
| 58 | G & H | PATCH | `/api/admin/menu/items/:id` | `ADMIN` | None | `60/m/user` | API:L214 |
| 59 | G & H | DELETE | `/api/admin/menu/items/:id` | `ADMIN` | None | `60/m/user` | API:L214 |
| 60 | G & H | POST | `/api/admin/menu/items/:id/variants` | `ADMIN` | None | `60/m/user` | API:L215 |
| 61 | G & H | PATCH | `/api/admin/menu/variants/:id` | `ADMIN` | None | `60/m/user` | API:L215 |
| 62 | G & H | DELETE | `/api/admin/menu/variants/:id` | `ADMIN` | None | `60/m/user` | API:L215 |
| 63 | G & H | POST | `/api/admin/menu/:id/image` | `ADMIN` (`multipart/form-data`) | None | `30/m/user` | API:L216 |
| 64 | G & H | POST | `/api/admin/menu/bulk-import` | `ADMIN` | **Class A** | `5/h/user` | API:L217 |
| 65 | G & H | POST | `/api/admin/zones` | `ADMIN` | None | `30/m/user` | API:L218 |
| 66 | G & H | PATCH | `/api/admin/zones/:id` | `ADMIN` | None | `30/m/user` | API:L218 |
| 67 | G & H | GET | `/api/admin/staff` | `ADMIN` | None | `30/m/user` | API:L219 |
| 68 | G & H | POST | `/api/admin/staff` | `ADMIN` | None | `30/m/user` | API:L219 |
| 69 | G & H | PATCH | `/api/admin/staff/:id` | `ADMIN` | None | `30/m/user` | API:L219 |
| 70 | G & H | POST | `/api/admin/staff/:id/deactivate` | `ADMIN` | None | `30/m/user` | API:L219 |
| 71 | G & H | GET | `/api/admin/settings` | `ADMIN` | None | `20/m/user` | API:L220 |
| 72 | G & H | PUT | `/api/admin/settings` | `ADMIN` | None | `20/m/user` | API:L220 |
| 73 | G & H | GET | `/api/admin/reports/daily-ledger` | `ADMIN` | None | `30/m/user` | API:L221 |
| 74 | G & H | GET | `/api/admin/reports/gst-export` | `ADMIN` | None | `10/m/user` | API:L222 |
| 75 | G & H | GET | `/api/admin/ratings` | `ADMIN` | None | `30/m/user` | API:L223 |
| 76 | G & H | POST | `/api/admin/customers/:id/anonymize` | `ADMIN` | **Class A** | `10/m/user` | API:L224 |
| 77 | G & H | GET | `/api/admin/health` | `ADMIN` | None | `60/m/user` | API:L225 |
| 78 | G & H | POST | `/api/admin/device-tokens` | `ADMIN` | None | `10/m/user` | API:L226 |
| 79 | G & H | DELETE | `/api/admin/device-tokens/:id` | `ADMIN` | None | `10/m/user` | API:L226 |
| 80 | G & H | POST | `/api/webhooks/cashfree` | Raw-body HMAC-SHA256 | Dedup | Bypass WAF | API:L227 |
| 81 | G & H | GET | `/api/webhooks/whatsapp` | Verify Token / `X-Hub-Signature-256` | Dedup | Bypass WAF | API:L228 |
| 82 | G & H | POST | `/api/webhooks/whatsapp` | Verify Token / `X-Hub-Signature-256` | Dedup | Bypass WAF | API:L228 |
| 83 | G & H | GET | `/api/sse/stream` | Staff JWT + `Last-Event-ID` | None | `20` conns | API:L229 |
| 84 | G & H | GET | `/api/wss/print-agent` | `Bearer <device_token>` | None | `2` conns | API:L230 |
| 85 | G & H | GET | `/api/healthz` | Public | None | `120/m/IP` | API:L231 |
| 86 | G & H | GET | `/api/readyz` | Public | None | `120/m/IP` | API:L231 |

## B. Approved additive addendum (BD-08) — definitions pending

These were approved in principle (BD-08). Each gets a `BD-08.x` entry in `docs/DECISIONS.md` with
its DTO **before** any code; it is listed here only once defined.

| # | Method | Path | Roles | Status |
|---|---|---|---|---|
| A-1 | GET | `/api/admin/store/schedules` | ADMIN | **DEFINED: BD-08.11** |
| A-2 | GET | `/api/admin/store/date-overrides` | ADMIN | **DEFINED: BD-08.11** |
| A-3 | GET | `/api/admin/store/overrides` | COUNTER, ADMIN (the one in force) | **DEFINED: BD-08.11** |
| A-4 | GET | `/api/admin/device-tokens` | ADMIN | **DEFINED: BD-08.11** |
| A-5 | GET | `/api/admin/menu` | ADMIN (incl. archived/unavailable) | **DEFINED: BD-08.11** |
| A-6 | GET | `/api/admin/zones` | ADMIN (with GeoJSON, `is_active`) | **DEFINED: BD-08.11** |
| A-7 | GET | `/api/refunds` | COUNTER, ADMIN (refunds not finished, for Counter refund ids) | **DEFINED: BD-08.11** |
| A-8 | POST | `/api/admin/customers/lookup` | ADMIN (exact phone or order code) | **DEFINED: BD-08.11** |
| A-10 | GET | `/api/customer/me` | `ngr_cust_sess` | **DEFINED: BD-08.1** |
| A-11 | GET | `/api/customer/orders` | `ngr_cust_sess` (own orders only) | **DEFINED: BD-08.2** |
| A-12 | POST | `/api/customer/logout` | `ngr_cust_sess` (optional; idempotent) | **DEFINED: BD-08.3** |
| A-13 | POST | `/api/auth/staff/login/verify` | Public (Admin OTP or recovery-code challenge) | **DEFINED: BD-08.4** (BD-64) |
| A-14 | POST | `/api/auth/staff/login/resend` | Public (challenge) | **DEFINED: BD-08.4** (BD-64) |
| A-15 | POST | `/api/auth/device/pair` | Public (pairing code) | **DEFINED: BD-08.4** (BD-64) |
| A-16 | GET | `/api/admin/devices` | ADMIN | **DEFINED: BD-08.4** (BD-64) |
| A-17 | POST | `/api/admin/devices` | ADMIN | **DEFINED: BD-08.4** (BD-64) |
| A-18 | PATCH | `/api/admin/devices/:id` | ADMIN | **DEFINED: BD-08.4** (BD-64) |
| A-19 | POST | `/api/admin/devices/:id/pairing-code` | ADMIN | **DEFINED: BD-08.4** (BD-64) |
| A-20 | POST | `/api/admin/devices/:id/revoke` | ADMIN | **DEFINED: BD-08.4** (BD-64) |
| A-21 | POST | `/api/admin/security/recovery-codes` | ADMIN (sends an OTP step-up) | **DEFINED: BD-08.4** (BD-64) |
| A-22 | POST | `/api/admin/security/recovery-codes/confirm` | ADMIN | **DEFINED: BD-08.4** (BD-64) |
| A-23 | GET | `/api/payments/:attemptId/doorstep` | Public (attempt id from the doorstep QR; zero PII) | **DEFINED: BD-08.7** (BD-78) |
| A-9 | * | `/api/dev/*` — **only when `NODE_ENV !== 'production'`**: the two mock WhatsApp routes are A-24 and A-25; any other dev route | dev | PENDING |
| A-24 | GET | `/api/dev/mock-wa` | Public (development only; not registered in production) | **DEFINED: BD-08.10** (BD-80) |
| A-25 | POST | `/api/dev/mock-wa/simulate-131042` | Public (development only; not registered in production) | **DEFINED: BD-08.10** (BD-80) |
| A-26 | PATCH | `/api/admin/customers/:id` | ADMIN (block or unblock, with a reason) | **DEFINED: BD-08.11** |
| A-27 | GET | `/api/menu/popular` | Public (item ids only, zero PII; 120/m/IP) | **DEFINED: BD-08.13** |
| A-28 | POST | `/api/assignments/:aid/start-trip` | DELIVERY_BOY (own bag only; Class A; 60/m/user) | **DEFINED: BD-08.14** (BD-139) |
| A-29 | POST | `/api/admin/menu/reprice` | ADMIN (Class A; 10/m/user) | **DEFINED: BD-08.15** (BD-141) |
| A-30 | GET | `/api/menu/festival` | Public (festival look only, zero PII; 120/m/IP) | **DEFINED: BD-08.16** (BD-158) |
| A-31 | POST | `/api/checkout/sessions/:sid/coupon` | Public (session id; the discounted price only, nothing held; 10/m/IP) | **DEFINED: BD-08.17** (BD-159) |
| A-32 | GET | `/api/admin/coupons` | ADMIN (60/m/user) | **DEFINED: BD-08.17** (BD-159) |
| A-33 | POST | `/api/admin/coupons` | ADMIN (20/m/user) | **DEFINED: BD-08.17** (BD-159) |
| A-34 | PATCH | `/api/admin/coupons/:id` | ADMIN (20/m/user; the code itself never changes) | **DEFINED: BD-08.17** (BD-159) |
| A-35 | GET | `/api/admin/dish-offers` | ADMIN (60/m/user) | **DEFINED: BD-08.18** (BD-160) |
| A-36 | POST | `/api/admin/dish-offers` | ADMIN (20/m/user) | **DEFINED: BD-08.18** (BD-160) |
| A-37 | PATCH | `/api/admin/dish-offers/:id` | ADMIN (20/m/user; switched off, never deleted) | **DEFINED: BD-08.18** (BD-160) |

Paths A-1…A-9 are **provisional names**. They become binding only when their BD-08.x entry is written.
