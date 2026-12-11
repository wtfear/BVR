// Slice 1.3 — migration runner, pools and tx helper on live PostgreSQL 16 (BD-R06, BD-31, C2:L148-157, C2:L234).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sql } from 'kysely';
import { migrate } from '../src/migrate.js';
import { createPool, createKysely } from '../src/pools.js';
import { inTx } from '../src/tx.js';
import { createTestDb, adminQuery, type TestDb } from './support/pg16.js';

let db: TestDb;
const ALL_VERSIONS = ['0001_init_v2', '0002_stage4b_deltas', '0003_prd_deltas', '0004_dual_printer_kot_mode', '0005_bvr_import_keys_and_settings', '0006_bvr_integrity_hardening', '0007_bvr_fk_indexes_and_stats_checks', '0008_bvr_staff_auth_v2']; // gitleaks:allow (migration file names, not a key)
beforeEach(async () => {
  db = await createTestDb();
});
afterEach(async () => {
  await db.drop();
});

const dirWith = (files: Record<string, string>): URL => {
  const d = mkdtempSync(path.join(tmpdir(), 'bvr-mig-'));
  for (const [n, c] of Object.entries(files)) writeFileSync(path.join(d, n), c);
  return pathToFileURL(d + path.sep);
};
const ledger = async (): Promise<string[]> =>
  (await adminQuery<{ version: string }>(db, 'SELECT version FROM bvr_meta.schema_migrations ORDER BY version')).rows.map((r) => r.version);
const tableCount = async (): Promise<number> =>
  Number((await adminQuery<{ n: string }>(db, "SELECT count(*) AS n FROM pg_tables WHERE schemaname='public'")).rows[0]?.n);

describe('migrate() on PG16', () => {
  it('applies every migration in order as app_migrator; ledger rows carry the file sha256', async () => {
    const r = await migrate({ connectionString: db.url('app_migrator') });
    expect(r.applied).toEqual(ALL_VERSIONS);
    expect(await ledger()).toEqual(r.applied);
    expect(await tableCount()).toBe(32); // 0008 adds staff_auth_challenges, staff_recovery_codes (BD-64)
    const own = await adminQuery<{ o: string }>(db, "SELECT DISTINCT tableowner AS o FROM pg_tables WHERE schemaname IN ('public','bvr_meta')");
    expect(own.rows.map((x) => x.o)).toEqual(['app_migrator']);
    const priv = await adminQuery<{ b: boolean; r: boolean }>(db, "SELECT has_table_privilege('app_backup','bvr_meta.schema_migrations','SELECT') AS b, has_schema_privilege('app_runtime','bvr_meta','USAGE') AS r");
    expect(priv.rows[0]).toEqual({ b: true, r: false }); // pg_dump as app_backup can read the ledger; runtime cannot
  });

  it('second run is a no-op (exit gate: migrate twice)', async () => {
    await migrate({ connectionString: db.url('app_migrator') });
    const r = await migrate({ connectionString: db.url('app_migrator') });
    expect(r.applied).toEqual([]);
    expect(await ledger()).toEqual(ALL_VERSIONS);
  });

  it('refuses to run as any role other than app_migrator (default privileges would be wrong)', async () => {
    await expect(migrate({ connectionString: db.url('postgres') })).rejects.toThrow(/app_migrator/);
    await expect(migrate({ connectionString: db.url('app_runtime') })).rejects.toThrow(/app_migrator/);
    expect(await tableCount()).toBe(0);
  });

  it('refuses when a ledger hash differs from the file, applying nothing further (BD-R06)', async () => {
    await migrate({ connectionString: db.url('app_migrator'), dir: dirWith({ '0001_a.sql': 'CREATE TABLE a (x int);\n' }) });
    await adminQuery(db, "UPDATE bvr_meta.schema_migrations SET sha256 = repeat('0', 64)");
    const dir = dirWith({ '0001_a.sql': 'CREATE TABLE a (x int);\n', '0002_b.sql': 'CREATE TABLE b (x int);\n' });
    await expect(migrate({ connectionString: db.url('app_migrator'), dir })).rejects.toThrow(/0001_a.*changed/);
    expect(await ledger()).toEqual(['0001_a']);
  });

  it('a failing file rolls back completely: no partial objects, no ledger row (crash safety)', async () => {
    const dir = dirWith({
      '0001_a.sql': 'CREATE TABLE a (x int);\n',
      '0002_b.sql': 'CREATE TABLE b (x int);\nSELECT 1/0;\n',
    });
    await expect(migrate({ connectionString: db.url('app_migrator'), dir })).rejects.toThrow(/0002_b.*division by zero/);
    expect(await ledger()).toEqual(['0001_a']);
    const b = await adminQuery(db, "SELECT 1 FROM pg_tables WHERE tablename = 'b'");
    expect(b.rowCount).toBe(0);
  });

  it('two runners racing on an empty database apply each file exactly once', async () => {
    const opts = { connectionString: db.url('app_migrator') };
    const [x, y] = await Promise.all([migrate(opts), migrate(opts)]);
    expect([...x.applied, ...y.applied].sort()).toEqual(ALL_VERSIONS);
    expect(await ledger()).toEqual(ALL_VERSIONS);
  });

  it('each file runs with its own lock_timeout, statement_timeout and a fixed search_path', async () => {
    const dir = dirWith({
      '0001_probe.sql':
        "CREATE TABLE probe AS SELECT current_setting('lock_timeout') AS lt, current_setting('statement_timeout') AS st, current_setting('search_path') AS sp;\n",
    });
    await migrate({ connectionString: db.url('app_migrator'), dir });
    const r = await adminQuery<{ lt: string; st: string; sp: string }>(db, 'SELECT lt, st, sp FROM public.probe');
    expect(r.rows[0]).toEqual({ lt: '5s', st: '2min', sp: 'public' });
  });

  it('a migration blocked by a held lock fails on lock_timeout instead of hanging', async () => {
    await migrate({ connectionString: db.url('app_migrator'), dir: dirWith({ '0001_a.sql': 'CREATE TABLE a (x int);\n' }) });
    const holder = createPool('migrator', db.url('app_migrator'));
    const c = await holder.connect();
    try {
      await c.query('BEGIN; LOCK TABLE a IN ACCESS EXCLUSIVE MODE');
      const dir = dirWith({ '0001_a.sql': 'CREATE TABLE a (x int);\n', '0002_b.sql': 'ALTER TABLE a ADD COLUMN y int;\n' });
      const t0 = Date.now();
      await expect(migrate({ connectionString: db.url('app_migrator'), dir })).rejects.toThrow(/lock timeout/);
      expect(Date.now() - t0).toBeLessThan(15_000);
    } finally {
      await c.query('ROLLBACK');
      c.release();
      await holder.end();
    }
    expect(await ledger()).toEqual(['0001_a']);
  });
});

describe('pools and BIGINT (C2 §3.2, BD-07a event_seq)', () => {
  it('api pool connects as app_runtime with the C2:L234 session timeouts', async () => {
    await migrate({ connectionString: db.url('app_migrator') });
    const pool = createPool('api', db.url('app_runtime'));
    try {
      const r = await pool.query<{ u: string; st: string; lt: string; it: string; app: string }>(
        "SELECT current_user AS u, current_setting('statement_timeout') AS st, current_setting('lock_timeout') AS lt, current_setting('idle_in_transaction_session_timeout') AS it, current_setting('application_name') AS app",
      );
      expect(r.rows[0]).toEqual({ u: 'app_runtime', st: '8s', lt: '3s', it: '10s', app: 'bvr-api' });
    } finally {
      await pool.end();
    }
  });

  it('BIGINT values above 2^53 stay exact strings through pg and Kysely', async () => {
    const big = '9007199254740993'; // 2^53 + 1, not representable as a JS number
    const k = createKysely('api', db.url('app_runtime'));
    try {
      const viaKysely = await sql<{ v: string }>`SELECT ${big}::bigint AS v`.execute(k);
      expect(viaKysely.rows[0]?.v).toBe(big);
      const arr = await sql<{ v: string[] }>`SELECT ARRAY[${big}::bigint] AS v`.execute(k);
      expect(arr.rows[0]?.v).toEqual([big]);
    } finally {
      await k.destroy();
    }
  });
});

describe('IST business dates (CLAUDE.md §6)', () => {
  it('DATE columns come back as YYYY-MM-DD strings, never shifted by the host timezone', async () => {
    const k = createKysely('api', db.url('app_runtime'));
    try {
      const r = await sql<{ d: unknown; ts: unknown }>`SELECT DATE '2026-12-10' AS d, TIMESTAMPTZ '2026-12-10 00:30:00+05:30' AS ts`.execute(k);
      expect(r.rows[0]?.d).toBe('2026-12-10');
      expect(r.rows[0]?.ts).toEqual(new Date('2026-12-09T19:00:00.000Z'));
    } finally {
      await k.destroy();
    }
  });
});

describe('inTx (tx helper)', () => {
  it('commits on success, rolls back on throw, and applies SET LOCAL lock_timeout only inside', async () => {
    await migrate({ connectionString: db.url('app_migrator'), dir: dirWith({ '0001_a.sql': 'CREATE TABLE a (x int);\n' }) });
    const k = createKysely('api', db.url('app_runtime'));
    try {
      const lt = await inTx(k, async (trx) => {
        await sql`INSERT INTO a VALUES (1)`.execute(trx);
        return (await sql<{ v: string }>`SELECT current_setting('lock_timeout') AS v`.execute(trx)).rows[0]?.v;
      }, { lockTimeoutMs: 1_500 });
      expect(lt).toBe('1500ms');
      await expect(
        inTx(k, async (trx) => {
          await sql`INSERT INTO a VALUES (2)`.execute(trx);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      const rows = await sql<{ x: number }>`SELECT x FROM a ORDER BY x`.execute(k);
      expect(rows.rows.map((r) => r.x)).toEqual([1]);
      const after = await sql<{ v: string }>`SELECT current_setting('lock_timeout') AS v`.execute(k);
      expect(after.rows[0]?.v).toBe('3s'); // pool default restored: SET LOCAL never leaks to the pooled session
    } finally {
      await k.destroy();
    }
  });

  it('rejects an out-of-range lock timeout before touching the database', async () => {
    const k = createKysely('api', db.url('app_runtime'));
    try {
      await expect(inTx(k, async () => 1, { lockTimeoutMs: 0 })).rejects.toThrow(/lockTimeoutMs/);
      await expect(inTx(k, async () => 1, { lockTimeoutMs: 1.5 })).rejects.toThrow(/lockTimeoutMs/);
    } finally {
      await k.destroy();
    }
  });
});
