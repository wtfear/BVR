# Payment Gateway Integration & Cashfree Architecture Reference

**Project:** Nagaraju Restaurant Direct-Delivery System (WTFearB)  
**Location:** Near Shivaji Statue, Nalgonda, Telangana  
**Document Type:** Payment Architecture, Gateway Selection & Onboarding Guide  
**Status:** Finalized for Client Confirmation & Development  
**Target Production Date:** 18 December 2026  

---

## 1. Executive Summary & Decision Rationale

To eliminate the 20%+ aggregator commissions charged by Zomato and Swiggy while keeping online payment deductions within the client's **2% comfort ceiling**, we evaluated four payment architectures for prepaid online orders:
1. Razorpay *(Rejected per client instruction)*
2. **Cashfree Payment Gateway *(Selected Primary Solution)***
3. Paytm Payment Gateway
4. Direct Dynamic Merchant QR API *(Paytm / PhonePe Business)*

*(Note: Cash on Delivery [COD] orders—whether paid in cash or via the restaurant's physical UPI QR carried by the delivery boy—bypass the payment gateway completely and incur **₹0 gateway fees**.)*

### Why Cashfree Was Chosen Over Paytm PG & Direct Merchant QR

1. **Instant 24×7 Bank Settlement Out of the Box:** Cashfree is the only option that auto-activates **Instant Settlement (up to ₹50,000/day)** immediately after KYC—supporting both **15-minute scheduled auto-sweeps** and **on-demand IMPS pushes within seconds**, 24×7 including Sundays and bank holidays. Paytm gates real-time/transaction-wise settlement behind custom commercial plan approvals.
2. **Lowest Effective Cost (Well Below the 2% Limit):** Under Cashfree's introductory offer (0% platform fee on the first ₹20,00,000 of domestic sales through March 31, 2027), even with 24×7 Instant Settlement turned on, the total effective deduction is only **0.705% including GST** (`₹0.71` on a ₹100 order). Even after the promo ends, the standard 1.95% base fee is lower than Paytm's 1.99%.
3. **Full Payment Method Coverage:** Unlike Direct Merchant QR APIs (which support UPI only), Cashfree supports **all UPI apps** (PhonePe, GPay, Paytm, BHIM, Amazon Pay, bank UPI apps) **plus Debit Cards, Credit Cards, Netbanking, and Wallets** in a single checkout.
4. **Fastest KYC & Cleanest Developer Integration:** Sandbox API keys are available immediately without approval; live KYC completes in **1–2 working days** (critical before the client becomes unreachable on the night of **14 Dec**); and its REST APIs + webhooks require zero custom checksum libraries (unlike Paytm's `paytmchecksum` requirement).
5. **1-Click Dashboard Refunds (Standard & Instant UPI):** Counter staff can execute full or partial refunds outside the app in seconds without building backend refund APIs in v1, with an optional **Instant UPI Refund** toggle if a customer demands immediate return.

---

## 2. Master Side-by-Side Comparison

| Evaluation Criteria | Cashfree Payment Gateway *(Selected)* | Paytm Payment Gateway | Dynamic Merchant QR API *(Paytm / PhonePe Business)* |
| :--- | :--- | :--- | :--- |
| **Supported Payment Methods** | All UPI apps, Domestic Debit & Credit Cards, Netbanking, Wallets | All UPI apps, Domestic Debit & Credit Cards, Netbanking, Wallets | **UPI Only** *(PhonePe, GPay, Paytm, BHIM, bank UPI apps)* |
| **Setup & Annual Fee (AMC)** | **₹0** setup / **₹0** AMC | **₹0** setup / **₹0** AMC | **₹0** setup / **₹0** AMC |
| **Standard Platform Fee** | **1.95% + 18% GST** *(2.301% total)*; **0% platform fee** promo on first ₹20L domestic GMV through Mar 31, 2027 *(0.351% GST applies)* | **1.99% + 18% GST** *(2.348% total)* standard domestic slab across UPI, cards, netbanking & wallets | **0% MDR** on standard bank-account P2M UPI *(up to 0.40% + GST on certain PA rails > ₹2,000)* |
| **RuPay Credit Card on UPI** | **2.15% + 18% GST** *(2.537% total)* | **~2.00% + 18% GST** *(above ₹2,000)* | Blocked or subject to merchant category MDR |
| **Default Bank Settlement** | **T+1 working day** (credited by 8:00 PM IST next business day, **Free**) | **T+1 working day** (auto-swept once daily after 12 AM–12 AM reconciliation, **Free**) | **T+1 working day** (next-morning sweep, **Free**) |
| **Instant Bank Credit Options** | **24×7 Instant Settlement:**<br>1. **On-Demand IMPS** (within seconds)<br>2. **Scheduled Instant** (auto-sweeps every **15 mins**, 24×7) | **24×7 On-Demand ("Settle Now")** via dashboard/app OR **Real-Time / Transaction-Wise Settlement** (requires custom plan approval) | **"Settle Now" / Same-Day** on eligible Paytm Business accounts; T+1 only on standard PhonePe Business |
| **Instant Credit Fee** | **Starts at 0.30% + 18% GST** *(0.354% total)* — auto-enabled up to **₹50,000/day** post-KYC | **Custom per merchant commercial plan** (not flat self-serve) | Free or small withdrawal fee depending on merchant account plan |
| **Instant Credit Included in Standard ~2% Fee?** | **No.** Charged separately when instant credit is used | **No.** Charged separately when instant credit is used | **No** |
| **Standard Refund Processing** | **₹0 extra fee** *(5–7 working days; original capture fee + GST retained)* | **₹0 extra fee** *(5–7 working days; original capture fee + GST retained)* | **₹0** via merchant app *(5–7 working days)* |
| **Instant Refund to Customer** | **Yes (UPI Instant Refunds)** — credits customer in seconds for a small per-refund fee + GST | Not self-serve standard | Not available |
| **Codebase Integration Effort** | **Very Easy** — Standard REST API (`x-client-id` / `x-client-secret`), Drop-in JS SDK, instant sandbox keys | **Moderate** — REST APIs + mandatory `paytmchecksum` signing, `txnToken` JS Checkout | **Moderate–High** — Requires merchant POS/Store ID onboarding and custom QR rendering + polling |
| **KYC Activation Timeline** | **1–2 working days** (digital OCR + CKYC) | **2–4 working days** (strict current account & document checks) | **3–5 working days** (API whitelisting required) |

---

## 3. Money Credit & Bank Settlement Options (Cashfree)

### Fundamental Banking Rule (RBI Regulation)
Under Reserve Bank of India (RBI) Payment Aggregator guidelines, **no payment gateway moves money directly from a customer's savings account into a merchant's bank account via a peer-to-peer transfer**. Every transaction follows a two-step settlement path:
1. **Capture:** Customer payment lands in Cashfree's RBI-regulated nodal/escrow account, and Cashfree immediately fires an `ORDER_PAID` webhook to our backend.
2. **Settlement:** Cashfree deducts applicable fees + GST and transfers ("settles") the net amount into Nagaraju Restaurant's linked Current Bank Account via NEFT/IMPS.

### All 3 Cashfree Bank Credit Options

| Settlement Mode | How It Works | Credit Frequency & Speed | Cost | Best Use Case |
| :--- | :--- | :--- | :--- | :--- |
| **1. Standard Settlement (Default)** | Cashfree combines all paid orders for the day and deposits them automatically into the bank account on the next bank working day. | **T+1 working day** (by 8:00 PM IST; excludes Sundays & bank holidays) | **₹0 (Free)** | Regular weekdays when the restaurant does not need same-day bank cash. |
| **2. Scheduled Instant Settlement (15-Min Auto-Sweep)** | Cashfree bundles all settled orders from the preceding 15 minutes and pushes the net balance automatically into the bank account around the clock. | **Every 15 minutes, 24×7** (including Sundays & bank holidays) | **0.30% + 18% GST** *(0.354% effective)* | When the client wants fully automated near-real-time bank deposits without touching any dashboard. |
| **3. On-Demand IMPS Settlement ("Settle Now")** | Keep Standard T+1 (Free) as default, and whenever Nagaraju wants immediate cash in his bank, he taps **"Settle Now"** in the Cashfree app/dashboard to push the accumulated unsettled balance via IMPS. | **Within seconds / minutes, 24×7** (including Sundays & bank holidays) | **0.30% + 18% GST** *(0.354% effective)* on the settled amount | **Recommended cost-saving setup:** Pay ₹0 settlement fee on normal days, and use IMPS "Settle Now" on busy weekends or before supplier payouts. |

* **Auto-Approved Limit:** Every KYC-verified Cashfree merchant account automatically receives an Instant Settlement limit of **₹50,000/day** out of the box (which can be increased upon request as order volume grows).
* **Important Rule:** Instant Settlement does **not** credit one-by-one per individual order; it sweeps the accumulated net balance in 15-minute batches (Scheduled) or in one lump sum on demand (IMPS).

---

## 4. Worked Pricing Examples on a ₹100 Order

*Note: In India, **18% GST applies only to Cashfree's platform/settlement fee**, never to the customer's ₹100 food bill.*

| Scenario | Gross Order | Gateway Fee | 18% GST on Fee | Instant Settlement Fee + GST | Total Deducted | Net Credited to Bank | Effective Rate |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Cashfree UPI/Card (During ₹20L Promo) + T+1 Next-Day Credit** | ₹100.00 | ₹0.00 *(0% promo)* | ₹0.35 *(18% on 1.95% base)* | ₹0.00 *(Free T+1)* | **₹0.35** | **₹99.65** | **0.351%** |
| **2. Cashfree UPI/Card (During ₹20L Promo) + Instant Credit (15-Min or IMPS)** | ₹100.00 | ₹0.00 *(0% promo)* | ₹0.35 *(0.351%)* | ₹0.35 *(0.30% + 18% GST = 0.354%)* | **₹0.71** | **₹99.29** | **0.705%** |
| **3. Cashfree UPI/Card (Post-Promo Standard 1.95%) + T+1 Next-Day Credit** | ₹100.00 | ₹1.95 *(1.95%)* | ₹0.35 *(0.351%)* | ₹0.00 *(Free T+1)* | **₹2.30** | **₹97.70** | **2.301%** |
| **4. Cashfree UPI/Card (Post-Promo Standard 1.95%) + Instant Credit (15-Min or IMPS)** | ₹100.00 | ₹1.95 *(1.95%)* | ₹0.35 *(0.351%)* | ₹0.35 *(0.354%)* | **₹2.66** | **₹97.34** | **2.655%** |
| **5. Cashfree RuPay Credit Card on UPI (Post-Promo) + T+1 Next-Day Credit** | ₹100.00 | ₹2.15 *(2.15%)* | ₹0.39 *(0.387%)* | ₹0.00 *(Free T+1)* | **₹2.54** | **₹97.46** | **2.537%** |
| **6. Paytm PG Standard Slab (1.99%) + T+1 Next-Day Credit** | ₹100.00 | ₹1.99 *(1.99%)* | ₹0.36 *(0.358%)* | ₹0.00 *(Free T+1)* | **₹2.35** | **₹97.65** | **2.348%** |
| **7. COD Order (Cash or Delivery Boy's Physical Restaurant QR)** | ₹100.00 | ₹0.00 | ₹0.00 | ₹0.00 | **₹0.00** | **₹100.00** | **0.00%** |

* **GST Input Tax Credit (ITC) Note:** If Nagaraju Restaurant provides its GSTIN on Cashfree, the **18% GST** deducted on fees (`₹0.35` to `₹0.70` per ₹100 order) is claimable as Input Tax Credit during monthly GST filing, lowering the post-promo base cost to **1.95%** (T+1) or **2.25%** (Instant).

---

## 5. Refunds: Standard vs. Instant & How Counter Staff Refund

Per **Locked Decision #3** in our state machine, **refunds are handled outside our application by Counter staff** using the Cashfree Merchant Dashboard or Cashfree Mobile App.

### Standard Refund vs. Instant UPI Refund

| Refund Option | Speed to Customer's Account | Cashfree Fee | When Counter Should Use It |
| :--- | :--- | :--- | :--- |
| **Standard Refund (Default)** | **5–7 working days** to original payment source (UPI/bank/card) | **₹0 extra fee** *(original payment capture fee + GST is retained by Cashfree)* | Default option whenever Counter (`COUNTER_REJECTED`) or Kitchen (`KOT_REJECTED`) rejects a prepaid order. |
| **Instant Refund (UPI)** | **Within seconds** to customer's UPI bank account | **Small per-refund fee + 18% GST** *(displayed on screen before clicking confirm)* | Optional fallback if a customer calls the restaurant demanding immediate credit. |

### Step-by-Step: How Counter Staff Issue a Refund
1. Open the **Cashfree Merchant Mobile App** or web dashboard (`merchant.cashfree.com`).
2. Navigate to **Payment Gateway $\rightarrow$ Transactions $\rightarrow$ Payments**.
3. Search by the restaurant **Order ID** (`NLG-...`) or the customer's mobile number.
4. Click **Refund**, enter the full order amount (or a partial amount if only one item was unavailable), optionally toggle **Instant Refund** if needed, and confirm.
5. **What happens if Instant Settlement already sent the money to Nagaraju's bank?** If ₹100 was already deposited into Nagaraju's bank 15 minutes earlier and the counter later refunds the order, Cashfree automatically deducts ₹100 from the next incoming orders' settlement pool (or from the merchant's Cashfree refund balance).

---

## 6. Failure Scenarios & Edge-Case Handling

| Failure / Edge Case | What Happens in Real Life | How Cashfree & Our Backend State Machine Handle It |
| :--- | :--- | :--- |
| **1. Bank / UPI Decline (`PAYMENT_FAILED`)** | Customer enters wrong UPI PIN, has insufficient funds, or their bank server rejects the debit. | Cashfree sends `PAYMENT_FAILED_WEBHOOK` $\rightarrow$ order moves from `PAYMENT_PENDING` to `PAYMENT_FAILED`. Customer can tap **Retry** (`PAYMENT_PENDING`) or switch to **COD**. |
| **2. Retry Duplicate Order ID Error** | Cashfree rejects creating a new payment session if you reuse the exact same `gateway_order_id`. | Keep our internal Order ID (`NLG-261218-001`) separate from Cashfree's `order_id`. On every retry, generate a unique attempt ID (`NLG-261218-001-ATT2`) linked to the same internal order. |
| **3. Customer Abandons UPI App (`USER_DROPPED`)** | Customer opens PhonePe/GPay and hits "Back" or closes the app without paying. | Cashfree fires `PAYMENT_USER_DROPPED_WEBHOOK` $\rightarrow$ order remains unpaid (never reaches Counter POS) so the customer can retry or select COD. |
| **4. "Ghost Payment" (Browser Closed Early)** | Customer completes payment inside GPay/PhonePe, money leaves their bank, but mobile data drops before Chrome reloads our menu page. | Cashfree fires `PAYMENT_SUCCESS_WEBHOOK` directly to our backend server over HTTPS regardless of the customer's browser $\rightarrow$ our backend verifies the signature and transitions the order to `ORDER_PLACED`. |
| **5. Delayed NPCI / Bank Confirmation** | NPCI holds a UPI payment in `PENDING` for 1–3 minutes before confirming success. | Our webhook listener catches the delayed `PAYMENT_SUCCESS_WEBHOOK` and places the order; additionally, our frontend displays a **"Check Payment Status"** button that calls `GET /pg/orders/{order_id}` so no paid order is ever lost. |
| **6. Duplicate / Late Payment After Timeout** | Customer pays twice or completes a payment after the checkout session has expired. | Cashfree automatically triggers an auto-refund to the customer and sends `AUTO_REFUND_STATUS_WEBHOOK` to our server. |
| **7. Customer Bank Chargeback / Dispute** | Customer claims to their bank that they never received the food after paying online. | Because our state machine enforces **WhatsApp OTP verification at delivery** and logs timestamps, we store the verified OTP timestamp and order history in our database to submit as proof of delivery and win the dispute. |

---

## 7. What Cashfree Provides & How Each Component Is Used

| Deliverable from Cashfree | Technical Artifact | How We Use It in Nagaraju Restaurant's System |
| :--- | :--- | :--- |
| **API Credentials** | `Client ID` (`x-client-id`) & `Client Secret` (`x-client-secret`) | Stored securely in our backend `.env` configuration to authenticate all server-to-Cashfree REST API calls. Sandbox keys are available immediately; Live keys unlock after KYC. |
| **Create Order API** | `POST https://api.cashfree.com/pg/orders` (returns `payment_session_id`) | Called by our backend when the user selects **Prepaid**. Locks the exact order total (`order_amount`) and currency (`INR`) on the server so no user can tamper with prices in the browser. |
| **Drop-in JS Checkout SDK** | `https://sdk.cashfree.com/js/v3/cashfree.js` (`cashfree.checkout()`) | Embedded in our QR web menu. On mobile phones, it launches the native **UPI Intent** sheet (PhonePe, GPay, Paytm, BHIM); on desktops, it displays a dynamic single-use QR code. |
| **Server-to-Server Webhooks** | `PAYMENT_SUCCESS_WEBHOOK` / `PAYMENT_FAILED_WEBHOOK` | Cashfree posts signed JSON payloads to our backend endpoint (`POST /api/webhooks/cashfree`). Our server verifies the `x-webhook-signature` (`HMAC-SHA256`) and transitions the order to `PAYMENT_SUCCESS` $\rightarrow$ `ORDER_PLACED`. |
| **Order Status Verification API** | `GET https://api.cashfree.com/pg/orders/{order_id}` | Used as a backup polling/verification endpoint if a customer taps "Verify Payment" while waiting for a delayed webhook. |
| **Merchant Dashboard & App** | `merchant.cashfree.com` & Cashfree Mobile App | Used by Nagaraju & Counter staff to trigger 1-click refunds, initiate On-Demand IMPS settlements, and download daily UTR-to-Order reconciliation reports. |

---

## 8. End-to-End Prepaid Checkout Workflow

```mermaid
sequenceDiagram
    autonumber
    actor Customer
    participant WebMenu as User Web Menu (PWA)
    participant Backend as WTFearB Backend (State Machine)
    participant Cashfree as Cashfree PG (Nodal & NPCI)
    participant Counter as Counter POS + WhatsApp

    Customer->>WebMenu: Selects items, validates Nalgonda address, taps "Pay Online"
    WebMenu->>Backend: POST /api/orders (items, address, mode=PREPAID)
    Backend->>Backend: Create Order (State: PAYMENT_PENDING)
    Backend->>Cashfree: POST /pg/orders (order_id, amount, customer_phone)
    Cashfree-->>Backend: Returns payment_session_id
    Backend-->>WebMenu: Returns payment_session_id
    WebMenu->>Cashfree: Launches cashfree.checkout() (UPI Intent / QR)
    Customer->>Cashfree: Selects GPay/PhonePe/Paytm & enters UPI PIN
    Cashfree-->>Backend: Webhook: PAYMENT_SUCCESS_WEBHOOK (HMAC-SHA256 signed)
    Backend->>Backend: Verify signature -> PAYMENT_SUCCESS -> ORDER_PLACED
    Backend->>Counter: Alert Counter POS (WhatsApp fallback) + Send "Order Placed" WA to Customer
    Cashfree-->>WebMenu: Redirects browser to Order Confirmation screen
    Note over Cashfree,Counter: Net amount settles to Nagaraju's Current Bank Account (T+1 Free, 15-min Auto, or IMPS Settle Now)
```

---

## 9. Complete Cashfree Application Process, Documents & Website Requirements

### Critical Timeline Constraint
Bangaru Vakili Nagaraju is **unavailable from the night of 14 December to the morning of 16 December**, and production launch is **18 December 2026**. All KYC documents must be collected and submitted **on or before 11–12 December** so live API keys are active before 14 December.

### A. Mandatory Documents Checklist (Collect from Client)

| Document | Requirement & Validation Rule |
| :--- | :--- |
| **1. Proprietor PAN Card** | Clear scan/photo of **Bangaru Vakili Nagaraju's** individual PAN card (required for a Sole Proprietorship). |
| **2. Proprietor Identity & Address Proof** | Front and back scan of **Aadhaar Card** (linked to his active mobile number for DigiLocker/OTP verification), Passport, or Voter ID. |
| **3. Business Registration Proof (Any One)** | **FSSAI Food License**, **Telangana Shop & Establishment Certificate**, **Udyam MSME Registration**, or **GST Certificate** registered in the name of *Nagaraju Restaurant*. |
| **4. Business Operating Address Proof** | Electricity bill, broadband bill, or commercial rent agreement showing the **Near Shivaji Statue, Nalgonda** address (if not already printed on the FSSAI/GST certificate). |
| **5. Current Bank Account Proof** | Cancelled cheque or latest bank statement bearing the **exact business/proprietor name, account number, and IFSC code**. *(Must be a Current/Business account matching the legal entity name).* |
| **6. GST Non-Enrollment Declaration** | Required *only* if the restaurant does not have a GSTIN (Cashfree provides a 1-page declaration template to sign and stamp). |

### B. Mandatory Website Compliance Changes (Before Submitting KYC)
Cashfree's compliance team manually visits the live URL submitted during KYC. Applications are rejected if the URL shows a blank page or lacks policy links. Before clicking **Submit KYC**, deploy a live menu page (e.g., `order.nagarajurestaurant.in`) containing:
1. **Visible Menu Items with INR (`₹`) Prices** (even a starter menu of 10–15 core dishes is sufficient for KYC review).
2. **Contact Us Page / Section:** Legal name (*Nagaraju Restaurant*), full physical address (*Near Shivaji Statue, Nalgonda, Telangana*), active phone number, and support email.
3. **Privacy Policy Page:** Explaining that customer names, phone numbers, and Nalgonda delivery addresses are collected solely for order fulfillment and WhatsApp order status updates.
4. **Terms & Conditions Page:** Governing direct online orders, pricing, and Nalgonda local delivery coverage.
5. **Refund & Cancellation Policy Page:** Explicitly stating that customers cannot cancel once an order is placed/accepted, and any order rejected by the counter or kitchen is refunded to the original payment method within **5–7 working days**.

### C. Exact Step-by-Step Application & Go-Live Flow

1. **Step 1 — Account Signup & Instant Sandbox Keys (10 Minutes):**
   * Sign up on `merchant.cashfree.com` using Nagaraju Restaurant's official email and mobile number.
   * Immediately navigate to **Developers $\rightarrow$ API Keys** and copy the **Test App ID** and **Test Secret Key** so engineering can integrate and test the checkout flow right away.
2. **Step 2 — Business Profile & Penny-Drop Bank Verification (15 Minutes):**
   * In the onboarding wizard, choose **Sole Proprietorship**, select **Food & Beverage / Restaurant**, and paste the live menu URL.
   * Enter the restaurant's Current Bank Account number and IFSC. Cashfree deposits ₹1 via penny-drop to verify the account holder's name automatically.
3. **Step 3 — Upload KYC Documents & Submit (15 Minutes):**
   * Upload Proprietor PAN, Aadhaar (front & back), FSSAI/Shop License/GST, and Cancelled Cheque.
   * Double-check that the proprietor's name matches character-for-character across PAN, bank account, and business license, then click **Submit for Verification**.
4. **Step 4 — Cashfree Compliance Review (1–2 Working Days):**
   * Cashfree verifies KYC records and checks the live website URL and 4 policy pages. Respond immediately to any clarification query in the dashboard.
5. **Step 5 — Production Switch & Checkout Optimization (10 Minutes):**
   * Once KYC is approved, toggle the dashboard from **Test** to **Live**.
   * Copy the **Production Client ID** and **Production Client Secret** into our production `.env` variables.
   * Register our live webhook endpoint (`https://<api-domain>/api/webhooks/cashfree`) under **Developers $\rightarrow$ Webhooks**.
   * Go to **Payment Gateway $\rightarrow$ Settings $\rightarrow$ Payment Methods** and **disable International Cards, Amex, Diners, EMI, and Pay Later** so local customers only see UPI, domestic Visa/Mastercard/RuPay cards, and Netbanking.
   * Open **Settlements $\rightarrow$ Instant Settlements** to verify the ₹50,000/day Instant Settlement limit is active (for 15-minute auto-sweeps or On-Demand IMPS "Settle Now").

---

## 10. Consolidated Q&A Reference (Decisions Locked During Review)

* **Q1: Does the ~2% gateway commission apply to every order or only orders above ₹2,000?**  
  **A:** It applies to **every online order regardless of value** (not just above ₹2,000). During Cashfree's ₹20,00,000 introductory period, the platform fee is 0% and only **0.351% GST** is deducted (`₹0.35` on ₹100); afterward, **1.95% + 18% GST (2.301%)** applies to every prepaid order. COD orders incur ₹0.
* **Q2: Is Instant Bank Credit included in the standard ~2% gateway fee?**  
  **A:** **No.** Standard T+1 next-day settlement is free. Instant Settlement (whether 15-minute scheduled auto-sweeps or On-Demand IMPS) is an optional add-on costing **0.30% + 18% GST (0.354%)** on the settled amount.
* **Q3: Does Instant Settlement credit the bank after every single payment or in 15-minute cycles?**  
  **A:** It does not credit individually per payment. **Scheduled Instant Settlement** sweeps accumulated funds automatically **every 15 minutes (24×7)**, while **On-Demand IMPS Settlement ("Settle Now")** pushes the entire unsettled balance to the bank **within seconds** whenever requested.
* **Q4: How do refunds work, and is Instant Refund free?**  
  **A:** **Standard Refunds (5–7 working days)** cost **₹0 extra** and are triggered by Counter staff in the Cashfree dashboard/app. **Instant UPI Refunds** credit the customer within seconds for a **small per-refund fee + GST**. In both cases, Cashfree does not return the original payment capture fee + GST.
* **Q5: Why not use open-source payment gateway repositories instead?**  
  **A:** Under RBI rules, only licensed Payment Aggregators can clear INR funds into an Indian bank account. Open-source repositories either sit on top of licensed gateways (like Hyperswitch) or only generate static QR images without webhook payment confirmation.