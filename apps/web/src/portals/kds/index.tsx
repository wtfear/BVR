import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import { createSseClient, type SseConnectionState } from '../../api/sse';
import { useStaffSession } from '../../api/staffSession';
import type { KitchenOrder, PaginatedResponse, TransitionBody } from '../../api/types';
import {
  EmptyState,
  ErrorBanner,
  OfflineBanner,
  SkeletonCard,
  SseStatusBanner,
} from '../../components/ui/StatePrimitives';
import { LanguageToggle, useI18n } from '../../i18n/I18nProvider';
import { KdsActionModal } from './KdsActionModal';
import { KdsCancelOverlay } from './KdsCancelOverlay';
import { KdsTicketCard } from './KdsTicketCard';
import { createKdsAudio, type KdsAudioStatus } from './kdsAudio';
import {
  extractKdsError,
  formatIstClock,
  getOrCreateScopedKey,
  isTransientKdsError,
  KDS_COPY,
  type ScopedKeyRef,
} from './kdsI18n';
import { KitchenOosDrawer } from './KitchenOosDrawer';

// Exact canonical ORDER_STATUSES for active kitchen queue + unacked cancels
const KDS_QUERY_STATUSES = [
  'KOT_SENT',
  'KOT_ACCEPTED',
  'KOT_PREPARING',
  'KOT_PACKED',
  'KOT_REJECT_REQUESTED',
  'CANCELLED_BY_COUNTER',
].join(',');

interface PendingPackEntry {
  order: KitchenOrder;
  remainingSec: number;
}

export default function KitchenKdsPortal() {
  const { locale, t } = useI18n();
  const copy = KDS_COPY[locale];
  const session = useStaffSession(['KOT', 'ADMIN']);

  const [isOnline, setIsOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [sseState, setSseState] = useState<SseConnectionState>('reconnecting');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [orders, setOrders] = useState<KitchenOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);
  const [showPacked, setShowPacked] = useState(false);

  const [audioArmed, setAudioArmed] = useState(false);
  const [audioStatus, setAudioStatus] = useState<KdsAudioStatus>('unsupported');
  const [menuRevision, setMenuRevision] = useState(0);
  const [oosOpen, setOosOpen] = useState(false);

  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [ackBusyId, setAckBusyId] = useState<string | null>(null);
  const [ackError, setAckError] = useState<string | null>(null);

  const [actionModal, setActionModal] = useState<{
    order: KitchenOrder;
    mode: 'reject' | 'emergency';
    errorMsg: string | null;
  } | null>(null);

  // 5-second MARK_PACKED local commit buffer per order ID
  const [pendingPacks, setPendingPacks] = useState<Record<string, PendingPackEntry>>({});

  const audioRef = useRef<ReturnType<typeof createKdsAudio> | null>(null);
  if (!audioRef.current) {
    audioRef.current = createKdsAudio();
  }

  const prevSentIdsRef = useRef<Set<string> | null>(null);
  const actionLockSetRef = useRef<Set<string>>(new Set());
  const transitionKeyRefs = useRef<Map<string, ScopedKeyRef | null>>(new Map());
  const ackKeyRefs = useRef<Map<string, ScopedKeyRef | null>>(new Map());
  const packTimersRef = useRef<Map<string, number>>(new Map());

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

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // RT-12 (C2:L632, C2:L671): try to arm at cold boot (the kiosk allows autoplay), follow the browser suspending
  // audio later, and retry when the screen comes back.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const stop = audio.onStatusChange((s) => {
      setAudioStatus(s);
      setAudioArmed(s === 'armed');
    });
    void audio.arm();
    const onVisible = () => {
      if (document.visibilityState === 'visible' && audio.getStatus() === 'needs-gesture') void audio.arm();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Cleanup audio and pending pack timers on unmount
  useEffect(() => {
    const audio = audioRef.current;
    const timers = packTimersRef.current;
    return () => {
      for (const tid of timers.values()) {
        window.clearInterval(tid);
      }
      timers.clear();
      audio?.dispose();
    };
  }, []);

  const loadOrders = useCallback(
    async (isInitial = false) => {
      if (session.status !== 'authenticated') return;
      if (isInitial) setLoading(true);
      try {
        const res = await apiClient.get<PaginatedResponse<KitchenOrder>>(
          `/orders?status=${encodeURIComponent(KDS_QUERY_STATUSES)}&limit=100`,
          { staffAuth: true },
        );
        setOrders(res.data);
        setErrorBox(null);

        // Chime when genuinely new KOT_SENT orders arrive after first load
        const currentSentIds = new Set(
          res.data.filter((o) => o.status === 'KOT_SENT').map((o) => o.id),
        );
        if (prevSentIdsRef.current !== null) {
          for (const id of currentSentIds) {
            if (!prevSentIdsRef.current.has(id)) {
              audioRef.current?.playNewOrderChime();
              break;
            }
          }
        }
        prevSentIdsRef.current = currentSentIds;
      } catch (err) {
        setErrorBox(extractKdsError(err, locale));
      } finally {
        if (isInitial) setLoading(false);
      }
    },
    [session.status, locale],
  );

  useEffect(() => {
    if (session.status === 'authenticated') {
      void loadOrders(true);
    }
  }, [session.status, loadOrders]);

  // #83 SSE kot stream
  useEffect(() => {
    if (session.status !== 'authenticated') return;
    const client = createSseClient('kot');

    const unsubState = client.onStateChange((snap) => setSseState(snap.state));
    const unsubOrder = client.subscribe('ORDER_EVENT', () => {
      void loadOrders(false);
    });
    const unsubMenu = client.subscribe('MENU_UPDATED', () => {
      setMenuRevision((r) => r + 1);
    });
    const unsubResync = client.subscribe('FULL_RESYNC', () => {
      void loadOrders(false);
    });

    return () => {
      unsubState();
      unsubOrder();
      unsubMenu();
      unsubResync();
      client.close();
    };
  }, [session.status, loadOrders]);

  const unackedCancels = useMemo(
    () =>
      orders.filter(
        (o) => o.status === 'CANCELLED_BY_COUNTER' && o.kds_cancel_acked_at === null,
      ),
    [orders],
  );

  // Cancel any 5s pack buffer immediately if order stops being KOT_PREPARING (e.g. Counter cancelled)
  useEffect(() => {
    const orderById = new Map(orders.map((o) => [o.id, o]));
    for (const id of Object.keys(pendingPacks)) {
      const latest = orderById.get(id);
      if (!latest || latest.status !== 'KOT_PREPARING') {
        const tid = packTimersRef.current.get(id);
        if (tid !== undefined) {
          window.clearInterval(tid);
          packTimersRef.current.delete(id);
        }
        setPendingPacks((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    }
  }, [orders, pendingPacks]);

  // Urgent repeating siren whenever any unacked cancel exists
  useEffect(() => {
    if (unackedCancels.length === 0 || !audioArmed) return;
    audioRef.current?.playCancelSiren();
    const timer = window.setInterval(() => {
      audioRef.current?.playCancelSiren();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [unackedCancels.length, audioArmed]);

  const handleToggleAudio = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.isArmed()) {
      audio.disarm();
      setAudioArmed(false);
      return;
    }
    const ok = await audio.arm();
    setAudioArmed(ok);
  };

  const getScopedMapRef = (
    map: Map<string, ScopedKeyRef | null>,
    keyId: string,
  ): { current: ScopedKeyRef | null } => ({
    get current() {
      return map.get(keyId) ?? null;
    },
    set current(val: ScopedKeyRef | null) {
      map.set(keyId, val);
    },
  });

  const runTransition = useCallback(
    async (
      order: KitchenOrder,
      event:
        | 'KOT_ACCEPT'
        | 'START_COOKING'
        | 'MARK_PACKED'
        | 'FLAG_KITCHEN_EMERGENCY'
        | 'KOT_REQUEST_REJECT',
      reason?: string,
    ): Promise<boolean> => {
      if (actionLockSetRef.current.has(order.id)) return false;
      actionLockSetRef.current.add(order.id);
      setBusyOrderId(order.id);
      setErrorBox(null);

      const keyRef = getScopedMapRef(transitionKeyRefs.current, order.id);
      const idempotencyKey = getOrCreateScopedKey(
        keyRef,
        `${order.id}:${order.version}:${event}:${reason ?? ''}`,
      );

      const payload: TransitionBody = {
        event,
        expected_version: order.version,
        ...(reason ? { reason } : {}),
      };

      try {
        await apiClient.post(
          `/orders/${encodeURIComponent(order.id)}/transition`,
          payload,
          { idempotent: true, idempotencyKey, staffAuth: true },
        );
        keyRef.current = null;
        await loadOrders(false);
        return true;
      } catch (err) {
        if (!isTransientKdsError(err)) {
          keyRef.current = null;
        }
        if (err instanceof ApiClientError && err.code === 'VERSION_CONFLICT') {
          await loadOrders(false);
        }
        const parsed = extractKdsError(err, locale);
        setErrorBox(parsed);
        return false;
      } finally {
        actionLockSetRef.current.delete(order.id);
        setBusyOrderId(null);
      }
    },
    [locale, loadOrders],
  );

  const cancelPackTimer = useCallback((orderId: string) => {
    const tid = packTimersRef.current.get(orderId);
    if (tid !== undefined) {
      window.clearInterval(tid);
      packTimersRef.current.delete(orderId);
    }
    setPendingPacks((prev) => {
      if (!(orderId in prev)) return prev;
      const copyMap = { ...prev };
      delete copyMap[orderId];
      return copyMap;
    });
  }, []);

  const commitPackNow = useCallback(
    async (order: KitchenOrder) => {
      cancelPackTimer(order.id);
      await runTransition(order, 'MARK_PACKED');
    },
    [cancelPackTimer, runTransition],
  );

  const startPackCountdown = useCallback(
    (order: KitchenOrder) => {
      if (packTimersRef.current.has(order.id) || actionLockSetRef.current.has(order.id)) return;
      setPendingPacks((prev) => ({
        ...prev,
        [order.id]: { order, remainingSec: 5 },
      }));

      let secondsLeft = 5;
      const tid = window.setInterval(() => {
        secondsLeft -= 1;
        if (secondsLeft <= 0) {
          void commitPackNow(order);
          return;
        }
        setPendingPacks((prev) => {
          const cur = prev[order.id];
          if (!cur) return prev;
          return {
            ...prev,
            [order.id]: { ...cur, remainingSec: secondsLeft },
          };
        });
      }, 1000);

      packTimersRef.current.set(order.id, tid);
    },
    [commitPackNow],
  );

  const handleAckCancel = async (order: KitchenOrder) => {
    if (actionLockSetRef.current.has(order.id)) return;
    actionLockSetRef.current.add(order.id);
    setAckBusyId(order.id);
    setAckError(null);

    const keyRef = getScopedMapRef(ackKeyRefs.current, order.id);
    const idempotencyKey = getOrCreateScopedKey(keyRef, `${order.id}:${order.version}:ack`);

    try {
      await apiClient.post(
        `/orders/${encodeURIComponent(order.id)}/ack-cancel`,
        {},
        { idempotent: true, idempotencyKey, staffAuth: true },
      );
      keyRef.current = null;
      await loadOrders(false);
    } catch (err) {
      // Fallback only if backend route validates expected_version on #29
      if (err instanceof ApiClientError && err.code === 'VALIDATION_ERROR') {
        try {
          await apiClient.post(
            `/orders/${encodeURIComponent(order.id)}/ack-cancel`,
            { expected_version: order.version },
            { idempotent: true, idempotencyKey: crypto.randomUUID(), staffAuth: true },
          );
          keyRef.current = null;
          await loadOrders(false);
          return;
        } catch (fallbackErr) {
          setAckError(extractKdsError(fallbackErr, locale).message);
          return;
        }
      }
      if (!isTransientKdsError(err)) {
        keyRef.current = null;
      }
      setAckError(extractKdsError(err, locale).message);
    } finally {
      actionLockSetRef.current.delete(order.id);
      setAckBusyId(null);
    }
  };

  const handleModalSubmit = async (
    order: KitchenOrder,
    mode: 'reject' | 'emergency',
    reason: string,
  ) => {
    const event = mode === 'reject' ? 'KOT_REQUEST_REJECT' : 'FLAG_KITCHEN_EMERGENCY';
    const ok = await runTransition(order, event, reason);
    if (ok) {
      setActionModal(null);
    } else {
      setActionModal((prev) =>
        prev ? { ...prev, errorMsg: 'Transition failed — review order status and retry.' } : null,
      );
    }
  };

  const visibleOrders = useMemo(() => {
    return orders.filter((o) => {
      if (o.status === 'CANCELLED_BY_COUNTER') return false;
      if (o.status === 'KOT_PACKED' && !showPacked) return false;
      return true;
    });
  }, [orders, showPacked]);

  const packedCount = useMemo(
    () => orders.filter((o) => o.status === 'KOT_PACKED').length,
    [orders],
  );

  const pendingPackList = useMemo(() => Object.values(pendingPacks), [pendingPacks]);

  if (session.status === 'loading') {
    return (
      <div className="min-h-screen w-full bg-warm-ivory p-5">
        <div className="mx-auto max-w-[1366px] grid grid-cols-1 gap-5 md:grid-cols-3">
          <SkeletonCard lines={4} />
          <SkeletonCard lines={4} />
          <SkeletonCard lines={4} />
        </div>
      </div>
    );
  }

  if (session.status === 'forbidden') {
    return (
      <div className="min-h-screen w-full bg-warm-ivory p-8 text-dark-espresso">
        <div className="mx-auto max-w-lg rounded-[12px] border-2 border-non-veg-red bg-crisp-white p-6 space-y-4">
          <h1 className="m-0 font-brand text-2xl font-bold text-non-veg-red">
            Kitchen KDS Restricted
          </h1>
          <p className="m-0 text-base text-muted-ink">
            Only paired Kitchen (KOT) terminals or ADMIN accounts may access `/kot`.
          </p>
          <button
            type="button"
            onClick={() => void session.logout()}
            className="min-h-[64px] w-full rounded-[10px] bg-burnt-brown px-5 text-lg font-extrabold text-royal-ivory"
          >
            Sign Out & Re-Pair Terminal
          </button>
        </div>
      </div>
    );
  }

  if (session.status === 'error' || !session.user) {
    return (
      <div className="min-h-screen w-full bg-warm-ivory p-6">
        <div className="mx-auto max-w-xl">
          <ErrorBanner
            message={session.error ?? 'Unable to verify KDS terminal session'}
            onRetry={() => void session.refresh()}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full bg-warm-ivory text-dark-espresso flex flex-col">
      {audioStatus === 'needs-gesture' ? (
        // RT-12: the browser suspended audio; a missed cancel siren means food cooked for a cancelled order.
        <button
          type="button"
          onClick={() => void handleToggleAudio()}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-dark-espresso/95 p-8 text-center text-royal-ivory"
        >
          <span className="text-4xl font-extrabold tracking-wide">{copy.tapScreenToArm}</span>
          <span className="text-xl font-semibold text-champagne-gold">{copy.tapScreenToArmHint}</span>
        </button>
      ) : null}
      {/* 1. Compact Dark Espresso ST-A18 72px Header */}
      <header className="min-h-[72px] w-full border-b border-antique-gold bg-dark-espresso px-5 py-2 text-royal-ivory">
        <div className="mx-auto flex max-w-[1366px] flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-brand text-[22px] font-bold tracking-wide text-champagne-gold uppercase">
              {t('brandName')}
            </span>
            <span className="text-sm font-extrabold uppercase tracking-wider text-royal-ivory">
              {copy.kdsTitle}
            </span>
            <span className="rounded-full bg-champagne-gold px-3 py-1 text-xs font-extrabold text-dark-espresso">
              {copy.phase2Badge}
            </span>
            <span className="border-l border-antique-gold/30 pl-3 font-mono text-base font-bold text-royal-ivory tabular-nums">
              {formatIstClock(nowMs)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <LanguageToggle className="min-h-[56px]" />

            <button
              type="button"
              onClick={() => setOosOpen(true)}
              className="inline-flex min-h-[64px] items-center gap-2 rounded-[10px] border border-antique-gold bg-royal-ivory px-4 text-base font-extrabold text-dark-espresso hover:bg-champagne-gold"
            >
              <span>{copy.itemAvailabilityBtn}</span>
            </button>

            <span
              role="status"
              className={`inline-flex min-h-[64px] items-center gap-2 rounded-full px-4 text-xs font-extrabold tracking-wider text-crisp-white ${
                sseState === 'connected'
                  ? 'bg-veg-green'
                  : sseState === 'offline'
                    ? 'bg-non-veg-red'
                    : 'bg-cod-orange'
              }`}
            >
              <span className="h-2.5 w-2.5 rounded-full bg-crisp-white" aria-hidden="true" />
              <span>
                {sseState === 'connected' ? 'SSE LIVE' : sseState.toUpperCase()}
              </span>
            </span>

            <button
              type="button"
              onClick={() => void session.logout()}
              className="inline-flex min-h-[64px] items-center justify-center rounded-[10px] border border-antique-gold/70 bg-burnt-brown px-4 text-base font-extrabold text-royal-ivory hover:bg-burnt-brown-hover"
            >
              {copy.logoutBtn}
            </button>
          </div>
        </div>
      </header>

      {/* 2. Audio-Arm Top Banner (K-02) */}
      <button
        type="button"
        onClick={() => void handleToggleAudio()}
        className={`flex min-h-[64px] w-full items-center justify-center gap-3 border-y-2 px-5 py-2 text-center text-lg font-extrabold tracking-wide transition-colors ${
          audioArmed
            ? 'border-veg-green bg-prepaid-soft text-prepaid-green'
            : 'border-non-veg-red bg-champagne-gold text-dark-espresso'
        }`}
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={audioArmed ? 'text-veg-green shrink-0' : 'text-non-veg-red shrink-0'}
          aria-hidden="true"
        >
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
          <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
        </svg>
        <span>{audioArmed ? copy.audioArmedActive : copy.armAudioPrompt}</span>
      </button>

      {!isOnline ? <OfflineBanner /> : null}
      {isOnline ? <SseStatusBanner state={sseState} onRefresh={() => void loadOrders(false)} /> : null}

      {/* 3. Main 3-Column Kitchen Ticket Grid */}
      <main
        className={`mx-auto w-full max-w-[1366px] flex-1 p-5 space-y-5 ${
          pendingPackList.length > 0 ? 'pb-32' : ''
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setShowPacked(false)}
              className={`min-h-[64px] rounded-[10px] border-2 px-5 text-base font-extrabold tabular-nums ${
                !showPacked
                  ? 'border-dark-espresso bg-dark-espresso text-champagne-gold'
                  : 'border-antique-gold/50 bg-crisp-white text-dark-espresso'
              }`}
            >
              {copy.activeTab} (
              {
                orders.filter(
                  (o) => o.status !== 'CANCELLED_BY_COUNTER' && o.status !== 'KOT_PACKED',
                ).length
              }
              )
            </button>
            <button
              type="button"
              onClick={() => setShowPacked(true)}
              className={`min-h-[64px] rounded-[10px] border-2 px-5 text-base font-extrabold tabular-nums ${
                showPacked
                  ? 'border-dark-espresso bg-dark-espresso text-champagne-gold'
                  : 'border-antique-gold/50 bg-crisp-white text-dark-espresso'
              }`}
            >
              {copy.allPackedTab} ({packedCount})
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadOrders(false)}
            className="min-h-[64px] rounded-[10px] border-2 border-burnt-brown bg-crisp-white px-5 text-base font-extrabold text-burnt-brown hover:bg-soft-cream"
          >
            {t('refresh')}
          </button>
        </div>

        {errorBox ? (
          <ErrorBanner
            code={errorBox.code}
            message={errorBox.message}
            onRetry={() => void loadOrders(false)}
          />
        ) : null}

        {loading && orders.length === 0 ? (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
            <SkeletonCard lines={4} />
            <SkeletonCard lines={4} />
            <SkeletonCard lines={4} />
          </div>
        ) : visibleOrders.length === 0 ? (
          <EmptyState title={copy.emptyTitle} description={copy.emptyBody} />
        ) : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3 items-stretch">
            {visibleOrders.map((order) => (
              <KdsTicketCard
                key={order.id}
                order={order}
                nowMs={nowMs}
                busy={busyOrderId === order.id}
                packCountdownSec={pendingPacks[order.id]?.remainingSec ?? null}
                onAccept={(target) => void runTransition(target, 'KOT_ACCEPT')}
                onStartCooking={(target) => void runTransition(target, 'START_COOKING')}
                onRequestReject={(target) =>
                  setActionModal({ order: target, mode: 'reject', errorMsg: null })
                }
                onStartPackCountdown={startPackCountdown}
                onUndoPack={cancelPackTimer}
                onConfirmPackNow={(target) => void commitPackNow(target)}
                onFlagEmergency={(target) =>
                  setActionModal({ order: target, mode: 'emergency', errorMsg: null })
                }
              />
            ))}
          </div>
        )}
      </main>

      {/* Global 5-Second UNDO / CONFIRM NOW Safety Toast Bar */}
      {pendingPackList.length > 0 ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-x-0 bottom-4 z-30 px-5"
        >
          <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-4 rounded-[12px] border-2 border-veg-green bg-dark-espresso p-4 text-royal-ivory shadow-[var(--shadow-warm)]">
            <div className="min-w-0">
              <p className="m-0 font-mono text-lg font-extrabold text-champagne-gold tabular-nums">
                {pendingPackList[0]!.order.display_code} ·{' '}
                {copy.packingIn(pendingPackList[0]!.remainingSec)}
              </p>
              {pendingPackList.length > 1 ? (
                <p className="m-0 text-xs text-royal-ivory/80 tabular-nums">
                  +{pendingPackList.length - 1} more order(s) packing
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => cancelPackTimer(pendingPackList[0]!.order.id)}
                className="min-h-[64px] rounded-[10px] border-2 border-champagne-gold bg-dark-espresso px-6 text-lg font-extrabold text-champagne-gold hover:bg-burnt-brown"
              >
                {copy.undoBtn}
              </button>
              <button
                type="button"
                onClick={() => void commitPackNow(pendingPackList[0]!.order)}
                className="min-h-[64px] rounded-[10px] bg-veg-green px-6 text-lg font-extrabold text-crisp-white hover:bg-prepaid-green"
              >
                {copy.confirmNowBtn}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Bilingual Unacknowledged Cancel Alert Overlay (K-02) */}
      <KdsCancelOverlay
        cancelledOrders={unackedCancels}
        busyId={ackBusyId}
        errorMsg={ackError}
        onAckCancel={(order) => void handleAckCancel(order)}
      />

      {/* Reject Reason / Emergency Modal */}
      {actionModal ? (
        <KdsActionModal
          order={actionModal.order}
          mode={actionModal.mode}
          busy={busyOrderId === actionModal.order.id}
          errorMsg={actionModal.errorMsg}
          onClose={() => setActionModal(null)}
          onSubmit={(order, mode, reason) => void handleModalSubmit(order, mode, reason)}
        />
      ) : null}

      {/* Kitchen Quick OOS Drawer */}
      <KitchenOosDrawer
        open={oosOpen}
        menuRevision={menuRevision}
        onClose={() => setOosOpen(false)}
      />
    </div>
  );
}
