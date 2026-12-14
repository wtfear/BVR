import { useCallback, useRef, useState } from 'react';
import { apiClient } from '../../api/client';
import type {
  AdminCustomerAnonymizeResponse,
  AdminCustomerBlockBody,
  AdminCustomerBlockResponse,
  AdminCustomerLookupBody,
  AdminCustomerLookupResponse,
  AdminCustomerSummary,
  OrderDetail,
} from '../../api/types';
import { EmptyState, ErrorBanner } from '../../components/ui/StatePrimitives';
import { AdminModal, AdminSectionCard, PendingEndpointNotice } from './AdminUi';
import {
  extractAdminError,
  formatInr,
  formatIstDateTime,
  isPendingEndpointError,
  shouldPreserveIdempotencyKey,
} from './adminUtils';

interface AdminCustomerView extends AdminCustomerSummary {
  anonymized_at?: string | null;
}

const DISPLAY_CODE_RE = /^NLG-\d{6}-\d{3,}$/;

function buildCustomerLookupPayload(rawInput: string): AdminCustomerLookupBody | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (/^nlg-/i.test(trimmed)) {
    const upper = trimmed.toUpperCase();
    return DISPLAY_CODE_RE.test(upper) ? { display_code: upper } : null;
  }
  return { phone: trimmed };
}

export function AdminCustomersPage() {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [pendingA8, setPendingA8] = useState(false);
  const [notFoundQuery, setNotFoundQuery] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [customers, setCustomers] = useState<AdminCustomerView[]>([]);
  const [selected, setSelected] = useState<AdminCustomerView | null>(null);

  // Customer block / unblock form (A-26)
  const [blockReason, setBlockReason] = useState('');
  const [blockBusy, setBlockBusy] = useState(false);

  // DPDP Anonymize (#76)
  const [anonModalTarget, setAnonModalTarget] = useState<{
    id: string;
    label: string;
    openOrders: number;
  } | null>(null);
  const [anonReason, setAnonReason] = useState('Customer DPDP Act 2023 erasure request verified');
  const [anonConfirmText, setAnonConfirmText] = useState('');
  const [anonBusy, setAnonBusy] = useState(false);
  const [anonResult, setAnonResult] = useState<AdminCustomerAnonymizeResponse | null>(null);

  // Direct customer UUID / order lookup fallback
  const [directUuid, setDirectUuid] = useState('');
  const [directOrderId, setDirectOrderId] = useState('');

  const anonInFlightRef = useRef(false);
  const anonKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;

    const payload = buildCustomerLookupPayload(trimmed);
    if (!payload) {
      setErrorMsg('Order code must match NLG-YYMMDD-NNN (e.g. NLG-261213-101).');
      return;
    }

    setSearching(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    setNotFoundQuery(null);
    try {
      // Security: send customer mobile or order display_code in POST JSON body, never in URL query logs
      const res = await apiClient.post<AdminCustomerLookupResponse>(
        '/admin/customers/lookup',
        payload,
        { staffAuth: true },
      );

      setPendingA8(false);
      if (!res.customer) {
        setCustomers([]);
        setSelected(null);
        setNotFoundQuery('display_code' in payload ? payload.display_code : payload.phone);
        return;
      }

      setCustomers([res.customer]);
      setSelected(res.customer);
    } catch (err) {
      if (isPendingEndpointError(err)) {
        setPendingA8(true);
      } else {
        setErrorMsg(extractAdminError(err).message);
      }
    } finally {
      setSearching(false);
    }
  };

  const handleLookupOrderCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    const oid = directOrderId.trim();
    if (!oid) return;
    setSearching(true);
    setErrorMsg(null);
    try {
      const order = await apiClient.get<OrderDetail>(
        `/orders/${encodeURIComponent(oid)}`,
        { staffAuth: true },
      );
      setNoticeMsg(
        `Order ${order.display_code}: ${order.customer.name} (${order.customer.phone_e164}) · Total ${formatInr(order.pricing.total_paise)}`,
      );
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setSearching(false);
    }
  };

  const handleToggleBlock = async (target: AdminCustomerView, block: boolean) => {
    const cleanReason = blockReason.trim();
    if (cleanReason.length < 3) {
      setErrorMsg('Enter an audit reason (min 3 characters) to block or unblock this customer.');
      return;
    }
    setBlockBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const body: AdminCustomerBlockBody = {
        is_blocked: block,
        reason: cleanReason,
      };
      const res = await apiClient.patch<AdminCustomerBlockResponse>(
        `/admin/customers/${encodeURIComponent(target.id)}`,
        body,
        { staffAuth: true },
      );

      setNoticeMsg(
        `${target.name ?? res.id} status updated to ${res.is_blocked ? 'Blocked' : 'Active'}.`,
      );
      setCustomers((prev) =>
        prev.map((c) => (c.id === res.id ? { ...c, is_blocked: res.is_blocked } : c)),
      );
      setSelected((prev) =>
        prev && prev.id === res.id ? { ...prev, is_blocked: res.is_blocked } : prev,
      );
      setBlockReason('');
    } catch (err) {
      if (isPendingEndpointError(err)) {
        setPendingA8(true);
      }
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBlockBusy(false);
    }
  };

  const handleRunAnonymize = useCallback(async () => {
    if (!anonModalTarget || anonInFlightRef.current) return;
    if (anonConfirmText.trim() !== 'ANONYMIZE') return;
    const cleanReason = anonReason.trim();
    if (cleanReason.length < 3) {
      setErrorMsg('Anonymization audit reason is required.');
      return;
    }

    const fingerprint = `${anonModalTarget.id}:${cleanReason}`;
    if (!anonKeyRef.current || anonKeyRef.current.fingerprint !== fingerprint) {
      anonKeyRef.current = { fingerprint, key: crypto.randomUUID() };
    }

    anonInFlightRef.current = true;
    setAnonBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiClient.post<AdminCustomerAnonymizeResponse>(
        `/admin/customers/${encodeURIComponent(anonModalTarget.id)}/anonymize`,
        { reason: cleanReason },
        {
          staffAuth: true,
          idempotent: true,
          idempotencyKey: anonKeyRef.current.key,
        },
      );
      anonKeyRef.current = null;
      setAnonResult(res);
      setAnonModalTarget(null);
      setAnonConfirmText('');
      setCustomers((prev) =>
        prev.map((c) =>
          c.id === res.customer_id
            ? {
                ...c,
                name: 'DPDP-ANON',
                phone_masked: null,
                anonymized_at: res.anonymized_at,
              }
            : c,
        ),
      );
      setSelected((prev) =>
        prev && prev.id === res.customer_id
          ? {
              ...prev,
              name: 'DPDP-ANON',
              phone_masked: null,
              anonymized_at: res.anonymized_at,
            }
          : prev,
      );
      setNoticeMsg(
        `Customer ${res.customer_id} anonymized (${res.orders_scrubbed} order records scrubbed).`,
      );
    } catch (err) {
      if (!shouldPreserveIdempotencyKey(err)) {
        anonKeyRef.current = null;
      }
      setErrorMsg(extractAdminError(err).message);
    } finally {
      anonInFlightRef.current = false;
      setAnonBusy(false);
    }
  }, [anonConfirmText, anonModalTarget, anonReason]);

  return (
    <div className="space-y-4">
      {pendingA8 ? (
        <PendingEndpointNotice
          endpoint="POST /api/admin/customers/lookup (A-8) & PATCH /api/admin/customers/:id (A-26)"
          detail="Customer lookup or block/unblock route returned 404/501. Direct Order UUID inspection (#27) and DPDP Anonymization by Customer UUID (#76) below remain ready."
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

      {anonResult ? (
        <div
          role="status"
          className="rounded-[10px] border border-antique-gold bg-soft-cream p-3.5 text-xs text-dark-espresso"
        >
          <p className="m-0 font-bold">DPDP Act 2023 Erasure Completed (#76)</p>
          <p className="m-0 mt-1 tabular-nums">
            Customer ID: <span className="font-mono">{anonResult.customer_id}</span> ·
            Orders scrubbed: <strong>{anonResult.orders_scrubbed}</strong> · Completed:{' '}
            {formatIstDateTime(anonResult.anonymized_at)} IST
          </p>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Exact-Match Lookup (A-8) */}
        <div className="xl:col-span-7 space-y-4">
          <AdminSectionCard
            title="Exact-Match Customer Directory Lookup (A-8)"
            subtitle="Searches send exact 10-digit mobile or order code in POST body — never in URL query logs."
          >
            <form onSubmit={(e) => void handleLookup(e)} className="flex flex-wrap gap-2 text-xs">
              <input
                type="text"
                required
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Exact mobile (+91XXXXXXXXXX) or order code (NLG-...)"
                className="min-h-10 flex-1 min-w-56 rounded-lg border border-antique-gold/50 px-3 py-2"
              />
              <button
                type="submit"
                disabled={searching}
                className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory"
              >
                {searching ? 'Searching…' : 'Lookup Customer'}
              </button>
            </form>

            <div className="mt-4">
              {customers.length === 0 ? (
                <EmptyState
                  title={notFoundQuery ? 'No matching customer found' : 'Search by exact mobile or order code'}
                  description={
                    notFoundQuery
                      ? `No customer matched "${notFoundQuery}". Verify the exact mobile number or NLG-YYMMDD-NNN order code.`
                      : 'For DPDP minimization, customer lists are fetched strictly on exact-match lookup.'
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-antique-gold/30 bg-warm-ivory text-[11px] font-bold uppercase text-muted-ink">
                        <th className="p-2.5">Customer</th>
                        <th className="p-2.5">Mobile (Masked)</th>
                        <th className="p-2.5">Orders</th>
                        <th className="p-2.5">Account Status</th>
                        <th className="p-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {customers.map((c) => (
                        <tr key={c.id} className="border-b border-antique-gold/20">
                          <td className="p-2.5 font-bold text-dark-espresso">
                            {c.name ?? 'Customer'}
                          </td>
                          <td className="p-2.5 font-mono tabular-nums">
                            {c.phone_masked ?? 'Redacted'}
                          </td>
                          <td className="p-2.5 tabular-nums">
                            {c.delivered_orders_count} delivered
                            {c.open_orders > 0 ? ` · ${c.open_orders} open` : ''}
                          </td>
                          <td className="p-2.5">
                            {c.anonymized_at ? (
                              <span className="rounded-full bg-warm-ivory px-2 py-0.5 text-[10px] font-bold text-muted-ink">
                                Anonymized
                              </span>
                            ) : c.is_blocked ? (
                              <span className="rounded-full bg-danger-soft px-2 py-0.5 text-[10px] font-bold text-non-veg-red">
                                Blocked
                              </span>
                            ) : (
                              <span className="rounded-full bg-prepaid-soft px-2 py-0.5 text-[10px] font-bold text-prepaid-green">
                                Active
                              </span>
                            )}
                          </td>
                          <td className="p-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => setSelected(c)}
                              className="rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1 font-bold"
                            >
                              Manage
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </AdminSectionCard>

          <AdminSectionCard
            title="Inspect Order Customer Snapshot (#27)"
            subtitle="Read customer contact attached to an order UUID when investigating disputes."
          >
            <form
              onSubmit={(e) => void handleLookupOrderCustomer(e)}
              className="flex flex-wrap gap-2 text-xs"
            >
              <input
                type="text"
                value={directOrderId}
                onChange={(e) => setDirectOrderId(e.target.value)}
                placeholder="Order UUID"
                className="min-h-10 flex-1 rounded-lg border border-antique-gold/50 px-3 py-2 font-mono"
              />
              <button
                type="submit"
                disabled={searching || !directOrderId.trim()}
                className="min-h-10 rounded-lg border border-antique-gold bg-soft-cream px-4 font-bold text-dark-espresso"
              >
                Inspect Order
              </button>
            </form>
          </AdminSectionCard>
        </div>

        {/* Right Panel: Customer Block/Unblock (A-26) + DPDP Erasure (#76) */}
        <div className="xl:col-span-5 space-y-4">
          {selected ? (
            <AdminSectionCard
              title={selected.name ?? 'Selected Customer'}
              subtitle={`UUID: ${selected.id}`}
            >
              <div className="space-y-4 text-xs">
                <div className="rounded-lg border border-antique-gold/30 bg-warm-ivory/60 p-3 space-y-1.5 tabular-nums">
                  <p className="m-0 font-bold">
                    Mobile: {selected.phone_masked ?? 'Redacted'}
                  </p>
                  <p className="m-0 text-dark-espresso">
                    Delivered Orders: <strong>{selected.delivered_orders_count}</strong> · Open Orders:{' '}
                    <strong>{selected.open_orders}</strong>
                  </p>
                  <p className="m-0 text-muted-ink">
                    Customer Status:{' '}
                    <strong className={selected.is_blocked ? 'text-non-veg-red' : 'text-prepaid-green'}>
                      {selected.is_blocked ? 'Blocked' : 'Active'}
                    </strong>
                  </p>
                  <p className="m-0 text-muted-ink">
                    Created: {formatIstDateTime(selected.created_at)} IST · Last Order:{' '}
                    {selected.last_order_at ? `${formatIstDateTime(selected.last_order_at)} IST` : 'Never'}
                  </p>
                </div>

                {!selected.anonymized_at ? (
                  <>
                    <div className="space-y-2 border-b border-antique-gold/25 pb-4">
                      <label className="block font-bold">
                        Block / Unblock Customer Audit Reason
                        <input
                          type="text"
                          value={blockReason}
                          onChange={(e) => setBlockReason(e.target.value)}
                          placeholder="e.g., Repeated COD rejections / Manager review"
                          className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={blockBusy}
                        onClick={() => void handleToggleBlock(selected, !selected.is_blocked)}
                        className={`min-h-10 w-full rounded-lg font-bold ${
                          selected.is_blocked
                            ? 'bg-veg-green text-crisp-white'
                            : 'border border-non-veg-red bg-danger-soft text-non-veg-red'
                        }`}
                      >
                        {blockBusy
                          ? 'Updating…'
                          : selected.is_blocked
                            ? 'Unblock Customer (A-26)'
                            : 'Block Customer (A-26)'}
                      </button>
                    </div>

                    <div className="rounded-lg border-2 border-non-veg-red/60 bg-danger-soft/60 p-3.5 space-y-2">
                      <p className="m-0 font-extrabold text-non-veg-red">
                        DPDP Act 2023 · Right to Erasure (Irreversible)
                      </p>
                      <p className="m-0 text-[11px] text-dark-espresso">
                        Scrubs customer name, mobile, and street address across all tables while retaining anonymized GST tax totals (`#76`).
                      </p>
                      {selected.open_orders > 0 ? (
                        <div className="rounded-md border border-cod-orange/50 bg-cod-fill px-2.5 py-2 text-[11px] font-semibold text-rust-brown">
                          Open orders detected ({selected.open_orders}): backend refuses DPDP erasure while open orders are active.
                        </div>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => {
                          setAnonConfirmText('');
                          setAnonModalTarget({
                            id: selected.id,
                            label: selected.name ?? selected.id,
                            openOrders: selected.open_orders,
                          });
                        }}
                        className="min-h-10 w-full rounded-lg bg-non-veg-red font-bold text-crisp-white"
                      >
                        Anonymize Customer PII (#76)
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="m-0 font-bold text-muted-ink">
                    This customer record has already been anonymized under DPDP.
                  </p>
                )}
              </div>
            </AdminSectionCard>
          ) : null}

          <AdminSectionCard
            title="Direct DPDP Erasure by Customer UUID (#76)"
            subtitle="Execute Class A anonymization directly by customer UUID."
          >
            <div className="space-y-2.5 text-xs">
              <label className="block font-bold">
                Customer UUID
                <input
                  type="text"
                  value={directUuid}
                  onChange={(e) => setDirectUuid(e.target.value)}
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 font-mono"
                />
              </label>
              <button
                type="button"
                disabled={!directUuid.trim()}
                onClick={() => {
                  setAnonConfirmText('');
                  setAnonModalTarget({
                    id: directUuid.trim(),
                    label: directUuid.trim(),
                    openOrders: 0,
                  });
                }}
                className="min-h-10 rounded-lg border border-non-veg-red bg-danger-soft px-4 font-bold text-non-veg-red disabled:opacity-50"
              >
                Open Erasure Confirmation
              </button>
            </div>
          </AdminSectionCard>
        </div>
      </div>

      {/* High-Friction DPDP Anonymize Confirmation Modal */}
      {anonModalTarget ? (
        <AdminModal
          title="Irreversible DPDP Erasure (#76)"
          subtitle={`Target customer: ${anonModalTarget.label}`}
          onClose={() => {
            if (!anonBusy) setAnonModalTarget(null);
          }}
        >
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-non-veg-red bg-danger-soft p-3 text-non-veg-red font-semibold">
              This permanently overwrites name, mobile number, and delivery addresses with redacted placeholders across customer and historical order tables. Financial GST tax ledger rows stay intact.
            </div>
            {anonModalTarget.openOrders > 0 ? (
              <div className="rounded-lg border border-cod-orange/50 bg-cod-fill p-2.5 font-semibold text-rust-brown">
                Customer currently has {anonModalTarget.openOrders} open order(s); erasure will fail until those orders are closed.
              </div>
            ) : null}

            <label className="block font-bold">
              Audit Reason (required)
              <input
                type="text"
                value={anonReason}
                onChange={(e) => setAnonReason(e.target.value)}
                className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2"
              />
            </label>

            <label className="block font-bold">
              Type <span className="font-mono text-non-veg-red">ANONYMIZE</span> to confirm
              <input
                type="text"
                value={anonConfirmText}
                onChange={(e) => setAnonConfirmText(e.target.value)}
                placeholder="ANONYMIZE"
                className="mt-1 w-full rounded-lg border border-non-veg-red/50 px-3 py-2 font-mono font-bold"
              />
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={anonBusy}
                onClick={() => setAnonModalTarget(null)}
                className="min-h-10 rounded-lg border border-antique-gold/50 px-4 font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  anonBusy ||
                  anonConfirmText.trim() !== 'ANONYMIZE' ||
                  anonReason.trim().length < 3
                }
                onClick={() => void handleRunAnonymize()}
                className="min-h-10 rounded-lg bg-non-veg-red px-4 font-bold text-crisp-white disabled:opacity-50"
              >
                {anonBusy ? 'Scrubbing PII…' : 'Confirm Irreversible Erasure'}
              </button>
            </div>
          </div>
        </AdminModal>
      ) : null}
    </div>
  );
}
