import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../../api/client';
import type { RiderHistoryItem, RiderHistoryResponse } from '../../api/types';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useI18n } from '../../i18n/I18nProvider';
import {
  DELIVERY_COPY,
  extractDeliveryError,
  formatInr,
  formatIstDateTime,
  todayIstDateInput,
} from './deliveryI18n';

export function DeliveryHistoryPage() {
  const { locale } = useI18n();
  const copy = DELIVERY_COPY[locale];

  const [dateIst, setDateIst] = useState<string>(todayIstDateInput);
  const [items, setItems] = useState<RiderHistoryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadHistory = useCallback(
    async (cursor?: string) => {
      const isMore = Boolean(cursor);
      if (isMore) setLoadingMore(true);
      else setLoading(true);
      setErrorMsg(null);

      try {
        const params = new URLSearchParams({ limit: '25' });
        if (dateIst) params.set('date_ist', dateIst);
        if (cursor) params.set('cursor', cursor);

        const res = await apiClient.get<RiderHistoryResponse>(
          `/delivery/history?${params.toString()}`,
          { staffAuth: true },
        );
        setItems((prev) => (isMore ? [...prev, ...res.data] : res.data));
        setNextCursor(res.pagination.next_cursor);
        setHasMore(res.pagination.has_more);
      } catch (err) {
        setErrorMsg(extractDeliveryError(err, locale).message);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [dateIst, locale],
  );

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  return (
    <div className="space-y-4">
      <div className="rounded-[10px] border border-antique-gold/40 bg-soft-cream p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h1 className="m-0 text-base font-extrabold text-dark-espresso">{copy.historyTitle}</h1>
          {dateIst ? (
            <button
              type="button"
              onClick={() => setDateIst('')}
              className="min-h-[56px] rounded-lg border border-dark-espresso bg-crisp-white px-3 text-xs font-bold text-dark-espresso hover:bg-warm-ivory"
            >
              {copy.allDates}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setDateIst(todayIstDateInput())}
              className="min-h-[56px] rounded-lg border border-dark-espresso bg-crisp-white px-3 text-xs font-bold text-dark-espresso hover:bg-warm-ivory"
            >
              Today (IST)
            </button>
          )}
        </div>

        <input
          type="date"
          aria-label="Filter history by IST date"
          value={dateIst}
          onChange={(e) => setDateIst(e.target.value)}
          className="h-14 w-full rounded-lg border border-antique-gold/60 bg-crisp-white px-3 font-mono text-sm font-bold text-dark-espresso tabular-nums"
        />
      </div>

      {loading ? (
        <div className="space-y-3">
          <SkeletonCard lines={2} />
          <SkeletonCard lines={2} />
        </div>
      ) : errorMsg ? (
        <ErrorBanner message={errorMsg} onRetry={() => void loadHistory()} />
      ) : items.length === 0 ? (
        <EmptyState title={copy.emptyHistoryTitle} description={copy.emptyHistoryBody} />
      ) : (
        <div className="space-y-3">
          {items.map((row) => {
            const collectedCash = row.cash_collected_paise > 0;
            const isFailedOrRevoked = row.status === 'FAILED' || row.status === 'REVOKED';

            return (
              <article
                key={row.assignment_id}
                className="rounded-[12px] border border-antique-gold/40 bg-crisp-white p-4 space-y-2 text-dark-espresso"
              >
                <div className="flex items-start justify-between gap-2">
                  <h2 className="m-0 font-mono text-base font-extrabold tabular-nums">
                    {row.display_code} · {row.area_tag}
                  </h2>
                  <span
                    className={`shrink-0 rounded px-2 py-0.5 text-[11px] font-extrabold ${
                      isFailedOrRevoked
                        ? 'bg-non-veg-red text-crisp-white'
                        : 'bg-warm-ivory text-dark-espresso'
                    }`}
                  >
                    {row.status.replace(/_/g, ' ')}
                  </span>
                </div>

                <p className="m-0 text-xs font-semibold text-muted-ink tabular-nums">
                  {formatIstDateTime(row.finished_at)}
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-antique-gold/30 pt-2">
                  {collectedCash ? (
                    <span
                      className="inline-flex rounded p-1"
                      style={{
                        backgroundImage:
                          'repeating-linear-gradient(-45deg, #CA6302 0px, #CA6302 5px, #974900 5px, #974900 10px)',
                      }}
                    >
                      <span className="rounded bg-burnt-brown px-2.5 py-1 text-xs font-extrabold text-crisp-white tabular-nums">
                        COD Cash {formatInr(row.cash_collected_paise)}
                      </span>
                    </span>
                  ) : (
                    <span className="rounded bg-prepaid-green px-2.5 py-1 text-xs font-extrabold text-crisp-white tabular-nums">
                      {row.payment_mode === 'PREPAID' ? '✓ PREPAID' : '✓ SETTLED VIA UPI'}
                    </span>
                  )}

                  <span className="text-xs font-semibold text-muted-ink">
                    {row.payment_mode}
                  </span>
                </div>
              </article>
            );
          })}

          {hasMore && nextCursor ? (
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void loadHistory(nextCursor)}
              className="min-h-[56px] w-full rounded-lg border-2 border-burnt-brown bg-crisp-white px-4 text-base font-bold text-burnt-brown hover:bg-soft-cream disabled:opacity-50"
            >
              {loadingMore ? 'Loading…' : copy.loadMore}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
