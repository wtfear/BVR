// What customers said about their delivery, and whom to call back (#75).
import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { RatingsResponse } from '../../api/types';
import { RATING_TAGS } from '../../api/types';
import { formatIstDateTime } from '../../components/staff/format';
import { btn, Choices, Fact, Pill, Row, Section } from '../../components/staff/ui';
import { plain } from '../../components/staff/words';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';

const DAYS = [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']] as const;
const STARS = [['2', '1 and 2 stars'], ['3', '3 stars or less'], ['5', 'All']] as const;

export function AdminRatingsPage() {
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const [stars, setStars] = useState<'2' | '3' | '5'>('3');
  const [data, setData] = useState<RatingsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await apiClient.get<RatingsResponse>(`/admin/ratings?days=${days}&max_score=${stars}`, { staffAuth: true }));
      setError(null);
    } catch (err) {
      setError(friendlyError(err).message);
    }
  }, [days, stars]);

  useEffect(() => {
    void load();
  }, [load]);

  const tags = data ? RATING_TAGS.filter((t) => data.tag_counts[t] > 0).sort((a, b) => data.tag_counts[b] - data.tag_counts[a]) : [];

  return (
    <div className="space-y-4">
      {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}
      <Choices label="Which days" options={DAYS} value={days} onChange={setDays} />

      {!data ? (
        error ? null : <SkeletonCard lines={4} />
      ) : (
        <>
          <Section title="Delivery rating">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Fact label="Average"><span className="text-2xl text-burnt-brown">{data.avg_score === null ? 'No ratings' : `${data.avg_score.toFixed(1)} ★`}</span></Fact>
              <Fact label="Customers who rated"><span className="text-2xl">{data.rated_count} of {data.delivered_count}</span></Fact>
            </div>
            {tags.length > 0 ? (
              <ul className="mt-4 flex list-none flex-wrap gap-2 p-0">
                {tags.map((t) => (
                  <li key={t} className="rounded-lg border border-antique-gold/40 bg-soft-cream px-3 py-1.5 text-sm">{plain(t)}: <strong>{data.tag_counts[t]}</strong></li>
                ))}
              </ul>
            ) : null}
          </Section>

          <Section title="Ratings" subtitle="Call unhappy customers back. It often wins them back.">
            <Choices label="Which ratings" options={STARS} value={stars} onChange={setStars} />
            {data.low_ratings.length === 0 ? (
              <p className="pt-3 text-sm">Nothing here for these days.</p>
            ) : (
              <ul className="mt-2 list-none p-0">
                {data.low_ratings.map((r) => (
                  <Row
                    key={r.order_id}
                    actions={r.customer_phone ? <a href={`tel:${r.customer_phone}`} className={`${btn.primary} no-underline`}>Call {r.customer_name ?? 'customer'}</a> : undefined}
                  >
                    <p className="flex flex-wrap items-center gap-2">
                      <Pill tone={r.rating_score <= 2 ? 'bad' : r.rating_score === 3 ? 'wait' : 'ok'}>{r.rating_score} ★</Pill>
                      <strong className="tabular-nums">{r.display_code}</strong>
                      <span className="text-[13px] text-muted-ink">{formatIstDateTime(r.rated_at)}</span>
                    </p>
                    {r.rating_note ? <p className="mt-1 font-semibold">“{r.rating_note}”</p> : null}
                    <p className="mt-1 text-[13px] text-muted-ink">
                      {[...r.rating_tags.map(plain), r.items.map((i) => `${i.qty} × ${i.name}`).join(', '), r.rider_name ? `Rider: ${r.rider_name}` : ''].filter(Boolean).join(' · ')}
                    </p>
                  </Row>
                ))}
              </ul>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
