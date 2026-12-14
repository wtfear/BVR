import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../../api/client';
import type { OrderDetail, RatingTag } from '../../api/types';
import { RATING_TAGS } from '../../api/types';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { AdminSectionCard, PendingEndpointNotice } from './AdminUi';
import {
  extractAdminError,
  formatIstDateTime,
  isPendingEndpointError,
} from './adminUtils';

interface LowRatingItem {
  order_id: string;
  display_code?: string;
  rating_score: number;
  rating_tags?: RatingTag[];
  rating_note?: string | null;
  rated_at?: string;
  customer_name?: string | null;
  customer_phone?: string | null;
}

interface RatingsApiResponse {
  avg_score: number | null;
  rated_pct: number | null;
  tag_counts: Record<string, number> | Array<{ tag: string; count: number }>;
  low_ratings: LowRatingItem[];
}

export function AdminRatingsPage() {
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [maxScore, setMaxScore] = useState<'ALL' | '2' | '3'>('ALL');
  const [data, setData] = useState<RatingsApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingNotice, setPendingNotice] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [revealedPhones, setRevealedPhones] = useState<Record<string, string>>({});

  const loadRatings = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setPendingNotice(false);
    try {
      const params = new URLSearchParams({ days: String(days) });
      if (maxScore !== 'ALL') params.set('max_score', maxScore);
      const res = await apiClient.get<RatingsApiResponse>(
        `/admin/ratings?${params.toString()}`,
        { staffAuth: true },
      );
      setData(res);
    } catch (err) {
      if (isPendingEndpointError(err)) {
        setPendingNotice(true);
      } else {
        setErrorMsg(extractAdminError(err).message);
      }
    } finally {
      setLoading(false);
    }
  }, [days, maxScore]);

  useEffect(() => {
    void loadRatings();
  }, [loadRatings]);

  const handleFetchContact = async (orderId: string) => {
    try {
      const order = await apiClient.get<OrderDetail>(
        `/orders/${encodeURIComponent(orderId)}`,
        { staffAuth: true },
      );
      setRevealedPhones((p) => ({
        ...p,
        [orderId]: `${order.customer.name} (${order.customer.phone_e164})`,
      }));
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    }
  };

  const tagCountMap: Record<string, number> = {};
  if (data?.tag_counts) {
    if (Array.isArray(data.tag_counts)) {
      for (const entry of data.tag_counts) {
        tagCountMap[entry.tag] = entry.count;
      }
    } else {
      for (const [k, v] of Object.entries(data.tag_counts)) {
        tagCountMap[k] = Number(v) || 0;
      }
    }
  }

  if (loading && !data && !pendingNotice) {
    return (
      <div className="space-y-4">
        <SkeletonCard lines={4} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {pendingNotice ? (
        <PendingEndpointNotice endpoint="GET /api/admin/ratings (#75)" />
      ) : null}
      {errorMsg ? <ErrorBanner message={errorMsg} /> : null}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-antique-gold/35 bg-crisp-white p-3.5 shadow-[var(--shadow-warm)] text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-muted-ink">Window:</span>
          {([7, 30, 90] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDays(d)}
              className={`min-h-9 rounded-lg px-3 font-bold tabular-nums ${
                days === d
                  ? 'bg-dark-espresso text-champagne-gold'
                  : 'border border-antique-gold/40 bg-crisp-white text-dark-espresso'
              }`}
            >
              Last {d} Days
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-muted-ink">Queue Filter:</span>
          {(
            [
              ['ALL', 'All Rated'],
              ['2', '≤ 2★ Escalation'],
              ['3', '≤ 3★ Review'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setMaxScore(val)}
              className={`min-h-9 rounded-lg px-3 font-bold ${
                maxScore === val
                  ? 'bg-burnt-brown text-royal-ivory'
                  : 'border border-antique-gold/40 bg-crisp-white text-dark-espresso'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* KPIs + Tag Breakdown */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-4 space-y-3">
          <div className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)]">
            <p className="m-0 text-[11px] font-bold uppercase text-muted-ink">
              Average Delivery Score ({days}d)
            </p>
            <p className="m-0 mt-1 text-3xl font-extrabold text-burnt-brown tabular-nums">
              {data?.avg_score !== null && data?.avg_score !== undefined
                ? `${data.avg_score.toFixed(2)} ★`
                : '—'}
            </p>
            <p className="m-0 mt-1 text-xs text-muted-ink tabular-nums">
              Response rate:{' '}
              {data?.rated_pct !== null && data?.rated_pct !== undefined
                ? `${data.rated_pct.toFixed(1)}%`
                : '—'}
            </p>
          </div>
        </div>

        <div className="lg:col-span-8">
          <AdminSectionCard title="Feedback Tag Distribution">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
              {RATING_TAGS.map((tag) => {
                const isIssue =
                  tag === 'SPILL_OR_PACKING' ||
                  tag === 'LATE_DELIVERY' ||
                  tag === 'WRONG_OR_MISSING_ITEM' ||
                  tag === 'COLD_FOOD';
                return (
                  <div
                    key={tag}
                    className={`rounded-lg border p-2.5 ${
                      isIssue
                        ? 'border-non-veg-red/30 bg-danger-soft/50'
                        : 'border-veg-green/30 bg-prepaid-soft/50'
                    }`}
                  >
                    <p className="m-0 text-[10px] font-bold text-muted-ink">
                      {tag.replace(/_/g, ' ')}
                    </p>
                    <p className="m-0 mt-1 text-lg font-extrabold text-dark-espresso tabular-nums">
                      {tagCountMap[tag] ?? 0}
                    </p>
                  </div>
                );
              })}
            </div>
          </AdminSectionCard>
        </div>
      </div>

      {/* Low Rating Callback Queue */}
      <AdminSectionCard
        title={`Low-Rating Follow-Up Queue (${data?.low_ratings?.length ?? 0})`}
        subtitle="Manager callback queue for quality recovery."
      >
        {(data?.low_ratings ?? []).length === 0 ? (
          <EmptyState
            title="No low ratings in this window"
            description="Orders with low feedback scores will appear here for callback follow-up."
          />
        ) : (
          <div className="space-y-2.5 text-xs">
            {data!.low_ratings.map((item) => (
              <div
                key={item.order_id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-antique-gold/35 bg-warm-ivory/60 p-3"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-dark-espresso">
                      {item.display_code ?? item.order_id.slice(0, 8)}
                    </span>
                    <span className="rounded-full bg-danger-soft px-2 py-0.5 text-[11px] font-extrabold text-non-veg-red tabular-nums">
                      {item.rating_score} ★
                    </span>
                    {item.rated_at ? (
                      <span className="text-[11px] text-muted-ink tabular-nums">
                        {formatIstDateTime(item.rated_at)}
                      </span>
                    ) : null}
                  </div>
                  {item.rating_note ? (
                    <p className="m-0 mt-1 font-medium text-dark-espresso">
                      “{item.rating_note}”
                    </p>
                  ) : null}
                  {item.rating_tags && item.rating_tags.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {item.rating_tags.map((t) => (
                        <span
                          key={t}
                          className="rounded bg-crisp-white px-2 py-0.5 text-[10px] font-bold text-burnt-brown border border-antique-gold/40"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {revealedPhones[item.order_id] ? (
                    <p className="m-0 mt-1 font-bold text-prepaid-green">
                      Customer: {revealedPhones[item.order_id]}
                    </p>
                  ) : null}
                </div>

                <div className="flex items-center gap-2">
                  {item.customer_phone ? (
                    <a
                      href={`tel:${item.customer_phone}`}
                      className="inline-flex min-h-9 items-center rounded-lg bg-burnt-brown px-3 font-bold text-royal-ivory"
                    >
                      Call {item.customer_name ?? 'Customer'}
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleFetchContact(item.order_id)}
                      className="min-h-9 rounded-lg border border-antique-gold bg-crisp-white px-3 font-bold text-dark-espresso"
                    >
                      Lookup Customer (#27)
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </AdminSectionCard>
    </div>
  );
}
