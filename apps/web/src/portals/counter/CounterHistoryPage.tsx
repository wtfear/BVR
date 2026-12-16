import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../../api/client';
import type { OrderDetail, PaginatedResponse, Receipt } from '../../api/types';
import { DialogPanel } from '../../components/ui/Dialog';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import {
  extractCounterError,
  formatInr,
  formatIstDateTime,
  todayIstDateInput,
} from './counterFormat';
import { OrderDetailDrawer } from './CounterModals';

export function CounterHistoryPage() {
  const [dateIst, setDateIst] = useState<string>(todayIstDateInput);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [orders, setOrders] = useState<OrderDetail[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [detailOrderId, setDetailOrderId] = useState<string | null>(null);
  const [receiptModal, setReceiptModal] = useState<Receipt | null>(null);

  const loadHistory = useCallback(
    async (cursor?: string) => {
      const isMore = Boolean(cursor);
      if (isMore) setLoadingMore(true);
      else setLoading(true);
      setErrorBox(null);

      try {
        const params = new URLSearchParams();
        if (dateIst) params.set('date_ist', dateIst);
        if (statusFilter !== 'ALL') params.set('status', statusFilter);
        params.set('limit', '50');
        if (cursor) params.set('cursor', cursor);

        const res = await apiClient.get<PaginatedResponse<OrderDetail>>(
          `/orders?${params.toString()}`,
          { staffAuth: true },
        );
        setOrders((prev) => (isMore ? [...prev, ...res.data] : res.data));
        setNextCursor(res.pagination.next_cursor);
      } catch (err) {
        setErrorBox(extractCounterError(err));
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [dateIst, statusFilter],
  );

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleReprintBill = async (order: OrderDetail) => {
    setErrorBox(null);
    try {
      await apiClient.post(
        `/orders/${order.id}/reprint`,
        { job_type: 'REPRINT', target_printer_role: 'COUNTER_BILL' },
        { idempotent: true, staffAuth: true },
      );
      setToastMsg(`Reprint Bill queued for ${order.display_code}`);
    } catch (err) {
      setErrorBox(extractCounterError(err));
    }
  };

  const handleOpenReceipt = async (orderId: string) => {
    setErrorBox(null);
    try {
      const res = await apiClient.get<Receipt>(`/orders/${orderId}/receipt`, {
        staffAuth: true,
      });
      setReceiptModal(res);
    } catch (err) {
      setErrorBox(extractCounterError(err));
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4">
        <div>
          <h1 className="m-0 font-brand text-xl font-bold text-dark-espresso">
            Counter Order History
          </h1>
          <p className="mt-0.5 mb-0 text-xs text-muted-ink">
            Inspect past orders, view GST receipts, and trigger 1-tap Bill reprints.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="Filter by IST date"
            value={dateIst}
            onChange={(e) => setDateIst(e.target.value)}
            className="h-10 rounded border border-antique-gold/60 bg-royal-ivory px-3 text-xs font-bold tabular-nums"
          />
          <select
            aria-label="Filter by order status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-10 rounded border border-antique-gold/60 bg-royal-ivory px-3 text-xs font-bold"
          >
            <option value="ALL">All Statuses</option>
            <option value="DELIVERED">DELIVERED</option>
            <option value="CANCELLED_BY_COUNTER">CANCELLED_BY_COUNTER</option>
            <option value="COUNTER_REJECTED">COUNTER_REJECTED</option>
            <option value="DELIVERY_FAILED">DELIVERY_FAILED</option>
            <option value="DISPATCHED">DISPATCHED</option>
          </select>
          <button
            type="button"
            onClick={() => void loadHistory()}
            className="h-10 rounded bg-burnt-brown px-4 text-xs font-bold text-royal-ivory"
          >
            Refresh
          </button>
        </div>
      </div>

      {toastMsg ? (
        <div role="status" className="rounded bg-dark-espresso px-3 py-2 text-xs font-bold text-champagne-gold">
          {toastMsg}
        </div>
      ) : null}

      {errorBox ? (
        <ErrorBanner code={errorBox.code} message={errorBox.message} onRetry={() => void loadHistory()} />
      ) : null}

      {loading ? (
        <SkeletonCard lines={5} />
      ) : orders.length === 0 ? (
        <EmptyState
          title="No orders for selected date & status"
          description="Choose another IST date or switch back to All Statuses."
        />
      ) : (
        <div className="overflow-hidden rounded-[10px] border border-antique-gold/35 bg-crisp-white">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-antique-gold/35 bg-soft-cream text-dark-espresso">
              <tr>
                <th className="px-3.5 py-2.5 font-extrabold">Order</th>
                <th className="px-3.5 py-2.5 font-extrabold">Time (IST)</th>
                <th className="px-3.5 py-2.5 font-extrabold">Customer &amp; Area</th>
                <th className="px-3.5 py-2.5 font-extrabold">Payment</th>
                <th className="px-3.5 py-2.5 font-extrabold">Status</th>
                <th className="px-3.5 py-2.5 font-extrabold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-antique-gold/25">
              {orders.map((order) => (
                <tr key={order.id} className="hover:bg-royal-ivory/50">
                  <td className="px-3.5 py-2.5 font-extrabold tabular-nums">
                    <button
                      type="button"
                      onClick={() => setDetailOrderId(order.id)}
                      className="text-burnt-brown underline"
                    >
                      {order.display_code}
                    </button>
                  </td>
                  <td className="px-3.5 py-2.5 text-muted-ink tabular-nums">
                    {formatIstDateTime(order.created_at)}
                  </td>
                  <td className="px-3.5 py-2.5">
                    <span className="font-bold">{order.customer.name}</span> · {order.area_tag}
                  </td>
                  <td className="px-3.5 py-2.5 font-bold tabular-nums">
                    {order.payment_mode} {formatInr(order.pricing.total_paise)}
                  </td>
                  <td className="px-3.5 py-2.5">
                    <span className="rounded bg-soft-cream px-2 py-0.5 text-[11px] font-bold">
                      {order.status}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5 text-right space-x-2">
                    <button
                      type="button"
                      onClick={() => void handleOpenReceipt(order.id)}
                      className="rounded border border-antique-gold px-2.5 py-1 text-[11px] font-bold hover:bg-soft-cream"
                    >
                      Receipt
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleReprintBill(order)}
                      className="rounded bg-burnt-brown px-2.5 py-1 text-[11px] font-bold text-royal-ivory"
                    >
                      Reprint Bill
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {nextCursor ? (
            <div className="border-t border-antique-gold/30 p-3 text-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadHistory(nextCursor)}
                className="min-h-9 rounded border border-burnt-brown px-4 text-xs font-bold text-burnt-brown hover:bg-soft-cream"
              >
                {loadingMore ? 'Loading…' : 'Load More Orders'}
              </button>
            </div>
          ) : null}
        </div>
      )}

      {detailOrderId ? (
        <OrderDetailDrawer
          orderId={detailOrderId}
          onClose={() => setDetailOrderId(null)}
          onOrderChanged={() => void loadHistory()}
        />
      ) : null}

      {receiptModal ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            onClick={() => setReceiptModal(null)}
            aria-hidden="true"
            className="absolute inset-0 bg-dark-espresso/45"
          />
          <DialogPanel
            label={`Bill ${receiptModal.display_code}`}
            onClose={() => setReceiptModal(null)}
            className="relative z-10 max-h-[85vh] w-full max-w-md overflow-y-auto rounded-[10px] border border-antique-gold bg-crisp-white p-5 shadow-[var(--shadow-warm)] space-y-3 text-xs"
          >
            <div className="flex items-start justify-between border-b border-antique-gold/30 pb-2">
              <div>
                <h2 className="m-0 text-sm font-extrabold text-burnt-brown">
                  {receiptModal.invoice_type} — {receiptModal.display_code}
                </h2>
                <p className="m-0 text-[11px] text-muted-ink">
                  {receiptModal.merchant.trade_name} · FSSAI {receiptModal.merchant.fssai_number}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReceiptModal(null)}
                className="h-8 w-8 rounded text-base font-bold"
              >
                ×
              </button>
            </div>
            <div className="space-y-1.5">
              {receiptModal.items.map((it, i) => (
                <div key={i} className="flex justify-between tabular-nums">
                  <span>
                    {it.qty}× {it.name} [{it.variant_label}]
                  </span>
                  <span className="font-bold">{formatInr(it.line_total_paise, true)}</span>
                </div>
              ))}
            </div>
            <div className="border-t border-antique-gold/30 pt-2 space-y-1 tabular-nums">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span>{formatInr(receiptModal.subtotal_paise, true)}</span>
              </div>
              <div className="flex justify-between">
                <span>Delivery</span>
                <span>{formatInr(receiptModal.delivery_fee_paise, true)}</span>
              </div>
              <div className="flex justify-between font-extrabold text-sm pt-1">
                <span>Grand Total ({receiptModal.payment_mode})</span>
                <span>{formatInr(receiptModal.total_paise, true)}</span>
              </div>
            </div>
          </DialogPanel>
        </div>
      ) : null}
    </div>
  );
}
