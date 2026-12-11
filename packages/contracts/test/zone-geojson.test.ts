// BD-51(b): the RADIUS zone shape, RFC 7946 §3.1.1 position order [lng, lat]. Slice 2's zone check and
// Admin POST/PATCH /api/admin/zones(/:id) (ROUTE_MANIFEST #65/#66) validate through this schema; radius_m is data.
import { describe, it, expect } from 'vitest';
import { RadiusZoneGeojsonSchema } from '../src/index.js';

const seed = { type: 'Feature', geometry: { type: 'Point', coordinates: [79.2684, 17.0575] }, properties: { radius_m: 5000 } };
const ok = (v: unknown) => RadiusZoneGeojsonSchema.safeParse(v).success;
const withRadius = (r: unknown) => ({ ...seed, properties: { radius_m: r } });

describe('RADIUS zone GeoJSON (BD-51 b)', () => {
  it('accepts the seeded Nalgonda shape and any admin-chosen radius in range', () => {
    expect(ok(seed)).toBe(true);
    for (const r of [100, 3500, 5000, 12_000, 25_000]) expect(ok(withRadius(r))).toBe(true);
  });
  it('refuses [lat, lng] order: the swapped Nalgonda point falls outside India', () => {
    expect(ok({ ...seed, geometry: { type: 'Point', coordinates: [17.0575, 79.2684] } })).toBe(false);
  });
  it.each([[0], [-1], [99], [25_001], [5000.5], ['5000'], [null]])('refuses radius_m %s', (r) => {
    expect(ok(withRadius(r))).toBe(false);
  });
  it('refuses other shapes and extra fields', () => {
    expect(ok({ ...seed, type: 'Point' })).toBe(false);
    expect(ok({ ...seed, geometry: { type: 'Polygon', coordinates: [79.2684, 17.0575] } })).toBe(false);
    expect(ok({ ...seed, geometry: { type: 'Point', coordinates: [79.2684, 17.0575, 10] } })).toBe(false);
    expect(ok({ ...seed, properties: { radius_m: 5000, radius_km: 5 } })).toBe(false);
    expect(ok({ ...seed, extra: 1 })).toBe(false);
  });
});
