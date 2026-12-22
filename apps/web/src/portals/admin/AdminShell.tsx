// Admin frame: menu, shop status, bell (owner's wording, BD-132).
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { ChartIcon, DishIcon, ExitIcon, MenuIcon, OrdersIcon, PeopleIcon, PersonIcon, PinIcon, PulseIcon, RefundIcon, StarIcon, StoreIcon, TagIcon } from '../../components/staff/icons';
import { NotificationBell } from '../../components/staff/NotificationBell';
import { plain, shopStateWords } from '../../components/staff/words';
import { AlertTriangleIcon, CloseIcon } from '../../components/ui/Icons';
import { PopupMessages } from '../../components/ui/PopupMessages';
import { OfflineBanner, SseStatusBanner } from '../../components/ui/StatePrimitives';
import { useAdmin } from './AdminContext';
import type { AdminRouteView } from './adminUtils';

const PAGES: ReadonlyArray<{ view: AdminRouteView; href: string; label: string; Icon: typeof StoreIcon }> = [
  { view: 'dashboard', href: '/admin', label: 'Shop & hours', Icon: StoreIcon },
  { view: 'menu', href: '/admin/menu', label: 'Menu', Icon: DishIcon },
  { view: 'offers', href: '/admin/offers', label: 'Offers', Icon: TagIcon }, // BD-161: dish price cuts, codes, festival look
  { view: 'zones', href: '/admin/zones', label: 'Delivery area', Icon: PinIcon },
  { view: 'staff', href: '/admin/staff', label: 'Staff & devices', Icon: PeopleIcon },
  { view: 'refunds', href: '/admin/refunds', label: 'Refunds', Icon: RefundIcon },
  { view: 'customers', href: '/admin/customers', label: 'Customers', Icon: PersonIcon },
  { view: 'reports', href: '/admin/reports', label: 'Sales & GST', Icon: ChartIcon },
  { view: 'ratings', href: '/admin/ratings', label: 'Ratings', Icon: StarIcon },
  { view: 'health', href: '/admin/health', label: 'System check', Icon: PulseIcon },
];

export function AdminShell({ activeView, children }: { activeView: AdminRouteView; children: ReactNode }) {
  const { staff, logout, sseState, reconnectSse, storeAvailability, waBillingBlocked, printersHealth } = useAdmin();
  const [menuOpen, setMenuOpen] = useState(false);
  const [browserOffline, setBrowserOffline] = useState(typeof navigator !== 'undefined' ? !navigator.onLine : false);

  useEffect(() => {
    const onOnline = () => setBrowserOffline(false);
    const onOffline = () => setBrowserOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const page = PAGES.find((p) => p.view === activeView)!;
  const printerProblems = (['COUNTER_BILL', 'KITCHEN_KOT'] as const).filter((p) => printersHealth[p] !== 'ONLINE');

  const menu = (
    <div className="flex h-full flex-col justify-between">
      <nav aria-label="Admin menu" className="space-y-1 p-2.5">
        {PAGES.map(({ view, href, label, Icon }) => (
          <Link
            key={view}
            href={href}
            aria-current={view === activeView ? 'page' : undefined}
            onClick={() => setMenuOpen(false)}
            className={`flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-bold no-underline ${
              view === activeView ? 'bg-burnt-brown text-champagne-gold' : 'text-royal-ivory hover:bg-royal-ivory/10'
            }`}
          >
            <Icon size={20} className="shrink-0" />
            {label}
          </Link>
        ))}
      </nav>
      <div className="space-y-1 border-t border-antique-gold/25 p-2.5">
        <Link href="/counter" className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-bold text-champagne-gold no-underline hover:bg-royal-ivory/10">
          <OrdersIcon size={20} className="shrink-0" />
          Go to Counter
        </Link>
        <button type="button" onClick={() => void logout()} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-sm font-bold text-royal-ivory hover:bg-royal-ivory/10">
          <ExitIcon size={20} className="shrink-0" />
          Sign out
        </button>
        <p className="truncate px-3 pt-1 text-xs text-royal-ivory/80">Signed in as {staff.name}</p>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen w-full flex-col bg-royal-ivory text-dark-espresso lg:flex-row">
      <PopupMessages scope="admin" />
      <aside className="hidden border-r border-antique-gold/40 bg-dark-espresso lg:flex lg:w-[224px] lg:shrink-0 lg:flex-col">
        <p className="border-b border-antique-gold/25 px-5 py-3"><img src="/logo.webp" alt="Bangaru Vakili" width={81} height={48} className="h-12 w-auto" /></p>
        <div className="sticky top-0 flex-1 lg:max-h-screen">{menu}</div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b border-antique-gold/40 bg-dark-espresso px-2 py-1.5 sm:px-4">
          <button
            type="button"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-champagne-gold hover:bg-white/10 lg:hidden"
          >
            {menuOpen ? <CloseIcon size={22} /> : <MenuIcon size={22} />}
          </button>
          <h1 className="min-w-0 flex-1 truncate font-brand text-lg font-bold text-champagne-gold sm:text-xl">{page.label}</h1>
          <Link
            href="/admin"
            className={`inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-xs font-bold no-underline ${
              storeAvailability?.checkout_allowed === false ? 'bg-non-veg-red text-crisp-white' : 'bg-prepaid-soft text-prepaid-green'
            }`}
          >
            Shop: {storeAvailability?.checkout_allowed === false ? 'Closed' : shopStateWords(storeAvailability?.state, storeAvailability?.checkout_allowed)}
          </Link>
          <NotificationBell scope="admin" />
        </header>
        {menuOpen ? <div className="border-b border-antique-gold bg-dark-espresso lg:hidden">{menu}</div> : null}

        {browserOffline ? <OfflineBanner /> : null}
        <SseStatusBanner state={sseState} onRefresh={reconnectSse} />
        {waBillingBlocked ? (
          <div role="alert" className="flex items-start gap-2 bg-non-veg-red px-4 py-3 text-sm font-bold text-crisp-white">
            <AlertTriangleIcon size={18} className="mt-0.5 shrink-0" />
            WhatsApp has stopped sending messages because its bill is not paid. Customers do not get their codes. Please pay the bill in Meta Business.
          </div>
        ) : null}
        {printerProblems.length > 0 ? (
          <p role="status" className="bg-cod-fill px-4 py-2 text-[13px] font-semibold text-rust-brown">
            {printerProblems.map((p) => `${plain(p)}: ${plain(printersHealth[p]).toLowerCase()}`).join(' · ')}
          </p>
        ) : null}

        <main className="mx-auto w-full max-w-[1200px] flex-1 p-3 sm:p-5">{children}</main>
      </div>
    </div>
  );
}
