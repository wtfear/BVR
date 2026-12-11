// Customer session cookies (C2:L577, BD-28, BD-63 e; Slice 2.6b, BD-68). Tokens are 256-bit random values; only
// their SHA-256 is stored (order_view_sessions / customer_sessions.token_hash). A replayed Class A/B answer gets a
// fresh token for the same session (a new row with the same scope and expiry), so the first cookie keeps working.
import { createHash, randomBytes } from 'node:crypto';
import { uuidv7 } from 'uuidv7';
import { sql, type DB, type Kysely, type Transaction } from '@bvr/db';
import type { ExecResult } from '@bvr/fsm';
import type { SessionMinter } from '../bridge.js';

type Exec = Kysely<DB> | Transaction<DB>;
export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
/** Cookie values longer than this are not looked up (a 256-bit base64url token is 43 characters). */
const MAX_TOKEN_LEN = 256;
const usable = (t: unknown): t is string => typeof t === 'string' && t.length > 0 && t.length <= MAX_TOKEN_LEN;

/** ngr_order_sess (24 h): minted for the checkout session of SELECT_PREPAID. */
export function orderSessMinter(db: Kysely<DB>): SessionMinter {
  return {
    async mint(exec: Exec, r: ExecResult) {
      if (r.machine !== 'checkout') throw new Error('ngr_order_sess is minted for a checkout session');
      return mintOrderSess(exec, r.id);
    },
    async remint(ref) {
      const v = newToken();
      const n = await sql`INSERT INTO order_view_sessions (id, token_hash, checkout_session_id, order_id, expires_at)
        SELECT ${uuidv7()}::uuid, ${sha256Hex(v)}, checkout_session_id, order_id, expires_at FROM order_view_sessions WHERE id = ${ref}::uuid AND expires_at > now()`.execute(db);
      return Number(n.numAffectedRows ?? 0) === 1 ? v : null;
    },
  };
}
export async function mintOrderSess(exec: Exec, checkoutSessionId: string): Promise<{ value: string; ref: string }> {
  const value = newToken();
  const id = uuidv7();
  await sql`INSERT INTO order_view_sessions (id, token_hash, checkout_session_id, expires_at)
            VALUES (${id}::uuid, ${sha256Hex(value)}, ${checkoutSessionId}::uuid, now() + interval '24 hours')`.execute(exec);
  return { value, ref: id };
}

/** ngr_cust_sess (90 d fixed): minted only after phone proof, i.e. VERIFY_COD_OTP (BD-28). */
export function custSessMinter(db: Kysely<DB>): SessionMinter {
  return {
    async mint(exec: Exec, r: ExecResult) {
      if (r.machine !== 'checkout') throw new Error('ngr_cust_sess is minted for a checkout session');
      const c = (await sql<{ id: string; phone: string }>`
        SELECT c.id::text AS id, c.phone_e164 AS phone FROM checkout_sessions s JOIN customers c ON c.phone_e164 = s.customer_phone_e164
         WHERE s.id = ${r.id}::uuid`.execute(exec)).rows[0];
      if (!c) throw new Error('ngr_cust_sess: the session has no customer');
      const value = newToken();
      const id = uuidv7();
      await sql`INSERT INTO customer_sessions (id, customer_id, phone_e164, token_hash, expires_at)
                VALUES (${id}::uuid, ${c.id}::uuid, ${c.phone}, ${sha256Hex(value)}, now() + interval '90 days')`.execute(exec);
      return { value, ref: id };
    },
    async remint(ref) {
      const v = newToken();
      const n = await sql`INSERT INTO customer_sessions (id, customer_id, phone_e164, token_hash, expires_at)
        SELECT ${uuidv7()}::uuid, customer_id, phone_e164, ${sha256Hex(v)}, expires_at FROM customer_sessions
         WHERE id = ${ref}::uuid AND revoked_at IS NULL AND expires_at > now()`.execute(db);
      return Number(n.numAffectedRows ?? 0) === 1 ? v : null;
    },
  };
}

/** ngr_order_sess (24 h) for an order the customer re-proved by WhatsApp (#15, BD-71): bound to the order too. */
export async function mintOrderSessForOrder(exec: Exec, checkoutSessionId: string, orderId: string): Promise<string> {
  const value = newToken();
  await sql`INSERT INTO order_view_sessions (id, token_hash, checkout_session_id, order_id, expires_at)
            VALUES (${uuidv7()}::uuid, ${sha256Hex(value)}, ${checkoutSessionId}::uuid, ${orderId}::uuid, now() + interval '24 hours')`.execute(exec);
  return value;
}

/** The live ngr_cust_sess (row id, customer, phone), or null (revoked, expired, unknown, anonymised customer). */
export async function custSession(db: Exec, token: unknown): Promise<{ id: string; customerId: string; phone: string } | null> {
  if (!usable(token)) return null;
  return (await sql<{ id: string; customerId: string; phone: string }>`
    SELECT s.id::text AS id, s.customer_id::text AS "customerId", s.phone_e164 AS phone FROM customer_sessions s JOIN customers c ON c.id = s.customer_id
     WHERE s.token_hash = ${sha256Hex(token)} AND s.revoked_at IS NULL AND s.expires_at > now() AND c.anonymized_at IS NULL`.execute(db)).rows[0] ?? null;
}

/** The live ngr_cust_sess phone, or null. */
export async function custSessPhone(db: Exec, token: unknown): Promise<string | null> {
  if (!usable(token)) return null;
  return (await sql<{ phone: string }>`
    SELECT s.phone_e164 AS phone FROM customer_sessions s JOIN customers c ON c.id = s.customer_id
     WHERE s.token_hash = ${sha256Hex(token)} AND s.revoked_at IS NULL AND s.expires_at > now() AND c.anonymized_at IS NULL`.execute(db)).rows[0]?.phone ?? null;
}

/** The checkout session a live ngr_order_sess grants, or null. */
export async function orderSessCheckout(db: Exec, token: unknown): Promise<string | null> {
  if (!usable(token)) return null;
  return (await sql<{ sid: string }>`
    SELECT checkout_session_id::text AS sid FROM order_view_sessions WHERE token_hash = ${sha256Hex(token)} AND expires_at > now()`.execute(db)).rows[0]?.sid ?? null;
}
