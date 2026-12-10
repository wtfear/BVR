// SM8 deterministic IST evaluator (C1:L489-527), implemented as written: manual override first (live clock
// guard, RT-11), then OPEN-wins across yesterday's midnight-crossing windows and today's windows (RT-17).
// BD-42: custom_shifts_json entries use the store_schedules column shape; nextOpenIst is the next shift start
// within 7 days as an ISO timestamp with +05:30, omitted when none exists.
import type { OverrideMode } from '@bvr/contracts/types';
import { addDaysIst, dayOfWeekIst, type IstNow } from './istClock.js';

export type StoreEffectiveState = 'OPEN' | 'CLOSING_SOON' | 'CLOSED_SCHEDULED' | 'CLOSED_HOLIDAY' | 'FORCE_CLOSED' | 'FORCE_OPEN';
export interface ShiftTimes { openTimeIst: string; closeTimeIst: string; lastOrderCutoffMin: number }
export interface Shift extends ShiftTimes { dayOfWeek: number; isActive?: boolean }
export interface DateOverride { isClosed: boolean; customShifts: ShiftTimes[] | null }
export interface StoreScheduleConfig {
  weekly: Shift[];
  dateOverrides: Record<string, DateOverride>;
  activeManualOverride?: { mode: OverrideMode; expiresAtMs: number };
}
export interface Availability { state: StoreEffectiveState; checkoutAllowed: boolean; nextOpenIst?: string }

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
function toMin(t: string): number {
  const m = TIME_RE.exec(t);
  if (!m) throw new RangeError(`bad IST time ${t}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

interface Norm { open: number; close: number; crossesMidnight: boolean; cutoff: number }
/** Mirrors the 0001 store_schedules CHECKs: open <> close; 0 <= cutoff < shift length. */
function norm(s: ShiftTimes): Norm {
  const open = toMin(s.openTimeIst);
  const close = toMin(s.closeTimeIst);
  if (open === close) throw new RangeError('open_time_ist must differ from close_time_ist');
  const crossesMidnight = close <= open;
  const length = crossesMidnight ? close + 1440 - open : close - open;
  if (!Number.isInteger(s.lastOrderCutoffMin) || s.lastOrderCutoffMin < 0 || s.lastOrderCutoffMin >= length) {
    throw new RangeError(`last_order_cutoff_min ${s.lastOrderCutoffMin} must be in [0, ${length})`);
  }
  return { open, close, crossesMidnight, cutoff: s.lastOrderCutoffMin };
}

/** date_override ?? store_schedules (C1:L499). A closed date has no shifts. */
function shiftsForDate(dateIst: string, cfg: StoreScheduleConfig): Norm[] {
  const o = cfg.dateOverrides[dateIst];
  if (o?.isClosed) return [];
  if (o?.customShifts) return o.customShifts.map(norm);
  const dow = dayOfWeekIst(dateIst);
  return cfg.weekly.filter((s) => s.dayOfWeek === dow && s.isActive !== false).map(norm);
}

const pad = (n: number): string => String(n).padStart(2, '0');
function nextOpen(now: IstNow, cfg: StoreScheduleConfig): string | undefined {
  const nowMin = now.hour * 60 + now.minute;
  for (let d = 0; d <= 7; d++) {
    const date = addDaysIst(now.dateIst, d);
    const starts = shiftsForDate(date, cfg).map((s) => s.open).filter((o) => d > 0 || o > nowMin).sort((a, b) => a - b);
    const first = starts[0];
    if (first !== undefined) return `${date}T${pad(Math.floor(first / 60))}:${pad(first % 60)}:00+05:30`;
  }
  return undefined;
}

function closed(state: StoreEffectiveState, now: IstNow, cfg: StoreScheduleConfig): Availability {
  const n = nextOpen(now, cfg);
  return n === undefined ? { state, checkoutAllowed: false } : { state, checkoutAllowed: false, nextOpenIst: n };
}

export function evaluateStoreAvailability(now: IstNow, cfg: StoreScheduleConfig): Availability {
  // Validate every configured shift up front so bad config fails loudly, not only on the day it is used.
  cfg.weekly.forEach(norm);
  Object.values(cfg.dateOverrides).forEach((o) => o.customShifts?.forEach(norm));

  const ov = cfg.activeManualOverride;
  if (ov && ov.expiresAtMs > now.epochMs) {
    return ov.mode === 'FORCE_OPEN' ? { state: 'FORCE_OPEN', checkoutAllowed: true } : { state: 'FORCE_CLOSED', checkoutAllowed: false };
  }

  const nowMin = now.hour * 60 + now.minute;
  const windows = [
    ...shiftsForDate(now.prevDateIst, cfg).filter((s) => s.crossesMidnight).map((s) => ({ start: 0, end: s.close, cutoff: s.cutoff })),
    ...shiftsForDate(now.dateIst, cfg).map((s) => ({ start: s.open, end: s.crossesMidnight ? s.close + 1440 : s.close, cutoff: s.cutoff })),
  ];
  let inClosingSoon = false;
  for (const w of windows) {
    if (nowMin >= w.start && nowMin < w.end) {
      if (nowMin < w.end - w.cutoff) return { state: 'OPEN', checkoutAllowed: true };
      inClosingSoon = true;
    }
  }
  if (inClosingSoon) return closed('CLOSING_SOON', now, cfg);
  return closed(cfg.dateOverrides[now.dateIst]?.isClosed ? 'CLOSED_HOLIDAY' : 'CLOSED_SCHEDULED', now, cfg);
}
