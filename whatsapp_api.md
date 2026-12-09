# WhatsApp Business API Setup Guide — Complete Step-by-Step Reference

**Purpose:** A single, end-to-end guide for obtaining Meta's WhatsApp Business API (Cloud API). This document covers what to prepare, where to go, what to fill, and how to avoid the common mistakes that cause verification delays or rejections.

**Target Audience:** Developers, product managers, and business owners who are new to the Meta ecosystem.

**Last Updated:** December 2026

> ⚠️ **The most important thing to know first:** There is no single "API key" to buy. The WhatsApp Business API is an account-based system. You will create a **Meta Business Portfolio**, connect a **WhatsApp Business Account (WABA)**, and generate a **permanent access token** that your server uses to send messages.

---

## 🗺️ The Setup Map (Your Six Phases)

| Phase | What You Are Doing | Estimated Time | Who Should Do It |
|---|---|---|---|
| **1. Foundation** | Create your Meta Business Portfolio | 10 minutes | Business Owner |
| **2. Developer Connection** | Create a Meta App and connect a WABA | 15 minutes | Developer |
| **3. Business Verification** | Prove your legal entity exists (the longest wait) | 2–7 business days | Business/Ops |
| **4. Phone Number** | Register the dedicated API number and Display Name | 10 minutes | Ops |
| **5. Billing** | Add a payment method for message costs | 5 minutes | Finance |
| **6. Technical Build** | Generate permanent token, create templates, build webhook | 1–2 days (dev effort) | Developer |

**Critical Path:** Start **Phase 3 (Business Verification)** as early as possible. It is the longest step and blocks your ability to scale messaging limits.

---

## Phase 1: Create Your Meta Business Portfolio (The Foundation)

This portfolio is the container for everything: your WhatsApp number, your message templates, your billing, and your verification. It is the hardest asset to migrate later.

### What You Need
- A Facebook account (for login).
- Your **legal business name exactly as it appears on your GST or PAN documents**.
- A company email address you actively monitor (e.g., `admin@yourdomain.com`, not a personal Gmail).

### Step-by-Step
1.  Go to **[business.facebook.com](https://business.facebook.com)** .
2.  Click **"Create a business portfolio"**.
3.  Enter your business name (match legal documents exactly) and your business email.
4.  Check your inbox and click the verification link Meta sends.

> **Key Rule:** The **business owner or a named partner** should create this portfolio. Never let a developer or an external agency own it.

---

## Phase 2: Connect to the Developer Platform (Create the App & WABA)

You will create a "Meta App" that acts as the bridge between your server and Meta's systems. You will also link a **WhatsApp Business Account (WABA)** to it.

### Step-by-Step
1.  Go to **[developers.facebook.com/apps/](https://developers.facebook.com/apps/)** .
2.  Click **"Create App"**.
3.  Select the use case **"Connect with customers through WhatsApp"** and click **Next**.
4.  Link the Business Portfolio you created in Phase 1.
5.  Click **"Create app"**.
6.  On the app dashboard, find the WhatsApp section and click **"Start using the API"** (or **"Set up"**).
7.  In the **API Setup** panel, you will be prompted to create or link a **WhatsApp Business Account (WABA)** .
    - If you do not have one, follow the prompts to create it (you will set a Display Name, Category, and Timezone here).
    - **Save the WhatsApp Business Account ID (WABA ID)** shown in this panel. You will need it later.

> **Ignore the Temporary Token:** You will see a 24-hour access token on this screen. It is for testing only. **Do not use it in production.** You will generate a permanent token in Phase 6.

---

## Phase 3: Business Verification (The Critical, Longest Step)

Meta verifies your **legal entity**, not your brand name. The legal name, address, and spelling on your documents must match your Business Portfolio information exactly.

### Where to Go
- Go to **[business.facebook.com/settings](https://business.facebook.com/settings)** .
- In the left menu, click **Security Center**.
- Click **"Start Verification"** next to your business.

### Documents Required for India (Accepted List)

Provide **one primary document** and **one address proof**. All documents must be official, valid, and not expired.

| Document Type | Accepted Examples (India) | Notes |
|---|---|---|
| **Primary Business Document** | GST Registration Certificate | **Most commonly accepted.** |
| | Business PAN Card | |
| | Certificate of Incorporation (for Pvt Ltd/LLP) | |
| | Udyam / MSME Registration | |
| | Shop and Establishment License | |
| **Address Proof** | Utility bill (electricity, water, gas) | The legal business name must appear on the bill. |
| | Business bank statement | |
| | Business license | |

**Sources:** Accepted document lists are reported by multiple providers for India[reference:0][reference:1].

### ⚠️ How to Avoid Rejection (The #1 Cause of Failure)

The most common rejection reason is a **name mismatch** across documents and the Business Portfolio. For example:
- GST certificate says **"Pvt. Ltd."** but PAN says **"Private Limited"**.
- Address abbreviation differs (e.g., "Rd." vs "Road").

**Check all documents before submitting.** The legal name, address, and spelling must be **identical** everywhere[reference:2][reference:3].

**Timeline:** Typically **2–7 business days**. Business verification is **not** the green "verified badge" (blue tick); it is a prerequisite for scaling your messaging limits[reference:4].

---

## Phase 4: Register Your Phone Number & Display Name

This is where you register the actual phone number that will send and receive WhatsApp messages. The most direct path is through the **App Dashboard**.

### ⚠️ Critical Rule About the Phone Number
- The number **cannot** be currently active on the consumer WhatsApp app or the WhatsApp Business App.
- If you want to use an existing WhatsApp number, you must **delete the WhatsApp account from that number first** (back up chats first; they do not transfer)[reference:5].
- A **landline works**. Verification is via SMS or voice call.
- A **new number** is often safer for the first month while you test the API[reference:6].

### ✅ Your Separate Question: Different Business Registration Number vs. API Number

**You can confidently use different numbers.**

| Number | Purpose | Requirement |
|---|---|---|
| **Business Registration Number** | Used during Meta Business Verification to prove your legal entity exists. | Must be a number your business owns and can receive a code on. |
| **API Phone Number** | The dedicated line that will send and receive WhatsApp messages. | Must **not** be active on the WhatsApp app. |

Meta's partner documentation explicitly confirms: **"The phone number used to make the Business Verification doesn’t have to be the same as your WhatsApp Business phone number, but it must be a phone number that you own."**

There is **no extra cost** and **no verification penalty** for using different numbers. The verification checks your legal documents, not whether the phone numbers match.

### Step-by-Step: Where to Go and What to Fill

1.  Go to **[developers.facebook.com/apps/](https://developers.facebook.com/apps/)** and select your WhatsApp app.
2.  In the left menu, expand **WhatsApp** and click **API Setup**.
3.  In the **"From"** field (or a section labeled **"Step 1: Select phone numbers"**), click the dropdown and select **"Add phone number"** .
4.  A setup wizard opens. Fill in:
    - **Display Name:** The name customers see. See rules below.
    - **Phone Number:** Your dedicated API number.
5.  Follow the prompts to verify ownership of the number via SMS or voice call.
6.  Submit your display name for review.

### Display Name Rules (Strict — Meta Checks This)

Your display name must **clearly relate to your legal business name**. If rejected, your `name_status` becomes `DECLINED`, and **Meta's backend will block outbound messages** even if your API calls succeed technically.

| ✅ Must Include | ❌ Must NOT Include |
|---|---|
| Clear relation to legal business name | Emojis or special symbols |
| At least 3 characters | The words "Official" or "Verified" |
| Consistent with your website/branding | A generic term or location alone (e.g., "Nalgonda" by itself) |
| Grammatically correct capitalization | Promotional wording |

**Examples (from Meta documentation):**
- ✅ **"Fresh Produce Cold Pressed Juices"**
- ✅ **"Fresh Produce Mexico"** (country qualifier allowed)
- ✅ **"Fruit Snacks by Fresh Produce"** (if the relationship between the brand and company is not obvious)

**Sources:** Display name guidelines are documented by Meta and multiple help centers[reference:8][reference:9].

---

## Phase 5: Payment Setup (Billing for Messages)

You do not "buy" the API. You fund a messaging account to pay for template messages.

### Where to Go
1.  In **Meta Business Settings**, find the **Billing** section.
2.  Add a payment method.

### Prepaid vs. Postpaid (India)
- **Prepaid (Recommended for New Accounts):** Top up your account using **UPI**. This is flexible and easy to start.
- **Postpaid:** Save a card and receive regular bills.

### ⚠️ Critical Integration Risk
If your prepaid balance is insufficient, your send request may return `"message_status": "accepted"`, but the message will be **rejected later**. You **must** handle this rejection via your webhook (error code `131042`) to know a message actually failed due to funds.

---

## Phase 6: Technical Build & Go-Live (The Actual Integration)

This phase is where your backend team does the real work. "Verification" here means your **webhook endpoint** is verified, not your business.

### 6A. Generate Your Permanent Access Token (The "API Key")

The 24-hour token from Phase 2 is useless for production. You need a **System User token** that never expires.

#### Step-by-Step
1.  Go to **[business.facebook.com/settings](https://business.facebook.com/settings)** .
2.  In the left menu, click **Users → System users**.
3.  Click **"Add"** and create a new **Admin System User**. This is a service account for your backend[reference:10].
4.  **Assign Assets:** Grant this system user **Full Control** over:
    - Your Meta App.
    - Your WhatsApp Business Account (WABA)[reference:11].
5.  Click **"Generate token"** .
6.  Select your App, set the expiration to **Never**, and select these permissions:
    - `whatsapp_business_messaging`
    - `whatsapp_business_management`[reference:12][reference:13].
7.  **Copy and store the token immediately** in your backend's secure secrets manager. Meta shows it **only once**.

**Sources:** System User token generation is documented by Meta and multiple integration guides[reference:14][reference:15].

### 6B. Create and Submit Message Templates

Every business-initiated message (order updates, OTPs) **must** use a pre-approved template. Free-form text is not allowed.

#### Where to Go
- **WhatsApp Manager → Message Templates** (accessible via your app dashboard or **business.facebook.com**).

#### Template Categories for Your System
- **Utility:** For order updates (Order Placed, Accepted, Out for Delivery, Delivered).
- **Authentication:** For OTPs. **Only Authentication templates can be used to send a one-time passcode**[reference:16].

#### Formatting Rules
- Use positional variables like `{{1}}`, `{{2}}`.
- **Do not** put URLs in the body text. Use **URL buttons** instead.
- Provide sample values for all variables when submitting.

**Approval:** Typically takes minutes to 24–48 hours. The template must be in **APPROVED** status before you can send it[reference:17].

### 6C. Build and Verify Your Webhook Endpoint

Your backend must expose a **public HTTPS endpoint** with a valid TLS/SSL certificate (self-signed certificates are **not** supported) to receive events[reference:18].

#### What Your Webhook Must Handle

| Request Type | Purpose | What Your Server Must Do |
|---|---|---|
| **GET** (Verification) | Meta verifies your endpoint when you configure it. | Check that `hub.mode=subscribe` and the `hub.verify_token` matches your stored value. If it matches, respond with **HTTP 200** and the **`hub.challenge` value** as plain text[reference:19]. |
| **POST** (Events) | Meta sends inbound messages and status updates (sent, delivered, read, **failed**). | Parse the JSON payload. For **failed** statuses, extract the `errors` array to identify the failure code (e.g., `131042` for insufficient funds)[reference:20]. |

#### Where to Configure the Webhook
- In your App Dashboard, go to **WhatsApp → Configuration**.
- Set the **Callback URL** to your HTTPS endpoint (e.g., `https://your-domain.com/api/webhook`).
- Set the **Verify token** to a secret string you invent and store on your server[reference:21].

### 6D. Handle the 24-Hour Customer Service Window

This is the single most important operational rule.

- A user must message you first to open a **24-hour window** in which you can reply with **free-form messages** (no template).
- Once the window closes, you **must** use an approved template.
- Every user reply resets the clock.

**Integration Implication:** Your webhook logic must treat every **inbound message** as a window-opening trigger. For business-initiated messages (your order updates), always use templates.

---

## 📊 Complete Setup Checklist

| ✓ | Phase | Action | Key Detail |
|---|---|---|---|
| ☐ | 1 | Create Meta Business Portfolio | Business owner must own it; use legal name exactly. |
| ☐ | 2 | Create Meta App + WABA | Save WABA ID; ignore the 24h temporary token. |
| ☐ | 3 | Submit Business Verification | GST + PAN + address proof; names must match **exactly**. |
| ☐ | 4 | Register Phone + Display Name | Number must be **off** WhatsApp app; display name must relate to legal name. |
| ☐ | 5 | Set Up Prepaid (UPI) or Postpaid | Handle insufficient-funds webhook (`131042`). |
| ☐ | 6A | Generate System User Token | Permissions: `whatsapp_business_messaging`, `whatsapp_business_management`; expiry **Never**. |
| ☐ | 6B | Create Utility/Auth Templates | Use `{{variables}}`; no URLs in body; wait for **APPROVED** status. |
| ☐ | 6C | Build Webhook Endpoint | HTTPS, valid TLS; handle GET verification + POST events (including `failed` statuses). |
| ☐ | 6D | Implement 24-Hour Window Logic | Inbound message opens window; outbound outside window requires template. |
| ☐ | — | Test End-to-End | Send template to test cohort; monitor webhook for failures. |

---

## ⚠️ Critical Risks for Your Delivery Order System

1.  **OTP Delivery Failure is Silent Without Webhooks.** If a user does not receive an OTP, you will not know unless your webhook processes `messages` status updates and flags `failed` statuses. Your **Edge Case E7** depends on this.
2.  **Prepaid Balance Rejections Look Like Success.** A `200` send response can still be a funded rejection. You **must** handle the `131042` error via webhook, or your acceptance queue will alert the counter for orders whose user messages were never delivered.
3.  **Display Name Rejection Blocks Outbound Messaging.** Meta's backend will block messages if the display name is not approved, even if your API calls succeed technically.
4.  **Template Rejection Delays Your Entire Flow.** If your "Order Accepted + OTP" template is rejected for using promotional language or formatting errors, the counter cannot trigger the OTP. Submit templates early.

---

## 🔗 Quick Links Reference

| Resource | URL |
|---|---|
| Create Business Portfolio | `https://business.facebook.com` |
| Meta for Developers (Create App) | `https://developers.facebook.com/apps/` |
| Meta Business Settings (Verification, System Users, Billing) | `https://business.facebook.com/settings` |
| App Dashboard (API Setup, Webhook Configuration) | `https://developers.facebook.com/apps/` → Select App |
| WhatsApp Manager (Message Templates) | Accessible via App Dashboard or Business Settings |

---

## 📝 Summary: Your Immediate Priorities

1.  **Start Phase 3 (Business Verification) today.** It is the longest wait and blocks your ability to scale.
2.  **Register your dedicated API number and Display Name** (Phase 4). Ensure the number is free from the WhatsApp app.
3.  **Have your backend team build the webhook endpoint** (Phase 6C) and **generate the System User token** (Phase 6A) in parallel.
4.  **Draft and submit your Utility/Auth templates** (Phase 6B) as soon as the WABA exists.

This guide resolves the open items in your state machine document, particularly **Open Item #5** (WhatsApp Business verification and template approval ownership). Assign ownership of Phase 3 and Phase 6B to a specific role with a hard deadline before the messaging module build begins.