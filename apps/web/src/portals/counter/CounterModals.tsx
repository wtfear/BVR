import { useEffect, useState } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import type {
  DispatchableResponse,
  FailureFaultClass,
  OrderDetail,
  ReprintResponse,
  RiderChip,
  StaffTransitionEvent,
} from '../../api/types';
import { DialogPanel } from '../../components/ui/Dialog';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { extractCounterError, formatInr, formatIstDateTime } from './counterFormat';

// ============================================================================
// 1. Cancel / Reject Modal (with mandatory verbal-stop gate for CT-02)
// ============================================================================

export function CancelOrRejectModal({
  order,
  event,
  onClose,
  onDone,
}: {
  order: OrderDetail;
  event: 'COUNTER_REJECT' | 'COUNTER_REJECT_EXCEPTION' | 'COUNTER_VERIFY_REJECT' | 'COUNTER_CANCEL_OVERRIDE';
  onClose: () => void;
  onDone: () => void;
}) {
  const requiresVerbalStop = event === 'COUNTER_CANCEL_OVERRIDE';
  const [reason, setReason] = useState('Customer called to cancel');
  const [verbalConfirmed, setVerbalConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setErrorBox({ code: 'VALIDATION_ERROR', message: 'Enter a cancellation/rejection reason.' });
      return;
    }
    if (requiresVerbalStop && !verbalConfirmed) {
      setErrorBox({
        code: 'VERBAL_KITCHEN_STOP_REQUIRED',
        message: 'Confirm you have verbally told the kitchen to stop cooking.',
      });
      return;
    }

    setSubmitting(true);
    setErrorBox(null);
    try {
      await apiClient.post(
        `/orders/${order.id}/transition`,
        {
          event,
          expected_version: order.version,
          reason: reason.trim(),
          ...(requiresVerbalStop ? { verbal_kitchen_stop_confirmed: true } : {}),
        },
        { idempotent: true, staffAuth: true },
      );
      onDone();
      onClose();
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div onClick={onClose} aria-hidden="true" className="absolute inset-0 bg-dark-espresso/45" />
      <DialogPanel
        label={requiresVerbalStop ? `Cancel Order ${order.display_code}` : `Reject Order ${order.display_code}`}
        onClose={onClose}
        className="relative z-10 w-full max-w-[540px] rounded-[10px] border border-antique-gold/40 border-t-2 border-t-non-veg-red bg-crisp-white p-5 shadow-[var(--shadow-warm)] space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <h2 className="m-0 text-lg font-extrabold text-non-veg-red tabular-nums">
            {requiresVerbalStop
              ? `Cancel Order ${order.display_code} (After KOT Printed)`
              : `Reject Order ${order.display_code}`}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="h-8 w-8 rounded text-lg font-bold hover:bg-soft-cream"
          >
            ×
          </button>
        </div>

        <div className="rounded bg-soft-cream px-3 py-2.5 text-xs font-semibold text-dark-espresso tabular-nums">
          {order.payment_mode} {formatInr(order.pricing.total_paise)}
          {order.payment_mode === 'PREPAID'
            ? ' — Cancelling/rejecting queues a 100% Cashfree refund.'
            : ' — No online refund needed.'}
        </div>

        {errorBox ? <ErrorBanner code={errorBox.code} message={errorBox.message} /> : null}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
          <div>
            <label htmlFor="cancel-reason" className="mb-1 block text-xs font-bold">
              Reason *
            </label>
            <input
              id="cancel-reason"
              type="text"
              required
              maxLength={200}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="h-11 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 text-sm focus:border-burnt-brown focus:outline-none"
            />
          </div>

          {requiresVerbalStop ? (
            <label className="flex items-start gap-3 rounded border-2 border-non-veg-red bg-warm-ivory p-3 text-xs font-bold text-dark-espresso">
              <input
                type="checkbox"
                checked={verbalConfirmed}
                onChange={(e) => setVerbalConfirmed(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 rounded border-non-veg-red text-non-veg-red focus:ring-non-veg-red"
              />
              <span className="tabular-nums">
                I have verbally confirmed with Kitchen to STOP COOKING {order.display_code}{' '}
                (Verbal confirmation required · వంటగదిలో వంట ఆపమని ఫోన్‌లో నిర్ధారించబడింది)
              </span>
            </label>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="min-h-10 rounded-lg border border-antique-gold px-4 text-xs font-bold text-dark-espresso hover:bg-soft-cream"
            >
              Keep Order
            </button>
            <button
              type="submit"
              disabled={submitting || (requiresVerbalStop && !verbalConfirmed)}
              className="min-h-10 rounded-lg bg-non-veg-red px-4 text-xs font-extrabold text-crisp-white hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {submitting
                ? 'Processing…'
                : requiresVerbalStop
                  ? 'Confirm Cancel & Print Stop Slip'
                  : 'Confirm Reject'}
            </button>
          </div>
        </form>
      </DialogPanel>
    </div>
  );
}

// ============================================================================
// 2. Rider Dispatch & E5 Reassignment Modal (CT-03)
// ============================================================================

export function RiderDispatchModal({
  order,
  mode,
  riders,
  initialOffDutyRider = null,
  onClose,
  onDone,
  onRidersChanged,
}: {
  order: OrderDetail;
  mode: 'dispatch' | 'reassign';
  riders: DispatchableResponse;
  initialOffDutyRider?: RiderChip | null;
  onClose: () => void;
  onDone: () => void;
  onRidersChanged: () => void;
}) {
  const isReassign = mode === 'reassign';
  const [custodyConfirmed, setCustodyConfirmed] = useState(false);
  const [reason, setReason] = useState('Reassigned at Counter');
  const [submitting, setSubmitting] = useState(false);
  const [offDutyConflictRider, setOffDutyConflictRider] = useState<RiderChip | null>(
    initialOffDutyRider,
  );
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);

  const assignRider = async (rider: RiderChip, forceMarkOnDuty: boolean) => {
    if (isReassign && !custodyConfirmed) {
      setErrorBox({
        code: 'VALIDATION_ERROR',
        message: 'Confirm physical bag custody at Counter before reassigning.',
      });
      return;
    }

    const expectedVersion = isReassign
      ? order.assignment?.version ?? order.version
      : order.version;
    const event: StaffTransitionEvent = isReassign
      ? 'COUNTER_REASSIGN_RIDER'
      : 'ASSIGN_RIDER_DISPATCH';

    setSubmitting(true);
    setErrorBox(null);
    try {
      await apiClient.post(
        `/orders/${order.id}/transition`,
        {
          event,
          expected_version: expectedVersion,
          rider_id: rider.rider_id,
          ...(forceMarkOnDuty ? { force_mark_on_duty: true } : {}),
          ...(isReassign ? { custody_confirmed: true, reason: reason.trim() } : {}),
        },
        { idempotent: true, staffAuth: true },
      );
      onDone();
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'RIDER_OFF_DUTY') {
        setOffDutyConflictRider(rider);
      }
      setErrorBox(extractCounterError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleDuty = async (rider: RiderChip, nextDuty: boolean) => {
    setSubmitting(true);
    setErrorBox(null);
    try {
      await apiClient.patch(
        `/riders/${rider.rider_id}/duty`,
        { is_on_duty: nextDuty },
        { staffAuth: true },
      );
      onRidersChanged();
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div onClick={onClose} aria-hidden="true" className="absolute inset-0 bg-dark-espresso/45" />
      <DialogPanel
        label={`${isReassign ? 'Reassign Order' : 'Assign Rider'} ${order.display_code}`}
        onClose={onClose}
        className="relative z-10 w-full max-w-[540px] rounded-[10px] border border-antique-gold/40 border-t-2 border-t-burnt-brown bg-crisp-white p-5 shadow-[var(--shadow-warm)] space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="m-0 text-lg font-extrabold text-dark-espresso tabular-nums">
              {isReassign
                ? `Reassign Order ${order.display_code} (E5 Custody Gate)`
                : `Assign Rider — ${order.display_code}`}
            </h2>
            <p className="mt-0.5 mb-0 text-xs text-muted-ink">
              {order.area_tag} · {order.payment_mode} {formatInr(order.pricing.total_paise)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="h-8 w-8 rounded text-lg font-bold hover:bg-soft-cream"
          >
            ×
          </button>
        </div>

        {errorBox ? <ErrorBanner code={errorBox.code} message={errorBox.message} /> : null}

        {offDutyConflictRider ? (
          <div className="rounded border-2 border-cod-orange bg-cod-fill p-3 space-y-2">
            <p className="m-0 text-xs font-bold text-dark-espresso">
              {offDutyConflictRider.name} just went Off-Duty. Mark them On-Duty &amp; assign anyway?
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setOffDutyConflictRider(null)}
                className="min-h-9 rounded border border-antique-gold bg-crisp-white px-3 text-xs font-bold"
              >
                Pick Another Rider
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void assignRider(offDutyConflictRider, true)}
                className="min-h-9 rounded bg-burnt-brown px-3 text-xs font-bold text-royal-ivory"
              >
                Mark On-Duty &amp; Assign Anyway
              </button>
            </div>
          </div>
        ) : null}

        {isReassign ? (
          <div className="space-y-2.5">
            <label className="flex items-start gap-3 rounded border-2 border-non-veg-red bg-warm-ivory p-3 text-xs font-bold text-dark-espresso">
              <input
                type="checkbox"
                checked={custodyConfirmed}
                onChange={(e) => setCustodyConfirmed(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 rounded border-non-veg-red text-non-veg-red"
              />
              <span className="tabular-nums">
                I confirm the food bag for {order.display_code} is physically back at the Counter
                (Required before reassigning).
              </span>
            </label>
            <input
              type="text"
              maxLength={200}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Reason for reassignment"
              className="h-10 w-full rounded border border-antique-gold/50 px-3 text-xs"
            />
          </div>
        ) : null}

        {/* On-Duty Riders */}
        <div className="space-y-2">
          <h3 className="m-0 text-xs font-extrabold uppercase tracking-wide text-muted-ink">
            On-Duty Riders ({riders.on_duty.length})
          </h3>
          {riders.on_duty.length === 0 ? (
            <div className="rounded border-l-2 border-l-cod-orange bg-warm-ivory px-3 py-2 text-xs font-bold text-rust-brown">
              No riders are currently marked On-Duty. Use Off-Duty list below to mark On-Duty
              &amp; Assign.
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {riders.on_duty.map((r) => {
                const full = r.active_bags >= 5;
                const isSame = isReassign && order.assignment?.rider_id === r.rider_id;
                return (
                  <button
                    key={r.rider_id}
                    type="button"
                    disabled={submitting || full || isSame || (isReassign && !custodyConfirmed)}
                    onClick={() => void assignRider(r, false)}
                    className={`min-h-10 rounded-lg px-3 py-1.5 text-xs font-bold tabular-nums ${
                      full || isSame
                        ? 'bg-warm-ivory text-muted-ink cursor-not-allowed'
                        : 'bg-burnt-brown text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-45'
                    }`}
                  >
                    {r.name} ({r.active_bags}
                    {full ? ' FULL' : r.active_bags >= 4 ? ' ⚠' : ''})
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Off-Duty Fallback Riders */}
        {riders.off_duty.length > 0 ? (
          <div className="space-y-2 border-t border-antique-gold/30 pt-3">
            <h3 className="m-0 text-xs font-extrabold uppercase tracking-wide text-muted-ink">
              Off-Duty Riders ({riders.off_duty.length})
            </h3>
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {riders.off_duty.map((r) => (
                <div
                  key={r.rider_id}
                  className="flex items-center justify-between gap-2 rounded border border-antique-gold/30 bg-royal-ivory px-3 py-2 text-xs"
                >
                  <span className="font-bold text-dark-espresso tabular-nums">
                    {r.name} ({r.active_bags} bags)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleToggleDuty(r, true)}
                      className="rounded border border-antique-gold px-2.5 py-1 text-[11px] font-bold hover:bg-soft-cream"
                    >
                      Mark On-Duty
                    </button>
                    <button
                      type="button"
                      disabled={submitting || (isReassign && !custodyConfirmed)}
                      onClick={() => void assignRider(r, true)}
                      className="rounded bg-burnt-brown px-2.5 py-1 text-[11px] font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-45"
                    >
                      Mark On-Duty &amp; Assign
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </DialogPanel>
    </div>
  );
}

// ============================================================================
// 3. Voice Override / Confirm Delivery Failed Modal (CT-03)
// ============================================================================

export function OverrideOrFailureModal({
  order,
  mode,
  onClose,
  onDone,
}: {
  order: OrderDetail;
  mode: 'manual-override' | 'record-cash-override' | 'confirm-failed';
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState(
    mode === 'record-cash-override' ? 'RIDER_PHONE_DEAD' : 'Voice verified delivery with customer',
  );
  const [voiceVerified, setVoiceVerified] = useState(false);
  const [faultClass, setFaultClass] = useState<FailureFaultClass>('CUSTOMER_FAULT');
  const [cashReturned, setCashReturned] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorBox(null);
    if (mode !== 'confirm-failed' && !voiceVerified) {
      setErrorBox({
        code: 'VALIDATION_ERROR',
        message: 'Confirm you called the customer to verify delivery.',
      });
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'confirm-failed') {
        await apiClient.post(
          `/orders/${order.id}/transition`,
          {
            event: 'COUNTER_CONFIRM_DELIVERY_FAILED',
            expected_version: order.version,
            failure_fault_class: faultClass,
            reason: reason.trim(),
            ...(order.payment_mode === 'COD' ? { cash_returned: cashReturned } : {}),
          },
          { idempotent: true, staffAuth: true },
        );
      } else {
        const assignmentVersion = order.assignment?.version ?? order.version;
        const event: StaffTransitionEvent =
          mode === 'record-cash-override'
            ? 'COUNTER_RECORD_CASH_AND_OVERRIDE'
            : 'COUNTER_MANUAL_OVERRIDE';
        await apiClient.post(
          `/orders/${order.id}/transition`,
          {
            event,
            expected_version: assignmentVersion,
            override_reason: reason.trim(),
            voice_verified: true,
          },
          { idempotent: true, staffAuth: true },
        );
      }
      onDone();
      onClose();
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div onClick={onClose} aria-hidden="true" className="absolute inset-0 bg-dark-espresso/45" />
      <DialogPanel
        label={`${mode === 'confirm-failed' ? 'Confirm Delivery Failed' : 'Delivery Override'} ${order.display_code}`}
        onClose={onClose}
        className="relative z-10 w-full max-w-[500px] rounded-[10px] border border-antique-gold/40 bg-crisp-white p-5 shadow-[var(--shadow-warm)] space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <h2 className="m-0 text-base font-extrabold text-dark-espresso tabular-nums">
            {mode === 'confirm-failed'
              ? `Confirm Delivery Failed — ${order.display_code}`
              : mode === 'record-cash-override'
                ? `Record Cash & Voice Override — ${order.display_code}`
                : `Voice-Verified Delivery Override — ${order.display_code}`}
          </h2>
          <button type="button" onClick={onClose} className="h-8 w-8 rounded text-lg font-bold">
            ×
          </button>
        </div>

        <div className="rounded bg-soft-cream px-3 py-2 text-xs font-semibold tabular-nums">
          {order.payment_mode} {formatInr(order.pricing.total_paise)} · Customer:{' '}
          {order.customer.name} ({order.customer.phone_e164})
          {order.assignment ? ` · Rider: ${order.assignment.rider_name}` : ''}
        </div>

        {errorBox ? <ErrorBanner code={errorBox.code} message={errorBox.message} /> : null}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          {mode === 'confirm-failed' ? (
            <>
              <div>
                <label htmlFor="fault-class" className="mb-1 block text-xs font-bold">
                  Fault Classification *
                </label>
                <select
                  id="fault-class"
                  value={faultClass}
                  onChange={(e) => setFaultClass(e.target.value as FailureFaultClass)}
                  className="h-11 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 text-sm"
                >
                  <option value="CUSTOMER_FAULT">CUSTOMER_FAULT (No auto-refund)</option>
                  <option value="RESTAURANT_OR_RIDER_FAULT">
                    RESTAURANT_OR_RIDER_FAULT (Auto-refund if prepaid)
                  </option>
                </select>
              </div>
              {order.payment_mode === 'COD' ? (
                <label className="flex items-center gap-2 text-xs font-bold">
                  <input
                    type="checkbox"
                    checked={cashReturned}
                    onChange={(e) => setCashReturned(e.target.checked)}
                    className="h-4 w-4"
                  />
                  <span>Confirmed any collected cash is returned / accounted for (cash_returned)</span>
                </label>
              ) : null}
            </>
          ) : (
            <label className="flex items-start gap-2.5 rounded border border-burnt-brown bg-warm-ivory p-3 text-xs font-bold">
              <input
                type="checkbox"
                checked={voiceVerified}
                onChange={(e) => setVoiceVerified(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0"
              />
              <span>
                Called customer &amp; confirmed food delivered
                {mode === 'record-cash-override'
                  ? ` and ${formatInr(order.pricing.total_paise)} cash paid`
                  : ''}
              </span>
            </label>
          )}

          <div>
            <label htmlFor="override-reason" className="mb-1 block text-xs font-bold">
              Reason / Note *
            </label>
            <input
              id="override-reason"
              type="text"
              required
              maxLength={200}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="h-11 w-full rounded border border-antique-gold/60 px-3 text-sm"
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="min-h-10 rounded-lg border border-antique-gold px-4 text-xs font-bold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || (mode !== 'confirm-failed' && !voiceVerified)}
              className="min-h-10 rounded-lg bg-burnt-brown px-4 text-xs font-bold text-royal-ivory disabled:opacity-45"
            >
              {submitting ? 'Saving…' : 'Confirm'}
            </button>
          </div>
        </form>
      </DialogPanel>
    </div>
  );
}

// ============================================================================
// 4. Order Detail, Reprint (#30) & Refund Execution (#33/#34) Drawer (#27)
// ============================================================================

export function OrderDetailDrawer({
  orderId,
  onClose,
  onOrderChanged,
}: {
  orderId: string;
  onClose: () => void;
  onOrderChanged: () => void;
}) {
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refundArn, setRefundArn] = useState('');
  const [refundReason, setRefundReason] = useState('Confirmed manually in Cashfree Dashboard');

  const loadDetail = async () => {
    setLoading(true);
    setErrorBox(null);
    try {
      const res = await apiClient.get<OrderDetail>(`/orders/${orderId}`, { staffAuth: true });
      setOrder(res);
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDetail();
  }, [orderId]);

  const handleReprint = async (
    jobType: 'REPRINT' | 'KOT_REPRINT',
    targetRole: 'COUNTER_BILL' | 'KITCHEN_KOT',
  ) => {
    if (!order) return;
    setBusy(true);
    setErrorBox(null);
    setNotice(null);
    try {
      const res = await apiClient.post<ReprintResponse>(
        `/orders/${order.id}/reprint`,
        { job_type: jobType, target_printer_role: targetRole },
        { idempotent: true, staffAuth: true },
      );
      setNotice(`Queued ${res.job_type} on ${res.printer_role}`);
      await loadDetail();
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExecuteRefund = async () => {
    if (!order?.refund) return;
    setBusy(true);
    setErrorBox(null);
    setNotice(null);
    try {
      await apiClient.post(
        `/refunds/${order.refund.id}/execute`,
        { refund_speed: 'STANDARD' },
        { idempotent: true, staffAuth: true },
      );
      setNotice('Cashfree STANDARD refund initiated.');
      onOrderChanged();
      await loadDetail();
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleManualRefundConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!order?.refund) return;
    setBusy(true);
    setErrorBox(null);
    setNotice(null);
    try {
      await apiClient.post(
        `/refunds/${order.refund.id}/manual-confirm`,
        { refund_arn: refundArn.trim(), reason: refundReason.trim() },
        { idempotent: true, staffAuth: true },
      );
      setNotice('Manual Cashfree refund confirmed.');
      onOrderChanged();
      await loadDetail();
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div onClick={onClose} aria-hidden="true" className="absolute inset-0 bg-dark-espresso/40" />
      <DialogPanel
        label="Order details"
        onClose={onClose}
        className="relative z-10 flex h-full w-full max-w-[520px] flex-col border-l-2 border-antique-gold bg-royal-ivory text-dark-espresso shadow-[var(--shadow-warm)]"
      >
        <div className="flex items-center justify-between border-b border-antique-gold/40 bg-dark-espresso px-4 py-3 text-royal-ivory">
          <h2 className="m-0 font-brand text-lg font-bold text-champagne-gold tabular-nums">
            {order ? `${order.display_code} · ${order.status}` : 'Order Details'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="h-9 w-9 rounded text-lg font-bold text-royal-ivory hover:bg-white/10"
          >
            ×
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {errorBox ? <ErrorBanner code={errorBox.code} message={errorBox.message} /> : null}
          {notice ? (
            <p className="m-0 rounded bg-prepaid-soft px-3 py-2 text-xs font-bold text-prepaid-green">
              {notice}
            </p>
          ) : null}

          {loading || !order ? (
            <SkeletonCard lines={5} />
          ) : (
            <>
              <section className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-3.5 space-y-1.5 text-xs">
                <div className="flex justify-between font-bold text-sm">
                  <span>{order.customer.name}</span>
                  <a href={`tel:${order.customer.phone_e164}`} className="text-burnt-brown tabular-nums">
                    {order.customer.phone_e164}
                  </a>
                </div>
                <p className="m-0 text-muted-ink">
                  {order.area_tag} —{' '}
                  {[
                    order.customer.address.house_no,
                    order.customer.address.colony_or_street,
                    order.customer.address.landmark,
                  ]
                    .filter((x): x is string => typeof x === 'string' && x.length > 0)
                    .join(', ')}
                </p>
                {order.special_instructions ? (
                  <p className="m-0 rounded bg-soft-cream px-2 py-1 font-bold text-rust-brown">
                    Note: {order.special_instructions}
                  </p>
                ) : null}
              </section>

              <section className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-3.5 space-y-2 text-xs">
                <h3 className="m-0 text-xs font-extrabold uppercase text-muted-ink">Items &amp; Total</h3>
                {order.items.map((it, i) => (
                  <div key={i} className="flex justify-between tabular-nums">
                    <span>
                      {it.qty}× {it.name} [{it.variant_label}]
                    </span>
                    <span className="font-bold">{formatInr(it.line_total_paise, true)}</span>
                  </div>
                ))}
                <div className="border-t border-antique-gold/30 pt-2 flex justify-between text-sm font-extrabold tabular-nums">
                  <span>Total ({order.payment_mode})</span>
                  <span>{formatInr(order.pricing.total_paise, true)}</span>
                </div>
              </section>

              <section className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <h3 className="m-0 text-xs font-extrabold uppercase text-muted-ink">
                    Print Jobs &amp; E26 Fallback
                  </h3>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleReprint('REPRINT', 'COUNTER_BILL')}
                      className="rounded border border-burnt-brown px-2.5 py-1 text-[11px] font-bold text-burnt-brown hover:bg-soft-cream"
                    >
                      Reprint Bill
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleReprint('KOT_REPRINT', 'KITCHEN_KOT')}
                      className="rounded border border-burnt-brown px-2.5 py-1 text-[11px] font-bold text-burnt-brown hover:bg-soft-cream"
                    >
                      Reprint KOT
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleReprint('KOT_REPRINT', 'COUNTER_BILL')}
                      className="rounded bg-champagne-gold px-2.5 py-1 text-[11px] font-extrabold text-dark-espresso"
                    >
                      E26 KOT on Counter
                    </button>
                  </div>
                </div>
                {order.print_jobs.map((pj) => (
                  <div key={pj.id} className="flex justify-between text-[11px] tabular-nums">
                    <span>
                      {pj.job_type} → {pj.printer_role}
                    </span>
                    <span className="font-bold">
                      {pj.status} · {formatIstDateTime(pj.created_at)}
                    </span>
                  </div>
                ))}
              </section>

              {order.refund ? (
                <section className="rounded-[10px] border-2 border-non-veg-red bg-crisp-white p-3.5 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <h3 className="m-0 text-xs font-extrabold uppercase text-non-veg-red">
                      Refund #{order.refund.refund_id}
                    </h3>
                    <span className="rounded bg-soft-cream px-2 py-0.5 font-bold tabular-nums">
                      {order.refund.status} · {formatInr(order.refund.amount_paise)}
                    </span>
                  </div>
                  <p className="m-0 text-muted-ink">
                    Reason: {order.refund.reason}
                    {order.refund.failure_reason ? ` (Failed: ${order.refund.failure_reason})` : ''}
                  </p>
                  {(order.refund.status === 'REFUND_DUE' || order.refund.status === 'REFUND_FAILED') ? (
                    <div className="space-y-2 pt-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleExecuteRefund()}
                        className="min-h-9 w-full rounded bg-burnt-brown px-3 py-1.5 font-bold text-royal-ivory"
                      >
                        Execute Cashfree STANDARD Refund
                      </button>
                      <form onSubmit={(e) => void handleManualRefundConfirm(e)} className="space-y-1.5 border-t border-antique-gold/30 pt-2">
                        <p className="m-0 font-bold text-[11px] text-muted-ink">
                          Or confirm manual Cashfree Dashboard refund:
                        </p>
                        <input
                          type="text"
                          required
                          placeholder="Bank RRN / Refund ARN (4–64 chars)"
                          value={refundArn}
                          onChange={(e) => setRefundArn(e.target.value)}
                          className="h-9 w-full rounded border border-antique-gold/50 px-2.5 text-xs tabular-nums"
                        />
                        <input
                          type="text"
                          required
                          placeholder="Reason"
                          value={refundReason}
                          onChange={(e) => setRefundReason(e.target.value)}
                          className="h-9 w-full rounded border border-antique-gold/50 px-2.5 text-xs"
                        />
                        <button
                          type="submit"
                          disabled={busy}
                          className="min-h-9 w-full rounded border border-non-veg-red px-3 py-1.5 font-bold text-non-veg-red hover:bg-danger-soft"
                        >
                          Confirm Manual Refund
                        </button>
                      </form>
                    </div>
                  ) : null}
                </section>
              ) : null}
            </>
          )}
        </div>
      </DialogPanel>
    </div>
  );
}
