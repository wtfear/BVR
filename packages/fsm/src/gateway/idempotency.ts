// Lock-first idempotency (C1:L45 Law #2; C2 §5.4 L298-308; BD-R12; BD-44). The key row is rank 0, so it is
// always claimed first. One upsert claims a fresh key, an expired key (TTL 24 h, BD-44b) or a Class B lease
// that went stale with the identical request (actor + hash). Anything else is answered from the stored row:
// different actor/body → IDEMPOTENCY_HASH_MISMATCH (422); COMPLETED → replay; live lease → IN_PROGRESS (409).
import { sql } from '@bvr/db';
import { GatewayError } from './errors.js';
import { runTransition, type GatewayPorts, type TxCtx } from './transaction.js';
import type { DB, Kysely } from '@bvr/db';

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const CLASS_B_LEASE_S = 30;

export interface IdempotencyClaim { key: string; actorId: string; requestHash: string }
export interface StoredResponse { code: number; body: unknown }
export interface IdempotentResult extends StoredResponse { replayed: boolean }

type ClaimResult = { kind: 'fresh'; reclaimed: boolean } | { kind: 'replay'; response: StoredResponse };

async function claimKey(tx: TxCtx, c: IdempotencyClaim, lease: boolean): Promise<ClaimResult> {
  tx.locks.claim('idempotency_keys', [c.key]);
  const ttlS = IDEMPOTENCY_TTL_MS / 1000;
  const won = await sql<{ inserted: boolean }>`
    INSERT INTO idempotency_keys AS k (key, actor_id, request_hash, status, locked_until, expires_at, created_at)
    VALUES (${c.key}, ${c.actorId}, ${c.requestHash}, 'IN_PROGRESS',
            CASE WHEN ${lease}::boolean THEN now() + make_interval(secs => ${CLASS_B_LEASE_S}) END,
            now() + make_interval(secs => ${ttlS}), now())
    ON CONFLICT (key) DO UPDATE SET
      actor_id = EXCLUDED.actor_id, request_hash = EXCLUDED.request_hash, status = 'IN_PROGRESS',
      response_code = NULL, response_json = NULL, locked_until = EXCLUDED.locked_until,
      expires_at = CASE WHEN k.expires_at <= now() THEN EXCLUDED.expires_at ELSE k.expires_at END,
      created_at = CASE WHEN k.expires_at <= now() THEN EXCLUDED.created_at ELSE k.created_at END
    WHERE k.expires_at <= now()
       OR (k.status = 'IN_PROGRESS' AND k.locked_until < now() AND k.request_hash = EXCLUDED.request_hash AND k.actor_id = EXCLUDED.actor_id)
    RETURNING (xmax = 0) AS inserted`.execute(tx.trx);
  const row = won.rows[0];
  if (row) return { kind: 'fresh', reclaimed: !row.inserted };

  const cur = (await sql<{ actor_id: string; request_hash: string; status: string; response_code: number | null; response_json: unknown }>`
    SELECT actor_id, request_hash, status, response_code, response_json FROM idempotency_keys WHERE key = ${c.key}`.execute(tx.trx)).rows[0];
  if (!cur) throw new GatewayError('IDEMPOTENCY_IN_PROGRESS', { retryAfterS: 1, detail: 'KEY_RELEASED_CONCURRENTLY' });
  if (cur.actor_id !== c.actorId || cur.request_hash !== c.requestHash) throw new GatewayError('IDEMPOTENCY_HASH_MISMATCH');
  if (cur.status === 'COMPLETED' && cur.response_code !== null) return { kind: 'replay', response: { code: cur.response_code, body: cur.response_json } };
  throw new GatewayError('IDEMPOTENCY_IN_PROGRESS', { retryAfterS: 1 });
}

async function completeKey(tx: TxCtx, key: string, r: StoredResponse): Promise<void> {
  tx.locks.claim('idempotency_keys', [key]);
  await sql`UPDATE idempotency_keys SET status = 'COMPLETED', locked_until = NULL, response_code = ${r.code}, response_json = ${JSON.stringify(r.body ?? null)}::jsonb
             WHERE key = ${key}`.execute(tx.trx);
}

/** Class A: claim, mutate and store the response in ONE transaction; a failed mutation leaves no key behind. */
export async function runClassA(
  db: Kysely<DB>, ports: GatewayPorts, claim: IdempotencyClaim, fn: (tx: TxCtx) => Promise<StoredResponse>,
): Promise<IdempotentResult> {
  return runTransition(db, ports, async (tx) => {
    const c = await claimKey(tx, claim, false);
    if (c.kind === 'replay') return { ...c.response, replayed: true };
    const r = await fn(tx);
    await completeKey(tx, claim.key, r);
    return { ...r, replayed: false };
  });
}

/** Outcome of the external call. The adapter (Slice 2) folds the RT-03 probe into it: 'unknown' = still ambiguous. */
export type ExternalOutcome<R> = { kind: 'ok'; value: R } | { kind: 'failed'; value?: unknown } | { kind: 'unknown' };

export interface ClassBSpec<I, R> {
  claim: IdempotencyClaim;
  /** Txn 1: persist intent (e.g. payment_attempts INITIATED). `reclaimed` = a stale lease of this same request: reuse its intent. */
  txn1(tx: TxCtx, info: { reclaimed: boolean }): Promise<I>;
  /** The external call, outside any transaction. A throw counts as 'unknown'. */
  call(intent: I): Promise<ExternalOutcome<R>>;
  /** Txn 2: finalize (ok), mark failed (failed) or leave for recon (unknown). */
  txn2(tx: TxCtx, intent: I, outcome: ExternalOutcome<R>): Promise<StoredResponse>;
}

/**
 * Class B (C2:L301-308): Txn 1 takes a 30 s lease + persists intent and commits BEFORE the call; Txn 2 finalizes.
 * ok → key COMPLETED with the response. failed → key DELETED (a retry may run again). unknown → lease released
 * (locked_until = now()) so the identical retry reclaims it at once and reuses the same intent, then
 * GATEWAY_TIMEOUT_RETRY (Retry-After 2) is thrown (BD-44d).
 */
export async function runClassB<I, R>(db: Kysely<DB>, ports: GatewayPorts, spec: ClassBSpec<I, R>): Promise<IdempotentResult> {
  const first = await runTransition(db, ports, async (tx) => {
    const c = await claimKey(tx, spec.claim, true);
    if (c.kind === 'replay') return { kind: 'replay' as const, result: { ...c.response, replayed: true } };
    return { kind: 'intent' as const, intent: await spec.txn1(tx, { reclaimed: c.reclaimed }) };
  });
  if (first.kind === 'replay') return first.result;
  const intent = first.intent;

  let outcome: ExternalOutcome<R>;
  try {
    outcome = await spec.call(intent);
  } catch {
    outcome = { kind: 'unknown' };
  }

  const response = await runTransition(db, ports, async (tx) => {
    tx.locks.claim('idempotency_keys', [spec.claim.key]);
    const lease = (await sql<{ request_hash: string; status: string }>`
      SELECT request_hash, status FROM idempotency_keys WHERE key = ${spec.claim.key} FOR UPDATE`.execute(tx.trx)).rows[0];
    if (!lease || lease.status !== 'IN_PROGRESS' || lease.request_hash !== spec.claim.requestHash) {
      throw new GatewayError('IDEMPOTENCY_IN_PROGRESS', { retryAfterS: 1, detail: 'LEASE_LOST' });
    }
    const r = await spec.txn2(tx, intent, outcome);
    if (outcome.kind === 'ok') await completeKey(tx, spec.claim.key, r);
    else if (outcome.kind === 'failed') await sql`DELETE FROM idempotency_keys WHERE key = ${spec.claim.key} AND status = 'IN_PROGRESS'`.execute(tx.trx);
    else await sql`UPDATE idempotency_keys SET locked_until = now() WHERE key = ${spec.claim.key}`.execute(tx.trx);
    return r;
  });
  if (outcome.kind === 'unknown') throw new GatewayError('GATEWAY_TIMEOUT_RETRY', { retryAfterS: 2 });
  return { ...response, replayed: false };
}
