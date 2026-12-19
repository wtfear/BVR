// Counter frame: pages, printers, shop status, bell (owner's wording, BD-132).
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { apiClient } from '../../api/client';
import { BackIcon, CashIcon, DishIcon, ExitIcon, HistoryIcon, OrdersIcon, PrinterIcon, RefreshIcon } from '../../components/staff/icons';
import { NotificationBell } from '../../components/staff/NotificationBell';
import { btn } from '../../components/staff/ui';
import { plain, shopStateWords } from '../../components/staff/words';
import { AlertTriangleIcon } from '../../components/ui/Icons';
import { PopupMessages } from '../../components/ui/PopupMessages';
import { ErrorBanner, SseStatusBanner } from '../../components/ui/StatePrimitives';
import { useCounter } from './CounterContext';
import { extractCounterError } from './counterFormat';
import { QuickOosDrawer } from './QuickOosDrawer';

// BD-138 b: refunds are the Admin's job only (owner, 19 Dec 2026).
export type CounterTab = 'board' | 'settlements' | 'menu' | 'history';

const PAGES: ReadonlyArray<{ tab: CounterTab; href: string; label: string; Icon: typeof OrdersIcon }> = [
  { tab: 'board', href: '/counter', label: 'Orders', Icon: OrdersIcon },
  { tab: 'settlements', href: '/counter/settlements', label: 'Rider cash', Icon: CashIcon },
  { tab: 'menu', href: '/counter/menu', label: 'Menu', Icon: DishIcon },
  { tab: 'history', href: '/counter/history', label: 'Past orders', Icon: HistoryIcon },
];

const QUIET = 'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-bold no-underline hover:bg-white/10 ';

export function CounterShell({ activeTab, children }: { activeTab: CounterTab; children: ReactNode }) {
  const { staff, logout, sseState, reconnectSse, refreshAll, storeStatus, printersHealth, kotPrintAlerts, waBillingBlocked, quickOosOpen, setQuickOosOpen, dismissKotAlert } =
    useCounter();
  const [reprintBusyOrder, setReprintBusyOrder] = useState<string | null>(null);
  const [alertError, setAlertError] = useState<string | null>(null);

  const printAgain = async (orderId: string, printer: 'KITCHEN_KOT' | 'COUNTER_BILL') => {
    setReprintBusyOrder(orderId);
    setAlertError(null);
    try {
      await apiClient.post(`/orders/${orderId}/reprint`, { job_type: 'KOT_REPRINT', target_printer_role: printer }, { idempotent: true, staffAuth: true });
      dismissKotAlert(orderId);
    } catch (err) {
      setAlertError(extractCounterError(err).message);
    } finally {
      setReprintBusyOrder(null);
    }
  };

  return (
    <div className="flex min-h-screen w-full flex-col bg-warm-ivory text-dark-espresso">
      <PopupMessages scope="counter" />
      <header className="shrink-0 border-b border-antique-gold bg-dark-espresso px-2 sm:px-3">
        <div className="flex items-center gap-1 pt-1 sm:gap-2">
          {staff.role === 'ADMIN' ? (
            <Link href="/admin" aria-label="Back to Admin" className={`${QUIET}text-champagne-gold`}>
              <BackIcon size={18} />
              <span className="whitespace-nowrap"><span className="hidden min-[420px]:inline">Back to </span>Admin</span>
            </Link>
          ) : (
            <span className="inline-flex min-h-11 items-center gap-2 px-1 font-brand text-lg font-bold text-champagne-gold">
              <img src="/logo.webp" alt="Bangaru Vakili" width={54} height={32} className="h-8 w-auto" />
              Counter
            </span>
          )}
          <span className="flex-1" />
          {storeStatus ? (
            <span
              className={`inline-flex min-h-8 shrink-0 items-center rounded-full px-2.5 text-xs font-bold ${
                storeStatus.checkout_allowed ? 'bg-prepaid-soft text-prepaid-green' : 'bg-non-veg-red text-crisp-white'
              }`}
            >
              <span className="sr-only sm:not-sr-only sm:whitespace-pre">Shop: </span>
              {storeStatus.checkout_allowed ? shopStateWords(storeStatus.state, true) : 'Closed'}
            </span>
          ) : null}
          <button type="button" onClick={refreshAll} aria-label="Refresh the Counter" title="Load the latest orders and menu" className={`${QUIET}text-royal-ivory`}>
            {/* An icon on phones so the header fits at 320 px (NFR §4); the word from tablet width up */}
            <RefreshIcon size={20} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          <NotificationBell scope="counter" />
          <button type="button" aria-label="Sign out" title={`Signed in as ${staff.name}`} onClick={() => void logout()} className={`${QUIET}text-royal-ivory`}>
            <ExitIcon size={20} />
          </button>
        </div>

        <nav aria-label="Counter menu" className="grid grid-cols-4 gap-1 pb-1.5 sm:flex">
          {PAGES.map(({ tab, href, label, Icon }) => (
            <Link
              key={tab}
              href={href}
              aria-current={tab === activeTab ? 'page' : undefined}
              className={`inline-flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-lg text-center text-xs font-bold no-underline sm:min-h-11 sm:flex-row sm:gap-2 sm:px-3 sm:text-sm ${
                tab === activeTab ? 'bg-burnt-brown text-champagne-gold' : 'text-royal-ivory hover:bg-white/10'
              }`}
            >
              <Icon size={18} className="shrink-0" />
              {label}
            </Link>
          ))}
        </nav>
      </header>

      <div className="flex items-center justify-between gap-2 border-b border-antique-gold/30 bg-soft-cream px-3 py-1.5">
        <div role="status" aria-label="Printers" className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-[13px] font-semibold">
          <PrinterIcon size={16} className="hidden sm:block" />
          {(['COUNTER_BILL', 'KITCHEN_KOT'] as const).map((role) => {
            const status = printersHealth[role];
            return (
              <span key={role} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={`h-2.5 w-2.5 rounded-full ${status === 'ONLINE' ? 'bg-veg-green' : status === 'OFFLINE' ? 'bg-non-veg-red' : 'bg-cod-orange'}`}
                />
                <span>{`${plain(role)}: ${plain(status)}`}</span>
              </span>
            );
          })}
        </div>
        <button type="button" onClick={() => setQuickOosOpen(!quickOosOpen)} aria-expanded={quickOosOpen} className={`${btn.secondary} shrink-0`}>
          Mark sold out
        </button>
      </div>

      <SseStatusBanner state={sseState} onRefresh={reconnectSse} />

      {kotPrintAlerts.map((alert) => (
        <div
          key={alert.order_id}
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border-b border-crisp-white/25 bg-non-veg-red px-3 py-2.5 text-crisp-white"
        >
          <p className="flex items-start gap-2 text-sm font-bold tabular-nums">
            <AlertTriangleIcon size={18} className="mt-0.5 shrink-0" />
            <span>
              Order {alert.display_code} did not print on the {plain(alert.printer_role).toLowerCase()}. Please tell the kitchen.
            </span>
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={reprintBusyOrder === alert.order_id} onClick={() => void printAgain(alert.order_id, 'KITCHEN_KOT')} className={btn.secondary}>
              Print again in the kitchen
            </button>
            <button type="button" disabled={reprintBusyOrder === alert.order_id} onClick={() => void printAgain(alert.order_id, 'COUNTER_BILL')} className={btn.secondary}>
              Print on the bill printer
            </button>
          </div>
        </div>
      ))}

      {waBillingBlocked ? (
        <p role="alert" className="flex items-start gap-2 border-b border-crisp-white/25 bg-non-veg-red px-3 py-2.5 text-sm font-bold text-crisp-white">
          <AlertTriangleIcon size={18} className="mt-0.5 shrink-0" />
          WhatsApp has stopped sending messages. Tell the Admin now, and call customers to check their delivery.
        </p>
      ) : null}

      {alertError ? <ErrorBanner message={alertError} className="m-3 mb-0" /> : null}

      <main className="mx-auto w-full max-w-[1600px] flex-1 p-3">{children}</main>

      <QuickOosDrawer />
    </div>
  );
}
