// SM8 StoreAvailability config rows (C1:L461-L471). States are evaluated, not stored (C1:L463): after a config
// change the gateway re-runs evaluateStoreAvailability and passes the result in as ctx.scheduleState.
import type { OverrideMode } from '@bvr/contracts/types';
import { parseDateIst } from '../pure/istClock.js';
import type { Shift, StoreEffectiveState } from '../pure/storeAvailability.js';
import { OK, fail, type GuardResult, type MachineDef, type TransitionDef } from './types.js';

export const STORE_EFFECTIVE_STATES = ['OPEN', 'CLOSING_SOON', 'CLOSED_SCHEDULED', 'CLOSED_HOLIDAY', 'FORCE_CLOSED', 'FORCE_OPEN'] as const satisfies readonly StoreEffectiveState[];

export interface StoreCtx {
  nowMs: number;
  /** evaluateStoreAvailability(now, config after the change).state */
  scheduleState: StoreEffectiveState;
  shifts?: readonly Shift[];
  dateIst?: string;
  reason?: string;
  overrideMode?: OverrideMode;
  expiresAtMs?: number;
}

type S = StoreEffectiveState;
type T = TransitionDef<S, StoreCtx>;

export const MAX_OVERRIDE_MS = 12 * 60 * 60_000;
const DAY = 1440;
const WEEK = 7 * DAY;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const filled = (s: string | undefined) => typeof s === 'string' && s.trim().length > 0;

/** C1:L467 + 0001 store_schedules CHECKs: open <> close; 0 <= cutoff < length; no two shifts overlap (midnight-crossing included). */
export function validateWeeklyShifts(shifts: readonly Shift[]): GuardResult {
  const spans: [number, number][] = [];
  for (const s of shifts) {
    const o = TIME_RE.exec(s.openTimeIst);
    const c = TIME_RE.exec(s.closeTimeIst);
    if (!o || !c || !Number.isInteger(s.dayOfWeek) || s.dayOfWeek < 0 || s.dayOfWeek > 6) return fail('VALIDATION_ERROR', 'BAD_SHIFT');
    const open = Number(o[1]) * 60 + Number(o[2]);
    const close = Number(c[1]) * 60 + Number(c[2]);
    if (open === close) return fail('VALIDATION_ERROR', 'OPEN_EQUALS_CLOSE');
    const len = close > open ? close - open : close + DAY - open;
    if (!Number.isInteger(s.lastOrderCutoffMin) || s.lastOrderCutoffMin < 0 || s.lastOrderCutoffMin >= len) return fail('VALIDATION_ERROR', 'BAD_CUTOFF');
    if (s.isActive === false) continue;
    spans.push([s.dayOfWeek * DAY + open, s.dayOfWeek * DAY + open + len]);
  }
  for (let i = 0; i < spans.length; i++) {
    for (let j = i + 1; j < spans.length; j++) {
      const [a0, a1] = spans[i] as [number, number];
      const [b0, b1] = spans[j] as [number, number];
      // Compare on the weekly circle: shift b by -1, 0, +1 week.
      for (const k of [-WEEK, 0, WEEK]) if (a0 < b1 + k && b0 + k < a1) return fail('VALIDATION_ERROR', 'OVERLAPPING_SHIFTS');
    }
  }
  return OK;
}

const ALL: S[] = [...STORE_EFFECTIVE_STATES];
const evaluated = (c: StoreCtx): S => c.scheduleState;

const rows: T[] = [
  { id: 'store.SET_WEEKLY_SCHEDULE', ref: 'C1:L467', from: ALL, event: 'SET_WEEKLY_SCHEDULE', actors: ['ADMIN'], toStates: ['OPEN', 'CLOSING_SOON', 'CLOSED_SCHEDULED'],
    to: evaluated, guard: (c) => validateWeeklyShifts(c.shifts ?? []),
    effects: () => [{ kind: 'SET', field: 'config:store', value: 'invalidate' }] },
  { id: 'store.SET_DATE_OVERRIDE', ref: 'C1:L468', from: ALL, event: 'SET_DATE_OVERRIDE', actors: ['ADMIN'], toStates: ['CLOSED_HOLIDAY', 'OPEN', 'CLOSING_SOON', 'CLOSED_SCHEDULED'],
    to: evaluated,
    guard: (c) => {
      try { parseDateIst(c.dateIst ?? ''); } catch { return fail('VALIDATION_ERROR', 'BAD_DATE'); }
      return filled(c.reason) ? OK : fail('VALIDATION_ERROR', 'REASON_REQUIRED');
    },
    effects: () => [{ kind: 'SET', field: 'config:store', value: 'invalidate' }] },
  { id: 'store.TRIGGER_MANUAL_OVERRIDE', ref: 'C1:L469', from: ALL, event: 'TRIGGER_MANUAL_OVERRIDE', actors: ['COUNTER', 'ADMIN'], toStates: ['FORCE_CLOSED', 'FORCE_OPEN'],
    to: (c) => c.overrideMode as S,
    guard: (c) => {
      if (c.overrideMode !== 'FORCE_CLOSED' && c.overrideMode !== 'FORCE_OPEN') return fail('VALIDATION_ERROR', 'MODE_REQUIRED');
      if (!filled(c.reason)) return fail('VALIDATION_ERROR', 'REASON_REQUIRED');
      const e = c.expiresAtMs;
      return e !== undefined && e > c.nowMs && e <= c.nowMs + MAX_OVERRIDE_MS ? OK : fail('VALIDATION_ERROR', 'EXPIRES_AT_WITHIN_12H_REQUIRED');
    },
    effects: () => [{ kind: 'SET', field: 'config:store', value: 'invalidate' }] },
  { id: 'store.CUTOFF_REACHED', ref: 'C1:L470', from: ['OPEN'], event: 'CUTOFF_REACHED', actors: ['CLOCK'], toStates: ['CLOSING_SOON'],
    guard: (c) => (c.scheduleState === 'CLOSING_SOON' ? OK : fail('INVALID_STATE_TRANSITION', 'CUTOFF_NOT_REACHED')), effects: () => [] },
  { id: 'store.OVERRIDE_EXPIRED', ref: 'C1:L471', from: ['FORCE_CLOSED', 'FORCE_OPEN'], event: 'OVERRIDE_EXPIRED', actors: ['CLOCK'],
    toStates: ['OPEN', 'CLOSING_SOON', 'CLOSED_SCHEDULED', 'CLOSED_HOLIDAY'], to: evaluated,
    guard: (c) => (c.expiresAtMs !== undefined && c.nowMs >= c.expiresAtMs ? OK : fail('INVALID_STATE_TRANSITION', 'NOT_EXPIRED')),
    effects: () => [{ kind: 'SET', field: 'cleared_at', value: 'now()' }] },
  { id: 'store.CLEAR_OVERRIDE', ref: 'C1:L471', from: ['FORCE_CLOSED', 'FORCE_OPEN'], event: 'CLEAR_OVERRIDE', actors: ['COUNTER', 'ADMIN'],
    toStates: ['OPEN', 'CLOSING_SOON', 'CLOSED_SCHEDULED', 'CLOSED_HOLIDAY'], to: evaluated, guard: () => OK,
    effects: () => [{ kind: 'SET', field: 'cleared_at', value: 'now()' }] },
];

export const storeMachine: MachineDef<S, StoreCtx> = {
  name: 'store',
  states: STORE_EFFECTIVE_STATES,
  terminal: [],
  transitions: rows,
  evaluated: true,
};
