// Festival highlight (batch 4, owner 2026-12-19/21; BD-158, route A-30 BD-08.16): store_settings['festivals'].
// Strict when the Admin saves, forgiving when the public menu reads it (a bad list shows no festival, never an error).
import { describe, expect, it } from 'vitest';
import { activeFestival, FestivalsSettingSchema, FESTIVAL_DISHES_MAX, FESTIVALS_MAX } from '../src/index.js';

const ID = (n: number) => `0190f5c0-0000-7000-8000-${String(n).padStart(12, '0')}`;
const fest = (n: number, over: Record<string, unknown> = {}) => ({
  id: ID(n), preset: 'CHRISTMAS', title: 'Christmas Special', title_te: 'క్రిస్మస్ స్పెషల్', text: 'Plum cake with every biryani', text_te: '',
  theme: 'CHRISTMAS_RED', badge: 'FESTIVAL_SPECIAL', starts_at: '2026-12-24T00:00:00+05:30', ends_at: '2026-12-26T00:00:00+05:30',
  enabled: true, item_ids: [ID(100), ID(101)], ...over,
});
const ok = (v: unknown) => FestivalsSettingSchema.safeParse(v).success;

describe('saving festivals', () => {
  it('accepts an empty list, one festival, and the three ready-made ones side by side on different dates', () => {
    expect(ok({ festivals: [] })).toBe(true);
    expect(ok({})).toBe(true); // what #71 shows for an unset key, saved back unchanged
    expect(ok({ festivals: [fest(1)] })).toBe(true);
    expect(ok({ festivals: [
      fest(1),
      fest(2, { preset: 'NEW_YEAR', theme: 'NEW_YEAR_NIGHT', starts_at: '2026-12-31T18:00:00+05:30', ends_at: '2027-01-01T23:59:00+05:30' }),
      fest(3, { preset: 'SANKRANTI', theme: 'SANKRANTI_SUN', starts_at: '2027-01-13T00:00:00+05:30', ends_at: '2027-01-16T00:00:00+05:30', item_ids: [] }),
    ] })).toBe(true);
  });
  it('lets two festivals overlap when one of them is switched off', () => {
    expect(ok({ festivals: [fest(1), fest(2, { enabled: false })] })).toBe(true);
  });
  it('a festival may end exactly when the next one starts', () => {
    expect(ok({ festivals: [fest(1), fest(2, { starts_at: '2026-12-26T00:00:00+05:30', ends_at: '2026-12-27T00:00:00+05:30' })] })).toBe(true);
  });
  it.each([
    ['two switched-on festivals at the same time', { festivals: [fest(1), fest(2, { starts_at: '2026-12-25T12:00:00+05:30', ends_at: '2026-12-27T00:00:00+05:30' })] }],
    ['the same id twice', { festivals: [fest(1), fest(1, { enabled: false })] }],
    ['an end before the start', { festivals: [fest(1, { ends_at: '2026-12-23T00:00:00+05:30' })] }],
    ['an end equal to the start', { festivals: [fest(1, { ends_at: '2026-12-24T00:00:00+05:30' })] }],
    ['a festival longer than 62 days', { festivals: [fest(1, { ends_at: '2027-03-01T00:00:00+05:30' })] }],
    ['a time without a zone', { festivals: [fest(1, { starts_at: '2026-12-24T00:00:00' })] }],
    ['an unknown colour set (no free colours: contrast is checked per set)', { festivals: [fest(1, { theme: '#ff0000' })] }],
    ['an unknown festival kind', { festivals: [fest(1, { preset: 'DIWALI' })] }],
    ['an unknown badge', { festivals: [fest(1, { badge: '50% OFF' })] }],
    ['a blank title', { festivals: [fest(1, { title: '' })] }],
    ['a title with outer spaces', { festivals: [fest(1, { title: ' Christmas' })] }],
    ['a title longer than 40 characters', { festivals: [fest(1, { title: 'x'.repeat(41) })] }],
    ['a line break in the text', { festivals: [fest(1, { text: 'a\nb' })] }],
    ['text longer than 120 characters', { festivals: [fest(1, { text: 'x'.repeat(121) })] }],
    ['a dish twice', { festivals: [fest(1, { item_ids: [ID(100), ID(100)] })] }],
    [`more than ${FESTIVAL_DISHES_MAX} dishes`, { festivals: [fest(1, { item_ids: Array.from({ length: FESTIVAL_DISHES_MAX + 1 }, (_, i) => ID(200 + i)) })] }],
    [`more than ${FESTIVALS_MAX} festivals`, { festivals: Array.from({ length: FESTIVALS_MAX + 1 }, (_, i) => fest(i + 1, { enabled: false })) }],
    ['an unknown field (such as a price or a discount: offers are a separate, money feature)', { festivals: [fest(1, { discount_percent: 10 })] }],
    ['a bare list', [fest(1)]],
  ])('refuses %s', (_n, v) => { expect(ok(v)).toBe(false); });
});

describe('the festival on show now (IST, A-30)', () => {
  const list = { festivals: [fest(1), fest(2, { preset: 'NEW_YEAR', theme: 'NEW_YEAR_NIGHT', starts_at: '2026-12-31T18:00:00+05:30', ends_at: '2027-01-02T00:00:00+05:30' })] };
  const at = (iso: string) => activeFestival(list, Date.parse(iso));
  it('shows the one whose window holds now, from its first instant up to (not including) its end', () => {
    expect(at('2026-12-24T00:00:00+05:30')?.id).toBe(ID(1));
    expect(at('2026-12-25T23:59:59+05:30')?.id).toBe(ID(1));
    expect(at('2026-12-26T00:00:00+05:30')).toBeNull();
    expect(at('2026-12-31T18:00:00+05:30')?.id).toBe(ID(2));
  });
  it('shows nothing before, between or after', () => {
    expect(at('2026-12-23T23:59:59+05:30')).toBeNull();
    expect(at('2026-12-28T12:00:00+05:30')).toBeNull();
    expect(at('2027-01-02T00:00:00+05:30')).toBeNull();
  });
  it('never shows a festival that is switched off', () => {
    expect(activeFestival({ festivals: [fest(1, { enabled: false })] }, Date.parse('2026-12-25T10:00:00+05:30'))).toBeNull();
  });
  it('gives the customer no Admin-only field', () => {
    expect(Object.keys(at('2026-12-25T10:00:00+05:30')!).sort()).toEqual(
      ['badge', 'ends_at', 'id', 'item_ids', 'preset', 'text', 'text_te', 'theme', 'title', 'title_te']);
  });
  it('shows nothing, and does not throw, for a missing or damaged setting', () => {
    for (const v of [undefined, null, {}, 'x', { festivals: 'x' }, { festivals: [{ id: 1 }] }]) {
      expect(activeFestival(v, Date.parse('2026-12-25T10:00:00+05:30'))).toBeNull();
    }
  });
});
