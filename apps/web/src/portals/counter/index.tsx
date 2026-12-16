import { Link } from 'wouter';
import { useStaffSession } from '../../api/staffSession';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { CounterBoardPage } from './CounterBoardPage';
import { CounterProvider } from './CounterContext';
import { CounterHistoryPage } from './CounterHistoryPage';
import { CounterMenuPage } from './CounterMenuPage';
import { CounterSettlementsPage } from './CounterSettlementsPage';
import { CounterShell } from './CounterShell';

export type CounterRouteView = 'board' | 'settlements' | 'menu' | 'history';

const COUNTER_ALLOWED_ROLES = ['COUNTER', 'ADMIN'] as const;

export default function CounterPortal({ view }: { view: CounterRouteView }) {
  const { status, user, error, refresh, logout } = useStaffSession(COUNTER_ALLOWED_ROLES);

  if (status === 'loading') {
    return (
      <div className="min-h-screen w-full bg-warm-ivory p-4 space-y-3">
        <SkeletonCard lines={2} />
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <SkeletonCard lines={4} />
          <SkeletonCard lines={4} />
          <SkeletonCard lines={4} />
        </div>
      </div>
    );
  }

  if (status === 'forbidden' && user) {
    return (
      <div className="min-h-screen w-full bg-warm-ivory p-6">
        <div className="mx-auto max-w-md space-y-3">
          <ErrorBanner
            code="FORBIDDEN_ROLE"
            message={`Signed in as ${user.name} (${user.role}), which does not have Counter access.`}
          />
          <Link
            href="/counter/pair"
            className="inline-block rounded-lg bg-burnt-brown px-4 py-2 text-xs font-bold text-royal-ivory no-underline"
          >
            Switch Terminal / Pair
          </Link>
        </div>
      </div>
    );
  }

  if (status === 'error' || !user) {
    return (
      <div className="min-h-screen w-full bg-warm-ivory p-6">
        <div className="mx-auto max-w-md">
          <ErrorBanner
            message={error ?? 'Unable to verify Counter terminal session.'}
            onRetry={() => void refresh()}
          />
        </div>
      </div>
    );
  }

  return (
    <CounterProvider staff={user} logout={logout}>
      <CounterShell activeTab={view}>
        {view === 'board' ? (
          <CounterBoardPage />
        ) : view === 'settlements' ? (
          <CounterSettlementsPage />
        ) : view === 'menu' ? (
          <CounterMenuPage />
        ) : (
          <CounterHistoryPage />
        )}
      </CounterShell>
    </CounterProvider>
  );
}
