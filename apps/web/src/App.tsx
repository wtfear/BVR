import { lazy, Suspense, useEffect } from 'react';
import { Link, Redirect, Route, Switch, useLocation } from 'wouter';
import { setUnauthorizedHandler } from './api/client';
import { SkeletonCard } from './components/ui/StatePrimitives';
import { I18nProvider, useI18n } from './i18n/I18nProvider';
import { isSignInPath, signInPath } from './pwa/staffApps';

const CustomerPortal = lazy(() => import('./portals/customer'));
const AuthPortal = lazy(() => import('./portals/auth'));
const CounterPortal = lazy(() => import('./portals/counter'));
const DeliveryPortal = lazy(() => import('./portals/delivery'));
const AdminPortal = lazy(() => import('./portals/admin'));
const KitchenKdsPortal = lazy(() => import('./portals/kds'));

function PortalLoadingFallback() {
  const { t } = useI18n();
  return (
    <div className="min-h-screen w-full bg-royal-ivory px-4 py-8">
      <div className="mx-auto max-w-lg space-y-4">
        <p className="m-0 text-sm font-semibold text-muted-ink">{t('loading')}</p>
        <SkeletonCard lines={3} />
      </div>
    </div>
  );
}

function NotFoundPage() {
  const { t } = useI18n();
  return (
    <div className="min-h-screen w-full bg-royal-ivory px-4 py-12 text-dark-espresso">
      <div className="mx-auto max-w-md rounded-[10px] border border-antique-gold/35 bg-crisp-white p-6 text-center shadow-[var(--shadow-warm)]">
        <p className="m-0 font-mono text-sm font-bold text-rust-brown tabular-nums">404</p>
        <h1 className="mt-2 mb-0 font-brand text-2xl font-bold text-dark-espresso">
          {t('notFoundTitle')}
        </h1>
        <p className="mt-2 mb-0 text-sm text-muted-ink">{t('notFoundBody')}</p>
        <Link
          href="/"
          className="mt-5 inline-flex min-h-11 items-center justify-center rounded-lg bg-burnt-brown px-5 py-2.5 text-sm font-bold text-royal-ivory no-underline hover:bg-burnt-brown-hover"
        >
          {t('backToMenu')}
        </Link>
      </div>
    </div>
  );
}

function AppRoutes() {
  const [location, setLocation] = useLocation();

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (!isSignInPath(location)) setLocation(signInPath(location));
    });

    return () => setUnauthorizedHandler(null);
  }, [location, setLocation]);

  return (
    <Suspense fallback={<PortalLoadingFallback />}>
      <Switch>
        {/* Customer Routes (/order/return must precede /order/:id) */}
        <Route path="/">{() => <CustomerPortal view="menu" />}</Route>
        <Route path="/checkout">{() => <CustomerPortal view="checkout" />}</Route>
        <Route path="/order/return">{() => <CustomerPortal view="order-return" />}</Route>
        <Route path="/order/:id">
          {(params) => <CustomerPortal view="order-tracker" orderId={params.id} />}
        </Route>
        <Route path="/pay/doorstep">{() => <CustomerPortal view="doorstep-pay" />}</Route>
        <Route path="/about">{() => <CustomerPortal view="about" />}</Route>
        <Route path="/contact">{() => <CustomerPortal view="contact" />}</Route>
        <Route path="/privacy-policy">{() => <CustomerPortal view="privacy-policy" />}</Route>
        <Route path="/terms">{() => <CustomerPortal view="terms" />}</Route>
        <Route path="/refund-policy">{() => <CustomerPortal view="refund-policy" />}</Route>

        {/* Sign-in and pairing inside each staff app's own scope (BD-131) */}
        <Route path="/admin/login">{() => <AuthPortal view="staff-login" />}</Route>
        <Route path="/admin/change-pin">{() => <AuthPortal view="change-pin" />}</Route>
        <Route path="/delivery/login">{() => <AuthPortal view="staff-login" />}</Route>
        <Route path="/delivery/change-pin">{() => <AuthPortal view="change-pin" />}</Route>
        <Route path="/counter/pair">{() => <AuthPortal view="pair" />}</Route>
        <Route path="/kot/pair">{() => <AuthPortal view="pair" />}</Route>

        {/* The older shared sign-in pages, kept for old links */}
        <Route path="/pair">{() => <AuthPortal view="pair" />}</Route>
        <Route path="/staff/login">{() => <AuthPortal view="staff-login" />}</Route>
        <Route path="/staff/change-pin">{() => <AuthPortal view="change-pin" />}</Route>

        {/* Counter ST-13 */}
        <Route path="/counter">{() => <CounterPortal view="board" />}</Route>
        <Route path="/counter/settlements">
          {() => <CounterPortal view="settlements" />}
        </Route>
        <Route path="/counter/menu">{() => <CounterPortal view="menu" />}</Route>
        <Route path="/counter/refunds">{() => <Redirect to="/counter" />}</Route>
        <Route path="/counter/history">{() => <CounterPortal view="history" />}</Route>

        {/* Delivery Boy PWA */}
        <Route path="/delivery">{() => <DeliveryPortal view="active" />}</Route>
        <Route path="/delivery/history">{() => <DeliveryPortal view="history" />}</Route>

        {/* Admin Console */}
        <Route path="/admin">{() => <AdminPortal view="dashboard" />}</Route>
        <Route path="/admin/menu">{() => <AdminPortal view="menu" />}</Route>
        <Route path="/admin/offers">{() => <AdminPortal view="offers" />}</Route>
        <Route path="/admin/zones">{() => <AdminPortal view="zones" />}</Route>
        <Route path="/admin/staff">{() => <AdminPortal view="staff" />}</Route>
        <Route path="/admin/refunds">{() => <AdminPortal view="refunds" />}</Route>
        <Route path="/admin/customers">{() => <AdminPortal view="customers" />}</Route>
        <Route path="/admin/reports">{() => <AdminPortal view="reports" />}</Route>
        <Route path="/admin/ratings">{() => <AdminPortal view="ratings" />}</Route>
        <Route path="/admin/health">{() => <AdminPortal view="health" />}</Route>

        {/* Kitchen screen (UX:L133). `/kds` is an old link kept as a redirect (BD-90 d). */}
        <Route path="/kot">{() => <KitchenKdsPortal />}</Route>
        <Route path="/kds">{() => <Redirect to={`/kot${window.location.search}`} replace />}</Route>

        {/* 404 Fallback */}
        <Route>{() => <NotFoundPage />}</Route>
      </Switch>
    </Suspense>
  );
}

export default function App() {
  return (
    <I18nProvider>
      <AppRoutes />
    </I18nProvider>
  );
}
