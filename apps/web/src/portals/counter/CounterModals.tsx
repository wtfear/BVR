// The Counter's dialogs: cancel, give to a rider, finish a delivery by phone call, and the order's details.
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import type { DispatchableResponse, FailureFaultClass, OrderDetail, RiderChip, StaffTransitionEvent } from '../../api/types';
import { btn, Done, Field, inputClass, Modal } from '../../components/staff/ui';
import { plain } from '../../components/staff/words';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { extractCounterError, formatInr, formatIstTime } from './counterFormat';
import { useAdminConfirm } from './adminConfirm';

export type CancelEvent = 'COUNTER_REJECT' | 'COUNTER_REJECT_EXCEPTION' | 'COUNTER_VERIFY_REJECT' | 'COUNTER_CANCEL_OVERRIDE';

const sendEvent = (order: OrderDetail, body: { event: StaffTransitionEvent; expected_version: number } & Record<string, unknown>) =>
  apiClient.post(`/orders/${order.id}/transition`, body, { idempotent: true, staffAuth: true });

function MustConfirm({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex items-start gap-3 rounded-lg border-2 border-non-veg-red bg-warm-ivory p-3 text-sm font-bold">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-6 w-6 shrink-0 accent-non-veg-red" />
      <span>{children}</span>
    </label>
  );
}

// ---- 1. Reject or cancel. Once the kitchen has the slip, someone must tell them to stop (CT-02).

const REASONS = ['Customer asked to cancel', 'A dish is finished', 'Too busy right now', 'Cannot deliver there'];

export function CancelOrRejectModal({ order, event, onClose, onDone }: { order: OrderDetail; event: CancelEvent; onClose: () => void; onDone: () => void }) {
  const sure = useAdminConfirm(); // BD-154
  const inKitchen = event === 'COUNTER_CANCEL_OVERRIDE';
  const [reason, setReason] = useState('');
  const [kitchenTold, setKitchenTold] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const word = event === 'COUNTER_REJECT' || event === 'COUNTER_REJECT_EXCEPTION' ? 'Reject' : 'Cancel';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!reason.trim() || (inKitchen && !kitchenTold)) return;
    if (!(await sure(`${order.display_code}: ${plain(event).toLowerCase()}?`))) return; // BD-154
    setBusy(true);
    setError(null);
    try {
      await sendEvent(order, {
        event,
        expected_version: order.version,
        reason: reason.trim(),
        ...(inKitchen ? { verbal_kitchen_stop_confirmed: true } : {}),
      });
      onDone();
      onClose();
    } catch (err) {
      setError(extractCounterError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`${word} order ${order.display_code}`} subtitle={`${plain(order.payment_mode)} · ${formatInr(order.pricing.total_paise)}`} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        {error ? <ErrorBanner message={error} /> : null}
        <p className="rounded-lg bg-soft-cream px-3 py-2.5 text-sm">
          {order.payment_mode === 'PREPAID' ? 'The customer paid online. The full amount goes to the Refunds page.' : 'Nothing was paid, so there is no refund.'}
        </p>
        <div role="group" aria-label="Common reasons" className="flex flex-wrap gap-2">
          {REASONS.map((r) => (
            <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)} className={reason === r ? btn.primary : btn.secondary}>{r}</button>
          ))}
        </div>
        <Field label="Reason">
          <input type="text" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Choose above or type here" className={inputClass} />
        </Field>
        {inKitchen ? (
          <MustConfirm checked={kitchenTold} onChange={setKitchenTold}>
            I told the kitchen to stop cooking {order.display_code}. (వంట ఆపమని వంటగదికి చెప్పాను)
          </MustConfirm>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={btn.secondary}>Keep order</button>
          <button type="submit" disabled={busy || !reason.trim() || (inKitchen && !kitchenTold)} className={btn.danger}>
            {busy ? 'Please wait…' : `Yes, ${word.toLowerCase()} it`}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---- 2. Give the order to a rider, or to another one. The bag must be back at the counter first (E5, CT-03).

export function RiderDispatchModal({ order, mode, riders, initialOffDutyRider = null, onClose, onDone, onRidersChanged }: {
  order: OrderDetail;
  mode: 'dispatch' | 'reassign';
  riders: DispatchableResponse;
  initialOffDutyRider?: RiderChip | null;
  onClose: () => void;
  onDone: () => void;
  onRidersChanged: () => void;
}) {
  const sure = useAdminConfirm(); // BD-154
  const change = mode === 'reassign';
  // BD-152: before Start delivery the bag has not left, so the tick comes ticked (the Counter can untick it)
  const [bagBack, setBagBack] = useState(change && notStarted(order));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [offDuty, setOffDuty] = useState<RiderChip | null>(initialOffDutyRider);
  const [error, setError] = useState<string | null>(null);
  const blocked = busy || (change && !bagBack);

  const give = async (rider: RiderChip, putOnDuty: boolean) => {
    if (blocked) return;
    if (!(await sure(`${order.display_code}: ${change ? 'change the rider to' : 'give to'} ${rider.name}?`))) return; // BD-154
    setBusy(true);
    setError(null);
    try {
      await sendEvent(order, {
        event: change ? 'COUNTER_REASSIGN_RIDER' : 'ASSIGN_RIDER_DISPATCH',
        expected_version: change ? (order.assignment?.version ?? order.version) : order.version,
        rider_id: rider.rider_id,
        ...(putOnDuty ? { force_mark_on_duty: true } : {}),
        ...(change ? { custody_confirmed: true, reason: reason.trim() || 'Changed at the counter' } : {}),
      });
      onDone();
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'RIDER_OFF_DUTY') setOffDuty(rider);
      else setError(extractCounterError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const putOnDuty = async (rider: RiderChip) => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.patch(`/riders/${rider.rider_id}/duty`, { is_on_duty: true }, { staffAuth: true });
      onRidersChanged();
    } catch (err) {
      setError(extractCounterError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={change ? `Change rider for ${order.display_code}` : `Choose a rider for ${order.display_code}`}
      subtitle={`${order.area_tag} · ${plain(order.payment_mode)} ${formatInr(order.pricing.total_paise)}`}
      onClose={onClose}
    >
      <div className="space-y-4">
        {error ? <ErrorBanner message={error} /> : null}

        {offDuty ? (
          <div className="space-y-2 rounded-lg border-2 border-cod-orange bg-cod-fill p-3">
            <p className="text-sm font-bold">{offDuty.name} is off duty. Put them on duty and give them this order?</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => void give(offDuty, true)} className={btn.primary}>Yes, give it to {offDuty.name}</button>
              <button type="button" onClick={() => setOffDuty(null)} className={btn.secondary}>Choose another</button>
            </div>
          </div>
        ) : null}

        {change ? (
          <>
            <MustConfirm checked={bagBack} onChange={setBagBack}>
              {notStarted(order) ? 'Rider hasn’t started yet — the bag is still at the counter.' : `The food bag for ${order.display_code} is back at the counter.`}
            </MustConfirm>
            <Field label="Why? (optional)">
              <input type="text" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} className={inputClass} />
            </Field>
          </>
        ) : null}

        <div className="space-y-2">
          <h3 className="font-sans text-sm font-bold">On duty</h3>
          {riders.on_duty.length === 0 ? (
            <p className="text-sm text-muted-ink">No rider is on duty. Choose one below.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {riders.on_duty.map((r) => {
                const same = change && order.assignment?.rider_id === r.rider_id;
                const full = r.active_bags >= 5;
                return (
                  <button key={r.rider_id} type="button" disabled={blocked || full || same} onClick={() => void give(r, false)} className={btn.primary}>
                    {`${r.name} (${same ? 'has it now' : full ? 'full' : r.active_bags})`}
                  </button>
                );
              })}
            </div>
          )}
          <p className="text-[13px] text-muted-ink">The number is how many orders the rider has now. 5 is the most.</p>
        </div>

        {riders.off_duty.length > 0 ? (
          <div className="border-t border-antique-gold/30 pt-3">
            <h3 className="font-sans text-sm font-bold">Off duty</h3>
            <ul className="list-none p-0">
              {riders.off_duty.map((r) => (
                <li key={r.rider_id} className="flex flex-wrap items-center justify-between gap-2 border-b border-antique-gold/25 py-2 text-sm last:border-b-0">
                  <strong>{r.name}</strong>
                  <span className="flex flex-wrap gap-2">
                    <button type="button" disabled={busy} onClick={() => void putOnDuty(r)} className={btn.secondary}>Put on duty</button>
                    <button type="button" disabled={blocked} onClick={() => void give(r, true)} className={btn.primary}>Give order</button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

// ---- 3. Finish a delivery from the counter after calling the customer, or accept that it failed (CT-03).

export function OverrideOrFailureModal({ order, mode, onClose, onDone }: {
  order: OrderDetail;
  mode: 'manual-override' | 'record-cash-override' | 'confirm-failed';
  onClose: () => void;
  onDone: () => void;
}) {
  const sure = useAdminConfirm(); // BD-154
  const failed = mode === 'confirm-failed';
  const cod = order.payment_mode === 'COD';
  const [reason, setReason] = useState('');
  const [called, setCalled] = useState(false);
  const [fault, setFault] = useState<FailureFaultClass>('CUSTOMER_FAULT');
  const [bagBack, setBagBack] = useState(false);
  const [cashKept, setCashKept] = useState<boolean | null>(null); // both answers are allowed; a kept amount goes to the Admin (BD-02)
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blocked = busy || !reason.trim() || !called || (failed && (!bagBack || (cod && cashKept === null)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (blocked) return;
    if (!(await sure(`${order.display_code}: ${failed ? 'mark as not delivered' : 'mark as delivered'}?`))) return; // BD-154
    setBusy(true);
    setError(null);
    try {
      await sendEvent(
        order,
        failed
          ? {
              event: 'COUNTER_CONFIRM_DELIVERY_FAILED',
              expected_version: order.version,
              failure_fault_class: fault,
              reason: reason.trim(),
              voice_verified: true, // C1:L295: the customer was called and the food is back, or the server refuses
              custody_confirmed: true,
              ...(cod ? { cash_returned: cashKept === false } : {}),
            }
          : {
              event: mode === 'record-cash-override' ? 'COUNTER_RECORD_CASH_AND_OVERRIDE' : 'COUNTER_MANUAL_OVERRIDE',
              expected_version: order.assignment?.version ?? order.version,
              override_reason: reason.trim(),
              voice_verified: true,
              // C1:L353: the server records cash only when the rider's phone is dead (BD-138 a)
              ...(mode === 'record-cash-override' ? { reason: 'RIDER_DEVICE_DEAD' } : {}),
            },
      );
      onDone();
      onClose();
    } catch (err) {
      setError(extractCounterError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`${failed ? 'Not delivered' : 'Mark delivered'}: ${order.display_code}`} subtitle={`${plain(order.payment_mode)} · ${formatInr(order.pricing.total_paise)}`} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        {error ? <ErrorBanner message={error} /> : null}
        <p className="rounded-lg bg-soft-cream px-3 py-1 text-sm">
          Customer: <strong>{order.customer.name}</strong> ·{' '}
          <a href={`tel:${order.customer.phone_e164}`} className="inline-flex min-h-11 items-center font-bold text-burnt-brown tabular-nums">{order.customer.phone_e164}</a>
        </p>
        {failed ? (
          <>
            <Field label="Why was it not delivered?" hint={cod ? undefined : 'For our mistake the customer gets the money back. For the customer’s side the Admin decides.'}>
              <select value={fault} onChange={(e) => setFault(e.target.value as FailureFaultClass)} className={inputClass}>
                <option value="CUSTOMER_FAULT">Customer’s side (not at home, refused, wrong address)</option>
                <option value="RESTAURANT_OR_RIDER_FAULT">Our mistake (restaurant or rider)</option>
              </select>
            </Field>
            <MustConfirm checked={called} onChange={setCalled}>I called the customer.</MustConfirm>
            <MustConfirm checked={bagBack} onChange={setBagBack}>The food bag is back at the counter.</MustConfirm>
            {cod ? (
              <fieldset className="border-0 p-0">
                <legend className="pb-1 text-sm font-bold">Does the rider still have this customer’s cash?</legend>
                <div className="flex flex-wrap gap-x-5">
                  {([[false, 'No cash'], [true, 'Yes, the rider has it']] as const).map(([value, label]) => (
                    <label key={label} className="inline-flex min-h-11 items-center gap-2.5 text-sm">
                      <input type="radio" name="cash-kept" checked={cashKept === value} onChange={() => setCashKept(value)} className="h-5 w-5 accent-burnt-brown" />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}
          </>
        ) : (
          <MustConfirm checked={called} onChange={setCalled}>
            I called the customer. They got the food{mode === 'record-cash-override' ? ` and paid ${formatInr(order.pricing.total_paise)} in cash` : '. It was already paid, so there is nothing to collect'}.
          </MustConfirm>
        )}
        <Field label={failed ? 'What happened?' : 'Why are you doing it from here?'}>
          <input
            type="text"
            required
            maxLength={200}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={failed ? 'For example: no one at home, called 3 times' : 'For example: the rider’s phone is dead'}
            className={inputClass}
          />
        </Field>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={btn.secondary}>Go back</button>
          <button type="submit" disabled={blocked} className={failed ? btn.danger : btn.primary}>{busy ? 'Please wait…' : failed ? 'Yes, not delivered' : 'Yes, delivered'}</button>
        </div>
      </form>
    </Modal>
  );
}

// ---- 4. Everything about one order (#27), with its prints (#30). Refunds have their own page.

/** BD-152: the rider has the order but has not tapped "Start delivery" yet. */
export const notStarted = (o: OrderDetail): boolean => o.assignment?.status === 'ASSIGNED' && !o.assignment.started_at;
/** C1:L355 / assignment.ts ACTIVE: the states the Counter can change the rider from. */
const CAN_CHANGE_RIDER = ['ASSIGNED', 'AWAITING_COD_SETTLEMENT', 'AWAITING_OTP', 'OTP_LOCKED'];

export function OrderDetailDrawer({ orderId, onClose, onChangeRider }: { orderId: string; onClose: () => void; onChangeRider?: (order: OrderDetail) => void }) {
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setOrder(await apiClient.get<OrderDetail>(`/orders/${orderId}`, { staffAuth: true }));
    } catch (err) {
      setError(extractCounterError(err).message);
    }
  }, [orderId]);

  useEffect(() => {
    void load();
  }, [load]);

  const print = async (job: 'REPRINT' | 'KOT_REPRINT', printer: 'COUNTER_BILL' | 'KITCHEN_KOT') => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await apiClient.post(`/orders/${orderId}/reprint`, { job_type: job, target_printer_role: printer }, { idempotent: true, staffAuth: true });
      setDone(`Sent to the ${plain(printer).toLowerCase()}.`);
      await load();
    } catch (err) {
      setError(extractCounterError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const block = 'border-t border-antique-gold/30 pt-3';
  return (
    <Modal title={order ? `Order ${order.display_code}` : 'Order'} subtitle={order ? plain(order.status) : undefined} onClose={onClose} maxWidthClass="max-w-xl">
      <div className="space-y-3 text-sm">
        {error ? <ErrorBanner message={error} onRetry={order ? undefined : () => void load()} /> : null}
        {done ? <Done>{done}</Done> : null}
        {!order ? (
          error ? null : <SkeletonCard lines={5} />
        ) : (
          <>
            <section>
              <p className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-base">{order.customer.name}</strong>
                <a href={`tel:${order.customer.phone_e164}`} className={`${btn.secondary} tabular-nums no-underline`}>Call {order.customer.phone_e164}</a>
              </p>
              <p className="mt-1">
                {[order.customer.address.house_no, order.customer.address.colony_or_street, order.customer.address.landmark, order.area_tag]
                  .filter((x): x is string => typeof x === 'string' && x.length > 0)
                  .join(', ')}
              </p>
              {order.special_instructions ? <p className="mt-2 rounded-lg bg-soft-cream px-3 py-2 font-bold text-rust-brown">Note: {order.special_instructions}</p> : null}
            </section>

            <section className={`${block} space-y-1.5 tabular-nums`}>
              {order.items.map((it, i) => (
                <div key={i} className="flex justify-between gap-3">
                  <span>{it.qty} × {it.name}{it.variant_label === 'Standard' ? '' : ` (${it.variant_label})`}{it.note ? <strong className="text-rust-brown"> ({it.note})</strong> : null}</span>
                  <strong>{formatInr(it.line_total_paise, true)}</strong>
                </div>
              ))}
              <div className="flex justify-between gap-3 pt-1 text-base font-bold">
                <span>Total ({plain(order.payment_mode)})</span>
                <span>{formatInr(order.pricing.total_paise, true)}</span>
              </div>
            </section>

            {order.refund ? (
              <section className={`${block} flex flex-wrap items-center justify-between gap-2`}>
                <p>Refund {formatInr(order.refund.amount_paise)}: <strong>{plain(order.refund.status)}</strong></p>
                <span className="text-muted-ink">The Admin handles refunds.</span>
              </section>
            ) : null}

            <section className={`${block} space-y-2`}>
              <div className="flex flex-wrap gap-2">
                {onChangeRider && order.status === 'DISPATCHED' && order.assignment && CAN_CHANGE_RIDER.includes(order.assignment.status) ? (
                  <button type="button" onClick={() => onChangeRider(order)} className={notStarted(order) ? btn.primary : btn.secondary}>Change rider</button>
                ) : null}
                <button type="button" disabled={busy} onClick={() => void print('REPRINT', 'COUNTER_BILL')} className={btn.secondary}>Print bill</button>
                <button type="button" disabled={busy} onClick={() => void print('KOT_REPRINT', 'KITCHEN_KOT')} className={btn.secondary}>Print kitchen slip</button>
                <button type="button" disabled={busy} onClick={() => void print('KOT_REPRINT', 'COUNTER_BILL')} className={btn.secondary}>Kitchen slip on the bill printer</button>
              </div>
              {order.print_jobs.length > 0 ? (
                <ul className="list-none space-y-1 p-0 text-[13px] text-muted-ink tabular-nums">
                  {order.print_jobs.map((p) => (
                    <li key={p.id} className="flex justify-between gap-3">
                      <span>{plain(p.job_type)} · {plain(p.printer_role)}</span>
                      <span>{plain(p.status)} · {formatIstTime(p.created_at)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          </>
        )}
      </div>
    </Modal>
  );
}
