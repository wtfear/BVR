import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import { apiClient } from '../../api/client';
import type { CustomerOrderSummary, CustomerOrdersResponse } from '../../api/types';
import { ReceiptIcon } from '../../components/ui/Icons';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useI18n } from '../../i18n/I18nProvider';
import { readDeviceOrders } from './deviceOrders';
import { formatApiError, formatInr } from './format';
import { STAGE_WORDS } from './stageWords';

function paidWords(mode: CustomerOrderSummary['payment_mode'], locale: 'en' | 'te'): string {
  if (mode === 'COD') return locale === 'te' ? 'డెలివరీ సమయంలో చెల్లింపు' : 'Pay on delivery';
  return locale === 'te' ? 'ఆన్‌లైన్ చెల్లింపు' : 'Paid online';
}

export interface MyOrdersDrawerProps {
  open: boolean;
  /** Has proven the phone number (ngr_cust_sess): the whole history. Otherwise: the orders this phone has seen. */
  signedIn: boolean;
  onClose: () => void;
}

/** A device order has no payment mode: it is not kept on the phone. */
type ListedOrder = Omit<CustomerOrderSummary, 'payment_mode'> & { payment_mode?: CustomerOrderSummary['payment_mode'] };

function formatShortIst(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function MyOrdersDrawer({ open, signedIn, onClose }: MyOrdersDrawerProps) {
  const { locale } = useI18n();
  const [, setLocation] = useLocation();
  const [items, setItems] = useState<ListedOrder[]>([]);
  const deviceItems = useMemo<ListedOrder[]>(
    () =>
      open && !signedIn
        ? readDeviceOrders().map((o) => ({
            order_id: o.order_id,
            display_code: o.display_code,
            created_at: o.placed_at,
            public_stage: o.stage,
            total_paise: o.total_paise,
          }))
        : [],
    [open, signedIn],
  );
  const shown = signedIn ? items : deviceItems;
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(signedIn);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadOrders = useCallback(
    async (cursor?: string) => {
      const isMore = Boolean(cursor);
      if (isMore) setLoadingMore(true);
      else setLoading(true);
      setErrorMsg(null);
      try {
        const q = cursor
          ? `/customer/orders?limit=20&cursor=${encodeURIComponent(cursor)}`
          : '/customer/orders?limit=20';
        const res = await apiClient.get<CustomerOrdersResponse>(q, { staffAuth: false });
        setItems((prev) => (isMore ? [...prev, ...res.items] : res.items));
        setNextCursor(res.next_cursor);
      } catch (err) {
        setErrorMsg(formatApiError(err, locale).message);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [locale],
  );

  useEffect(() => {
    if (!open) return;
    if (signedIn) void loadOrders();
  }, [open, signedIn, loadOrders]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        onClick={onClose}
        aria-hidden="true"
        className="absolute inset-0 bg-dark-espresso/45"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="my-orders-title"
        className="relative z-10 flex h-full w-full max-w-[420px] flex-col border-l border-antique-gold bg-royal-ivory text-dark-espresso shadow-[var(--shadow-warm)]"
      >
        <div className="flex items-center justify-between border-b border-antique-gold bg-dark-espresso px-4 py-3 text-royal-ivory">
          <div className="flex items-center gap-2">
            <ReceiptIcon size={18} className="text-champagne-gold" />
            <h2 id="my-orders-title" className="m-0 font-brand text-lg font-bold text-champagne-gold">
              {locale === 'te' ? 'నా ఆర్డర్లు' : 'My Orders'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close my orders"
            className="inline-flex h-10 w-10 items-center justify-center rounded text-royal-ivory hover:bg-white/10"
          >
            ×
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
          {loading ? (
            <>
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
            </>
          ) : errorMsg ? (
            <ErrorBanner message={errorMsg} onRetry={() => void loadOrders()} />
          ) : shown.length === 0 ? (
            <EmptyState
              title={locale === 'te' ? 'ఆర్డర్లు లేవు' : 'No orders yet'}
              description={
                locale === 'te'
                  ? 'మీ మునుపటి మరియు ప్రస్తుత ఆర్డర్లు ఇక్కడ కనిపిస్తాయి.'
                  : 'Your past and active orders will appear here.'
              }
            />
          ) : (
            <>
              {shown.map((order) => (
                <button
                  key={order.order_id}
                  type="button"
                  onClick={() => {
                    onClose();
                    setLocation(`/order/${order.order_id}`);
                  }}
                  className="w-full rounded-[10px] border border-antique-gold/40 bg-crisp-white p-3.5 text-left shadow-[var(--shadow-warm)] hover:border-burnt-brown"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-sm font-bold text-dark-espresso tabular-nums">
                      {order.display_code}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold text-crisp-white ${
                        order.public_stage === 'CANCELLED' || order.public_stage === 'FAILED'
                          ? 'bg-non-veg-red'
                          : 'bg-veg-green'
                      }`}
                    >
                      {STAGE_WORDS[order.public_stage][locale]}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs text-muted-ink tabular-nums">
                    <span>
                      {formatShortIst(order.created_at)}
                      {order.payment_mode ? ` · ${paidWords(order.payment_mode, locale)}` : ''}
                    </span>
                    <span className="text-sm font-bold text-dark-espresso">
                      {formatInr(order.total_paise)}
                    </span>
                  </div>
                </button>
              ))}

              {nextCursor ? (
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadOrders(nextCursor)}
                  className="min-h-11 w-full rounded-lg border border-burnt-brown bg-crisp-white px-4 py-2 text-xs font-bold text-burnt-brown hover:bg-soft-cream disabled:opacity-50"
                >
                  {loadingMore ? 'Loading…' : 'Load Older Orders'}
                </button>
              ) : null}
            </>
          )}
          {!signedIn ? (
            <p className="telugu-leading m-0 rounded-[10px] bg-soft-cream px-3.5 py-3 text-[13px] text-dark-espresso">
              {locale === 'te'
                ? 'ఈ ఫోన్ నుండి చేసిన ఆర్డర్లు ఇక్కడ కనిపిస్తాయి. ఆర్డర్‌ను ఎప్పుడైనా చూడటానికి WhatsApp లో మేము పంపిన లింక్ తెరవండి. ఒకసారి WhatsApp కోడ్‌తో క్యాష్ ఆన్ డెలివరీ ఆర్డర్ చేస్తే, మీ పూర్తి చరిత్ర కనిపిస్తుంది.'
                : 'These are the orders made on this phone. To open an older one, use the link we sent you on WhatsApp. Once you confirm your number with a WhatsApp code (cash on delivery), your full history shows here.'}
            </p>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
