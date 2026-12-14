import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSseClient, type SseConnectionState } from '../api/sse';

class MockEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: MockEventSource[] = [];

  readonly url: string;
  readonly withCredentials: boolean;
  readyState = MockEventSource.CONNECTING;
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  private listeners = new Map<string, Set<(ev: MessageEvent<string>) => void>>();

  constructor(url: string, init?: EventSourceInit) {
    this.url = url;
    this.withCredentials = Boolean(init?.withCredentials);
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener as (ev: MessageEvent<string>) => void);
  }

  close(): void {
    this.readyState = MockEventSource.CLOSED;
  }

  triggerOpen(): void {
    this.readyState = MockEventSource.OPEN;
    this.onopen?.(new Event('open'));
  }

  triggerError(): void {
    this.readyState = MockEventSource.CONNECTING;
    this.onerror?.(new Event('error'));
  }

  emitEvent(type: string, data: unknown, lastEventId = ''): void {
    const handlers = this.listeners.get(type);
    if (!handlers) return;
    const ev = {
      type,
      data: JSON.stringify(data),
      lastEventId,
    } as MessageEvent<string>;
    for (const fn of handlers) {
      fn(ev);
    }
  }
}

describe('Sector 2 — Live SSE & Flaky 4G Watchdog', () => {
  beforeEach(() => {
    MockEventSource.instances = [];
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', MockEventSource);
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('connects to /api/sse/stream?channel=counter with credentials and dispatches typed payloads for all operational SSE events', () => {
    const client = createSseClient('counter');
    expect(MockEventSource.instances).toHaveLength(1);
    const es = MockEventSource.instances[0]!;
    expect(es.url).toBe('/api/sse/stream?channel=counter');
    expect(es.withCredentials).toBe(true);

    const onOrder = vi.fn();
    const onPrinter = vi.fn();
    const onKotAlert = vi.fn();
    const onPaymentAlert = vi.fn();
    const onStaffAlert = vi.fn();
    const onWaBilling = vi.fn();
    const onResync = vi.fn();

    client.subscribe('ORDER_EVENT', onOrder);
    client.subscribe('PRINTER_HEALTH', onPrinter);
    client.subscribe('KOT_PRINT_ALERT', onKotAlert);
    client.subscribe('PAYMENT_ALERT', onPaymentAlert);
    client.subscribe('STAFF_ALERT', onStaffAlert);
    client.subscribe('WA_BILLING_BLOCKED', onWaBilling);
    client.subscribe('FULL_RESYNC', onResync);

    es.triggerOpen();

    es.emitEvent(
      'ORDER_EVENT',
      {
        event_seq: 'seq-101',
        order_id: 'ord-1',
        display_code: 'NLG-261212-001',
        area_tag: 'Ramagiri',
        aggregate: 'ORDER',
        from_status: 'ORDER_PLACED',
        to_status: 'KOT_SENT',
        version: 2,
        updated_at: '2026-12-12T12:00:00Z',
      },
      '101',
    );
    es.emitEvent('PRINTER_HEALTH', {
      device_name: 'ST-13',
      printers: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'PAPER_OUT' },
      audio_muted: false,
      last_seen_at: '2026-12-12T12:00:05Z',
    });
    es.emitEvent('KOT_PRINT_ALERT', {
      order_id: 'ord-1',
      display_code: 'NLG-261212-001',
      job_id: 'job-9',
      job_type: 'KOT_SLIP',
      printer_role: 'KITCHEN_KOT',
      elapsed_sec: 95,
      severity: 'RED',
    });
    es.emitEvent('PAYMENT_ALERT', {
      reason: 'AMOUNT_MISMATCH',
      gateway_order_id: 'cf-99',
      expected_paise: 45000,
      received_paise: 40000,
      detected_at: '2026-12-12T12:00:10Z',
    });
    es.emitEvent('STAFF_ALERT', {
      kind: 'ORDER_WAITING',
      order_id: 'ord-2',
      display_code: 'NLG-261212-002',
      refund_id: null,
      since: '2026-12-12T11:55:00Z',
    });
    es.emitEvent('WA_BILLING_BLOCKED', {
      blocked: true,
      error_code: '131042',
      detected_at: '2026-12-12T12:00:15Z',
    });
    es.emitEvent('FULL_RESYNC', {
      reason: 'GAP_EXCEEDS_200',
      latest_seq: 'seq-500',
    });

    expect(onOrder).toHaveBeenCalledWith(expect.objectContaining({ display_code: 'NLG-261212-001' }), expect.objectContaining({ eventId: '101' }));
    expect(onPrinter).toHaveBeenCalledWith(
      expect.objectContaining({ printers: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'PAPER_OUT' } }),
      expect.any(Object),
    );
    expect(onKotAlert).toHaveBeenCalledWith(expect.objectContaining({ elapsed_sec: 95 }), expect.any(Object));
    expect(onPaymentAlert).toHaveBeenCalledWith(expect.objectContaining({ reason: 'AMOUNT_MISMATCH' }), expect.any(Object));
    expect(onStaffAlert).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ORDER_WAITING' }), expect.any(Object));
    expect(onWaBilling).toHaveBeenCalledWith(expect.objectContaining({ blocked: true, error_code: '131042' }), expect.any(Object));
    expect(onResync).toHaveBeenCalledWith(expect.objectContaining({ reason: 'GAP_EXCEEDS_200' }), expect.any(Object));

    client.close();
    expect(es.readyState).toBe(MockEventSource.CLOSED);
  });

  it('stays connected over 60s+ quiet intervals, escalates reconnecting -> stale (>10s) -> offline (>25s) on error, recovers on open, and drops immediately on window offline', () => {
    const client = createSseClient('counter');
    const es = MockEventSource.instances[0]!;
    const history: SseConnectionState[] = [];
    client.onStateChange((snap) => history.push(snap.state));

    es.triggerOpen();
    expect(client.getSnapshot().state).toBe('connected');

    // Quiet connected period (65s) with only SSE `: heartbeat` comments must NEVER false-alarm
    vi.advanceTimersByTime(65_000);
    expect(client.getSnapshot().state).toBe('connected');

    // Connection drops
    es.triggerError();
    expect(client.getSnapshot().state).toBe('reconnecting');

    vi.advanceTimersByTime(11_000);
    expect(client.getSnapshot().state).toBe('stale');

    vi.advanceTimersByTime(15_000);
    expect(client.getSnapshot().state).toBe('offline');

    // Open recovers back to connected
    es.triggerOpen();
    expect(client.getSnapshot().state).toBe('connected');

    // Immediate offline transition on browser offline event
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
    window.dispatchEvent(new Event('offline'));
    expect(client.getSnapshot().state).toBe('offline');

    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
    window.dispatchEvent(new Event('online'));
    expect(client.getSnapshot().state).toBe('connected');

    expect(history).toEqual([
      'reconnecting',
      'connected',
      'reconnecting',
      'stale',
      'offline',
      'connected',
      'offline',
      'connected',
    ]);

    client.close();
  });
});
