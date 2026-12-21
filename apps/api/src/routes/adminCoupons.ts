// Coupon codes for the Admin (BD-159, BD-08.17): A-32 list, A-33 create, A-34 change. A code is never deleted (old
// bills name it): the Admin switches it off. The code itself cannot change once made; make a new one instead.
import { sql, type DB, type Kysely } from '@bvr/db';
import { couponUseCounts } from '@bvr/fsm';
import { AdminCouponBodySchema, AdminIdParamsSchema, type AdminCoupon, type AdminCouponBody } from '@bvr/contracts';
import { uuidv7 } from 'uuidv7';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';

interface Row {
  id: string; code: string; kind: 'FLAT' | 'PERCENT'; amount_paise: number | null; percent_bps: number | null; max_discount_paise: number | null;
  min_subtotal_paise: number; starts_at: Date; ends_at: Date; total_limit: number | null; per_phone_limit: number; first_order_only: boolean; enabled: boolean; created_at: Date;
}
const COLS = sql`id::text AS id, code, kind, amount_paise, percent_bps, max_discount_paise, min_subtotal_paise, starts_at, ends_at, total_limit,
                 per_phone_limit, first_order_only, enabled, created_at`;
const view = (r: Row, used: number): AdminCoupon => ({
  ...r, starts_at: r.starts_at.toISOString(), ends_at: r.ends_at.toISOString(), created_at: r.created_at.toISOString(), used_count: used,
});
const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === '23505';

export function registerAdminCouponRoutes(routes: Registry, { db }: { db: Kysely<DB> }): void {
  routes.register('A-32', { handler: async () => {
    const [rows, used] = [(await sql<Row>`SELECT ${COLS} FROM coupons ORDER BY enabled DESC, ends_at DESC, code`.execute(db)).rows, await couponUseCounts(db)];
    return { coupons: rows.map((r) => view(r, used.get(r.id) ?? 0)) };
  } });

  const write = async (b: AdminCouponBody, id: string | null, staffId: string): Promise<Row> => {
    try {
      const r = id === null
        ? await sql<Row>`INSERT INTO coupons (id, code, kind, amount_paise, percent_bps, max_discount_paise, min_subtotal_paise, starts_at, ends_at,
                                              total_limit, per_phone_limit, first_order_only, enabled, created_by)
                         VALUES (${uuidv7()}::uuid, ${b.code}, ${b.kind}, ${b.amount_paise}, ${b.percent_bps}, ${b.max_discount_paise}, ${b.min_subtotal_paise},
                                 ${b.starts_at}::timestamptz, ${b.ends_at}::timestamptz, ${b.total_limit}, ${b.per_phone_limit}, ${b.first_order_only}, ${b.enabled},
                                 ${staffId}::uuid) RETURNING ${COLS}`.execute(db)
        : await sql<Row>`UPDATE coupons SET kind = ${b.kind}, amount_paise = ${b.amount_paise}, percent_bps = ${b.percent_bps}, max_discount_paise = ${b.max_discount_paise},
                           min_subtotal_paise = ${b.min_subtotal_paise}, starts_at = ${b.starts_at}::timestamptz, ends_at = ${b.ends_at}::timestamptz,
                           total_limit = ${b.total_limit}, per_phone_limit = ${b.per_phone_limit}, first_order_only = ${b.first_order_only}, enabled = ${b.enabled},
                           updated_at = now()
                         WHERE id = ${id}::uuid AND code = ${b.code} RETURNING ${COLS}`.execute(db);
      const row = r.rows[0];
      if (!row) throw new ApiError('NOT_FOUND');
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ApiError('VALIDATION_ERROR', { details: { fields: ['code'], reason: 'CODE_TAKEN' } });
      throw e;
    }
  };

  routes.register('A-33', { handler: async (req, reply) => {
    const row = await write(AdminCouponBodySchema.parse(req.body), null, req.staff!.id);
    req.log.info({ staff_id: req.staff!.id, coupon_id: row.id, code: row.code }, 'coupon created');
    void reply.code(201);
    return view(row, 0);
  } });

  routes.register('A-34', { handler: async (req) => {
    const { id } = AdminIdParamsSchema.parse(req.params);
    const row = await write(AdminCouponBodySchema.parse(req.body), id, req.staff!.id);
    req.log.info({ staff_id: req.staff!.id, coupon_id: row.id, enabled: row.enabled }, 'coupon changed');
    return view(row, (await couponUseCounts(db)).get(row.id) ?? 0);
  } });
}
