import { Link } from 'wouter';
import { useStaffSession } from '../../api/staffSession';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { AdminProvider } from './AdminContext';
import { AdminCustomersPage } from './AdminCustomersPage';
import { AdminDashboardPage } from './AdminDashboardPage';
import { AdminHealthSecurityPage } from './AdminHealthSecurityPage';
import { AdminMenuPage } from './AdminMenuPage';
import { AdminOffersPage } from './AdminOffersPage';
import { AdminRatingsPage } from './AdminRatingsPage';
import { AdminRefundsPage } from './AdminRefundsPage';
import { AdminReportsPage } from './AdminReportsPage';
import { AdminShell } from './AdminShell';
import { AdminStaffDevicesPage } from './AdminStaffDevicesPage';
import { AdminZonesPage } from './AdminZonesPage';

import type { AdminRouteView } from './adminUtils';

export type { AdminRouteView };

interface AdminPortalProps {
  view: AdminRouteView;
}

export default function AdminPortal({ view }: AdminPortalProps) {
  const session = useStaffSession(['ADMIN']);

  if (session.status === 'loading') {
    return (
      <div className="min-h-screen bg-royal-ivory p-6 space-y-4">
        <SkeletonCard lines={4} />
        <SkeletonCard lines={5} />
      </div>
    );
  }

  if (session.status === 'forbidden') {
    return (
      <div className="min-h-screen bg-royal-ivory p-6 flex items-center justify-center">
        <div className="max-w-md w-full rounded-[12px] border border-antique-gold bg-crisp-white p-6 text-center shadow-[var(--shadow-warm)]">
          <h1 className="font-brand text-xl font-bold text-dark-espresso">
            This page is for the Admin
          </h1>
          <p className="mt-2 text-sm text-muted-ink">
            You are signed in with another account. Sign in as Admin to open it.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <Link
              href="/admin/login"
              className="rounded-lg bg-burnt-brown inline-flex min-h-11 items-center px-4 text-sm font-bold text-royal-ivory"
            >
              Sign in as Admin
            </Link>
            <button
              type="button"
              onClick={() => void session.logout()}
              className="rounded-lg border border-antique-gold min-h-11 px-4 text-sm font-bold text-dark-espresso"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (session.status === 'error' || !session.user) {
    return (
      <div className="min-h-screen bg-royal-ivory p-6 max-w-lg mx-auto">
        <ErrorBanner
          message={session.error ?? 'We could not check your sign-in. Please try again.'}
          onRetry={() => void session.refresh()}
        />
      </div>
    );
  }

  return (
    <AdminProvider staff={session.user} logout={session.logout}>
      <AdminShell activeView={view}>
        {view === 'dashboard' ? <AdminDashboardPage /> : null}
        {view === 'menu' ? <AdminMenuPage /> : null}
        {view === 'offers' ? <AdminOffersPage /> : null}
        {view === 'zones' ? <AdminZonesPage /> : null}
        {view === 'staff' ? <AdminStaffDevicesPage /> : null}
        {view === 'refunds' ? <AdminRefundsPage /> : null}
        {view === 'customers' ? <AdminCustomersPage /> : null}
        {view === 'reports' ? <AdminReportsPage /> : null}
        {view === 'ratings' ? <AdminRatingsPage /> : null}
        {view === 'health' ? <AdminHealthSecurityPage /> : null}
      </AdminShell>
    </AdminProvider>
  );
}
