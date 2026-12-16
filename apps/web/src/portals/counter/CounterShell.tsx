import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { apiClient } from '../../api/client';
import type { PrinterStatus } from '../../api/types';
import { AlertTriangleIcon } from '../../components/ui/Icons';
import { SseStatusBanner } from '../../components/ui/StatePrimitives';
import { useI18n } from '../../i18n/I18nProvider';
import { useCounter } from './CounterContext';
import { extractCounterError } from './counterFormat';
import { QuickOosDrawer } from './QuickOosDrawer';

export type CounterTab = 'board' | 'settlements' | 'menu' | 'history';

function printerPillClass(status: PrinterStatus): string {
  if (status === 'ONLINE') return 'bg-veg-green text-crisp-white';
  if (status === 'PAPER_OUT' || status === 'COVER_OPEN') {
    return 'bg-champagne-gold text-dark-espresso';
  }
  return 'bg-non-veg-red text-crisp-white';
}

export function CounterShell({
  activeTab,
  children,
}: {
  activeTab: CounterTab;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const {
    staff,
    logout,
    sseState,
    reconnectSse,
    storeStatus,
    printersHealth,
    kotPrintAlerts,
    waBillingBlocked,
    operationalBanners,
    quickOosOpen,
    setQuickOosOpen,
    dismissKotAlert,
    dismissOperationalBanner,
  } = useCounter();

  const [reprintBusyOrder, setReprintBusyOrder] = useState<string | null>(null);
  const [alertError, setAlertError] = useState<string | null>(null);

  const handleKotAlertAction = async (
    orderId: string,
    targetRole: 'KITCHEN_KOT' | 'COUNTER_BILL',
  ) => {
    setReprintBusyOrder(orderId);
    setAlertError(null);
    try {
      await apiClient.post(
        `/orders/${orderId}/reprint`,
        { job_type: 'KOT_REPRINT', target_printer_role: targetRole },
        { idempotent: true, staffAuth: true },
      );
      dismissKotAlert(orderId);
    } catch (err) {
      setAlertError(extractCounterError(err).message);
    } finally {
      setReprintBusyOrder(null);
    }
  };

  return (
    <div className="min-h-screen w-full bg-warm-ivory text-dark-espresso flex flex-col">
      {/* Compact 52px Dark Espresso Top Operations Bar (1366x768 ST-13) */}
      <header className="min-h-[52px] shrink-0 border-b border-antique-gold bg-dark-espresso px-3 py-1.5 text-royal-ivory flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="flex items-baseline gap-1.5">
            <span className="font-brand text-base font-bold tracking-wide text-champagne-gold">
              {t('brandName')}
            </span>
            <span className="text-[11px] font-bold tracking-wider text-royal-ivory/90">
              · COUNTER
            </span>
          </div>

          <span
            role="status"
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-extrabold tabular-nums ${printerPillClass(
              printersHealth.COUNTER_BILL,
            )}`}
          >
            BILL: {printersHealth.COUNTER_BILL}
          </span>
          <span
            role="status"
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-extrabold tabular-nums ${printerPillClass(
              printersHealth.KITCHEN_KOT,
            )}`}
          >
            KOT: {printersHealth.KITCHEN_KOT}
          </span>

          {storeStatus ? (
            <span
              className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-bold ${
                storeStatus.checkout_allowed
                  ? 'border-veg-green/60 text-royal-ivory'
                  : 'border-non-veg-red bg-non-veg-red text-crisp-white'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  storeStatus.checkout_allowed ? 'bg-veg-green' : 'bg-crisp-white'
                }`}
              />
              {storeStatus.checkout_allowed ? 'Store Open' : storeStatus.state}
            </span>
          ) : null}
        </div>

        <nav aria-label="Counter navigation" className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setQuickOosOpen(!quickOosOpen)}
            aria-expanded={quickOosOpen}
            className="min-h-9 rounded bg-golden-champagne px-3 py-1 text-xs font-extrabold text-dark-espresso hover:bg-champagne-gold"
          >
            Quick OOS
          </button>

          <Link
            href="/counter"
            className={`rounded px-2.5 py-1.5 text-xs font-bold no-underline ${
              activeTab === 'board'
                ? 'bg-burnt-brown text-champagne-gold'
                : 'text-royal-ivory hover:text-champagne-gold'
            }`}
          >
            Orders
          </Link>
          <Link
            href="/counter/settlements"
            className={`rounded px-2.5 py-1.5 text-xs font-bold no-underline ${
              activeTab === 'settlements'
                ? 'bg-burnt-brown text-champagne-gold'
                : 'text-royal-ivory hover:text-champagne-gold'
            }`}
          >
            Settlements
          </Link>
          <Link
            href="/counter/menu"
            className={`rounded px-2.5 py-1.5 text-xs font-bold no-underline ${
              activeTab === 'menu'
                ? 'bg-burnt-brown text-champagne-gold'
                : 'text-royal-ivory hover:text-champagne-gold'
            }`}
          >
            Menu OOS
          </Link>
          <Link
            href="/counter/history"
            className={`rounded px-2.5 py-1.5 text-xs font-bold no-underline ${
              activeTab === 'history'
                ? 'bg-burnt-brown text-champagne-gold'
                : 'text-royal-ivory hover:text-champagne-gold'
            }`}
          >
            History
          </Link>

          <span className="rounded border border-antique-gold/40 bg-antique-gold/15 px-2 py-1 text-[11px] font-bold text-champagne-gold tabular-nums">
            {staff.name}
          </span>
          <button
            type="button"
            onClick={() => void logout()}
            className="rounded border border-antique-gold/50 px-2.5 py-1 text-[11px] font-bold text-royal-ivory hover:bg-white/10"
          >
            Logout
          </button>
        </nav>
      </header>

      {/* SSE Connection Status (>10s stale / >25s offline) */}
      <SseStatusBanner state={sseState} onRefresh={reconnectSse} />

      {/* Pinned Critical Operational Alerts (KOT_PRINT_ALERT >90s + E26 fallback, WA 131042, etc.) */}
      {kotPrintAlerts.map((alert) => (
        <div
          key={alert.order_id}
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border-b border-crisp-white/25 bg-non-veg-red px-4 py-2 text-crisp-white"
        >
          <div className="flex items-center gap-2 text-xs font-extrabold tabular-nums">
            <AlertTriangleIcon size={16} className="shrink-0" />
            <span>
              KOT PRINT ALERT (&gt;90s) — Order {alert.display_code} failed on {alert.printer_role}{' '}
              (Elapsed: {alert.elapsed_sec}s)
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={reprintBusyOrder === alert.order_id}
              onClick={() => void handleKotAlertAction(alert.order_id, 'KITCHEN_KOT')}
              className="min-h-8 rounded bg-crisp-white px-3 py-1 text-xs font-extrabold text-non-veg-red hover:bg-soft-cream disabled:opacity-50"
            >
              Reprint KOT
            </button>
            <button
              type="button"
              disabled={reprintBusyOrder === alert.order_id}
              onClick={() => void handleKotAlertAction(alert.order_id, 'COUNTER_BILL')}
              className="min-h-8 rounded bg-champagne-gold px-3 py-1 text-xs font-extrabold text-dark-espresso hover:bg-golden-champagne disabled:opacity-50"
            >
              Fallback Print KOT on Counter Printer (E26)
            </button>
          </div>
        </div>
      ))}

      {waBillingBlocked ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-crisp-white/25 bg-non-veg-red px-4 py-2 text-xs font-bold text-crisp-white"
        >
          <span>
            WA_BILLING_BLOCKED (Error 131042): WhatsApp Cloud API billing frozen — inform Admin
            immediately and verify customer delivery PINs by phone.
          </span>
        </div>
      ) : null}

      {operationalBanners.map((banner) => (
        <div
          key={banner.id}
          role="status"
          className={`flex items-center justify-between gap-3 border-b px-4 py-1.5 text-xs font-bold ${
            banner.severity === 'RED'
              ? 'border-crisp-white/25 bg-non-veg-red text-crisp-white'
              : 'border-rust-brown/40 bg-champagne-gold text-dark-espresso'
          }`}
        >
          <span className="tabular-nums">
            <strong>{banner.title}:</strong> {banner.detail}
          </span>
          <button
            type="button"
            onClick={() => dismissOperationalBanner(banner.id)}
            className="rounded px-2 py-0.5 text-xs font-extrabold underline"
          >
            Dismiss
          </button>
        </div>
      ))}

      {alertError ? (
        <div className="bg-danger-soft px-4 py-1.5 text-xs font-bold text-non-veg-red">
          {alertError}
        </div>
      ) : null}

      <main className="mx-auto w-full max-w-[1366px] flex-1 p-3">{children}</main>

      <QuickOosDrawer />
    </div>
  );
}
