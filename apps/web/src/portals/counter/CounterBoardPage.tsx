import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import type {
  DispatchableResponse,
  OrderDetail,
  PaginatedResponse,
  RiderChip,
} from '../../api/types';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useCounter } from './CounterContext';
import {
  elapsedSecondsSince,
  extractCounterError,
  formatInr,
  formatIstTime,
  formatMmSs,
} from './counterFormat';
import {
  CancelOrRejectModal,
  OrderDetailDrawer,
  OverrideOrFailureModal,
  RiderDispatchModal,
} from './CounterModals';

const ACTIVE_BOARD_STATUSES = [
  'ORDER_PLACED',
  'EXCEPTION_REVIEW',
  'KOT_SENT',
  'KOT_REJECT_REQUESTED',
  'KOT_ACCEPTED',
  'KOT_PREPARING',
  'KOT_PACKED',
  'DISPATCHED',
].join(',');

export function CounterBoardPage() {
  const { orderRevision, riderRevision, storeStatus, triggerBoardRefresh } = useCounter();

  const [orders, setOrders] = useState<OrderDetail[]>([]);
  const [riders, setRiders] = useState<DispatchableResponse>({ on_duty: [], off_duty: [] });
  const [loading, setLoading] = useState(true);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Modal states
  const [detailOrderId, setDetailOrderId] = useState<string | null>(null);
  const [cancelModal, setCancelModal] = useState<{
    order: OrderDetail;
    event: 'COUNTER_REJECT' | 'COUNTER_REJECT_EXCEPTION' | 'COUNTER_VERIFY_REJECT' | 'COUNTER_CANCEL_OVERRIDE';
  } | null>(null);
  const [dispatchModal, setDispatchModal] = useState<{
    order: OrderDetail;
    mode: 'dispatch' | 'reassign';
    initialOffDutyRider?: RiderChip | null;
  } | null>(null);
  const [overrideModal, setOverrideModal] = useState<{
    order: OrderDetail;
    mode: 'manual-override' | 'record-cash-override' | 'confirm-failed';
  } | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const loadBoard = useCallback(async (isInitial = false) => {
    if (isInitial) setLoading(true);
    try {
      const [ordersRes, ridersRes] = await Promise.all([
        apiClient.get<PaginatedResponse<OrderDetail>>(
          `/orders?status=${encodeURIComponent(ACTIVE_BOARD_STATUSES)}&limit=100`,
          { staffAuth: true },
        ),
        apiClient.get<DispatchableResponse>('/riders/dispatchable', { staffAuth: true }),
      ]);
      setOrders(ordersRes.data);
      setRiders(ridersRes);
      setErrorBox(null);
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      if (isInitial) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBoard(true);
  }, [loadBoard]);

  useEffect(() => {
    if (orderRevision > 0 || riderRevision > 0) {
      void loadBoard(false);
    }
  }, [orderRevision, riderRevision, loadBoard]);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg((cur) => (cur === msg ? null : cur)), 3500);
  };

  const runOrderTransition = async (
    order: OrderDetail,
    event:
      | 'COUNTER_ACCEPT'
      | 'COUNTER_APPROVE_EXCEPTION'
      | 'COUNTER_RESEND_KOT'
      | 'ASSIGN_RIDER_DISPATCH'
      | 'COUNTER_RESEND_OTP',
    extra?: { rider_id?: string },
  ) => {
    setActionBusyId(order.id);
    setErrorBox(null);
    try {
      const isAssignmentEvent = event === 'COUNTER_RESEND_OTP';
      const expectedVersion = isAssignmentEvent
        ? (order.assignment?.version ?? order.version)
        : order.version;

      await apiClient.post(
        `/orders/${order.id}/transition`,
        {
          event,
          expected_version: expectedVersion,
          ...extra,
        },
        { idempotent: true, staffAuth: true },
      );
      showToast(`${order.display_code}: ${event.replace(/_/g, ' ')}`);
      await loadBoard(false);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'VERSION_CONFLICT') {
        await loadBoard(false);
      }
      if (err instanceof ApiClientError && err.code === 'RIDER_OFF_DUTY') {
        const conflictRider =
          [...riders.on_duty, ...riders.off_duty].find((r) => r.rider_id === extra?.rider_id) ??
          null;
        setDispatchModal({
          order,
          mode: 'dispatch',
          initialOffDutyRider: conflictRider,
        });
      }
      setErrorBox(extractCounterError(err));
    } finally {
      setActionBusyId(null);
    }
  };

  const handleQuickReprint = async (
    order: OrderDetail,
    jobType: 'REPRINT' | 'KOT_REPRINT',
    targetRole: 'COUNTER_BILL' | 'KITCHEN_KOT',
  ) => {
    setActionBusyId(order.id);
    setErrorBox(null);
    try {
      await apiClient.post(
        `/orders/${order.id}/reprint`,
        { job_type: jobType, target_printer_role: targetRole },
        { idempotent: true, staffAuth: true },
      );
      showToast(`${order.display_code}: ${jobType} sent to ${targetRole}`);
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setActionBusyId(null);
    }
  };

  const handleQuickAssignChip = (order: OrderDetail, rider: RiderChip) => {
    void runOrderTransition(order, 'ASSIGN_RIDER_DISPATCH', { rider_id: rider.rider_id });
  };

  const incomingOrders = useMemo(
    () =>
      orders.filter((o) =>
        ['ORDER_PLACED', 'EXCEPTION_REVIEW', 'KOT_REJECT_REQUESTED'].includes(o.status),
      ),
    [orders],
  );

  const kitchenOrders = useMemo(
    () =>
      orders.filter((o) =>
        ['KOT_SENT', 'KOT_ACCEPTED', 'KOT_PREPARING', 'KOT_PACKED'].includes(o.status),
      ),
    [orders],
  );

  const dispatchedOrders = useMemo(
    () => orders.filter((o) => o.status === 'DISPATCHED'),
    [orders],
  );

  return (
    <div className="space-y-3">
      {toastMsg ? (
        <div
          role="status"
          className="rounded bg-dark-espresso px-3 py-2 text-xs font-bold text-champagne-gold"
        >
          {toastMsg}
        </div>
      ) : null}

      {errorBox ? (
        <ErrorBanner
          code={errorBox.code}
          message={errorBox.message}
          onRetry={() => void loadBoard(false)}
        />
      ) : null}

      {loading ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <SkeletonCard lines={4} />
          <SkeletonCard lines={4} />
          <SkeletonCard lines={4} />
        </div>
      ) : orders.length === 0 ? (
        <EmptyState
          title="No active orders — Ready for rush"
          description={
            storeStatus && !storeStatus.checkout_allowed
              ? `Store is currently ${storeStatus.state}.`
              : 'New incoming online orders will chime and appear automatically via SSE.'
          }
          actionLabel="Refresh Board"
          onAction={() => void loadBoard(false)}
        />
      ) : (
        <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-3">
          {/* COL 1: Incoming & Exceptions */}
          <section className="space-y-2.5">
            <header className="flex items-center justify-between rounded border border-antique-gold/30 bg-soft-cream px-3 py-2">
              <h2 className="m-0 text-sm font-extrabold text-dark-espresso tabular-nums">
                Incoming Queue ({incomingOrders.length})
              </h2>
              <span className="text-[11px] font-bold text-muted-ink">ACCEPT / REVIEW</span>
            </header>

            {incomingOrders.map((order) => {
              const ageSec = elapsedSecondsSince(order.created_at, nowMs);
              const isRed = ageSec >= 300;
              const isAmber = ageSec >= 180 && !isRed;
              const isException = order.status === 'EXCEPTION_REVIEW';
              const isKotRejectReq = order.status === 'KOT_REJECT_REQUESTED';

              return (
                <article
                  key={order.id}
                  className={`rounded-[10px] border border-antique-gold/35 bg-crisp-white p-3 space-y-2.5 ${
                    isRed || isException
                      ? 'border-t-[3px] border-t-non-veg-red'
                      : isAmber
                        ? 'border-t-[3px] border-t-cod-orange'
                        : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setDetailOrderId(order.id)}
                      className="text-left text-sm font-extrabold text-dark-espresso underline decoration-antique-gold/50 tabular-nums"
                    >
                      {order.display_code} · {order.area_tag}
                    </button>
                    <span
                      className={`text-xs font-extrabold tabular-nums ${
                        isRed ? 'text-non-veg-red' : isAmber ? 'text-cod-orange' : 'text-muted-ink'
                      }`}
                    >
                      {formatMmSs(ageSec)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-extrabold tabular-nums ${
                        order.payment_mode === 'PREPAID'
                          ? 'bg-veg-green text-crisp-white'
                          : 'cod-hatch border border-rust-brown bg-cod-fill text-dark-espresso'
                      }`}
                    >
                      {order.payment_mode} {formatInr(order.pricing.total_paise)}
                    </span>
                    {isException ? (
                      <span className="rounded bg-non-veg-red px-2 py-0.5 text-[11px] font-extrabold text-crisp-white">
                        EXCEPTION_REVIEW
                      </span>
                    ) : null}
                    {isKotRejectReq ? (
                      <span className="rounded bg-cod-orange px-2 py-0.5 text-[11px] font-extrabold text-crisp-white">
                        KOT_REJECT_REQUESTED
                      </span>
                    ) : null}
                  </div>

                  {order.exception_reasons.length > 0 ? (
                    <p className="m-0 rounded bg-danger-soft px-2 py-1 text-[11px] font-bold text-non-veg-red">
                      {order.exception_reasons.join(', ')}
                    </p>
                  ) : null}

                  <p className="m-0 text-xs font-medium text-dark-espresso">
                    {order.items
                      .map(
                        (it) =>
                          `${it.qty}× ${it.name}${
                            it.variant_label !== 'Standard' ? ` [${it.variant_label}]` : ''
                          }`,
                      )
                      .join(', ')}
                  </p>

                  {order.special_instructions ? (
                    <p className="m-0 rounded bg-warm-ivory px-2 py-1 text-[11px] font-semibold text-rust-brown">
                      Note: {order.special_instructions}
                    </p>
                  ) : null}

                  <div className="flex flex-wrap gap-2 pt-1">
                    {order.status === 'ORDER_PLACED' ? (
                      <>
                        <button
                          type="button"
                          disabled={actionBusyId === order.id}
                          onClick={() => void runOrderTransition(order, 'COUNTER_ACCEPT')}
                          className="min-h-9 flex-1 rounded bg-burnt-brown px-3 py-1.5 text-xs font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-50"
                        >
                          Accept &amp; Print KOT
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyId === order.id}
                          onClick={() => setCancelModal({ order, event: 'COUNTER_REJECT' })}
                          className="min-h-9 rounded border border-antique-gold/60 px-3 py-1.5 text-xs font-bold text-dark-espresso hover:bg-soft-cream"
                        >
                          Reject
                        </button>
                      </>
                    ) : isException ? (
                      <>
                        <button
                          type="button"
                          disabled={actionBusyId === order.id}
                          onClick={() => void runOrderTransition(order, 'COUNTER_APPROVE_EXCEPTION')}
                          className="min-h-9 flex-1 rounded bg-burnt-brown px-3 py-1.5 text-xs font-bold text-royal-ivory hover:bg-burnt-brown-hover"
                        >
                          Approve &amp; Print KOT
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyId === order.id}
                          onClick={() =>
                            setCancelModal({ order, event: 'COUNTER_REJECT_EXCEPTION' })
                          }
                          className="min-h-9 rounded bg-non-veg-red px-3 py-1.5 text-xs font-bold text-crisp-white"
                        >
                          Reject &amp; Refund
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={actionBusyId === order.id}
                          onClick={() => void runOrderTransition(order, 'COUNTER_RESEND_KOT')}
                          className="min-h-9 flex-1 rounded bg-burnt-brown px-3 py-1.5 text-xs font-bold text-royal-ivory"
                        >
                          Resend to Kitchen
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyId === order.id}
                          onClick={() => setCancelModal({ order, event: 'COUNTER_VERIFY_REJECT' })}
                          className="min-h-9 rounded bg-non-veg-red px-3 py-1.5 text-xs font-bold text-crisp-white"
                        >
                          Verify Reject
                        </button>
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </section>

          {/* COL 2: Kitchen / Preparing + Direct 1-Tap Dispatch (Decision 3A) */}
          <section className="space-y-2.5">
            <header className="flex items-center justify-between rounded border border-antique-gold/30 bg-soft-cream px-3 py-2">
              <h2 className="m-0 text-sm font-extrabold text-dark-espresso tabular-nums">
                Kitchen / Preparing ({kitchenOrders.length})
              </h2>
              <span className="text-[11px] font-bold text-muted-ink">1-TAP DISPATCH</span>
            </header>

            {kitchenOrders.map((order) => {
              const canDispatch =
                order.status === 'KOT_PREPARING' || order.status === 'KOT_PACKED';

              return (
                <article
                  key={order.id}
                  className={`rounded-[10px] border border-antique-gold/35 bg-crisp-white p-3 space-y-2.5 ${
                    order.kot_emergency_flagged ? 'border-t-[3px] border-t-non-veg-red' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setDetailOrderId(order.id)}
                      className="text-left text-sm font-extrabold text-dark-espresso underline decoration-antique-gold/50 tabular-nums"
                    >
                      {order.display_code} · {order.area_tag}
                    </button>
                    <span className="rounded bg-warm-ivory px-2 py-0.5 text-[11px] font-bold text-dark-espresso tabular-nums">
                      {order.kot_printed_at
                        ? `KOT ${formatIstTime(order.kot_printed_at)} ✓`
                        : order.status}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-extrabold tabular-nums ${
                        order.payment_mode === 'PREPAID'
                          ? 'bg-veg-green text-crisp-white'
                          : 'cod-hatch border border-rust-brown bg-cod-fill text-dark-espresso'
                      }`}
                    >
                      {order.payment_mode} {formatInr(order.pricing.total_paise)}
                    </span>
                    {order.kot_emergency_flagged ? (
                      <span className="rounded bg-non-veg-red px-2 py-0.5 text-[11px] font-extrabold text-crisp-white">
                        KOT_EMERGENCY_FLAGGED
                      </span>
                    ) : null}
                  </div>

                  <p className="m-0 text-xs font-medium text-dark-espresso">
                    {order.items
                      .map(
                        (it) =>
                          `${it.qty}× ${it.name}${
                            it.variant_label !== 'Standard' ? ` [${it.variant_label}]` : ''
                          }`,
                      )
                      .join(', ')}
                  </p>

                  {/* 1-Tap On-Duty Rider Dispatch Chips */}
                  {canDispatch ? (
                    <div className="rounded border border-antique-gold/30 bg-royal-ivory p-2 space-y-1.5">
                      <span className="block text-[11px] font-bold text-muted-ink">
                        Assign Rider &amp; Print Bill:
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {riders.on_duty.map((r) => {
                          const full = r.active_bags >= 5;
                          return (
                            <button
                              key={r.rider_id}
                              type="button"
                              disabled={full || actionBusyId === order.id}
                              onClick={() => handleQuickAssignChip(order, r)}
                              className={`min-h-8 rounded px-2.5 py-1 text-[11px] font-bold tabular-nums ${
                                full
                                  ? 'bg-warm-ivory text-muted-ink cursor-not-allowed'
                                  : 'bg-burnt-brown text-royal-ivory hover:bg-burnt-brown-hover'
                              }`}
                            >
                              {r.name} ({r.active_bags}
                              {full ? ' FULL' : r.active_bags >= 4 ? ' ⚠' : ''})
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          onClick={() => setDispatchModal({ order, mode: 'dispatch' })}
                          className="min-h-8 rounded border border-burnt-brown bg-crisp-white px-2.5 py-1 text-[11px] font-bold text-burnt-brown hover:bg-soft-cream"
                        >
                          {riders.on_duty.length === 0 ? '0 On-Duty — Pick Rider' : 'All Riders…'}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-antique-gold/25 pt-2 text-[11px]">
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={actionBusyId === order.id}
                        onClick={() => void handleQuickReprint(order, 'KOT_REPRINT', 'KITCHEN_KOT')}
                        className="font-bold text-burnt-brown underline"
                      >
                        Reprint KOT
                      </button>
                      <button
                        type="button"
                        disabled={actionBusyId === order.id}
                        onClick={() => void handleQuickReprint(order, 'KOT_REPRINT', 'COUNTER_BILL')}
                        className="font-bold text-rust-brown underline"
                      >
                        E26 Counter KOT
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCancelModal({ order, event: 'COUNTER_CANCEL_OVERRIDE' })}
                      className="font-bold text-non-veg-red underline"
                    >
                      Cancel Override
                    </button>
                  </div>
                </article>
              );
            })}
          </section>

          {/* COL 3: Out for Delivery (DISPATCHED) */}
          <section className="space-y-2.5">
            <header className="flex items-center justify-between rounded border border-antique-gold/30 bg-soft-cream px-3 py-2">
              <h2 className="m-0 text-sm font-extrabold text-dark-espresso tabular-nums">
                Out for Delivery ({dispatchedOrders.length})
              </h2>
              <span className="text-[11px] font-bold text-muted-ink">DISPATCHED</span>
            </header>

            {dispatchedOrders.map((order) => {
              const assignStatus = order.assignment?.status ?? 'ASSIGNED';
              const isFailureReq = assignStatus === 'FAILURE_REQUESTED';
              const isOtpLocked = assignStatus === 'OTP_LOCKED';

              return (
                <article
                  key={order.id}
                  className={`rounded-[10px] border border-antique-gold/35 bg-crisp-white p-3 space-y-2.5 ${
                    isFailureReq || isOtpLocked ? 'border-t-[3px] border-t-non-veg-red' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setDetailOrderId(order.id)}
                      className="text-left text-sm font-extrabold text-dark-espresso underline decoration-antique-gold/50 tabular-nums"
                    >
                      {order.display_code} · {order.area_tag}
                    </button>
                    <span className="text-[11px] font-bold text-muted-ink tabular-nums">
                      {formatIstTime(order.updated_at)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-extrabold tabular-nums ${
                        order.payment_mode === 'PREPAID'
                          ? 'bg-veg-green text-crisp-white'
                          : 'cod-hatch border border-rust-brown bg-cod-fill text-dark-espresso'
                      }`}
                    >
                      {order.payment_mode} {formatInr(order.pricing.total_paise)}
                    </span>
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                        isFailureReq || isOtpLocked
                          ? 'bg-non-veg-red text-crisp-white'
                          : 'bg-soft-cream text-dark-espresso'
                      }`}
                    >
                      {assignStatus}
                    </span>
                  </div>

                  {order.assignment ? (
                    <p className="m-0 text-xs font-bold text-dark-espresso tabular-nums">
                      Rider: {order.assignment.rider_name} ({order.assignment.rider_phone_e164})
                    </p>
                  ) : null}

                  <div className="flex flex-wrap gap-1.5 pt-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setDispatchModal({ order, mode: 'reassign' })}
                      className="min-h-8 rounded border border-antique-gold px-2.5 py-1 font-bold hover:bg-soft-cream"
                    >
                      Reassign (E5)
                    </button>
                    <button
                      type="button"
                      disabled={actionBusyId === order.id}
                      onClick={() => void runOrderTransition(order, 'COUNTER_RESEND_OTP')}
                      className="min-h-8 rounded border border-antique-gold px-2.5 py-1 font-bold hover:bg-soft-cream"
                    >
                      Resend PIN
                    </button>
                    <button
                      type="button"
                      disabled={actionBusyId === order.id}
                      onClick={() => void handleQuickReprint(order, 'REPRINT', 'COUNTER_BILL')}
                      className="min-h-8 rounded border border-antique-gold px-2.5 py-1 font-bold hover:bg-soft-cream"
                    >
                      Reprint Bill
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setOverrideModal({
                          order,
                          mode:
                            order.payment_mode === 'COD'
                              ? 'record-cash-override'
                              : 'manual-override',
                        })
                      }
                      className="min-h-8 rounded bg-burnt-brown px-2.5 py-1 font-bold text-royal-ivory"
                    >
                      Voice Override
                    </button>
                    {isFailureReq ? (
                      <button
                        type="button"
                        onClick={() => setOverrideModal({ order, mode: 'confirm-failed' })}
                        className="min-h-8 rounded bg-non-veg-red px-2.5 py-1 font-bold text-crisp-white"
                      >
                        Confirm Delivery Failed
                      </button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </section>
        </div>
      )}

      {detailOrderId ? (
        <OrderDetailDrawer
          orderId={detailOrderId}
          onClose={() => setDetailOrderId(null)}
          onOrderChanged={() => void loadBoard(false)}
        />
      ) : null}

      {cancelModal ? (
        <CancelOrRejectModal
          order={cancelModal.order}
          event={cancelModal.event}
          onClose={() => setCancelModal(null)}
          onDone={() => void loadBoard(false)}
        />
      ) : null}

      {dispatchModal ? (
        <RiderDispatchModal
          order={dispatchModal.order}
          mode={dispatchModal.mode}
          riders={riders}
          initialOffDutyRider={dispatchModal.initialOffDutyRider}
          onClose={() => setDispatchModal(null)}
          onDone={() => void loadBoard(false)}
          onRidersChanged={triggerBoardRefresh}
        />
      ) : null}

      {overrideModal ? (
        <OverrideOrFailureModal
          order={overrideModal.order}
          mode={overrideModal.mode}
          onClose={() => setOverrideModal(null)}
          onDone={() => void loadBoard(false)}
        />
      ) : null}
    </div>
  );
}
