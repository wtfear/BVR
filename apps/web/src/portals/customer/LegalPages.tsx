import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { ChevronLeftIcon } from '../../components/ui/Icons';
import { BrandWordmark, LanguageToggle } from '../../i18n/I18nProvider';

export type LegalPageView =
  | 'about'
  | 'contact'
  | 'privacy-policy'
  | 'terms'
  | 'refund-policy';

export const LEGAL_NAV: ReadonlyArray<{ view: LegalPageView; href: string; label: string }> = [
  { view: 'about', href: '/about', label: 'About Us' },
  { view: 'contact', href: '/contact', label: 'Contact' },
  { view: 'privacy-policy', href: '/privacy-policy', label: 'Privacy Policy' },
  { view: 'terms', href: '/terms', label: 'Terms' },
  { view: 'refund-policy', href: '/refund-policy', label: 'Refund Policy' },
];

const readEnv = (value: string | undefined, fallback: string): string => {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : fallback;
};

const MERCHANT = {
  legalName: readEnv(import.meta.env.VITE_MERCHANT_LEGAL_NAME, 'Bangaru Vakili Family Restaurant'),
  address: readEnv(import.meta.env.VITE_MERCHANT_ADDRESS, 'Nalgonda, Telangana 508001'),
  fssai: readEnv(import.meta.env.VITE_MERCHANT_FSSAI, 'Configured in merchant environment'),
  gstin: readEnv(import.meta.env.VITE_MERCHANT_GSTIN, 'Not Registered / Available on Tax Invoice'),
  phone: readEnv(import.meta.env.VITE_SUPPORT_PHONE, 'Restaurant Support Desk (Nalgonda)'),
  email: readEnv(import.meta.env.VITE_SUPPORT_EMAIL, 'Restaurant Support Email'),
  siteHost: readEnv(import.meta.env.VITE_SITE_HOST, 'this website'),
  grievanceOfficer: readEnv(
    import.meta.env.VITE_GRIEVANCE_OFFICER_NAME,
    'Authorized Signatory — Bangaru Vakili',
  ),
};

interface LegalLinkProps {
  prerendered: boolean;
  href: string;
  className: string;
  current?: boolean;
  children: ReactNode;
}

/** A router link in the SPA; a plain anchor in the static KYC build (no JavaScript there). */
function LegalLink({ prerendered, href, className, current, children }: LegalLinkProps) {
  const ariaCurrent = current ? ('page' as const) : undefined;
  return prerendered ? (
    <a href={href} className={className} aria-current={ariaCurrent}>
      {children}
    </a>
  ) : (
    <Link href={href} className={className} aria-current={ariaCurrent}>
      {children}
    </Link>
  );
}

/**
 * `prerendered`: the static KYC build (scripts/prerender-kyc.mjs, UX:L126). No JavaScript runs there, so links are
 * plain anchors and the language toggle is left out (the KYC pages are English only).
 */
export function LegalPages({ view, prerendered = false }: { view: LegalPageView; prerendered?: boolean }) {
  return (
    <div className="min-h-screen w-full bg-royal-ivory text-dark-espresso flex flex-col">
      <header className="sticky top-0 z-30 border-b border-antique-gold bg-dark-espresso px-4 py-3 text-royal-ivory">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-2">
          <LegalLink prerendered={prerendered} href="/" className="inline-flex items-center gap-2 text-champagne-gold no-underline">
            <ChevronLeftIcon size={20} />
            <span className="font-brand text-lg font-bold tracking-wide"><BrandWordmark /></span>
          </LegalLink>
          {prerendered ? null : <LanguageToggle />}
        </div>
      </header>

      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-6 space-y-5">
        <article className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-6 shadow-[var(--shadow-warm)] space-y-4">
          {view === 'about' ? (
            <>
              <h1 className="m-0 font-brand text-2xl font-bold text-dark-espresso">About Us</h1>
              <p className="m-0 text-sm leading-relaxed text-dark-espresso">
                <strong>{MERCHANT.legalName}</strong> operates our direct online food delivery
                portal (<code>{MERCHANT.siteHost}</code>) directly from our kitchen at{' '}
                <strong>{MERCHANT.address}</strong>. Every order is prepared fresh in-house and
                delivered directly by our own Nalgonda delivery team without third-party aggregator
                markups.
              </p>
              <div className="rounded-lg border border-antique-gold/35 bg-soft-cream p-3.5 text-xs font-semibold text-dark-espresso tabular-nums">
                <strong>Regulatory Registration:</strong> FSSAI License No.{' '}
                <code>{MERCHANT.fssai}</code> | GSTIN: <code>{MERCHANT.gstin}</code>
              </div>
            </>
          ) : null}

          {view === 'contact' ? (
            <>
              <h1 className="m-0 font-brand text-2xl font-bold text-dark-espresso">
                Contact &amp; Grievance Redressal
              </h1>
              <dl className="m-0 space-y-2.5 text-sm">
                <div>
                  <dt className="font-bold">Business Name</dt>
                  <dd className="m-0 text-muted-ink">{MERCHANT.legalName}</dd>
                </div>
                <div>
                  <dt className="font-bold">Kitchen &amp; Registered Address</dt>
                  <dd className="m-0 text-muted-ink">{MERCHANT.address}</dd>
                </div>
                <div>
                  <dt className="font-bold">Order Support Phone</dt>
                  <dd className="m-0 text-muted-ink tabular-nums">
                    {MERCHANT.phone} (During active operating hours, IST)
                  </dd>
                </div>
                <div>
                  <dt className="font-bold">Support Email</dt>
                  <dd className="m-0 text-muted-ink">{MERCHANT.email}</dd>
                </div>
                <div>
                  <dt className="font-bold">DPDP Act 2023 Grievance Officer</dt>
                  <dd className="m-0 text-muted-ink leading-relaxed">
                    {MERCHANT.grievanceOfficer} — Email: <code>{MERCHANT.email}</code> | Phone:{' '}
                    <code>{MERCHANT.phone}</code>. Data privacy and erasure requests are
                    acknowledged within 48 hours and resolved within statutory timelines.
                  </dd>
                </div>
              </dl>
            </>
          ) : null}

          {view === 'privacy-policy' ? (
            <>
              <h1 className="m-0 font-brand text-2xl font-bold text-dark-espresso">
                Privacy Policy (DPDP Act 2023 &amp; Rules 2025)
              </h1>
              <p className="m-0 text-sm leading-relaxed">
                <strong>{MERCHANT.legalName}</strong> (&ldquo;Data Fiduciary&rdquo;) collects only
                the personal data strictly necessary to fulfill your direct food delivery order:
                your name, 10-digit Indian mobile number (<code>+91</code>), delivery
                address/landmark, optional GPS pin, and order history.
              </p>
              <p className="m-0 text-sm leading-relaxed">
                <strong>Purpose &amp; Consent (DPDP Rule 3):</strong> Your data is used exclusively
                to prepare and deliver your order, send transactional WhatsApp order updates and
                Delivery Handover PINs, process digital payments/refunds, and maintain statutory
                tax records. We never sell your personal data or send unsolicited marketing
                messages.
              </p>
              <p className="m-0 text-sm leading-relaxed">
                <strong>Data Processors:</strong> Payments are processed securely by{' '}
                <strong>Cashfree Payments India Pvt. Ltd.</strong> (we never store UPI PINs or card
                details); transactional notifications are sent via{' '}
                <strong>Meta Platforms (WhatsApp Cloud API)</strong>; infrastructure is hosted in
                Mumbai (<code>ap-south-1</code>, AWS) behind Cloudflare.
              </p>
              <p className="m-0 text-sm leading-relaxed">
                <strong>Cookies &amp; Phone Storage:</strong> We use only what an order needs: your
                cart, your order session and your choices. If you accept recommended cookies, the
                delivery details you typed are also kept on your phone until you place the order. We
                use no advertising cookies.
              </p>
              <p className="m-0 text-sm leading-relaxed">
                <strong>Retention &amp; Your Rights (DPDP Rules 6, 8 &amp; 14):</strong> Active
                customer PII is retained for up to 3 years from your last order; redacted
                security/access logs are retained for 1 year per DPDP Rule 6; anonymized tax
                invoice totals are retained for 6 years as mandated by Section 36 of the CGST Act,
                2017. You may withdraw consent or request erasure/anonymization of your personal
                data anytime by contacting our Grievance Officer at <code>{MERCHANT.email}</code>.
              </p>
            </>
          ) : null}

          {view === 'terms' ? (
            <>
              <h1 className="m-0 font-brand text-2xl font-bold text-dark-espresso">
                Terms &amp; Conditions
              </h1>
              <p className="m-0 text-sm leading-relaxed">
                By placing an order on <code>{MERCHANT.siteHost}</code>, you agree to
                these Terms with <strong>{MERCHANT.legalName}</strong> (<code>{MERCHANT.address}</code>
                ):
              </p>
              <ol className="m-0 space-y-2.5 pl-5 text-sm leading-relaxed">
                <li>
                  <strong>Service Area &amp; Hours:</strong> Direct delivery is available
                  exclusively within our active Nalgonda delivery zones during published IST
                  operating shifts. Orders cannot be placed when the store is closed or during
                  emergency closures.
                </li>
                <li className="tabular-nums">
                  <strong>Pricing, MOV &amp; Fees:</strong> Menu prices are listed in Indian Rupees
                  (<code>₹</code>) inclusive of applicable restaurant GST (where registered under
                  regular scheme). The minimum order value (before the delivery fee), the delivery fee and
                  any free delivery offer depend on the delivery area. These amounts and the full price are
                  shown in your cart before you pay. Very large orders cannot be placed online.
                </li>
                <li className="tabular-nums">
                  <strong>Payment Modes:</strong> First-time customers must pay online via
                  UPI/Cashfree (Prepaid-only). Returning customers with at least 1 completed delivery
                  may unlock Cash on Delivery (cash or doorstep Cashfree Dynamic UPI QR). Orders above
                  our cash limit must be paid online, and the number of open COD orders at a time is
                  limited; checkout tells you when a limit applies.
                </li>
                <li>
                  <strong>Handover PIN Condition:</strong> Every delivery requires sharing the
                  4-digit <strong>Delivery Handover PIN</strong> (sent via WhatsApp and shown in
                  your authenticated order tracker) with our rider upon receiving your order.
                </li>
                <li>
                  <strong>Jurisdiction:</strong> All disputes are subject to the exclusive
                  jurisdiction of competent courts in <strong>Nalgonda, Telangana</strong>.
                </li>
              </ol>
            </>
          ) : null}

          {view === 'refund-policy' ? (
            <>
              <h1 className="m-0 font-brand text-2xl font-bold text-dark-espresso">
                Cancellation &amp; Refund Policy
              </h1>
              <ol className="m-0 space-y-3 pl-5 text-sm leading-relaxed">
                <li>
                  <strong>Customer Cancellations:</strong> Once the restaurant counter accepts and
                  dispatches your order to the kitchen — typically within 2–3 minutes of placement
                  — preparation begins immediately and customer-initiated cancellation is no longer
                  available. For urgent pre-acceptance cancellation requests, please call our Counter
                  immediately at <code>{MERCHANT.phone}</code>.
                </li>
                <li>
                  <strong>Automatic Full Refunds (100%):</strong> A full 100% refund is
                  automatically initiated to your original payment method via{' '}
                  <strong>Cashfree Payments</strong> in all of the following cases:
                  <ul className="mt-1.5 space-y-1 pl-5 list-disc">
                    <li>
                      Order rejected by our Counter (<code>COUNTER_REJECTED</code>) or cancelled by
                      Counter due to item unavailability or kitchen emergency (
                      <code>CANCELLED_BY_COUNTER</code>).
                    </li>
                    <li>
                      Payment captured after checkout expiry (10–22 minutes), after switching to
                      COD, or duplicate payment during doorstep QR-to-Cash switchback (
                      <code>LATE_CAPTURED</code> / <code>DOORSTEP_DUPLICATE_QR</code>).
                    </li>
                    <li>
                      In-flight prepaid payment received after store closing hours that remains
                      unaccepted for 90 minutes (<code>EXCEPTION_REVIEW</code> auto-refund).
                    </li>
                    <li>
                      Failed delivery caused by restaurant or rider fault (
                      <code>DELIVERY_FAILED — RESTAURANT_OR_RIDER_FAULT</code>).
                    </li>
                  </ul>
                </li>
                <li>
                  <strong>Customer-Fault Non-Delivery:</strong> If a prepaid delivery fails because
                  the customer provided an incorrect/unreachable address, did not answer repeated
                  calls, or refused delivery at the doorstep (<code>CUSTOMER_FAULT</code>), the
                  order is <strong>not eligible</strong> for an automatic refund (any exception is
                  strictly at restaurant management&apos;s discretion).
                </li>
                <li>
                  <strong>Refund Settlement Timeline:</strong> Standard Cashfree refunds are
                  initiated immediately and reflect in your UPI bank account or card within{' '}
                  <strong>5–7 business days</strong> (tracked with your bank RRN/ARN on your order
                  status page).
                </li>
              </ol>
            </>
          ) : null}
        </article>

        <nav
          aria-label="Legal and compliance pages"
          className="flex flex-wrap items-center justify-center gap-3 border-t border-antique-gold/35 pt-4 text-xs font-semibold"
        >
          {LEGAL_NAV.map((item) => (
            <LegalLink
              prerendered={prerendered}
              key={item.view}
              href={item.href}
              current={item.view === view}
              className={`no-underline ${
                item.view === view
                  ? 'font-bold text-burnt-brown underline'
                  : 'text-muted-ink hover:text-dark-espresso'
              }`}
            >
              {item.label}
            </LegalLink>
          ))}
        </nav>
      </main>
    </div>
  );
}
