// BD-141 (owner 2026-12-19): the Admin raises or lowers every price by a percentage; the new price is rounded to the
// nearest whole rupee, halves up (owner: "increase 3%", "rounded to the nearest rupee").
import { describe, it, expect } from 'vitest';
import { MenuRepriceBodySchema, repricePaise } from '../src/index.js';

describe('repricePaise (BD-141)', () => {
  it('+3% rounds to the nearest rupee, halves up', () => {
    expect(repricePaise(34_000, 300)).toBe(35_000); // ₹350.20 → ₹350
    expect(repricePaise(15_000, 300)).toBe(15_500); // ₹154.50 → ₹155 (half up)
    expect(repricePaise(4_550, 300)).toBe(4_700); // ₹46.865 → ₹47
    expect(repricePaise(29_900, 300)).toBe(30_800); // ₹307.97 → ₹308
  });
  it('a cut rounds the same way and never goes below ₹1', () => {
    expect(repricePaise(35_000, -1_000)).toBe(31_500);
    expect(repricePaise(15_500, -300)).toBe(15_000); // ₹150.35 → ₹150
    expect(repricePaise(100, -5_000)).toBe(100); // ₹0.50 → ₹1
    expect(repricePaise(100, -4_999)).toBe(100);
  });
  it('the body takes a whole-number basis-point percentage between -50% and +50%, never 0', () => {
    const ok = { percent_bps: 300, expected_menu_version: 12 };
    expect(MenuRepriceBodySchema.parse(ok)).toEqual(ok);
    expect(MenuRepriceBodySchema.parse({ ...ok, category_id: '019b0000-0000-7000-8000-000000000001' })).toMatchObject({ category_id: '019b0000-0000-7000-8000-000000000001' });
    for (const bad of [{ ...ok, percent_bps: 0 }, { ...ok, percent_bps: 5_001 }, { ...ok, percent_bps: -5_001 }, { ...ok, percent_bps: 2.5 }, { percent_bps: 300 },
      { ...ok, expected_menu_version: -1 }, { ...ok, category_id: 'x' }, { ...ok, extra: 1 }]) expect(MenuRepriceBodySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

// Mutation run 2026-12-20 (Stryker): the guards were never exercised. A price change must refuse bad input, never guess.
describe('repricePaise refuses what it cannot price (BD-141, CLAUDE.md §6)', () => {
  it('refuses a price that is not a positive whole number of paise', () => {
    for (const bad of [0, -100, 100.5, Number.NaN, 2 ** 53]) expect(() => repricePaise(bad, 300), String(bad)).toThrow(RangeError);
    expect(repricePaise(1, 0)).toBe(100); // the smallest price stays ₹1, never ₹0
  });
  it('accepts exactly ±50% and refuses anything past it or a fraction of a basis point', () => {
    expect(repricePaise(10_000, 5_000)).toBe(15_000);
    expect(repricePaise(10_000, -5_000)).toBe(5_000);
    for (const bad of [5_001, -5_001, 2.5, Number.NaN]) expect(() => repricePaise(10_000, bad), String(bad)).toThrow(RangeError);
  });
});
