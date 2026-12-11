// Zone check (BD-51 b, BD-67): haversine against radius_m from the row; malformed rows never match; no pin → only
// a manual-verify zone; a pin known to be outside is never rescued.
import { describe, it, expect } from 'vitest';
import { checkZone, haversineM, type ZoneRow } from '../../src/checkout/catalog.js';

const zone = (over: Partial<ZoneRow> & { centre?: [number, number]; radius?: number } = {}): ZoneRow => ({
  id: over.id ?? 'z1', name: over.name ?? 'Core', zone_type: over.zone_type ?? 'RADIUS', allow_manual_verify: over.allow_manual_verify ?? false,
  geojson: 'geojson' in over ? over.geojson : { type: 'Feature', geometry: { type: 'Point', coordinates: over.centre ?? [79.2684, 17.0575] }, properties: { radius_m: over.radius ?? 5000 } },
  delivery_fee_paise: 2500, min_order_value_paise: 14900, free_delivery_above_paise: 39900, est_delivery_min: 20,
});
const C = { lat: 17.0575, lng: 79.2684 };

describe('haversineM', () => {
  it('0 at the same point; 1° of latitude ≈ 111.2 km; symmetric', () => {
    expect(haversineM(C, C)).toBe(0);
    expect(haversineM({ lat: 17, lng: 79 }, { lat: 18, lng: 79 })).toBeCloseTo(111_195, -1);
    expect(haversineM(C, { lat: 17.1, lng: 79.3 })).toBeCloseTo(haversineM({ lat: 17.1, lng: 79.3 }, C), 6);
  });
});

describe('checkZone', () => {
  it('inside when distance <= radius_m (boundary inclusive), outside just beyond', () => {
    const d = haversineM(C, { lat: 17.0665, lng: 79.2684 });
    expect(checkZone([zone({ radius: Math.ceil(d) })], { lat: 17.0665, lng: 79.2684 })).toMatchObject({ insideZone: true, manualVerifyAllowed: false });
    expect(checkZone([zone({ radius: Math.floor(d) })], { lat: 17.0665, lng: 79.2684 })).toMatchObject({ zone: null, insideZone: false });
  });
  it('picks the nearest covering zone', () => {
    const z = checkZone([zone({ id: 'far', centre: [79.30, 17.0575], radius: 10_000 }), zone({ id: 'near', radius: 10_000 })], C);
    expect(z.zone?.id).toBe('near');
  });
  it('skips rows that fail RadiusZoneGeojsonSchema or are not RADIUS', () => {
    expect(checkZone([zone({ centre: [17.0575, 79.2684] })], C).zone).toBeNull(); // swapped
    expect(checkZone([zone({ geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [79.2684, 17.0575] }, properties: { radius_m: 50 } } })], C).zone).toBeNull();
    expect(checkZone([zone({ zone_type: 'POLYGON' })], C).zone).toBeNull();
    expect(checkZone([zone({ geojson: null })], C).zone).toBeNull();
  });
  it('no pin: only a manual-verify zone accepts, the first in list order', () => {
    expect(checkZone([zone()], null)).toEqual({ zone: null, insideZone: false, manualVerifyAllowed: false });
    const z = checkZone([zone({ id: 'a' }), zone({ id: 'b', allow_manual_verify: true }), zone({ id: 'c', allow_manual_verify: true })], null);
    expect(z).toMatchObject({ insideZone: false, manualVerifyAllowed: true });
    expect(z.zone?.id).toBe('b');
  });
  it('a pin outside every zone is never rescued by a manual-verify zone', () => {
    expect(checkZone([zone({ allow_manual_verify: true })], { lat: 17.3275, lng: 79.2684 })).toEqual({ zone: null, insideZone: false, manualVerifyAllowed: false });
  });
});
