// Version CAS on the six versioned aggregates (CLAUDE.md §5: no raw status UPDATEs). Table and key names
// come from a closed union below, never from input, so sql.raw is only ever given these constants.
import { sql } from '@bvr/db';
import { GatewayError, type RowState } from './errors.js';
import type { TxCtx } from './transaction.js';

export type VersionedTable = 'checkout_sessions' | 'orders' | 'payment_attempts' | 'delivery_assignments' | 'cod_settlements' | 'refund_ledger';

const KEY: Record<VersionedTable, 'id' | 'order_id'> = {
  checkout_sessions: 'id',
  orders: 'id',
  payment_attempts: 'id',
  delivery_assignments: 'id',
  cod_settlements: 'order_id', // its PK (0001)
  refund_ledger: 'id',
};
const ident = (t: VersionedTable) => ({ table: sql.raw(t), key: sql.raw(KEY[t]) });

/** SELECT … FOR UPDATE in ascending key order, after declaring the locks (BD-07b). */
export async function lockRows(tx: TxCtx, table: VersionedTable, ids: readonly string[]): Promise<Map<string, RowState>> {
  const sorted = [...new Set(ids.map((i) => i.toLowerCase()))].sort();
  if (sorted.length === 0) return new Map(); // no rows, no lock: fine at any point, even after the events (BD-76)
  tx.locks.claim(table, sorted);
  const { table: t, key } = ident(table);
  const r = await sql<{ id: string } & RowState>`
    SELECT ${key}::text AS id, status, version FROM ${t} WHERE ${key} = ANY(${sorted}::uuid[]) ORDER BY ${key} FOR UPDATE`.execute(tx.trx);
  return new Map(r.rows.map((row) => [row.id, { status: row.status, version: row.version }]));
}

export interface CasInput { table: VersionedTable; id: string; expectedVersion: number; from: string; to: string }

/** status: from → to only at the expected version; otherwise VERSION_CONFLICT with the latest row, or NOT_FOUND. */
export async function casTransition(tx: TxCtx, c: CasInput): Promise<{ version: number }> {
  tx.locks.claim(c.table, [c.id]);
  const { table: t, key } = ident(c.table);
  const r = await sql<{ version: number }>`
    UPDATE ${t} SET status = ${c.to}, version = version + 1, updated_at = now()
     WHERE ${key} = ${c.id}::uuid AND version = ${c.expectedVersion} AND status = ${c.from}
    RETURNING version`.execute(tx.trx);
  const row = r.rows[0];
  if (row) return { version: row.version };
  const cur = (await sql<RowState>`SELECT status, version FROM ${t} WHERE ${key} = ${c.id}::uuid`.execute(tx.trx)).rows[0];
  if (!cur) throw new GatewayError('NOT_FOUND', { detail: c.table });
  throw new GatewayError('VERSION_CONFLICT', { current: { status: cur.status, version: cur.version } });
}
