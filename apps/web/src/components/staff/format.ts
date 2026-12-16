// Money, time and safe sending for the Admin and Counter pages (BD-132). Times are India time, 12-hour, as people say them.
import { useCallback, useRef } from 'react';
import { ApiClientError, apiClient } from '../../api/client';

export function formatInr(paise: number, showDecimalsWhenExact = false): string {
  const abs = Math.abs(paise);
  const digits = abs % 100 !== 0 || showDecimalsWhenExact ? 2 : 0;
  return `${paise < 0 ? '-' : ''}₹${(abs / 100).toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

function inIndia(iso: string | null | undefined, options: Intl.DateTimeFormatOptions): string {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(at) ? '—' : new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ...options }).format(at);
}
export const formatIstTime = (iso: string | null | undefined) => inIndia(iso, { hour: 'numeric', minute: '2-digit', hour12: true });
export const formatIstDateTime = (iso: string | null | undefined) =>
  inIndia(iso, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

/** "2026-12-25" as "Fri, 25 Dec 2026". */
export function dayWords(dateIst: string): string {
  const at = Date.parse(`${dateIst}T00:00:00Z`);
  return Number.isNaN(at)
    ? dateIst
    : new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(at);
}

/** "13:30" as "1:30 pm". */
export function clockWords(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  if (h === undefined || m === undefined || Number.isNaN(h) || Number.isNaN(m)) return hhmm;
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 || h === 24 ? 'am' : 'pm'}`;
}

/** "1 order", "3 orders". */
export const many = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Today in India as YYYY-MM-DD, whatever the device's own time zone is. */
export function todayIstDateInput(): string {
  return new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

/** The answer never arrived or the server is still at it: the next try must carry the same key, or it could run twice. */
export function shouldPreserveIdempotencyKey(err: unknown): boolean {
  if (!(err instanceof ApiClientError)) return true;
  return err.retryable || err.status >= 500 || err.code === 'IDEMPOTENCY_IN_PROGRESS' || err.code === 'GATEWAY_TIMEOUT_RETRY';
}

/** POST for money and other once-only actions: the same request tried again after a lost answer is not done twice. */
export function useSafePost() {
  const last = useRef<{ print: string; key: string } | null>(null);
  return useCallback(async <T>(path: string, body: unknown): Promise<T> => {
    const print = `${path} ${JSON.stringify(body)}`;
    if (last.current?.print !== print) last.current = { print, key: crypto.randomUUID() };
    try {
      const res = await apiClient.post<T>(path, body, { staffAuth: true, idempotent: true, idempotencyKey: last.current.key });
      last.current = null;
      return res;
    } catch (err) {
      if (!shouldPreserveIdempotencyKey(err)) last.current = null;
      throw err;
    }
  }, []);
}
