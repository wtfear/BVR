import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { apiClient } from '../../api/client';
import { watchPrinters } from '../../api/printers';
import { createSseClient, type SseConnectionState } from '../../api/sse';
import type {
  PrinterStatus,
  StaffProfile,
  StoreAvailabilityResponse,
} from '../../api/types';
import { formatIstTime } from './adminUtils';

export interface AdminAlertItem {
  id: string;
  kind: 'PAYMENT_ALERT' | 'STAFF_ALERT' | 'KOT_PRINT_ALERT';
  title: string;
  detail: string;
  severity: 'HIGH' | 'WARN' | 'INFO';
  timeIst: string;
}

interface AdminContextValue {
  staff: StaffProfile;
  logout: () => Promise<void>;
  sseState: SseConnectionState;
  reconnectSse: () => void;
  storeAvailability: StoreAvailabilityResponse | null;
  refreshStoreAvailability: () => Promise<void>;
  waBillingBlocked: boolean;
  printersHealth: { COUNTER_BILL: PrinterStatus; KITCHEN_KOT: PrinterStatus };
  alerts: AdminAlertItem[];
  dismissAlert: (id: string) => void;
  liveEventSeq: number;
  lastOrderSignal: number;
}

const AdminContext = createContext<AdminContextValue | null>(null);

export function AdminProvider({
  staff,
  logout,
  children,
}: {
  staff: StaffProfile;
  logout: () => Promise<void>;
  children: ReactNode;
}) {
  const [sseState, setSseState] = useState<SseConnectionState>('reconnecting');
  const [storeAvailability, setStoreAvailability] =
    useState<StoreAvailabilityResponse | null>(null);
  const [waBillingBlocked, setWaBillingBlocked] = useState(false);
  const [printersHealth, setPrintersHealth] = useState<{
    COUNTER_BILL: PrinterStatus;
    KITCHEN_KOT: PrinterStatus;
  }>({ COUNTER_BILL: 'OFFLINE', KITCHEN_KOT: 'OFFLINE' });
  const [alerts, setAlerts] = useState<AdminAlertItem[]>([]);
  const [liveEventSeq, setLiveEventSeq] = useState(0);
  const [lastOrderSignal, setLastOrderSignal] = useState(0);
  const sseRef = useRef<ReturnType<typeof createSseClient> | null>(null);

  const pushAlert = useCallback((item: Omit<AdminAlertItem, 'timeIst'>) => {
    const entry: AdminAlertItem = {
      ...item,
      timeIst: formatIstTime(new Date().toISOString()),
    };
    setAlerts((prev) => [entry, ...prev.filter((a) => a.id !== item.id)].slice(0, 6));
  }, []);

  const dismissAlert = useCallback((id: string) => {
    setAlerts((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const refreshStoreAvailability = useCallback(async () => {
    try {
      const avail = await apiClient.get<StoreAvailabilityResponse>('/store/availability', {
        staffAuth: false,
      });
      setStoreAvailability(avail);
    } catch {
      // Ignore transient load error in header strip; dashboard fetches explicitly too
    }
  }, []);

  useEffect(() => {
    void refreshStoreAvailability();
  }, [refreshStoreAvailability]);

  useEffect(() => {
    const client = createSseClient('admin');
    sseRef.current = client;

    const unsubState = client.onStateChange((snap) => {
      setSseState(snap.state);
    });

    const unsubPaymentAlert = client.subscribe('PAYMENT_ALERT', (payload) => {
      setLiveEventSeq((n) => n + 1);
      pushAlert({
        id: `pay-${payload.gateway_order_id}-${payload.reason}`,
        kind: 'PAYMENT_ALERT',
        title: `Payment Alert (${payload.reason})`,
        detail: `Gateway order ${payload.gateway_order_id}: expected ${payload.expected_paise}p, got ${payload.received_paise ?? 'null'}p`,
        severity: 'HIGH',
      });
    });

    const unsubStaffAlert = client.subscribe('STAFF_ALERT', (payload) => {
      setLiveEventSeq((n) => n + 1);
      pushAlert({
        id: `staff-${payload.kind}-${payload.order_id ?? payload.refund_id ?? 'x'}`,
        kind: 'STAFF_ALERT',
        title: payload.kind,
        detail: payload.display_code
          ? `Order ${payload.display_code} flagged (${payload.kind}) since ${payload.since}`
          : `${payload.kind} flagged since ${payload.since}`,
        severity:
          payload.kind === 'REFUND_FAILED' || payload.kind === 'OTP_DELIVERY_FAILED'
            ? 'HIGH'
            : 'WARN',
      });
    });

    const unsubRiderDeactivated = client.subscribe('RIDER_DEACTIVATED_WITH_BAGS', (payload) => {
      setLiveEventSeq((n) => n + 1);
      pushAlert({
        id: `rider-deact-${payload.rider_id}`,
        kind: 'STAFF_ALERT',
        title: 'Rider Deactivated With Active Bags',
        detail: `${payload.rider_name} deactivated with ${payload.active_order_ids.length} active bag(s).`,
        severity: 'HIGH',
      });
    });

    const unsubWaBilling = client.subscribe('WA_BILLING_BLOCKED', (payload) => {
      setWaBillingBlocked(payload.blocked);
      setLiveEventSeq((n) => n + 1);
    });

    const unsubPrinter = watchPrinters(client, (payload) => {
      setPrintersHealth({
        COUNTER_BILL: payload.printers.COUNTER_BILL,
        KITCHEN_KOT: payload.printers.KITCHEN_KOT,
      });
    }, () => setPrintersHealth((prev) => ({ ...prev, COUNTER_BILL: 'OFFLINE', KITCHEN_KOT: 'OFFLINE' })));

    const unsubKotAlert = client.subscribe('KOT_PRINT_ALERT', (payload) => {
      pushAlert({
        id: `kot-${payload.order_id}`,
        kind: 'KOT_PRINT_ALERT',
        title: 'KOT Print Alert (>90s)',
        detail: `Order ${payload.display_code} delayed ${payload.elapsed_sec}s without KOT acknowledgement.`,
        severity: 'WARN',
      });
    });

    const bumpOrders = () => {
      setLastOrderSignal((n) => n + 1);
      setLiveEventSeq((n) => n + 1);
    };
    const unsubOrderEvent = client.subscribe('ORDER_EVENT', bumpOrders);
    const unsubStoreUpdated = client.subscribe('STORE_STATUS_UPDATED', () => {
      void refreshStoreAvailability();
    });
    const unsubResync = client.subscribe('FULL_RESYNC', () => {
      bumpOrders();
      void refreshStoreAvailability();
    });

    return () => {
      unsubState();
      unsubPaymentAlert();
      unsubStaffAlert();
      unsubRiderDeactivated();
      unsubWaBilling();
      unsubPrinter();
      unsubKotAlert();
      unsubOrderEvent();
      unsubStoreUpdated();
      unsubResync();
      client.close();
      sseRef.current = null;
    };
  }, [pushAlert, refreshStoreAvailability]);

  const reconnectSse = useCallback(() => {
    sseRef.current?.reconnect();
  }, []);

  return (
    <AdminContext.Provider
      value={{
        staff,
        logout,
        sseState,
        reconnectSse,
        storeAvailability,
        refreshStoreAvailability,
        waBillingBlocked,
        printersHealth,
        alerts,
        dismissAlert,
        liveEventSeq,
        lastOrderSignal,
      }}
    >
      {children}
    </AdminContext.Provider>
  );
}

export function useAdmin(): AdminContextValue {
  const ctx = useContext(AdminContext);
  if (!ctx) {
    throw new Error('useAdmin must be used inside AdminProvider');
  }
  return ctx;
}
