// Slice 1.4 — schema census on live PostgreSQL 16 after migrations 0001-0004 (baseline, pinned with
// migrate({ target }) so later migrations cannot shift it; their deltas are asserted in their own files).
// Expected values are written out from the migration DDL text (packages/db/migrations, BD-32) and the
// DB review baseline (DB_ANALYSIS §2/§4), never read back from the database, so drift is caught.
// Sources: BD-27 (least privilege), OPS:L63-75 (grants), C2:L386 (0002 event REVOKE), README errata #1, RM:L9/L49.
// Mutation hook: BVR_CENSUS_MUTATION (SQL run as superuser after migrating) lets a reviewer prove each
// assertion fails on a broken schema. It is unset in normal runs.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { migrate } from '../src/migrate.js';
import { createTestDb, adminQuery, type TestDb } from './support/pg16.js';

let db: TestDb;
const BASELINE = '0004_dual_printer_kot_mode';
beforeAll(async () => {
  db = await createTestDb();
  await migrate({ connectionString: db.url('app_migrator'), target: BASELINE });
  const mutation = process.env['BVR_CENSUS_MUTATION'];
  if (mutation) await adminQuery(db, mutation);
});
afterAll(async () => {
  await db.drop();
});

const q = async <R extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<R[]> =>
  (await adminQuery<R>(db, text, values)).rows;
const one = async <R extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<R> => {
  const r = (await q<R>(text, values))[0];
  if (!r) throw new Error(`no row: ${text}`);
  return r;
};

// ---------------------------------------------------------------------------------------------------------
// The 30 tables: 25 in 0001, 3 in 0002, 2 in 0003, none in 0004.
const TABLES = [
  'cash_handover_ledger', 'checkout_sessions', 'cod_settlements', 'cod_verification_otps', 'customer_sessions',
  'customers', 'daily_order_stats', 'delivery_assignments', 'delivery_zones', 'device_api_tokens',
  'display_code_sequences', 'idempotency_keys', 'menu_categories', 'menu_item_variants', 'menu_items',
  'notification_outbox', 'order_state_events', 'order_view_sessions', 'orders', 'payment_attempts',
  'print_jobs', 'refund_ledger', 'rider_shift_settlements', 'staff_refresh_tokens', 'staff_users',
  'store_date_overrides', 'store_manual_overrides', 'store_schedules', 'store_settings', 'webhook_events',
] as const;

// The 35 foreign keys, edge by edge: [child, column, parent, parent column, on delete, column nullable].
// Line numbers refer to packages/db/migrations/<file>.
type Edge = readonly [string, string, string, string, 'CASCADE' | 'NO ACTION', boolean];
const S = 'staff_users';
const FKS: readonly Edge[] = [
  ['customer_sessions', 'customer_id', 'customers', 'id', 'CASCADE', false], //            0001:32
  ['menu_items', 'category_id', 'menu_categories', 'id', 'NO ACTION', false], //            0001:62
  ['delivery_zones', 'updated_by', S, 'id', 'NO ACTION', true], //                         0001:80
  ['store_date_overrides', 'updated_by', S, 'id', 'NO ACTION', true], //                   0001:108
  ['store_manual_overrides', 'created_by', S, 'id', 'NO ACTION', false], //                0001:118
  ['store_settings', 'updated_by', S, 'id', 'NO ACTION', true], //                         0001:126
  ['checkout_sessions', 'zone_id', 'delivery_zones', 'id', 'NO ACTION', true], //          0001:136
  ['orders', 'checkout_session_id', 'checkout_sessions', 'id', 'NO ACTION', false], //     0001:151
  ['orders', 'customer_id', 'customers', 'id', 'NO ACTION', false], //                     0001:153
  ['order_view_sessions', 'checkout_session_id', 'checkout_sessions', 'id', 'NO ACTION', false], // 0001:180
  ['order_view_sessions', 'order_id', 'orders', 'id', 'NO ACTION', true], //               0001:181
  ['payment_attempts', 'checkout_session_id', 'checkout_sessions', 'id', 'NO ACTION', true], // 0001:190
  ['payment_attempts', 'order_id', 'orders', 'id', 'NO ACTION', true], //                  0001:191
  ['delivery_assignments', 'order_id', 'orders', 'id', 'NO ACTION', false], //             0001:213
  ['delivery_assignments', 'rider_id', S, 'id', 'NO ACTION', false], //                    0001:214
  ['delivery_assignments', 'custody_confirmed_by', S, 'id', 'NO ACTION', true], //         0001:221
  ['cod_settlements', 'order_id', 'orders', 'id', 'NO ACTION', false], //                  0001:234
  ['cod_settlements', 'payment_attempt_id', 'payment_attempts', 'id', 'NO ACTION', true], // 0001:237
  ['cash_handover_ledger', 'rider_id', S, 'id', 'NO ACTION', false], //                    0001:244
  ['cash_handover_ledger', 'order_id', 'orders', 'id', 'NO ACTION', false], //             0001:245
  ['cash_handover_ledger', 'assignment_id', 'delivery_assignments', 'id', 'NO ACTION', false], // 0001:246
  ['cash_handover_ledger', 'acknowledged_by', S, 'id', 'NO ACTION', true], //              0001:249
  ['refund_ledger', 'payment_attempt_id', 'payment_attempts', 'id', 'NO ACTION', false], // 0001:257
  ['refund_ledger', 'order_id', 'orders', 'id', 'NO ACTION', true], //                     0001:258
  ['refund_ledger', 'initiated_by', S, 'id', 'NO ACTION', true], //                        0001:267
  ['order_state_events', 'order_id', 'orders', 'id', 'NO ACTION', true], //                0001:281
  ['print_jobs', 'order_id', 'orders', 'id', 'NO ACTION', false], //                       0001:294
  ['notification_outbox', 'order_id', 'orders', 'id', 'NO ACTION', true], //               0001:307
  ['notification_outbox', 'assignment_id', 'delivery_assignments', 'id', 'NO ACTION', true], // 0001:308
  ['staff_refresh_tokens', 'staff_user_id', S, 'id', 'CASCADE', false], //                 0002:15
  ['staff_refresh_tokens', 'replaced_by_id', 'staff_refresh_tokens', 'id', 'NO ACTION', true], // 0002:21
  ['menu_item_variants', 'menu_item_id', 'menu_items', 'id', 'NO ACTION', false], //       0003:23
  ['rider_shift_settlements', 'rider_id', S, 'id', 'NO ACTION', false], //                 0003:90
  ['rider_shift_settlements', 'counter_staff_id', S, 'id', 'NO ACTION', false], //         0003:91
  ['cash_handover_ledger', 'shift_settlement_id', 'rider_shift_settlements', 'id', 'NO ACTION', true], // 0003:102
];

describe('server and shape (RM:L9)', () => {
  it('runs PostgreSQL 16.x', async () => {
    const r = await one<{ v: number }>("SELECT current_setting('server_version_num')::int AS v");
    expect(r.v).toBeGreaterThanOrEqual(160000);
    expect(r.v).toBeLessThan(170000);
  });

  it('has exactly the 30 expected tables in public', async () => {
    const rows = await q<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
    expect(rows.map((r) => r.t)).toEqual([...TABLES].sort());
  });

  it('matches the review baseline: 35 FKs, 67 CHECKs, 16 UNIQUE, 30 PKs, 76 indexes (30 explicit)', async () => {
    const c = await one<{ f: number; c: number; u: number; p: number; idx: number; explicit: number }>(`
      SELECT count(*) FILTER (WHERE contype = 'f')::int AS f, count(*) FILTER (WHERE contype = 'c')::int AS c,
             count(*) FILTER (WHERE contype = 'u')::int AS u, count(*) FILTER (WHERE contype = 'p')::int AS p,
             (SELECT count(*) FROM pg_indexes WHERE schemaname = 'public')::int AS idx,
             (SELECT count(*) FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid
                JOIN pg_namespace n ON n.oid = x.relnamespace
               WHERE n.nspname = 'public'
                 AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid))::int AS explicit
        FROM pg_constraint k JOIN pg_namespace n ON n.oid = k.connamespace WHERE n.nspname = 'public'`);
    expect(c).toEqual({ f: 35, c: 67, u: 16, p: 30, idx: 76, explicit: 30 });
  });

  it('every table has a primary key and is owned by app_migrator', async () => {
    const rows = await q<{ t: string; owner: string; pk: boolean }>(`
      SELECT c.relname AS t, pg_get_userbyid(c.relowner) AS owner,
             EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'p') AS pk
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'`);
    expect(rows.filter((r) => r.owner !== 'app_migrator' || !r.pk)).toEqual([]);
  });
});

describe('foreign keys, edge by edge (DB_ANALYSIS §4)', () => {
  it('the live FK set equals the 35 DDL edges exactly (columns, target, delete rule, nullability)', async () => {
    const rows = await q<{ child: string; col: string; parent: string; pcol: string; del: string; nullable: boolean }>(`
      SELECT c.relname AS child, a.attname AS col, p.relname AS parent, pa.attname AS pcol,
             CASE k.confdeltype WHEN 'c' THEN 'CASCADE' WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT'
                                WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END AS del,
             NOT a.attnotnull AS nullable
        FROM pg_constraint k
        JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_class p ON p.oid = k.confrelid
        JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
        JOIN pg_attribute pa ON pa.attrelid = k.confrelid AND pa.attnum = k.confkey[1]
       WHERE k.contype = 'f' AND n.nspname = 'public' AND cardinality(k.conkey) = 1`);
    const live = rows.map((r) => [r.child, r.col, r.parent, r.pcol, r.del, r.nullable].join(' ')).sort();
    expect(live).toEqual(FKS.map((e) => e.join(' ')).sort());
  });

  it('only customer_sessions and staff_refresh_tokens cascade; money and order tables never do', async () => {
    expect(FKS.filter((e) => e[4] === 'CASCADE').map((e) => e[0])).toEqual(['customer_sessions', 'staff_refresh_tokens']);
  });

  it('12 FKs point at staff_users and no FK ever targets menu_items from an order table (Invariant 4)', async () => {
    expect(FKS.filter((e) => e[2] === S)).toHaveLength(12);
    const r = await one<{ n: number }>(`
      SELECT count(*)::int AS n FROM pg_constraint k JOIN pg_class p ON p.oid = k.confrelid
        JOIN pg_class c ON c.oid = k.conrelid
       WHERE k.contype = 'f' AND p.relname IN ('menu_items', 'menu_item_variants')
         AND c.relname IN ('orders', 'print_jobs', 'order_state_events', 'refund_ledger')`);
    expect(r.n).toBe(0);
  });
});

describe('table privileges (OPS:L70-75, C2:L386)', () => {
  const counts = async (role: string): Promise<Record<string, number>> =>
    one(`SELECT ${['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
      .map((p) => `count(*) FILTER (WHERE has_table_privilege($1, c.oid, '${p}'))::int AS "${p}"`).join(', ')}
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'`, [role]);

  it('app_runtime: DML on all 30, except UPDATE/DELETE on order_state_events; no TRUNCATE/REFERENCES/TRIGGER', async () => {
    expect(await counts('app_runtime')).toEqual({ SELECT: 30, INSERT: 30, UPDATE: 29, DELETE: 29, TRUNCATE: 0, REFERENCES: 0, TRIGGER: 0 });
    const ev = await one<{ i: boolean; u: boolean; d: boolean; role: boolean }>(`
      SELECT has_table_privilege('app_runtime','order_state_events','INSERT') AS i,
             has_table_privilege('app_runtime','order_state_events','UPDATE') AS u,
             has_table_privilege('app_runtime','order_state_events','DELETE') AS d,
             EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') AS role`);
    // 0002's REVOKE is role-guarded; assert the role exists too, so "absent privilege" is not a no-op pass.
    expect(ev).toEqual({ i: true, u: false, d: false, role: true });
  });

  it('app_backup: SELECT only, on all 30', async () => {
    expect(await counts('app_backup')).toEqual({ SELECT: 30, INSERT: 0, UPDATE: 0, DELETE: 0, TRUNCATE: 0, REFERENCES: 0, TRIGGER: 0 });
  });

  it('PUBLIC has no table privileges at all', async () => {
    const r = await one<{ n: number }>(`
      SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
             LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.grantee = 0`);
    expect(r.n).toBe(0);
  });

  it('every sequence is usable by app_runtime and readable by app_backup (errata #1)', async () => {
    const rows = await q<{ s: string; ru: boolean; bs: boolean }>(`
      SELECT c.relname AS s, has_sequence_privilege('app_runtime', c.oid, 'USAGE') AS ru,
             has_sequence_privilege('app_backup', c.oid, 'SELECT') AS bs
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S'`);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => !r.ru || !r.bs)).toEqual([]);
  });
});

describe('database and schema lock-down (BD-27)', () => {
  it('PUBLIC cannot CONNECT, create TEMP tables, or use/create in schema public', async () => {
    const r = await one(`
      SELECT has_database_privilege('public', current_database(), 'CONNECT') AS connect,
             has_database_privilege('public', current_database(), 'TEMP') AS temp,
             has_schema_privilege('public', 'public', 'USAGE') AS usage,
             has_schema_privilege('public', 'public', 'CREATE') AS "create"`);
    expect(r).toEqual({ connect: false, temp: false, usage: false, create: false });
  });

  it('roles: CONNECT for all three; TEMP only for app_migrator; CREATE in public only for app_migrator', async () => {
    const rows = await q<{ r: string; c: boolean; t: boolean; u: boolean; cr: boolean }>(`
      SELECT r, has_database_privilege(r, current_database(), 'CONNECT') AS c,
             has_database_privilege(r, current_database(), 'TEMP') AS t,
             has_schema_privilege(r, 'public', 'USAGE') AS u, has_schema_privilege(r, 'public', 'CREATE') AS cr
        FROM unnest(ARRAY['app_migrator','app_runtime','app_backup']) AS r ORDER BY r`);
    expect(rows).toEqual([
      { r: 'app_backup', c: true, t: false, u: true, cr: false },
      { r: 'app_migrator', c: true, t: true, u: true, cr: true },
      { r: 'app_runtime', c: true, t: false, u: true, cr: false },
    ]);
  });

  it('no app role is superuser or can create roles/databases or bypass RLS', async () => {
    const rows = await q(`SELECT rolname FROM pg_roles WHERE rolname LIKE 'app\\_%'
                           AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)`);
    expect(rows).toEqual([]);
  });

  it('a live login by a role with no grants is refused at the database level', async () => {
    const role = `bvr_t_probe_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const pw = randomUUID();
    await adminQuery(db, `CREATE ROLE ${role} LOGIN PASSWORD '${pw}'`); // generated name and password only
    try {
      const u = new URL(db.url('app_runtime'));
      u.username = role;
      u.password = pw;
      const c = new pg.Client({ connectionString: u.toString() });
      await expect(c.connect()).rejects.toMatchObject({ code: '42501' });
      await c.end().catch(() => undefined);
    } finally {
      await adminQuery(db, `DROP ROLE ${role}`);
    }
  });

  it('app_runtime cannot create a temp table or any object in public (live)', async () => {
    const c = new pg.Client({ connectionString: db.url('app_runtime') });
    await c.connect();
    try {
      await expect(c.query('CREATE TEMP TABLE t (x int)')).rejects.toMatchObject({ code: '42501' });
      await expect(c.query('CREATE TABLE public.t (x int)')).rejects.toMatchObject({ code: '42501' });
      await expect(c.query('TRUNCATE orders')).rejects.toMatchObject({ code: '42501' });
      await expect(c.query('UPDATE order_state_events SET metadata_json = metadata_json')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await c.end();
    }
  });
});

describe('schemas and seeds', () => {
  it('pgboss schema is owned by app_runtime (errata #1); bvr_meta by app_migrator', async () => {
    const rows = await q<{ s: string; o: string }>(
      "SELECT nspname AS s, pg_get_userbyid(nspowner) AS o FROM pg_namespace WHERE nspname IN ('pgboss','bvr_meta') ORDER BY 1");
    expect(rows).toEqual([{ s: 'bvr_meta', o: 'app_migrator' }, { s: 'pgboss', o: 'app_runtime' }]);
  });

  it('0004 seeds kitchen_mode', async () => {
    const r = await q("SELECT key FROM store_settings WHERE key = 'kitchen_mode'");
    expect(r).toHaveLength(1);
  });

  it('migrating again is a no-op and the ledger holds exactly 0001-0004', async () => {
    expect((await migrate({ connectionString: db.url('app_migrator'), target: BASELINE })).applied).toEqual([]);
    const rows = await q<{ v: string }>('SELECT version AS v FROM bvr_meta.schema_migrations ORDER BY 1');
    expect(rows.map((r) => r.v)).toEqual(['0001_init_v2', '0002_stage4b_deltas', '0003_prd_deltas', '0004_dual_printer_kot_mode']);
  });
});
