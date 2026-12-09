# Delivery Order State Machines — Developer Reference (v1.0)

**Project:** Nagaraju Restaurant Direct-Delivery System (WTFearB)  
**Document Type:** Production State Machine & Engineering Specification  
**Version:** v1.0 (Built from v0.3 + Red-Team Audit + v0.4–v0.6 Locked Decisions)  
**Date:** 9 December 2026  
**Scope:** Delivery orders only. Our system owns checkout sessions, order state, KOT screen/printing, order bill printing, and delivery workflow. Petpooja continues separately for dine-in and is **not** integrated.

---

## 1. Purpose & How to Use This Document

This specification is the single source of truth for implementing:
- Backend order state machine, compare-and-set transitions, and transactional outbox
- Customer QR web checkout & WhatsApp notifications
- Counter POS/PWA (acceptance queue, KOT reject verification, menu editing, bill printing, delivery assignment, exception handling)
- KOT kitchen screen & thermal printer
- Delivery Boy PWA & WhatsApp alerts
- Admin read-only monitoring, sales/reconciliation ledgers, configuration, and role management

**Key Architectural Separation:**  
Browsing and checkout (`CheckoutSession`) are strictly separated from persisted `Order` records. An `Order` row is created in PostgreSQL **only** when a returning user places a COD order or when a Prepaid payment webhook is verified and captured.

---

## 2. Roles & Interfaces

| Role | Primary Interface | Fallback / Secondary | Core Responsibilities |
|---|---|---|---|
| **User** | QR → Mobile Web Page | WhatsApp (outbound notices) | Browse menu, manage cart, enter address/details, pay online (all users) or COD (returning users only), receive 1 normal WhatsApp (`OUT_FOR_DELIVERY` w/ OTP), pay at door if COD, share delivery OTP |
| **Counter** | POS (primary) + PWA | WhatsApp alert fallback if POS/net fails | Work acceptance queue, accept/reject orders, **verify & reject** `KOT_REJECT_REQUESTED` alerts, **edit menu & prices**, take over at `KOT_PACKED`, print order bill, assign/reassign delivery boy, confirm UPI UTR (fallback), resend/override OTP, handle refunds & exceptions |
| **KOT** | Kitchen Screen + Kitchen Thermal Printer | — | Accept/request-reject new orders at `KOT_SENT`, **print KOT hard copy on `KOT_ACCEPTED`**, mark preparing & packed, **turn menu items & categories On/Off** (no price edit). Escalates post-accept emergencies outside app to Counter |
| **Delivery Boy** | PWA (source of truth) | WhatsApp new-order alert | Deliver assigned orders (no accept/reject step), collect COD (fixed-total cash or dynamic UPI QR), enter delivery OTP, report issues **to Counter only** |
| **Admin** | Mobile PWA + Desktop/POS | — | Read-only live orders, sales & COD/refund ledgers, edit menu/prices, edit delivery boundary polygon, edit SLA/alert settings, assign/revoke staff roles. **Never** contacted or alerted by other roles |

---

## 3. Locked Business & Architecture Decisions

1. **No Petpooja Integration:** Delivery order state, KOT printing, and bill printing are owned by our system.
2. **Checkout Session ≠ Order:** `MENU`, `CART`, `DETAILS`, `ADDRESS_CHECK`, and `PAYMENT_METHOD` live in an ephemeral `CheckoutSession`. No `Order` row is created until COD placement or verified prepaid capture.
3. **No Checkout OTP & No Phone Verification Gate:** `DETAILS` flows directly to `ADDRESS_CHECK` without phone verification. Neither Prepaid nor COD requires an OTP during checkout.
4. **First-Time vs. Returning User COD Rule:** A first-time user (WhatsApp number with **0 earlier delivered orders**) sees **Prepaid only**—COD is hidden and blocked server-side. Once an order reaches `DELIVERED`, that phone number unlocks COD for future orders.
5. **Server-Side Pricing & Snapshot:** Totals are computed strictly server-side in **integer paise** from live `menu_version` item prices and frozen as an immutable item snapshot at order creation. Client prices are never trusted.
6. **Customer Cannot Self-Cancel:** Once placed, orders cannot be cancelled by the customer in-app.
7. **WhatsApp Messaging Rule (1 Normal Message):**
   - **Order Placed:** On-page confirmation immediately; **no** WhatsApp message.
   - **Counter Accept:** **No** WhatsApp message sent to the user.
   - **Out for Delivery (Counter assigns boy):** **1st and only normal-flow WhatsApp** sent to user, containing delivery OTP and delivery boy details.
   - **Delivered:** **No** WhatsApp message.
   - **Rejections / Cancellations / Delivery Failed:** Separate rejection/cancellation WhatsApp template sent **only** when Counter rejects, verifies a KOT rejection, executes `CANCELLED_BY_COUNTER`, or confirms `DELIVERY_FAILED`.
8. **KOT Rejection Must Be Verified by Counter:** KOT can only request rejection **before** accepting (`KOT_SENT → KOT_REJECT_REQUESTED`). This **never** messages the user directly—it alerts Counter to verify and either confirm `COUNTER_REJECTED` or re-send to `KOT_SENT`.
9. **KOT Hard-Copy Print on Accept & No Mid-Prep Reject:** When KOT taps Accept (`KOT_ACCEPTED`), the kitchen printer prints the order hard copy (non-blocking outbox job). Once accepted or preparing, there is **no** in-app KOT reject button; if a kitchen emergency occurs, KOT asks Counter outside the app, and Counter executes `CANCELLED_BY_COUNTER`.
10. **Pack → Counter Takeover → Bill Print & Dispatch:** At `KOT_PACKED`, control returns to Counter. Counter prints the order bill, assigns a delivery boy, and triggers `OUT_FOR_DELIVERY` (which generates the delivery OTP and sends the WhatsApp to the user + PWA/WhatsApp to the boy).
11. **Delivery Boy Assignment Is Final:** No accept/reject step for the boy. If a boy cannot deliver, he tells Counter, who reassigns (`OUT_FOR_DELIVERY` reassign revokes old boy's access and invalidates old OTP).
12. **COD Doorstep Sequence (Pay → Confirm → OTP):** At the door for COD, the boy collects payment **first** (fixed-total cash OR dynamic per-order UPI QR with webhook auto-confirm / Counter UTR fallback), and **then** enters the delivery OTP as final handover proof.
13. **Menu Controls by Role:**
    - **Admin:** Full menu edit (add/edit items, prices, On/Off).
    - **Counter:** Can **edit menu** (items, prices, On/Off).
    - **KOT:** Can turn items and categories **On/Off** only (cannot edit prices).
14. **UUIDs for APIs, Display Code for Humans:** All API endpoints, URLs, and QR references use random UUIDv4/ULID primary keys. The `location + food` format is strictly a human-readable `display_code`.
15. **Refunds & Cash Reconciliation:** Actual money refunds happen outside the app, but every cancelled/failed prepaid order or late PG capture writes a `refund_due` / `refunds` ledger record. Cash COD handover to Counter is tracked via an acknowledged daily ledger.

---

## 4. State Catalogue

### 4.1 Checkout Session States (Ephemeral)

| State | Description | Persists Order? |
|---|---|---|
| `MENU` | User scanned QR and is browsing the live menu (blocked if store is `CLOSED`) | No |
| `CART` | User is adding/removing items and quantities | No |
| `DETAILS` | User enters name, phone number, address + map pin/landmark, and DPDP/WhatsApp consent | No |
| `ADDRESS_CHECK` | System checks address against admin-configured delivery boundary polygon | No |
| `PAYMENT_METHOD` | User selects Prepaid (all users) or COD (returning users only) | No |

### 4.2 Payment Sub-Machine States

| State | Description | Terminal |
|---|---|---|
| `PAYMENT_PENDING` | PG session created; awaiting verified webhook capture (15-min TTL) | No |
| `PAYMENT_FAILED` | Gateway failure; user may retry (within cap) or returning user may switch to COD | No |
| `PAYMENT_EXPIRED` | Pending timeout elapsed or max retries reached; no order created | Yes |
| `LATE_CAPTURE_REFUND_DUE` | Late `payment.captured` webhook arrived after `PAYMENT_EXPIRED`; auto-flags `refund_due` | Yes |

### 4.3 Master Order States (Canonical Persisted Lifecycle)

| State | Description | Terminal |
|---|---|---|
| `ORDER_PLACED` | Order persisted and waiting in Counter acceptance queue (SLA timer active) | No |
| `COUNTER_REJECTED` | Counter rejected order (directly or after verifying `KOT_REJECT_REQUESTED`); WA sent; `refund_due` if prepaid | Yes |
| `KOT_SENT` | Counter accepted (no user WA); order appears on KOT screen | No |
| `KOT_REJECT_REQUESTED` | KOT requested pre-accept rejection; Counter alerted to verify & reject (no user WA yet) | No |
| `KOT_ACCEPTED` | Kitchen accepted; KOT hard copy printed at kitchen printer | No |
| `KOT_PREPARING` | Kitchen is cooking; no in-app KOT reject button | No |
| `KOT_PACKED` | Kitchen packed order; returned to Counter for bill print & boy assignment | No |
| `CANCELLED_BY_COUNTER` | Counter override cancel from any post-accept pre-delivery state (incl. outside-app KOT emergencies) | Yes |
| `OUT_FOR_DELIVERY` | Counter printed bill, assigned boy, generated OTP, sent user WA + boy alert | No |
| `COD_COLLECTION` | COD only: boy at door collecting fixed cash or initiating dynamic UPI QR | No |
| `UPI_AWAITING_CONFIRMATION` | COD only: dynamic UPI QR shown; awaiting PG webhook or Counter manual UTR confirmation | No |
| `DELIVERED` | Handover complete (Prepaid: OTP verified; COD: payment settled + OTP verified); unlocks COD for user | Yes |
| `DELIVERY_FAILED` | Boy reported issue + Counter confirmed via customer callback (or delivery SLA timeout) | Yes |

---

## 5. Core Flow Diagrams & Transition Tables

### 5.1 Checkout Session Flow

```mermaid
stateDiagram-v2
    [*] --> MENU: QR scanned (guard - store OPEN)
    MENU --> CART: select items
    CART --> MENU: back / edit items
    CART --> DETAILS: proceed (cart non-empty)
    DETAILS --> CART: edit cart
    DETAILS --> ADDRESS_CHECK: submit details (no OTP)
    ADDRESS_CHECK --> DETAILS: out of boundary (edit)
    ADDRESS_CHECK --> PAYMENT_METHOD: valid or flagged for counter
    PAYMENT_METHOD --> DETAILS: edit details
    PAYMENT_METHOD --> PAYMENT_PENDING: Prepaid selected (all users)
    PAYMENT_METHOD --> ORDER_PLACED: COD selected (returning users only, no OTP)
```

| From | Trigger | Guard | To | Side Effects |
|---|---|---|---|---|
| `[*]` | QR scanned | `store_status == OPEN` | `MENU` | Create ephemeral `CheckoutSession` |
| `MENU` | Select items | — | `CART` | — |
| `CART` | Back | — | `MENU` | — |
| `CART` | Proceed | `cart.items.length > 0` | `DETAILS` | Auto-fill from device if available |
| `DETAILS` | Edit cart | — | `CART` | — |
| `DETAILS` | Submit | Required fields + DPDP/WA consent checked | `ADDRESS_CHECK` | Check polygon & prior delivered orders |
| `ADDRESS_CHECK` | Invalid | Outside boundary & not overridden | `DETAILS` | Prompt user to adjust pin/address |
| `ADDRESS_CHECK` | Valid / Flagged | Within polygon OR flagged for counter review | `PAYMENT_METHOD` | Show Prepaid; show COD only if `prior_delivered_count >= 1` |
| `PAYMENT_METHOD` | Prepaid selected | Items available; gateway up | `PAYMENT_PENDING` | Lock server-side paise snapshot; create PG order |
| `PAYMENT_METHOD` | COD selected | `prior_delivered_count >= 1` AND `open_orders < cap` | `ORDER_PLACED` | Lock snapshot; create `Order` row; enter queue; POS alert |

---

### 5.2 Payment & Atomic Order Creation Sub-Machine

```mermaid
stateDiagram-v2
    [*] --> PAYMENT_PENDING: PG session created (server paise total)
    PAYMENT_PENDING --> ORDER_PLACED: verified webhook capture (atomic TX)
    PAYMENT_PENDING --> PAYMENT_FAILED: gateway failure
    PAYMENT_PENDING --> PAYMENT_EXPIRED: pending timeout (15 min)
    PAYMENT_FAILED --> PAYMENT_PENDING: retry (attempts < max)
    PAYMENT_FAILED --> ORDER_PLACED: switch to COD (returning users only)
    PAYMENT_FAILED --> PAYMENT_EXPIRED: max retries or abandon
    PAYMENT_EXPIRED --> LATE_CAPTURE_REFUND_DUE: late payment.captured webhook
```

| From | Trigger | Guard | To | Side Effects |
|---|---|---|---|---|
| `PAYMENT_PENDING` | `payment.captured` webhook | Valid HMAC; `amount == snapshot_total`; unique `provider_event_id` | `ORDER_PLACED` | **Single DB TX:** insert `Order`, record `Payment`, write Counter POS/WA alert to Outbox; show on-page confirmation |
| `PAYMENT_PENDING` | Gateway failure | — | `PAYMENT_FAILED` | Show retry option (+ switch to COD if returning user) |
| `PAYMENT_FAILED` | User retries | `attempts < max_retries`; items still available | `PAYMENT_PENDING` | Increment attempt counter |
| `PAYMENT_FAILED` | Switch to COD | `prior_delivered_count >= 1`; `open_orders < cap` | `ORDER_PLACED` | Create `Order` with `payment_mode = COD` |
| `PAYMENT_PENDING` | Timeout | `now > expires_at` (e.g., 15 min) | `PAYMENT_EXPIRED` | Close PG session; no order created |
| `PAYMENT_FAILED` | Max retries / Timeout | `attempts >= max_retries` OR session expired | `PAYMENT_EXPIRED` | Session closed |
| `PAYMENT_EXPIRED` | Late `payment.captured` | Valid HMAC on expired attempt | `LATE_CAPTURE_REFUND_DUE` | **Do not cook order.** Create `refund_due` record + alert Counter |

---

### 5.3 Master Order Fulfillment Lifecycle

```mermaid
stateDiagram-v2
    [*] --> ORDER_PLACED: COD placed or Prepaid captured

    ORDER_PLACED --> KOT_SENT: Counter accepts (CAS, no user WA)
    ORDER_PLACED --> COUNTER_REJECTED: Counter rejects or queue SLA timeout

    KOT_SENT --> KOT_ACCEPTED: KOT accepts (prints hard-copy KOT)
    KOT_SENT --> KOT_REJECT_REQUESTED: KOT requests reject / kitchen SLA
    KOT_REJECT_REQUESTED --> COUNTER_REJECTED: Counter verifies & rejects
    KOT_REJECT_REQUESTED --> KOT_SENT: Counter re-sends to KOT

    KOT_ACCEPTED --> KOT_PREPARING: cooking starts
    KOT_PREPARING --> KOT_PACKED: packed (returns to Counter)

    KOT_ACCEPTED --> CANCELLED_BY_COUNTER: Counter override (KOT asks outside)
    KOT_PREPARING --> CANCELLED_BY_COUNTER: Counter override (KOT asks outside)
    KOT_PACKED --> CANCELLED_BY_COUNTER: Counter override

    KOT_PACKED --> OUT_FOR_DELIVERY: Counter prints bill, assigns boy & sends WA OTP
    OUT_FOR_DELIVERY --> OUT_FOR_DELIVERY: Counter reassigns boy / resends OTP
    OUT_FOR_DELIVERY --> DELIVERED: Prepaid OTP valid or audited manual override
    OUT_FOR_DELIVERY --> COD_COLLECTION: COD at door (collect payment first)
    OUT_FOR_DELIVERY --> DELIVERY_FAILED: Boy reports issue + Counter confirms / SLA timeout

    COD_COLLECTION --> DELIVERED: fixed cash collected + OTP verified
    COD_COLLECTION --> UPI_AWAITING_CONFIRMATION: dynamic UPI QR shown
    COD_COLLECTION --> DELIVERY_FAILED: customer refuses payment + Counter confirms

    UPI_AWAITING_CONFIRMATION --> DELIVERED: PG QR webhook / Counter UTR + OTP verified
    UPI_AWAITING_CONFIRMATION --> COD_COLLECTION: UPI timeout / switch to cash
    UPI_AWAITING_CONFIRMATION --> DELIVERY_FAILED: UPI failed / refused + Counter confirms

    DELIVERED --> [*]
    COUNTER_REJECTED --> [*]
    CANCELLED_BY_COUNTER --> [*]
    DELIVERY_FAILED --> [*]
```

#### Master Transition Table

| From | Trigger | Guard | To | Actor | Outbox / Side Effects |
|---|---|---|---|---|---|
| `ORDER_PLACED` | Counter accepts | Counter auth + `version` match | `KOT_SENT` | Counter | Order leaves queue; appears on KOT screen. **No user WA** |
| `ORDER_PLACED` | Counter rejects / SLA timeout | Reason code (or `TIMEOUT`) | `COUNTER_REJECTED` | Counter / Timer | User WA rejection template; set `refund_due` if prepaid |
| `KOT_SENT` | KOT accepts | KOT auth + `version` match | `KOT_ACCEPTED` | KOT | **Print KOT hard copy** (non-blocking); update Counter screen |
| `KOT_SENT` | KOT requests reject / SLA | Reason code | `KOT_REJECT_REQUESTED` | KOT / Timer | Urgent Counter alert to verify & reject. **No user WA** |
| `KOT_REJECT_REQUESTED` | Counter verifies & rejects | Counter auth + reason | `COUNTER_REJECTED` | Counter | User WA rejection template; set `refund_due` if prepaid |
| `KOT_REJECT_REQUESTED` | Counter re-sends | Counter auth | `KOT_SENT` | Counter | Re-alerts KOT screen |
| `KOT_ACCEPTED` | Start cooking | KOT auth | `KOT_PREPARING` | KOT | Start prep SLA timer; update Counter |
| `KOT_PREPARING` | Packed | KOT auth | `KOT_PACKED` | KOT | Return to Counter; start packed waiting timer |
| `KOT_ACCEPTED` / `KOT_PREPARING` / `KOT_PACKED` | Counter override cancel | Counter auth + reason + audit | `CANCELLED_BY_COUNTER` | Counter | Flash cancel on KOT screen; user WA notice; `refund_due` if prepaid |
| `KOT_PACKED` | Counter assigns boy | Available boy selected; unique active assignment | `OUT_FOR_DELIVERY` | Counter | **Print order bill** (non-blocking); generate hashed OTP; **send User WA (Out for Delivery + OTP + boy details)**; send Boy PWA/WA |
| `OUT_FOR_DELIVERY` | Reassign boy | Counter auth; new boy selected | `OUT_FOR_DELIVERY` | Counter | Revoke old `assignment_id` & old OTP; create new OTP; resend WA to user & new boy |
| `OUT_FOR_DELIVERY` | Resend OTP | Counter auth; rate-limit check | `OUT_FOR_DELIVERY` | Counter | Rotate hashed OTP; resend WA to user |
| `OUT_FOR_DELIVERY` | OTP valid (Prepaid) | `payment_mode == PREPAID`; `attempts < max`; OTP match | `DELIVERED` | Delivery Boy | Log Proof-of-Delivery bundle |
| `OUT_FOR_DELIVERY` | Manual override | Counter auth + reason + audit flag | `DELIVERED` | Counter | Audit-flagged manual completion |
| `OUT_FOR_DELIVERY` | At door (COD) | `payment_mode == COD` | `COD_COLLECTION` | Delivery Boy | Boy PWA shows Cash (fixed) or Dynamic UPI QR |
| `OUT_FOR_DELIVERY` | Issue / Delivery SLA | Boy reason + Counter callback confirm (or SLA timeout) | `DELIVERY_FAILED` | Boy + Counter | User WA notice; `refund_due` if prepaid |
| `COD_COLLECTION` | Cash + OTP ok | Exact `cod_expected` confirmed + delivery OTP valid | `DELIVERED` | Delivery Boy | `cash_handover_status = PENDING` ledger entry |
| `COD_COLLECTION` | Show dynamic QR | — | `UPI_AWAITING_CONFIRMATION` | Delivery Boy | Generate amount-locked PG UPI QR |
| `COD_COLLECTION` | Customer refuses pay | Reason + Counter callback confirm | `DELIVERY_FAILED` | Boy + Counter | User WA notice |
| `UPI_AWAITING_CONFIRMATION` | UPI paid + OTP ok | PG webhook verified (or Counter UTR + amount) AND OTP valid | `DELIVERED` | PG / Counter + Boy | Mark UPI settled; log PoD bundle |
| `UPI_AWAITING_CONFIRMATION` | Timeout / Switch cash | UPI SLA elapsed OR customer switches | `COD_COLLECTION` | System / Boy | Return to cash option |
| `UPI_AWAITING_CONFIRMATION` | UPI fail / refused | Reason + Counter confirm | `DELIVERY_FAILED` | Boy + Counter | User WA notice |

---

## 6. Role-Specific State Machines

### 6.1 User Role State Machine

```mermaid
stateDiagram-v2
    [*] --> QR_SCANNED: scan QR (store OPEN)
    QR_SCANNED --> MENU_AND_CART: browse & select
    MENU_AND_CART --> DETAILS_AND_ADDR: enter details & consent
    DETAILS_AND_ADDR --> PAYMENT_METHOD: address checked (no OTP)
    PAYMENT_METHOD --> PG_PAYMENT: Prepaid (all users)
    PAYMENT_METHOD --> ORDER_PLACED: COD (returning only, no OTP)
    PG_PAYMENT --> ORDER_PLACED: verified capture
    ORDER_PLACED --> PREPARING_IN_KITCHEN: counter accepts (no WA)
    ORDER_PLACED --> CANCELLED_OR_FAILED: counter rejects (WA notice)
    PREPARING_IN_KITCHEN --> OUT_FOR_DELIVERY: boy assigned (WA + OTP)
    PREPARING_IN_KITCHEN --> CANCELLED_OR_FAILED: counter-verified reject/cancel
    OUT_FOR_DELIVERY --> AT_DOORSTEP: boy arrives
    OUT_FOR_DELIVERY --> CANCELLED_OR_FAILED: delivery failed
    AT_DOORSTEP --> DELIVERED: pay (if COD) + share OTP
    DELIVERED --> [*]
    CANCELLED_OR_FAILED --> [*]
```

---

### 6.2 Counter Role State Machine

```mermaid
stateDiagram-v2
    [*] --> ACCEPTANCE_QUEUE: order placed (POS / WA fallback)
    ACCEPTANCE_QUEUE --> EDIT_MENU: edit items, prices, availability
    EDIT_MENU --> ACCEPTANCE_QUEUE: saved
    ACCEPTANCE_QUEUE --> REVIEW_ORDER: claim next (CAS lock)
    REVIEW_ORDER --> COUNTER_REJECTED: reject (WA + refund_due)
    REVIEW_ORDER --> WAITING_KOT: accept (no user WA)
    WAITING_KOT --> VERIFY_KOT_REJECT: KOT requests reject
    VERIFY_KOT_REJECT --> COUNTER_REJECTED: verify & reject (WA + refund_due)
    VERIFY_KOT_REJECT --> WAITING_KOT: re-send to KOT
    WAITING_KOT --> CANCELLED_BY_COUNTER: override / KOT asks outside
    WAITING_KOT --> KOT_PACKED: KOT confirms packed
    KOT_PACKED --> CANCELLED_BY_COUNTER: override
    KOT_PACKED --> PRINT_BILL_AND_ASSIGN: print bill + assign boy + WA OTP
    PRINT_BILL_AND_ASSIGN --> MONITOR_DELIVERY: dispatched
    MONITOR_DELIVERY --> MONITOR_DELIVERY: reassign / resend OTP / confirm UTR
    MONITOR_DELIVERY --> DELIVERED: delivered (cash handover ledger)
    MONITOR_DELIVERY --> DELIVERY_FAILED: confirm boy failure
```

---

### 6.3 KOT Role State Machine

```mermaid
stateDiagram-v2
    [*] --> KOT_SENT: new order on kitchen screen
    KOT_SENT --> MENU_ON_OFF: toggle items / categories On or Off
    MENU_ON_OFF --> KOT_SENT: back to board
    KOT_SENT --> KOT_REJECT_REQUESTED: request reject → alerts Counter
    KOT_REJECT_REQUESTED --> KOT_SENT: Counter re-sends
    KOT_SENT --> KOT_ACCEPTED: accept → prints hard-copy KOT
    KOT_ACCEPTED --> KOT_PREPARING: start cooking (no reject button)
    KOT_PREPARING --> KOT_PACKED: packed → returns to Counter
    KOT_ACCEPTED --> CANCELLED_BY_COUNTER: ask Counter outside app
    KOT_PREPARING --> CANCELLED_BY_COUNTER: ask Counter outside app
    KOT_PACKED --> [*]
    CANCELLED_BY_COUNTER --> [*]
```

---

### 6.4 Delivery Boy Role State Machine

```mermaid
stateDiagram-v2
    [*] --> OUT_FOR_DELIVERY: assigned (PWA truth + WA alert)
    OUT_FOR_DELIVERY --> REVOKED: Counter reassigns (access & OTP invalidated)
    OUT_FOR_DELIVERY --> OTP_ENTRY: at door (Prepaid)
    OUT_FOR_DELIVERY --> COD_COLLECTION: at door (COD)
    OUT_FOR_DELIVERY --> DELIVERY_FAILED: report issue + Counter confirms

    COD_COLLECTION --> OTP_ENTRY: fixed cash confirmed
    COD_COLLECTION --> UPI_AWAITING_CONFIRMATION: show dynamic QR
    COD_COLLECTION --> DELIVERY_FAILED: customer refuses pay + Counter confirms

    UPI_AWAITING_CONFIRMATION --> OTP_ENTRY: PG webhook / Counter UTR confirmed
    UPI_AWAITING_CONFIRMATION --> COD_COLLECTION: timeout / switch to cash
    UPI_AWAITING_CONFIRMATION --> DELIVERY_FAILED: UPI fail / refused + Counter confirms

    OTP_ENTRY --> DELIVERED: OTP valid
    OTP_ENTRY --> OTP_LOCKED: max attempts / unreachable
    OTP_LOCKED --> OTP_ENTRY: Counter resends rotated OTP
    OTP_LOCKED --> DELIVERED: Counter manual override (audit-flagged)
    OTP_LOCKED --> DELIVERY_FAILED: Counter confirms failure

    DELIVERED --> [*]
    DELIVERY_FAILED --> [*]
    REVOKED --> [*]
```

---

### 6.5 Admin Role State Machine

```mermaid
stateDiagram-v2
    [*] --> ADMIN_LOGIN: MFA + device-bound session
    ADMIN_LOGIN --> DASHBOARD: authenticated
    DASHBOARD --> LIVE_ORDERS: read-only live states + audit logs
    DASHBOARD --> SALES_AND_LEDGERS: sales, COD cash & refund ledgers
    DASHBOARD --> MENU_AND_PRICES: add/edit items, prices, On/Off
    DASHBOARD --> DELIVERY_BOUNDARY: edit polygon
    DASHBOARD --> ALERT_AND_SLA_CONFIG: edit SLA timers & alert settings
    DASHBOARD --> ROLE_ASSIGNMENT: assign / revoke staff sessions
```

---

## 7. Unified Canonical State Mapping

All UIs read the **exact same canonical Master state** and map it to role-appropriate labels:

| Canonical State | User View | Counter View | KOT View | Delivery Boy View |
|---|---|---|---|---|
| `ORDER_PLACED` | Order placed (on-page, no WA) | Acceptance Queue / Review | — | — |
| `KOT_SENT` | Preparing (no WA sent) | Waiting for kitchen | New KOT (Accept / Req Reject) | — |
| `KOT_REJECT_REQUESTED` | Preparing (no WA sent) | **ALERT: Verify & Reject** | Reject Requested (Pending Counter) | — |
| `KOT_ACCEPTED` | Preparing (no WA sent) | Kitchen accepted | Accepted + Hard Copy Printed | — |
| `KOT_PREPARING` | Preparing (no WA sent) | Preparing | Preparing (No Reject Btn) | — |
| `KOT_PACKED` | Preparing (no WA sent) | Ready: Print Bill & Assign | Packed (Done) | — |
| `OUT_FOR_DELIVERY` | Out for delivery (WA + OTP) | Monitor delivery | — | Active delivery |
| `COD_COLLECTION` | At doorstep (COD) | Monitor delivery (COD) | — | Collect cash / show QR |
| `UPI_AWAITING_CONFIRMATION` | Paying at door (UPI) | Confirm UPI (UTR fallback) | — | Awaiting UPI confirm |
| `DELIVERED` | Delivered (unlocks COD) | Delivered (cash ledger) | — | Delivered |
| `COUNTER_REJECTED` / `CANCELLED_BY_COUNTER` | Order cancelled (WA notice) | Cancelled (`refund_due`) | Cancelled | — |
| `DELIVERY_FAILED` | Delivery failed (WA notice) | Failed (counter confirmed) | — | Failed (counter confirmed) |

---

## 8. Event & Notification Matrix

| Event | User (WhatsApp) | Counter | KOT | Delivery Boy | Admin |
|---|---|---|---|---|---|
| Order placed | **None** (on-page confirm only) | Joins queue; POS alert; WA fallback | — | — | Dashboard |
| Counter accepts | **None** | — | Appears on KOT screen | — | Dashboard |
| KOT accepts | **None** | Screen updated | **Hard-copy KOT printed** | — | Dashboard |
| KOT requests reject | **None** | **Urgent alert: verify & reject** | Pending Counter | — | Dashboard |
| Counter rejects (or verifies KOT reject) | Rejection template | `refund_due` flagged | Removed if sent | — | Dashboard |
| Counter override cancel | Cancellation notice | `refund_due` + audit log | Cancel banner on screen | — | Dashboard |
| KOT packed | **None** | Packed alert (take over) | Leaves active board | — | Dashboard |
| Counter assigns boy | **Out for delivery + OTP + boy details** | **Order bill printed** | — | New order (PWA + WA) | Dashboard |
| Boy reassigned | Updated WA (new boy + new OTP) | Audit logged | — | Old boy `REVOKED`; new boy alerted | Dashboard |
| Boy selects UPI for COD | — | Fallback UTR request (if needed) | — | Dynamic QR in PWA | Dashboard |
| UPI confirmed (webhook/UTR) | — | Ledger updated | — | PWA advances to OTP | Dashboard |
| Delivered | **None** | Ledger updated | — | Order closed | Dashboard |
| Delivery failed (Counter confirmed) | Failure notice | `refund_due` + follow-up | — | Order closed | Dashboard |

---

## 9. Permission Matrix

| Action | User | Counter | KOT | Delivery Boy | Admin |
|---|---|---|---|---|---|
| Place order | Yes | — | — | — | — |
| Retry payment / switch COD (returning) | Yes | — | — | — | — |
| Self-cancel order | No | — | — | — | — |
| Open/Close restaurant toggle | — | Yes | — | — | Yes |
| Work queue / accept / reject | — | Yes | — | — | No |
| Verify & reject `KOT_REJECT_REQUESTED` | — | Yes | — | — | No |
| Request pre-accept KOT reject | — | — | Yes | — | No |
| Accept KOT (prints hard copy) / mark preparing / packed | — | — | Yes | — | No |
| Cancel after KOT accept (`CANCELLED_BY_COUNTER`) | — | Yes | No (escalate outside) | — | No |
| **Turn menu items & categories On/Off** | — | Yes | **Yes** | — | Yes |
| **Edit menu items & prices** | — | **Yes** | No | — | Yes |
| Edit delivery boundary & SLA/alert settings | — | No | No | — | Yes |
| Print order bill & assign/reassign delivery boy | — | Yes | — | — | No |
| Resend / manual-override delivery OTP | — | Yes | — | No | No |
| Confirm COD cash collection / show dynamic UPI QR | — | — | — | Yes | No |
| Confirm manual UPI UTR (fallback) & COD cash handover | — | Yes | — | No | No |
| Enter delivery OTP | — | — | — | Yes | No |
| Confirm `DELIVERY_FAILED` | — | Yes | — | Requests (w/ reason) | No |
| View live orders, sales & ledgers | — | Yes | — | — | Yes (read-only) |
| Assign & revoke staff roles | — | No | No | No | Yes |

---

## 10. Exception Handling & Edge-Case Resolution (E1–E20)

| # | Scenario | v1.0 Resolution |
|---|---|---|
| **E1** | Counter ignores queued order | Queue age timer + repeat alert + auto-reject to `COUNTER_REJECTED(TIMEOUT)` after SLA |
| **E2** | Two counter devices open same order | Compare-and-set `(status, version)` + short-lived claim lock |
| **E3** | Kitchen slow/silent at `KOT_SENT` or `PREPARING` | Durable SLA timers alert Counter; `KOT_SENT` timeout routes to `KOT_REJECT_REQUESTED` |
| **E4** | Stop order after acceptance (customer calls / KOT emergency) | `CANCELLED_BY_COUNTER` from `KOT_ACCEPTED` / `KOT_PREPARING` / `KOT_PACKED` with reason + audit |
| **E5** | Boy breaks down after assignment | Counter reassigns in `OUT_FOR_DELIVERY`; revokes old boy (`REVOKED`), rotates OTP, resends WA |
| **E6** | Boy holds multiple orders | **Deferred to v2** (cap at 1–2 active orders per boy in v1 UI; each order keeps own OTP) |
| **E7** | Delivery OTP issues (max attempts / expiry / WA fail) | 3–5 attempts → `OTP_LOCKED` → Counter resends rotated OTP or executes audited manual override |
| **E8** | OTP-issue loop (`CONTACT_COUNTER` orphan) | Fixed: `OTP_LOCKED` is non-terminal and loops back to `OTP_ENTRY` |
| **E9** | COD cash amount mismatch | Cash amount is fixed to `cod_expected`; acknowledged Counter cash-handover ledger |
| **E10** | Doorstep UPI stuck or customer switches to cash | `UPI_AWAITING_CONFIRMATION → COD_COLLECTION` on timeout or switch; PG dynamic QR + UTR fallback |
| **E11** | First-time user identification | Checked by `prior_delivered_count >= 1` on phone number; open-order cap limits COD abuse |
| **E12** | PG abandoned / late webhook / double submit | 15-min `PAYMENT_EXPIRED` + `LATE_CAPTURE_REFUND_DUE` + idempotency keys |
| **E13** | Menu/price/boundary changed mid-checkout | Price snapshot frozen at order creation; item availability re-checked before PG/COD placement |
| **E14** | Refund owed is invisible | `refunds` ledger (`refund_due`, unique `provider_refund_id`) tracked for Counter & Admin |
| **E15** | Kitchen cancels after user expects food | Counter-verified rejection/cancel sends WA cancellation notice to user |
| **E16** | No acknowledgement at `ORDER_PLACED` | Immediate on-page "Order Placed" confirmation screen |
| **E17** | Rating channel & `CLOSED` state | **Deferred to v2** (`DELIVERED` is terminal; optional rating stored as attribute) |
| **E18** | Printer failure (KOT or bill) | Printing is a non-blocking outbox job; screen remains source of truth with reprint button |
| **E19** | WhatsApp fallback action path | Fallback alert includes direct link to Counter PWA queue |
| **E20** | Orders after closing hours | Counter/Admin `OPEN/CLOSED` toggle blocks `MENU` checkout |

---

## 11. Mandatory Backend Engineering Invariants

1. **Single Transition Function:** All state changes must pass through `transition(order_id, from_state, to_state, actor, expected_version, idempotency_key, reason)` executing `UPDATE orders SET status = :to, version = version + 1 WHERE id = :id AND status = :from AND version = :v` and asserting `rowcount == 1`.
2. **Append-Only Audit Log:** Every transition writes to `order_events(order_id, actor_id, role, from_state, to_state, reason, device_id, ip, request_id, created_at)` with no `UPDATE`/`DELETE` grants for the app DB role.
3. **Transactional Outbox:** State updates and side effects (WhatsApp sends, KOT/bill print jobs, POS alerts) commit in the **same DB transaction**. Workers process the outbox at-least-once and deduplicate on `(order_id, template, assignment_id)`.
4. **Idempotency Keys:** Required on all client mutations (`place_order`, `accept`, `assign_boy`, `confirm_cod`) and deduplicated on `provider_event_id` for PG webhooks.
5. **Money & Snapshots:** Store all amounts in **integer paise**. Compute totals server-side from `menu_items` at `menu_version` and store an immutable `order_items_snapshot` JSONB/table.
6. **OTP Security:** Store `delivery_otps` per `assignment_id` with salted hash, `attempts`, `max_attempts`, and `expires_at`. Compare in constant time; never log or expose the raw OTP to Counter/Admin.
7. **Unique Active Assignment:** Enforce a partial unique index `CREATE UNIQUE INDEX uniq_active_assignment ON delivery_assignments(order_id) WHERE status = 'ACTIVE'`. Delivery Boy endpoints must authorize `assigned_boy_id == current_user.id`.
8. **Durable Timers:** Queue, kitchen, packed, UPI, and delivery SLA timers execute as idempotent transitions guarded by `expected_state`.

---

## 12. Open Configuration Items (Before Sprint 1)

| # | Item | Default / Target to Confirm | Owner |
|---|---|---|---|
| 1 | Tunable SLA timers | Queue accept (3m), KOT accept (3m), Prep alert (20m), Packed alert (5m), UPI doorstep (3m), Delivery (45m) | Product / Ops |
| 2 | Delivery OTP policy | 6-digit (or 4-digit) hashed, max 3–5 attempts, 60-min expiry | Product |
| 3 | Payment Gateway & Dynamic UPI QR | Razorpay / Cashfree / PhonePe account & webhook secret | Client / WTFearB |
| 4 | WhatsApp BSP & Templates | Approved templates: `out_for_delivery_otp`, `new_order_boy`, `order_rejected_cancelled` | WTFearB |
| 5 | Thermal Printer Hardware | ESC/POS USB/LAN models for KOT & Counter bill printers | Ops |
| 6 | Human `display_code` Format | `location + food` prefix rule (internal DB PK remains UUID) | Product |
