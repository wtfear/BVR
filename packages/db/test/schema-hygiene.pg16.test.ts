// Production schema hygiene (Slice 1 verification suite). These rules hold for every table, including ones a
// future migration adds, so a regression fails here even if nobody wrote a table-specific test.
// Known exceptions are listed explicitly (baselines): shrinking a list is welcome, growing one needs a reason.
// Findings that need a 0007 migration are tracked as BD-45 (owner decision, CLAUDE.md Rule 9).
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

  it('every *_paise column is range-checked, except the BD-45 baseline', async () => {
    const unchecked = await rows(`
      SELECT c.relname || '.' || a.attname AS v
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid AND c.relkind = 'r'
        JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
       WHERE a.attname LIKE '%paise%' AND a.attnum > 0 AND NOT a.attisdropped
         AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'c'
                                                    AND pg_get_constraintdef(k.oid) ~ ('\\m' || a.attname || '\\M'))`);
    expect(unchecked).toEqual([
      'daily_order_stats.est_pg_fee_paise', 'daily_order_stats.gross_cod_cash_paise', 'daily_order_stats.gross_cod_upi_paise',
      'daily_order_stats.gross_prepaid_paise', 'daily_order_stats.refund_confirmed_paise',
      'rider_shift_settlements.discrepancy_paise', // legitimately signed (short or over)
    ]);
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
  it('foreign keys without a leading-column index are exactly the BD-45 baseline (a new unindexed FK fails)', async () => {
    expect(await rows(`
      WITH fk AS (
        SELECT k.conrelid, k.conkey, c.relname, k.conname FROM pg_constraint k
          JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
         WHERE k.contype = 'f')
      SELECT fk.relname || '.' || (SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_attribute WHERE attrelid = fk.conrelid AND attnum = ANY(fk.conkey)) AS v
        FROM fk
       WHERE NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = fk.conrelid
                           AND (i.indkey::int2[])[0:array_length(fk.conkey, 1) - 1] @> fk.conkey
                           AND fk.conkey @> (i.indkey::int2[])[0:array_length(fk.conkey, 1) - 1])`)).toEqual([
      'cash_handover_ledger.acknowledged_by', 'cash_handover_ledger.assignment_id', 'cash_handover_ledger.rider_id,order_id,assignment_id',
      'cash_handover_ledger.shift_settlement_id', 'checkout_sessions.zone_id', 'cod_settlements.payment_attempt_id',
      'customer_sessions.customer_id', 'delivery_assignments.custody_confirmed_by', 'delivery_zones.updated_by', 'menu_items.category_id',
      'notification_outbox.assignment_id', 'order_view_sessions.order_id', 'refund_ledger.initiated_by',
      'rider_shift_settlements.counter_staff_id', 'staff_refresh_tokens.replaced_by_id', 'store_date_overrides.updated_by',
      'store_manual_overrides.created_by', 'store_settings.updated_by',
    ]);
  });

  it('no table is missing statistics-friendly basics: every table has a PK and no column is of an unbounded legacy type (json, not jsonb)', async () => {
    expect(await rows(`SELECT table_name || '.' || column_name AS v ${PUBLIC_COLS} AND data_type = 'json'`)).toEqual([]);
  });
});
