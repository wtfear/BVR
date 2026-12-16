// Sales by day, the GST file for the accountant, and rider cash that did not match (#73, #74).
import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../../api/client';
import { friendlyError, PlainMessage } from '../../api/friendlyError';
import type { DailyLedgerResponse } from '../../api/types';
import { dayWords, formatInr, formatIstDateTime, todayIstDateInput } from '../../components/staff/format';
import { btn, Choices, Fact, Field, inputClass, Row, Section } from '../../components/staff/ui';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { shiftIstDate } from './adminUtils';

type Period = 'today' | 'week' | 'month' | 'last' | 'own';
const PERIODS = [['today', 'Today'], ['week', 'Last 7 days'], ['month', 'This month'], ['last', 'Last month'], ['own', 'Choose dates']] as const;

export function periodDates(period: Exclude<Period, 'own'>, today: string): [string, string] {
  const first = `${today.slice(0, 8)}01`;
  if (period === 'today') return [today, today];
  if (period === 'week') return [shiftIstDate(today, -6), today];
  if (period === 'month') return [first, today];
  const end = shiftIstDate(first, -1);
  return [`${end.slice(0, 8)}01`, end];
}

async function fetchGstFile(from: string, to: string): Promise<Blob> {
  const base = import.meta.env.VITE_API_BASE_URL || '/api';
  const url = `${base}/admin/reports/gst-export?${new URLSearchParams({ from_ist: from, to_ist: to, format: 'csv' }).toString()}`;
  let res = await fetch(url, { credentials: 'include' });
  if (res.status === 401) {
    const renewed = await fetch(`${base}/auth/staff/refresh`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (renewed.ok) res = await fetch(url, { credentials: 'include' });
  }
  if (!res.ok) throw new PlainMessage('The GST file could not be made. Please try again in a minute.');
  return res.blob();
}

export function AdminReportsPage() {
  const [period, setPeriod] = useState<Period>('week');
  const [[from, to], setDates] = useState(() => periodDates('week', todayIstDateInput()));
  const [ledger, setLedger] = useState<DailyLedgerResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileBusy, setFileBusy] = useState(false);

  const load = useCallback(async () => {
    if (!from || !to || from > to) return setError('The first day must be before the last day.');
    try {
      setLedger(await apiClient.get<DailyLedgerResponse>(`/admin/reports/daily-ledger?${new URLSearchParams({ from_ist: from, to_ist: to }).toString()}`, { staffAuth: true }));
      setError(null);
    } catch (err) {
      setError(friendlyError(err).message);
    }
  }, [from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const choose = (p: Period) => {
    setPeriod(p);
    if (p !== 'own') setDates(periodDates(p, todayIstDateInput()));
  };

  const download = async () => {
    setFileBusy(true);
    setError(null);
    try {
      const url = URL.createObjectURL(await fetchGstFile(from, to));
      const link = document.createElement('a');
      link.href = url;
      link.download = `bangaru-vakili-gst_${from}_to_${to}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(friendlyError(err).message);
    } finally {
      setFileBusy(false);
    }
  };

  const busy = (d: DailyLedgerResponse['days'][number]) => Object.values(d).some((v) => typeof v === 'number' && v !== 0);
  const days = (ledger?.days ?? []).filter(busy).reverse(); // newest first; quiet days only add length
  const total = (pick: (d: DailyLedgerResponse['days'][number]) => number) => days.reduce((sum, d) => sum + pick(d), 0);
  const money = (paise: number) => formatInr(paise, true);

  return (
    <div className="space-y-4">
      <Section
        title="Sales"
        subtitle={from === to ? dayWords(from) : `${dayWords(from)} to ${dayWords(to)}`}
        right={<button type="button" disabled={fileBusy} onClick={() => void download()} className={btn.primary}>{fileBusy ? 'Making the file…' : 'Download GST file'}</button>}
      >
        <Choices label="Which days" options={PERIODS} value={period} onChange={choose} />
        {period === 'own' ? (
          <div className="mt-2 grid grid-cols-1 gap-3 sm:max-w-lg sm:grid-cols-2">
            <Field label="From"><input type="date" value={from} max={to} onChange={(e) => setDates([e.target.value, to])} className={inputClass} /></Field>
            <Field label="To"><input type="date" value={to} min={from} max={todayIstDateInput()} onChange={(e) => setDates([from, e.target.value])} className={inputClass} /></Field>
          </div>
        ) : null}
        <p className="mt-2 text-[13px] text-muted-ink">The GST file opens in Excel. Give it to your accountant.</p>
      </Section>

      {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}

      {!ledger ? (
        error ? null : <SkeletonCard lines={5} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {([
              ['Orders delivered', total((d) => d.delivered_count), ''],
              ['Paid online or by UPI', money(total((d) => d.gross_prepaid_paise + d.gross_cod_upi_paise)), 'text-prepaid-green'],
              ['Cash on delivery', money(total((d) => d.gross_cod_cash_paise)), 'text-rust-brown'],
              ['Refunded', money(total((d) => d.refund_confirmed_paise)), 'text-non-veg-red'],
            ] as const).map(([label, value, tone]) => (
              <div key={label} className="rounded-[12px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)]">
                <p className="text-[13px] text-muted-ink">{label}</p>
                <p className={`mt-1 text-lg font-bold break-words tabular-nums sm:text-2xl ${tone}`}>{value}</p>
              </div>
            ))}
          </div>

          <Section title="Day by day">
            {days.length === 0 ? (
              <EmptyState title="No sales in these days" description="Choose other days above." />
            ) : (
              <ul className="list-none p-0">
                {days.map((d) => (
                  <li key={d.date_ist} data-day={d.date_ist} className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-antique-gold/25 py-3 first:border-t-0 sm:grid-cols-6">
                    <strong className="col-span-2 text-sm sm:col-span-1">{dayWords(d.date_ist)}</strong>
                    <Fact label="Delivered">{d.delivered_count}</Fact>
                    <Fact label="Paid online">{money(d.gross_prepaid_paise)}</Fact>
                    <Fact label="Cash">{money(d.gross_cod_cash_paise)}</Fact>
                    <Fact label="UPI at the door">{money(d.gross_cod_upi_paise)}</Fact>
                    <Fact label="Refunded">{money(-d.refund_confirmed_paise)}</Fact>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Rider cash that did not match" subtitle="When a rider gave more or less cash than expected.">
            {ledger.shift_discrepancies.length === 0 ? (
              <p className="text-sm">All rider cash matched in these days.</p>
            ) : (
              <ul className="list-none p-0">
                {ledger.shift_discrepancies.map((d) => (
                  <Row key={d.settlement_id} actions={<strong className="text-non-veg-red tabular-nums">{money(Math.abs(d.discrepancy_paise))} {d.discrepancy_paise < 0 ? 'missing' : 'extra'}</strong>}>
                    <p><strong>{d.rider_name}</strong> gave {money(d.actual_collected_paise)}, expected {money(d.expected_paise)}</p>
                    <p className="mt-1 text-[13px] text-muted-ink">{formatIstDateTime(d.settled_at)}{d.discrepancy_note ? ` · ${d.discrepancy_note}` : ''}</p>
                  </Row>
                ))}
              </ul>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
