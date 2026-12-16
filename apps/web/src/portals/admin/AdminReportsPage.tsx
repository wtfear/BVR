import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiClient } from '../../api/client';
import { PlainMessage } from '../../api/friendlyError';
import type { DailyLedgerResponse } from '../../api/types';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { AdminSectionCard, PendingEndpointNotice } from './AdminUi';
import {
  extractAdminError,
  formatInr,
  formatIstDateTime,
  isPendingEndpointError,
  shiftIstDate,
  todayIstDateInput,
} from './adminUtils';

export function AdminReportsPage() {
  const [fromIst, setFromIst] = useState(() => shiftIstDate(todayIstDateInput(), -9));
  const [toIst, setToIst] = useState(() => todayIstDateInput());
  const [ledger, setLedger] = useState<DailyLedgerResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingNotice, setPendingNotice] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [csvBusy, setCsvBusy] = useState(false);

  const loadLedger = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setPendingNotice(false);
    try {
      const params = new URLSearchParams({ from_ist: fromIst, to_ist: toIst });
      const res = await apiClient.get<DailyLedgerResponse>(
        `/admin/reports/daily-ledger?${params.toString()}`,
        { staffAuth: true },
      );
      setLedger(res);
    } catch (err) {
      if (isPendingEndpointError(err)) {
        setPendingNotice(true);
      } else {
        setErrorMsg(extractAdminError(err).message);
      }
    } finally {
      setLoading(false);
    }
  }, [fromIst, toIst]);

  useEffect(() => {
    void loadLedger();
  }, [loadLedger]);

  const totals = useMemo(() => {
    const days = ledger?.days ?? [];
    return days.reduce(
      (acc, d) => ({
        delivered: acc.delivered + d.delivered_count,
        prepaid: acc.prepaid + d.gross_prepaid_paise,
        cod: acc.cod + d.gross_cod_cash_paise,
        qr: acc.qr + d.gross_cod_upi_paise,
        refunds: acc.refunds + d.refund_confirmed_paise,
      }),
      { delivered: 0, prepaid: 0, cod: 0, qr: 0, refunds: 0 },
    );
  }, [ledger]);

  const handleDownloadCsv = async () => {
    setCsvBusy(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams({
        from_ist: fromIst,
        to_ist: toIst,
        format: 'csv',
      });
      const base = import.meta.env.VITE_API_BASE_URL || '/api';
      const url = `${base}/admin/reports/gst-export?${params.toString()}`;

      let res = await fetch(url, { credentials: 'include' });
      if (res.status === 401) {
        const refRes = await fetch(`${base}/auth/staff/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        if (refRes.ok) {
          res = await fetch(url, { credentials: 'include' });
        }
      }

      if (res.status === 404 || res.status === 501) {
        setPendingNotice(true);
        return;
      }

      if (!res.ok) {
        throw new PlainMessage('The tax file could not be made. Please try again in a minute.');
      }

      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = `bangaru-vakili-gst_${fromIst}_to_${toIst}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setCsvBusy(false);
    }
  };

  if (loading && !ledger && !pendingNotice) {
    return (
      <div className="space-y-4">
        <SkeletonCard lines={4} />
        <SkeletonCard lines={5} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {pendingNotice ? (
        <PendingEndpointNotice endpoint="GET /api/admin/reports/daily-ledger & gst-export (#73/#74)" />
      ) : null}
      {errorMsg ? <ErrorBanner message={errorMsg} /> : null}

      {/* Filter & Export Bar */}
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)] text-xs">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block font-bold">
            From Date (IST)
            <input
              type="date"
              value={fromIst}
              onChange={(e) => setFromIst(e.target.value)}
              className="mt-1 rounded-lg border border-antique-gold/50 px-3 py-2 tabular-nums"
            />
          </label>
          <label className="block font-bold">
            To Date (IST)
            <input
              type="date"
              value={toIst}
              onChange={(e) => setToIst(e.target.value)}
              className="mt-1 rounded-lg border border-antique-gold/50 px-3 py-2 tabular-nums"
            />
          </label>
          <button
            type="button"
            onClick={() => void loadLedger()}
            className="min-h-10 rounded-lg border border-antique-gold bg-soft-cream px-4 font-bold text-dark-espresso"
          >
            Refresh Ledger (#73)
          </button>
        </div>

        <button
          type="button"
          disabled={csvBusy}
          onClick={() => void handleDownloadCsv()}
          className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-60"
        >
          {csvBusy ? 'Exporting CSV…' : 'Export GST CSV for CA (#74)'}
        </button>
      </div>

      {/* Period Summary KPIs */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)]">
          <p className="m-0 text-[11px] font-bold uppercase text-muted-ink">
            Delivered Orders
          </p>
          <p className="m-0 mt-1 text-2xl font-extrabold text-dark-espresso tabular-nums">
            {totals.delivered}
          </p>
        </div>
        <div className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)]">
          <p className="m-0 text-[11px] font-bold uppercase text-muted-ink">
            Gross Prepaid + Doorstep QR
          </p>
          <p className="m-0 mt-1 text-2xl font-extrabold text-prepaid-green tabular-nums">
            {formatInr(totals.prepaid + totals.qr, true)}
          </p>
        </div>
        <div className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)]">
          <p className="m-0 text-[11px] font-bold uppercase text-muted-ink">
            COD Cash Collected
          </p>
          <p className="m-0 mt-1 text-2xl font-extrabold text-rust-brown tabular-nums">
            {formatInr(totals.cod, true)}
          </p>
        </div>
        <div className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)]">
          <p className="m-0 text-[11px] font-bold uppercase text-muted-ink">
            Confirmed Refunds
          </p>
          <p className="m-0 mt-1 text-2xl font-extrabold text-non-veg-red tabular-nums">
            {formatInr(totals.refunds, true)}
          </p>
        </div>
      </div>

      {/* Daily Financial Ledger Table */}
      <AdminSectionCard
        title="Daily Financial & GST Ledger (#73)"
        subtitle={`Range: ${fromIst} to ${toIst} IST · SAC 996331`}
      >
        {(ledger?.days ?? []).length === 0 ? (
          <EmptyState title="No ledger rows in range" description="Adjust the IST date range above." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-antique-gold/35 bg-warm-ivory text-[11px] font-bold uppercase text-muted-ink">
                  <th className="p-2.5">Date (IST)</th>
                  <th className="p-2.5 text-right">Delivered</th>
                  <th className="p-2.5 text-right">Gross Prepaid</th>
                  <th className="p-2.5 text-right">COD Cash</th>
                  <th className="p-2.5 text-right">Doorstep QR</th>
                  <th className="p-2.5 text-right">Refunds Confirmed</th>
                </tr>
              </thead>
              <tbody>
                {ledger!.days.map((row) => (
                  <tr key={row.date_ist} className="border-b border-antique-gold/20">
                    <td className="p-2.5 font-bold tabular-nums">{row.date_ist}</td>
                    <td className="p-2.5 text-right tabular-nums">{row.delivered_count}</td>
                    <td className="p-2.5 text-right font-semibold tabular-nums">
                      {formatInr(row.gross_prepaid_paise, true)}
                    </td>
                    <td className="p-2.5 text-right font-semibold tabular-nums">
                      {formatInr(row.gross_cod_cash_paise, true)}
                    </td>
                    <td className="p-2.5 text-right font-semibold tabular-nums">
                      {formatInr(row.gross_cod_upi_paise, true)}
                    </td>
                    <td className="p-2.5 text-right font-semibold text-non-veg-red tabular-nums">
                      {row.refund_confirmed_paise > 0
                        ? `-${formatInr(row.refund_confirmed_paise, true)}`
                        : formatInr(0, true)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AdminSectionCard>

      {/* Shift Discrepancies Table */}
      <AdminSectionCard
        title={`Rider Cash Settlement Discrepancies (${ledger?.shift_discrepancies.length ?? 0})`}
        subtitle="Audit log of shift hand-ins where actual cash differed from expected COD total."
      >
        {(ledger?.shift_discrepancies ?? []).length === 0 ? (
          <p className="m-0 text-xs text-muted-ink">
            Zero short-cash or overage discrepancies recorded in this range.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-antique-gold/35 bg-warm-ivory text-[11px] font-bold uppercase text-muted-ink">
                  <th className="p-2.5">Rider</th>
                  <th className="p-2.5 text-right">Expected</th>
                  <th className="p-2.5 text-right">Actual Collected</th>
                  <th className="p-2.5 text-right">Discrepancy</th>
                  <th className="p-2.5">Note</th>
                  <th className="p-2.5">Settled At</th>
                </tr>
              </thead>
              <tbody>
                {ledger!.shift_discrepancies.map((d) => (
                  <tr key={d.settlement_id} className="border-b border-antique-gold/20">
                    <td className="p-2.5 font-bold">{d.rider_name}</td>
                    <td className="p-2.5 text-right tabular-nums">
                      {formatInr(d.expected_paise, true)}
                    </td>
                    <td className="p-2.5 text-right tabular-nums">
                      {formatInr(d.actual_collected_paise, true)}
                    </td>
                    <td className="p-2.5 text-right font-extrabold text-non-veg-red tabular-nums">
                      {formatInr(d.discrepancy_paise, true)}
                    </td>
                    <td className="p-2.5">{d.discrepancy_note}</td>
                    <td className="p-2.5 tabular-nums text-muted-ink">
                      {formatIstDateTime(d.settled_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AdminSectionCard>
    </div>
  );
}
