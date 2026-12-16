import type { ComponentType } from 'react';
import { Link } from 'wouter';
import { useStaffSession } from '../../api/staffSession';
import { RefundsPage } from '../../components/staff/RefundsPage';
import { btn } from '../../components/staff/ui';
import { plain } from '../../components/staff/words';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { CounterBoardPage } from './CounterBoardPage';
import { CounterProvider, useCounter } from './CounterContext';
import { CounterHistoryPage } from './CounterHistoryPage';
import { CounterMenuPage } from './CounterMenuPage';
import { CounterSettlementsPage } from './CounterSettlementsPage';
import { CounterShell, type CounterTab } from './CounterShell';

const COUNTER_ALLOWED_ROLES = ['COUNTER', 'ADMIN'] as const;

function CounterRefunds() {
  const { staff, orderRevision } = useCounter();
  return <RefundsPage isAdmin={staff.role === 'ADMIN'} refreshKey={orderRevision} />;
}

const VIEWS: Record<CounterTab, ComponentType> = {
  board: CounterBoardPage,
  settlements: CounterSettlementsPage,
  menu: CounterMenuPage,
  refunds: CounterRefunds,
  history: CounterHistoryPage,
};

export default function CounterPortal({ view }: { view: CounterTab }) {
  const { status, user, error, refresh, logout } = useStaffSession(COUNTER_ALLOWED_ROLES);

  if (status === 'loading') {
    return (
      <div className="min-h-screen w-full space-y-3 bg-warm-ivory p-4">
        <SkeletonCard lines={2} />
        <SkeletonCard lines={4} />
      </div>
    );
  }

  if (status === 'forbidden' && user) {
    return (
      <div className="min-h-screen w-full bg-warm-ivory p-4">
        <div className="mx-auto max-w-md space-y-3">
          <ErrorBanner code="FORBIDDEN_ROLE" message={`You are signed in as ${user.name} (${plain(user.role)}). This account cannot open the Counter.`} />
          <Link href="/counter/pair" className={`${btn.primary} no-underline`}>Connect this device to the Counter</Link>
        </div>
      </div>
    );
  }

  if (status === 'error' || !user) {
    return (
      <div className="min-h-screen w-full bg-warm-ivory p-4">
        <div className="mx-auto max-w-md">
          <ErrorBanner message={error ?? 'We could not check your sign-in. Please try again.'} onRetry={() => void refresh()} />
        </div>
      </div>
    );
  }

  const Page = VIEWS[view];
  return (
    <CounterProvider staff={user} logout={logout}>
      <CounterShell activeTab={view}>
        <Page />
      </CounterShell>
    </CounterProvider>
  );
}
