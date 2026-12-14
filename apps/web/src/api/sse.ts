import { API_BASE } from './client';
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

  private evaluateState(): void {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.updateState('offline');
      return;
    }

    const now = Date.now();
    if (this.source && this.source.readyState !== EventSource.OPEN && this.disconnectedAt === null) {
      this.disconnectedAt = now;
    }

    if (this.disconnectedAt !== null) {
      const downMs = now - this.disconnectedAt;
      if (downMs > OFFLINE_AFTER_MS) {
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
    this.timerId = window.setInterval(() => {
      this.evaluateState();
    }, 1000);
  }

  private stopWatchdog(): void {
    if (typeof window === 'undefined') return;
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }
}

export function createSseClient(channel: SseChannel): BvrSseClient {
  return new BvrSseClient(channel);
}
