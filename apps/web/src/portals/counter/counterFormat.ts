import { friendlyError } from '../../api/friendlyError';

export { formatInr, formatIstDateTime, formatIstTime, todayIstDateInput } from '../../components/staff/format';

export function elapsedSecondsSince(iso: string, nowMs: number): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : Math.max(0, Math.floor((nowMs - ms) / 1000));
}

export function formatMmSs(totalSec: number): string {
  return `${String(Math.floor(totalSec / 60)).padStart(2, '0')}:${String(totalSec % 60).padStart(2, '0')}`;
}

export function extractCounterError(err: unknown): { code?: string; message: string } {
  return friendlyError(err);
}
