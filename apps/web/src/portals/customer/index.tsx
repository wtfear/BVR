import { lazy, Suspense } from 'react';
import { SkeletonCard } from '../../components/ui/StatePrimitives';
import { PopupMessages } from '../../components/ui/PopupMessages';
import { CookieNotice } from './CookieNotice';
import { CustomerCartProvider } from './CustomerCartContext';
import { CustomerMenuPage } from './CustomerMenuPage';
import type { LegalPageView } from './LegalPages';

export type CustomerRouteView =
  | 'menu'
  | 'checkout'
  | 'order-return'
  | 'order-tracker'
  | 'doorstep-pay'
  | LegalPageView;

interface CustomerPortalProps {
  view: CustomerRouteView;
  orderId?: string;
}

const CheckoutPage = lazy(() =>
  import('./CheckoutPage').then((m) => ({ default: m.CheckoutPage })),
);
const OrderReturnPage = lazy(() =>
  import('./OrderReturnPage').then((m) => ({ default: m.OrderReturnPage })),
);
const OrderTrackerPage = lazy(() =>
  import('./OrderTrackerPage').then((m) => ({ default: m.OrderTrackerPage })),
);
const DoorstepPayPage = lazy(() =>
  import('./DoorstepPayPage').then((m) => ({ default: m.DoorstepPayPage })),
);
const LegalPages = lazy(() =>
  import('./LegalPages').then((m) => ({ default: m.LegalPages })),
);

function CustomerSubFallback() {
  return (
    <div className="min-h-screen w-full bg-royal-ivory px-4 py-8">
      <div className="mx-auto max-w-[640px]">
        <SkeletonCard lines={3} />
      </div>
    </div>
  );
}

export default function CustomerPortal({ view, orderId }: CustomerPortalProps) {
  return (
    <CustomerCartProvider>
      <PopupMessages scope="customer" />
      {view === 'menu' || view === 'checkout' ? <CookieNotice /> : null}
      {view === 'menu' ? (
        <CustomerMenuPage />
      ) : (
        <Suspense fallback={<CustomerSubFallback />}>
          {view === 'checkout' ? (
            <CheckoutPage />
          ) : view === 'order-return' ? (
            <OrderReturnPage />
          ) : view === 'order-tracker' ? (
            <OrderTrackerPage orderId={orderId ?? ''} />
          ) : view === 'doorstep-pay' ? (
            <DoorstepPayPage />
          ) : (
            <LegalPages view={view} />
          )}
        </Suspense>
      )}
    </CustomerCartProvider>
  );
}
