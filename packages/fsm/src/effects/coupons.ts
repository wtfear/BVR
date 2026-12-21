// BD-159 (owner 2026-12-21): coupon codes. One rule set for the A-31 check (no lock) and for SELECT_PREPAID, where
// the coupon row is locked (rank 2c) and the use reserved in the same transaction as the frozen price.
// A use counts while its checkout session is live, or its order exists and was neither rejected/cancelled by the
// Counter nor fully refunded; so a cancel or a full refund gives the use back with no write (BD-159 f).
import { sql, type DB, type Kysely } from '@bvr/db';
import type { CouponRefusal } from '@bvr/contracts/types';
import { uuidv7 } from 'uuidv7';
import { couponDiscountPaise, dishCouponDiscountPaise, type LineCut, type PlateLine } from '../pure/pricing.js';
import type { TxCtx } from '../gateway/transaction.js';
import { requireParentLock } from './common.js';

interface CouponRow {
  id: string; code: string; kind: 'FLAT' | 'PERCENT'; amount_paise: number | null; percent_bps: number | null; max_discount_paise: number | null;
  min_subtotal_paise: number; starts_at: Date; ends_at: Date; total_limit: number | null; per_phone_limit: number; first_order_only: boolean; enabled: boolean;
  applies_to: 'ALL_FOOD' | 'DISHES';
}
export type CouponVerdict =
  | { ok: true; couponId: string; code: string; discountPaise: number }
  | { ok: false; reason: CouponRefusal; details?: Record<string, number | CouponDishName[]> };
/** BD-160: a chosen dish named for the refusal (portion null = any portion). */
export interface CouponDishName { name: string; name_te: string | null; portion: string | null; portion_te: string | null }

/** BD-159 f: a redemption row r (joined to its session s and order o) that still counts as a use. */
const COUNTS = sql`CASE WHEN o.id IS NULL THEN s.status <> 'ABANDONED' AND s.expires_at > now()
                ELSE o.status NOT IN ('COUNTER_REJECTED', 'CANCELLED_BY_COUNTER')
                     AND COALESCE((SELECT sum(rl.amount_paise) FROM refund_ledger rl WHERE rl.order_id = o.id AND rl.status <> 'REFUND_FAILED'), 0) < o.total_paise
           END`;

/** Live uses of a coupon by other sessions (all, and this customer's). */
async function liveUses(x: Kysely<DB>, couponId: string, sessionId: string, customerId: string): Promise<{ all: number; mine: number }> {
  const r = (await sql<{ all: number; mine: number }>`
    SELECT count(*)::int AS all, count(*) FILTER (WHERE r.customer_id = ${customerId}::uuid)::int AS mine
      FROM coupon_redemptions r
      JOIN checkout_sessions s ON s.id = r.checkout_session_id
      LEFT JOIN orders o ON o.checkout_session_id = s.id
     WHERE r.coupon_id = ${couponId}::uuid AND r.checkout_session_id <> ${sessionId}::uuid AND ${COUNTS}`.execute(x)).rows[0];
  return r ?? { all: 0, mine: 0 };
}

/** For the Admin list: live uses per coupon id. */
export async function couponUseCounts(x: Kysely<DB>): Promise<Map<string, number>> {
  const rows = (await sql<{ id: string; n: number }>`
    SELECT r.coupon_id::text AS id, count(*)::int AS n FROM coupon_redemptions r
      JOIN checkout_sessions s ON s.id = r.checkout_session_id
      LEFT JOIN orders o ON o.checkout_session_id = s.id
     WHERE ${COUNTS} GROUP BY r.coupon_id`.execute(x)).rows;
  return new Map(rows.map((r) => [r.id, r.n]));
}

/**
 * Can this code be used on this session now? `customerId` is null until the details step (phone known); `prepaid`
 * false means a cash order (BD-159 c). With `lock`, the coupon row is locked first (call inside the session's txn).
 * `cart` (BD-160): the lines and their dish cuts; an all-food code works after the cuts, a chosen-dishes code on its
 * dishes' plates after their cut. Without it the cart has no cuts and no chosen dishes.
 */
export async function checkCoupon(x: Kysely<DB>, o: { code: string; sessionId: string; customerId: string | null; subtotalPaise: number; nowMs: number; prepaid: boolean; lock?: TxCtx; cart?: { lines: readonly PlateLine[]; cuts: readonly LineCut[]; offerPaise: number } }): Promise<CouponVerdict> {
  if (o.lock) {
    const id = (await sql<{ id: string }>`SELECT id::text AS id FROM coupons WHERE code = ${o.code}`.execute(x)).rows[0]?.id;
    if (id === undefined) return { ok: false, reason: 'NOT_FOUND' };
    requireParentLock(o.lock, 'checkCoupon', 'checkout_sessions');
    o.lock.locks.claim('coupons', [id]);
    await sql`SELECT id FROM coupons WHERE id = ${id}::uuid FOR UPDATE`.execute(x);
  }
  const c = (await sql<CouponRow>`SELECT id::text AS id, code, kind, amount_paise, percent_bps, max_discount_paise, min_subtotal_paise, starts_at, ends_at,
                                         total_limit, per_phone_limit, first_order_only, enabled, applies_to FROM coupons WHERE code = ${o.code}`.execute(x)).rows[0];
  if (!c || !c.enabled) return { ok: false, reason: 'NOT_FOUND' }; // a switched-off code looks unknown to customers
  if (o.nowMs < c.starts_at.getTime()) return { ok: false, reason: 'NOT_STARTED' };
  if (o.nowMs >= c.ends_at.getTime()) return { ok: false, reason: 'ENDED' };
  if (!o.prepaid) return { ok: false, reason: 'ONLINE_ONLY' };
  const rule = { kind: c.kind, amountPaise: c.amount_paise, percentBps: c.percent_bps, maxDiscountPaise: c.max_discount_paise, minSubtotalPaise: c.min_subtotal_paise };
  const offerPaise = o.cart?.offerPaise ?? 0;
  let d;
  if (c.applies_to === 'DISHES') {
    // BD-160 c: money off each plate of the chosen dishes (any portion when variant_id is null), after its cut
    const dishes = (await sql<{ item: string; variant: string | null } & CouponDishName>`
      SELECT d.menu_item_id::text AS item, d.variant_id::text AS variant, i.name, i.name_te, v.label AS portion, v.label_te AS portion_te
        FROM coupon_dishes d JOIN menu_items i ON i.id = d.menu_item_id LEFT JOIN menu_item_variants v ON v.id = d.variant_id
       WHERE d.coupon_id = ${c.id}::uuid ORDER BY i.name, v.label NULLS FIRST`.execute(x)).rows;
    const lines = o.cart?.lines ?? [];
    const plates = lines.flatMap((l, i) => dishes.some((k) => k.item === l.itemId && (k.variant === null || k.variant === l.variantId))
      ? (o.cart?.cuts[i]?.plates ?? [{ unitPricePaise: l.unitPricePaise, qty: l.qty }]) : []);
    d = dishCouponDiscountPaise(rule, { subtotalPaise: o.subtotalPaise, alreadyOffPaise: offerPaise, plates });
    if (!d.ok && d.reason === 'NOT_FOR_THESE_DISHES') {
      // the checkout names the dishes to add ("This code is for Chicken Biryani")
      return { ok: false, reason: d.reason, details: { dishes: dishes.slice(0, 10).map(({ name, name_te, portion, portion_te }) => ({ name, name_te, portion, portion_te })) } };
    }
  } else d = couponDiscountPaise(rule, o.subtotalPaise, offerPaise);
  if (!d.ok) {
    if (d.reason === 'BELOW_MINIMUM') return { ok: false, reason: 'BELOW_MINIMUM', details: { minimum_paise: c.min_subtotal_paise, shortfall_paise: d.shortfallPaise } };
    return { ok: false, reason: d.reason };
  }
  if (o.customerId === null) return { ok: false, reason: 'DETAILS_FIRST' };
  if (c.first_order_only) {
    const delivered = (await sql<{ n: number }>`SELECT delivered_orders_count AS n FROM customers WHERE id = ${o.customerId}::uuid`.execute(x)).rows[0]?.n ?? 0;
    if (delivered > 0) return { ok: false, reason: 'FIRST_ORDER_ONLY' };
  }
  const used = await liveUses(x, c.id, o.sessionId, o.customerId);
  if (used.mine >= c.per_phone_limit) return { ok: false, reason: 'ALREADY_USED' };
  if (c.total_limit !== null && used.all >= c.total_limit) return { ok: false, reason: 'USED_UP' };
  return { ok: true, couponId: c.id, code: c.code, discountPaise: d.discountPaise };
}

/** Writes the session's reservation (one per session) or removes it when the price is frozen without a coupon. */
export async function setRedemption(tx: TxCtx, sessionId: string, use: { couponId: string; customerId: string; discountPaise: number } | null): Promise<void> {
  requireParentLock(tx, 'setRedemption', 'checkout_sessions');
  if (use === null) {
    await sql`DELETE FROM coupon_redemptions WHERE checkout_session_id = ${sessionId}::uuid`.execute(tx.trx);
    return;
  }
  await sql`INSERT INTO coupon_redemptions (id, coupon_id, checkout_session_id, customer_id, discount_paise)
            VALUES (${uuidv7()}::uuid, ${use.couponId}::uuid, ${sessionId}::uuid, ${use.customerId}::uuid, ${use.discountPaise})
            ON CONFLICT (checkout_session_id) DO UPDATE SET coupon_id = EXCLUDED.coupon_id, customer_id = EXCLUDED.customer_id,
              discount_paise = EXCLUDED.discount_paise, created_at = now()`.execute(tx.trx);
}
