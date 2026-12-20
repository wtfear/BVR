// Group A checkout DTO gap-fills (API §4.1 L138–L140, BD-67): strict bodies, no client-side prices.
import { describe, it, expect } from 'vitest';
import { AddressInputSchema, CartBodySchema, DetailsBodySchema, MAX_CART_LINES, MAX_LINE_QTY } from '../src/index.js';

const V = '019b0000-0000-7000-8000-000000000001';
const W = '019b0000-0000-7000-8000-000000000002';
const addr = { label: 'Home', house_no: '4-2', colony_or_street: 'Ramagiri', landmark: 'SBI Main', area_tag: 'Ramagiri' };

describe('CartBodySchema (#5)', () => {
  it('accepts variant ids with integer quantities and an optional note', () => {
    expect(CartBodySchema.parse({ items: [{ variant_id: V, qty: 2 }], special_instructions: 'less spicy' })).toEqual({ items: [{ variant_id: V, qty: 2 }], special_instructions: 'less spicy' });
  });
  it.each([
    ['a client price', { items: [{ variant_id: V, qty: 1, unit_price_paise: 1 }] }],
    ['an empty cart', { items: [] }],
    ['qty 0', { items: [{ variant_id: V, qty: 0 }] }],
    ['fractional qty', { items: [{ variant_id: V, qty: 1.5 }] }],
    [`qty above ${MAX_LINE_QTY}`, { items: [{ variant_id: V, qty: MAX_LINE_QTY + 1 }] }],
    ['a duplicate variant (case-insensitive)', { items: [{ variant_id: V, qty: 1 }, { variant_id: V.toUpperCase(), qty: 1 }] }],
    [`more than ${MAX_CART_LINES} lines`, { items: Array.from({ length: MAX_CART_LINES + 1 }, (_, i) => ({ variant_id: `019b0000-0000-7000-8000-${String(i).padStart(12, '0')}`, qty: 1 })) }],
    ['a 151-character note', { items: [{ variant_id: V, qty: 1 }], special_instructions: 'x'.repeat(151) }],
    ['an ESC byte in the note', { items: [{ variant_id: V, qty: 1 }], special_instructions: 'a\x1bb' }],
    ['an unknown key', { items: [{ variant_id: V, qty: 1 }], zone_id: W }],
  ])('refuses %s', (_n, body) => { expect(CartBodySchema.safeParse(body).success).toBe(false); });
});

describe('AddressInputSchema / DetailsBodySchema (#6, PRD §4.1)', () => {
  // BD-138 f (owner, 19 Dec 2026): a map pin (GPS or a pasted map link) makes the words optional; without one the PRD minimums stay.
  it('with a map pin the address words may be empty; without one they are still required', () => {
    const blank = { label: 'Home', house_no: '', colony_or_street: '', landmark: '', area_tag: '' };
    expect(AddressInputSchema.safeParse({ ...blank, lat: 17.05, lng: 79.26 }).success).toBe(true);
    expect(AddressInputSchema.safeParse(blank).success).toBe(false);
    expect(AddressInputSchema.safeParse({ ...addr, landmark: 'ab', lat: 17.05, lng: 79.26 }).success).toBe(true);
    const r = AddressInputSchema.safeParse({ ...addr, landmark: 'ab' });
    expect(r.success ? [] : r.error.issues.map((i) => i.path.join('.'))).toEqual(['landmark']);
    expect(AddressInputSchema.safeParse({ ...blank, house_no: 'x'.repeat(41), lat: 17.05, lng: 79.26 }).success).toBe(false);
  });

  it('lat and lng are optional but travel together', () => {
    expect(AddressInputSchema.safeParse(addr).success).toBe(true);
    expect(AddressInputSchema.safeParse({ ...addr, lat: 17.05, lng: 79.26 }).success).toBe(true);
    expect(AddressInputSchema.safeParse({ ...addr, lat: 17.05 }).success).toBe(false);
    expect(AddressInputSchema.safeParse({ ...addr, lng: 79.26 }).success).toBe(false);
  });
  it('the client never sets the address id or zone', () => {
    expect(AddressInputSchema.safeParse({ ...addr, zone_id: W }).success).toBe(false);
    expect(AddressInputSchema.safeParse({ ...addr, id: W }).success).toBe(false);
  });
  it('landmark is mandatory (3..80) and the label is an enum', () => {
    expect(AddressInputSchema.safeParse({ ...addr, landmark: 'ab' }).success).toBe(false);
    expect(AddressInputSchema.safeParse({ ...addr, landmark: 'x'.repeat(81) }).success).toBe(false);
    expect(AddressInputSchema.safeParse({ ...addr, label: 'Office' }).success).toBe(false);
  });
  it('normalizes the phone (PRD §4.2) and keeps dpdp_consent a boolean the machine guards', () => {
    const b = DetailsBodySchema.parse({ customer_name: 'Ravi', phone: '098480 12345', address: addr, dpdp_consent: false, dpdp_consent_version: 'v1.0' });
    expect(b.phone).toBe('+919848012345');
    expect(b.dpdp_consent).toBe(false);
    expect(DetailsBodySchema.safeParse({ ...b, phone: '9848012345', dpdp_consent_version: 'v1 0' }).success).toBe(false);
    expect(DetailsBodySchema.safeParse({ ...b, phone: '9848012345', customer_name: 'x'.repeat(61) }).success).toBe(false);
  });
});

// Mutation run 2026-12-20 (Stryker): the pin needs both halves, and the word minimums are inclusive (BD-138 f, PRD §4.1).
describe('AddressInputSchema edges', () => {
  const at = { label: 'Home', house_no: '4', colony_or_street: 'Abc', landmark: 'Sbi', area_tag: 'Ab' };
  it('a latitude without a longitude (or the other way) is refused, on the lat field', () => {
    for (const half of [{ lat: 17.05 }, { lng: 79.26 }]) {
      const r = AddressInputSchema.safeParse({ ...at, ...half });
      expect(r.success).toBe(false);
      expect(r.error!.issues.some((i) => i.path[0] === 'lat' && i.message === 'lat and lng go together')).toBe(true);
    }
  });
  it('accepts each word at exactly its minimum; one short is refused on that field', () => {
    expect(AddressInputSchema.safeParse(at).success).toBe(true);
    const r = AddressInputSchema.safeParse({ ...at, colony_or_street: 'Ab ' });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.path[0])).toEqual(['colony_or_street']);
  });
});
