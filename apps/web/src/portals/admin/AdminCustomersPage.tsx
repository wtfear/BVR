// Customers: recent orders first, then find one by mobile number or order number (owner 2026-12-16, BD-132).
// The number typed here travels in the request body, never in an address (A-8, G2).
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type {
  AdminCustomerAnonymizeResponse,
  AdminCustomerBlockResponse,
  AdminCustomerLookupBody,
  AdminCustomerLookupResponse,
  AdminCustomerSummary,
  OrderDetail,
  PaginatedResponse,
} from '../../api/types';
import { formatInr, formatIstDateTime, many, useSafePost } from '../../components/staff/format';
import { btn, Done, Fact, Field, inputClass, Modal, Pill, Row, Section } from '../../components/staff/ui';
import { plain } from '../../components/staff/words';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useAdmin } from './AdminContext';

const ORDER_CODE = /^NLG-\d{6}-\d{3,6}$/;

/** A mobile number in any usual spelling, or an order number; null when it is neither. */
export function lookupBody(typed: string): AdminCustomerLookupBody | null {
  const code = typed.trim().toUpperCase();
  if (ORDER_CODE.test(code)) return { display_code: code };
  const digits = typed.replace(/[\s+()-]/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) ? { phone: digits } : null;
}

export function AdminCustomersPage() {
  const { lastOrderSignal } = useAdmin();
  const post = useSafePost();
  const [recent, setRecent] = useState<OrderDetail[] | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const [open, setOpen] = useState<AdminCustomerSummary | null>(null);
  const [reason, setReason] = useState('');
  const [erasing, setErasing] = useState(false);
  const [confirmWord, setConfirmWord] = useState('');
  const [dialogError, setDialogError] = useState<string | null>(null);

  const loadRecent = useCallback(async () => {
    try {
      const res = await apiClient.get<PaginatedResponse<OrderDetail>>('/orders?limit=20', { staffAuth: true });
      setRecent(res.data);
      setError(null);
    } catch (err) {
      setError(friendlyError(err).message);
    }
  }, []);

  useEffect(() => {
    void loadRecent();
  }, [loadRecent, lastOrderSignal]);

  const find = async (body: AdminCustomerLookupBody) => {
    setBusy(true);
    setError(null);
    setDone(null);
    setNotFound(false);
    try {
      const res = await apiClient.post<AdminCustomerLookupResponse>('/admin/customers/lookup', body, { staffAuth: true });
      if (!res.customer) return setNotFound(true);
      setReason('');
      setDialogError(null);
      setErasing(false);
      setConfirmWord('');
      setOpen(res.customer);
    } catch (err) {
      setError(friendlyError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const search = (e: FormEvent) => {
    e.preventDefault();
    const body = lookupBody(typed);
    if (body) void find(body);
    else setError('Type a 10-digit mobile number, or an order number like NLG-261213-101.');
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setDialogError(null);
    try {
      await work();
    } catch (err) {
      setDialogError(friendlyError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const block = (c: AdminCustomerSummary) =>
    run(async () => {
      const res = await apiClient.patch<AdminCustomerBlockResponse>(`/admin/customers/${c.id}`, { is_blocked: !c.is_blocked, reason: reason.trim() }, { staffAuth: true });
      setOpen({ ...c, is_blocked: res.is_blocked });
      setReason('');
    });

  const erase = (c: AdminCustomerSummary) =>
    run(async () => {
      const res = await post<AdminCustomerAnonymizeResponse>(`/admin/customers/${c.id}/anonymize`, { reason: 'The customer asked us to delete their details' });
      setOpen(null);
      setDone(`The customer’s details were deleted from ${many(res.orders_scrubbed, 'order')}.`);
      await loadRecent();
    });

  return (
    <div className="space-y-4">
      {error ? <ErrorBanner message={error} /> : null}
      {done ? <Done>{done}</Done> : null}

      <Section title="Find a customer">
        <form onSubmit={search} className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field label="Mobile number or order number" className="flex-1">
            <input type="text" required value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="98480 12345 or NLG-261213-101" className={inputClass} />
          </Field>
          <button type="submit" disabled={busy} className={btn.primary}>{busy ? 'Looking…' : 'Find'}</button>
        </form>
        {notFound ? <p role="status" className="mt-3 text-sm font-bold">No customer found. Check the number and try again.</p> : null}
      </Section>

      {recent === null ? (
        error ? null : <SkeletonCard lines={5} />
      ) : recent.length === 0 ? (
        <EmptyState title="No orders yet" description="Customers show here after their first order." />
      ) : (
        <Section title="Recent orders">
          <ul className="list-none p-0">
            {recent.map((o) => (
              <Row
                key={o.id}
                actions={
                  <>
                    <a href={`tel:${o.customer.phone_e164}`} aria-label={`Call ${o.customer.name}`} className={`${btn.secondary} no-underline`}>Call</a>
                    <button type="button" disabled={busy} aria-label={`Open ${o.customer.name}, ${o.display_code}`} onClick={() => void find({ display_code: o.display_code })} className={btn.secondary}>
                      Open customer
                    </button>
                  </>
                }
              >
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <strong>{o.customer.name}</strong>
                  <strong className="tabular-nums">{formatInr(o.pricing.total_paise)}</strong>
                  <Pill tone={o.status === 'DELIVERED' ? 'ok' : 'quiet'}>{plain(o.status)}</Pill>
                </p>
                <p className="mt-1 text-[13px] text-muted-ink tabular-nums">{o.display_code} · {formatIstDateTime(o.created_at)} · {o.area_tag}</p>
              </Row>
            ))}
          </ul>
        </Section>
      )}

      {open ? (
        <Modal title={open.name ?? 'Customer'} subtitle={open.phone_masked ?? 'Details deleted'} onClose={() => { if (!busy) setOpen(null); }}>
          <div className="space-y-4">
            {dialogError ? <ErrorBanner message={dialogError} /> : null}
            <div className="grid grid-cols-2 gap-3">
              <Fact label="Orders delivered">{open.delivered_orders_count}</Fact>
              <Fact label="Orders open now">{open.open_orders}</Fact>
              <Fact label="First seen">{formatIstDateTime(open.created_at)}</Fact>
              <Fact label="Last order">{formatIstDateTime(open.last_order_at)}</Fact>
            </div>
            <p className="text-sm">{open.is_blocked ? <Pill tone="bad">Blocked: cannot order</Pill> : <Pill tone="ok">Can order</Pill>}</p>

            {open.phone_masked === null ? (
              <p className="text-sm text-muted-ink">This customer’s details were deleted.</p>
            ) : (
              <>
                <form onSubmit={(e) => { e.preventDefault(); void block(open); }} className="space-y-2 border-t border-antique-gold/30 pt-3">
                  <Field label={open.is_blocked ? 'Why unblock?' : 'Why block?'} hint="Do not write the customer’s name or number here.">
                    <input type="text" required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: refused 3 orders" className={inputClass} />
                  </Field>
                  <button type="submit" disabled={busy || reason.trim().length < 3} className={`${open.is_blocked ? btn.ok : btn.softDanger} w-full`}>
                    {open.is_blocked ? 'Unblock customer' : 'Block customer'}
                  </button>
                </form>

                <div className="space-y-2 border-t border-antique-gold/30 pt-3">
                  {!erasing ? (
                    <button type="button" onClick={() => setErasing(true)} className={`${btn.secondary} w-full`}>Delete this customer’s details</button>
                  ) : (
                    <form onSubmit={(e) => { e.preventDefault(); void erase(open); }} className="space-y-2 rounded-lg border-2 border-non-veg-red bg-danger-soft p-3">
                      <p className="text-sm">
                        <strong>This cannot be undone.</strong> The name, mobile number and address are deleted everywhere. Amounts stay for tax. Do this only when the customer asks for it.
                      </p>
                      {open.open_orders > 0 ? <p className="text-sm font-bold text-non-veg-red">This customer has {many(open.open_orders, 'open order')}. Finish that first.</p> : null}
                      <Field label="Type DELETE to confirm">
                        <input type="text" autoComplete="off" value={confirmWord} onChange={(e) => setConfirmWord(e.target.value)} className={inputClass} />
                      </Field>
                      <div className="flex flex-wrap justify-end gap-2">
                        <button type="button" disabled={busy} onClick={() => setErasing(false)} className={btn.secondary}>Cancel</button>
                        <button type="submit" disabled={busy || open.open_orders > 0 || confirmWord.trim() !== 'DELETE'} className={btn.danger}>Delete for ever</button>
                      </div>
                    </form>
                  )}
                </div>
              </>
            )}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
