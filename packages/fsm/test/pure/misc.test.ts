// PRD §4.2 phone (PRD:L291-294), §3.5 sanitize (PRD:L166-171), §3.4 ETA (PRD:L158-164), C1 D-09 display code
// (C1:L37), C1 §5 public_stage (C1:L532-541, Decision 2B, BD-R08).
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { ORDER_STATUSES, PUBLIC_STAGES } from '@bvr/contracts/types';
import {
  normalizeIndianMobile, maskPhone, sanitizeFreeText, cleanAddressWords, toThermalAscii, FREE_TEXT_LIMITS, formatDisplayCode, computeEta, publicStage,
} from '../../src/pure/index.js';

describe('normalizeIndianMobile', () => {
  it.each([
    ['9848000002', '+919848000002'], ['09848000002', '+919848000002'], ['919848000002', '+919848000002'],
    ['+91 98480-00002', '+919848000002'], ['(+91) 98480 00002', '+919848000002'], ['6000000000', '+916000000000'],
    ['9123456789', '+919123456789'], ['+91 91234 56789', '+919123456789'], ['09123456789', '+919123456789'],
  ])('%s → %s', (raw, e164) => expect(normalizeIndianMobile(raw)).toBe(e164));
  it.each(['5848000002', '04023456789', '984800000', '98480000021', '0919848000002', '', '919', '+91 0848000002'])('rejects %s', (raw) => {
    expect(normalizeIndianMobile(raw)).toBeNull();
  });
  it('rejects absurdly long input without scanning it all', () => expect(normalizeIndianMobile('9'.repeat(10_000))).toBeNull());
  it('masks as +91******NNNN (BD-08.1)', () => expect(maskPhone('+919848000002')).toBe('+91******0002'));
});

describe('sanitizeFreeText / toThermalAscii', () => {
  it('strips ESC, GS, DLE and other C0/C1 controls; whitespace controls become one space', () => {
    expect(sanitizeFreeText('less\x1B\x45spicy\x1D\x56\x00 \x10please')).toBe('lessEspicyV please');
    expect(sanitizeFreeText('  ring\r\n\tthe   bell  ')).toBe('ring the bell');
    expect(sanitizeFreeText('a\x7Fb\u009Bc')).toBe('abc');
  });
  it('keeps Telugu for the app; the thermal renderer replaces non-ASCII with ?', () => {
    expect(sanitizeFreeText('కారం తక్కువ')).toBe('కారం తక్కువ');
    expect(toThermalAscii('Biryani – కారం')).toBe('Biryani ? ????');
    expect(toThermalAscii('a\x1Bb')).toBe('ab');
  });
  it('property: output never contains a control byte, and thermal output is printable ASCII only', () => {
    fc.assert(fc.property(fc.string({ unit: 'binary', maxLength: 300 }), (s) => {
      const out = sanitizeFreeText(s);
      // eslint-disable-next-line no-control-regex -- asserting no control byte survives
      return !/[\x00-\x1F\x7F-\x9F]/.test(out) && /^[\x20-\x7E]*$/.test(toThermalAscii(s)) && out === out.trim();
    }), { numRuns: 2000 });
  });
  it('length ceilings are the PRD values (enforced by the zod schemas, not truncated)', () => {
    expect(FREE_TEXT_LIMITS).toEqual({ special_instructions: 150, customer_name: 60, rating_note: 300 });
  });
});

describe('formatDisplayCode (D-09 NLG-YYMMDD-NNN)', () => {
  it('formats from the IST business date and sequence', () => {
    expect(formatDisplayCode('2026-12-10', 1)).toBe('NLG-261210-001');
    expect(formatDisplayCode('2026-12-10', 42)).toBe('NLG-261210-042');
    expect(formatDisplayCode('2027-01-05', 999)).toBe('NLG-270105-999');
    expect(formatDisplayCode('2027-01-05', 1000)).toBe('NLG-270105-1000');
  });
  it('rejects seq < 1, non-integers and malformed dates', () => {
    for (const [d, n] of [['2026-12-10', 0], ['2026-12-10', 1.5], ['2026-13-10', 1], ['26-12-10', 1], ['2026-02-30', 1]] as const) {
      expect(() => formatDisplayCode(d, n), `${d} ${n}`).toThrow();
    }
  });
});

describe('computeEta (PRD §3.4)', () => {
  it('max prep + min(25, 3 × active KOTs) + zone travel; range is +10', () => {
    expect(computeEta({ prepTimesMin: [15, 25, 10], activeKotCount: 4, zoneTravelMin: 20 })).toEqual({ etaMin: 57, rangeLabel: '57–67 mins' });
    expect(computeEta({ prepTimesMin: [], activeKotCount: 0, zoneTravelMin: null }).etaMin).toBe(35);
    expect(computeEta({ prepTimesMin: [15], activeKotCount: 100, zoneTravelMin: 20 }).etaMin).toBe(60);
  });
  it('rejects negative or non-integer inputs', () => {
    expect(() => computeEta({ prepTimesMin: [0], activeKotCount: 0, zoneTravelMin: 20 })).toThrow();
    expect(() => computeEta({ prepTimesMin: [15], activeKotCount: -1, zoneTravelMin: 20 })).toThrow();
  });
});

describe('publicStage (Decision 2B, BD-R08)', () => {
  const P = (s: (typeof ORDER_STATUSES)[number], m: 'PRINTER_KOT' | 'KDS' | null) => publicStage(s, m);
  it('PRINTER_KOT hides all kitchen states as ORDER_RECEIVED and jumps to OUT_FOR_DELIVERY', () => {
    for (const s of ['ORDER_PLACED', 'EXCEPTION_REVIEW', 'KOT_ACCEPTED', 'KOT_PREPARING'] as const) expect(P(s, 'PRINTER_KOT'), s).toBe('ORDER_RECEIVED');
    expect(P('DISPATCHED', 'PRINTER_KOT')).toBe('OUT_FOR_DELIVERY');
  });
  it('KDS shows granular stages after acceptance; never "PREPARING" before KOT_ACCEPTED', () => {
    expect([P('ORDER_PLACED', null), P('EXCEPTION_REVIEW', 'KDS'), P('KOT_SENT', 'KDS'), P('KOT_REJECT_REQUESTED', 'KDS')]).toEqual(Array(4).fill('ORDER_RECEIVED'));
    expect([P('KOT_ACCEPTED', 'KDS'), P('KOT_PREPARING', 'KDS'), P('KOT_PACKED', 'KDS')]).toEqual(['PREPARING', 'PREPARING', 'PACKED']);
  });
  it('terminal states', () => {
    expect([P('DELIVERED', 'KDS'), P('COUNTER_REJECTED', null), P('CANCELLED_BY_COUNTER', 'PRINTER_KOT'), P('DELIVERY_FAILED', 'KDS')])
      .toEqual(['DELIVERED', 'CANCELLED', 'CANCELLED', 'FAILED']);
  });
  it('total over every status × mode and always a contracts PUBLIC_STAGE', () => {
    for (const s of ORDER_STATUSES) for (const m of ['PRINTER_KOT', 'KDS', null] as const) expect(PUBLIC_STAGES).toContain(P(s, m));
  });
});

// BD-138 f (owner, 19 Dec 2026): a map pin makes the address words optional; the PRD minimums stand without one.
describe('cleanAddressWords', () => {
  const words = { house_no: ' 4-2 ', colony_or_street: 'Ramagiri\tRoad', landmark: 'SBI Main', area_tag: 'Ramagiri' };
  it('sanitizes the words and keeps them, pin or not', () => {
    expect(cleanAddressWords(words, false)).toEqual({ house_no: '4-2', colony_or_street: 'Ramagiri Road', landmark: 'SBI Main', area_tag: 'Ramagiri' });
  });
  it('with a pin, blank words are fine and the area becomes "Map pin"', () => {
    expect(cleanAddressWords({ house_no: ' ', colony_or_street: '', landmark: '\u0007', area_tag: ' ' }, true))
      .toEqual({ house_no: '', colony_or_street: '', landmark: '', area_tag: 'Map pin' });
    expect(cleanAddressWords({ ...words, area_tag: 'x' }, true)?.area_tag).toBe('Map pin'); // one letter is no area name
  });
  it('without a pin, a word that sanitizes below its minimum is refused (null)', () => {
    expect(cleanAddressWords({ ...words, landmark: '\t ab \n' }, false)).toBeNull();
    expect(cleanAddressWords({ ...words, house_no: '\u0000' }, false)).toBeNull();
    expect(cleanAddressWords({ ...words, area_tag: 'R' }, false)).toBeNull();
  });
});

// Mutation run 2026-12-20 (Stryker): the exact PRD §4.1 minimums are allowed, one less is not (BD-138 f).
describe('cleanAddressWords at the exact minimums', () => {
  const at = { house_no: '4', colony_or_street: 'Abc', landmark: 'Sbi', area_tag: 'Ab' };
  it('accepts every word at its minimum length, with or without a pin', () => {
    expect(cleanAddressWords(at, false)).toEqual(at);
    expect(cleanAddressWords(at, true)).toEqual(at);
  });
  it('one letter short: refused without a pin; with a pin only a short area becomes the map-pin area', () => {
    expect(cleanAddressWords({ ...at, landmark: 'Sb' }, false)).toBeNull();
    expect(cleanAddressWords({ ...at, landmark: 'Sb' }, true)).toEqual({ ...at, landmark: 'Sb' });
    expect(cleanAddressWords({ ...at, area_tag: 'A' }, true)).toEqual({ ...at, area_tag: 'Map pin' });
  });
});
