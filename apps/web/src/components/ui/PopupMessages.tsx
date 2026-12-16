// Pop-up messages at the top of the screen, so they never cover a button at the bottom (pay, accept). The region is
// always in the page: a screen reader only announces text added to a region it already knows.
import { AlertTriangleIcon, BellIcon, CheckIcon, CloseIcon } from './Icons';
import { closePopup, useNotices, type NoticeScope, type NoticeTone } from './notify';

const LOOK: Record<NoticeTone, { box: string; Icon: typeof BellIcon }> = {
  info: { box: 'border-antique-gold text-burnt-brown', Icon: BellIcon },
  success: { box: 'border-veg-green text-prepaid-green', Icon: CheckIcon },
  warn: { box: 'border-cod-orange text-rust-brown', Icon: AlertTriangleIcon },
  danger: { box: 'border-non-veg-red text-non-veg-red', Icon: AlertTriangleIcon },
};

export function PopupMessages({ scope, label = 'Messages', closeLabel = 'Close message' }: { scope: NoticeScope; label?: string; closeLabel?: string }) {
  const { popups } = useNotices(scope);
  return (
    <section
      aria-label={label}
      aria-live="polite"
      className="pointer-events-none fixed inset-x-3 top-16 z-[60] mx-auto flex max-w-[420px] flex-col gap-2 sm:left-auto sm:right-4 sm:mx-0 sm:w-[380px] print:hidden"
    >
      {popups.map((n) => {
        const { box, Icon } = LOOK[n.tone];
        return (
          <div
            key={`${n.id}-${n.at}`}
            className={`popup-in pointer-events-auto flex items-start gap-3 rounded-[12px] border-2 bg-crisp-white p-3 shadow-2xl ${box}`}
          >
            <Icon size={20} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1 text-dark-espresso">
              <p className="m-0 text-sm font-bold">{n.title}</p>
              {n.body ? <p className="m-0 mt-0.5 text-[13px] text-muted-ink">{n.body}</p> : null}
            </div>
            <button
              type="button"
              aria-label={closeLabel}
              onClick={() => closePopup(scope, n)}
              className="-m-1.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-dark-espresso hover:bg-soft-cream"
            >
              <CloseIcon size={18} />
            </button>
          </div>
        );
      })}
    </section>
  );
}
