import { Link } from 'wouter';
import { useStaffSession } from '../../api/staffSession';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { AdminProvider } from './AdminContext';
import { AdminCustomersPage } from './AdminCustomersPage';
import { AdminDashboardPage } from './AdminDashboardPage';
import { AdminHealthSecurityPage } from './AdminHealthSecurityPage';
import { AdminMenuPage } from './AdminMenuPage';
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
          <h1 className="m-0 font-brand text-xl font-bold text-dark-espresso">
            Admin Access Required
          </h1>
          <p className="mt-2 text-sm text-muted-ink">
            Only owner/manager (`ADMIN`) accounts can open the Bangaru Vakili Admin Console.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <Link
              href="/staff/login"
              className="rounded-lg bg-burnt-brown px-4 py-2 text-xs font-bold text-royal-ivory"
            >
              Staff Login
            </Link>
            <button
              type="button"
              onClick={() => void session.logout()}
              className="rounded-lg border border-antique-gold px-4 py-2 text-xs font-bold text-dark-espresso"
            >
              Switch Account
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
          message={session.error ?? 'Unable to verify Admin session.'}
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
