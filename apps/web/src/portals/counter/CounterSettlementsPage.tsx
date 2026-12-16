import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import type {
  RiderSettlementSummary,
  SettlementsResponse,
  ShiftSettlementAckResponse,
} from '../../api/types';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useCounter } from './CounterContext';
import { extractCounterError, formatInr, formatIstTime } from './counterFormat';

export function CounterSettlementsPage() {
  const { orderRevision } = useCounter();
  const [riders, setRiders] = useState<RiderSettlementSummary[]>([]);
  const [selectedRiderId, setSelectedRiderId] = useState<string | null>(null);
  const [actualRupees, setActualRupees] = useState<string>('');
  const [discrepancyNote, setDiscrepancyNote] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);
  const [receiptMsg, setReceiptMsg] = useState<string | null>(null);

  const loadSettlements = useCallback(async () => {
    setLoading(true);
    setErrorBox(null);
    try {
      const res = await apiClient.get<SettlementsResponse>('/counter/settlements', {
        staffAuth: true,
      });
      setRiders(res.riders);
      setSelectedRiderId((prev) => {
        if (prev && res.riders.some((r) => r.rider_id === prev)) return prev;
        const firstWithPending = res.riders.find((r) => r.expected_paise > 0) ?? res.riders[0];
        return firstWithPending?.rider_id ?? null;
      });
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettlements();
  }, [loadSettlements, orderRevision]);

  const selectedRider = useMemo(
    () => riders.find((r) => r.rider_id === selectedRiderId) ?? null,
    [riders, selectedRiderId],
  );

  useEffect(() => {
    if (!selectedRider) return;
    setActualRupees((selectedRider.expected_paise / 100).toFixed(0));
    setDiscrepancyNote('');
  }, [selectedRider]);

  const totalPendingCashPaise = useMemo(
    () => riders.reduce((sum, r) => sum + r.expected_paise, 0),
    [riders],
  );

  const totalDoorstepQrPaise = useMemo(
    () => riders.reduce((sum, r) => sum + r.pg_upi_settled_paise, 0),
    [riders],
  );

  const parsedActualPaise = useMemo(() => {
    const n = Number(actualRupees);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(n * 100);
  }, [actualRupees]);

  const diffPaise =
    selectedRider && parsedActualPaise !== null
      ? parsedActualPaise - selectedRider.expected_paise
      : 0;
  const needsNote = selectedRider !== null && parsedActualPaise !== null && diffPaise !== 0;

  const handleAck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRider || parsedActualPaise === null) return;
    setErrorBox(null);
    setReceiptMsg(null);

    if (needsNote && discrepancyNote.trim().length < 5) {
      setErrorBox({
        code: 'DISCREPANCY_NOTE_REQUIRED',
        message: 'Enter a discrepancy note (minimum 5 characters) when actual differs from expected.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const ack = await apiClient.post<ShiftSettlementAckResponse>(
        '/counter/settlements/ack',
        {
          rider_id: selectedRider.rider_id,
          expected_paise: selectedRider.expected_paise,
          actual_collected_paise: parsedActualPaise,
          ...(needsNote ? { discrepancy_note: discrepancyNote.trim() } : {}),
        },
        { idempotent: true, staffAuth: true },
      );
      setReceiptMsg(
        `Settled ${ack.settled_count} order(s) for ${selectedRider.name}: Collected ${formatInr(
          ack.actual_collected_paise,
        )}${
          ack.discrepancy_paise !== 0 ? ` (Variance ${formatInr(ack.discrepancy_paise)})` : ''
        }`,
      );
      await loadSettlements();
    } catch (err) {
      if (
        err instanceof ApiClientError &&
        (err.code === 'SETTLEMENT_AMOUNT_CHANGED' || err.code === 'NOTHING_TO_SETTLE')
      ) {
        await loadSettlements();
      }
      setErrorBox(extractCounterError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {errorBox ? (
        <ErrorBanner
          code={errorBox.code}
          message={errorBox.message}
          onRetry={() => void loadSettlements()}
        />
      ) : null}

      {receiptMsg ? (
        <div
          role="status"
          className="rounded-lg border border-veg-green/50 bg-prepaid-soft px-4 py-3 text-sm font-bold text-prepaid-green tabular-nums"
        >
          {receiptMsg}
        </div>
      ) : null}

      {/* Executive Shift KPI Strip (CT-04) */}
      <section className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <article className="rounded-[10px] border border-antique-gold/30 bg-crisp-white px-4 py-3">
          <span className="block text-xs font-bold text-muted-ink">
            Pending Rider Cash to Collect
          </span>
          <span className="mt-1 block text-2xl font-extrabold text-rust-brown tabular-nums">
            {formatInr(totalPendingCashPaise)}
          </span>
        </article>

        <article className="rounded-[10px] border border-antique-gold/30 bg-crisp-white px-4 py-3">
          <span className="block text-xs font-bold text-muted-ink">
            Doorstep Cashfree UPI QR (Auto-Settled)
          </span>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-extrabold text-prepaid-green tabular-nums">
              {formatInr(totalDoorstepQrPaise)}
            </span>
            <span className="text-xs text-muted-ink">Excluded from cash till</span>
          </div>
        </article>

        <article className="rounded-[10px] border border-antique-gold/30 bg-crisp-white px-4 py-3">
          <span className="block text-xs font-bold text-muted-ink">Riders Listed Today</span>
          <span className="mt-1 block text-2xl font-extrabold text-dark-espresso tabular-nums">
            {riders.length}
          </span>
        </article>
      </section>

      {loading ? (
        <SkeletonCard lines={4} />
      ) : riders.length === 0 ? (
        <EmptyState
          title="No rider settlements found"
          description="Collected COD cash handovers will appear here for shift tally."
          actionLabel="Refresh"
          onAction={() => void loadSettlements()}
        />
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
          {/* Left 7 cols: Rider Table */}
          <section className="overflow-hidden rounded-[10px] border border-antique-gold/35 bg-crisp-white lg:col-span-7">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-antique-gold/35 bg-soft-cream text-dark-espresso">
                <tr>
                  <th className="px-3.5 py-2.5 font-extrabold">Rider</th>
                  <th className="px-3.5 py-2.5 font-extrabold">Pending COD</th>
                  <th className="px-3.5 py-2.5 font-extrabold">Expected Cash</th>
                  <th className="px-3.5 py-2.5 font-extrabold">Doorstep QR</th>
                  <th className="px-3.5 py-2.5 font-extrabold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-antique-gold/25">
                {riders.map((r) => {
                  const selected = r.rider_id === selectedRider?.rider_id;
                  return (
                    <tr key={r.rider_id} className={selected ? 'bg-soft-cream/60' : ''}>
                      <td className="px-3.5 py-3 font-bold text-dark-espresso">{r.name}</td>
                      <td className="px-3.5 py-3 tabular-nums">
                        {r.pending_orders.length} order(s)
                      </td>
                      <td className="px-3.5 py-3 font-extrabold text-rust-brown tabular-nums">
                        {formatInr(r.expected_paise)}
                      </td>
                      <td className="px-3.5 py-3 font-bold text-prepaid-green tabular-nums">
                        {formatInr(r.pg_upi_settled_paise)}
                      </td>
                      <td className="px-3.5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedRiderId(r.rider_id)}
                          className={`rounded px-3 py-1.5 text-xs font-bold ${
                            selected
                              ? 'bg-burnt-brown text-royal-ivory'
                              : 'border border-burnt-brown text-burnt-brown hover:bg-soft-cream'
                          }`}
                        >
                          {selected ? 'Settling…' : 'Settle Cash'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>

          {/* Right 5 cols: Active Shift Cash Tally */}
          <section className="rounded-[10px] border border-antique-gold/40 border-t-2 border-t-burnt-brown bg-crisp-white p-4 shadow-[var(--shadow-warm)] lg:col-span-5 space-y-3">
            {selectedRider ? (
              <>
                <div>
                  <h2 className="m-0 text-base font-extrabold text-dark-espresso">
                    Settle Shift Cash — {selectedRider.name}
                  </h2>
                  <p className="mt-0.5 mb-0 text-xs text-muted-ink tabular-nums">
                    {selectedRider.pending_orders.length} COD cash order(s) pending hand-in
                  </p>
                </div>

                {selectedRider.pending_orders.length > 0 ? (
                  <div className="max-h-40 overflow-y-auto rounded border border-antique-gold/30 bg-royal-ivory px-3 py-2 space-y-1 text-xs tabular-nums">
                    {selectedRider.pending_orders.map((po) => (
                      <div key={po.order_id} className="flex justify-between">
                        <span>
                          {po.display_code} ({formatIstTime(po.collected_at)})
                        </span>
                        <span className="font-bold">{formatInr(po.amount_paise)}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="m-0 rounded bg-warm-ivory px-3 py-2 text-xs font-semibold text-muted-ink">
                    No pending COD cash orders for {selectedRider.name}.
                  </p>
                )}

                <form onSubmit={(e) => void handleAck(e)} className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <span className="mb-1 block text-xs font-bold text-muted-ink">
                        Expected Cash (Locked)
                      </span>
                      <div className="flex h-11 items-center rounded border border-antique-gold/40 bg-warm-ivory px-3 text-sm font-extrabold text-dark-espresso tabular-nums">
                        {formatInr(selectedRider.expected_paise)}
                      </div>
                    </div>

                    <div>
                      <label htmlFor="actual-cash" className="mb-1 block text-xs font-bold">
                        Actual Cash Counted (₹) *
                      </label>
                      <input
                        id="actual-cash"
                        type="number"
                        min={0}
                        step="1"
                        required
                        value={actualRupees}
                        onChange={(e) => setActualRupees(e.target.value)}
                        className="h-11 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 text-sm font-extrabold text-dark-espresso tabular-nums focus:border-burnt-brown focus:outline-none"
                      />
                    </div>
                  </div>

                  {needsNote ? (
                    <div className="rounded border-2 border-non-veg-red bg-danger-soft p-3 space-y-2">
                      <p className="m-0 text-xs font-extrabold text-non-veg-red tabular-nums">
                        {diffPaise < 0 ? 'Shortage' : 'Excess'} Detected: {formatInr(diffPaise)} —
                        Mandatory Discrepancy Note Required (min 5 chars)
                      </p>
                      <textarea
                        rows={2}
                        required
                        minLength={5}
                        maxLength={300}
                        value={discrepancyNote}
                        onChange={(e) => setDiscrepancyNote(e.target.value)}
                        placeholder="Enter exact reason for shortage or excess..."
                        className="w-full rounded border border-non-veg-red/50 bg-crisp-white px-2.5 py-1.5 text-xs focus:outline-none"
                      />
                    </div>
                  ) : null}

                  <button
                    type="submit"
                    disabled={
                      submitting ||
                      selectedRider.pending_orders.length === 0 ||
                      parsedActualPaise === null ||
                      (needsNote && discrepancyNote.trim().length < 5)
                    }
                    className="min-h-11 w-full rounded-lg bg-burnt-brown px-4 py-2 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:cursor-not-allowed disabled:opacity-45 tabular-nums"
                  >
                    {submitting
                      ? 'Acknowledging…'
                      : parsedActualPaise !== null
                        ? `Acknowledge ${formatInr(parsedActualPaise)}${
                            diffPaise !== 0 ? ` (${formatInr(diffPaise)} variance)` : ''
                          }`
                        : 'Acknowledge Shift Cash'}
                  </button>
                </form>
              </>
            ) : null}
          </section>
        </div>
      )}
    </div>
  );
}
