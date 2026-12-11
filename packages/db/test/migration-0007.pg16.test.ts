// Slice 1 — migration 0007: FK indexes on the purge / DPDP-anonymize paths + non-negative daily totals (BD-45).
// Evidence for the choice (benchmark, 10x volume): anonymize revoke 34 ms -> 1.6 ms, token purge 28.8 s -> 0.77 s,
// no measurable write cost (docs/DECISIONS.md BD-45; re-run with `pnpm bench:db`).
// Sources: C2:L580 + NFR:L92 (nightly purge of staff_refresh_tokens > 7 d), NFR:L106 (anonymize revokes
// customer_sessions and deletes order_view_sessions), C2:L500 + NFR:L120 (daily_order_stats rollup, 6-year GST ledger).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createTestDb, adminQuery, type TestDb } from './support/pg16.js';

const V6 = '0006_bvr_integrity_hardening';
const V7 = '0007_bvr_fk_indexes_and_stats_checks';
const STAT_COLS = ['delivered_count', 'gross_prepaid_paise', 'gross_cod_cash_paise', 'gross_cod_upi_paise',
  'est_pg_fee_paise', 'refund_confirmed_paise', 'cash_handover_pending'] as const;

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
  await migrate({ connectionString: db.url('app_migrator'), target: V6 });
});
afterAll(async () => { await db?.drop(); });

const q = <R extends pg.QueryResultRow>(text: string, values: unknown[] = []) => adminQuery<R>(db, text, values);
const ledger = async (): Promise<string[]> => (await q<{ version: string }>('SELECT version FROM bvr_meta.schema_migrations ORDER BY 1')).rows.map((r) => r.version);
async function pgError(p: Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try { await p; return {}; } catch (e) { const x = e as { code?: string; constraint?: string }; return { code: x.code, constraint: x.constraint }; }
}
const snap = async (): Promise<{ con: string[]; idx: string[] }> => ({
  con: (await q<{ c: string }>(`SELECT contype::text || ' ' || conname AS c FROM pg_constraint k
        JOIN pg_namespace n ON n.oid = k.connamespace WHERE n.nspname = 'public' ORDER BY 1`)).rows.map((r) => r.c),
  idx: (await q<{ i: string }>("SELECT indexname AS i FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1")).rows.map((r) => r.i),
});
const minus = (a: string[], b: string[]): string[] => a.filter((x) => !b.includes(x));

describe('0007 applies safely', () => {
  let before: { con: string[]; idx: string[] };

  it('at 0006 a negative daily total is accepted (the gap is real)', async () => {
    await q(`INSERT INTO daily_order_stats (stat_date_ist, gross_prepaid_paise) VALUES ('2026-01-01', -1)`);
    before = await snap();
  });

  it('refuses to apply over existing bad data: fails loudly, rolls back completely, ledger stays at 0006', async () => {
    await expect(migrate({ connectionString: db.url('app_migrator'), target: V7 })).rejects.toThrow(/chk_daily_stats_non_negative|violated/);
    expect(await ledger()).not.toContain(V7);
    expect(await snap()).toEqual(before); // no index or constraint left behind
  });

  it('once the data is fixed it applies: exactly 1 CHECK and 3 indexes added, nothing removed', async () => {
    await q(`DELETE FROM daily_order_stats`);
    expect((await migrate({ connectionString: db.url('app_migrator'), target: V7 })).applied).toEqual([V7]);
    const after = await snap();
    expect(minus(after.con, before.con)).toEqual(['c chk_daily_stats_non_negative']);
    expect(minus(after.idx, before.idx)).toEqual(['idx_customer_sessions_customer', 'idx_order_view_sessions_order', 'idx_staff_refresh_replaced_by']);
    expect(minus(before.con, after.con)).toEqual([]);
    expect(minus(before.idx, after.idx)).toEqual([]);
  });

  it('migrating again is a no-op', async () => {
    expect((await migrate({ connectionString: db.url('app_migrator'), target: V7 })).applied).toEqual([]);
    expect(await ledger()).toContain(V7);
  });
});

describe('daily_order_stats totals can never go negative (6-year GST ledger)', () => {
  it.each(STAT_COLS)('%s = -1 is rejected by chk_daily_stats_non_negative', async (col) => {
    expect(await pgError(q(`INSERT INTO daily_order_stats (stat_date_ist, ${col}) VALUES ('2026-02-01', -1)`)))
      .toEqual({ code: '23514', constraint: 'chk_daily_stats_non_negative' });
  });

  it('zero and large real values are accepted, by insert and by the rollup upsert', async () => {
    await q(`INSERT INTO daily_order_stats (stat_date_ist) VALUES ('2026-02-02')`);
    await q(`INSERT INTO daily_order_stats (stat_date_ist, delivered_count, gross_prepaid_paise, refund_confirmed_paise) VALUES ('2026-02-02', 412, 98765432100, 12345)
             ON CONFLICT (stat_date_ist) DO UPDATE SET delivered_count = EXCLUDED.delivered_count, gross_prepaid_paise = EXCLUDED.gross_prepaid_paise,
                                                       refund_confirmed_paise = EXCLUDED.refund_confirmed_paise`);
    expect((await q<{ n: number }>(`SELECT delivered_count AS n FROM daily_order_stats WHERE stat_date_ist = '2026-02-02'`)).rows[0]?.n).toBe(412);
    expect((await pgError(q(`UPDATE daily_order_stats SET refund_confirmed_paise = refund_confirmed_paise - 99999 WHERE stat_date_ist = '2026-02-02'`))).code).toBe('23514');
  });
});

describe('the new indexes are used where it matters (plans on realistic data, as app_runtime)', () => {
  let rt: pg.Client;
  const ids: { customer?: string; orders?: string[]; token?: string } = {};

  beforeAll(async () => {
    // Seed as admin with FK triggers off only for the bulk load (CHECKs still apply), then ANALYZE.
    await q(`SET session_replication_role = replica;
      INSERT INTO staff_users (id, name, phone_e164, role, pin_hash) SELECT gen_random_uuid(), 's'||g, '+9190000'||lpad(g::text,5,'0'), 'COUNTER', 'x' FROM generate_series(1,10) g;
      INSERT INTO customers (id, phone_e164) SELECT gen_random_uuid(), '+9198'||lpad(g::text,8,'0') FROM generate_series(1,5000) g;
      INSERT INTO customer_sessions (id, customer_id, phone_e164, token_hash, expires_at)
        SELECT gen_random_uuid(), c.id, c.phone_e164, md5(random()::text)||g, now() + interval '30 days' FROM customers c CROSS JOIN generate_series(1,3) g;
      INSERT INTO order_view_sessions (id, token_hash, checkout_session_id, order_id, expires_at)
        SELECT gen_random_uuid(), md5(random()::text)||g, gen_random_uuid(), o, now() + interval '1 day'
          FROM (SELECT gen_random_uuid() o FROM generate_series(1,3000)) x CROSS JOIN generate_series(1,2) g;
      WITH chain AS (SELECT s.id sid, k, gen_random_uuid() id FROM staff_users s CROSS JOIN generate_series(1,300) k)
      INSERT INTO staff_refresh_tokens (id, staff_user_id, token_hash, token_version, expires_at, replaced_by_id, created_at)
        SELECT c.id, c.sid, md5(random()::text)||c.k, 1, now() + interval '7 days', n.id, now() - interval '14 days' + c.k * interval '1 hour'
          FROM chain c LEFT JOIN chain n ON n.sid = c.sid AND n.k = c.k + 1;
      SET session_replication_role = origin;
      ANALYZE customer_sessions, order_view_sessions, staff_refresh_tokens;`);
    ids.customer = (await q<{ id: string }>('SELECT customer_id AS id FROM customer_sessions LIMIT 1')).rows[0]?.id;
    ids.orders = (await q<{ id: string }>('SELECT DISTINCT order_id AS id FROM order_view_sessions LIMIT 3')).rows.map((r) => r.id);
    ids.token = (await q<{ id: string }>('SELECT replaced_by_id AS id FROM staff_refresh_tokens WHERE replaced_by_id IS NOT NULL LIMIT 1')).rows[0]?.id;
    rt = new pg.Client({ connectionString: db.url('app_runtime') });
    await rt.connect();
  });
  afterAll(async () => { await rt?.end(); });

  const plan = async (sql: string, values: unknown[]): Promise<string> =>
    JSON.stringify((await rt.query(`EXPLAIN (FORMAT JSON) ${sql}`, values)).rows[0]);

  it('anonymize: revoking a customer\'s sessions uses idx_customer_sessions_customer, not a table scan (NFR:L106)', async () => {
    const p = await plan('UPDATE customer_sessions SET revoked_at = now() WHERE customer_id = $1 AND revoked_at IS NULL', [ids.customer]);
    expect(p).toContain('idx_customer_sessions_customer');
    expect(p).not.toContain('"Seq Scan"');
  });

  it('anonymize: deleting order-view sessions by order uses idx_order_view_sessions_order (NFR:L106)', async () => {
    const p = await plan('DELETE FROM order_view_sessions WHERE order_id = ANY($1::uuid[])', [ids.orders]);
    expect(p).toContain('idx_order_view_sessions_order');
    expect(p).not.toContain('"Seq Scan"');
  });

  it('purge: the FK check PostgreSQL runs per deleted token (replaced_by_id = $1) uses idx_staff_refresh_replaced_by (C2:L580)', async () => {
    const p = await plan('SELECT 1 FROM staff_refresh_tokens WHERE replaced_by_id = $1', [ids.token]);
    expect(p).toContain('idx_staff_refresh_replaced_by');
    expect(p).not.toContain('"Seq Scan"');
  });

  it('purge by created_at (> 7 d) removes old rotation chains in one statement without FK errors', async () => {
    await rt.query('BEGIN');
    try {
      const r = await rt.query(`DELETE FROM staff_refresh_tokens WHERE created_at < now() - interval '7 days'`);
      expect(r.rowCount).toBeGreaterThan(1000);
    } finally { await rt.query('ROLLBACK'); }
  });

  it('edge case for the Slice 2 purge: deleting a newer token while an older one still points at it is refused (23503)', async () => {
    // e.g. a purge keyed on expires_at, if a rotated-in token ever expired before its predecessor's row was purged
    await rt.query('BEGIN');
    try {
      expect((await pgError(rt.query('DELETE FROM staff_refresh_tokens WHERE id = $1', [ids.token]))).code).toBe('23503');
    } finally { await rt.query('ROLLBACK'); }
  });
});
