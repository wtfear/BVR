// BD-51(b), owner lock 2026-12-11: the RADIUS zone shape in delivery_zones.geojson. GeoJSON has no circle type,
// so a RADIUS zone is a Point Feature with the radius in properties. Positions are RFC 7946 §3.1.1 [lng, lat].
// Slice 2's zone check and Admin POST/PATCH /api/admin/zones(/:id) (ROUTE_MANIFEST #65/#66) validate through this
// schema and read radius_m from the row: it is admin-editable data, never a constant in app code.
// Gap-fill bounds (BD-51 b): the centre must lie in India's bounding box (also catches a swapped [lat, lng]);
// radius 100 m to 25 km, whole metres.
import { z } from 'zod';

export const ZONE_RADIUS_M_MIN = 100;
export const ZONE_RADIUS_M_MAX = 25_000;

export const RadiusZoneGeojsonSchema = z.strictObject({
  type: z.literal('Feature'),
  geometry: z.strictObject({
    type: z.literal('Point'),
    coordinates: z.tuple([z.number().min(68).max(98), z.number().min(6).max(38)]), // [lng, lat]
  }),
  properties: z.strictObject({
    radius_m: z.number().int().min(ZONE_RADIUS_M_MIN).max(ZONE_RADIUS_M_MAX),
  }),
});
export type RadiusZoneGeojson = z.infer<typeof RadiusZoneGeojsonSchema>;
