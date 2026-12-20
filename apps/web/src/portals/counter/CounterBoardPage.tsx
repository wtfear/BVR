// The order board: new orders, the kitchen, and what is out for delivery. Side by side on the Counter PC, one under the
// other on a phone, new orders first.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import type { DispatchableResponse, OrderDetail, PaginatedResponse, RiderChip } from '../../api/types';
import { btn, Done, Pill } from '../../components/staff/ui';
import { plain } from '../../components/staff/words';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { notify } from '../../components/ui/notify';
import { useCounter } from './CounterContext';
import { elapsedSecondsSince, extractCounterError, formatInr, formatIstTime, formatMmSs } from './counterFormat';
import { useAdminConfirm } from './adminConfirm';
import { CancelOrRejectModal, notStarted, OrderDetailDrawer, OverrideOrFailureModal, RiderDispatchModal, type CancelEvent } from './CounterModals';

const NEW_STATUSES = ['ORDER_PLACED', 'EXCEPTION_REVIEW', 'KOT_REJECT_REQUESTED'];
const KITCHEN_STATUSES = ['KOT_SENT', 'KOT_ACCEPTED', 'KOT_PREPARING', 'KOT_PACKED'];
const BOARD = [...NEW_STATUSES, ...KITCHEN_STATUSES, 'DISPATCHED'].join(',');

type BoardEvent = 'COUNTER_ACCEPT' | 'COUNTER_APPROVE_EXCEPTION' | 'COUNTER_RESEND_KOT' | 'ASSIGN_RIDER_DISPATCH' | 'COUNTER_RESEND_OTP';
/** BD-154: what the Admin is asked to confirm. */
const ASK_WORDS: Record<BoardEvent, string> = {
  COUNTER_ACCEPT: 'accept and send to the kitchen?',
  COUNTER_APPROVE_EXCEPTION: 'approve and send to the kitchen?',
  COUNTER_RESEND_KOT: 'send to the kitchen again?',
  ASSIGN_RIDER_DISPATCH: 'give to the rider',
  COUNTER_RESEND_OTP: 'send the delivery code to the customer again?',
};

const DONE_WORDS: Record<BoardEvent, string> = {
  COUNTER_ACCEPT: 'accepted and sent to the kitchen.',
  COUNTER_APPROVE_EXCEPTION: 'approved and sent to the kitchen.',
  COUNTER_RESEND_KOT: 'sent to the kitchen again.',
  ASSIGN_RIDER_DISPATCH: 'given to the rider. The bill is printing.',
  COUNTER_RESEND_OTP: 'delivery code sent to the customer again.',
};

/** Riders carry at most 5 orders (C1 dispatch guard); from 4 on the board warns. */
export function riderLabel(r: RiderChip): string {
  return r.active_bags >= 5 ? `${r.name} (full)` : `${r.name} (${r.active_bags})`;
}

export const itemsLine = (order: OrderDetail) =>
  order.items.map((it) => `${it.qty} × ${it.name}${it.variant_label === 'Standard' ? '' : ` (${it.variant_label})`}${it.note ? ` (${it.note})` : ''}`).join(', '); // BD-143/BD-144

function OrderCard({ order, right, urgent, pills, onOpen, children }: {
  order: OrderDetail;
  right: ReactNode;
  urgent?: 'red' | 'amber' | undefined;
  pills?: ReactNode;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <article
      className={`space-y-2.5 rounded-[12px] border border-antique-gold/40 bg-crisp-white p-3 ${
        urgent === 'red' ? 'border-t-4 border-t-non-veg-red' : urgent === 'amber' ? 'border-t-4 border-t-cod-orange' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={onOpen} className="min-h-11 min-w-0 text-left text-base font-bold break-words underline decoration-antique-gold/60 tabular-nums">
          {order.display_code} · {order.area_tag}
        </button>
        <span className="shrink-0 text-sm font-bold tabular-nums">{right}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-bold tabular-nums ${
            payment(order).paid ? 'bg-veg-green text-crisp-white' : 'border border-rust-brown bg-cod-fill text-dark-espresso'
          }`}
        >
          {payment(order).label}
        </span>
        {pills}
      </div>
      <p className="text-sm">{itemsLine(order)}</p>
      {order.special_instructions ? <p className="rounded-lg bg-warm-ivory px-2.5 py-1.5 text-sm font-semibold text-rust-brown">Note: {order.special_instructions}</p> : null}
      {children}
    </article>
  );
}

/**
 * BD-138 h (owner, 19 Dec 2026): what the Counter must know about the money at a glance. A paid order (online, cash
 * already with the rider, or UPI at the door) never mentions collecting; an unpaid cash order says how much to collect.
 */
/** BD-139: the rider has the bag but has not tapped "Start delivery" for 5 minutes or more. */
export const RIDER_START_LIMIT_MS = 5 * 60_000;

/** Whole minutes since the rider got the bag when they are late to start, else null. Only before the doorstep steps. */
export function riderLateMinutes(order: OrderDetail, nowMs: number): number | null {
  const a = order.assignment;
  if (!a || a.status !== 'ASSIGNED' || a.started_at) return null;
  const waited = nowMs - Date.parse(a.assigned_at);
  return Number.isFinite(waited) && waited >= RIDER_START_LIMIT_MS ? Math.floor(waited / 60_000) : null;
}

export function payment(order: OrderDetail): { label: string; paid: boolean; cashDue: boolean } {
  const total = formatInr(order.pricing.total_paise);
  if (order.payment_mode !== 'COD') return { label: `Paid online ${total}`, paid: true, cashDue: false };
  switch (order.cod?.status ?? 'UNCOLLECTED') {
    case 'CASH_COLLECTED':
    case 'HANDED_OVER_TO_COUNTER':
      return { label: `Cash collected by rider ${total}`, paid: true, cashDue: false };
    case 'UPI_CONFIRMED':
    case 'SETTLED_VIA_PG':
      return { label: `Paid by UPI ${total}`, paid: true, cashDue: false };
    case 'UPI_QR_PENDING':
      return { label: `Customer paying by UPI ${total}`, paid: false, cashDue: false };
    case 'VOIDED_ON_FAILURE':
      return { label: `Not paid ${total}`, paid: false, cashDue: false };
    default:
      return { label: `Collect ${total} cash`, paid: false, cashDue: true };
  }
}

function Column({ title, count, empty, children }: { title: string; count: number; empty: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 space-y-2.5">
      <h2 className="rounded-lg border border-antique-gold/35 bg-soft-cream px-3 py-2 font-sans text-base font-bold tabular-nums">
        {title} ({count})
      </h2>
      {count === 0 ? <p className="px-3 text-[13px] text-muted-ink">{empty}</p> : children}
    </section>
  );
}

export function CounterBoardPage() {
  const sure = useAdminConfirm(); // BD-154
  const { orderRevision, riderRevision, storeStatus, triggerBoardRefresh } = useCounter();
  const [orders, setOrders] = useState<OrderDetail[]>([]);
  const [riders, setRiders] = useState<DispatchableResponse>({ on_duty: [], off_duty: [] });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const warnedLate = useRef(new Set<string>()); // BD-139: one notice per bag

  const [detailId, setDetailId] = useState<string | null>(null);
  const [cancel, setCancel] = useState<{ order: OrderDetail; event: CancelEvent } | null>(null);
  const [dispatch, setDispatch] = useState<{ order: OrderDetail; mode: 'dispatch' | 'reassign'; offDuty?: RiderChip | null } | null>(null);
  const [override, setOverride] = useState<{ order: OrderDetail; mode: 'manual-override' | 'record-cash-override' | 'confirm-failed' } | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(null), 4000);
    return () => window.clearTimeout(timer);
  }, [done]);

  const load = useCallback(async () => {
    try {
      const [ordersRes, ridersRes] = await Promise.all([
        apiClient.get<PaginatedResponse<OrderDetail>>(`/orders?status=${encodeURIComponent(BOARD)}&limit=100`, { staffAuth: true }),
        apiClient.get<DispatchableResponse>('/riders/dispatchable', { staffAuth: true }),
      ]);
      setOrders(ordersRes.data);
      setRiders(ridersRes);
      setError(null);
    } catch (err) {
      setError(extractCounterError(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, orderRevision, riderRevision]);

  const send = async (order: OrderDetail, event: BoardEvent, rider?: RiderChip) => {
    if (!(await sure(`${order.display_code}: ${ASK_WORDS[event]}${rider ? ` ${rider.name}` : ''}`))) return; // BD-154
    setBusyId(order.id);
    setError(null);
    try {
      await apiClient.post(
        `/orders/${order.id}/transition`,
        {
          event,
          expected_version: event === 'COUNTER_RESEND_OTP' ? (order.assignment?.version ?? order.version) : order.version,
          ...(rider ? { rider_id: rider.rider_id } : {}),
        },
        { idempotent: true, staffAuth: true },
      );
      setDone(`${order.display_code}: ${DONE_WORDS[event]}`);
      await load();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'VERSION_CONFLICT') await load();
      if (err instanceof ApiClientError && err.code === 'RIDER_OFF_DUTY') setDispatch({ order, mode: 'dispatch', offDuty: rider ?? null });
      setError(extractCounterError(err).message);
    } finally {
      setBusyId(null);
    }
  };

  const print = async (order: OrderDetail, job: 'REPRINT' | 'KOT_REPRINT', printer: 'COUNTER_BILL' | 'KITCHEN_KOT') => {
    setBusyId(order.id);
    setError(null);
    try {
      await apiClient.post(`/orders/${order.id}/reprint`, { job_type: job, target_printer_role: printer }, { idempotent: true, staffAuth: true });
      setDone(`${order.display_code}: ${job === 'REPRINT' ? 'bill' : 'kitchen slip'} sent to the ${plain(printer).toLowerCase()}.`);
    } catch (err) {
      setError(extractCounterError(err).message);
    } finally {
      setBusyId(null);
    }
  };

  const fresh = orders.filter((o) => NEW_STATUSES.includes(o.status));
  const kitchen = orders.filter((o) => KITCHEN_STATUSES.includes(o.status));
  const out = orders.filter((o) => o.status === 'DISPATCHED');
  const lateFor = (o: OrderDetail) => riderLateMinutes(o, nowMs);

  // BD-139: tell the Counter once when a rider has not tapped "Start delivery" 5 minutes after getting the bag.
  useEffect(() => {
    for (const o of out) {
      const late = lateFor(o);
      if (late === null || !o.assignment || warnedLate.current.has(o.assignment.id)) continue;
      warnedLate.current.add(o.assignment.id);
      notify('counter', {
        id: `rider-late-${o.assignment.id}`,
        tone: 'warn',
        title: `Rider hasn’t started: ${o.display_code}`,
        body: `${o.assignment.rider_name} got this order ${late} min ago. Call them, or change the rider.`,
        href: '/counter',
      });
    }
  });

  return (
    <div className="space-y-3">
      {done ? <div className="sticky top-2 z-20"><Done>{done}</Done></div> : null}
      {error ? <div className="sticky top-2 z-20"><ErrorBanner message={error} onRetry={() => void load()} /></div> : null}

      {loading ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <SkeletonCard lines={4} />
          <SkeletonCard lines={4} />
          <SkeletonCard lines={4} />
        </div>
      ) : orders.length === 0 ? (
        error ? null : (
          <EmptyState
            title="No orders right now"
            description={storeStatus && !storeStatus.checkout_allowed ? 'The shop is closed. Orders show here when it opens.' : 'New orders show here by themselves.'}
            actionLabel="Refresh"
            onAction={() => void load()}
          />
        )
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3 lg:gap-3">
          <Column title="New orders" count={fresh.length} empty="No new orders.">
            {fresh.map((o) => {
              const age = elapsedSecondsSince(o.created_at, nowMs);
              const toCheck = o.status !== 'ORDER_PLACED';
              const urgent = age >= 300 || o.status === 'EXCEPTION_REVIEW' ? 'red' : age >= 180 ? 'amber' : undefined;
              const busy = busyId === o.id;
              return (
                <OrderCard
                  key={o.id}
                  order={o}
                  urgent={urgent}
                  right={<span title="Waiting time" className={urgent === 'red' ? 'text-non-veg-red' : 'text-dark-espresso'}>{formatMmSs(age)}</span>}
                  pills={toCheck ? <Pill tone="bad">{plain(o.status)}</Pill> : null}
                  onOpen={() => setDetailId(o.id)}
                >
                  {o.exception_reasons.length > 0 ? (
                    <p className="rounded-lg bg-danger-soft px-2.5 py-1.5 text-sm font-bold text-non-veg-red">{o.exception_reasons.map(plain).join(' · ')}</p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    {o.status === 'ORDER_PLACED' ? (
                      <>
                        <button type="button" disabled={busy} onClick={() => void send(o, 'COUNTER_ACCEPT')} className={`${btn.primary} flex-1`}>Accept and print</button>
                        <button type="button" disabled={busy} onClick={() => setCancel({ order: o, event: 'COUNTER_REJECT' })} className={btn.softDanger}>Reject</button>
                      </>
                    ) : o.status === 'EXCEPTION_REVIEW' ? (
                      <>
                        <button type="button" disabled={busy} onClick={() => void send(o, 'COUNTER_APPROVE_EXCEPTION')} className={`${btn.primary} flex-1`}>Approve and print</button>
                        <button type="button" disabled={busy} onClick={() => setCancel({ order: o, event: 'COUNTER_REJECT_EXCEPTION' })} className={btn.softDanger}>Reject and refund</button>
                      </>
                    ) : (
                      <>
                        <button type="button" disabled={busy} onClick={() => void send(o, 'COUNTER_RESEND_KOT')} className={`${btn.primary} flex-1`}>Send to kitchen again</button>
                        <button type="button" disabled={busy} onClick={() => setCancel({ order: o, event: 'COUNTER_VERIFY_REJECT' })} className={btn.softDanger}>Cancel order</button>
                      </>
                    )}
                  </div>
                </OrderCard>
              );
            })}
          </Column>

          <Column title="In the kitchen" count={kitchen.length} empty="Nothing in the kitchen.">
            {kitchen.map((o) => {
              const busy = busyId === o.id;
              return (
                <OrderCard
                  key={o.id}
                  order={o}
                  urgent={o.kot_emergency_flagged ? 'red' : undefined}
                  right={<span className="text-[13px] text-muted-ink">{o.kot_printed_at ? `Printed ${formatIstTime(o.kot_printed_at)}` : plain(o.status)}</span>}
                  pills={o.kot_emergency_flagged ? <Pill tone="bad">Urgent: call the kitchen</Pill> : null}
                  onOpen={() => setDetailId(o.id)}
                >
                  {o.status === 'KOT_PREPARING' || o.status === 'KOT_PACKED' ? (
                    <div className="space-y-2 rounded-lg border border-antique-gold/35 bg-royal-ivory p-2.5">
                      <p className="text-[13px] font-bold">
                        {riders.on_duty.length === 0 ? 'No rider is on duty.' : 'Give to a rider (the bill prints):'}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {riders.on_duty.map((r) => (
                          <button key={r.rider_id} type="button" disabled={r.active_bags >= 5 || busy} onClick={() => void send(o, 'ASSIGN_RIDER_DISPATCH', r)} className={btn.primary}>
                            {riderLabel(r)}
                          </button>
                        ))}
                        <button type="button" onClick={() => setDispatch({ order: o, mode: 'dispatch' })} className={btn.secondary}>
                          {riders.on_duty.length === 0 ? 'Choose a rider' : 'More riders'}
                        </button>
                      </div>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={busy} onClick={() => void print(o, 'KOT_REPRINT', 'KITCHEN_KOT')} className={btn.secondary}>Print kitchen slip</button>
                    <button type="button" onClick={() => setCancel({ order: o, event: 'COUNTER_CANCEL_OVERRIDE' })} className={btn.softDanger}>Cancel order</button>
                  </div>
                </OrderCard>
              );
            })}
          </Column>

          <Column title="Out for delivery" count={out.length} empty="No order is on the way.">
            {out.map((o) => {
              const busy = busyId === o.id;
              const at = o.assignment?.status ?? 'ASSIGNED';
              const failing = at === 'FAILURE_REQUESTED';
              const late = lateFor(o);
              const problem = failing || at === 'OTP_LOCKED' || late !== null;
              return (
                <OrderCard
                  key={o.id}
                  order={o}
                  urgent={problem ? 'red' : undefined}
                  right={<span className="text-[13px] text-muted-ink">{formatIstTime(o.updated_at)}</span>}
                  pills={<Pill tone={problem ? 'bad' : 'quiet'}>{plain(at)}</Pill>}
                  onOpen={() => setDetailId(o.id)}
                >
                  {o.assignment ? (
                    <p className="text-sm">
                      Rider: <strong>{o.assignment.rider_name}</strong> ·{' '}
                      <a href={`tel:${o.assignment.rider_phone_e164}`} className="inline-flex min-h-11 items-center font-bold text-burnt-brown tabular-nums">{o.assignment.rider_phone_e164}</a>
                    </p>
                  ) : null}
                  {late !== null ? (
                    <p role="status" className="text-sm font-bold text-non-veg-red">Rider hasn’t started ({late} min)</p>
                  ) : at === 'ASSIGNED' && o.assignment?.started_at ? (
                    <p className="text-sm font-semibold text-veg-green">Rider started {formatIstTime(o.assignment.started_at)}</p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    {failing ? (
                      <button type="button" onClick={() => setOverride({ order: o, mode: 'confirm-failed' })} className={btn.danger}>Not delivered</button>
                    ) : null}
                    {o.payment_mode === 'COD' && o.cod?.status === 'UPI_QR_PENDING' ? (
                      <span className="inline-flex min-h-11 items-center text-sm font-semibold">Waiting for the customer’s UPI payment</span>
                    ) : (
                      // C1:L353 records cash only while it is uncollected; once paid, C1:L352 / BD-03 just complete the delivery
                      <button type="button" onClick={() => setOverride({ order: o, mode: payment(o).cashDue ? 'record-cash-override' : 'manual-override' })} className={btn.primary}>
                        Mark delivered
                      </button>
                    )}
                    {/* BD-152: before Start delivery, changing the rider is the likely next step */}
                    <button type="button" onClick={() => setDispatch({ order: o, mode: 'reassign' })} className={notStarted(o) ? btn.primary : btn.secondary}>Change rider</button>
                    <button type="button" disabled={busy} onClick={() => void send(o, 'COUNTER_RESEND_OTP')} className={btn.secondary}>Send code again</button>
                    <button type="button" disabled={busy} onClick={() => void print(o, 'REPRINT', 'COUNTER_BILL')} className={btn.secondary}>Print bill</button>
                  </div>
                </OrderCard>
              );
            })}
          </Column>
        </div>
      )}

      {detailId ? (
        <OrderDetailDrawer orderId={detailId} onClose={() => setDetailId(null)} onChangeRider={(o) => { setDetailId(null); setDispatch({ order: o, mode: 'reassign' }); }} />
      ) : null}
      {cancel ? <CancelOrRejectModal order={cancel.order} event={cancel.event} onClose={() => setCancel(null)} onDone={() => void load()} /> : null}
      {dispatch ? (
        <RiderDispatchModal
          order={dispatch.order}
          mode={dispatch.mode}
          riders={riders}
          initialOffDutyRider={dispatch.offDuty ?? null}
          onClose={() => setDispatch(null)}
          onDone={() => void load()}
          onRidersChanged={triggerBoardRefresh}
        />
      ) : null}
      {override ? <OverrideOrFailureModal order={override.order} mode={override.mode} onClose={() => setOverride(null)} onDone={() => void load()} /> : null}
    </div>
  );
}
