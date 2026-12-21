import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../../api/client';
import type { OrderDetail, PaginatedResponse, Receipt } from '../../api/types';
import { btn, Done, Field, inputClass, Modal, Pill, Row, Section } from '../../components/staff/ui';
import { plain } from '../../components/staff/words';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { extractCounterError, formatInr, formatIstTime, todayIstDateInput } from './counterFormat';
import { OrderDetailDrawer } from './CounterModals';

const STATUSES = ['DELIVERED', 'DISPATCHED', 'CANCELLED_BY_COUNTER', 'COUNTER_REJECTED', 'DELIVERY_FAILED'] as const;
const STOPPED: readonly string[] = ['CANCELLED_BY_COUNTER', 'COUNTER_REJECTED', 'DELIVERY_FAILED'];

export function CounterHistoryPage() {
  const [date, setDate] = useState<string>(todayIstDateInput);
  const [status, setStatus] = useState<string>('ALL');
  const [orders, setOrders] = useState<OrderDetail[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [bill, setBill] = useState<Receipt | null>(null);

  const load = useCallback(
    async (cursor?: string) => {
      (cursor ? setLoadingMore : setLoading)(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '50' });
        if (date) params.set('date_ist', date);
        if (status !== 'ALL') params.set('status', status);
        if (cursor) params.set('cursor', cursor);
        const res = await apiClient.get<PaginatedResponse<OrderDetail>>(`/orders?${params.toString()}`, { staffAuth: true });
        setOrders((prev) => (cursor ? [...prev, ...res.data] : res.data));
        setNextCursor(res.pagination.next_cursor);
      } catch (err) {
        setError(extractCounterError(err).message);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [date, status],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const printBill = async (order: OrderDetail) => {
    setError(null);
    setDone(null);
    try {
      await apiClient.post(
        `/orders/${order.id}/reprint`,
        { job_type: 'REPRINT', target_printer_role: 'COUNTER_BILL' },
        { idempotent: true, staffAuth: true },
      );
      setDone(`The bill for ${order.display_code} was sent to the printer.`);
    } catch (err) {
      setError(extractCounterError(err).message);
    }
  };

  const openBill = async (orderId: string) => {
    setError(null);
    try {
      setBill(await apiClient.get<Receipt>(`/orders/${orderId}/receipt`, { staffAuth: true }));
    } catch (err) {
      setError(extractCounterError(err).message);
    }
  };

  return (
    <div className="space-y-4">
      <Section title="Past orders">
        <div className="grid grid-cols-1 gap-3 sm:max-w-lg sm:grid-cols-2">
          <Field label="Day">
            <input type="date" value={date} max={todayIstDateInput()} onChange={(e) => setDate(e.target.value)} className={inputClass} />
          </Field>
          <Field label="Show">
            <select value={status} onChange={(e) => setStatus(e.target.value)} className={inputClass}>
              <option value="ALL">All orders</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {plain(s)}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </Section>

      {done ? <Done>{done}</Done> : null}
      {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}

      {loading ? (
        <SkeletonCard lines={5} />
      ) : orders.length === 0 ? (
        error ? null : <EmptyState title="No orders found" description="Choose another day, or show all orders." />
      ) : (
        <Section title={`${orders.length}${nextCursor ? '+' : ''} ${orders.length === 1 ? 'order' : 'orders'}`}>
          <ul className="list-none p-0">
            {orders.map((o) => (
              <Row
                key={o.id}
                actions={
                  <>
                    <button type="button" onClick={() => setDetailId(o.id)} className={btn.secondary}>Details</button>
                    <button type="button" onClick={() => void openBill(o.id)} className={btn.secondary}>See bill</button>
                    <button type="button" onClick={() => void printBill(o)} className={btn.secondary}>Print bill</button>
                  </>
                }
              >
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <strong className="tabular-nums">{o.display_code}</strong>
                  <strong className="tabular-nums">{formatInr(o.pricing.total_paise)}</strong>
                  <Pill tone={o.status === 'DELIVERED' ? 'ok' : STOPPED.includes(o.status) ? 'bad' : 'wait'}>{plain(o.status)}</Pill>
                </p>
                <p className="mt-1 text-[13px] text-muted-ink">
                  {formatIstTime(o.created_at)} · {o.customer.name} · {o.area_tag} · {plain(o.payment_mode)}
                </p>
              </Row>
            ))}
          </ul>
          {nextCursor ? (
            <button type="button" disabled={loadingMore} onClick={() => void load(nextCursor)} className={`${btn.secondary} mt-3 w-full`}>
              {loadingMore ? 'Loading…' : 'Show more orders'}
            </button>
          ) : null}
        </Section>
      )}

      {detailId ? <OrderDetailDrawer orderId={detailId} onClose={() => setDetailId(null)} /> : null}

      {bill ? (
        <Modal
          title={`Bill ${bill.display_code}`}
          subtitle={`${bill.merchant.trade_name} · FSSAI ${bill.merchant.fssai_number} · ${plain(bill.invoice_type)}`}
          onClose={() => setBill(null)}
          maxWidthClass="max-w-md"
        >
          <div className="space-y-1.5 text-sm tabular-nums">
            {bill.items.map((it, i) => (
              <div key={i} className="flex justify-between gap-3">
                <span>
                  {it.qty} × {it.name}
                  {it.variant_label === 'Standard' ? '' : ` (${it.variant_label})`}
                </span>
                <strong>{formatInr(it.line_total_paise, true)}</strong>
              </div>
            ))}
            <div className="space-y-1 border-t border-antique-gold/30 pt-2">
              <div className="flex justify-between">
                <span>Food</span>
                <span>{formatInr(bill.subtotal_paise, true)}</span>
              </div>
              {bill.offer_discount_paise ? ( // BD-160 k: as on the printed bill
                <div className="flex justify-between">
                  <span>Dish offers</span>
                  <span>−{formatInr(bill.offer_discount_paise, true)}</span>
                </div>
              ) : null}
              {bill.discount_paise ? ( // BD-159: as on the printed bill
                <div className="flex justify-between">
                  <span>{bill.coupon_code ? `Coupon ${bill.coupon_code}` : 'Discount'}</span>
                  <span>−{formatInr(bill.discount_paise, true)}</span>
                </div>
              ) : null}
              <div className="flex justify-between">
                <span>Delivery</span>
                <span>{formatInr(bill.delivery_fee_paise, true)}</span>
              </div>
              <div className="flex justify-between pt-1 text-base font-bold">
                <span>Total ({plain(bill.payment_mode)})</span>
                <span>{formatInr(bill.total_paise, true)}</span>
              </div>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
