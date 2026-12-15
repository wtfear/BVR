// BD-26(a): Class B Txn 1 of SELECT_PREPAID / RETRY_PREPAID starts with ONE conditional UPDATE (a read-then-
// check would leave the sweep race open). It takes the rank-1 row lock that serializes it against the expiry
// sweep; under READ COMMITTED a waiting UPDATE re-checks the committed row. version is not bumped.
// 33 min = 28 min attempt expiry + 5 min (C1's GREATEST(expires_at, attempt.expires_at + 5m); BD-109 timers).
// BD-44c: on refusal, expired/ABANDONED → SESSION_EXPIRED (catalog: 410); another live state → VERSION_CONFLICT.
import { sql } from '@bvr/db';
import type { CheckoutSessionStatus } from '@bvr/contracts/types';
import { GatewayError } from './errors.js';
import { PAYMENT_TIMERS } from '../pure/paymentTimers.js';
import type { TxCtx } from './transaction.js';

export const CLASS_B_CHECKOUT_EXTENSION_MIN: number = PAYMENT_TIMERS.checkoutClassBExtensionMin;

export async function extendCheckoutForClassB(tx: TxCtx, sessionId: string, expected: CheckoutSessionStatus): Promise<void> {
  tx.locks.claim('checkout_sessions', [sessionId]);
  const r = await sql<{ id: string }>`
    UPDATE checkout_sessions SET expires_at = GREATEST(expires_at, now() + make_interval(mins => ${CLASS_B_CHECKOUT_EXTENSION_MIN}))
     WHERE id = ${sessionId}::uuid AND status = ${expected} AND expires_at > now()
    RETURNING id`.execute(tx.trx);
  if (r.rows.length === 1) return;
  const cur = (await sql<{ status: string; version: number; expired: boolean }>`
    SELECT status, version, expires_at <= now() AS expired FROM checkout_sessions WHERE id = ${sessionId}::uuid`.execute(tx.trx)).rows[0];
  if (!cur) throw new GatewayError('NOT_FOUND', { detail: 'checkout_sessions' });
  if (cur.expired || cur.status === 'ABANDONED') throw new GatewayError('SESSION_EXPIRED');
  throw new GatewayError('VERSION_CONFLICT', { current: { status: cur.status, version: cur.version } });
}
