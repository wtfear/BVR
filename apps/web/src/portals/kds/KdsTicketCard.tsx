import type { DietType, KitchenOrder } from '../../api/types';
import { FssaiIcon } from '../../components/ui/FssaiIcon';
import { useI18n } from '../../i18n/I18nProvider';
import { elapsedSecondsSince, formatMmSs, KDS_COPY } from './kdsI18n';

export interface KdsTicketCardProps {
  order: KitchenOrder;
  nowMs: number;
  busy: boolean;
  packCountdownSec: number | null;
  onAccept: (order: KitchenOrder) => void;
  onStartCooking: (order: KitchenOrder) => void;
  onRequestReject: (order: KitchenOrder) => void;
  onStartPackCountdown: (order: KitchenOrder) => void;
  onUndoPack: (orderId: string) => void;
  onConfirmPackNow: (order: KitchenOrder) => void;
  onFlagEmergency: (order: KitchenOrder) => void;
}

function normalizeDietType(raw: string | null): DietType | null {
  if (raw === 'VEG' || raw === 'NON_VEG' || raw === 'EGG') return raw;
  return null;
}

export function KdsTicketCard({
  order,
  nowMs,
  busy,
  packCountdownSec,
  onAccept,
  onStartCooking,
  onRequestReject,
  onStartPackCountdown,
  onUndoPack,
  onConfirmPackNow,
  onFlagEmergency,
}: KdsTicketCardProps) {
  const { locale, pickText } = useI18n();
  const copy = KDS_COPY[locale];

  const elapsedSec = elapsedSecondsSince(order.created_at, nowMs);
  const timerStr = formatMmSs(elapsedSec);
  const isPackingPending = packCountdownSec !== null;

  const isSent = order.status === 'KOT_SENT';
  const isAccepted = order.status === 'KOT_ACCEPTED';
  const isPreparing = order.status === 'KOT_PREPARING';
  const isPacked = order.status === 'KOT_PACKED';
  const isRejectRequested = order.status === 'KOT_REJECT_REQUESTED';

  const statusBadge = isSent
    ? copy.statusNew
    : isAccepted
      ? copy.statusAccepted
      : isPreparing
        ? copy.statusPreparing
        : isPacked
          ? copy.statusPacked
          : isRejectRequested
            ? copy.statusRejectReq
            : order.status;

  const topBorderClass = isPackingPending || isPacked
    ? 'border-[3px] border-veg-green'
    : order.kot_emergency_flagged
      ? 'border-[3px] border-non-veg-red'
      : isSent || isRejectRequested
        ? 'border border-antique-gold/40 border-t-[4px] border-t-cod-orange'
        : 'border border-antique-gold/40 border-t-[4px] border-t-burnt-brown';

  const badgeClass = isPackingPending || isPacked
    ? 'bg-prepaid-soft text-prepaid-green border border-veg-green/40'
    : order.kot_emergency_flagged
      ? 'bg-non-veg-red text-crisp-white'
      : isSent || isRejectRequested
        ? 'bg-cod-fill text-burnt-brown border border-cod-orange'
        : 'bg-[#FFEDE3] text-burnt-brown border border-burnt-brown/40';

  const timerToneClass =
    elapsedSec >= 900
      ? 'bg-danger-soft text-non-veg-red'
      : isSent
        ? 'bg-cod-fill text-burnt-brown'
        : 'bg-[#FFEDE3] text-burnt-brown';

  return (
    <article
      className={`flex h-full flex-col justify-between gap-4 rounded-[12px] bg-crisp-white p-5 ${topBorderClass}`}
    >
      <div className="flex flex-col gap-4">
        {/* Status & Emergency Flags */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            role="status"
            className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-extrabold tracking-wide ${badgeClass}`}
          >
            {statusBadge}
          </span>
          <span className="rounded bg-champagne-gold px-2.5 py-1 text-xs font-extrabold uppercase text-dark-espresso">
            {order.area_tag}
          </span>
        </div>

        {order.kot_emergency_flagged ? (
          <div className="rounded-lg border border-non-veg-red bg-danger-soft px-3 py-2 text-xs font-extrabold text-non-veg-red">
            ⚠ {copy.emergencyBadge}
          </div>
        ) : null}

        {/* Order Code + Cook Timer (tabular-nums) */}
        <header className="flex items-center justify-between gap-3 border-b border-antique-gold/30 pb-3.5">
          <h2 className="m-0 font-mono text-[26px] font-extrabold leading-8 tracking-tight text-dark-espresso tabular-nums">
            {order.display_code}
          </h2>
          <div
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 ${timerToneClass}`}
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
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15 14" />
            </svg>
            <span className="font-mono text-[22px] font-extrabold leading-7 tabular-nums">
              {timerStr}
            </span>
          </div>
        </header>

        {/* Zero-PII Bilingual Dish Items (>= 22px bold, NO prices) */}
        <ul className="m-0 list-none space-y-3 p-0">
          {order.items.map((item, idx) => {
            const diet = normalizeDietType(item.diet_type);
            const itemName = pickText(item.name, item.name_te);
            const variantName = pickText(item.variant_label, item.variant_label_te);

            return (
              <li
                key={`${order.id}-item-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-antique-gold/20 pb-2.5 last:border-b-0 last:pb-0"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  {diet ? <FssaiIcon dietType={diet} size={20} className="mt-1.5" /> : null}
                  <span className="telugu-leading text-[22px] font-bold leading-snug text-dark-espresso tabular-nums">
                    {item.qty}× {itemName}
                  </span>
                </div>
                <span className="shrink-0 rounded-full bg-champagne-gold px-3 py-1 text-xs font-extrabold uppercase tracking-wide text-dark-espresso">
                  [{variantName}]
                </span>
                {/* BD-143: this dish's own note, already screened by the server like the order note */}
                {item.note ? <p className="m-0 w-full rounded-md bg-[#F7F0DE] px-3 py-1.5 text-[20px] font-bold text-rust-brown">{item.note}</p> : null}
              </li>
            );
          })}
        </ul>

        {/* Cooking Note OR Zero-PII Withheld Badge */}
        {order.note_withheld ? (
          <div className="rounded-lg border border-antique-gold/40 bg-warm-ivory px-3.5 py-2.5 text-sm font-semibold text-muted-ink">
            {copy.noteWithheldLabel}
          </div>
        ) : order.special_instructions ? (
          <div className="flex items-start gap-2.5 rounded-lg border border-antique-gold/40 bg-[#F7F0DE] p-3.5">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="mt-0.5 shrink-0 text-burnt-brown"
              aria-hidden="true"
            >
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
            </svg>
            <div className="min-w-0">
              <span className="block text-xs font-extrabold uppercase tracking-wider text-burnt-brown">
                {copy.cookingNoteLabel}
              </span>
              <p className="mt-0.5 mb-0 text-base font-bold leading-snug text-dark-espresso">
                {order.special_instructions}
              </p>
            </div>
          </div>
        ) : null}
      </div>

      {/* Bottom Greasy-Hand Touch Actions (>= 64px height, 16px gap-4 spacing) */}
      <div className="border-t border-antique-gold/30 pt-4">
        {isSent ? (
          <div className="grid grid-cols-2 gap-4">
            <button
              type="button"
              disabled={busy}
              onClick={() => onAccept(order)}
              className="inline-flex min-h-[64px] items-center justify-center rounded-[10px] bg-veg-green px-4 text-lg font-extrabold text-crisp-white transition-transform active:scale-95 hover:bg-prepaid-green disabled:opacity-50"
            >
              {busy ? '…' : copy.acceptBtn}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onRequestReject(order)}
              className="inline-flex min-h-[64px] items-center justify-center rounded-[10px] bg-cod-orange px-4 text-lg font-extrabold text-crisp-white transition-transform active:scale-95 hover:bg-rust-brown disabled:opacity-50"
            >
              {copy.requestRejectBtn}
            </button>
          </div>
        ) : isAccepted ? (
          <div className="grid grid-cols-2 gap-4">
            <button
              type="button"
              disabled={busy}
              onClick={() => onStartCooking(order)}
              className="inline-flex min-h-[64px] items-center justify-center rounded-[10px] bg-burnt-brown px-4 text-lg font-extrabold text-crisp-white transition-transform active:scale-95 hover:bg-dark-espresso disabled:opacity-50"
            >
              {busy ? '…' : copy.startCookingBtn}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onRequestReject(order)}
              className="inline-flex min-h-[64px] items-center justify-center rounded-[10px] bg-cod-orange px-4 text-lg font-extrabold text-crisp-white transition-transform active:scale-95 hover:bg-rust-brown disabled:opacity-50"
            >
              {copy.requestRejectBtn}
            </button>
          </div>
        ) : isPreparing ? (
          isPackingPending ? (
            <div className="flex flex-col gap-4">
              <div
                role="progressbar"
                aria-valuenow={packCountdownSec}
                aria-valuemin={0}
                aria-valuemax={5}
                aria-label="Packing safety countdown"
                className="relative flex min-h-[64px] w-full items-center justify-between overflow-hidden rounded-[10px] bg-veg-green px-5 text-crisp-white"
              >
                <div
                  className="absolute inset-y-0 left-0 bg-dark-espresso/25 transition-all duration-500"
                  style={{ width: `${Math.min(100, Math.max(0, (packCountdownSec / 5) * 100))}%` }}
                  aria-hidden="true"
                />
                <span className="relative z-10 text-lg font-extrabold tracking-wide tabular-nums">
                  {copy.packingIn(packCountdownSec)}
                </span>
                <span className="relative z-10 text-sm font-extrabold tabular-nums">
                  {packCountdownSec} / 5s
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <button
                  type="button"
                  onClick={() => onUndoPack(order.id)}
                  className="inline-flex min-h-[64px] items-center justify-center rounded-[10px] bg-dark-espresso px-4 text-lg font-extrabold text-crisp-white transition-transform active:scale-95 hover:bg-burnt-brown"
                >
                  {copy.undoBtn}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onConfirmPackNow(order)}
                  className="inline-flex min-h-[64px] items-center justify-center rounded-[10px] bg-veg-green px-4 text-lg font-extrabold text-crisp-white transition-transform active:scale-95 hover:bg-prepaid-green disabled:opacity-50"
                >
                  {busy ? '…' : copy.confirmNowBtn}
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4">
              <button
                type="button"
                disabled={busy}
                onClick={() => onStartPackCountdown(order)}
                className="inline-flex min-h-[64px] items-center justify-center rounded-[10px] bg-veg-green px-4 text-lg font-extrabold text-crisp-white transition-transform active:scale-95 hover:bg-prepaid-green disabled:opacity-50"
              >
                {copy.markPackedBtn}
              </button>
              <button
                type="button"
                disabled={busy || order.kot_emergency_flagged}
                onClick={() => onFlagEmergency(order)}
                className="inline-flex min-h-[64px] items-center justify-center rounded-[10px] border-2 border-cod-orange bg-crisp-white px-4 text-lg font-extrabold text-burnt-brown transition-transform active:scale-95 hover:bg-cod-fill disabled:opacity-50"
              >
                {order.kot_emergency_flagged ? copy.emergencyFlaggedBtn : copy.flagEmergencyBtn}
              </button>
            </div>
          )
        ) : isPacked ? (
          <div className="flex min-h-[64px] items-center justify-center rounded-[10px] bg-prepaid-soft px-4 text-center text-base font-extrabold text-prepaid-green">
            ✓ {copy.packedDoneLabel}
          </div>
        ) : (
          <div className="flex min-h-[64px] items-center justify-center rounded-[10px] bg-cod-fill px-4 text-center text-base font-extrabold text-rust-brown">
            {statusBadge}
          </div>
        )}
      </div>
    </article>
  );
}
