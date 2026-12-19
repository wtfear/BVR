// API §5 DTOs (verbatim), PRD §4.1 address, BD-08.1-3 customer DTOs, and the zod-free types entry (BD-33).
import { describe, it, expect } from 'vitest';
import pkgJson from '../package.json?raw';
import {
  ShiftSettlementInputSchema, PricingBreakdownSchema, AddressRecordSchema, CustomerMeResponseSchema, CustomerOrdersQuerySchema,
  CustomerOrdersResponseSchema, MAP_PIN_AREA,
} from '../src/index.js';

describe('API §5 DTOs', () => {
  it('ShiftSettlementInput requires a discrepancy note only when amounts differ', () => {
    const rider = '019b0000-0000-7000-8000-000000000001';
    expect(ShiftSettlementInputSchema.safeParse({ rider_id: rider, expected_paise: 100, actual_collected_paise: 100 }).success).toBe(true);
    expect(ShiftSettlementInputSchema.safeParse({ rider_id: rider, expected_paise: 100, actual_collected_paise: 90 }).success).toBe(false);
    expect(ShiftSettlementInputSchema.safeParse({ rider_id: rider, expected_paise: 100, actual_collected_paise: 90, discrepancy_note: 'short' }).success).toBe(true);
  });
  it('PricingBreakdown: integer paise only, round-off within ±50', () => {
    const p = { subtotal_paise: 19048, packaging_fee_paise: 0, delivery_fee_paise: 0, taxable_value_paise: 19048, cgst_paise: 476,
      sgst_paise: 476, round_off_paise: 0, total_paise: 20000, gst_mode: 'INCLUSIVE' };
    expect(PricingBreakdownSchema.parse(p)).toEqual(p);
    expect(PricingBreakdownSchema.safeParse({ ...p, total_paise: 200.5 }).success).toBe(false);
    expect(PricingBreakdownSchema.safeParse({ ...p, round_off_paise: 51 }).success).toBe(false);
  });
});

describe('PRD §4.1 address + BD-08.1-3', () => {
  const addr = { id: '019b0000-0000-7000-8000-000000000001', label: 'Home', house_no: 'H.No 4-2-118', colony_or_street: 'Prakasham Bazar, Ramagiri',
    landmark: 'Opposite SBI Main Branch', area_tag: 'Ramagiri', zone_id: '019b0000-0000-7000-8000-000000000002', lat: 17.0575, lng: 79.2684 };
  it('accepts the PRD example; enforces label set and length bounds; lat/lng optional', () => {
    expect(AddressRecordSchema.parse(addr)).toEqual(addr);
    const { lat: _lat, lng: _lng, ...noGps } = addr;
    expect(AddressRecordSchema.safeParse(noGps).success).toBe(true);
    expect(AddressRecordSchema.safeParse({ ...addr, label: 'Office' }).success).toBe(false);
    expect(AddressRecordSchema.safeParse({ ...noGps, landmark: 'ab' }).success).toBe(false); // no pin: the PRD minimum stands
    expect(AddressRecordSchema.safeParse({ ...addr, house_no: 'x'.repeat(41) }).success).toBe(false);
    // BD-138 f: a saved address with a pin may have no words; it always has an area to show (MAP_PIN_AREA when none was typed)
    const pinOnly = { ...addr, house_no: '', colony_or_street: '', landmark: '', area_tag: MAP_PIN_AREA };
    expect(AddressRecordSchema.safeParse(pinOnly).success).toBe(true);
    expect(AddressRecordSchema.safeParse({ ...pinOnly, area_tag: '' }).success).toBe(false);
    expect(AddressRecordSchema.safeParse({ ...noGps, landmark: '' }).success).toBe(false);
  });
  it('BD-08.1 /customer/me: phone is masked, at most 3 addresses, no extra fields', () => {
    const me = { customer_id: addr.id, name: 'Ramesh', phone_masked: '+91******8002', saved_addresses: [addr], cod_eligible: true };
    expect(CustomerMeResponseSchema.parse(me)).toEqual(me);
    expect(CustomerMeResponseSchema.safeParse({ ...me, phone_masked: '+919848000002' }).success).toBe(false);
    expect(CustomerMeResponseSchema.safeParse({ ...me, saved_addresses: [addr, addr, addr, addr] }).success).toBe(false);
    expect(CustomerMeResponseSchema.safeParse({ ...me, phone_e164: '+919848000002' }).success).toBe(false);
  });
  it('BD-08.2 /customer/orders: limit 1..20 (default 20); items carry no address or PIN', () => {
    expect(CustomerOrdersQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(CustomerOrdersQuerySchema.safeParse({ limit: '21' }).success).toBe(false);
    expect(CustomerOrdersQuerySchema.parse({ limit: '5', cursor: 'abc' })).toEqual({ limit: 5, cursor: 'abc' });
    const item = { order_id: addr.id, display_code: 'NLG-261210-001', created_at: '2026-12-10T12:00:00+05:30', public_stage: 'OUT_FOR_DELIVERY', total_paise: 20000, payment_mode: 'COD' };
    expect(CustomerOrdersResponseSchema.parse({ items: [item], next_cursor: null }).items).toHaveLength(1);
    expect(CustomerOrdersResponseSchema.safeParse({ items: [{ ...item, delivery_pin: '1234' }], next_cursor: null }).success).toBe(false);
  });
});

describe('@bvr/contracts/types entry (BD-33): zod-free for the customer bundle', () => {
  const SRC = import.meta.glob<string>('../src/*.ts', { query: '?raw', import: 'default', eager: true });
  const src = (f: string): string => {
    const text = SRC[`../src/${f}`];
    if (text === undefined) throw new Error(`missing ../src/${f}`);
    return text;
  };
  it('is exported as ./types', () => {
    const pkg = JSON.parse(pkgJson) as { exports: Record<string, unknown> };
    expect(pkg.exports).toHaveProperty('./types');
  });
  it('re-exports values only from zod-free modules; anything from a zod module is `export type`', () => {
    const t = src('types.ts');
    const valueFrom = [...t.matchAll(/^export \{[^}]*\} from '\.\/(\w+)\.js';/gm)].map((m) => m[1] as string);
    expect(valueFrom.length).toBeGreaterThan(0);
    for (const mod of valueFrom) expect(src(`${mod}.ts`), mod).not.toMatch(/from 'zod'/);
    expect(t).not.toMatch(/from 'zod'/);
  });
});
