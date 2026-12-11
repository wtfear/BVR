// The rows one command may touch: the checkout session, its order, and every payment attempt, assignment,
// COD settlement, live cash row and refund of them (BD-49). They are found with UNLOCKED reads first (RT-11:
// a webhook never locks payment_attempts before checkout_sessions), then locked in BD-07b rank order, then
// read again: if a row appeared or moved in between, the command restarts instead of running on a stale set.
import { sql, type DB, type Kysely, type Transaction } from '@bvr/db';
import { lockRows } from '../gateway/cas.js';
import { GatewayError } from '../gateway/errors.js';
import type { TxCtx } from '../gateway/transaction.js';
import type { ExecMachine } from './types.js';

type Q = Kysely<DB> | Transaction<DB>;

export interface Graph {
  sessionId: string | null;
  orderId: string | null;
  attemptIds: string[];
  assignmentIds: string[];
  cod: boolean;
  cashId: string | null;
  refundIds: string[];
  kotJobIds: string[];
  /** VERIFY_COD_OTP only: the session's newest unconsumed OTP (rank 1b, BD-49(m)(1)). */
  codOtpId: string | null;
}

export class GraphChanged extends Error {
  override readonly name = 'GraphChanged';
}

const first = async <T>(q: Q, b: { execute(q: Q): Promise<{ rows: T[] }> }): Promise<T | undefined> => (await b.execute(q)).rows[0];

/** Session and order the row belongs to (unlocked). Unknown row → NOT_FOUND. */
export async function anchor(q: Q, machine: ExecMachine, id: string): Promise<{ sessionId: string | null; orderId: string | null }> {
  const notFound = () => new GatewayError('NOT_FOUND', { detail: machine });
  switch (machine) {
    case 'checkout': {
      const s = await first<{ id: string; order_id: string | null }>(q, sql`
        SELECT s.id::text AS id, o.id::text AS order_id FROM checkout_sessions s LEFT JOIN orders o ON o.checkout_session_id = s.id WHERE s.id = ${id}::uuid`);
      if (!s) throw notFound();
      return { sessionId: s.id, orderId: s.order_id };
    }
    case 'payment': {
      const a = await first<{ session_id: string | null; order_id: string | null }>(q, sql`
        SELECT COALESCE(pa.checkout_session_id, o.checkout_session_id)::text AS session_id, COALESCE(pa.order_id, so.id)::text AS order_id
          FROM payment_attempts pa LEFT JOIN orders o ON o.id = pa.order_id LEFT JOIN orders so ON so.checkout_session_id = pa.checkout_session_id
         WHERE pa.id = ${id}::uuid`);
      if (!a) throw notFound();
      return { sessionId: a.session_id, orderId: a.order_id };
    }
    default: {
      const orderSql = machine === 'order' ? sql`SELECT id FROM orders WHERE id = ${id}::uuid`
        : machine === 'assignment' ? sql`SELECT order_id AS id FROM delivery_assignments WHERE id = ${id}::uuid`
          : machine === 'cod' ? sql`SELECT order_id AS id FROM cod_settlements WHERE order_id = ${id}::uuid`
            : sql`SELECT order_id AS id FROM refund_ledger WHERE id = ${id}::uuid`;
      const r = await first<{ id: string; session_id: string }>(q, sql`
        SELECT o.id::text AS id, o.checkout_session_id::text AS session_id FROM orders o WHERE o.id = (${orderSql})`);
      if (!r) {
        // A refund of a late capture with no order hangs off its attempt only.
        if (machine === 'refund') {
          const rf = await first<{ session_id: string | null }>(q, sql`
            SELECT pa.checkout_session_id::text AS session_id FROM refund_ledger r JOIN payment_attempts pa ON pa.id = r.payment_attempt_id WHERE r.id = ${id}::uuid`);
          if (rf) return { sessionId: rf.session_id, orderId: null };
        }
        throw notFound();
      }
      return { sessionId: r.session_id, orderId: r.id };
    }
  }
}

const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id).sort();

export async function members(q: Q, sessionId: string | null, orderId: string | null, withKot: boolean, withCodOtp = false): Promise<Graph> {
  const attempts = await sql<{ id: string }>`
    SELECT id::text AS id FROM payment_attempts
     WHERE (${sessionId}::uuid IS NOT NULL AND checkout_session_id = ${sessionId}::uuid) OR (${orderId}::uuid IS NOT NULL AND order_id = ${orderId}::uuid)`.execute(q);
  const g: Graph = { sessionId, orderId, attemptIds: ids(attempts.rows), assignmentIds: [], cod: false, cashId: null, refundIds: [], kotJobIds: [], codOtpId: null };
  if (withCodOtp && sessionId !== null) g.codOtpId = (await first<{ id: string }>(q, codOtpQuery(sessionId)))?.id ?? null;
  if (orderId !== null) {
    g.assignmentIds = ids((await sql<{ id: string }>`SELECT id::text AS id FROM delivery_assignments WHERE order_id = ${orderId}::uuid`.execute(q)).rows);
    g.cod = (await sql`SELECT 1 FROM cod_settlements WHERE order_id = ${orderId}::uuid`.execute(q)).rows.length > 0;
    g.cashId = (await first<{ id: string }>(q, sql`
      SELECT id::text AS id FROM cash_handover_ledger WHERE order_id = ${orderId}::uuid AND status IN ('PENDING_HANDOVER','ACKNOWLEDGED')`))?.id ?? null;
    if (withKot) {
      g.kotJobIds = ids((await sql<{ id: string }>`
        SELECT id::text AS id FROM print_jobs WHERE order_id = ${orderId}::uuid AND job_type IN ('KOT_SLIP','KOT_REPRINT')`.execute(q)).rows);
    }
  }
  g.refundIds = ids((await sql<{ id: string }>`
    SELECT id::text AS id FROM refund_ledger
     WHERE (${orderId}::uuid IS NOT NULL AND order_id = ${orderId}::uuid) OR payment_attempt_id = ANY(${g.attemptIds}::uuid[])`.execute(q)).rows);
  return g;
}

/** The OTP VERIFY_COD_OTP spends (C1:L183): the newest unconsumed one sent to the session's phone during this session. */
export const codOtpQuery = (sessionId: string) => sql<{ id: string }>`
  SELECT o.id::text AS id FROM cod_verification_otps o JOIN checkout_sessions s ON s.id = ${sessionId}::uuid
   WHERE o.phone_e164 = s.customer_phone_e164 AND o.created_at >= s.created_at AND o.consumed_at IS NULL
   ORDER BY o.created_at DESC, o.id DESC LIMIT 1`;

/** Locks the graph in BD-07b order: 1 session · 1b COD OTP · 2 order · 2b KOT jobs · 3 attempts · 4 assignments · 5 COD · 5b cash · 6 refunds. */
export async function lockGraph(tx: TxCtx, g: Graph): Promise<void> {
  if (g.sessionId !== null) await lockRows(tx, 'checkout_sessions', [g.sessionId]);
  if (g.codOtpId !== null) {
    tx.locks.claim('cod_verification_otps', [g.codOtpId]);
    await sql`SELECT id FROM cod_verification_otps WHERE id = ${g.codOtpId}::uuid FOR UPDATE`.execute(tx.trx);
  }
  if (g.orderId !== null) await lockRows(tx, 'orders', [g.orderId]);
  if (g.kotJobIds.length > 0) {
    tx.locks.claim('print_jobs', g.kotJobIds);
    await sql`SELECT id FROM print_jobs WHERE id = ANY(${g.kotJobIds}::uuid[]) ORDER BY id FOR UPDATE`.execute(tx.trx);
  }
  await lockRows(tx, 'payment_attempts', g.attemptIds);
  await lockRows(tx, 'delivery_assignments', g.assignmentIds);
  if (g.cod && g.orderId !== null) await lockRows(tx, 'cod_settlements', [g.orderId]);
  if (g.cashId !== null) {
    tx.locks.claim('cash_handover_ledger', [g.cashId]);
    await sql`SELECT id FROM cash_handover_ledger WHERE id = ${g.cashId}::uuid FOR UPDATE`.execute(tx.trx);
  }
  await lockRows(tx, 'refund_ledger', g.refundIds);
}

const same = (a: Graph, b: Graph) => JSON.stringify(a) === JSON.stringify(b);

/** Unlocked discovery → lock → locked re-read. Throws GraphChanged when the set moved (the caller retries). */
export async function discoverAndLock(db: Kysely<DB>, tx: TxCtx, start: { machine: ExecMachine; id: string } | { orderId: string } | null, withKot: boolean, withCodOtp = false): Promise<Graph> {
  if (start === null) return { sessionId: null, orderId: null, attemptIds: [], assignmentIds: [], cod: false, cashId: null, refundIds: [], kotJobIds: [], codOtpId: null };
  const resolve = async (q: Q) => {
    const a = 'orderId' in start ? await anchor(q, 'order', start.orderId) : await anchor(q, start.machine, start.id);
    return members(q, a.sessionId, a.orderId, withKot, withCodOtp);
  };
  const before = await resolve(db);
  await lockGraph(tx, before);
  const after = await resolve(tx.trx);
  if (!same(before, after)) throw new GraphChanged('rows joined or left the command graph while locking');
  return after;
}
