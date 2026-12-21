// Slice 1.7 — every enum-style CHECK in the live schema has a contracts enum with identical members, and
// every contracts DB enum maps to a real CHECK (no stale or invented values).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DB_ENUM_COLUMNS } from '@bvr/contracts';
import { migrate } from '../src/migrate.js';
import { createTestDb, adminQuery, type TestDb } from './support/pg16.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
  await migrate({ connectionString: db.url('app_migrator') });
});
afterAll(async () => { await db.drop(); });

describe('contracts enums ↔ DB CHECK constraints', () => {
  it('the set of enum-checked columns and their members match exactly', async () => {
    const rows = (await adminQuery<{ col: string; def: string }>(db, `
      SELECT c.relname || '.' || (regexp_match(pg_get_constraintdef(k.oid), '\\(\\((\\w+) = ANY'))[1] AS col,
             pg_get_constraintdef(k.oid) AS def
        FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND k.contype = 'c' AND pg_get_constraintdef(k.oid) ~ '^CHECK \\(\\(\\w+ = ANY \\(ARRAY\\[' `)).rows;
    const live = Object.fromEntries(rows.map((r) => [r.col, [...r.def.matchAll(/'([^']+)'::text/g)].map((m) => m[1])]));
    expect(Object.keys(live)).toHaveLength(31); // 26 + staff_auth_challenges.kind (0008, BD-64) + checkout_sessions.gst_mode (0010, BD-140) + coupons.kind (0011, BD-159) + dish_offers.kind, coupons.applies_to (0012, BD-160)
    expect(Object.fromEntries(Object.entries(DB_ENUM_COLUMNS).map(([k, v]) => [k, [...v]]))).toEqual(live);
  });
});
