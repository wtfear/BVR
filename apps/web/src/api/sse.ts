import { API_BASE, lastStaffRefreshAt, refreshStaffSession } from './client';
import {
  SSE_EVENT_TYPES,
  type SseChannel,
  type SseEventType,
  type SsePayload,
} from './types';

export type SseConnectionState = 'connected' | 'reconnecting' | 'stale' | 'offline';

export interface SseStateSnapshot {
  state: SseConnectionState;
  lastEventAt: number | null;
  lastEventSeq: string | null;
  reconnectAttempts: number;
}

export type SseEventListener<T extends SseEventType> = (
  payload: SsePayload<T>,
  meta: { eventId: string | null; receivedAt: number },
) => void;

type AnyListener = (payload: unknown, meta: { eventId: string | null; receivedAt: number }) => void;
type StateListener = (snapshot: SseStateSnapshot) => void;

const STALE_AFTER_MS = 10_000;
const OFFLINE_AFTER_MS = 25_000;
/** RT-13a (C2:L598-L603): after the tab is shown again, no stale/offline for this long while the stream reconnects. */
const RESUME_GRACE_MS = 5_000;
/** The access JWT lives 15 min (C2:L576); refresh once it is 12 min old (C2:L609, "expiring within 3 min"). */
const REFRESH_DUE_MS = 12 * 60_000;
const FATAL_RETRY_MAX_MS = 30_000;

export class BvrSseClient {
  private readonly channel: SseChannel;
  private source: EventSource | null = null;
  private listeners = new Map<SseEventType, Set<AnyListener>>();
  private stateListeners = new Set<StateListener>();
  private timerId: number | null = null;
  private disconnectedAt: number | null = null;
  private lastEventAt: number | null = null;
  private lastEventSeq: string | null = null;
  private reconnectAttempts = 0;
  private state: SseConnectionState =
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'reconnecting';
  private closed = false;
  private resumeGraceUntil = 0;
  private fatalRetries = 0;
  private retryTimer: number | null = null;
  private refreshTimer: number | null = null;
  /** No tab has stamped a refresh yet: start the 12 min clock at connect, not at 1970. */
  private readonly startedAt = Date.now();

  constructor(channel: SseChannel) {
    this.channel = channel;
    this.connect();
    this.startWatchdog();
  }

  getSnapshot(): SseStateSnapshot {
    return {
      state: this.state,
      lastEventAt: this.lastEventAt,
      lastEventSeq: this.lastEventSeq,
      reconnectAttempts: this.reconnectAttempts,
    };
  }

  onStateChange(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  subscribe<T extends SseEventType>(eventType: T, listener: SseEventListener<T>): () => void {
    let set = this.listeners.get(eventType);
    if (!set) {
      set = new Set();
      this.listeners.set(eventType, set);
    }
    const wrapped = listener as AnyListener;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  reconnect(): void {
    if (this.closed) return;
    this.cleanupSource();
    this.disconnectedAt = Date.now();
    this.updateState(
      typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'reconnecting',
    );
    this.connect();
  }

  close(): void {
    this.closed = true;
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.cleanupSource();
    this.stopWatchdog();
    this.listeners.clear();
    this.stateListeners.clear();
  }

  private connect(): void {
    if (this.closed || typeof EventSource === 'undefined') return;

    const url = `${API_BASE}/sse/stream?channel=${encodeURIComponent(this.channel)}`;
    if (this.disconnectedAt === null) {
      this.disconnectedAt = Date.now();
    }
    const es = new EventSource(url, { withCredentials: true });
    this.source = es;

    es.onopen = () => {
      this.disconnectedAt = null;
      this.reconnectAttempts = 0;
      this.fatalRetries = 0;
      this.lastEventAt = Date.now();
      this.updateState(
        typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'connected',
      );
    };

    es.onerror = () => {
      if (this.disconnectedAt === null) {
        this.disconnectedAt = Date.now();
      }
      this.reconnectAttempts += 1;
      // A closed EventSource never retries by itself (non-200 such as an expired-JWT 401, or a wrong content type).
      if (es.readyState === EventSource.CLOSED) this.scheduleFatalRetry();
      this.evaluateState();
    };

    for (const eventType of SSE_EVENT_TYPES) {
      es.addEventListener(eventType, (ev) => {
        const message = ev as MessageEvent<string>;
        const receivedAt = Date.now();
        this.lastEventAt = receivedAt;
        this.disconnectedAt = null;
        if (message.lastEventId) {
          this.lastEventSeq = message.lastEventId;
        }
        this.updateState(
          typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'connected',
        );

        let parsed: unknown = null;
        if (message.data) {
          try {
            parsed = JSON.parse(message.data) as unknown;
            if (
              parsed &&
              typeof parsed === 'object' &&
              'event_seq' in parsed &&
              typeof (parsed as { event_seq?: unknown }).event_seq === 'string'
            ) {
              this.lastEventSeq = (parsed as { event_seq: string }).event_seq;
            }
          } catch {
            parsed = null;
          }
        }

        const handlers = this.listeners.get(eventType);
        if (!handlers) return;
        for (const fn of handlers) {
          fn(parsed, { eventId: message.lastEventId || null, receivedAt });
        }
      });
    }
  }

  private cleanupSource(): void {
    if (this.source) {
      this.source.close();
      this.source = null;
    }
  }

  /** RT-08 (C2:L604): refresh the session through the cross-tab lock, then open a new stream; backoff 1 s .. 30 s. */
  private scheduleFatalRetry(): void {
    if (this.closed || this.retryTimer !== null || typeof window === 'undefined') return;
    const delay = Math.min(1_000 * 2 ** this.fatalRetries, FATAL_RETRY_MAX_MS);
    this.fatalRetries += 1;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      void refreshStaffSession().then(() => {
        if (!this.closed) this.reconnect();
      });
    }, delay);
  }

  private refreshIfDue(): void {
    if (Date.now() - Math.max(lastStaffRefreshAt(), this.startedAt) >= REFRESH_DUE_MS) void refreshStaffSession();
  }

  /** RT-13a: background throttling (MIUI / Android Chrome) must not read as an outage when the tab comes back. */
  private handleVisibility = (): void => {
    if (this.closed || document.visibilityState !== 'visible') return;
    const now = Date.now();
    this.resumeGraceUntil = now + RESUME_GRACE_MS;
    this.refreshIfDue();
    if (this.source?.readyState === EventSource.OPEN) return;
    this.disconnectedAt = now; // count any outage from the resume, not from when the tab was hidden
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    this.updateState('reconnecting');
    if (!this.source || this.source.readyState === EventSource.CLOSED) {
      if (this.retryTimer !== null) {
        window.clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }
      this.reconnect();
    }
  };

  private evaluateState(): void {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.updateState('offline');
      return;
    }
    // Hidden tabs are throttled and nobody is looking; inside the resume grace the stream is still reconnecting.
    const holdEscalation =
      (typeof document !== 'undefined' && document.visibilityState === 'hidden') || Date.now() < this.resumeGraceUntil;

    const now = Date.now();
    if (this.source && this.source.readyState !== EventSource.OPEN && this.disconnectedAt === null) {
      this.disconnectedAt = now;
    }

    if (this.disconnectedAt !== null) {
      const downMs = now - this.disconnectedAt;
      if (holdEscalation) {
        this.updateState('reconnecting');
      } else if (downMs > OFFLINE_AFTER_MS) {
        this.updateState('offline');
      } else if (downMs > STALE_AFTER_MS) {
        this.updateState('stale');
      } else {
        this.updateState('reconnecting');
      }
      return;
    }

    if (this.source?.readyState === EventSource.OPEN) {
      this.updateState('connected');
    }
  }

  private updateState(next: SseConnectionState): void {
    if (next === this.state) return;
    this.state = next;
    const snap = this.getSnapshot();
    for (const listener of this.stateListeners) {
      listener(snap);
    }
  }

  private handleOnline = (): void => {
    this.evaluateState();
  };

  private handleOffline = (): void => {
    this.updateState('offline');
  };

  private startWatchdog(): void {
    if (typeof window === 'undefined') return;
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);
    document.addEventListener('visibilitychange', this.handleVisibility);
    this.timerId = window.setInterval(() => {
      this.evaluateState();
    }, 1000);
    this.refreshTimer = window.setInterval(() => this.refreshIfDue(), 60_000);
  }

  private stopWatchdog(): void {
    if (typeof window === 'undefined') return;
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
    document.removeEventListener('visibilitychange', this.handleVisibility);
    if (this.refreshTimer !== null) {
      window.clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }
}

export function createSseClient(channel: SseChannel): BvrSseClient {
  return new BvrSseClient(channel);
}
