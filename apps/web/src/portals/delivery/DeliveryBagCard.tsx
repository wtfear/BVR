import type { RiderBag } from '../../api/types';
import { useI18n } from '../../i18n/I18nProvider';
import type { OfflineHandoverRecord } from './db';
import { DELIVERY_COPY, formatDeliveryAddress, formatInr, formatIstTime } from './deliveryI18n';

export interface DeliveryBagCardProps {
  bag: RiderBag;
  queuedRecord?: OfflineHandoverRecord;
  busy: boolean;
  onStartHandover: (bag: RiderBag) => void;
  /** BD-139: "Start delivery" when leaving the restaurant. */
  onStartTrip?: (bag: RiderBag) => void;
  startingTrip?: boolean;
}

export function DeliveryBagCard({
  bag,
  queuedRecord,
  busy,
  onStartHandover,
  onStartTrip,
  startingTrip = false,
}: DeliveryBagCardProps) {
  const { locale } = useI18n();
  const copy = DELIVERY_COPY[locale];

  const isCodCollect = bag.collect_paise > 0;
  const formattedCollect = formatInr(bag.collect_paise);
  const { text: addressText, mapsHref } = formatDeliveryAddress(bag.customer.address);

  const isLocked = bag.status === 'OTP_LOCKED';
  const isFailureRequested = bag.status === 'FAILURE_REQUESTED';
  const isRevoked = bag.status === 'REVOKED';
  const isQueuedPending = queuedRecord?.status === 'PENDING';

  const ctaLabel =
    bag.status === 'AWAITING_COD_SETTLEMENT'
      ? copy.resumeStep1
      : bag.status === 'AWAITING_OTP'
        ? copy.resumeStep2
        : copy.startHandover;

  return (
    <article
      className={`overflow-hidden rounded-[12px] border-[3px] bg-crisp-white text-dark-espresso ${
        isRevoked || isLocked
          ? 'border-non-veg-red'
          : isCodCollect
            ? 'border-rust-brown'
            : 'border-veg-green'
      }`}
    >
      {/* Color-Blind-Safe Payment Signal Banner (Hatched Burnt-Orange vs Solid Green) */}
      {isCodCollect ? (
        <div
          className="border-b-[3px] border-rust-brown p-2"
          style={{
            backgroundImage:
              'repeating-linear-gradient(-45deg, #CA6302 0px, #CA6302 8px, #974900 8px, #974900 16px)',
          }}
        >
          <div className="flex items-center justify-between gap-2 rounded bg-burnt-brown px-3 py-2 text-crisp-white">
            <span className="text-base font-extrabold tracking-tight tabular-nums">
              ₹ {copy.collectCashBanner(formattedCollect)}
            </span>
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="shrink-0"
              aria-hidden="true"
            >
              <rect width="18" height="14" x="3" y="5" rx="2" />
              <path d="M3 10h18" />
              <path d="M7 15h2" />
            </svg>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 border-b-[3px] border-veg-green bg-prepaid-green px-4 py-3 text-crisp-white">
          <span className="text-base font-extrabold tracking-tight">
            ✓ {copy.paidOnlineBanner}
          </span>
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0"
            aria-hidden="true"
          >
            <path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z" />
            <path d="m9 12 2 2 4-4" />
          </svg>
        </div>
      )}

      <div className="space-y-3 p-4">
        {/* Order Code + Area Tag */}
        <header className="flex items-center justify-between gap-2">
          <h2 className="m-0 font-mono text-[20px] font-extrabold text-dark-espresso tabular-nums">
            {bag.display_code}
          </h2>
          <span className="shrink-0 rounded bg-champagne-gold px-2.5 py-1 text-xs font-extrabold uppercase tracking-wide text-dark-espresso">
            {bag.area_tag}
          </span>
        </header>

        {/* Customer Name & Address */}
        <div className="flex items-start gap-2.5 text-[15px] font-semibold leading-snug text-dark-espresso">
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="mt-0.5 shrink-0"
            aria-hidden="true"
          >
            <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
            <circle cx="12" cy="10" r="3" />
          </svg>
          <p className="m-0">
            <span className="font-bold">{bag.customer.name}</span> · {addressText}
          </p>
        </div>

        {/* BD-145 (owner): the customer's note is no longer on the bill, so the rider reads it here (dark on white, AAA) */}
        {bag.customer.note ? (
          <p className="m-0 rounded-lg border-2 border-dark-espresso bg-crisp-white px-3 py-2 text-base text-dark-espresso">
            <span className="font-bold">Customer note: </span>
            <span>{bag.customer.note}</span>
          </p>
        ) : null}

        {/* Utility Buttons (>= 56px touch targets) */}
        <div className="grid grid-cols-2 gap-2.5">
          <a
            href={`tel:${bag.customer.phone_e164}`}
            className="inline-flex min-h-[56px] items-center justify-center gap-2 rounded-lg border-2 border-dark-espresso bg-crisp-white px-3 text-sm font-bold text-dark-espresso no-underline hover:bg-soft-cream"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="shrink-0"
              aria-hidden="true"
            >
              <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
            </svg>
            <span>{copy.callCustomer}</span>
          </a>

          <a
            href={mapsHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[56px] items-center justify-center gap-2 rounded-lg border-2 border-dark-espresso bg-crisp-white px-3 text-sm font-bold text-dark-espresso no-underline hover:bg-soft-cream"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="shrink-0"
              aria-hidden="true"
            >
              <polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21" />
              <line x1="9" x2="9" y1="3" y2="18" />
              <line x1="15" x2="15" y1="6" y2="21" />
            </svg>
            <span>{copy.openMaps}</span>
          </a>
        </div>

        {/* Status / Offline Queued / Primary Action CTA */}
        {isQueuedPending ? (
          <div className="rounded-lg border border-antique-gold bg-warm-ivory px-3 py-3 text-xs font-bold text-dark-espresso tabular-nums">
            {copy.queuedWaiting} (PIN: {queuedRecord.otp})
          </div>
        ) : isLocked ? (
          <div className="rounded-lg border-2 border-non-veg-red bg-danger-soft px-3 py-3 text-sm font-bold text-dark-espresso">
            {copy.otpLockedBadge}
          </div>
        ) : isFailureRequested ? (
          <div className="rounded-lg border border-rust-brown bg-cod-fill px-3 py-3 text-sm font-bold text-dark-espresso">
            {copy.failurePending}
          </div>
        ) : isRevoked ? (
          <div className="rounded-lg border-2 border-non-veg-red bg-danger-soft px-3 py-3 text-sm font-bold text-dark-espresso">
            {copy.revokedHeader}
          </div>
        ) : (
          <>
          {bag.status === 'ASSIGNED' && bag.started_at === null && onStartTrip ? (
            <button
              type="button"
              disabled={busy || startingTrip}
              onClick={() => onStartTrip(bag)}
              className="mb-2 inline-flex min-h-[56px] w-full items-center justify-center rounded-lg border-[3px] border-dark-espresso bg-crisp-white px-4 py-3 text-base font-bold text-dark-espresso hover:bg-soft-cream disabled:opacity-50"
            >
              {copy.startTripBtn}
            </button>
          ) : bag.status === 'ASSIGNED' && bag.started_at !== null ? (
            <p className="mb-2 text-sm font-bold text-dark-espresso">✓ {copy.startedAt} {formatIstTime(bag.started_at)}</p>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => onStartHandover(bag)}
            className="inline-flex min-h-[56px] w-full items-center justify-center rounded-lg bg-burnt-brown px-4 py-3 text-base font-bold text-royal-ivory hover:bg-dark-espresso disabled:opacity-50"
          >
            {busy ? 'Opening…' : ctaLabel}
          </button>
          </>
        )}
      </div>
    </article>
  );
}
