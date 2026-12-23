// Customer order tracking (Slice 2.8a, BD-70): #13 public status, #14 delivery PIN, #16 receipt, #17 rating.
// API:L152-L156; G2 (zero PII, zero PIN on ?t=); RT-19b/c; C1 §5 L532-L552 (Decision 2B, Patch #3); C2:L578;
// BD-36 (status_token stored as SHA-256); BD-R22/R23 (two-shape receipt, KOT never sees PII); NFR §6.2-6.3; PRD §5.
import { timingSafeEqual } from 'node:crypto';
import { sql, type DB, type Kysely } from '@bvr/db';
import { ASSIGNMENT_PIN_PURPOSE, hashStatusToken, open, publicStage, sanitizeFreeText, type SecretKeys } from '@bvr/fsm';
import {
  OrderIdParamsSchema, RatingBodySchema, StatusTokenQuerySchema,
  type GstMode, type KitchenMode, type OrderStatus, type PaymentMode, type PublicStatusResponse, type Receipt,
} from '@bvr/contracts';
import type { FastifyRequest } from 'fastify';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';
import { custSessPhone, orderSessCheckout } from '../plugins/customerSessions.js';

/** Assignment states that still carry a live PIN (0001 uq_active_assignment_per_order). */
const LIVE_ASSIGNMENT = ['ASSIGNED', 'AWAITING_COD_SETTLEMENT', 'AWAITING_OTP', 'OTP_LOCKED', 'FAILURE_REQUESTED'];

export interface OrderRow {
  id: string; display_code: string; status: OrderStatus; kitchen_mode_snapshot: KitchenMode; payment_mode: PaymentMode;
  status_token: string; checkout_session_id: string; customer_phone_e164: string;
}

/** The order the `?t=` token opens, or null: hash first, then a constant-time compare (BD-36). Unknown id, missing,
 *  wrong or another order's token all look the same to the caller. */
export async function tokenOrder(db: Kysely<DB>, id: string, t: string | undefined): Promise<OrderRow | null> {
  const o = await orderById(db, id);
  if (!o || !t) return null;
  const want = Buffer.from(o.status_token, 'hex');
  const got = Buffer.from(hashStatusToken(t), 'hex');
  return want.length === got.length && timingSafeEqual(want, got) ? o : null;
}
async function orderById(db: Kysely<DB>, id: string): Promise<OrderRow | null> {
  return (await sql<OrderRow>`
    SELECT id::text AS id, display_code, status, kitchen_mode_snapshot, payment_mode, status_token,
           checkout_session_id::text AS checkout_session_id, customer_phone_e164
      FROM orders WHERE id = ${id}::uuid`.execute(db)).rows[0] ?? null;
}

/** C2:L578 / C1:L550: ngr_order_sess of this order's checkout, or ngr_cust_sess of the order's phone. */
async function cookieOwns(db: Kysely<DB>, req: FastifyRequest, o: OrderRow): Promise<boolean> {
  const sid = await orderSessCheckout(db, req.cookies['ngr_order_sess']);
  if (sid !== null && sid === o.checkout_session_id) return true;
  const phone = await custSessPhone(db, req.cookies['ngr_cust_sess']);
  return phone !== null && phone === o.customer_phone_e164;
}

/** #13 and #17: the `?t=` link, or without one the order's own cookie (BD-83). A `?t=` that was sent must be right: a
 *  cookie never rescues a wrong one. Every refusal is the same null. */
async function customerOrder(db: Kysely<DB>, req: FastifyRequest, id: string, t: string | undefined): Promise<OrderRow | null> {
  if (t !== undefined) return tokenOrder(db, id, t);
  const o = await orderById(db, id);
  return o !== null && (await cookieOwns(db, req, o)) ? o : null;
}

export function registerOrderRoutes(routes: Registry, deps: { db: Kysely<DB>; keys: SecretKeys }): void {
  const { db } = deps;

  // #13: the customer tracker behind the WhatsApp link and the order history (A-11). Zero PII, zero PIN either way (G2,
  // RT-19c, C1:L548).
  routes.register(13, { handler: async (req, reply): Promise<PublicStatusResponse> => {
    const { id } = OrderIdParamsSchema.parse(req.params);
    const { t } = StatusTokenQuerySchema.parse(req.query);
    const o = await customerOrder(db, req, id, t);
    if (!o) throw new ApiError('NOT_FOUND');
    void reply.header('cache-control', 'no-store'); // the same address answers differently per cookie
    const x = (await sql<{ eta: number | null; items: number; total: number; rider: string | null; can_rate: boolean; rated: number | null; refund: string | null }>`
      SELECT o.estimated_delivery_min AS eta, o.total_paise AS total,
             (SELECT COALESCE(sum((l->>'qty')::int), 0)::int FROM jsonb_array_elements(o.items_snapshot_json) l) AS items,
             CASE WHEN o.status IN ('DISPATCHED', 'DELIVERED') THEN
               (SELECT NULLIF(split_part(btrim(s.name), ' ', 1), '') FROM delivery_assignments a JOIN staff_users s ON s.id = a.rider_id
                 WHERE a.order_id = o.id AND a.status NOT IN ('REVOKED', 'FAILED') ORDER BY a.created_at DESC LIMIT 1) END AS rider,
             (o.status = 'DELIVERED' AND o.rated_at IS NULL AND o.delivered_at > now() - interval '7 days') AS can_rate,
             CASE WHEN o.rated_at IS NOT NULL THEN o.rating_score END AS rated,
             (SELECT r.status FROM refund_ledger r WHERE r.order_id = o.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS refund
        FROM orders o WHERE o.id = ${o.id}::uuid`.execute(db)).rows[0]!;
    const stage = publicStage(o.status, o.kitchen_mode_snapshot);
    return {
      display_code: o.display_code, status: stage, public_stage: stage, // BD-70 c: no raw kitchen state on the wire
      kitchen_mode_snapshot: o.kitchen_mode_snapshot, payment_mode: o.payment_mode, estimated_delivery_min: x.eta,
      items_count: x.items, total_paise: x.total, can_rate: x.can_rate,
      ...(x.rider ? { rider_first_name: x.rider } : {}),
      ...(x.rated !== null ? { rated_score: x.rated } : {}),
      ...(x.refund ? { refund_status: x.refund } : {}),
    };
  } });

  // #14: IDOR-safe PIN recovery (RT-19b). `?t=` is never a credential; staff sessions are not one either. Every
  // refusal is the same 403, whether or not the order exists.
  routes.register(14, { handler: async (req, reply) => {
    const { id } = OrderIdParamsSchema.parse(req.params);
    const o = await orderById(db, id);
    if (!o || !(await cookieOwns(db, req, o))) throw new ApiError('PIN_ACCESS_DENIED');
    const a = (await sql<{ c: string; exp: Date; rider_phone: string }>`
      SELECT da.otp_ciphertext AS c, da.otp_expires_at AS exp, s.phone_e164 AS rider_phone FROM delivery_assignments da JOIN staff_users s ON s.id = da.rider_id
       WHERE da.order_id = ${o.id}::uuid AND da.status = ANY(${LIVE_ASSIGNMENT}::text[]) ORDER BY da.created_at DESC LIMIT 1`.execute(db)).rows[0];
    if (!a) throw new ApiError('NOT_FOUND'); // no rider assigned yet, or already delivered
    void reply.header('cache-control', 'no-store');
    // BD-163: the rider's phone too (owner 2026-12-23), so the customer can call them; same cookie gate as the PIN
    return { delivery_pin: open(deps.keys, { enc: a.c }, ASSIGNMENT_PIN_PURPOSE), expires_at: a.exp.toISOString(), rider_phone_e164: a.rider_phone };
  } });

  // #16: two-shape receipt (BD-R22). COUNTER/ADMIN (attached by the registry) see the customer; a `?t=` holder sees
  // the statutory receipt, plus the customer only with this order's own cookie. KOT and riders are never attached.
  routes.register(16, { handler: async (req, reply): Promise<Receipt> => {
    void reply.header('cache-control', 'no-store'); // the same address answers per cookie and holds the customer
    const { id } = OrderIdParamsSchema.parse(req.params);
    const { t } = StatusTokenQuerySchema.parse(req.query);
    let o: OrderRow | null;
    let full: boolean;
    if (req.staff) { o = await orderById(db, id); full = true; }
    else { o = await tokenOrder(db, id, t); full = o !== null && (await cookieOwns(db, req, o)); }
    if (!o) throw new ApiError('NOT_FOUND');
    const r = (await sql<{
      created_at: Date; items: Array<Record<string, unknown>>; gst_mode: GstMode; subtotal_paise: number; packaging_fee_paise: number;
      delivery_fee_paise: number; taxable_value_paise: number; cgst_paise: number; sgst_paise: number; round_off_paise: number; total_paise: number;
      customer_name: string; address: Record<string, unknown>; legal: Record<string, unknown> | null; sac: string | null; utr: string | null;
      discount_paise: number; coupon_code: string | null; offer_discount_paise: number;
    }>`
      SELECT o.created_at, o.items_snapshot_json AS items, o.gst_mode, o.subtotal_paise, o.packaging_fee_paise, o.delivery_fee_paise,
             o.taxable_value_paise, o.cgst_paise, o.sgst_paise, o.round_off_paise, o.total_paise, o.customer_name, o.discount_paise, o.coupon_code, o.offer_discount_paise,
             o.delivery_address_json AS address,
             (SELECT value_json FROM store_settings WHERE key = 'merchant_legal') AS legal,
             (SELECT value_json->>'sac_code' FROM store_settings WHERE key = 'tax_config') AS sac,
             (SELECT pa.utr FROM payment_attempts pa
               WHERE (pa.order_id = o.id OR pa.checkout_session_id = o.checkout_session_id) AND pa.status = 'CAPTURED' AND pa.utr IS NOT NULL
               ORDER BY pa.updated_at DESC LIMIT 1) AS utr
        FROM orders o WHERE o.id = ${o.id}::uuid`.execute(db)).rows[0]!;
    const legal = r.legal ?? {};
    const str = (k: string) => (typeof legal[k] === 'string' ? (legal[k] as string) : '');
    const gstin = r.gst_mode !== 'UNREGISTERED' && str('gstin') !== '' ? str('gstin') : null; // NFR:L188
    const num = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : 0);
    return {
      invoice_type: r.gst_mode === 'COMPOSITION' || r.gst_mode === 'UNREGISTERED' ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE', // NFR §6.2
      merchant: { legal_name: str('legal_name'), trade_name: str('trade_name'), address_line: str('address_line'),
        ...(gstin ? { gstin } : {}), fssai_number: str('fssai_number'), sac_code: r.sac ?? '', support_phone_e164: str('support_phone_e164') },
      display_code: o.display_code, ordered_at: r.created_at.toISOString(),
      items: (Array.isArray(r.items) ? r.items : []).map((l) => ({ name: String(l['name'] ?? ''), variant_label: String(l['variant_label'] ?? ''),
        qty: num(l['qty']), unit_price_paise: num(l['unit_price_paise']), line_total_paise: num(l['line_total_paise']) })),
      subtotal_paise: r.subtotal_paise, packaging_fee_paise: r.packaging_fee_paise, delivery_fee_paise: r.delivery_fee_paise,
      ...(r.discount_paise > 0 ? { discount_paise: r.discount_paise, ...(r.coupon_code ? { coupon_code: r.coupon_code } : {}) } : {}), // BD-159
      ...(r.offer_discount_paise > 0 ? { offer_discount_paise: r.offer_discount_paise } : {}), // BD-160 k
      taxable_value_paise: r.taxable_value_paise, cgst_paise: r.cgst_paise, sgst_paise: r.sgst_paise, round_off_paise: r.round_off_paise,
      total_paise: r.total_paise, gst_mode: r.gst_mode, payment_mode: o.payment_mode,
      ...(r.utr ? { utr: r.utr } : {}),
      ...(full ? { customer: { name: r.customer_name, phone_e164: o.customer_phone_e164, address: r.address } } : {}),
    };
  } });

  // #17: one rating, within 7 days of delivery (PRD §5). One guarded UPDATE: concurrent ratings serialise on the
  // row, and the losers re-read rated_at and get ALREADY_RATED. Not a state transition (status is unchanged).
  routes.register(17, { handler: async (req, reply) => {
    const { id } = OrderIdParamsSchema.parse(req.params);
    const { t } = StatusTokenQuerySchema.parse(req.query);
    const body = RatingBodySchema.parse(req.body);
    const o = await customerOrder(db, req, id, t);
    if (!o) throw new ApiError('NOT_FOUND');
    const note = body.rating_note === undefined ? null : sanitizeFreeText(body.rating_note) || null;
    const done = (await sql<{ rating_score: number; rated_at: Date }>`
      UPDATE orders SET rating_score = ${body.rating_score}, rating_note = ${note}, rating_tags = ${body.rating_tags ?? []}::text[],
                        rated_at = now(), updated_at = now()
       WHERE id = ${o.id}::uuid AND status = 'DELIVERED' AND rated_at IS NULL AND delivered_at > now() - interval '7 days'
       RETURNING rating_score, rated_at`.execute(db)).rows[0];
    if (done) return reply.code(201).send({ id: o.id, rating_score: done.rating_score, rated_at: done.rated_at.toISOString() });
    const now = (await sql<{ status: string; rated: boolean }>`SELECT status, rated_at IS NOT NULL AS rated FROM orders WHERE id = ${o.id}::uuid`.execute(db)).rows[0]!;
    if (now.status !== 'DELIVERED') throw new ApiError('INVALID_STATE_TRANSITION', { details: { reason: 'NOT_DELIVERED' } });
    if (now.rated) throw new ApiError('ALREADY_RATED');
    throw new ApiError('RATING_WINDOW_EXPIRED');
  } });
}
