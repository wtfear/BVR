import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { AlertTriangleIcon, ShieldCheckIcon } from '../../components/ui/Icons';
import { OfflineBanner, SseStatusBanner } from '../../components/ui/StatePrimitives';
import { useAdmin } from './AdminContext';
import type { AdminRouteView } from './adminUtils';
import type { StoreAvailabilityResponse } from '../../api/types';
import { formatIstTime } from './adminUtils';

function formatStoreBadge(avail: StoreAvailabilityResponse): string {
  switch (avail.state) {
    case 'OPEN':
      return 'Store Open';
    case 'CLOSING_SOON':
      return 'Closing Soon';
    case 'FORCE_OPEN':
      return 'Force Open';
    case 'FORCE_CLOSED':
      return 'Force Closed';
    case 'CLOSED_HOLIDAY':
      return 'Closed (Holiday)';
    case 'CLOSED_SCHEDULED':
      return 'Closed (Scheduled)';
    default:
      return avail.checkout_allowed ? 'Store Open' : 'Store Closed';
  }
}

interface NavEntry {
  view: AdminRouteView;
  href: string;
  label: string;
  badge?: string;
}

const NAV_ITEMS: NavEntry[] = [
  { view: 'dashboard', href: '/admin', label: 'Dashboard & Store Hours' },
  { view: 'menu', href: '/admin/menu', label: 'Menu & Portions' },
  { view: 'zones', href: '/admin/zones', label: 'Delivery Zones' },
  { view: 'staff', href: '/admin/staff', label: 'Staff & Devices' },
  { view: 'refunds', href: '/admin/refunds', label: 'Refunds Queue' },
  { view: 'customers', href: '/admin/customers', label: 'Customers & DPDP' },
  { view: 'reports', href: '/admin/reports', label: 'GST & Reports' },
  { view: 'ratings', href: '/admin/ratings', label: 'Ratings' },
  { view: 'health', href: '/admin/health', label: 'Health & Security' },
];

const VIEW_META: Record<AdminRouteView, { title: string; subtitle: string; path: string }> = {
  dashboard: {
    title: 'Executive Store Operations & Settings',
    subtitle: 'Weekly IST shifts, emergency pause overrides, kitchen mode, and thermal slip config',
    path: '/admin',
  },
  menu: {
    title: 'Menu & Portion Variants',
    subtitle: 'Categories, dishes, required default variant, WebP image upload & bulk JSON import',
    path: '/admin/menu',
  },
  zones: {
    title: 'Nalgonda Radius Delivery Zones',
    subtitle: 'Circular radius pricing, MOV thresholds, free delivery caps & ETA targets',
    path: '/admin/zones',
  },
  staff: {
    title: 'Staff PINs, Paired Terminals & Print-Agent Tokens',
    subtitle: 'Rider/Admin PIN accounts, 8-char Crockford browser pairing & Go print-agent tokens',
    path: '/admin/staff',
  },
  refunds: {
    title: 'Refunds Execution & Manual ARN Queue',
    subtitle: 'Cashfree Standard/Instant PG refunds (#33) and manual dashboard closure (#34)',
    path: '/admin/refunds',
  },
  customers: {
    title: 'Customer Directory & DPDP Erasure',
    subtitle: 'Exact-match customer lookup, COD abuse control & irreversible DPDP anonymization',
    path: '/admin/customers',
  },
  reports: {
    title: 'Daily Financial Ledger & GST Export',
    subtitle: 'Reconciled prepaid, COD cash, doorstep UPI, shift discrepancies & CA CSV export',
    path: '/admin/reports',
  },
  ratings: {
    title: 'Customer Ratings & Follow-Up Queue',
    subtitle: '30-day delivery ratings, selectable quality tags & low-rating recovery callbacks',
    path: '/admin/ratings',
  },
  health: {
    title: 'System Health & Owner Recovery Codes',
    subtitle: 'Postgres, pg-boss, ST-13 printers, Meta WhatsApp 131042 monitor & backup codes',
    path: '/admin/health',
  },
};

export function AdminShell({
  activeView,
  children,
}: {
  activeView: AdminRouteView;
  children: ReactNode;
}) {
  const {
    staff,
    logout,
    sseState,
    reconnectSse,
    storeAvailability,
    waBillingBlocked,
    printersHealth,
    alerts,
    dismissAlert,
  } = useAdmin();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [browserOffline, setBrowserOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [istClock, setIstClock] = useState(() => formatIstTime(new Date().toISOString()));

  useEffect(() => {
    const onOnline = () => setBrowserOffline(false);
    const onOffline = () => setBrowserOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const timer = window.setInterval(() => {
      setIstClock(formatIstTime(new Date().toISOString()));
    }, 30_000);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.clearInterval(timer);
    };
  }, []);

  const meta = VIEW_META[activeView];

  const renderSidebarBody = () => (
    <div className="flex h-full flex-col justify-between">
      <div>
        <div className="border-b border-antique-gold/25 px-4 py-4">
          <p className="m-0 font-brand text-lg font-bold tracking-wide text-champagne-gold">
            BANGARU VAKILI
          </p>
          <div className="mt-1 flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-widest text-royal-ivory/75">
              ADMIN CONSOLE
            </span>
            <span className="rounded-full bg-champagne-gold/15 px-2 py-0.5 text-[10px] font-bold text-champagne-gold tabular-nums">
              v2.1
            </span>
          </div>
        </div>

        <nav aria-label="Admin Navigation" className="space-y-1 p-2.5">
          {NAV_ITEMS.map((item) => {
            const active = item.view === activeView;
            return (
              <Link
                key={item.view}
                href={item.href}
                onClick={() => setMobileNavOpen(false)}
                className={`flex min-h-10 items-center justify-between rounded-lg px-3 py-2 text-xs font-bold transition-colors ${
                  active
                    ? 'bg-burnt-brown text-champagne-gold ring-1 ring-antique-gold/60'
                    : 'text-royal-ivory/85 hover:bg-royal-ivory/10 hover:text-royal-ivory'
                }`}
              >
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="space-y-2.5 border-t border-antique-gold/25 p-3 text-xs text-royal-ivory/85">
        <div className="rounded-lg bg-royal-ivory/10 p-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-champagne-gold">
            <ShieldCheckIcon size={14} />
            <span className="truncate">{staff.name}</span>
          </div>
          <p className="m-0 mt-0.5 text-[11px] text-royal-ivory/70 tabular-nums">
            {staff.phone_e164} · ADMIN
          </p>
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px]">
          <Link
            href="/counter"
            className="rounded px-2 py-1 font-semibold text-champagne-gold hover:bg-royal-ivory/10"
          >
            Counter Board →
          </Link>
          <button
            type="button"
            onClick={() => void logout()}
            className="rounded border border-antique-gold/40 px-2.5 py-1 font-bold text-royal-ivory hover:bg-non-veg-red/80"
          >
            Logout
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen w-full bg-royal-ivory text-dark-espresso flex flex-col lg:flex-row">
      {/* Desktop 228px Dark Espresso Left Rail */}
      <aside className="hidden lg:flex lg:w-[228px] lg:shrink-0 lg:flex-col bg-dark-espresso text-royal-ivory border-r border-antique-gold/40">
        {renderSidebarBody()}
      </aside>

      {/* Mobile / Tablet Compact Top Bar + Slide Drawer */}
      <div className="lg:hidden bg-dark-espresso text-royal-ivory px-4 py-2.5 flex items-center justify-between border-b border-antique-gold/40">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileNavOpen((v) => !v)}
            className="min-h-10 rounded-lg border border-antique-gold/50 px-3 text-xs font-bold text-champagne-gold"
          >
            {mobileNavOpen ? 'Close Menu' : 'Menu'}
          </button>
          <span className="font-brand text-base font-bold text-champagne-gold">
            Bangaru Vakili · Admin
          </span>
        </div>
        <button
          type="button"
          onClick={() => void logout()}
          className="min-h-9 rounded-lg border border-antique-gold/40 px-2.5 text-xs font-bold text-royal-ivory"
        >
          Logout
        </button>
      </div>
      {mobileNavOpen ? (
        <div className="lg:hidden bg-dark-espresso text-royal-ivory border-b border-antique-gold">
          {renderSidebarBody()}
        </div>
      ) : null}

      {/* Main Ivory Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {browserOffline ? <OfflineBanner /> : null}
        <SseStatusBanner state={sseState} onRefresh={reconnectSse} />

        {waBillingBlocked ? (
          <div
            role="alert"
            className="bg-non-veg-red text-crisp-white px-4 py-2.5 text-sm font-bold flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2">
              <AlertTriangleIcon size={18} />
              <span>
                Meta WhatsApp API Error 131042 — Business billing blocked. COD OTP and customer tracking messages may fail until Meta billing is topped up.
              </span>
            </div>
            <Link
              href="/admin/health"
              className="shrink-0 rounded-lg bg-crisp-white px-3 py-1 text-xs font-extrabold text-non-veg-red"
            >
              Inspect Health
            </Link>
          </div>
        ) : null}

        {alerts.length > 0 ? (
          <div className="border-b border-antique-gold/40 bg-cod-fill px-4 py-2 space-y-1.5">
            {alerts.map((al) => (
              <div
                key={al.id}
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 text-xs text-dark-espresso"
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold text-crisp-white ${
                      al.severity === 'HIGH' ? 'bg-non-veg-red' : 'bg-cod-orange'
                    }`}
                  >
                    {al.kind}
                  </span>
                  <span className="font-bold">{al.title}:</span>
                  <span>{al.detail}</span>
                  <span className="text-muted-ink tabular-nums">({al.timeIst} IST)</span>
                </div>
                <button
                  type="button"
                  onClick={() => dismissAlert(al.id)}
                  className="rounded border border-antique-gold/50 bg-crisp-white px-2 py-0.5 font-bold hover:bg-soft-cream"
                >
                  Dismiss
                </button>
              </div>
            ))}
          </div>
        ) : null}

        {/* Workspace Top Context Bar */}
        <header className="border-b border-antique-gold/30 bg-warm-ivory/75 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-muted-ink">
              <span>Nagaraju Restaurant · Nalgonda</span>
              <span>·</span>
              <span className="font-mono text-burnt-brown">{meta.path}</span>
            </div>
            <h1 className="m-0 mt-0.5 font-brand text-2xl font-bold text-dark-espresso">
              {meta.title}
            </h1>
            <p className="m-0 mt-0.5 text-xs text-muted-ink">{meta.subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full border border-antique-gold/40 bg-crisp-white px-3 py-1 font-bold text-dark-espresso tabular-nums">
              {istClock} IST
            </span>
            <span
              className={`rounded-full px-3 py-1 font-extrabold ${
                storeAvailability?.checkout_allowed
                  ? 'bg-prepaid-soft text-prepaid-green border border-veg-green/40'
                  : 'bg-danger-soft text-non-veg-red border border-non-veg-red/40'
              }`}
            >
              {storeAvailability
                ? formatStoreBadge(storeAvailability)
                : 'Checking Store…'}
            </span>
            <span
              className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                printersHealth.COUNTER_BILL === 'ONLINE' &&
                printersHealth.KITCHEN_KOT === 'ONLINE'
                  ? 'bg-prepaid-soft text-prepaid-green'
                  : 'bg-champagne-gold text-dark-espresso'
              }`}
            >
              ST-13: {printersHealth.COUNTER_BILL} / {printersHealth.KITCHEN_KOT}
            </span>
          </div>
        </header>

        <main className="flex-1 p-5 max-w-[1400px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
