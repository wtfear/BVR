// Dish price cuts for the Admin (BD-160, BD-08.18): A-35 list, A-36 create, A-37 change. An offer is never deleted
// (frozen order lines name it): the Admin switches it off. Paid online only; the cut is worked out at checkout.
import { sql, type DB, type Kysely } from '@bvr/db';
import { AdminDishOfferBodySchema, AdminIdParamsSchema, type AdminDishOffer, type AdminDishOfferBody } from '@bvr/contracts';
import { uuidv7 } from 'uuidv7';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';

interface Row {
  id: string; menu_item_id: string; variant_id: string | null; kind: 'FLAT' | 'PERCENT'; amount_paise: number | null; percent_bps: number | null;
  max_plates: number | null; starts_at: Date; ends_at: Date; enabled: boolean; created_at: Date; dish_name: string; variant_label: string | null; used_count: number;
}
// used_count: placed orders whose frozen lines carry this offer (BD-160 i), cancelled ones included (money was taken)
const SELECT = sql`
  SELECT o.id::text AS id, o.menu_item_id::text AS menu_item_id, o.variant_id::text AS variant_id, o.kind, o.amount_paise, o.percent_bps, o.max_plates,
         o.starts_at, o.ends_at, o.enabled, o.created_at, i.name AS dish_name, v.label AS variant_label,
         (SELECT count(*)::int FROM orders r WHERE r.offer_discount_paise > 0
             AND r.items_snapshot_json @> jsonb_build_array(jsonb_build_object('offer_id', o.id::text))) AS used_count
    FROM dish_offers o JOIN menu_items i ON i.id = o.menu_item_id LEFT JOIN menu_item_variants v ON v.id = o.variant_id`;
const view = (r: Row): AdminDishOffer => ({
  ...r, starts_at: r.starts_at.toISOString(), ends_at: r.ends_at.toISOString(), created_at: r.created_at.toISOString(),
});

/** BD-160: every chosen dish exists and a chosen portion belongs to its dish (else 422 VALIDATION_ERROR UNKNOWN_DISH). */
export async function assertDishes(x: Kysely<DB>, dishes: ReadonlyArray<{ menu_item_id: string; variant_id: string | null }>, field: string): Promise<void> {
  for (const d of dishes) {
    const ok = (await sql<{ ok: boolean }>`
      SELECT true AS ok FROM menu_items i
       WHERE i.id = ${d.menu_item_id}::uuid
         AND (${d.variant_id}::uuid IS NULL OR EXISTS (SELECT 1 FROM menu_item_variants v WHERE v.id = ${d.variant_id}::uuid AND v.menu_item_id = i.id))`.execute(x)).rows.length > 0;
    if (!ok) throw new ApiError('VALIDATION_ERROR', { details: { fields: [field], reason: 'UNKNOWN_DISH' } });
  }
}

export function registerAdminDishOfferRoutes(routes: Registry, { db }: { db: Kysely<DB> }): void {
  const one = async (id: string): Promise<AdminDishOffer> => {
    const r = (await sql<Row>`${SELECT} WHERE o.id = ${id}::uuid`.execute(db)).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    return view(r);
  };

  routes.register('A-35', { handler: async () => ({
    offers: (await sql<Row>`${SELECT} ORDER BY o.enabled DESC, o.ends_at DESC, i.name, o.id`.execute(db)).rows.map(view),
  }) });

  const write = async (b: AdminDishOfferBody, id: string | null, staffId: string): Promise<string> => {
    await assertDishes(db, [{ menu_item_id: b.menu_item_id, variant_id: b.variant_id }], 'menu_item_id');
    const r = id === null
      ? await sql<{ id: string }>`
          INSERT INTO dish_offers (id, menu_item_id, variant_id, kind, amount_paise, percent_bps, max_plates, starts_at, ends_at, enabled, created_by)
          VALUES (${uuidv7()}::uuid, ${b.menu_item_id}::uuid, ${b.variant_id}::uuid, ${b.kind}, ${b.amount_paise}, ${b.percent_bps}, ${b.max_plates},
                  ${b.starts_at}::timestamptz, ${b.ends_at}::timestamptz, ${b.enabled}, ${staffId}::uuid)
          RETURNING id::text AS id`.execute(db)
      : await sql<{ id: string }>`
          UPDATE dish_offers SET menu_item_id = ${b.menu_item_id}::uuid, variant_id = ${b.variant_id}::uuid, kind = ${b.kind}, amount_paise = ${b.amount_paise},
                 percent_bps = ${b.percent_bps}, max_plates = ${b.max_plates}, starts_at = ${b.starts_at}::timestamptz, ends_at = ${b.ends_at}::timestamptz,
                 enabled = ${b.enabled}, updated_at = now()
           WHERE id = ${id}::uuid RETURNING id::text AS id`.execute(db);
    const row = r.rows[0];
    if (!row) throw new ApiError('NOT_FOUND');
    return row.id;
  };

  routes.register('A-36', { handler: async (req, reply) => {
    const id = await write(AdminDishOfferBodySchema.parse(req.body), null, req.staff!.id);
    req.log.info({ staff_id: req.staff!.id, dish_offer_id: id }, 'dish offer created');
    void reply.code(201);
    return one(id);
  } });

  routes.register('A-37', { handler: async (req) => {
    const { id } = AdminIdParamsSchema.parse(req.params);
    const body = AdminDishOfferBodySchema.parse(req.body);
    await write(body, id, req.staff!.id);
    req.log.info({ staff_id: req.staff!.id, dish_offer_id: id, enabled: body.enabled }, 'dish offer changed');
    return one(id);
  } });
}
