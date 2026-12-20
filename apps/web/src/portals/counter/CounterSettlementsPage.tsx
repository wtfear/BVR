// Rider cash: count the money a rider brings back and write it down (#35/#36).
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import type { RiderSettlementSummary, SettlementsResponse, ShiftSettlementAckResponse } from '../../api/types';
import { many, useSafePost } from '../../components/staff/format';
import { btn, Done, Fact, Field, inputClass, Section } from '../../components/staff/ui';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useCounter } from './CounterContext';
import { extractCounterError, formatInr, formatIstTime } from './counterFormat';
import { useAdminConfirm } from './adminConfirm';

export function CounterSettlementsPage() {
  const sure = useAdminConfirm(); // BD-154
  const { orderRevision } = useCounter();
  const post = useSafePost();
  const [riders, setRiders] = useState<RiderSettlementSummary[]>([]);
  const [riderId, setRiderId] = useState<string | null>(null);
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get<SettlementsResponse>('/counter/settlements', { staffAuth: true });
      setRiders(res.riders);
      setRiderId((prev) => {
        if (prev && res.riders.some((r) => r.rider_id === prev)) return prev;
        return (res.riders.find((r) => r.expected_paise > 0) ?? res.riders[0])?.rider_id ?? null;
      });
      setError(null);
    } catch (err) {
      setError(extractCounterError(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, orderRevision]);

  const rider = useMemo(() => riders.find((r) => r.rider_id === riderId) ?? null, [riders, riderId]);
  const expected = rider?.expected_paise ?? 0;

  // Start from the expected amount. A refresh in the background keeps what was typed, unless the expected amount changed.
  useEffect(() => {
    setCounted((expected / 100).toFixed(expected % 100 === 0 ? 0 : 2));
    setNote('');
  }, [riderId, expected]);

  const rupees = counted.trim() === '' ? NaN : Number(counted);
  const countedPaise = Number.isFinite(rupees) && rupees >= 0 ? Math.round(rupees * 100) : null;
  const diff = countedPaise === null ? 0 : countedPaise - expected;
  const noteMissing = diff !== 0 && note.trim().length < 5;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!rider || countedPaise === null || noteMissing) return;
    if (!(await sure(`Save the cash count for ${rider.name}?`))) return; // BD-154
    setError(null);
    setDone(null);
    setSaving(true);
    try {
      const ack = await post<ShiftSettlementAckResponse>('/counter/settlements/ack', {
        rider_id: rider.rider_id,
        expected_paise: rider.expected_paise,
        actual_collected_paise: countedPaise,
        ...(diff !== 0 ? { discrepancy_note: note.trim() } : {}),
      });
      const off = ack.discrepancy_paise;
      setDone(
        `Saved: ${formatInr(ack.actual_collected_paise)} from ${rider.name} for ${many(ack.settled_count, 'order')}.${
          off === 0 ? '' : ` ${formatInr(Math.abs(off))} ${off < 0 ? 'less' : 'more'} than expected.`
        }`,
      );
      await load();
    } catch (err) {
      if (err instanceof ApiClientError && (err.code === 'SETTLEMENT_AMOUNT_CHANGED' || err.code === 'NOTHING_TO_SETTLE')) await load();
      setError(extractCounterError(err).message);
    } finally {
      setSaving(false);
    }
  };

  const total = (pick: (r: RiderSettlementSummary) => number) => riders.reduce((sum, r) => sum + pick(r), 0);

  if (loading) return <SkeletonCard lines={4} />;

  return (
    <div className="space-y-4">
      {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}
      {done ? <Done>{done}</Done> : null}

      {riders.length === 0 ? (
        error ? null : (
          <EmptyState
            title="No rider cash yet"
            description="When a rider collects cash for an order, it shows here for you to count."
            actionLabel="Refresh"
            onAction={() => void load()}
          />
        )
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 rounded-[12px] border border-antique-gold/35 bg-crisp-white p-4 sm:max-w-xl">
            <Fact label="Cash to collect from riders">
              <span className="text-xl text-rust-brown">{formatInr(total((r) => r.expected_paise))}</span>
            </Fact>
            <Fact label="Paid by UPI at the door">
              <span className="text-xl text-prepaid-green">{formatInr(total((r) => r.pg_upi_settled_paise))}</span>
            </Fact>
          </div>

          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
            <Section title="Riders" subtitle="Choose who is giving you cash.">
              <ul className="list-none space-y-2 p-0">
                {riders.map((r) => (
                  <li key={r.rider_id}>
                    <button
                      type="button"
                      aria-pressed={r.rider_id === riderId}
                      onClick={() => setRiderId(r.rider_id)}
                      className={`flex min-h-14 w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm ${
                        r.rider_id === riderId ? 'border-burnt-brown bg-soft-cream' : 'border-antique-gold/40 bg-crisp-white hover:bg-soft-cream'
                      }`}
                    >
                      <span className="min-w-0">
                        <strong className="block truncate">{r.name}</strong>
                        <span className="text-[13px] text-muted-ink">
                          {many(r.pending_orders.length, 'order')} · UPI {formatInr(r.pg_upi_settled_paise)}
                        </span>
                      </span>
                      <strong className="shrink-0 text-base text-rust-brown tabular-nums">{formatInr(r.expected_paise)}</strong>
                    </button>
                  </li>
                ))}
              </ul>
            </Section>

            {rider ? (
              <Section title={`Cash from ${rider.name}`}>
                {rider.pending_orders.length === 0 ? (
                  <p className="text-sm">{rider.name} has no cash to give.</p>
                ) : (
                  <form onSubmit={(e) => void save(e)} className="space-y-3">
                    <ul className="max-h-48 list-none space-y-1 overflow-y-auto rounded-lg border border-antique-gold/30 bg-royal-ivory px-3 py-2 text-sm tabular-nums">
                      {rider.pending_orders.map((po) => (
                        <li key={po.order_id} className="flex justify-between gap-2">
                          <span>
                            {po.display_code} · {formatIstTime(po.collected_at)}
                          </span>
                          <strong>{formatInr(po.amount_paise)}</strong>
                        </li>
                      ))}
                      <li className="flex justify-between gap-2 border-t border-antique-gold/30 pt-1 font-bold">
                        <span>Cash you should get</span>
                        <span>{formatInr(expected)}</span>
                      </li>
                    </ul>
                    <Field label="Cash you counted (₹)">
                      <input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        step="0.01"
                        required
                        value={counted}
                        onChange={(e) => setCounted(e.target.value)}
                        className={`${inputClass} font-bold tabular-nums`}
                      />
                    </Field>
                    {diff !== 0 ? (
                      <div className="rounded-lg border-2 border-non-veg-red bg-danger-soft p-3">
                        <p className="pb-2 text-sm font-bold text-non-veg-red tabular-nums">
                          {diff < 0 ? `${formatInr(-diff)} is missing.` : `${formatInr(diff)} is extra.`}
                        </p>
                        <Field label="Why is it different?">
                          <textarea rows={2} required minLength={5} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} className={inputClass} />
                        </Field>
                      </div>
                    ) : null}
                    <button type="submit" disabled={saving || countedPaise === null || noteMissing} className={`${btn.primary} w-full tabular-nums`}>
                      {saving ? 'Saving…' : `I got ${formatInr(countedPaise ?? 0)} from ${rider.name}`}
                    </button>
                  </form>
                )}
              </Section>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
