import type { KitchenOrder } from '../../api/types';
import { useI18n } from '../../i18n/I18nProvider';
import { KDS_COPY } from './kdsI18n';

export interface KdsCancelOverlayProps {
  cancelledOrders: KitchenOrder[];
  busyId: string | null;
  errorMsg: string | null;
  onAckCancel: (order: KitchenOrder) => void;
}

export function KdsCancelOverlay({
  cancelledOrders,
  busyId,
  errorMsg,
  onAckCancel,
}: KdsCancelOverlayProps) {
  const { locale, pickText } = useI18n();
  const copy = KDS_COPY[locale];

  if (cancelledOrders.length === 0) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="kds-cancel-overlay-title"
      className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-dark-espresso/80 p-5 pt-16"
    >
      <div className="w-full max-w-4xl space-y-5">
        {errorMsg ? (
          <div className="rounded-[10px] border-2 border-champagne-gold bg-dark-espresso px-4 py-3 text-base font-extrabold text-champagne-gold">
            {errorMsg}
          </div>
        ) : null}

        {cancelledOrders.map((order, idx) => {
          const isBusy = busyId === order.id;

          return (
            <article
              key={order.id}
              className="rounded-[14px] border-4 border-dark-espresso bg-non-veg-red p-6 text-crisp-white shadow-[var(--shadow-warm)] space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="inline-flex items-center gap-2 rounded-full bg-dark-espresso px-4 py-1.5 text-sm font-extrabold tracking-wider text-champagne-gold">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M7 18v-6a5 5 0 1 1 10 0v6" />
                    <path d="M5 21h14" />
                    <path d="M12 2v2" />
                    <path d="M4.2 5.2l1.4 1.4" />
                    <path d="M19.8 5.2l-1.4 1.4" />
                  </svg>
                  <span>PINNED CANCEL SIREN · {order.area_tag}</span>
                </span>
                <span className="font-mono text-sm font-extrabold uppercase tracking-wider text-crisp-white tabular-nums">
                  #{idx + 1} OF {cancelledOrders.length} UNACKNOWLEDGED
                </span>
              </div>

              <div className="border-b border-crisp-white/30 pb-4 space-y-1.5">
                <h2
                  id={idx === 0 ? 'kds-cancel-overlay-title' : undefined}
                  className="m-0 text-[28px] font-extrabold leading-9 tracking-tight text-crisp-white"
                >
                  {copy.cancelHeadline}
                </h2>
                <p className="telugu-leading m-0 text-[22px] font-bold text-champagne-gold">
                  {copy.cancelHeadlineTe}
                </p>
              </div>

              <div className="space-y-3">
                <p className="m-0 font-mono text-[26px] font-extrabold text-crisp-white tabular-nums">
                  {order.display_code}
                </p>
                <ul className="m-0 list-none space-y-2 p-0">
                  {order.items.map((item, itemIdx) => (
                    <li
                      key={`${order.id}-c-${itemIdx}`}
                      className="telugu-leading text-[22px] font-bold text-crisp-white tabular-nums"
                    >
                      {item.qty}× {pickText(item.name, item.name_te)}{' '}
                      <span className="rounded bg-dark-espresso/50 px-2 py-0.5 text-sm font-extrabold uppercase text-champagne-gold">
                        [{pickText(item.variant_label, item.variant_label_te)}]
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-[10px] bg-dark-espresso px-4 py-3 text-base font-bold text-champagne-gold">
                {copy.cancelReasonPrefix}
              </div>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => onAckCancel(order)}
                className="telugu-leading inline-flex min-h-[72px] w-full items-center justify-center rounded-[10px] bg-crisp-white px-6 text-[22px] font-extrabold text-non-veg-red transition-transform active:scale-95 hover:bg-champagne-gold hover:text-dark-espresso disabled:opacity-60"
              >
                {isBusy ? copy.ackingBtn : copy.ackCancelBtn}
              </button>
            </article>
          );
        })}
      </div>
    </div>
  );
}
