import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { ApiClientError, apiClient } from '../../api/client';
import { createSseClient, type SseConnectionState } from '../../api/sse';
import { useStaffSession } from '../../api/staffSession';
import type {
  AssignmentStatus,
  CompleteOfflineHandoverInput,
  DutyResponse,
  RiderBag,
  RiderBagsResponse,
} from '../../api/types';
import {
  EmptyState,
  ErrorBanner,
  OfflineBanner,
  SkeletonCard,
  SseStatusBanner,
} from '../../components/ui/StatePrimitives';
import { BrandWordmark, LanguageToggle, useI18n } from '../../i18n/I18nProvider';
import {
  clearRiderBagCache,
  deleteOfflineHandover,
  listOfflineHandovers,
  loadCachedBagsSnapshot,
  saveCachedBagsSnapshot,
  setActiveRider,
  upsertOfflineHandover,
  type OfflineHandoverRecord,
} from './db';
import { DeliveryBagCard } from './DeliveryBagCard';
import { DeliveryHistoryPage } from './DeliveryHistoryPage';
import {
  DELIVERY_COPY,
  extractDeliveryError,
  formatInr,
  getOrCreateScopedKey,
  isTransientDeliveryError,
  latestAssignment,
  type ScopedKeyRef,
} from './deliveryI18n';
import { HandoverModal } from './HandoverModal';
import { DeliveryOfflineQueueBanner } from './DeliveryOfflineQueueBanner';

export type DeliveryRouteView = 'active' | 'history';

interface DeliveryPortalProps {
  view: DeliveryRouteView;
}

export default function DeliveryPortal({ view }: DeliveryPortalProps) {
  const { locale } = useI18n();
  const copy = DELIVERY_COPY[locale];
  const session = useStaffSession(['DELIVERY_BOY']);

  const [isOnline, setIsOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [sseState, setSseState] = useState<SseConnectionState>('reconnecting');
  const [isOnDuty, setIsOnDuty] = useState<boolean>(false);
  const [dutyBusy, setDutyBusy] = useState(false);

  const [bags, setBags] = useState<RiderBag[]>([]);
  const [cashInHandPaise, setCashInHandPaise] = useState<number>(0);
  const [bagsLoading, setBagsLoading] = useState(true);
  const [bagsError, setBagsError] = useState<string | null>(null);
  const [showingCache, setShowingCache] = useState(false);

  const [offlineRecords, setOfflineRecords] = useState<OfflineHandoverRecord[]>([]);
  const [syncingQueue, setSyncingQueue] = useState(false);

  const [startingAid, setStartingAid] = useState<string | null>(null);
  const [tripAid, setTripAid] = useState<string | null>(null); // BD-139: one "Start delivery" request at a time
  const tripLockRef = useRef(false);
  const tripKeyRefs = useRef<Map<string, ScopedKeyRef | null>>(new Map());
  const [modalState, setModalState] = useState<{
    bag: RiderBag;
    initialOffline: boolean;
  } | null>(null);

  const dutyLockRef = useRef(false);
  const startHandoverLockRef = useRef(false);
  const startKeyRefs = useRef<Map<string, ScopedKeyRef | null>>(new Map());
  const syncLockRef = useRef(false);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // BD-92: the Dexie bag cache and queue belong to the signed-in rider. A layout effect runs before the data effects
  // below, so the very first cache read is already scoped.
  const activeRiderId = session.status === 'authenticated' && session.user ? session.user.id : null;
  useLayoutEffect(() => {
    setActiveRider(activeRiderId);
  }, [activeRiderId]);

  // Clear the customer PII before the session ends; queued cash handovers stay for this rider's next sign-in.
  const logoutRider = useCallback(async () => {
    await clearRiderBagCache();
    await session.logout();
  }, [session]);

  const reloadOfflineQueue = useCallback(async () => {
    const rows = await listOfflineHandovers();
    setOfflineRecords(rows);
    return rows;
  }, []);

  const refreshBags = useCallback(async (): Promise<RiderBag[] | void> => {
    if (session.status !== 'authenticated' || !activeRiderId) return;
    const riderId = activeRiderId;
    setBagsError(null);
    try {
      const res = await apiClient.get<RiderBagsResponse>('/delivery/assignments', {
        staffAuth: true,
      });
      setBags(res.assignments);
      setCashInHandPaise(res.cash_in_hand_paise);
      setShowingCache(false);
      await saveCachedBagsSnapshot(riderId, res.assignments, res.cash_in_hand_paise);
      return res.assignments;
    } catch (err) {
      // Dead-zone fallback: serve latest cached bags from Dexie
      const cached = await loadCachedBagsSnapshot();
      if (cached.assignments.length > 0 || !isOnline) {
        setBags(cached.assignments);
        setCashInHandPaise(cached.cash_in_hand_paise);
        setShowingCache(true);
      } else {
        setBagsError(extractDeliveryError(err, locale).message);
      }
    } finally {
      setBagsLoading(false);
    }
  }, [session.status, activeRiderId, isOnline, locale]);

  const flushOfflineQueue = useCallback(async () => {
    if (
      syncLockRef.current ||
      session.status !== 'authenticated' ||
      (typeof navigator !== 'undefined' && !navigator.onLine)
    ) {
      return;
    }
    const queue = await listOfflineHandovers();
    const pending = queue.filter((r) => r.status === 'PENDING');
    if (pending.length === 0) return;

    syncLockRef.current = true;
    setSyncingQueue(true);
    let touched = false;

    try {
      for (const rec of pending) {
        const body: CompleteOfflineHandoverInput = {
          expected_assignment_version: rec.expected_assignment_version,
          cash_collected: rec.cash_collected,
          otp: rec.otp,
          offline_recorded_at: rec.offline_recorded_at,
        };

        try {
          await apiClient.post<{ status: string; delivered_at: string }>(
            `/assignments/${encodeURIComponent(rec.assignment_id)}/${rec.pinOnly ? 'submit-otp' : 'complete-offline-handover'}`,
            rec.pinOnly ? { expected_version: rec.expected_assignment_version, otp: rec.otp } : body,
            { idempotent: true, idempotencyKey: rec.idempotencyKey, staffAuth: true },
          );
          await deleteOfflineHandover(rec.assignment_id);
          touched = true;
        } catch (err) {
          if (!(err instanceof ApiClientError) || isTransientDeliveryError(err)) {
            // Keep PENDING + identical idempotencyKey for next connectivity retry
            break;
          }
          touched = true;
          // The refused PIN raised the version and left the bag at the PIN step (BD-135).
          const latest = latestAssignment(err);
          const next = latest ? { expected_assignment_version: latest.version, pinOnly: latest.status === 'AWAITING_OTP' } : {};
          if (err.code === 'INVALID_OTP_CASH_RECORDED') {
            await upsertOfflineHandover({
              ...rec,
              ...next,
              status: 'NEEDS_PIN_FIX',
              cashRecordedOnServer: true,
              cash_collected: true,
              lastError: extractDeliveryError(err, locale).message,
            });
          } else if (err.code === 'INVALID_OTP') {
            await upsertOfflineHandover({
              ...rec,
              ...next,
              status: 'NEEDS_PIN_FIX',
              lastError: extractDeliveryError(err, locale).message,
            });
          } else if (err.code === 'ASSIGNMENT_REVOKED') {
            await upsertOfflineHandover({
              ...rec,
              status: 'REVOKED',
              lastError: extractDeliveryError(err, locale).message,
            });
          } else {
            await upsertOfflineHandover({
              ...rec,
              status: 'FAILED',
              lastError: extractDeliveryError(err, locale).message,
            });
          }
        }
      }
    } finally {
      await reloadOfflineQueue();
      if (touched) {
        await refreshBags();
      }
      syncLockRef.current = false;
      setSyncingQueue(false);
    }
  }, [session.status, locale, reloadOfflineQueue, refreshBags]);

  // Initial load of user duty + Dexie cache/queue + #40 assignments
  useEffect(() => {
    if (session.status !== 'authenticated' || !session.user) return;
    setIsOnDuty(session.user.is_on_duty);

    let active = true;
    void (async () => {
      const [cached] = await Promise.all([loadCachedBagsSnapshot(), reloadOfflineQueue()]);
      if (active && cached.assignments.length > 0) {
        setBags(cached.assignments);
        setCashInHandPaise(cached.cash_in_hand_paise);
        setShowingCache(true);
      }
      await refreshBags();
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        await flushOfflineQueue();
      }
    })();

    return () => {
      active = false;
    };
  }, [session.status, session.user, reloadOfflineQueue, refreshBags, flushOfflineQueue]);

  // Auto-flush offline queue immediately when 4G returns
  useEffect(() => {
    if (isOnline && session.status === 'authenticated') {
      void flushOfflineQueue();
    }
  }, [isOnline, session.status, flushOfflineQueue]);

  // Connect #83 SSE delivery stream
  useEffect(() => {
    if (session.status !== 'authenticated' || !session.user) return;
    const riderId = session.user.id;
    const client = createSseClient('delivery');

    const unsubState = client.onStateChange((snap) => setSseState(snap.state));
    const unsubOrder = client.subscribe('ORDER_EVENT', () => {
      void refreshBags();
    });
    const unsubResync = client.subscribe('FULL_RESYNC', () => {
      void refreshBags();
    });
    const unsubDuty = client.subscribe('RIDER_DUTY_UPDATED', (payload) => {
      if (payload.rider_id === riderId) {
        setIsOnDuty(payload.is_on_duty);
      }
    });

    return () => {
      unsubState();
      unsubOrder();
      unsubResync();
      unsubDuty();
      client.close();
    };
  }, [session.status, session.user, refreshBags]);

  const handleToggleDuty = async () => {
    if (!session.user || dutyLockRef.current || !isOnline) return;
    dutyLockRef.current = true;
    setDutyBusy(true);
    const nextDuty = !isOnDuty;
    try {
      const res = await apiClient.patch<DutyResponse>(
        `/riders/${encodeURIComponent(session.user.id)}/duty`,
        { is_on_duty: nextDuty },
        { staffAuth: true },
      );
      setIsOnDuty(res.is_on_duty);
    } catch (err) {
      setBagsError(extractDeliveryError(err, locale).message);
    } finally {
      dutyLockRef.current = false;
      setDutyBusy(false);
    }
  };

  // BD-139: "Start delivery" tells the Counter the rider has left. A retry reuses the key, so it is recorded once.
  const handleStartTrip = async (bag: RiderBag) => {
    if (tripLockRef.current || bag.status !== 'ASSIGNED' || bag.started_at !== null) return;
    tripLockRef.current = true;
    setTripAid(bag.assignment_id);
    setBagsError(null);
    const ref: { current: ScopedKeyRef | null } = {
      get current() { return tripKeyRefs.current.get(bag.assignment_id) ?? null; },
      set current(val: ScopedKeyRef | null) { tripKeyRefs.current.set(bag.assignment_id, val); },
    };
    const idempotencyKey = getOrCreateScopedKey(ref, `trip:${bag.assignment_id}:${bag.version}`);
    try {
      const res = await apiClient.post<{ status: AssignmentStatus; version: number; started_at: string | null }>(
        `/assignments/${encodeURIComponent(bag.assignment_id)}/start-trip`,
        { expected_version: bag.version },
        { idempotent: true, idempotencyKey, staffAuth: true },
      );
      ref.current = null;
      setBags((prev) => prev.map((b) => (b.assignment_id === bag.assignment_id ? { ...b, status: res.status, version: res.version, started_at: res.started_at } : b)));
    } catch (err) {
      if (err instanceof ApiClientError && !isTransientDeliveryError(err)) ref.current = null;
      if (err instanceof ApiClientError && (err.code === 'VERSION_CONFLICT' || err.code === 'INVALID_STATE_TRANSITION')) await refreshBags();
      setBagsError(err instanceof ApiClientError ? extractDeliveryError(err, locale).message : locale === 'te' ? 'కనెక్ట్ కాలేదు. మళ్ళీ ప్రయత్నించండి.' : 'Could not connect. Please try again.');
    } finally {
      tripLockRef.current = false;
      setTripAid(null);
    }
  };

  const handleStartHandover = async (bag: RiderBag) => {
    if (!isOnline) {
      setModalState({ bag, initialOffline: true });
      return;
    }

    if (bag.status !== 'ASSIGNED') {
      setModalState({ bag, initialOffline: false });
      return;
    }

    if (startHandoverLockRef.current) return;
    startHandoverLockRef.current = true;
    setStartingAid(bag.assignment_id);
    setBagsError(null);

    const refWrapper: { current: ScopedKeyRef | null } = {
      get current() {
        return startKeyRefs.current.get(bag.assignment_id) ?? null;
      },
      set current(val: ScopedKeyRef | null) {
        startKeyRefs.current.set(bag.assignment_id, val);
      },
    };
    const idempotencyKey = getOrCreateScopedKey(
      refWrapper,
      `${bag.assignment_id}:${bag.version}`,
    );

    try {
      const res = await apiClient.post<{ status: AssignmentStatus; version: number }>(
        `/assignments/${encodeURIComponent(bag.assignment_id)}/start-handover`,
        { expected_version: bag.version },
        { idempotent: true, idempotencyKey, staffAuth: true },
      );
      refWrapper.current = null;
      const updatedBag: RiderBag = {
        ...bag,
        status: res.status,
        version: res.version,
      };
      setBags((prev) =>
        prev.map((item) => (item.assignment_id === bag.assignment_id ? updatedBag : item)),
      );
      setModalState({ bag: updatedBag, initialOffline: false });
    } catch (err) {
      if (!(err instanceof ApiClientError)) {
        // Dead-zone fallback: open HandoverModal in offline atomic handover mode
        setModalState({ bag, initialOffline: true });
        return;
      }
      if (!isTransientDeliveryError(err)) {
        refWrapper.current = null;
      }
      if (err.code === 'ASSIGNMENT_REVOKED') {
        await upsertOfflineHandover({
          assignment_id: bag.assignment_id,
          display_code: bag.display_code,
          area_tag: bag.area_tag,
          collect_paise: bag.collect_paise,
          expected_assignment_version: bag.version,
          cash_collected: false,
          otp: '0000',
          offline_recorded_at: new Date().toISOString(),
          idempotencyKey: crypto.randomUUID(),
          status: 'REVOKED',
          lastError: extractDeliveryError(err, locale).message,
          queued_at: new Date().toISOString(),
        });
        await reloadOfflineQueue();
        await refreshBags();
        return;
      }
      if (err.code === 'VERSION_CONFLICT') {
        await refreshBags();
      }
      setBagsError(extractDeliveryError(err, locale).message);
    } finally {
      startHandoverLockRef.current = false;
      setStartingAid(null);
    }
  };

  if (session.status === 'loading') {
    return (
      <div className="min-h-screen w-full bg-royal-ivory px-4 py-6">
        <div className="mx-auto max-w-[640px] space-y-3">
          <SkeletonCard lines={3} />
          <SkeletonCard lines={3} />
        </div>
      </div>
    );
  }

  if (session.status === 'forbidden') {
    return (
      <div className="min-h-screen w-full bg-royal-ivory px-4 py-10 text-dark-espresso">
        <div className="mx-auto max-w-[640px] rounded-[12px] border-2 border-non-veg-red bg-crisp-white p-5 space-y-4">
          <h1 className="m-0 font-brand text-xl font-bold text-dark-espresso">Access Restricted</h1>
          <p className="m-0 text-sm text-muted-ink">
            This Delivery Boy PWA is restricted to DELIVERY_BOY accounts.
          </p>
          <button
            type="button"
            onClick={() => void logoutRider()}
            className="min-h-[56px] w-full rounded-lg bg-burnt-brown px-4 text-base font-bold text-royal-ivory"
          >
            Sign Out & Switch Account
          </button>
        </div>
      </div>
    );
  }

  if (session.status === 'error' || !session.user) {
    return (
      <div className="min-h-screen w-full bg-royal-ivory px-4 py-8">
        <div className="mx-auto max-w-[640px]">
          <ErrorBanner
            message={session.error ?? 'Unable to verify rider session'}
            onRetry={() => void session.refresh()}
          />
        </div>
      </div>
    );
  }

  // The open window follows the bag list (live events, refreshes), never a copy taken when it was opened (BD-135).
  const opened = modalState?.bag;
  const live = opened && bags.find((b) => b.assignment_id === opened.assignment_id);
  const openBag = live && live.version >= opened.version ? live : opened;

  const queueByAid = new Map(offlineRecords.map((r) => [r.assignment_id, r]));

  return (
    <div className="min-h-screen w-full bg-royal-ivory text-dark-espresso flex flex-col">
      {/* 1. Compact Dark Espresso Rider Header */}
      <header className="sticky top-0 z-30 border-b border-antique-gold bg-dark-espresso text-royal-ivory">
        <div className="mx-auto max-w-[640px] px-4 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="font-brand text-[15px] font-bold tracking-normal text-champagne-gold whitespace-nowrap">
                <BrandWordmark />
              </div>
              <p className="m-0 truncate text-xs font-semibold text-royal-ivory/90 whitespace-nowrap">
                {session.user.name}{' '}
                <span className="font-extrabold tracking-wider text-champagne-gold/90">
                  {copy.riderTag}
                </span>
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <LanguageToggle size="rider" />
              <button
                type="button"
                role="switch"
                aria-checked={isOnDuty}
                aria-label="Toggle On-Duty status"
                disabled={dutyBusy || !isOnline}
                onClick={() => void handleToggleDuty()}
                className={`relative inline-flex min-h-[56px] min-w-[78px] items-center rounded-full border-2 px-2.5 text-xs font-extrabold transition-colors disabled:opacity-60 ${
                  isOnDuty
                    ? 'border-crisp-white bg-prepaid-green text-crisp-white'
                    : 'border-antique-gold bg-burnt-brown text-champagne-gold'
                }`}
              >
                <span className="w-full text-center">
                  {dutyBusy ? '…' : isOnDuty ? `● ${copy.onDuty}` : `○ ${copy.offDuty}`}
                </span>
              </button>
            </div>
          </div>

          {/* 2. Cash-in-Hand + History + Logout Summary Bar */}
          <div className="flex items-center justify-between gap-2 border-t border-antique-gold/30 pt-2">
            <div className="min-w-0">
              <span className="block text-[11px] font-semibold text-royal-ivory/80">
                {copy.cashOwedLabel}
              </span>
              <span className="font-mono text-base font-extrabold text-champagne-gold tabular-nums">
                {formatInr(cashInHandPaise)}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Link
                href={view === 'history' ? '/delivery' : '/delivery/history'}
                className="inline-flex min-h-[56px] items-center justify-center rounded-lg border border-antique-gold bg-soft-cream px-3 text-xs font-extrabold text-dark-espresso no-underline hover:bg-champagne-gold"
              >
                {view === 'history' ? copy.backToBags : copy.historyBtn}
              </Link>
              <Link
                href="/delivery/change-pin"
                className="inline-flex min-h-[56px] items-center justify-center rounded-lg border border-antique-gold bg-soft-cream px-3 text-xs font-extrabold text-dark-espresso no-underline hover:bg-champagne-gold"
              >
                {copy.changePinBtn}
              </Link>
              <button
                type="button"
                onClick={() => void logoutRider()}
                className="inline-flex min-h-[56px] items-center justify-center rounded-lg border border-antique-gold/70 bg-dark-espresso px-3 text-xs font-bold text-royal-ivory hover:bg-burnt-brown"
              >
                {copy.logoutBtn}
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Network & SSE Banners */}
      <div className="mx-auto w-full max-w-[640px]">
        {!isOnline ? <OfflineBanner variant="rider" /> : null}
        {isOnline ? (
          <SseStatusBanner
            state={sseState}
            variant="rider"
            onRefresh={() => void refreshBags()}
          />
        ) : null}
      </div>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-[640px] flex-1 px-4 py-4 space-y-4">
        {view === 'history' ? (
          <DeliveryHistoryPage />
        ) : (
          <>
            <DeliveryOfflineQueueBanner
              records={offlineRecords}
              isOnline={isOnline}
              syncing={syncingQueue}
              onSyncNow={() => void flushOfflineQueue()}
              onQueueChanged={() => {
                void reloadOfflineQueue();
                void refreshBags();
              }}
            />

            {showingCache && !isOnline ? (
              <p className="m-0 rounded-lg border border-antique-gold bg-soft-cream px-3 py-2 text-xs font-bold text-dark-espresso">
                Offline Cache Active — Addresses, phone links & amounts available without 4G.
              </p>
            ) : null}

            {bagsError ? (
              <ErrorBanner message={bagsError} onRetry={() => void refreshBags()} />
            ) : null}

            <div className="flex items-center justify-between">
              <h1 className="m-0 text-base font-extrabold text-dark-espresso tabular-nums">
                {copy.activeBagsTitle} ({bags.length})
              </h1>
            </div>

            {bagsLoading && bags.length === 0 ? (
              <div className="space-y-3">
                <SkeletonCard lines={4} />
                <SkeletonCard lines={4} />
              </div>
            ) : bags.length === 0 ? (
              <EmptyState title={copy.noBagsTitle} description={copy.noBagsBody} />
            ) : (
              <div className="space-y-3.5">
                {bags.map((bag) => (
                  <DeliveryBagCard
                    key={bag.assignment_id}
                    bag={bag}
                    queuedRecord={queueByAid.get(bag.assignment_id)}
                    busy={startingAid === bag.assignment_id}
                    onStartHandover={(targetBag) => void handleStartHandover(targetBag)}
                    onStartTrip={(targetBag) => void handleStartTrip(targetBag)}
                    startingTrip={tripAid === bag.assignment_id}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </main>

      {modalState && openBag ? (
        <HandoverModal
          bag={openBag}
          isOnline={isOnline}
          initialOffline={modalState.initialOffline}
          onClose={() => setModalState(null)}
          onCompleted={() => {
            setModalState(null);
            void reloadOfflineQueue();
            void refreshBags();
            if (isOnline) {
              void flushOfflineQueue();
            }
          }}
          onBagUpdated={refreshBags}
          onRevokedOffline={() => {
            setModalState(null);
            void reloadOfflineQueue();
            void refreshBags();
          }}
        />
      ) : null}
    </div>
  );
}
