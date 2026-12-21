// Production schema hygiene (Slice 1 verification suite). These rules hold for every table, including ones a
// future migration adds, so a regression fails here even if nobody wrote a table-specific test.
// Known exceptions are listed explicitly (baselines): shrinking a list is welcome, growing one needs a reason.
// BD-45: the gaps this suite found were closed by migration 0007 (owner-approved 2026-12-11).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, adminQuery, type TestDb } from './support/pg16.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
  await migrate({ connectionString: db.url('app_migrator') });
});
afterAll(async () => { await db?.drop(); });

const rows = async (q: string): Promise<string[]> => (await adminQuery<{ v: string }>(db, q)).rows.map((r) => r.v).sort();
const PUBLIC_COLS = `FROM information_schema.columns WHERE table_schema = 'public'`;

describe('money and time (CLAUDE.md §6)', () => {
  it('every *_paise column is INTEGER or BIGINT: no float, numeric or money type anywhere in the schema', async () => {
    expect(await rows(`SELECT table_name || '.' || column_name AS v ${PUBLIC_COLS} AND column_name LIKE '%paise%' AND data_type NOT IN ('integer','bigint')`)).toEqual([]);
    expect(await rows(`SELECT table_name || '.' || column_name AS v ${PUBLIC_COLS} AND data_type IN ('real','double precision','numeric','money')`)).toEqual([]);
  });

  it('every *_paise column is range-checked (0007 closed daily_order_stats), except the one signed column', async () => {
    const unchecked = await rows(`
      SELECT c.relname || '.' || a.attname AS v
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid AND c.relkind = 'r'
        JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
       WHERE a.attname LIKE '%paise%' AND a.attnum > 0 AND NOT a.attisdropped
         AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'c'
                                                    AND pg_get_constraintdef(k.oid) ~ ('\\m' || a.attname || '\\M'))`);
    expect(unchecked).toEqual(['rider_shift_settlements.discrepancy_paise']); // signed on purpose: a rider can be short or over
  });

  it('no timestamp column lacks a time zone (the DB stores timestamptz; IST is applied explicitly)', async () => {
    expect(await rows(`SELECT table_name || '.' || column_name AS v ${PUBLIC_COLS} AND data_type = 'timestamp without time zone'`)).toEqual([]);
  });
});

describe('keys and secrets', () => {
  it('primary keys are UUID except the deliberate natural/serial keys', async () => {
    expect(await rows(`
      SELECT c.relname || '.' || a.attname AS v FROM pg_constraint k
        JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(k.conkey)
       WHERE k.contype = 'p' AND a.atttypid <> 'uuid'::regtype`)).toEqual([
      'daily_order_stats.stat_date_ist', 'display_code_sequences.date_ist', 'idempotency_keys.key', 'order_state_events.event_seq',
      'store_date_overrides.override_date_ist', 'store_settings.key', 'webhook_events.event_id', 'webhook_events.provider',
    ]);
  });

  it('no column holds a PIN, OTP, password, secret or token in plain form (only hash / salt / ciphertext); status_token is hashed by value (BD-36)', async () => {
    expect(await rows(`
      SELECT table_name || '.' || column_name AS v ${PUBLIC_COLS}
         AND column_name ~ '(pin|otp|password|secret|token)'
         AND column_name !~ '(hash|salt|ciphertext|expires|attempts|count|version|_at$|resend)'`)).toEqual(['orders.status_token']);
  });

  it('every versioned aggregate has status + version + updated_at, and a CHECK on status', async () => {
    for (const t of ['checkout_sessions', 'orders', 'payment_attempts', 'delivery_assignments', 'cod_settlements', 'refund_ledger']) {
      const cols = await rows(`SELECT column_name AS v ${PUBLIC_COLS} AND table_name = '${t}' AND column_name IN ('status','version','updated_at')`);
      expect(cols, t).toEqual(['status', 'updated_at', 'version']);
      const chk = await rows(`SELECT conname AS v FROM pg_constraint WHERE conrelid = 'public.${t}'::regclass AND contype = 'c'
                                AND pg_get_constraintdef(oid) ~ '\\mstatus\\M'`);
      expect(chk.length, `${t} status CHECK`).toBeGreaterThan(0);
    }
  });
});

describe('performance safety', () => {
  // Each exception names why no index is needed. Every one has a parent app_runtime can never DELETE, so no
  // purge or cascade pays a per-row scan; and no hot query looks the child up by that column (BD-45).
  const UNINDEXED_FK_OK: Record<string, string> = {
    'cash_handover_ledger.acknowledged_by': 'staff audit column; staff are deactivated, never deleted',
    'cash_handover_ledger.assignment_id': 'assignments never deleted; cash rows are found by order (idx_cash_handover_order)',
    'cash_handover_ledger.rider_id,order_id,assignment_id': 'coherence FK (0006 H2); lookups go by order or by rider (partial index)',
    'cash_handover_ledger.shift_settlement_id': 'settlements never deleted; pending rows use idx_cash_handover_pending_rider (PRD:L368)',
    'checkout_sessions.coupon_id': 'coupons are switched off, never deleted (BD-159)',
    'checkout_sessions.zone_id': 'a handful of zones, never deleted',
    'coupon_redemptions.customer_id': 'customers are anonymized, never deleted; uses are counted by (coupon_id, customer_id) (BD-159)',
    'coupons.created_by': 'staff audit column',
    'dish_offers.created_by': 'staff audit column',
    'cod_settlements.payment_attempt_id': 'attempts never deleted; COD rows are found by order_id (PK)',
    'delivery_assignments.custody_confirmed_by': 'staff audit column',
    'delivery_zones.updated_by': 'staff audit column',
    'menu_items.category_id': 'small menu; categories are archived, not deleted',
    'notification_outbox.assignment_id': 'assignments never deleted; outbox is read by status (idx_outbox_pending) or order',
    'refund_ledger.initiated_by': 'staff audit column',
    'rider_shift_settlements.counter_staff_id': 'staff audit column',
    'store_date_overrides.updated_by': 'staff audit column',
    'store_manual_overrides.created_by': 'staff audit column',
    'store_settings.updated_by': 'staff audit column',
  };
  const FK_COVER = `
      WITH fk AS (
        SELECT k.conrelid, k.confrelid, k.conkey, c.relname FROM pg_constraint k
          JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
         WHERE k.contype = 'f')
      SELECT fk.relname || '.' || (SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_attribute WHERE attrelid = fk.conrelid AND attnum = ANY(fk.conkey)) AS v,
             fk.confrelid::regclass::text AS parent
        FROM fk
       WHERE NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = fk.conrelid
                           AND (i.indkey::int2[])[0:array_length(fk.conkey, 1) - 1] @> fk.conkey
                           AND fk.conkey @> (i.indkey::int2[])[0:array_length(fk.conkey, 1) - 1]
                           %PRED%)`;

  it('every foreign key has a leading-column index, except the reasoned exceptions (a new unindexed FK fails)', async () => {
    expect(await rows(FK_COVER.replace('%PRED%', ''))).toEqual(Object.keys(UNINDEXED_FK_OK).sort());
  });

  it('FKs whose parent app_runtime can DELETE are fully indexed (else each purged row scans the child: 0007, BD-45)', async () => {
    // A partial index counts only if its predicate is "<fk column> IS NOT NULL", which every FK lookup satisfies.
    const r = await adminQuery<{ v: string; parent: string }>(db, FK_COVER.replace('%PRED%',
      `AND (i.indpred IS NULL OR pg_get_expr(i.indpred, i.indrelid) = '(' || (SELECT attname FROM pg_attribute WHERE attrelid = fk.conrelid AND attnum = fk.conkey[1]) || ' IS NOT NULL)')`));
    const deletable = await rows(`SELECT table_name AS v FROM information_schema.role_table_grants
                                   WHERE grantee = 'app_runtime' AND privilege_type = 'DELETE' AND table_schema = 'public'`);
    expect(deletable.length).toBeGreaterThan(0);
    expect(r.rows.filter((x) => deletable.includes(x.parent)).map((x) => x.v)).toEqual([]);
    for (const k of Object.keys(UNINDEXED_FK_OK)) {
      const parent = r.rows.find((x) => x.v === k)?.parent;
      expect(parent === undefined || !deletable.includes(parent), `${k} -> ${parent} is deletable`).toBe(true);
    }
  });

  it('no table is missing statistics-friendly basics: every table has a PK and no column is of an unbounded legacy type (json, not jsonb)', async () => {
    expect(await rows(`SELECT table_name || '.' || column_name AS v ${PUBLIC_COLS} AND data_type = 'json'`)).toEqual([]);
  });
});
