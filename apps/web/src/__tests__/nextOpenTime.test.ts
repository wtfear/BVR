// next_open_ist is "the next shift start within 7 days as an ISO timestamp with +05:30" (BD-42,
// packages/fsm/src/pure/storeAvailability.ts). Customers saw it raw: "Opens 2026-12-15T18:30:00+05:30 IST"
// (manual walkthrough 2026-12-15). Business time is IST, never the host time zone (CLAUDE.md §6).
import { describe, expect, it } from 'vitest';
import { formatNextOpenIst } from '../i18n/nextOpenTime';

const at = (iso: string) => Date.parse(iso);

describe('formatNextOpenIst (BD-42 next_open_ist)', () => {
  it('shows only the time when the store opens later the same IST day', () => {
    expect(formatNextOpenIst('2026-12-15T18:30:00+05:30', at('2026-12-15T15:30:00+05:30'))).toBe('6:30 PM');
  });

  it('shows the weekday and date when it opens on another IST day', () => {
    expect(formatNextOpenIst('2026-12-16T11:30:00+05:30', at('2026-12-15T15:30:00+05:30'))).toBe('Wed 16 Dec, 11:30 AM');
    expect(formatNextOpenIst('2026-12-22T11:30:00+05:30', at('2026-12-15T23:59:00+05:30'))).toBe('Tue 22 Dec, 11:30 AM');
  });

  it('decides "same day" by the IST date, not UTC: 00:40 IST is still the previous day in UTC', () => {
    // 2026-12-16 00:40 IST = 2026-12-15 19:10 UTC; the 11:30 lunch opening is the same IST day.
    expect(formatNextOpenIst('2026-12-16T11:30:00+05:30', at('2026-12-15T19:10:00Z'))).toBe('11:30 AM');
    // 23:50 IST on the 15th: opening at 11:30 on the 16th is a different IST day.
    expect(formatNextOpenIst('2026-12-16T11:30:00+05:30', at('2026-12-15T18:20:00Z'))).toBe('Wed 16 Dec, 11:30 AM');
  });

  it('formats the 12-hour edges', () => {
    const now = at('2026-12-15T00:01:00+05:30');
    expect(formatNextOpenIst('2026-12-15T00:30:00+05:30', now)).toBe('12:30 AM');
    expect(formatNextOpenIst('2026-12-15T12:00:00+05:30', now)).toBe('12:00 PM');
    expect(formatNextOpenIst('2026-12-15T09:05:00+05:30', now)).toBe('9:05 AM');
  });

  it('leaves anything that is not that shape as it is (never throws, never shows "Invalid Date")', () => {
    for (const raw of ['18:30', '', 'soon', '2026-12-15T18:30:00Z', '2026-13-45T99:99:00+05:30']) {
      expect(formatNextOpenIst(raw, at('2026-12-15T10:00:00+05:30'))).toBe(raw.trim());
    }
  });
});
