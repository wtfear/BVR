import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { apiClient } from '../../api/client';
import { watchPrinters } from '../../api/printers';
import { createSseClient, type BvrSseClient, type SseConnectionState } from '../../api/sse';
import type {
  PrinterStatus,
  SsePayload,
  StaffProfile,
  StoreAvailabilityResponse,
} from '../../api/types';

export interface CounterOperationalBanner {
  id: string;
  severity: 'RED' | 'AMBER';
  title: string;
  detail: string;
  orderId?: string;
}

interface CounterContextValue {
  staff: StaffProfile;
  logout: () => Promise<void>;
  sseState: SseConnectionState;
  reconnectSse: () => void;
  storeStatus: StoreAvailabilityResponse | null;
  printersHealth: {
    COUNTER_BILL: PrinterStatus;
    KITCHEN_KOT: PrinterStatus;
    deviceName: string | null;
    audioMuted: boolean;
    lastSeenAt: string | null;
  };
  kotPrintAlerts: Array<SsePayload<'KOT_PRINT_ALERT'>>;
  waBillingBlocked: boolean;
  operationalBanners: CounterOperationalBanner[];
  orderRevision: number;
  riderRevision: number;
  menuRevision: number;
  quickOosOpen: boolean;
  setQuickOosOpen: (open: boolean) => void;
  dismissKotAlert: (orderId: string) => void;
  dismissOperationalBanner: (id: string) => void;
  triggerBoardRefresh: () => void;
}

const CounterContext = createContext<CounterContextValue | null>(null);

export function CounterProvider({
  staff,
  logout,
  children,
}: {
  staff: StaffProfile;
  logout: () => Promise<void>;
  children: ReactNode;
}) {
  const sseRef = useRef<BvrSseClient | null>(null);
  const [sseState, setSseState] = useState<SseConnectionState>('reconnecting');
  const [storeStatus, setStoreStatus] = useState<StoreAvailabilityResponse | null>(null);
  const [printersHealth, setPrintersHealth] = useState<CounterContextValue['printersHealth']>({
    COUNTER_BILL: 'OFFLINE',
    KITCHEN_KOT: 'OFFLINE',
    deviceName: null,
    audioMuted: false,
    lastSeenAt: null,
  });
  const [kotPrintAlerts, setKotPrintAlerts] = useState<Array<SsePayload<'KOT_PRINT_ALERT'>>>([]);
  const [waBillingBlocked, setWaBillingBlocked] = useState(false);
  const [operationalBanners, setOperationalBanners] = useState<CounterOperationalBanner[]>([]);

  const [orderRevision, setOrderRevision] = useState(0);
  const [riderRevision, setRiderRevision] = useState(0);
  const [menuRevision, setMenuRevision] = useState(0);
  const [quickOosOpen, setQuickOosOpen] = useState(false);

  const loadStoreAvailability = useCallback(() => {
    void apiClient
      .get<StoreAvailabilityResponse>('/store/availability', { staffAuth: false })
      .then(setStoreStatus)
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadStoreAvailability();
  }, [loadStoreAvailability]);

  useEffect(() => {
    const client = createSseClient('counter');
    sseRef.current = client;

    const unsubState = client.onStateChange((snap) => {
      setSseState(snap.state);
    });

    const unsubOrder = client.subscribe('ORDER_EVENT', (ev) => {
      setOrderRevision((r) => r + 1);
      if (ev.to_status === 'KOT_PREPARING' || ev.to_status === 'CANCELLED_BY_COUNTER') {
        setKotPrintAlerts((prev) => prev.filter((a) => a.order_id !== ev.order_id));
      }
    });

    const unsubMenu = client.subscribe('MENU_UPDATED', () => {
      setMenuRevision((r) => r + 1);
    });

    const unsubStore = client.subscribe('STORE_STATUS_UPDATED', (ev) => {
      setStoreStatus({
        state: ev.state as StoreAvailabilityResponse['state'],
        checkout_allowed: ev.checkout_allowed,
        next_open_ist: ev.next_open_ist,
        active_override: ev.active_override,
      });
    });

    const unsubRider = client.subscribe('RIDER_DUTY_UPDATED', () => {
      setRiderRevision((r) => r + 1);
    });

    const unsubDeactivated = client.subscribe('RIDER_DEACTIVATED_WITH_BAGS', (ev) => {
      setRiderRevision((r) => r + 1);
      setOrderRevision((r) => r + 1);
      setOperationalBanners((prev) => [
        {
          id: `deact-${ev.rider_id}-${Date.now()}`,
          severity: 'RED',
          title: `Rider Deactivated With Active Bags: ${ev.rider_name}`,
          detail: `${ev.active_order_ids.length} bag(s) affected${
            ev.requires_admin_dispute ? ' — Admin dispute required' : ''
          }.`,
        },
        ...prev.slice(0, 4),
      ]);
    });

    const unsubWa = client.subscribe('WA_BILLING_BLOCKED', (ev) => {
      setWaBillingBlocked(ev.blocked);
    });

    const unsubPrinters = watchPrinters(client, (ev) => {
      setPrintersHealth({
        COUNTER_BILL: ev.printers.COUNTER_BILL,
        KITCHEN_KOT: ev.printers.KITCHEN_KOT,
        deviceName: ev.device_name,
        audioMuted: ev.audio_muted,
        lastSeenAt: ev.last_seen_at,
      });
    }, () => setPrintersHealth((prev) => ({ ...prev, COUNTER_BILL: 'OFFLINE', KITCHEN_KOT: 'OFFLINE' })));

    const unsubKotAlert = client.subscribe('KOT_PRINT_ALERT', (ev) => {
      setKotPrintAlerts((prev) => {
        const filtered = prev.filter((a) => a.order_id !== ev.order_id);
        return [ev, ...filtered];
      });
    });

    const unsubPayAlert = client.subscribe('PAYMENT_ALERT', (ev) => {
      setOperationalBanners((prev) => [
        {
          id: `pay-${ev.gateway_order_id}`,
          severity: 'RED',
          title: `Payment Alert (${ev.reason}): ${ev.gateway_order_id}`,
          detail: `Expected ${ev.expected_paise} paise, received ${ev.received_paise ?? 'non-integer'} paise.`,
        },
        ...prev.filter((b) => b.id !== `pay-${ev.gateway_order_id}`).slice(0, 4),
      ]);
    });

    const unsubStaffAlert = client.subscribe('STAFF_ALERT', (ev) => {
      const id = `staff-${ev.kind}-${ev.order_id ?? ev.refund_id ?? ev.since}`;
      setOperationalBanners((prev) => [
        {
          id,
          severity: 'AMBER',
          title: `Staff Alert: ${ev.kind.replace(/_/g, ' ')}`,
          detail: `${ev.display_code ? `Order ${ev.display_code}` : 'Action required'} since ${ev.since}`,
          orderId: ev.order_id ?? undefined,
        },
        ...prev.filter((b) => b.id !== id).slice(0, 4),
      ]);
    });

    const unsubResync = client.subscribe('FULL_RESYNC', () => {
      setOrderRevision((r) => r + 1);
      setRiderRevision((r) => r + 1);
      setMenuRevision((r) => r + 1);
      loadStoreAvailability();
    });

    return () => {
      unsubState();
      unsubOrder();
      unsubMenu();
      unsubStore();
      unsubRider();
      unsubDeactivated();
      unsubWa();
      unsubPrinters();
      unsubKotAlert();
      unsubPayAlert();
      unsubStaffAlert();
      unsubResync();
      client.close();
      sseRef.current = null;
    };
  }, [loadStoreAvailability]);

  const reconnectSse = useCallback(() => {
    sseRef.current?.reconnect();
    setOrderRevision((r) => r + 1);
    setRiderRevision((r) => r + 1);
  }, []);

  const dismissKotAlert = useCallback((orderId: string) => {
    setKotPrintAlerts((prev) => prev.filter((a) => a.order_id !== orderId));
  }, []);

  const dismissOperationalBanner = useCallback((id: string) => {
    setOperationalBanners((prev) => prev.filter((b) => b.id !== id));
  }, []);

  const triggerBoardRefresh = useCallback(() => {
    setOrderRevision((r) => r + 1);
    setRiderRevision((r) => r + 1);
  }, []);

  const value = useMemo<CounterContextValue>(
    () => ({
      staff,
      logout,
      sseState,
      reconnectSse,
      storeStatus,
      printersHealth,
      kotPrintAlerts,
      waBillingBlocked,
      operationalBanners,
      orderRevision,
      riderRevision,
      menuRevision,
      quickOosOpen,
      setQuickOosOpen,
      dismissKotAlert,
      dismissOperationalBanner,
      triggerBoardRefresh,
    }),
    [
      staff,
      logout,
      sseState,
      reconnectSse,
      storeStatus,
      printersHealth,
      kotPrintAlerts,
      waBillingBlocked,
      operationalBanners,
      orderRevision,
      riderRevision,
      menuRevision,
      quickOosOpen,
      dismissKotAlert,
      dismissOperationalBanner,
      triggerBoardRefresh,
    ],
  );

  return <CounterContext.Provider value={value}>{children}</CounterContext.Provider>;
}

export function useCounter(): CounterContextValue {
  const ctx = useContext(CounterContext);
  if (!ctx) {
    throw new Error('useCounter must be used inside CounterProvider');
  }
  return ctx;
}
