// Server timeouts on live runtime connections (C2:L234; audit 2026-12-11). PostgreSQL itself defaults all three to
// 0 and no role-level default exists, so the pools are the only place they come from: assert that a real
// app_runtime connection from the api and boss pools carries them, and that two of them actually fire.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { sql, type Kysely } from 'kysely';
import { createKysely } from '../src/pools.js';
import { createTestDb, type TestDb } from './support/pg16.js';

let tdb: TestDb;
const pools: Kysely<Record<string, never>>[] = [];
beforeAll(async () => { tdb = await createTestDb(); });
afterAll(async () => {
  await Promise.all(pools.map((p) => p.destroy()));
  await tdb?.drop();
});

const runtime = (kind: 'api' | 'boss') => {
  const db = createKysely(kind, tdb.url('app_runtime'));
  pools.push(db);
  return db;
};
const code = async (p: Promise<unknown>): Promise<string> => {
  try { await p; return 'ok'; } catch (e) { return (e as { code?: string }).code ?? 'error'; }
};

describe('pool server timeouts (C2:L234)', () => {
  it('the server default is 0 for all three, so nothing but the pool sets them', async () => {
    const c = new pg.Client({ connectionString: tdb.url('app_runtime') });
    await c.connect();
    try {
      const r = await c.query(`SELECT current_setting('statement_timeout') AS st, current_setting('lock_timeout') AS lt,
        current_setting('idle_in_transaction_session_timeout') AS it`);
      expect(r.rows[0]).toEqual({ st: '0', lt: '0', it: '0' });
    } finally {
      await c.end();
    }
  });

  it.each(['api', 'boss'] as const)('a %s pool connection is app_runtime with 8 s statement, 3 s lock, 10 s idle-in-transaction, application_name bvr-%s', async (kind) => {
    const r = await sql<{ u: string; st: string; lt: string; it: string; app: string }>`SELECT current_user AS u, current_setting('statement_timeout') AS st,
      current_setting('lock_timeout') AS lt, current_setting('idle_in_transaction_session_timeout') AS it, current_setting('application_name') AS app`.execute(runtime(kind));
    expect(r.rows[0]).toEqual({ u: 'app_runtime', st: '8s', lt: '3s', it: '10s', app: `bvr-${kind}` });
  });

  it('lock_timeout fires: waiting on a held lock fails with 55P03 after about 3 s, not forever', async () => {
    const holder = new pg.Client({ connectionString: tdb.url('app_runtime') });
    await holder.connect();
    try {
      await holder.query('SELECT pg_advisory_lock(424242)');
      const t0 = Date.now();
      expect(await code(sql`SELECT pg_advisory_lock(424242)`.execute(runtime('api')))).toBe('55P03');
      const waited = Date.now() - t0;
      expect(waited).toBeGreaterThanOrEqual(2_500);
      expect(waited).toBeLessThan(7_000);
    } finally {
      await holder.end();
    }
  });

  it('statement_timeout fires: a 9 s statement is cancelled with 57014 after about 8 s', async () => {
    const t0 = Date.now();
    expect(await code(sql`SELECT pg_sleep(9)`.execute(runtime('api')))).toBe('57014');
    expect(Date.now() - t0).toBeLessThan(8_900);
  }, 20_000);
});
