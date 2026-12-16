// Slice 3.4 (BD-90): RT-08 cross-tab refresh (C2:L611), RT-13a SSE resume grace (C2:L598-L603, AT-10 "zero false
// OFFLINE flap"), RT-12 Kitchen audio arm (C2:L632, UX:L174), Telugu copy for every API error code, /dev-media proxy.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ERROR_CATALOG, ERROR_CODES } from '@bvr/contracts/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient, refreshStaffSession } from '../api/client';
import { createSseClient, type SseConnectionState } from '../api/sse';
import * as sseModule from '../api/sse';
import * as staffSessionModule from '../api/staffSession';
import { I18nProvider } from '../i18n/I18nProvider';
import KitchenKdsPortal from '../portals/kds';
import { formatApiError } from '../portals/customer/format';
import viteConfig from '../../vite.config';

const REFRESHED_AT = 'bvr_staff_refreshed_at';

/** A Web Locks stand-in: one holder per name, FIFO (what navigator.locks guarantees across tabs). */
function installSerialLocks() {
  const queues = new Map<string, Promise<unknown>>();
  const request = vi.fn((name: string, cb: () => Promise<unknown>) => {
    const prev = queues.get(name) ?? Promise.resolve();
    const run = prev.then(cb, cb);
    queues.set(name, run.catch(() => undefined));
    return run;
  });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
  return request;
}

function removeLocks() {
  Reflect.deleteProperty(navigator, 'locks');
}

describe('RT-08 cross-tab single-flight staff refresh (C2:L611, BD-90)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    removeLocks();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('takes the shared bvr:staff-refresh lock, posts #22 once, and stamps the time for other tabs', async () => {
    const lock = installSerialLocks();
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const [a, b] = await Promise.all([refreshStaffSession(), refreshStaffSession()]);
    expect([a, b]).toEqual([true, true]);
    expect(lock).toHaveBeenCalledWith('bvr:staff-refresh', expect.any(Function));
    expect(fetchMock).toHaveBeenCalledTimes(1); // one tab, one flight
    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/\/auth\/staff\/refresh$/);
    expect(Number(localStorage.getItem(REFRESHED_AT))).toBeGreaterThan(0);
  });

  it('skips its own call when another tab finished a refresh while this tab waited for the lock', async () => {
    let releaseOtherTab!: () => void;
    const otherTabHolds = new Promise<void>((r) => (releaseOtherTab = r));
    const request = vi.fn(async (_name: string, cb: () => Promise<unknown>) => {
      await otherTabHolds; // the other tab holds the lock and rotates the cookie
      return cb();
    });
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const pending = refreshStaffSession();
    localStorage.setItem(REFRESHED_AT, String(Date.now() + 1)); // other tab's success stamp
    releaseOtherTab();
    expect(await pending).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled(); // no second rotation of the same refresh token
  });

  it('a stamp from before this tab asked does not count: it still refreshes', async () => {
    installSerialLocks();
    localStorage.setItem(REFRESHED_AT, String(Date.now() - 60_000));
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await refreshStaffSession()).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('without Web Locks (old WebView) it still refreshes once per tab; a failed refresh returns false', async () => {
    removeLocks();
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await Promise.all([refreshStaffSession(), refreshStaffSession()])).toEqual([false, false]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(REFRESHED_AT)).toBeNull();
  });

  it('a staff 401 refreshes through the lock and retries the request once', async () => {
    const lock = installSerialLocks();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'x' } }), { status: 401, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(apiClient.get('/admin/settings', { staffAuth: true })).resolves.toEqual({ ok: 1 });
    expect(lock).toHaveBeenCalledTimes(1);
  });
});

class MockEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: MockEventSource[] = [];
  readyState = MockEventSource.CONNECTING;
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  constructor(readonly url: string) {
    MockEventSource.instances.push(this);
  }
  addEventListener(): void {}
  close(): void {
    this.readyState = MockEventSource.CLOSED;
  }
  open(): void {
    this.readyState = MockEventSource.OPEN;
    this.onopen?.(new Event('open'));
  }
  drop(fatal = false): void {
    this.readyState = fatal ? MockEventSource.CLOSED : MockEventSource.CONNECTING;
    this.onerror?.(new Event('error'));
  }
}

function setVisibility(v: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('RT-13a SSE resume grace and RT-08 reconnect (C2:L598-L611, AT-10)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
    localStorage.clear();
  });
  afterEach(() => {
    setVisibility('visible');
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function track(channel: 'delivery' | 'counter' = 'delivery') {
    const client = createSseClient(channel);
    const states: SseConnectionState[] = [];
    client.onStateChange((s) => states.push(s.state));
    return { client, states, es: () => MockEventSource.instances.at(-1)! };
  }

  it('a /delivery tab backgrounded 3 min shows no stale/offline flap when it comes back and reconnects within the grace', () => {
    const { client, states, es } = track();
    es().open();
    setVisibility('hidden');
    es().drop(); // the network is throttled away while hidden
    vi.advanceTimersByTime(180_000);
    setVisibility('visible');
    vi.advanceTimersByTime(3_000);
    es().open();
    vi.advanceTimersByTime(10_000);
    expect(states).not.toContain('stale');
    expect(states).not.toContain('offline');
    expect(states.at(-1)).toBe('connected');
    client.close();
  });

  it('a real outage after resume is still reported: stale after 10 s, offline after 25 s, counted from the resume', () => {
    const { client, states, es } = track();
    es().open();
    setVisibility('hidden');
    es().drop();
    vi.advanceTimersByTime(180_000);
    setVisibility('visible');
    vi.advanceTimersByTime(9_000);
    expect(states.at(-1)).toBe('reconnecting');
    vi.advanceTimersByTime(3_000);
    expect(states.at(-1)).toBe('stale');
    vi.advanceTimersByTime(15_000);
    expect(states.at(-1)).toBe('offline');
    client.close();
  });

  it('a fatal close (EventSource gives up, e.g. a 401 at reconnect) refreshes the session and opens a new stream', async () => {
    installSerialLocks();
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, es } = track('counter');
    es().open();
    const first = es();
    first.drop(true);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(MockEventSource.instances.length).toBe(2);
    expect(es()).not.toBe(first);
    expect(es().url).toContain('channel=counter');
    client.close();
    removeLocks();
  });

  it('close() stops the reconnect loop: no new stream after close', async () => {
    const { client, es } = track();
    es().drop(true);
    client.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(MockEventSource.instances.length).toBe(1);
  });
});

type CtxState = 'suspended' | 'running' | 'closed';
function installAudioContext(initial: CtxState, resumeWorks: boolean) {
  const made: FakeCtx[] = [];
  class FakeCtx {
    state: CtxState = initial;
    onstatechange: (() => void) | null = null;
    currentTime = 0;
    destination = {};
    constructor() {
      made.push(this);
    }
    resume() {
      if (!resumeWorks) return new Promise<void>(() => {}); // Chrome without a gesture: pending forever
      this.state = 'running';
      this.onstatechange?.();
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
    createOscillator() {
      return { type: '', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} };
    }
    createGain() {
      return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {} };
    }
    suspendNow() {
      this.state = 'suspended';
      this.onstatechange?.();
    }
  }
  vi.stubGlobal('AudioContext', FakeCtx);
  return { made, allowResume: () => (resumeWorks = true) };
}

function renderKitchen() {
  vi.spyOn(staffSessionModule, 'useStaffSession').mockReturnValue({
    status: 'authenticated',
    user: { id: 'kot-1', name: 'Kitchen', role: 'KOT', is_on_duty: true, phone_e164: '+910000000000', pin_change_required: false },
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
    logout: vi.fn().mockResolvedValue(undefined),
  });
  vi.spyOn(sseModule, 'createSseClient').mockReturnValue({
    getSnapshot: () => ({ state: 'connected', lastEventAt: 0, lastEventSeq: null, reconnectAttempts: 0 }),
    onStateChange: () => () => {},
    subscribe: () => () => {},
    reconnect: vi.fn(),
    close: vi.fn(),
  } as unknown as sseModule.BvrSseClient);
  vi.spyOn(apiClient, 'get').mockImplementation((path) =>
    Promise.resolve(String(path).startsWith('/orders') ? { data: [], pagination: { has_more: false, next_cursor: null } } : { categories: [], menu_version: 'v1' }),
  );
  return render(
    <I18nProvider>
      <KitchenKdsPortal />
    </I18nProvider>,
  );
}

describe('RT-12 Kitchen audio arm (C2:L632, UX:L174)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('cold boot on the kiosk (autoplay allowed) arms audio with no tap and shows no arm overlay', async () => {
    installAudioContext('suspended', true);
    renderKitchen();
    expect(await screen.findByText(/KITCHEN AUDIO ARMED/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /TAP SCREEN TO ARM KITCHEN AUDIO/i })).toBeNull();
  });

  it('cold boot without autoplay shows the full-screen TAP SCREEN TO ARM overlay; a tap arms it', async () => {
    const audio = installAudioContext('suspended', false);
    renderKitchen();
    const overlay = await screen.findByRole('button', { name: /TAP SCREEN TO ARM KITCHEN AUDIO/i }, { timeout: 3_000 });
    audio.allowResume(); // the tap is the user gesture
    await act(async () => fireEvent.click(overlay));
    expect(await screen.findByText(/KITCHEN AUDIO ARMED/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /TAP SCREEN TO ARM KITCHEN AUDIO/i })).toBeNull();
  });

  it('when the browser suspends audio again (screen off, tab hidden), the overlay comes back', async () => {
    const audio = installAudioContext('suspended', true);
    renderKitchen();
    await screen.findByText(/KITCHEN AUDIO ARMED/i);
    await act(async () => audio.made[0]!.suspendNow());
    expect(await screen.findByRole('button', { name: /TAP SCREEN TO ARM KITCHEN AUDIO/i })).toBeInTheDocument();
  });

  it('muting by choice is not a suspension: no overlay, the banner offers to re-arm', async () => {
    installAudioContext('suspended', true);
    renderKitchen();
    await act(async () => fireEvent.click(await screen.findByText(/KITCHEN AUDIO ARMED/i)));
    expect(await screen.findByText(/TAP TO ARM KITCHEN AUDIO ALERTS/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /TAP SCREEN TO ARM KITCHEN AUDIO/i })).toBeNull();
  });
});

describe('Error copy for every API error code (API §3.1, BD-07d, BD-60)', () => {
  const TELUGU = /[\u0C00-\u0C7F]/;
  // Only staff screens receive these; on a customer page they keep the server's English.
  const STAFF_ONLY = new Set([
    'INVALID_SIGNATURE', 'INVALID_CREDENTIALS', 'FORBIDDEN_ROLE', 'RIDER_OFF_DUTY', 'RIDER_BAG_CAP_REACHED', 'ASSIGNMENT_REVOKED',
    'COD_ALREADY_SETTLED_ADMIN_DISPUTE_REQUIRED', 'OTP_LOCKED', 'NOTHING_TO_SETTLE', 'SETTLEMENT_AMOUNT_CHANGED', 'PAYLOAD_TOO_LARGE',
    'UNSUPPORTED_MEDIA_TYPE', 'INVALID_OTP_CASH_RECORDED', 'DISCREPANCY_NOTE_REQUIRED', 'VERBAL_KITCHEN_STOP_REQUIRED',
    'INVALID_PRINTER_ROLE', 'AUTH_LOCKED_COOLDOWN', 'UNSUPPORTED_CONTENT_TYPE',
  ]);

  it('Telugu: every code a customer page can receive has its own Telugu message; staff-only codes keep the English', () => {
    const seen = new Set<string>();
    for (const code of ERROR_CODES) {
      const english = ERROR_CATALOG[code].message;
      const { message } = formatApiError(new ApiClientError(ERROR_CATALOG[code].http, code, english), 'te');
      if (STAFF_ONLY.has(code)) {
        expect(message, code).not.toMatch(TELUGU); // English; a technical one is reworded (BD-132, friendlyError.test)
      } else {
        expect(message, code).toMatch(TELUGU);
        seen.add(message);
      }
    }
    expect(seen.size).toBe(ERROR_CODES.length - STAFF_ONLY.size); // 29 distinct lines, not one catch-all
  });

  it('English: the server message; with no message at all, a generic line, never an empty box', () => {
    const withMsg = formatApiError(new ApiClientError(409, 'VERSION_CONFLICT', 'Server words'), 'en');
    expect(withMsg.message).toBe('Server words');
    expect(formatApiError(new ApiClientError(502, 'CUSTOMER_BLOCKED', ''), 'en').message).toBe('Something went wrong. Please try again.');
    expect(formatApiError(new ApiClientError(502, 'NOT_A_CODE', ''), 'te').message).toMatch(TELUGU);
  });
});

describe('Dev server proxy', () => {
  it('forwards /api and /dev-media (menu photos in dev, app.ts /dev-media/menu/:file) to the API', () => {
    const cfg = typeof viteConfig === 'function' ? viteConfig({ mode: 'development', command: 'serve' }) : viteConfig;
    const proxy = (cfg as { server?: { proxy?: Record<string, unknown> } }).server?.proxy ?? {};
    expect(Object.keys(proxy)).toEqual(expect.arrayContaining(['/api', '/dev-media']));
  });
});
