// pg-boss 12 spike (Slice 2.0, BD-54; closes the BD-27 Slice 2 check). pg-boss runs as app_runtime in the
// pre-created `pgboss` schema (README errata #1, init-db.sql), needs no TEMP and no extension, stays inside
// the C2 §3.2 boss pool (max 6, C2:L155) with the C2:L234 session timeouts, and dedupes by singletonKey.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { migrate } from '@bvr/db';
import { createTestDb, adminQuery, type TestDb } from '../../../../packages/db/test/support/pg16.js';
import { createBoss, ensureQueues, bossEnqueuer, QUEUE_NAMES, WORKER_OPTIONS, BOSS_SCHEMA } from '../../src/workers/boss.js';
import type { PgBoss } from 'pg-boss';

let tdb: TestDb;
let boss: PgBoss;
const errors: Error[] = [];

const bossConns = async () => Number((await adminQuery<{ n: string }>(tdb,
  "SELECT count(*)::text AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'bvr-boss'")).rows[0]!.n);

beforeAll(async () => {
  tdb = await createTestDb();
  await migrate({ connectionString: tdb.url('app_migrator') });
  boss = createBoss(tdb.url('app_runtime'), (e) => errors.push(e));
  await boss.start();
  await ensureQueues(boss);
});

afterAll(async () => {
  await boss?.stop({ graceful: false, close: true }).catch(() => undefined);
  await tdb?.drop();
});

describe('pg-boss 12 as app_runtime (BD-27, BD-54)', () => {
  it('installs only into the pgboss schema, with no TEMP privilege and no extension (BD-27)', async () => {
    const { rows: [priv] } = await adminQuery<{ temp: boolean; create: boolean }>(tdb,
      "SELECT has_database_privilege('app_runtime', current_database(), 'TEMP') AS temp, has_database_privilege('app_runtime', current_database(), 'CREATE') AS create");
    expect(priv).toEqual({ temp: false, create: false });
    const { rows: tables } = await adminQuery<{ s: string; n: string }>(tdb,
      "SELECT table_schema AS s, count(*)::text AS n FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') GROUP BY 1 ORDER BY 1");
    expect(tables.map((r) => r.s)).toEqual(['bvr_meta', BOSS_SCHEMA, 'public']);
    expect(Number(tables.find((r) => r.s === BOSS_SCHEMA)!.n)).toBeGreaterThan(0);
    const { rows: ext } = await adminQuery<{ extname: string }>(tdb, 'SELECT extname FROM pg_extension ORDER BY 1');
    expect(ext.map((r) => r.extname)).toEqual(['plpgsql']);
    const { rows: owners } = await adminQuery<{ o: string }>(tdb,
      `SELECT DISTINCT tableowner AS o FROM pg_tables WHERE schemaname = '${BOSS_SCHEMA}'`);
    expect(owners.map((r) => r.o)).toEqual(['app_runtime']);
  });

  it('creates the five C2 §7.1 queues (C2:L496-L500)', async () => {
    expect(QUEUE_NAMES).toEqual(['wa-dispatch', 'cf-recon', 'cf-refund', 'sla-timers', 'maintenance-sweep']);
    // pg-boss 12 also keeps its own internal queues (prefix `__pgboss__`, e.g. the scheduler's send-it).
    const ours = async () => (await boss.getQueues()).map((q) => q.name).filter((n) => !n.startsWith('__pgboss__')).sort();
    expect(await ours()).toEqual([...QUEUE_NAMES].sort());
    await boss.updateQueue('sla-timers', { expireInSeconds: 900 }); // a queue made before BD-81
    await ensureQueues(boss); // idempotent on restart
    expect(await ours()).toEqual([...QUEUE_NAMES].sort());
    // a job left `active` by a crash blocks its key until it expires: the timers must not stand still for 15 minutes
    const expiry = Object.fromEntries((await boss.getQueues()).map((q) => [q.name, q.expireInSeconds]));
    expect(expiry).toMatchObject({ 'wa-dispatch': 60, 'cf-recon': 60, 'cf-refund': 60, 'sla-timers': 120, 'maintenance-sweep': 900 });
  });

  it('maps C2 teamSize/Poll to the v12 names localConcurrency/pollingIntervalSeconds (C2:L496-L499)', () => {
    expect(WORKER_OPTIONS['wa-dispatch']).toEqual({ localConcurrency: 3, pollingIntervalSeconds: 2 });
    expect(WORKER_OPTIONS['cf-recon']).toEqual({ localConcurrency: 2, pollingIntervalSeconds: 5 });
    expect(WORKER_OPTIONS['cf-refund']).toEqual({ localConcurrency: 2, pollingIntervalSeconds: 5 });
    expect(WORKER_OPTIONS['sla-timers']).toEqual({ localConcurrency: 1, pollingIntervalSeconds: 15 });
    expect(WORKER_OPTIONS['maintenance-sweep'].localConcurrency).toBe(1);
  });

  it('round-trips a job through a worker', async () => {
    const got: unknown[] = [];
    await boss.work('wa-dispatch', WORKER_OPTIONS['wa-dispatch'], async (jobs) => { for (const j of jobs) got.push(j.data); });
    const id = await bossEnqueuer(boss).send('wa-dispatch', { outboxId: 'o-1' }, { singletonKey: 'outbox:o-1' });
    expect(typeof id).toBe('string');
    const deadline = Date.now() + 15_000;
    while (got.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
    expect(got).toEqual([{ outboxId: 'o-1' }]);
    await boss.offWork('wa-dispatch', { wait: true });
  });

  it('a second send with the same singletonKey while the first is queued is a no-op (outbox/recon/refund keys)', async () => {
    const q = bossEnqueuer(boss);
    const a = await q.send('cf-refund', { refundId: 'rf_1' }, { singletonKey: 'refund:rf_1' });
    const b = await q.send('cf-refund', { refundId: 'rf_1' }, { singletonKey: 'refund:rf_1' });
    const c = await q.send('cf-refund', { refundId: 'rf_2' }, { singletonKey: 'refund:rf_2' });
    expect(typeof a).toBe('string');
    expect(b).toBeNull();
    expect(typeof c).toBe('string');
  });

  it('startAfter is in seconds, as the executor sends it for cf-recon (execute.ts:416)', async () => {
    const before = Date.now();
    const id = await bossEnqueuer(boss).send('cf-recon', { attemptId: 'a-1', step: 1 }, { singletonKey: 'recon:a-1:1', startAfter: 120 });
    const job = await boss.getJobById<{ attemptId: string }>('cf-recon', id as string);
    const delayS = (job!.startAfter.getTime() - before) / 1000;
    expect(delayS).toBeGreaterThan(110);
    expect(delayS).toBeLessThan(130);
  });

  it('a boss connection is app_runtime with the C2:L234 timeouts, and the pool never exceeds 6 (C2:L155)', async () => {
    const db = boss.getDb();
    const [row] = (await db.executeSql(
      "SELECT current_user AS u, current_setting('statement_timeout') AS st, current_setting('lock_timeout') AS lt, current_setting('idle_in_transaction_session_timeout') AS it")).rows;
    expect(row).toEqual({ u: 'app_runtime', st: '8s', lt: '3s', it: '10s' });
    await Promise.all(Array.from({ length: 30 }, (_, i) => db.executeSql('SELECT pg_sleep(0.05), $1::int AS i', [i])));
    const n = await bossConns();
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(6);
  });

  it('has reported no errors, and a graceful stop releases every connection', async () => {
    expect(errors.map((e) => e.message)).toEqual([]);
    await boss.stop({ graceful: true, timeout: 8_000, close: true });
    const deadline = Date.now() + 10_000;
    while ((await bossConns()) > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
    expect(await bossConns()).toBe(0);
  });
});
