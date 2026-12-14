// Find a customer A-8 and block or unblock one A-26 (Slice 2.14c, BD-08.11, BD-85 g, h). A-8 is a POST so a phone number
// never sits in a URL or a server log. A block is what #4 checks (`CUSTOMER_BLOCKED`); orders already placed are not touched.
import { sql, type DB, type Kysely } from '@bvr/db';
import { appendEvent, customerDataOf, EVENT_REASON_WITHHELD, noteHoldsCustomerData, runClassA, runTransition, sanitizeFreeText, type GatewayPorts } from '@bvr/fsm';
import { AdminIdParamsSchema, AnonymizeBodySchema, CustomerBlockBodySchema, CustomerLookupBodySchema } from '@bvr/contracts';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';
import { maskPhone } from './customer.js';
import { claimFor } from '../bridge.js';
import { eraseCustomer } from '../privacy/anonymize.js';

const FINAL = ['DELIVERED', 'COUNTER_REJECTED', 'CANCELLED_BY_COUNTER', 'DELIVERY_FAILED'];

export function registerAdminCustomerRoutes(routes: Registry, { db, ports }: { db: Kysely<DB>; ports: GatewayPorts }): void {
  routes.register('A-8', { handler: async (req, reply) => {
    const b = CustomerLookupBodySchema.parse(req.body);
    const where = 'phone' in b
      ? sql`c.phone_e164 = ${b.phone} AND c.anonymized_at IS NULL`
      : sql`c.id = (SELECT customer_id FROM orders WHERE display_code = ${b.display_code})`;
    const c = (await sql<{ id: string; name: string | null; phone_e164: string; anonymized_at: Date | null; delivered_orders_count: number; is_blocked: boolean;
      created_at: Date; open_orders: number; last_order_at: Date | null }>`
      SELECT c.id::text AS id, c.name, c.phone_e164, c.anonymized_at, c.delivered_orders_count, c.is_blocked, c.created_at,
             (SELECT count(*)::int FROM orders o WHERE o.customer_id = c.id AND o.status <> ALL(${FINAL}::text[])) AS open_orders,
             (SELECT max(o.created_at) FROM orders o WHERE o.customer_id = c.id) AS last_order_at
        FROM customers c WHERE ${where}`.execute(db)).rows[0];
    req.log.info({ staff_id: req.staff!.id, by: 'phone' in b ? 'phone' : 'display_code', customer_id: c?.id ?? null }, 'customer lookup');
    void reply.header('cache-control', 'no-store');
    if (!c) return { customer: null };
    const erased = c.anonymized_at !== null;
    return { customer: {
      id: c.id, name: erased ? null : c.name, phone_masked: erased ? null : maskPhone(c.phone_e164), delivered_orders_count: c.delivered_orders_count,
      open_orders: c.open_orders, is_blocked: c.is_blocked, created_at: c.created_at.toISOString(), last_order_at: c.last_order_at?.toISOString() ?? null,
    } };
  } });

  // A-26: one event per change (BD-85 h). The reason names nobody: text that hints at the customer is withheld (BD-76 c).
  routes.register('A-26', { handler: async (req) => {
    const { id } = AdminIdParamsSchema.parse(req.params);
    const b = CustomerBlockBodySchema.parse(req.body);
    const staff = req.staff!;
    return runTransition(db, ports, async (tx) => {
      tx.locks.claim('customers', [id]);
      const c = (await sql<{ name: string | null; phone_e164: string; addresses: unknown; is_blocked: boolean }>`
        SELECT name, phone_e164, saved_addresses_json AS addresses, is_blocked FROM customers WHERE id = ${id}::uuid FOR UPDATE`.execute(tx.trx)).rows[0];
      if (!c) throw new ApiError('NOT_FOUND');
      if (c.is_blocked !== b.is_blocked) {
        await sql`UPDATE customers SET is_blocked = ${b.is_blocked}, updated_at = now() WHERE id = ${id}::uuid`.execute(tx.trx);
        const text = sanitizeFreeText(b.reason).slice(0, 200);
        const personal = /\d{10}|@/.test(text.replace(/[\s-]/g, '')) || noteHoldsCustomerData(text, customerDataOf({ name: c.name ?? '', phone: c.phone_e164, address: c.addresses }));
        await appendEvent(tx, { aggregate: 'customer', aggregateId: id, orderId: null, fromStatus: c.is_blocked ? 'BLOCKED' : 'ACTIVE', toStatus: b.is_blocked ? 'BLOCKED' : 'ACTIVE',
          actorRole: staff.role, actorId: staff.id, reason: personal ? EVENT_REASON_WITHHELD : text, metadata: { event: b.is_blocked ? 'BLOCK_CUSTOMER' : 'UNBLOCK_CUSTOMER' } });
      }
      req.log.info({ staff_id: staff.id, customer_id: id, is_blocked: b.is_blocked, changed: c.is_blocked !== b.is_blocked }, 'customer block set');
      return { id, is_blocked: b.is_blocked };
    });
  } });

  // #76: DPDP erasure (BD-86 a-c). Class A: the same key replays the first answer.
  routes.register(76, { handler: async (req) => {
    const { id } = AdminIdParamsSchema.parse(req.params);
    const { reason } = AnonymizeBodySchema.parse(req.body);
    const staff = req.staff!;
    const res = await runClassA(db, ports, claimFor(req), async (tx) => {
      const r = await eraseCustomer(tx, id, { role: staff.role, id: staff.id, reason });
      if (!r.ok) throw new ApiError(r.why === 'NOT_FOUND' ? 'NOT_FOUND' : r.why === 'CHANGED' ? 'VERSION_CONFLICT' : 'INVALID_STATE_TRANSITION', { details: { reason: r.why } });
      return { code: 200, body: { customer_id: id, anonymized_at: r.anonymizedAt.toISOString(), orders_scrubbed: r.orders } };
    });
    req.log.info({ staff_id: staff.id, customer_id: id, replayed: res.replayed }, 'customer erased');
    return res.body;
  } });
}
