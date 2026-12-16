// Pop-ups and the bell (owner 2026-12-16, BD-132). One small store per app ("scope"); screens call notify() from the
// events they already receive. A kept notice stays on this device (last 50) for the bell. It may hold an order code,
// never a customer's name, phone or address: the history is in localStorage, which outlives a sign-out.
import { useSyncExternalStore } from 'react';

export type NoticeScope = 'customer' | 'admin' | 'counter';
export type NoticeTone = 'info' | 'success' | 'warn' | 'danger';
export interface Notice {
  id: string;
  tone: NoticeTone;
  title: string;
  body?: string;
  href?: string;
  at: number;
  read: boolean;
  /** The pop-up waits for a person to close it. */
  stay?: boolean;
}
interface State {
  history: readonly Notice[];
  popups: readonly Notice[];
}

const MAX_KEPT = 50;
const MAX_POPUPS = 3;
const SHOW_MS: Record<NoticeTone, number> = { info: 6_000, success: 5_000, warn: 9_000, danger: 12_000 };
const states = new Map<NoticeScope, State>();
const listeners = new Set<() => void>();
const keyOf = (scope: NoticeScope) => `bvr_notices_${scope}`;

function isNotice(x: unknown): x is Notice {
  const n = x as Partial<Notice> | null;
  return typeof n === 'object' && n !== null && typeof n.id === 'string' && typeof n.title === 'string' && typeof n.at === 'number';
}

function read(scope: NoticeScope): State {
  const known = states.get(scope);
  if (known) return known;
  let history: Notice[] = [];
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(keyOf(scope)) ?? '[]');
    if (Array.isArray(raw)) history = raw.filter(isNotice).slice(0, MAX_KEPT);
  } catch {
    // Unreadable or blocked storage: start with an empty bell.
  }
  const fresh: State = { history, popups: [] };
  states.set(scope, fresh);
  return fresh;
}

function write(scope: NoticeScope, next: State): void {
  const before = read(scope);
  states.set(scope, next);
  if (next.history !== before.history) {
    try {
      window.localStorage.setItem(keyOf(scope), JSON.stringify(next.history));
    } catch {
      // Full or blocked storage: the bell still works until the page closes.
    }
  }
  for (const l of listeners) l();
}

export interface NotifyInput {
  /** The same id again replaces the earlier notice, so a repeated event never piles up. */
  id: string;
  tone: NoticeTone;
  title: string;
  body?: string;
  href?: string;
  /** false: a pop-up only, not kept in the bell. */
  keep?: boolean;
  /** true: the pop-up waits for a person to close it (a problem somebody must act on). */
  stay?: boolean;
}

/** At most three at once; ordinary news never pushes out one that waits for a person. */
function fit(list: readonly Notice[]): Notice[] {
  const staying = list.filter((n) => n.stay).slice(0, MAX_POPUPS);
  const room = MAX_POPUPS - staying.length;
  const passing = list.filter((n) => !n.stay).slice(0, room);
  return list.filter((n) => staying.includes(n) || passing.includes(n));
}

export function notify(scope: NoticeScope, { keep = true, ...input }: NotifyInput): void {
  const s = read(scope);
  const n: Notice = { ...input, at: Date.now(), read: false };
  write(scope, {
    history: keep ? [n, ...s.history.filter((x) => x.id !== n.id)].slice(0, MAX_KEPT) : s.history,
    popups: fit([n, ...s.popups.filter((x) => x.id !== n.id)]),
  });
  if (!n.stay) window.setTimeout(() => closePopup(scope, n), SHOW_MS[n.tone]);
}

/** Closes this pop-up only: a newer one with the same id stays. */
export function closePopup(scope: NoticeScope, n: Notice): void {
  const s = read(scope);
  if (s.popups.includes(n)) write(scope, { ...s, popups: s.popups.filter((x) => x !== n) });
}

export function markAllRead(scope: NoticeScope): void {
  const s = read(scope);
  if (s.history.some((n) => !n.read)) write(scope, { ...s, history: s.history.map((n) => ({ ...n, read: true })) });
}

export function clearNotices(scope: NoticeScope): void {
  write(scope, { history: [], popups: [] });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export function useNotices(scope: NoticeScope): State {
  return useSyncExternalStore(subscribe, () => read(scope), () => read(scope));
}

/** Tests only: forget what is in memory, as a page reload does. */
export function forgetNoticesInMemory(): void {
  states.clear();
}
