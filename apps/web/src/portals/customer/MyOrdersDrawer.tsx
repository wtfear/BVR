import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { apiClient } from '../../api/client';
import type { CustomerOrderSummary, CustomerOrdersResponse } from '../../api/types';
import { ReceiptIcon } from '../../components/ui/Icons';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useI18n } from '../../i18n/I18nProvider';
import { formatApiError, formatInr } from './format';

export interface MyOrdersDrawerProps {
  open: boolean;
  onClose: () => void;
}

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

export function MyOrdersDrawer({ open, onClose }: MyOrdersDrawerProps) {
  const { locale } = useI18n();
  const [, setLocation] = useLocation();
  const [items, setItems] = useState<CustomerOrderSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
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
    void loadOrders();
  }, [open, loadOrders]);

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
        className="relative z-10 flex h-full w-full max-w-[390px] flex-col border-l border-antique-gold bg-royal-ivory text-dark-espresso shadow-[var(--shadow-warm)]"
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
          ) : items.length === 0 ? (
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
              {items.map((order) => (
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
                      {order.public_stage.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs text-muted-ink tabular-nums">
                    <span>
                      {formatShortIst(order.created_at)} · {order.payment_mode}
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
        </div>
      </aside>
    </div>
  );
}
