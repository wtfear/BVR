# Companion-doc extract (NON-NORMATIVE launch-ops notes)

> **Status:** non-normative. Extracted in Slice 0.3 (decision BD-R02) from the two pre-canonical
> companion docs immediately before `tools/normalize-docs.ps1` archived them per `05_DEVEX §3`
> (DX:L26–49). Only console/dashboard *procedure* steps were kept. Anything that touches product
> behaviour (refund flow, order states, endpoints, template names, timelines) is **dropped**,
> because the companion docs contradict the canonical v2.1.0 suite there.
> On any conflict, `docs/canonical/*`, `docs/07_LAUNCH_OPS_LEGAL_SOPS.md` and `docs/DECISIONS.md` win.
> Source line refs are to the files as they stood at commit `3753e28` (before the move).

## A. Meta / WhatsApp Cloud API console steps (from `whatsapp_api.md`)

1. **Business portfolio** (WA:L28–44) — business.facebook.com → *Create a business portfolio*,
   legal name exactly as on GST/PAN, a monitored business email. The **owner** (not a developer or
   agency) must own the portfolio.
2. **App + WABA** (WA:L47–62) — developers.facebook.com/apps → *Create App* → use case
   "Connect with customers through WhatsApp" → link the portfolio → WhatsApp → *API Setup* →
   create/link the WABA. Record the **WABA ID**. Ignore the 24-hour temporary token.
3. **Business verification** (WA:L66–100) — Business Settings → *Security Center* →
   *Start Verification*. One primary document (GST certificate, business PAN, Udyam, or Shop &
   Establishment licence) + one address proof. The #1 rejection cause is a legal-name/address
   spelling mismatch across documents. Typically 2–7 business days (WA source; unverified).
4. **Phone number + display name** (WA:L104–154) — the API number must **not** be active on the
   consumer or Business app; landlines work (SMS/voice code). The business-verification number may
   differ from the API number. Display name must clearly relate to the legal name: ≥3 characters,
   no emojis, no "Official"/"Verified", not a bare location, no promotional wording. A `DECLINED`
   `name_status` blocks outbound messages even though API calls return success.
5. **Billing** (WA:L158–172) — Business Settings → *Billing* → add a payment method (prepaid UPI
   top-up or postpaid card). Insufficient-funds / eligibility failures surface asynchronously as
   webhook error **131042** (see N-09 in `docs/DECISIONS.md`: 131042 is a payment-*eligibility*
   error, so a top-up alone may not clear it).
6. **Permanent token** (WA:L179–196) — Business Settings → *Users → System users* → add an
   **Admin** system user → assign *Full Control* of the App and the WABA → *Generate token*,
   expiry **Never**, scopes `whatsapp_business_messaging` + `whatsapp_business_management`.
   Meta shows the token once: store it straight into the secrets manager (never in chat/git).

Dropped as non-normative/conflicting: the generic `/api/webhook` path (canonical path is in
`04_API_CONTRACTS.md`), the "Order Accepted + OTP" template wording (canonical template names are in
C1:L572–577 / LAUNCH:L46–57), and all `[reference:N]` placeholders.

## B. Cashfree merchant-dashboard steps (from `payment_integration_cashfree_gateway_architecture.md`)

1. **Sandbox keys** (CF:L189–191) — merchant.cashfree.com sign-up with the restaurant's official
   email/mobile → *Developers → API Keys* → Test App ID + Test Secret (engineering uses these only
   via the secrets catalog in `05_DEVEX §4`; dev defaults to `CASHFREE_ADAPTER=mock`).
2. **Business profile + penny drop** (CF:L192–194) — onboarding wizard: entity type, category
   *Food & Beverage / Restaurant*, live menu URL; current-account number + IFSC (₹1 penny-drop
   name check).
3. **KYC upload** (CF:L195–197) — name must match character-for-character across PAN, bank
   account and business licence before *Submit for Verification*.
4. **Website compliance before KYC** (CF:L179–185) — the submitted URL must show priced menu items
   (₹), Contact, Privacy, Terms, and Refund & Cancellation pages. Canonical copy for those pages is
   in `07_LAUNCH_OPS_LEGAL_SOPS.md`; the static-host timing issue is tracked as N-17.
5. **Go-live toggles** (CF:L200–206) — switch dashboard Test → Live; put production client
   id/secret into production secrets only; register the live webhook URL under
   *Developers → Webhooks* (canonical path per `04_API_CONTRACTS.md`); under
   *Payment Gateway → Settings → Payment Methods* disable International cards, Amex, Diners, EMI and
   Pay Later; check the *Instant Settlements* limit.

Dropped as non-normative/conflicting: "refunds done outside the app" (canonical: automatic refunds
via `refund_ledger`, C1 SM6), the `POST /api/orders` flow and state names, the fixed launch/KYC
dates (superseded by BD-11), and the 1–2 day review estimate (LAUNCH uses 3–5 business days).
