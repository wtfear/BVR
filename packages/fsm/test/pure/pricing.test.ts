// PRD §2 (PRD:L29-115) pricing + GST, BD-05 (NULL free threshold = always charge), BD-R28 (generic bps
// formula), Invariant #4 (integer paise). The 9 worked examples are parsed from the PRD table itself.
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import prd from '../../../../docs/01_PRD.md?raw';
import { roundHalfUp, computePricing, type PricingInput, type ZonePricing } from '../../src/pure/index.js';

const ZONE: ZonePricing = { deliveryFeePaise: 2500, minOrderValuePaise: 14900, freeDeliveryAbovePaise: 39900 };
const LIMITS = { maxOrderValuePaise: 500000, maxCodOrderValuePaise: 150000 };
const input = (subtotal: number, gstMode: PricingInput['tax']['gstMode'], zone: ZonePricing = ZONE): PricingInput => ({
  lines: [{ unitPricePaise: subtotal, qty: 1, packagingFeePaise: 0 }], zone, limits: LIMITS, tax: { gstMode, gstRateBps: 500 },
});
const paise = (cell: string): number | null => {
  const m = /^\+?(\d+)\.(\d{2})$/.exec(cell.replace(/\*/g, '').trim());
  return m ? Number(m[1]) * 100 + Number(m[2]) : null;
};

function prdExamples() {
  const lines = prd.replace(/\r\n/g, '\n').split('\n');
  const s = lines.findIndex((l) => l.startsWith('### 2.3 Worked Integer-Paise Examples'));
  return lines.slice(s, s + 16).filter((l) => /^\| [A-Z]/.test(l) && !l.startsWith('| Scenario')).map((l) => {
    const c = l.split('|').slice(1, -1).map((x) => x.trim());
    return { name: c[0] as string, subtotal: paise(c[1] as string) as number, fee: paise(c[2] as string), mode: (c[4] as string).replace(/`/g, ''),
      taxable: paise(c[5] as string), cgst: paise(c[6] as string), sgst: paise(c[7] as string), roundOff: paise(c[8] as string),
      total: paise(c[9] as string), gate: c[10] as string };
  });
}

describe('roundHalfUp (PRD:L69-L73)', () => {
  it('rounds .5 up and stays integer', () => {
    expect([roundHalfUp(5, 10), roundHalfUp(4, 10), roundHalfUp(15, 10), roundHalfUp(87000, 105)]).toEqual([1, 0, 2, 829]);
  });
  it('property: equals exact BigInt half-up for every safe input (no float shortcut)', () => {
    fc.assert(fc.property(fc.integer({ min: -(2 ** 50), max: 2 ** 50 }), fc.integer({ min: 1, max: 2 ** 40 }), (n, d) => {
      const N = BigInt(n);
      const D = BigInt(d);
      const num = 2n * N + D;
      const den = 2n * D;
      const q = num / den - (num % den !== 0n && num < 0n ? 1n : 0n); // floor division
      return BigInt(roundHalfUp(n, d)) === q;
    }), { numRuns: 5000 });
    expect(roundHalfUp(2 ** 50 + 1, 2)).toBe(2 ** 49 + 1);
  });
  it('rejects non-integers, unsafe integers and non-positive denominators', () => {
    expect(() => roundHalfUp(1.5, 2)).toThrow();
    expect(() => roundHalfUp(1, 0)).toThrow();
    expect(() => roundHalfUp(Number.MAX_SAFE_INTEGER, 3)).toThrow();
  });
});

describe('PRD §2.3 worked examples (all 9 are fixtures, BD-R28)', () => {
  const ex = prdExamples();
  it('the PRD table has 9 rows (guards the parser)', () => expect(ex).toHaveLength(9));
  it.each(ex)('$name', (e) => {
    const r = computePricing(input(e.subtotal, e.mode as PricingInput['tax']['gstMode']));
    if (e.gate.includes('422 MOV')) {
      expect(r).toEqual({ ok: false, code: 'BELOW_MINIMUM_ORDER_VALUE' });
      return;
    }
    if (!r.ok) throw new Error(`unexpected gate ${r.code}`);
    const b = r.breakdown;
    expect([b.delivery_fee_paise, b.taxable_value_paise, b.cgst_paise, b.sgst_paise, b.round_off_paise, b.total_paise])
      .toEqual([e.fee, e.taxable, e.cgst, e.sgst, e.roundOff, e.total]);
    expect(r.codAllowed).toBe(!e.gate.includes('Prepaid-Only'));
    expect(r.invoiceType).toBe(e.gate.includes('BILL OF SUPPLY') ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE');
  });
});

describe('fees and gates', () => {
  it('BD-05: a NULL free-delivery threshold always charges the zone fee', () => {
    const r = computePricing(input(100000, 'INCLUSIVE', { ...ZONE, freeDeliveryAbovePaise: null }));
    expect(r.ok && r.breakdown.delivery_fee_paise).toBe(2500);
  });
  it('free delivery starts exactly at the threshold (>=)', () => {
    const fee = (s: number) => { const r = computePricing(input(s, 'INCLUSIVE')); return r.ok ? r.breakdown.delivery_fee_paise : -1; };
    expect([fee(39899), fee(39900)]).toEqual([2500, 0]);
  });
  it('MOV is checked against the subtotal before fees; zone MOV wins', () => {
    expect(computePricing(input(14899, 'INCLUSIVE')).ok).toBe(false);
    expect(computePricing(input(14900, 'INCLUSIVE')).ok).toBe(true);
    expect(computePricing(input(19900, 'INCLUSIVE', { ...ZONE, minOrderValuePaise: 20000 }))).toEqual({ ok: false, code: 'BELOW_MINIMUM_ORDER_VALUE' });
  });
  it('RT-14: total above ₹5,000 is rejected; exactly ₹5,000 passes', () => {
    expect(computePricing(input(500000, 'INCLUSIVE')).ok).toBe(true);
    expect(computePricing(input(500001, 'INCLUSIVE'))).toEqual({ ok: false, code: 'ORDER_VALUE_EXCEEDS_MAX' });
    // EXCLUSIVE adds GST on top, so the gate applies to the final total, not the subtotal.
    expect(computePricing(input(480000, 'EXCLUSIVE'))).toEqual({ ok: false, code: 'ORDER_VALUE_EXCEEDS_MAX' });
  });
  it('subtotal sums price × qty; packaging is per line × qty; fee still applies below the free threshold', () => {
    const r = computePricing({ ...input(0, 'COMPOSITION'), lines: [{ unitPricePaise: 12000, qty: 2, packagingFeePaise: 500 }, { unitPricePaise: 4500, qty: 1, packagingFeePaise: 0 }] });
    expect(r.ok && [r.breakdown.subtotal_paise, r.breakdown.packaging_fee_paise, r.breakdown.total_paise]).toEqual([28500, 1000, 32000]);
  });
  it('rejects empty carts and non-integer or non-positive money/qty inputs (Invariant #4)', () => {
    expect(() => computePricing({ ...input(20000, 'INCLUSIVE'), lines: [] })).toThrow();
    expect(() => computePricing(input(199.5, 'INCLUSIVE'))).toThrow();
    expect(() => computePricing({ ...input(20000, 'INCLUSIVE'), lines: [{ unitPricePaise: 20000, qty: 0, packagingFeePaise: 0 }] })).toThrow();
    expect(() => computePricing({ ...input(20000, 'INCLUSIVE'), tax: { gstMode: 'INCLUSIVE', gstRateBps: 5.5 } })).toThrow();
  });
});

describe('properties over random carts (PRD §2.2 rule 6)', () => {
  const arb = fc.record({
    lines: fc.array(fc.record({ unitPricePaise: fc.integer({ min: 1, max: 60000 }), qty: fc.integer({ min: 1, max: 9 }), packagingFeePaise: fc.integer({ min: 0, max: 2000 }) }), { minLength: 1, maxLength: 8 }),
    gstMode: fc.constantFrom('INCLUSIVE', 'EXCLUSIVE', 'COMPOSITION', 'UNREGISTERED' as const),
    bps: fc.constantFrom(500, 1200, 1800),
    fee: fc.integer({ min: 0, max: 10000 }),
    free: fc.option(fc.integer({ min: 0, max: 100000 }), { nil: null }),
  });
  it('taxable + cgst + sgst + round_off = total; 0 <= sgst - cgst <= 1; |round_off| <= 50; all integers', () => {
    fc.assert(fc.property(arb, (a) => {
      const r = computePricing({ lines: a.lines, zone: { deliveryFeePaise: a.fee, minOrderValuePaise: 0, freeDeliveryAbovePaise: a.free },
        limits: { maxOrderValuePaise: Number.MAX_SAFE_INTEGER, maxCodOrderValuePaise: 150000 }, tax: { gstMode: a.gstMode, gstRateBps: a.bps } });
      if (!r.ok) return false;
      const b = r.breakdown;
      const vals = Object.values(b).filter((v) => typeof v === 'number');
      return vals.every(Number.isSafeInteger)
        && b.taxable_value_paise + b.cgst_paise + b.sgst_paise + b.round_off_paise === b.total_paise
        && b.sgst_paise - b.cgst_paise >= 0 && b.sgst_paise - b.cgst_paise <= 1
        && Math.abs(b.round_off_paise) <= 50
        && (b.gst_mode === 'EXCLUSIVE' ? b.total_paise % 100 === 0 : b.round_off_paise === 0)
        && (b.gst_mode === 'COMPOSITION' || b.gst_mode === 'UNREGISTERED' ? b.cgst_paise + b.sgst_paise === 0 : true)
        && r.codAllowed === (b.total_paise <= 150000);
    }), { numRuns: 2000 });
  });
});

// Mutation run 2026-12-20 (Stryker): input guards of the money path that no test had reached (BD-140, BD-R28).
describe('computePricing refuses broken inputs instead of pricing them', () => {
  const ok = input(20_000, 'EXCLUSIVE');
  it('an empty cart', () => {
    expect(() => computePricing({ ...ok, lines: [] })).toThrow('cart is empty');
  });
  it('a GST rate outside 0..100% or not a whole basis point; both ends are allowed', () => {
    for (const bad of [-1, 10_001, 2.5, Number.NaN]) expect(() => computePricing({ ...ok, tax: { gstMode: 'EXCLUSIVE', gstRateBps: bad } }), String(bad)).toThrow(/bad gstRateBps/);
    expect(computePricing({ ...ok, tax: { gstMode: 'EXCLUSIVE', gstRateBps: 0 } }).ok).toBe(true);
    expect(computePricing({ ...ok, tax: { gstMode: 'EXCLUSIVE', gstRateBps: 10_000 } }).ok).toBe(true);
  });
  it('a broken free-delivery threshold, and an order so large that GST maths would lose precision', () => {
    expect(() => computePricing({ ...ok, zone: { ...ZONE, freeDeliveryAbovePaise: -1 } })).toThrow(/freeDeliveryAbovePaise/);
    const huge = { ...ok, lines: [{ unitPricePaise: 2 ** 45, qty: 1, packagingFeePaise: 0 }], limits: { maxOrderValuePaise: 2 ** 50, maxCodOrderValuePaise: 2 ** 50 } };
    expect(() => computePricing(huge)).toThrow(/gross/);
  });
});
