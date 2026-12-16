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
import { watchStaffNotices } from '../../components/staff/staffNotices';

interface AdminContextValue {
  staff: StaffProfile;
  logout: () => Promise<void>;
  sseState: SseConnectionState;
  reconnectSse: () => void;
  storeAvailability: StoreAvailabilityResponse | null;
  refreshStoreAvailability: () => Promise<void>;
  waBillingBlocked: boolean;
  printersHealth: { COUNTER_BILL: PrinterStatus; KITCHEN_KOT: PrinterStatus };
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
  const [liveEventSeq, setLiveEventSeq] = useState(0);
  const [lastOrderSignal, setLastOrderSignal] = useState(0);
  const sseRef = useRef<ReturnType<typeof createSseClient> | null>(null);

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

    const unsubNotices = watchStaffNotices(client, 'admin');
    const bumps = (['PAYMENT_ALERT', 'STAFF_ALERT', 'RIDER_DEACTIVATED_WITH_BAGS'] as const).map((type) =>
      client.subscribe(type, () => setLiveEventSeq((n) => n + 1)),
    );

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
      unsubNotices();
      bumps.forEach((stop) => stop());
      unsubWaBilling();
      unsubPrinter();
      unsubOrderEvent();
      unsubStoreUpdated();
      unsubResync();
      client.close();
      sseRef.current = null;
    };
  }, [refreshStoreAvailability]);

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
