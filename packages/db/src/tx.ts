// Transaction helper: READ COMMITTED by default (C2 §5.2 relies on row locks + version CAS, not SSI),
// optional per-transaction lock_timeout via set_config(..., is_local = true) so it can never leak into the
// pooled session. The value is passed as a bind parameter, never interpolated.
import { sql, type Kysely, type Transaction, type IsolationLevel } from 'kysely';

export interface TxOptions {
  /** Per-transaction lock_timeout in ms, integer 1..60000. Omit to keep the pool default (3 s). */
  readonly lockTimeoutMs?: number;
  readonly isolation?: IsolationLevel;
}

export async function inTx<DB, T>(db: Kysely<DB>, fn: (trx: Transaction<DB>) => Promise<T>, opts: TxOptions = {}): Promise<T> {
  const lt = opts.lockTimeoutMs;
  if (lt !== undefined && !(Number.isInteger(lt) && lt >= 1 && lt <= 60_000)) {
    throw new RangeError(`lockTimeoutMs must be an integer 1..60000 (got ${lt})`);
  }
  return db
    .transaction()
    .setIsolationLevel(opts.isolation ?? 'read committed')
    .execute(async (trx) => {
      if (lt !== undefined) await sql`SELECT set_config('lock_timeout', ${`${lt}ms`}, true)`.execute(trx);
      return fn(trx);
    });
}
