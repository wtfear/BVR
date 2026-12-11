// Slice 2.3b — migration 0008: staff auth v2 storage (BD-64(5)). Census stays pinned to the frozen baseline; this
// file asserts the 0008 delta, its CHECKs, its grants (DELETE allowlist 6 → 8) and that nothing existing changed.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createTestDb, adminQuery, type TestDb } from './support/pg16.js';

const V7 = '0007_bvr_fk_indexes_and_stats_checks';
const V8 = '0008_bvr_staff_auth_v2';
const NEW = ['staff_auth_challenges', 'staff_recovery_codes'];
const RETENTION_V6 = ['cod_verification_otps', 'customer_sessions', 'idempotency_keys', 'order_view_sessions', 'staff_refresh_tokens', 'webhook_events'];
const H = 'a'.repeat(64);
const STAFF = '019b0000-0000-7000-8000-0000000000a1';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
  await migrate({ connectionString: db.url('app_migrator'), target: V7 });
});
afterAll(async () => { await db?.drop(); });

const q = <R extends pg.QueryResultRow>(text: string, values: unknown[] = []) => adminQuery<R>(db, text, values);
const snap = async () => ({
  tables: (await q<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map((r) => r.t),
  cols: (await q<{ c: string }>(`SELECT table_name || '.' || column_name || ':' || data_type || ':' || is_nullable AS c
          FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1`)).rows.map((r) => r.c),
  idx: (await q<{ i: string }>("SELECT indexname AS i FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1")).rows.map((r) => r.i),
  con: (await q<{ c: string }>(`SELECT conrelid::regclass::text || ' ' || pg_get_constraintdef(oid) AS c FROM pg_constraint
          WHERE connamespace = 'public'::regnamespace ORDER BY 1`)).rows.map((r) => r.c),
});
const minus = (a: string[], b: string[]) => a.filter((x) => !b.includes(x));
async function pgCode(p: Promise<unknown>): Promise<string | undefined> {
  try { await p; return undefined; } catch (e) { return (e as { code?: string }).code; }
}
const runtimeCan = async (priv: string) => (await q<{ t: string }>(`SELECT c.relname AS t FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND has_table_privilege('app_runtime', c.oid, $1) ORDER BY 1`, [priv])).rows.map((r) => r.t);

describe('0008 applies additively', () => {
  let before: Awaited<ReturnType<typeof snap>>;
  let after: Awaited<ReturnType<typeof snap>>;

  it('applies once; a second run is a no-op', async () => {
    before = await snap();
    expect((await migrate({ connectionString: db.url('app_migrator'), target: V8 })).applied).toEqual([V8]);
    expect((await migrate({ connectionString: db.url('app_migrator'), target: V8 })).applied).toEqual([]);
    after = await snap();
  });

  it('adds exactly 2 tables, 1 nullable column on staff_refresh_tokens and 4 indexes; removes or alters nothing', () => {
    expect(minus(after.tables, before.tables)).toEqual(NEW);
    expect(minus(before.tables, after.tables)).toEqual([]);
    const addedCols = minus(after.cols, before.cols).filter((c) => !NEW.some((t) => c.startsWith(`${t}.`)));
    expect(addedCols).toEqual(['staff_refresh_tokens.family_started_at:timestamp with time zone:YES']);
    expect(minus(before.cols, after.cols)).toEqual([]);
    expect(minus(after.idx, before.idx)).toEqual(['idx_staff_challenges_staff', 'idx_staff_recovery_staff',
      'staff_auth_challenges_pkey', 'staff_recovery_codes_code_hash_key', 'staff_recovery_codes_pkey', 'uq_staff_challenges_live_pairing']);
    expect(minus(before.idx, after.idx)).toEqual([]);
    expect(minus(before.con, after.con)).toEqual([]);
    expect(minus(after.con, before.con).every((c) => NEW.some((t) => c.startsWith(`${t} `)))).toBe(true);
  });

  it('both FKs to staff_users are NO ACTION (the CASCADE set stays customer_sessions + staff_refresh_tokens)', async () => {
    const r = await q<{ t: string; rule: string }>(`SELECT conrelid::regclass::text AS t, confdeltype::text AS rule FROM pg_constraint
      WHERE contype = 'f' AND confrelid = 'staff_users'::regclass AND conrelid::regclass::text = ANY($1) ORDER BY 1`, [NEW]);
    expect(r.rows).toEqual([{ t: 'staff_auth_challenges', rule: 'a' }, { t: 'staff_recovery_codes', rule: 'a' }]);
    const cascades = await q<{ t: string }>(`SELECT DISTINCT conrelid::regclass::text AS t FROM pg_constraint WHERE contype = 'f' AND confdeltype = 'c' ORDER BY 1`);
    expect(cascades.rows.map((x) => x.t)).toEqual(['customer_sessions', 'staff_refresh_tokens']);
  });
});

describe('0008 grants (BD-64(5); 0006 least privilege)', () => {
  it('app_runtime may DELETE exactly the 6 retention tables plus the 2 new ones', async () => {
    expect(await runtimeCan('DELETE')).toEqual([...RETENTION_V6, ...NEW].sort());
  });
  it('app_runtime has SELECT/INSERT/UPDATE on the new tables; no TRUNCATE/REFERENCES/TRIGGER', async () => {
    for (const t of NEW) {
      const r = await q<Record<string, boolean>>(`SELECT ${['SELECT', 'INSERT', 'UPDATE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
        .map((p) => `has_table_privilege('app_runtime', $1, '${p}') AS "${p}"`).join(', ')}`, [t]);
      expect(r.rows[0], t).toEqual({ SELECT: true, INSERT: true, UPDATE: true, TRUNCATE: false, REFERENCES: false, TRIGGER: false });
    }
  });
  it('app_backup only reads them; PUBLIC has nothing', async () => {
    for (const t of NEW) {
      const r = await q<{ s: boolean; i: boolean; p: boolean }>(`SELECT has_table_privilege('app_backup', $1, 'SELECT') AS s,
        has_table_privilege('app_backup', $1, 'INSERT') AS i,
        EXISTS (SELECT 1 FROM information_schema.role_table_grants WHERE grantee = 'PUBLIC' AND table_name = $1) AS p`, [t]);
      expect(r.rows[0], t).toEqual({ s: true, i: false, p: false });
    }
  });
});

describe('0008 constraints', () => {
  beforeAll(async () => {
    await q(`INSERT INTO staff_users (id, name, phone_e164, role, pin_hash) VALUES ($1, 'Admin', '+919000000099', 'ADMIN', 'x')`, [STAFF]);
  });
  const ch = (over: Record<string, unknown> = {}) => {
    const v = { id: crypto.randomUUID(), kind: 'ADMIN_OTP', code_hmac: H, attempts: 0, sends: 1, exp: "now() + interval '5 minutes'", ...over };
    return q(`INSERT INTO staff_auth_challenges (id, staff_user_id, kind, code_hmac, attempts, sends, expires_at)
              VALUES ($1, $2, $3, $4, $5, $6, ${String(v.exp)})`, [v.id, STAFF, v.kind, v.code_hmac, v.attempts, v.sends]);
  };

  it('a valid challenge inserts', async () => { expect(await pgCode(ch())).toBeUndefined(); });
  it('rejects an unknown kind, a non-hex or short code hash, attempts > 5, sends > 3, and expiry not after creation', async () => {
    expect(await pgCode(ch({ kind: 'SMS_OTP' }))).toBe('23514');
    expect(await pgCode(ch({ code_hmac: '123456' }))).toBe('23514');
    expect(await pgCode(ch({ code_hmac: 'A'.repeat(64) }))).toBe('23514');
    expect(await pgCode(ch({ attempts: 6 }))).toBe('23514');
    expect(await pgCode(ch({ sends: 4 }))).toBe('23514');
    expect(await pgCode(ch({ exp: 'now()' }))).toBe('23514');
  });
  it('only one live pairing challenge per code; a consumed one frees the code', async () => {
    const p = 'b'.repeat(64);
    const first = crypto.randomUUID();
    expect(await pgCode(ch({ id: first, kind: 'DEVICE_PAIRING', code_hmac: p, sends: 0 }))).toBeUndefined();
    expect(await pgCode(ch({ kind: 'DEVICE_PAIRING', code_hmac: p, sends: 0 }))).toBe('23505');
    await q('UPDATE staff_auth_challenges SET consumed_at = now() WHERE id = $1', [first]);
    expect(await pgCode(ch({ kind: 'DEVICE_PAIRING', code_hmac: p, sends: 0 }))).toBeUndefined();
    expect(await pgCode(ch({ kind: 'ADMIN_OTP', code_hmac: p }))).toBeUndefined(); // OTP hashes may repeat
  });
  it('recovery codes: unique keyed hash, hex only; an unknown staff id is refused', async () => {
    const ins = (h: string, s = STAFF) => q('INSERT INTO staff_recovery_codes (id, staff_user_id, code_hash) VALUES ($1, $2, $3)', [crypto.randomUUID(), s, h]);
    expect(await pgCode(ins('c'.repeat(64)))).toBeUndefined();
    expect(await pgCode(ins('c'.repeat(64)))).toBe('23505');
    expect(await pgCode(ins('plain-code'))).toBe('23514');
    expect(await pgCode(ins('d'.repeat(64), '019b0000-0000-7000-8000-0000000000ff'))).toBe('23503');
  });
  it('a staff member with challenges or recovery codes cannot be hard-deleted (NO ACTION; staff are deactivated)', async () => {
    expect(await pgCode(q('DELETE FROM staff_users WHERE id = $1', [STAFF]))).toBe('23503');
  });
});
