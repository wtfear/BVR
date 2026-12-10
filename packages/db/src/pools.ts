// Connection pools (C2 §3.2 L151-156) with the C2:L234 server timeouts mirrored client-side, so dev and CI
// behave like the RDS parameter group. BIGINT note (BD-07a): node-postgres returns int8 and int8[] as
// strings by default; we never install a Number parser, so event_seq can never lose precision.
import pg from 'pg';
import { Kysely, PostgresDialect } from 'kysely';

export type PoolKind = 'api' | 'boss' | 'migrator';

const SERVER_TIMEOUTS = {
  statement_timeout: 8_000,
  lock_timeout: 3_000,
  idle_in_transaction_session_timeout: 10_000,
} as const;

export function poolConfig(kind: PoolKind, connectionString: string): pg.PoolConfig {
  if (!connectionString) throw new Error(`poolConfig(${kind}): connection string is required`);
  switch (kind) {
    case 'api':
      return { connectionString, max: 12, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 3_000, application_name: 'bvr-api', ...SERVER_TIMEOUTS };
    case 'boss':
      return { connectionString, max: 6, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000, application_name: 'bvr-boss', ...SERVER_TIMEOUTS };
    case 'migrator':
      // Migrations set lock/statement timeouts per transaction (migrate.ts); no session-wide 8 s cap here.
      return { connectionString, max: 2, connectionTimeoutMillis: 5_000, application_name: 'bvr-migrator' };
  }
}

/**
 * An idle client that errors (server restart, network drop) emits 'error' on the pool; unhandled, that
 * crashes the process. We report it without the connection string (it contains the password).
 */
export function createPool(kind: PoolKind, connectionString: string, onError?: (err: Error) => void): pg.Pool {
  const pool = new pg.Pool(poolConfig(kind, connectionString));
  pool.on('error', onError ?? ((err: Error & { code?: string }) => {
    process.stderr.write(`[bvr-db] idle ${kind} client error: ${err.code ?? 'unknown'} ${err.message}\n`);
  }));
  return pool;
}

export function createKysely<DB = Record<string, never>>(kind: PoolKind, connectionString: string): Kysely<DB> {
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool: createPool(kind, connectionString) }) });
}
