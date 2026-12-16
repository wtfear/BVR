// The bell in the Admin and Counter header: how many are new, and the last 50 on this device (BD-132).
import { useState } from 'react';
import { Link } from 'wouter';
import { DialogPanel } from '../ui/Dialog';
import { BellIcon, CloseIcon } from '../ui/Icons';
import { clearNotices, markAllRead, useNotices, type NoticeScope, type NoticeTone } from '../ui/notify';

const DOT: Record<NoticeTone, string> = { info: 'bg-royal-bronze', success: 'bg-veg-green', warn: 'bg-cod-orange', danger: 'bg-non-veg-red' };
const when = (at: number) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(at);

export function NotificationBell({ scope }: { scope: NoticeScope }) {
  const { history } = useNotices(scope);
  const [open, setOpen] = useState(false);
  const fresh = history.filter((n) => !n.read).length;
  const close = () => {
    markAllRead(scope);
    setOpen(false);
  };
  return (
    <>
      <button
        type="button"
        aria-label={fresh > 0 ? `Notifications, ${fresh} new` : 'Notifications'}
        onClick={() => setOpen(true)}
        className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-champagne-gold hover:bg-white/10"
      >
        <BellIcon size={22} />
        {fresh > 0 ? (
          <span aria-hidden="true" className="absolute top-0.5 right-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-non-veg-red px-1 text-xs font-bold text-crisp-white tabular-nums">
            {fresh}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="fixed inset-0 z-50">
          <div aria-hidden="true" onClick={close} className="absolute inset-0 bg-dark-espresso/60" />
          <DialogPanel
            label="Notifications"
            onClose={close}
            className="absolute inset-x-3 top-3 flex max-h-[85vh] flex-col rounded-[12px] border border-antique-gold bg-crisp-white text-dark-espresso shadow-2xl sm:left-auto sm:right-4 sm:w-[400px]"
          >
            <div className="flex items-center justify-between gap-2 border-b border-antique-gold/30 py-1 pr-1 pl-4">
              <h2 className="font-brand text-lg font-bold">Notifications</h2>
              <button type="button" aria-label="Close" onClick={close} className="inline-flex h-11 w-11 items-center justify-center rounded-lg hover:bg-soft-cream">
                <CloseIcon size={20} />
              </button>
            </div>
            {history.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-muted-ink">Nothing yet. New orders and problems show here.</p>
            ) : (
              <>
                <ul className="list-none divide-y divide-antique-gold/25 overflow-y-auto p-0">
                  {history.map((n) => (
                    <li key={n.id} className={`flex gap-3 px-4 py-3 ${n.read ? '' : 'bg-soft-cream'}`}>
                      <span aria-hidden="true" className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${DOT[n.tone]}`} />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold">{n.title}</p>
                        {n.body ? <p className="mt-0.5 text-[13px] break-words text-muted-ink">{n.body}</p> : null}
                        <p className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-ink tabular-nums">
                          {when(n.at)}
                          {n.href ? (
                            <Link href={n.href} onClick={close} className="inline-flex min-h-9 items-center text-[13px] font-bold text-burnt-brown">
                              Open
                            </Link>
                          ) : null}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() => clearNotices(scope)}
                  className="min-h-11 border-t border-antique-gold/30 text-sm font-bold text-burnt-brown hover:bg-soft-cream"
                >
                  Clear all
                </button>
              </>
            )}
          </DialogPanel>
        </div>
      ) : null}
    </>
  );
}
