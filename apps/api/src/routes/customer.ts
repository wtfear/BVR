// WhatsApp re-login and customer account routes (Slice 2.8b, BD-71): #15 reauth-wa, #18-#20 saved addresses,
// A-10 me, A-11 orders, A-12 logout. API:L154, L157-L159; BD-08.1-3; BD-28; C1:L552; PRD §4.1-4.2; C2:L577.
import { uuidv7 } from 'uuidv7';
import { sql, type DB, type Kysely } from '@bvr/db';
import { cleanAddressWords, publicStage } from '@bvr/fsm';
import {
  AddressIdParamsSchema, AddressInputSchema, AddressRecordSchema, CustomerOrdersQuerySchema, MAX_SAVED_ADDRESSES, OrderIdParamsSchema,
  ReauthWaBodySchema, StatusTokenQuerySchema,
  type AddressRecord, type CustomerMeResponse, type CustomerOrdersResponse, type KitchenMode, type OrderStatus, type PaymentMode, type ReauthWaResponse,
} from '@bvr/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Registry } from '../registry.js';
import type { Adapters } from '../adapters/index.js';
import { ApiError } from '../plugins/errorHandler.js';
import { clientIp } from '../plugins/clientIp.js';
import { COOKIE_MAX_AGE_S } from '../bridge.js';
import { custSession, mintOrderSessForOrder, sha256Hex } from '../plugins/customerSessions.js';
import { activeZones, checkZone } from '../checkout/catalog.js';
import type { ReauthStore } from '../customer/reauthStore.js';
import { tokenOrder } from './orders.js';

/** #15 code checks per phone per hour, apart from the manifest's 3 sends (BD-72): all 5 tries of a code are usable. */
const REAUTH_CHECKS_PER_HOUR = 10;
const OTP_SEND_TIMEOUT_MS = 5_000; // as the Admin OTP (BD-64 (3))
const COOKIE = { httpOnly: true, secure: true, sameSite: 'lax', path: '/api' } as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** BD-08.1: +91, six stars, the last four digits. */
export const maskPhone = (e164: string) => `+91******${e164.slice(-4)}`;

/** A-11 keyset cursor: created_at in whole microseconds (exact, unlike a JS Date) and the order id. */
export const encodeCursor = (micros: string, id: string) => Buffer.from(`${micros}|${id}`, 'utf8').toString('base64url');
export function decodeCursor(c: string): { micros: string; id: string } | null {
  if (!/^[A-Za-z0-9_-]+$/.test(c)) return null;
  const [micros, id, ...rest] = Buffer.from(c, 'base64url').toString('utf8').split('|');
  return rest.length === 0 && micros !== undefined && id !== undefined && /^\d{1,19}$/.test(micros) && UUID_RE.test(id) ? { micros, id } : null;
}

export function registerCustomerRoutes(routes: Registry, deps: { db: Kysely<DB>; adapters: Adapters; reauth: ReauthStore }): void {
  const { db, adapters } = deps;

  async function requireCustomer(req: FastifyRequest) {
    const s = await custSession(db, req.cookies['ngr_cust_sess']);
    if (!s) throw new ApiError('UNAUTHENTICATED');
    return s;
  }
  async function sendOtp(to: string, code: string): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<{ kind: 'unknown' }>((r) => { timer = setTimeout(() => r({ kind: 'unknown' }), OTP_SEND_TIMEOUT_MS); timer.unref(); });
    try {
      return (await Promise.race([adapters.whatsapp.send({ to, template: 'returning_cod_otp', params: [code] }), timeout])).kind === 'ok';
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  // #15 (C1:L552): a customer whose WebView lost its cookies proves the order's phone again over WhatsApp and gets a
  // fresh ngr_order_sess bound to this order. Turnstile first (fail closed), then the ?t= token. A phone that is
  // not the order's gets the same 202 and no message (no phone oracle); the code lives in memory (owner, BD-71).
  routes.register(15, { phoneField: 'phone', phoneSplit: { when: (b) => b['otp'] !== undefined, max: REAUTH_CHECKS_PER_HOUR }, handler: async (req, reply) => {
    const { id } = OrderIdParamsSchema.parse(req.params);
    const { t } = StatusTokenQuerySchema.parse(req.query);
    const body = ReauthWaBodySchema.parse(req.body);
    if (!(await adapters.turnstile.verify(body.turnstile_token, clientIp(req)).catch(() => false))) throw new ApiError('TURNSTILE_FAILED');
    const o = await tokenOrder(db, id, t);
    if (!o) throw new ApiError('NOT_FOUND');
    if (body.otp !== undefined) {
      if (!deps.reauth.check(o.id, body.phone, body.otp)) throw new ApiError('INVALID_OTP');
      const value = await mintOrderSessForOrder(db, o.checkout_session_id, o.id);
      void reply.setCookie('ngr_order_sess', value, { ...COOKIE, maxAge: COOKIE_MAX_AGE_S.ngr_order_sess });
      return reply.code(200).send({ verified: true } satisfies ReauthWaResponse);
    }
    if (body.phone === o.customer_phone_e164) {
      const issued = deps.reauth.issue(o.id, body.phone);
      if (!(await sendOtp(body.phone, issued.code))) throw new ApiError('GATEWAY_TIMEOUT_RETRY', { details: { reason: 'OTP_SEND_FAILED' } });
      issued.keep();
    }
    return reply.code(202).send({ status: 'OTP_SENT' } satisfies ReauthWaResponse);
  } });

  // A-10 (BD-08.1)
  routes.register('A-10', { handler: async (req, reply): Promise<CustomerMeResponse> => {
    void reply.header('cache-control', 'no-store'); // saved addresses: never kept by a browser or proxy
    const s = await requireCustomer(req);
    const c = (await sql<{ name: string | null; saved: unknown; delivered: number; blocked: boolean }>`
      SELECT name, saved_addresses_json AS saved, delivered_orders_count AS delivered, is_blocked AS blocked FROM customers WHERE id = ${s.customerId}::uuid`.execute(db)).rows[0];
    if (!c) throw new ApiError('UNAUTHENTICATED');
    return { customer_id: s.customerId, name: c.name, phone_masked: maskPhone(s.phone), saved_addresses: savedList(c.saved), cod_eligible: c.delivered >= 1 && !c.blocked };
  } });

  // A-11 (BD-08.2): own orders by customer_id, newest first, keyset pages.
  routes.register('A-11', { handler: async (req, reply): Promise<CustomerOrdersResponse> => {
    void reply.header('cache-control', 'no-store');
    const s = await requireCustomer(req);
    const q = CustomerOrdersQuerySchema.parse(req.query);
    const cur = q.cursor === undefined ? null : decodeCursor(q.cursor);
    if (q.cursor !== undefined && cur === null) throw new ApiError('VALIDATION_ERROR', { details: { fields: ['cursor'] } });
    const rows = (await sql<{ id: string; display_code: string; created_at: Date; micros: string; status: OrderStatus; kitchen_mode_snapshot: KitchenMode; total_paise: number; payment_mode: PaymentMode }>`
      SELECT id::text AS id, display_code, created_at, (extract(epoch FROM created_at) * 1000000)::bigint::text AS micros, status, kitchen_mode_snapshot, total_paise, payment_mode
        FROM orders WHERE customer_id = ${s.customerId}::uuid
         ${cur ? sql`AND ((extract(epoch FROM created_at) * 1000000)::bigint, id) < (${cur.micros}::bigint, ${cur.id}::uuid)` : sql``}
       ORDER BY created_at DESC, id DESC LIMIT ${q.limit + 1}`.execute(db)).rows;
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({ order_id: r.id, display_code: r.display_code, created_at: r.created_at.toISOString(),
        public_stage: publicStage(r.status, r.kitchen_mode_snapshot), total_paise: r.total_paise, payment_mode: r.payment_mode })),
      next_cursor: rows.length > q.limit && last ? encodeCursor(last.micros, last.id) : null,
    };
  } });

  // A-12 (BD-08.3): idempotent; revokes the customer session, ends the order cookie's session, expires both cookies.
  routes.register('A-12', { handler: async (req, reply: FastifyReply) => {
    const cust = req.cookies['ngr_cust_sess'];
    const ord = req.cookies['ngr_order_sess'];
    if (typeof cust === 'string' && cust.length > 0 && cust.length <= 256) {
      await sql`UPDATE customer_sessions SET revoked_at = now() WHERE token_hash = ${sha256Hex(cust)} AND revoked_at IS NULL`.execute(db);
    }
    if (typeof ord === 'string' && ord.length > 0 && ord.length <= 256) {
      await sql`UPDATE order_view_sessions SET expires_at = now() WHERE token_hash = ${sha256Hex(ord)} AND expires_at > now()`.execute(db);
    }
    for (const n of ['ngr_cust_sess', 'ngr_order_sess'] as const) void reply.setCookie(n, '', { ...COOKIE, maxAge: 0 });
    return reply.code(204).send();
  } });

  // #18
  routes.register(18, { handler: async (req) => {
    const s = await requireCustomer(req);
    const c = (await sql<{ saved: unknown }>`SELECT saved_addresses_json AS saved FROM customers WHERE id = ${s.customerId}::uuid`.execute(db)).rows[0];
    return { addresses: savedList(c?.saved) };
  } });

  // #19: newest first, at most 3 (the oldest is dropped, PRD:L286). The customers row is locked (rank 7) so
  // concurrent saves never lose one another's write.
  routes.register(19, { handler: async (req, reply) => {
    const s = await requireCustomer(req);
    const a = AddressInputSchema.parse(req.body);
    const pin = a.lat !== undefined && a.lng !== undefined ? { lat: a.lat, lng: a.lng } : null;
    const z = checkZone(await activeZones(db), pin);
    if (!z.zone) throw new ApiError('VALIDATION_ERROR', { details: { fields: ['address'], reason: 'OUT_OF_DELIVERY_ZONE' } });
    const words = cleanAddressWords(a, pin !== null); // BD-138 f
    if (words === null) throw new ApiError('VALIDATION_ERROR', { details: { fields: ['address'], reason: 'BLANK_AFTER_SANITIZING' } });
    const rec: AddressRecord = AddressRecordSchema.parse({ id: uuidv7(), label: a.label, ...words, zone_id: z.zone.id, ...(pin ?? {}) });
    await db.transaction().execute(async (trx) => {
      const c = (await sql<{ saved: unknown }>`SELECT saved_addresses_json AS saved FROM customers WHERE id = ${s.customerId}::uuid FOR UPDATE`.execute(trx)).rows[0];
      const next = [rec, ...savedList(c?.saved)].slice(0, MAX_SAVED_ADDRESSES);
      await sql`UPDATE customers SET saved_addresses_json = ${JSON.stringify(next)}::jsonb, updated_at = now() WHERE id = ${s.customerId}::uuid`.execute(trx);
    });
    return reply.code(201).send({ address: rec });
  } });

  // #20
  routes.register(20, { handler: async (req, reply) => {
    const s = await requireCustomer(req);
    const { addrId } = AddressIdParamsSchema.parse(req.params);
    const removed = await db.transaction().execute(async (trx) => {
      const c = (await sql<{ saved: unknown }>`SELECT saved_addresses_json AS saved FROM customers WHERE id = ${s.customerId}::uuid FOR UPDATE`.execute(trx)).rows[0];
      const list = savedList(c?.saved);
      const next = list.filter((x) => x.id !== addrId);
      if (next.length === list.length) return false;
      await sql`UPDATE customers SET saved_addresses_json = ${JSON.stringify(next)}::jsonb, updated_at = now() WHERE id = ${s.customerId}::uuid`.execute(trx);
      return true;
    });
    if (!removed) throw new ApiError('NOT_FOUND');
    return reply.code(204).send();
  } });
}

/** saved_addresses_json entries that still parse (anything else, e.g. a hand-edited row, is left out). */
function savedList(v: unknown): AddressRecord[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => { const p = AddressRecordSchema.safeParse(x); return p.success ? [p.data] : []; }).slice(0, MAX_SAVED_ADDRESSES);
}
