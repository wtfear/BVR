// DPDP erasure of one customer inside a gateway transaction (BD-86 a-c; BD-25; NFR §5.1 item 4; API:L29). Used by #76
// and by the nightly three-year erasure (BD-86 e). GST columns, display code, dates and payment mode stay (CGST s.36).
//
// Locks ascend (BD-07b): the phone's checkout sessions (1), its COD OTPs (1b), the customer's orders (2), their print jobs
// (2b), the customer (7, FOR UPDATE: the phone is a unique key, so this waits for an order insert holding a key-share
// lock and blocks new ones), the outbox (8), the event (9). Whatever could have changed before the customer lock is
// read again after it; a change refuses the whole erasure rather than lock anything out of rank order.
import { sql } from '@bvr/db';
import { appendEvent, customerDataOf, EVENT_REASON_WITHHELD, noteHoldsCustomerData, sanitizeFreeText, type TxCtx } from '@bvr/fsm';

const FINAL = ['DELIVERED', 'COUNTER_REJECTED', 'CANCELLED_BY_COUNTER', 'DELIVERY_FAILED'];
/** A checkout session that may still become an order: details in it are in use. */
const liveSession = sql`status NOT IN ('ABANDONED', 'LOCKED') AND expires_at > now()`;

export type EraseOutcome =
  | { ok: true; anonymizedAt: Date; orders: number }
  | { ok: false; why: 'NOT_FOUND' | 'ALREADY_ERASED' | 'IN_USE' | 'CHANGED' };

export interface Eraser { role: string; id: string | null; reason: string }

const ids = async (tx: TxCtx, q: ReturnType<typeof sql<{ id: string }>>): Promise<string[]> => (await q.execute(tx.trx)).rows.map((r) => r.id);

export async function eraseCustomer(tx: TxCtx, customerId: string, by: Eraser): Promise<EraseOutcome> {
  const c0 = (await sql<{ phone: string; anonymized_at: Date | null }>`
    SELECT phone_e164 AS phone, anonymized_at FROM customers WHERE id = ${customerId}::uuid`.execute(tx.trx)).rows[0];
  if (!c0) return { ok: false, why: 'NOT_FOUND' };
  if (c0.anonymized_at !== null) return { ok: false, why: 'ALREADY_ERASED' };
  const phone = c0.phone;

  const sessions = await ids(tx, sql<{ id: string }>`SELECT id::text AS id FROM checkout_sessions WHERE customer_phone_e164 = ${phone} ORDER BY id`);
  tx.locks.claim('checkout_sessions', sessions);
  await sql`SELECT id FROM checkout_sessions WHERE id = ANY(${sessions}::uuid[]) ORDER BY id FOR UPDATE`.execute(tx.trx);

  const otps = await ids(tx, sql<{ id: string }>`SELECT id::text AS id FROM cod_verification_otps WHERE phone_e164 = ${phone} ORDER BY id`);
  tx.locks.claim('cod_verification_otps', otps);
  await sql`SELECT id FROM cod_verification_otps WHERE id = ANY(${otps}::uuid[]) ORDER BY id FOR UPDATE`.execute(tx.trx);

  const orders = await ids(tx, sql<{ id: string }>`SELECT id::text AS id FROM orders WHERE customer_id = ${customerId}::uuid ORDER BY id`);
  tx.locks.claim('orders', orders);
  await sql`SELECT id FROM orders WHERE id = ANY(${orders}::uuid[]) ORDER BY id FOR UPDATE`.execute(tx.trx);

  const jobs = await ids(tx, sql<{ id: string }>`SELECT id::text AS id FROM print_jobs WHERE order_id = ANY(${orders}::uuid[]) ORDER BY id`);
  tx.locks.claim('print_jobs', jobs);
  await sql`SELECT id FROM print_jobs WHERE id = ANY(${jobs}::uuid[]) ORDER BY id FOR UPDATE`.execute(tx.trx);

  tx.locks.claim('customers', [customerId]);
  const c = (await sql<{ name: string | null; addresses: unknown; anonymized_at: Date | null; is_blocked: boolean }>`
    SELECT name, saved_addresses_json AS addresses, anonymized_at, is_blocked FROM customers WHERE id = ${customerId}::uuid FOR UPDATE`.execute(tx.trx)).rows[0]!;
  if (c.anonymized_at !== null) return { ok: false, why: 'ALREADY_ERASED' };
  // Read again now that no order or details step for this customer can be in flight.
  const now = (await sql<{ ids: string[] | null; open: number; live: number }>`
    SELECT (SELECT array_agg(id::text ORDER BY id) FROM orders WHERE customer_id = ${customerId}::uuid) AS ids,
           (SELECT count(*)::int FROM orders WHERE customer_id = ${customerId}::uuid AND status <> ALL(${FINAL}::text[])) AS open,
           (SELECT count(*)::int FROM checkout_sessions WHERE customer_phone_e164 = ${phone} AND ${liveSession}) AS live`.execute(tx.trx)).rows[0]!;
  if ((now.ids ?? []).join() !== orders.join()) return { ok: false, why: 'CHANGED' };
  if (now.open > 0 || now.live > 0) return { ok: false, why: 'IN_USE' };

  // Nothing is written before this line, so a refusal above leaves every row as it was.
  await sql`DELETE FROM cod_verification_otps WHERE id = ANY(${otps}::uuid[])`.execute(tx.trx);
  await sql`UPDATE checkout_sessions SET customer_phone_e164 = NULL, delivery_addr_json = NULL, special_instructions = NULL, updated_at = now() WHERE id = ANY(${sessions}::uuid[])`.execute(tx.trx);
  await sql`UPDATE orders SET customer_name = 'DELETED_USER', customer_phone_e164 = 'REDACTED', delivery_address_json = '{"redacted":true}'::jsonb,
              rating_note = NULL, special_instructions = NULL, updated_at = now() WHERE id = ANY(${orders}::uuid[])`.execute(tx.trx);
  await sql`UPDATE print_jobs SET payload_escpos = '' WHERE id = ANY(${jobs}::uuid[])`.execute(tx.trx);
  await sql`DELETE FROM order_view_sessions WHERE order_id = ANY(${orders}::uuid[]) OR checkout_session_id = ANY(${sessions}::uuid[])
              OR checkout_session_id IN (SELECT checkout_session_id FROM orders WHERE id = ANY(${orders}::uuid[]))`.execute(tx.trx);
  await sql`DELETE FROM customer_sessions WHERE customer_id = ${customerId}::uuid`.execute(tx.trx);
  const at = (await sql<{ at: Date }>`
    UPDATE customers SET name = 'DELETED_USER', phone_e164 = 'anon_' || id::text, saved_addresses_json = '[]'::jsonb, anonymized_at = now(), updated_at = now()
     WHERE id = ${customerId}::uuid RETURNING anonymized_at AS at`.execute(tx.trx)).rows[0]!.at;

  const outbox = await ids(tx, sql<{ id: string }>`
    SELECT id::text AS id FROM notification_outbox WHERE order_id = ANY(${orders}::uuid[]) OR recipient_phone = ${phone} ORDER BY id`);
  tx.locks.claim('notification_outbox', outbox);
  await sql`UPDATE notification_outbox SET recipient_phone = 'REDACTED', template_vars_json = '{}'::jsonb WHERE id = ANY(${outbox}::uuid[])`.execute(tx.trx);

  const text = sanitizeFreeText(by.reason).slice(0, 200);
  const personal = /\d{10}|@/.test(text.replace(/[\s-]/g, '')) || noteHoldsCustomerData(text, customerDataOf({ name: c.name ?? '', phone, address: c.addresses }));
  await appendEvent(tx, { aggregate: 'customer', aggregateId: customerId, orderId: null, fromStatus: c.is_blocked ? 'BLOCKED' : 'ACTIVE', toStatus: 'ANONYMIZED',
    actorRole: by.role, actorId: by.id, reason: personal ? EVENT_REASON_WITHHELD : text, metadata: { event: 'ANONYMIZE_CUSTOMER' } });
  return { ok: true, anonymizedAt: at, orders: orders.length };
}
