// C1 SM8 (C1:L461-527) deterministic IST evaluator; AT-12 (C2:L849): 00:50 IST with overlapping midnight shifts
// and an expired override → OPEN; RT-17 OPEN-wins; BD-42 custom shifts + next-open format.
import { describe, it, expect } from 'vitest';
import { evaluateStoreAvailability, istClock, type StoreScheduleConfig, type Shift } from '../../src/pure/index.js';

const ms = (iso: string): number => Date.parse(iso);
const at = (isoIst: string) => istClock(ms(`${isoIst}+05:30`));
const every = (s: Omit<Shift, 'dayOfWeek'>): Shift[] => [0, 1, 2, 3, 4, 5, 6].map((d) => ({ ...s, dayOfWeek: d }));
const LUNCH_DINNER: StoreScheduleConfig = {
  weekly: [...every({ openTimeIst: '11:00', closeTimeIst: '15:00', lastOrderCutoffMin: 15 }),
    ...every({ openTimeIst: '18:30', closeTimeIst: '01:00', lastOrderCutoffMin: 15 })],
  dateOverrides: {},
};

describe('istClock', () => {
  it('derives IST wall-clock fields from epoch independent of the host TZ', () => {
    expect(istClock(ms('2026-12-10T19:20:00Z'))).toEqual({ dateIst: '2026-12-11', prevDateIst: '2026-12-10', dayOfWeek: 5, hour: 0, minute: 50, epochMs: ms('2026-12-10T19:20:00Z') });
    expect(istClock(ms('2027-01-01T00:00:00+05:30')).prevDateIst).toBe('2026-12-31');
    expect(istClock(ms('2028-03-01T00:00:00+05:30')).prevDateIst).toBe('2028-02-29');
  });
});

describe('evaluateStoreAvailability', () => {
  it('AT-12: 00:50 IST, overlapping midnight shifts + expired FORCE_CLOSED override → OPEN', () => {
    const cfg: StoreScheduleConfig = {
      weekly: [...LUNCH_DINNER.weekly, ...every({ openTimeIst: '00:30', closeTimeIst: '03:00', lastOrderCutoffMin: 15 })],
      dateOverrides: {},
      activeManualOverride: { mode: 'FORCE_CLOSED', expiresAtMs: ms('2026-12-11T00:49:59+05:30') },
    };
    // Yesterday's 18:30-01:00 shift alone would be CLOSING_SOON at 00:50 (cutoff 00:45); today's 00:30 shift wins.
    expect(evaluateStoreAvailability(at('2026-12-11T00:50:00'), cfg)).toEqual({ state: 'OPEN', checkoutAllowed: true });
  });
  it('midnight-crossing shift alone: OPEN before cutoff, CLOSING_SOON in the cutoff, CLOSED at close', () => {
    expect(evaluateStoreAvailability(at('2026-12-11T00:44:00'), LUNCH_DINNER).state).toBe('OPEN');
    expect(evaluateStoreAvailability(at('2026-12-11T00:45:00'), LUNCH_DINNER)).toEqual({ state: 'CLOSING_SOON', checkoutAllowed: false, nextOpenIst: '2026-12-11T11:00:00+05:30' });
    expect(evaluateStoreAvailability(at('2026-12-11T01:00:00'), LUNCH_DINNER)).toEqual({ state: 'CLOSED_SCHEDULED', checkoutAllowed: false, nextOpenIst: '2026-12-11T11:00:00+05:30' });
    expect(evaluateStoreAvailability(at('2026-12-10T23:59:00'), LUNCH_DINNER).state).toBe('OPEN');
  });
  it('same-day shift boundaries: opens at open_time, closes at close_time (half-open window)', () => {
    expect(evaluateStoreAvailability(at('2026-12-10T10:59:00'), LUNCH_DINNER).state).toBe('CLOSED_SCHEDULED');
    expect(evaluateStoreAvailability(at('2026-12-10T11:00:00'), LUNCH_DINNER).state).toBe('OPEN');
    expect(evaluateStoreAvailability(at('2026-12-10T14:45:00'), LUNCH_DINNER)).toEqual({ state: 'CLOSING_SOON', checkoutAllowed: false, nextOpenIst: '2026-12-10T18:30:00+05:30' });
    expect(evaluateStoreAvailability(at('2026-12-10T15:00:00'), LUNCH_DINNER).nextOpenIst).toBe('2026-12-10T18:30:00+05:30');
  });
  it('manual overrides: active FORCE_OPEN bypasses cutoff/closure; expiry is strict (expires_at == now → ignored)', () => {
    const exp = ms('2026-12-10T16:00:00+05:30');
    const open = { ...LUNCH_DINNER, activeManualOverride: { mode: 'FORCE_OPEN' as const, expiresAtMs: exp } };
    expect(evaluateStoreAvailability(at('2026-12-10T15:59:00'), open)).toEqual({ state: 'FORCE_OPEN', checkoutAllowed: true });
    expect(evaluateStoreAvailability(at('2026-12-10T16:00:00'), open).state).toBe('CLOSED_SCHEDULED');
    const closed = { ...LUNCH_DINNER, activeManualOverride: { mode: 'FORCE_CLOSED' as const, expiresAtMs: exp } };
    expect(evaluateStoreAvailability(at('2026-12-10T12:00:00'), closed)).toEqual({ state: 'FORCE_CLOSED', checkoutAllowed: false });
  });
  it('date override: holiday closes the day (CLOSED_HOLIDAY) and is skipped by next-open; custom shifts replace the weekly ones', () => {
    const cfg: StoreScheduleConfig = { ...LUNCH_DINNER, dateOverrides: {
      '2026-12-10': { isClosed: true, customShifts: null },
      '2026-12-11': { isClosed: false, customShifts: [{ openTimeIst: '17:00', closeTimeIst: '22:00', lastOrderCutoffMin: 30 }] },
    } };
    expect(evaluateStoreAvailability(at('2026-12-10T12:00:00'), cfg)).toEqual({ state: 'CLOSED_HOLIDAY', checkoutAllowed: false, nextOpenIst: '2026-12-11T17:00:00+05:30' });
    // The holiday also removes 10 Dec's 18:30-01:00 shift, so 00:30 on 11 Dec is closed (not a leftover window).
    expect(evaluateStoreAvailability(at('2026-12-11T00:30:00'), cfg).state).toBe('CLOSED_SCHEDULED');
    expect(evaluateStoreAvailability(at('2026-12-11T12:00:00'), cfg).state).toBe('CLOSED_SCHEDULED');
    expect(evaluateStoreAvailability(at('2026-12-11T21:29:00'), cfg).state).toBe('OPEN');
    expect(evaluateStoreAvailability(at('2026-12-11T21:30:00'), cfg).state).toBe('CLOSING_SOON');
  });
  it('inactive weekly rows are ignored; a store with no shifts in the next 7 days has no next-open', () => {
    const none: StoreScheduleConfig = { weekly: LUNCH_DINNER.weekly.map((s) => ({ ...s, isActive: false })), dateOverrides: {} };
    expect(evaluateStoreAvailability(at('2026-12-10T12:00:00'), none)).toEqual({ state: 'CLOSED_SCHEDULED', checkoutAllowed: false });
  });
  it('rejects malformed times and cutoffs that the DB CHECK would reject', () => {
    const bad = (s: Partial<Shift>) => () => evaluateStoreAvailability(at('2026-12-10T12:00:00'),
      { weekly: [{ dayOfWeek: 4, openTimeIst: '11:00', closeTimeIst: '15:00', lastOrderCutoffMin: 15, ...s }], dateOverrides: {} });
    expect(bad({ openTimeIst: '24:00' })).toThrow();
    expect(bad({ closeTimeIst: '11:00' })).toThrow();
    expect(bad({ lastOrderCutoffMin: 240 })).toThrow();
    expect(bad({ lastOrderCutoffMin: -1 })).toThrow();
    expect(bad({ openTimeIst: '11:00:00', closeTimeIst: '15:00:00' })).not.toThrow(); // PG TIME text form
  });
});
