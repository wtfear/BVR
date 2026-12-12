// Delivery zones #65, #66 and A-6 (Slice 2.14a, BD-82): API:L217-L218; PRD §2; BD-53 (b): only RADIUS zones have a
// checked shape. updated_at moves on every edit, so a checkout checked against the old zone is checked again (BD-68).
import { uuidv7 } from 'uuidv7';
import { sql, type DB, type Kysely } from '@bvr/db';
import { AdminIdParamsSchema, ZoneCreateBodySchema, ZonePatchBodySchema, type AdminZone } from '@bvr/contracts';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';
import { assign } from './adminSql.js';

const COLUMNS = sql`id::text AS id, name, zone_type, geojson, delivery_fee_paise, min_order_value_paise, free_delivery_above_paise, est_delivery_min,
  allow_manual_verify, is_active, updated_at`;
type Row = Omit<AdminZone, 'updated_at'> & { updated_at: Date };
const view = (r: Row): AdminZone => ({ ...r, updated_at: r.updated_at.toISOString() });

export function registerAdminZoneRoutes(routes: Registry, { db }: { db: Kysely<DB> }): void {
  routes.register('A-6', { handler: async (_req, reply) => {
    void reply.header('cache-control', 'no-store');
    return { zones: (await sql<Row>`SELECT ${COLUMNS} FROM delivery_zones ORDER BY name, id`.execute(db)).rows.map(view) };
  } });
  routes.register(65, { handler: async (req, reply) => {
    const z = ZoneCreateBodySchema.parse(req.body);
    const r = await sql<Row>`
      INSERT INTO delivery_zones (id, name, zone_type, geojson, delivery_fee_paise, min_order_value_paise, free_delivery_above_paise, est_delivery_min, allow_manual_verify, is_active, updated_by)
      VALUES (${uuidv7()}::uuid, ${z.name}, ${z.zone_type}, ${JSON.stringify(z.geojson)}::jsonb, ${z.delivery_fee_paise}, ${z.min_order_value_paise}, ${z.free_delivery_above_paise},
              ${z.est_delivery_min}, ${z.allow_manual_verify}, ${z.is_active}, ${req.staff!.id}::uuid)
      RETURNING ${COLUMNS}`.execute(db);
    return reply.code(201).send(view(r.rows[0]!));
  } });
  routes.register(66, { handler: async (req) => {
    const { id } = AdminIdParamsSchema.parse(req.params);
    const b = ZonePatchBodySchema.parse(req.body);
    const r = await sql<Row>`UPDATE delivery_zones SET ${assign(b)}, updated_by = ${req.staff!.id}::uuid, updated_at = now() WHERE id = ${id}::uuid RETURNING ${COLUMNS}`.execute(db);
    if (!r.rows[0]) throw new ApiError('NOT_FOUND');
    return view(r.rows[0]);
  } });
}
