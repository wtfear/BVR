import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../../api/client';
import type {
  OrderDetail,
  PaginatedResponse,
  RefundExecuteBody,
  RefundExecuteResponse,
  RefundManualBody,
  RefundsList,
  RefundSpeed,
  TransitionBody,
} from '../../api/types';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useAdmin } from './AdminContext';
import { AdminModal, AdminSectionCard, PendingEndpointNotice } from './AdminUi';
import {
  extractAdminError,
  formatInr,
  formatIstDateTime,
  isPendingEndpointError,
  shouldPreserveIdempotencyKey,
} from './adminUtils';

function isTerminalRefundStatus(status: string): boolean {
  return status === 'REFUND_CONFIRMED' || status === 'MANUAL_DASHBOARD_CONFIRMED';
}

/** One queue row. `id` is the refund_ledger uuid that #33/#34 take as `:rid`; `refund_id` (rf_…) is only a label. */
interface RefundRow {
  id: string;
  refund_id: string;
  order_id: string;
  display_code: string;
  amount_paise: number;
  status: string;
  refund_speed?: string;
  reason?: string;
  failure_reason?: string | null;
  cf_refund_id?: string | null;
  refund_arn?: string | null;
  created_at?: string;
}

export function AdminRefundsPage() {
  const { lastOrderSignal } = useAdmin();

  const [refunds, setRefunds] = useState<RefundRow[]>([]);
  const [refundableOrders, setRefundableOrders] = useState<OrderDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [pendingA7, setPendingA7] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIONABLE' | 'SETTLED'>('ALL');

  // Execute modal (#33) — supports STANDARD + Admin-only INSTANT
  const [execTarget, setExecTarget] = useState<RefundRow | null>(null);
  const [execSpeed, setExecSpeed] = useState<RefundSpeed>('STANDARD');
  const [execBusy, setExecBusy] = useState(false);
  const execInFlightRef = useRef(false);
  const execKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);

  // Manual Confirm modal (#34)
  const [manualTarget, setManualTarget] = useState<RefundRow | null>(null);
  const [manualArn, setManualArn] = useState('');
  const [manualCfId, setManualCfId] = useState('');
  const [manualReason, setManualReason] = useState('Processed directly in Cashfree Merchant Dashboard');
  const [manualBusy, setManualBusy] = useState(false);
  const manualInFlightRef = useRef(false);
  const manualKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);

  // Direct order lookup / Admin Discretionary Refund (#28)
  const [inspectOrderId, setInspectOrderId] = useState('');
  const [discretionaryTarget, setDiscretionaryTarget] = useState<OrderDetail | null>(null);
  const [discReason, setDiscReason] = useState('');
  const [discBusy, setDiscBusy] = useState(false);
  const discInFlightRef = useRef(false);
  const discKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const loadRefunds = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);

    try {
      // A-7 (BD-08.11): `{ data, pagination }`, newest first; the first page (50) is the working queue.
      const res = await apiClient.get<RefundsList>('/refunds', { staffAuth: true });
      setRefunds(
        res.data.map((r) => ({
          id: r.id,
          refund_id: r.refund_id,
          order_id: r.order_id ?? '',
          display_code: r.display_code ?? '—',
          amount_paise: r.amount_paise,
          status: r.status,
          refund_speed: r.refund_speed,
          reason: r.reason,
          failure_reason: r.failure_reason,
          cf_refund_id: r.cf_refund_id,
          refund_arn: r.refund_arn,
          created_at: r.created_at,
        })),
      );
      setPendingA7(false);
    } catch (err) {
      if (isPendingEndpointError(err)) {
        setPendingA7(true);
      } else {
        setErrorMsg(extractAdminError(err).message);
      }

      // Clean fallback: read recent cancelled/failed/delivered orders from #26/#27 and extract embedded refund objects
      try {
        const ordersRes = await apiClient.get<PaginatedResponse<OrderDetail>>(
          '/orders?limit=50',
          { staffAuth: true },
        );
        const list = ordersRes.data ?? [];
        const embedded: RefundRow[] = [];
        const discCandidates: OrderDetail[] = [];

        for (const o of list) {
          if (o.refund) {
            embedded.push({
              id: o.refund.id,
              refund_id: o.refund.refund_id,
              order_id: o.id,
              display_code: o.display_code,
              amount_paise: o.refund.amount_paise,
              status: o.refund.status,
              refund_speed: o.refund.refund_speed,
              reason: o.refund.reason,
              failure_reason: o.refund.failure_reason,
              created_at: o.updated_at,
            });
          } else if (
            o.payment_mode === 'PREPAID' &&
            (o.status === 'DELIVERED' ||
              o.status === 'DELIVERY_FAILED' ||
              o.status === 'CANCELLED_BY_COUNTER' ||
              o.status === 'COUNTER_REJECTED')
          ) {
            discCandidates.push(o);
          }
        }
        setRefunds(embedded);
        setRefundableOrders(discCandidates);
      } catch (innerErr) {
        setErrorMsg(extractAdminError(innerErr).message);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRefunds();
  }, [loadRefunds, lastOrderSignal]);

  const handleInspectOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const oid = inspectOrderId.trim();
    if (!oid) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const order = await apiClient.get<OrderDetail>(
        `/orders/${encodeURIComponent(oid)}`,
        { staffAuth: true },
      );
      if (order.refund) {
        const r = order.refund;
        const row: RefundRow = {
          id: r.id,
          refund_id: r.refund_id,
          order_id: order.id,
          display_code: order.display_code,
          amount_paise: r.amount_paise,
          status: r.status,
          refund_speed: r.refund_speed,
          reason: r.reason,
          failure_reason: r.failure_reason,
          created_at: order.updated_at,
        };
        setRefunds((prev) => [row, ...prev.filter((x) => x.id !== row.id)]);
        setNoticeMsg(`Loaded refund ${row.refund_id} for order ${order.display_code}.`);
      } else {
        setDiscretionaryTarget(order);
      }
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    }
  };

  const handleExecuteRefund = async () => {
    if (!execTarget || execInFlightRef.current) return;
    const rid = execTarget.id;
    const fingerprint = `${rid}:${execSpeed}`;
    if (!execKeyRef.current || execKeyRef.current.fingerprint !== fingerprint) {
      execKeyRef.current = { fingerprint, key: crypto.randomUUID() };
    }

    execInFlightRef.current = true;
    setExecBusy(true);
    setErrorMsg(null);
    try {
      const body: RefundExecuteBody = { refund_speed: execSpeed };
      const res = await apiClient.post<RefundExecuteResponse>(
        `/refunds/${encodeURIComponent(rid)}/execute`,
        body,
        {
          staffAuth: true,
          idempotent: true,
          idempotencyKey: execKeyRef.current.key,
        },
      );
      execKeyRef.current = null;
      setExecTarget(null);
      setNoticeMsg(
        `Cashfree ${execSpeed} refund initiated (${res.cf_refund_id || res.refund_id}) — status: ${res.status}.`,
      );
      await loadRefunds();
    } catch (err) {
      if (!shouldPreserveIdempotencyKey(err)) {
        execKeyRef.current = null;
      }
      setErrorMsg(extractAdminError(err).message);
    } finally {
      execInFlightRef.current = false;
      setExecBusy(false);
    }
  };

  const handleManualConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTarget || manualInFlightRef.current) return;
    const arn = manualArn.trim();
    const reason = manualReason.trim();
    if (arn.length < 4 || reason.length < 3) {
      setErrorMsg('Bank Refund ARN and audit reason are required.');
      return;
    }

    const rid = manualTarget.id;
    const cfId = manualCfId.trim();
    const fingerprint = `${rid}:${arn}:${cfId}:${reason}`;
    if (!manualKeyRef.current || manualKeyRef.current.fingerprint !== fingerprint) {
      manualKeyRef.current = { fingerprint, key: crypto.randomUUID() };
    }

    manualInFlightRef.current = true;
    setManualBusy(true);
    setErrorMsg(null);
    try {
      const body: RefundManualBody = {
        ...(cfId ? { cf_refund_id: cfId } : {}),
        refund_arn: arn,
        reason,
      };
      await apiClient.post(
        `/refunds/${encodeURIComponent(rid)}/manual-confirm`,
        body,
        {
          staffAuth: true,
          idempotent: true,
          idempotencyKey: manualKeyRef.current.key,
        },
      );
      manualKeyRef.current = null;
      setManualTarget(null);
      setManualArn('');
      setManualCfId('');
      setNoticeMsg(`Manual ARN ${arn} recorded for ${manualTarget.display_code}.`);
      await loadRefunds();
    } catch (err) {
      if (!shouldPreserveIdempotencyKey(err)) {
        manualKeyRef.current = null;
      }
      setErrorMsg(extractAdminError(err).message);
    } finally {
      manualInFlightRef.current = false;
      setManualBusy(false);
    }
  };

  const handleDiscretionaryRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!discretionaryTarget || discInFlightRef.current) return;
    const cleanReason = discReason.trim();
    if (cleanReason.length < 5) {
      setErrorMsg('Discretionary refund reason must be at least 5 characters.');
      return;
    }
    const fingerprint = `${discretionaryTarget.id}:${discretionaryTarget.version}:${cleanReason}`;
    if (!discKeyRef.current || discKeyRef.current.fingerprint !== fingerprint) {
      discKeyRef.current = { fingerprint, key: crypto.randomUUID() };
    }

    discInFlightRef.current = true;
    setDiscBusy(true);
    setErrorMsg(null);
    try {
      const body: TransitionBody = {
        event: 'ADMIN_DISCRETIONARY_REFUND',
        expected_version: discretionaryTarget.version,
        reason: cleanReason,
      };
      await apiClient.post(
        `/orders/${encodeURIComponent(discretionaryTarget.id)}/transition`,
        body,
        {
          staffAuth: true,
          idempotent: true,
          idempotencyKey: discKeyRef.current.key,
        },
      );
      discKeyRef.current = null;
      setDiscretionaryTarget(null);
      setDiscReason('');
      setNoticeMsg(`Discretionary refund opened for order ${discretionaryTarget.display_code}.`);
      await loadRefunds();
    } catch (err) {
      if (!shouldPreserveIdempotencyKey(err)) {
        discKeyRef.current = null;
      }
      setErrorMsg(extractAdminError(err).message);
    } finally {
      discInFlightRef.current = false;
      setDiscBusy(false);
    }
  };

  const filteredRefunds = refunds.filter((r) => {
    const settled = isTerminalRefundStatus(r.status);
    if (statusFilter === 'SETTLED') return settled;
    if (statusFilter === 'ACTIONABLE') return !settled;
    return true;
  });

  if (loading && refunds.length === 0) {
    return (
      <div className="space-y-4">
        <SkeletonCard lines={4} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {pendingA7 ? (
        <PendingEndpointNotice
          endpoint="GET /api/refunds (A-7)"
          detail="Showing refunds extracted from recent #26 orders. You can also load any Order UUID directly below."
        />
      ) : null}
      {errorMsg ? <ErrorBanner message={errorMsg} /> : null}
      {noticeMsg ? (
        <div
          role="status"
          className="rounded-[10px] border border-veg-green/45 bg-prepaid-soft px-4 py-2.5 text-xs font-bold text-prepaid-green"
        >
          {noticeMsg}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-antique-gold/35 bg-crisp-white p-3.5 shadow-[var(--shadow-warm)] text-xs">
        <div className="flex flex-wrap gap-2">
          {(['ALL', 'ACTIONABLE', 'SETTLED'] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setStatusFilter(f)}
              className={`min-h-9 rounded-lg px-3 font-bold ${
                statusFilter === f
                  ? 'bg-dark-espresso text-champagne-gold'
                  : 'border border-antique-gold/40 bg-crisp-white text-dark-espresso'
              }`}
            >
              {f}
            </button>
          ))}
        </div>

        <form onSubmit={(e) => void handleInspectOrder(e)} className="flex flex-wrap gap-2">
          <input
            type="text"
            value={inspectOrderId}
            onChange={(e) => setInspectOrderId(e.target.value)}
            placeholder="Inspect Order UUID…"
            className="min-h-9 w-64 rounded-lg border border-antique-gold/50 px-3 font-mono"
          />
          <button
            type="submit"
            disabled={!inspectOrderId.trim()}
            className="min-h-9 rounded-lg border border-antique-gold bg-soft-cream px-3 font-bold text-dark-espresso disabled:opacity-50"
          >
            Load Order
          </button>
        </form>
      </div>

      <AdminSectionCard
        title={`Refunds Queue (${filteredRefunds.length})`}
        subtitle="Admin supports both STANDARD and INSTANT Cashfree execution (#33) plus manual ARN closure (#34)."
      >
        {filteredRefunds.length === 0 ? (
          <EmptyState
            title="No refunds in this view"
            description="Queued, gateway-timed-out, and settled refunds appear here automatically."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-antique-gold/30 bg-warm-ivory text-[11px] font-bold uppercase text-muted-ink">
                  <th className="p-2.5">Order Code</th>
                  <th className="p-2.5">Amount</th>
                  <th className="p-2.5">Reason</th>
                  <th className="p-2.5">Status</th>
                  <th className="p-2.5">Updated</th>
                  <th className="p-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredRefunds.map((r) => {
                  const settled = isTerminalRefundStatus(r.status);
                  return (
                    <tr key={r.id} className="border-b border-antique-gold/20">
                      <td className="p-2.5 font-mono font-bold text-dark-espresso">
                        {r.display_code}
                      </td>
                      <td className="p-2.5 font-extrabold text-burnt-brown tabular-nums">
                        {formatInr(r.amount_paise)}
                      </td>
                      <td className="p-2.5">
                        <span>{r.reason ?? '—'}</span>
                        {r.failure_reason ? (
                          <span className="block text-[11px] text-non-veg-red">
                            {r.failure_reason}
                          </span>
                        ) : null}
                      </td>
                      <td className="p-2.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                            settled
                              ? 'bg-prepaid-soft text-prepaid-green'
                              : r.status === 'REFUND_FAILED'
                                ? 'bg-danger-soft text-non-veg-red'
                                : 'bg-cod-fill text-rust-brown'
                          }`}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="p-2.5 tabular-nums text-muted-ink">
                        {formatIstDateTime(r.created_at)}
                      </td>
                      <td className="p-2.5 text-right space-x-1.5">
                        {!settled ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setExecTarget(r);
                                setExecSpeed('STANDARD');
                              }}
                              className="rounded bg-burnt-brown px-2.5 py-1 font-bold text-royal-ivory"
                            >
                              Execute PG (#33)
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setManualTarget(r);
                                setManualArn(r.refund_arn ?? '');
                                setManualCfId(r.cf_refund_id ?? '');
                              }}
                              className="rounded border border-antique-gold bg-soft-cream px-2.5 py-1 font-bold text-dark-espresso"
                            >
                              Manual ARN (#34)
                            </button>
                          </>
                        ) : (
                          <span className="inline-flex items-center rounded-full bg-prepaid-soft px-2.5 py-0.5 font-mono text-[11px] font-bold text-prepaid-green">
                            {r.refund_arn
                              ? `Confirmed ✓ · ARN ${r.refund_arn}`
                              : r.cf_refund_id
                                ? `Confirmed ✓ · ${r.cf_refund_id}`
                                : 'Confirmed ✓'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </AdminSectionCard>

      {refundableOrders.length > 0 ? (
        <AdminSectionCard
          title="Recent Prepaid Orders Eligible for Discretionary Refund (#28)"
          subtitle="Open an ADMIN_DISCRETIONARY_REFUND when compensating post-delivery quality issues."
        >
          <div className="space-y-2 text-xs">
            {refundableOrders.slice(0, 8).map((o) => (
              <div
                key={o.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-antique-gold/30 bg-warm-ivory/50 px-3 py-2"
              >
                <div>
                  <span className="font-mono font-bold text-dark-espresso">
                    {o.display_code}
                  </span>
                  <span className="ml-2 font-bold tabular-nums">
                    {formatInr(o.pricing.total_paise)}
                  </span>
                  <span className="ml-2 text-muted-ink">
                    {o.status} · {o.customer.name}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDiscretionaryTarget(o);
                    setDiscReason('');
                  }}
                  className="rounded border border-non-veg-red/50 bg-crisp-white px-3 py-1 font-bold text-non-veg-red"
                >
                  Open Discretionary Refund
                </button>
              </div>
            ))}
          </div>
        </AdminSectionCard>
      ) : null}

      {/* Execute PG Refund Modal (#33) */}
      {execTarget ? (
        <AdminModal
          title={`Execute Cashfree Refund — ${execTarget.display_code}`}
          subtitle={`Amount: ${formatInr(execTarget.amount_paise)} · Idempotent Class A mutation`}
          onClose={() => {
            if (!execBusy) setExecTarget(null);
          }}
        >
          <div className="space-y-4 text-xs">
            <div className="space-y-2">
              <label className="flex items-start gap-2 rounded-lg border border-antique-gold/40 p-3 cursor-pointer">
                <input
                  type="radio"
                  name="refundSpeed"
                  checked={execSpeed === 'STANDARD'}
                  onChange={() => setExecSpeed('STANDARD')}
                />
                <span>
                  <strong className="block">STANDARD (T+5–7 banking days, ₹0 Cashfree fee)</strong>
                  <span className="text-muted-ink">Recommended default for normal cancellations.</span>
                </span>
              </label>

              <label className="flex items-start gap-2 rounded-lg border border-antique-gold/40 p-3 cursor-pointer">
                <input
                  type="radio"
                  name="refundSpeed"
                  checked={execSpeed === 'INSTANT'}
                  onChange={() => setExecSpeed('INSTANT')}
                />
                <span>
                  <strong className="block">INSTANT (Admin-only expedited UPI refund)</strong>
                  <span className="text-muted-ink">Instant settlement for restaurant-fault escalations.</span>
                </span>
              </label>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={execBusy}
                onClick={() => setExecTarget(null)}
                className="min-h-10 rounded-lg border border-antique-gold/50 px-4 font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={execBusy}
                onClick={() => void handleExecuteRefund()}
                className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory"
              >
                {execBusy ? 'Sending to Cashfree…' : `Execute ${execSpeed} Refund`}
              </button>
            </div>
          </div>
        </AdminModal>
      ) : null}

      {/* Manual ARN Confirmation Modal (#34) */}
      {manualTarget ? (
        <AdminModal
          title={`Close Manual Cashfree Refund — ${manualTarget.display_code}`}
          subtitle={`Amount: ${formatInr(manualTarget.amount_paise)} · Records Bank ARN from Cashfree Merchant Dashboard`}
          onClose={() => {
            if (!manualBusy) setManualTarget(null);
          }}
        >
          <form onSubmit={(e) => void handleManualConfirm(e)} className="space-y-3 text-xs">
            <label className="block font-bold">
              Bank Refund ARN *
              <input
                type="text"
                required
                value={manualArn}
                onChange={(e) => setManualArn(e.target.value)}
                placeholder="e.g., ARN6344019"
                className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 font-mono"
              />
            </label>

            <label className="block font-bold">
              Cashfree Refund ID (optional)
              <input
                type="text"
                value={manualCfId}
                onChange={(e) => setManualCfId(e.target.value)}
                placeholder="cf_refund_..."
                className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 font-mono"
              />
            </label>

            <label className="block font-bold">
              Audit Reason *
              <input
                type="text"
                required
                value={manualReason}
                onChange={(e) => setManualReason(e.target.value)}
                className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2"
              />
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={manualBusy}
                onClick={() => setManualTarget(null)}
                className="min-h-10 rounded-lg border border-antique-gold/50 px-4 font-bold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={manualBusy}
                className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory"
              >
                {manualBusy ? 'Recording…' : 'Mark MANUAL_DASHBOARD_CONFIRMED'}
              </button>
            </div>
          </form>
        </AdminModal>
      ) : null}

      {/* Admin Discretionary Refund Modal (#28) */}
      {discretionaryTarget ? (
        <AdminModal
          title={`Discretionary Refund — ${discretionaryTarget.display_code}`}
          subtitle={`Order Total: ${formatInr(discretionaryTarget.pricing.total_paise)}`}
          onClose={() => {
            if (!discBusy) setDiscretionaryTarget(null);
          }}
        >
          <form onSubmit={(e) => void handleDiscretionaryRefund(e)} className="space-y-3 text-xs">
            <label className="block font-bold">
              Audit Reason (min 5 chars)
              <input
                type="text"
                required
                value={discReason}
                onChange={(e) => setDiscReason(e.target.value)}
                placeholder="e.g., Missing raita cup / Manager goodwill adjustment"
                className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={discBusy}
                onClick={() => setDiscretionaryTarget(null)}
                className="min-h-10 rounded-lg border border-antique-gold/50 px-4 font-bold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={discBusy}
                className="min-h-10 rounded-lg bg-non-veg-red px-4 font-bold text-crisp-white"
              >
                {discBusy ? 'Submitting…' : 'Create Discretionary Refund'}
              </button>
            </div>
          </form>
        </AdminModal>
      ) : null}
    </div>
  );
}
