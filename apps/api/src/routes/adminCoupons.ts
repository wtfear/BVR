// Coupon codes for the Admin (BD-159, BD-08.17): A-32 list, A-33 create, A-34 change. A code is never deleted (old
// bills name it): the Admin switches it off. The code itself cannot change once made; make a new one instead.
// BD-160: a code may be for chosen dishes only (applies_to DISHES + coupon_dishes rows, replaced whole on each save).
import { sql, type DB, type Kysely } from '@bvr/db';
import { couponUseCounts } from '@bvr/fsm';
import { AdminCouponBodySchema, AdminIdParamsSchema, type AdminCoupon, type AdminCouponBody } from '@bvr/contracts';
import { uuidv7 } from 'uuidv7';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';
import { assertDishes } from './adminDishOffers.js';

interface Row {
  id: string; code: string; kind: 'FLAT' | 'PERCENT'; amount_paise: number | null; percent_bps: number | null; max_discount_paise: number | null;
  min_subtotal_paise: number; starts_at: Date; ends_at: Date; total_limit: number | null; per_phone_limit: number; first_order_only: boolean; enabled: boolean; created_at: Date;
  applies_to: 'ALL_FOOD' | 'DISHES';
}
type Dish = AdminCoupon['dishes'][number];
const COLS = sql`id::text AS id, code, kind, amount_paise, percent_bps, max_discount_paise, min_subtotal_paise, starts_at, ends_at, total_limit,
                 per_phone_limit, first_order_only, enabled, created_at, applies_to`;
const view = (r: Row, used: number, dishes: readonly Dish[]): AdminCoupon => ({
  ...r, dishes: [...dishes], starts_at: r.starts_at.toISOString(), ends_at: r.ends_at.toISOString(), created_at: r.created_at.toISOString(), used_count: used,
});
const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === '23505';
const isForeignKeyViolation = (e: unknown) => (e as { code?: string } | null)?.code === '23503';

async function dishesOf(x: Kysely<DB>, ids: readonly string[]): Promise<Map<string, Dish[]>> {
  const out = new Map<string, Dish[]>();
  if (ids.length === 0) return out;
  for (const r of (await sql<{ coupon_id: string; menu_item_id: string; variant_id: string | null }>`
    SELECT coupon_id::text AS coupon_id, menu_item_id::text AS menu_item_id, variant_id::text AS variant_id FROM coupon_dishes
     WHERE coupon_id = ANY(${[...ids]}::uuid[]) ORDER BY coupon_id, menu_item_id, variant_id NULLS FIRST`.execute(x)).rows) {
    const l = out.get(r.coupon_id) ?? [];
    l.push({ menu_item_id: r.menu_item_id, variant_id: r.variant_id });
    out.set(r.coupon_id, l);
  }
  return out;
}

export function registerAdminCouponRoutes(routes: Registry, { db }: { db: Kysely<DB> }): void {
  routes.register('A-32', { handler: async () => {
    const [rows, used] = [(await sql<Row>`SELECT ${COLS} FROM coupons ORDER BY enabled DESC, ends_at DESC, code`.execute(db)).rows, await couponUseCounts(db)];
    const dishes = await dishesOf(db, rows.map((r) => r.id));
    return { coupons: rows.map((r) => view(r, used.get(r.id) ?? 0, dishes.get(r.id) ?? [])) };
  } });

  const write = async (b: AdminCouponBody, id: string | null, staffId: string): Promise<Row> => {
    try {
      return await db.transaction().execute(async (t) => {
      await assertDishes(t, b.dishes, "dishes");
      const r = id === null
        ? await sql<Row>`INSERT INTO coupons (id, code, kind, amount_paise, percent_bps, max_discount_paise, min_subtotal_paise, starts_at, ends_at,
                                              total_limit, per_phone_limit, first_order_only, enabled, created_by, applies_to)
                         VALUES (${uuidv7()}::uuid, ${b.code}, ${b.kind}, ${b.amount_paise}, ${b.percent_bps}, ${b.max_discount_paise}, ${b.min_subtotal_paise},
                                 ${b.starts_at}::timestamptz, ${b.ends_at}::timestamptz, ${b.total_limit}, ${b.per_phone_limit}, ${b.first_order_only}, ${b.enabled},
                                 ${staffId}::uuid, ${b.applies_to}) RETURNING ${COLS}`.execute(t)
        : await sql<Row>`UPDATE coupons SET kind = ${b.kind}, amount_paise = ${b.amount_paise}, percent_bps = ${b.percent_bps}, max_discount_paise = ${b.max_discount_paise},
                           min_subtotal_paise = ${b.min_subtotal_paise}, starts_at = ${b.starts_at}::timestamptz, ends_at = ${b.ends_at}::timestamptz,
                           total_limit = ${b.total_limit}, per_phone_limit = ${b.per_phone_limit}, first_order_only = ${b.first_order_only}, enabled = ${b.enabled},
                           applies_to = ${b.applies_to}, updated_at = now()
                         WHERE id = ${id}::uuid AND code = ${b.code} RETURNING ${COLS}`.execute(t);
      const row = r.rows[0];
      if (!row) throw new ApiError('NOT_FOUND');
      // BD-160 c: the dish list is replaced whole; the same dish twice is one row
      await sql`DELETE FROM coupon_dishes WHERE coupon_id = ${row.id}::uuid`.execute(t);
      for (const d of b.dishes) {
        await sql`INSERT INTO coupon_dishes (id, coupon_id, menu_item_id, variant_id) VALUES (${uuidv7()}::uuid, ${row.id}::uuid, ${d.menu_item_id}::uuid, ${d.variant_id}::uuid)
                  ON CONFLICT DO NOTHING`.execute(t);
      }
      return row;
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ApiError('VALIDATION_ERROR', { details: { fields: ['code'], reason: 'CODE_TAKEN' } });
      if (isForeignKeyViolation(e)) throw new ApiError('VALIDATION_ERROR', { details: { fields: ['dishes'], reason: 'UNKNOWN_DISH' } });
      throw e;
    }
  };

  routes.register('A-33', { handler: async (req, reply) => {
    const row = await write(AdminCouponBodySchema.parse(req.body), null, req.staff!.id);
    req.log.info({ staff_id: req.staff!.id, coupon_id: row.id, code: row.code }, 'coupon created');
    void reply.code(201);
    return view(row, 0, (await dishesOf(db, [row.id])).get(row.id) ?? []);
  } });

  routes.register('A-34', { handler: async (req) => {
    const { id } = AdminIdParamsSchema.parse(req.params);
    const row = await write(AdminCouponBodySchema.parse(req.body), id, req.staff!.id);
    req.log.info({ staff_id: req.staff!.id, coupon_id: row.id, enabled: row.enabled }, 'coupon changed');
    return view(row, (await couponUseCounts(db)).get(row.id) ?? 0, (await dishesOf(db, [row.id])).get(row.id) ?? []);
  } });
}
