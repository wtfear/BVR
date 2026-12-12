// Shared by the Cashfree webhook (#80), cf-recon and the #12 sync (Slice 2.7, BD-69): the facts a capture needs and
// one gateway transaction with the executor's graph retry.
import { sql, type DB, type Kysely } from '@bvr/db';
import { executeCommandInTx, GraphChanged, GatewayError, runTransition, type Command, type ExecResult, type Facts, type TxCtx } from '@bvr/fsm';
import type { BridgeDeps } from '../bridge.js';
import { GST_MODE, lookupCart, storeNow } from './catalog.js';

const MAX_GRAPH_RETRIES = 3;

/**
 * Facts for a capture that may create an order (C1:L227 → SM1 PAYMENT_CAPTURED): store state on the business
 * clock, stock of the frozen cart, GST mode. A doorstep attempt has no cart, so stock is not a question there.
 * Missing facts would park the order in EXCEPTION_REVIEW (E24), never lose the money.
 */
export async function captureFacts(db: Kysely<DB>, attemptId: string, nowMs: number): Promise<Facts> {
  const s = (await sql<{ cart: unknown }>`
    SELECT cs.cart_snapshot_json AS cart FROM payment_attempts pa JOIN checkout_sessions cs ON cs.id = pa.checkout_session_id
     WHERE pa.id = ${attemptId}::uuid`.execute(db)).rows[0];
  const lines = Array.isArray(s?.cart) ? (s.cart as Array<{ variant_id: string; qty: number }>) : [];
  const stockValid = s ? (await lookupCart(db, lines.map((l) => ({ variant_id: l.variant_id, qty: l.qty })))).ok : true;
  return { store: (await storeNow(db, nowMs)).state, stockValid, gstMode: GST_MODE };
}

/** Runs a gateway transaction again from the start when the rows it needs changed while it was locking them. */
export async function retryGraph<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); } catch (e) {
      if (!(e instanceof GraphChanged)) throw e;
      if (attempt >= MAX_GRAPH_RETRIES) throw new GatewayError('VERSION_CONFLICT', { detail: 'ROWS_CHANGED_WHILE_LOCKING' });
    }
  }
}

/**
 * One gateway transaction: `before` runs first (it may answer instead of the command, e.g. a webhook duplicate),
 * then the command. A graph that changed while locking is retried from the start, as executeCommand does.
 */
export function runCommand<T>(d: BridgeDeps, db: Kysely<DB>, cmd: Command, before?: (tx: TxCtx) => Promise<T | undefined>): Promise<ExecResult | T> {
  const execInTx = d.execInTx ?? executeCommandInTx;
  return retryGraph(() => runTransition(db, d.ports, async (tx) => {
    const early = before ? await before(tx) : undefined;
    return early !== undefined ? early : execInTx(db, tx, d.exec, cmd);
  }));
}

/** A deterministic refusal (a guard said no): retrying the same event can only be refused again. */
export function isDeterministicRefusal(e: unknown): boolean {
  return e instanceof GatewayError && e.code === 'INVALID_STATE_TRANSITION';
}

/** A unique violation (SQLSTATE 23505), however the driver or the gateway wrapped it. */
export function isUniqueViolation(e: unknown): boolean {
  for (let x: unknown = e, i = 0; x && i < 4; x = (x as { cause?: unknown }).cause, i++) {
    if ((x as { code?: unknown }).code === '23505') return true;
  }
  return false;
}
