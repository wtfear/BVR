// Refunds for the Admin and the Counter (owner 2026-12-16, BD-132 f). Instant refunds and refunds by choice are for the
// Admin only (G4, BD-R24); the server checks this too.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiClient } from '../../api/client';
import { friendlyError, PlainMessage } from '../../api/friendlyError';
import type { OrderDetail, PaginatedResponse, RefundExecuteResponse, RefundRow, RefundsList, RefundSpeed } from '../../api/types';
import { EmptyState, ErrorBanner, SkeletonCard } from '../ui/StatePrimitives';
import { formatInr, formatIstDateTime, useSafePost } from './format';
import { btn, Choices, Done, Field, inputClass, Modal, Pill, Row, Section } from './ui';
import { plain } from './words';

type View = 'todo' | 'done';
const VIEWS = [['todo', 'To do'], ['done', 'Finished']] as const;
/** With no status the server sends the unfinished ones; finished ones are asked for by name. */
const PATHS: Record<View, string[]> = {
  todo: ['/refunds'],
  done: ['/refunds?status=REFUND_CONFIRMED', '/refunds?status=MANUAL_DASHBOARD_CONFIRMED'],
};
const canSend = (r: RefundRow) => r.status === 'REFUND_DUE' || r.status === 'REFUND_FAILED';
const codeOf = (r: RefundRow) => r.display_code ?? 'No order';

export function RefundsPage({ isAdmin, refreshKey }: { isAdmin: boolean; refreshKey: number }) {
  const post = useSafePost();
  const [view, setView] = useState<View>('todo');
  const [rows, setRows] = useState<RefundRow[] | null>(null);
  const [choice, setChoice] = useState<OrderDetail[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const [sending, setSending] = useState<RefundRow | null>(null);
  const [speed, setSpeed] = useState<RefundSpeed>('STANDARD');
  const [byHand, setByHand] = useState<RefundRow | null>(null);
  const [bankNumber, setBankNumber] = useState('');
  const [note, setNote] = useState('');
  const [giving, setGiving] = useState<OrderDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const pages = await Promise.all(PATHS[view].map((path) => apiClient.get<RefundsList>(path, { staffAuth: true })));
      setRows(pages.flatMap((p) => p.data).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)));
      if (isAdmin) {
        const failed = await apiClient.get<PaginatedResponse<OrderDetail>>('/orders?status=DELIVERY_FAILED&limit=50', { staffAuth: true });
        setChoice(failed.data.filter((o) => o.refund_eligibility === 'ADMIN_DISCRETION' && !o.refund));
      }
      setError(null);
    } catch (err) {
      setError(friendlyError(err).message);
    }
  }, [view, isAdmin]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const openDialog = (open: () => void) => {
    setDialogError(null);
    setDone(null);
    setNote('');
    setBankNumber('');
    setSpeed('STANDARD');
    open();
  };

  const run = async (work: () => Promise<string>, close: () => void) => {
    setBusy(true);
    setDialogError(null);
    try {
      setDone(await work());
      close();
      await load();
    } catch (err) {
      setDialogError(friendlyError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const send = (r: RefundRow) =>
    run(async () => {
      const res = await post<RefundExecuteResponse>(`/refunds/${r.id}/execute`, { refund_speed: speed });
      if (res.status === 'REFUND_FAILED') throw new PlainMessage('Cashfree did not accept this refund. Try again later, or do it on the Cashfree website and press “Already refunded”.');
      return res.status === 'REFUND_CONFIRMED'
        ? `${formatInr(r.amount_paise)} was refunded for ${codeOf(r)}.`
        : `The refund of ${formatInr(r.amount_paise)} for ${codeOf(r)} was sent. This page shows when the bank finishes it.`;
    }, () => setSending(null));

  const saveByHand = (e: FormEvent, r: RefundRow) => {
    e.preventDefault();
    void run(async () => {
      await post(`/refunds/${r.id}/manual-confirm`, { refund_arn: bankNumber.trim(), reason: note.trim() || 'Refunded in the Cashfree website' });
      return `Saved: ${codeOf(r)} was refunded by hand.`;
    }, () => setByHand(null));
  };

  const give = (e: FormEvent, o: OrderDetail) => {
    e.preventDefault();
    void run(async () => {
      await post(`/orders/${o.id}/transition`, { event: 'ADMIN_DISCRETIONARY_REFUND', expected_version: o.version, reason: note.trim() });
      return `Refund added for ${o.display_code}. Now press “Send refund”.`;
    }, () => {
      setGiving(null);
      setView('todo');
    });
  };

  const dialogButtons = (label: string, close: () => void) => (
    <div className="flex flex-wrap justify-end gap-2 pt-1">
      <button type="button" disabled={busy} onClick={close} className={btn.secondary}>Cancel</button>
      <button type="submit" disabled={busy} className={btn.primary}>{busy ? 'Please wait…' : label}</button>
    </div>
  );

  return (
    <div className="space-y-4">
      {done ? <Done>{done}</Done> : null}
      {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}

      <Choices label="Which refunds" options={VIEWS} value={view} onChange={(v) => { setRows(null); setView(v); }} />

      {rows === null ? (
        error ? null : <SkeletonCard lines={4} />
      ) : rows.length === 0 ? (
        <EmptyState
          title={view === 'todo' ? 'No refunds to do' : 'No finished refunds yet'}
          description={view === 'todo' ? 'When an order paid online is cancelled, its refund shows here.' : 'Refunds that reached the customer show here.'}
        />
      ) : (
        <Section
          title={view === 'todo' ? 'Refunds to do' : 'Finished refunds'}
          subtitle={view === 'todo' ? 'Press “Send refund” to return the money to the customer’s bank or UPI.' : undefined}
        >
          <ul className="list-none p-0">
            {rows.map((r) => (
              <Row
                key={r.id}
                actions={canSend(r) ? (
                  <>
                    <button type="button" className={btn.primary} onClick={() => openDialog(() => setSending(r))}>
                      {r.status === 'REFUND_FAILED' ? 'Try again' : 'Send refund'}
                    </button>
                    <button type="button" className={btn.secondary} onClick={() => openDialog(() => setByHand(r))}>Already refunded</button>
                  </>
                ) : undefined}
              >
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <strong className="tabular-nums">{codeOf(r)}</strong>
                  <strong className="text-burnt-brown tabular-nums">{formatInr(r.amount_paise)}</strong>
                  <Pill tone={r.status === 'REFUND_FAILED' ? 'bad' : view === 'done' ? 'ok' : 'wait'}>{plain(r.status)}</Pill>
                </p>
                <p className="mt-1 text-[13px] text-muted-ink">
                  {plain(r.reason)} · {formatIstDateTime(r.confirmed_at ?? r.created_at)}
                </p>
                {r.refund_arn ? <p className="text-[13px] text-muted-ink">Bank number: {r.refund_arn}</p> : null}
                {r.order_id === null ? <p className="text-[13px] text-muted-ink">Cashfree payment: {r.gateway_order_id}</p> : null}
              </Row>
            ))}
          </ul>
        </Section>
      )}

      {isAdmin && choice.length > 0 ? (
        <Section title="Not delivered: refund or not?" subtitle="These were paid online but not delivered because of the customer. You decide if the money goes back.">
          <ul className="list-none p-0">
            {choice.map((o) => (
              <Row key={o.id} actions={<button type="button" className={btn.softDanger} onClick={() => openDialog(() => setGiving(o))}>Give a refund</button>}>
                <p>
                  <strong className="tabular-nums">{o.display_code}</strong> · {o.customer.name} · <strong className="tabular-nums">{formatInr(o.pricing.total_paise)}</strong>
                </p>
              </Row>
            ))}
          </ul>
        </Section>
      ) : null}

      {sending ? (
        <Modal title={`Refund ${formatInr(sending.amount_paise)}`} subtitle={`Order ${codeOf(sending)}`} onClose={() => { if (!busy) setSending(null); }}>
          <form onSubmit={(e) => { e.preventDefault(); void send(sending); }} className="space-y-3">
            {dialogError ? <ErrorBanner message={dialogError} /> : null}
            {isAdmin ? (
              <fieldset className="space-y-2 border-0 p-0">
                <legend className="pb-1 text-sm font-bold">How fast?</legend>
                {([['STANDARD', 'Normal', 'Reaches the customer in 5 to 7 bank days. No extra charge.'], ['INSTANT', 'Instant', 'Reaches the customer within minutes. Cashfree may charge a fee.']] as const).map(([value, label, hint]) => (
                  <label key={value} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-antique-gold/50 p-3 text-sm">
                    <input type="radio" name="speed" checked={speed === value} onChange={() => setSpeed(value)} className="mt-0.5 h-5 w-5 shrink-0 accent-burnt-brown" />
                    <span><strong className="block">{label}</strong><span className="text-[13px] text-muted-ink">{hint}</span></span>
                  </label>
                ))}
              </fieldset>
            ) : (
              <p className="text-sm">The money goes back to the customer in 5 to 7 bank days. For a faster refund, ask the Admin.</p>
            )}
            {dialogButtons('Send refund', () => setSending(null))}
          </form>
        </Modal>
      ) : null}

      {byHand ? (
        <Modal title="Already refunded" subtitle={`Order ${codeOf(byHand)} · ${formatInr(byHand.amount_paise)}`} onClose={() => { if (!busy) setByHand(null); }}>
          <form onSubmit={(e) => saveByHand(e, byHand)} className="space-y-3">
            {dialogError ? <ErrorBanner message={dialogError} /> : null}
            <p className="text-sm">Use this only if you already sent the money back on the Cashfree website.</p>
            <Field label="Bank refund number" hint="Cashfree shows it as ARN or RRN.">
              <input type="text" required minLength={4} maxLength={64} value={bankNumber} onChange={(e) => setBankNumber(e.target.value)} className={inputClass} />
            </Field>
            <Field label="Note (optional)">
              <input type="text" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} className={inputClass} />
            </Field>
            {dialogButtons('Save', () => setByHand(null))}
          </form>
        </Modal>
      ) : null}

      {giving ? (
        <Modal title="Give a refund" subtitle={`Order ${giving.display_code} · ${formatInr(giving.pricing.total_paise)}`} onClose={() => { if (!busy) setGiving(null); }}>
          <form onSubmit={(e) => give(e, giving)} className="space-y-3">
            {dialogError ? <ErrorBanner message={dialogError} /> : null}
            <Field label="Why?">
              <input type="text" required minLength={5} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: customer had an emergency" className={inputClass} />
            </Field>
            {dialogButtons('Give refund', () => setGiving(null))}
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
