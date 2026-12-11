// AT-12 (C2:L849) DB half: an invalid last-order cutoff is rejected by the PG CHECK on store_schedules
// (C1:L696–705): cutoff ≥ 0 and strictly shorter than the shift, including shifts that cross midnight.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, adminQuery, type TestDb } from './support/pg16.js';
import pg from 'pg';

let tdb: TestDb;
let runtime: pg.Client;
beforeAll(async () => {
  tdb = await createTestDb();
  await migrate({ connectionString: tdb.url('app_migrator') });
  runtime = new pg.Client({ connectionString: tdb.url('app_runtime') });
  await runtime.connect();
});
afterAll(async () => { await runtime?.end(); await tdb?.drop(); });

/** Inserts one shift as app_runtime (the role the Admin hours editor writes with); returns 'ok' or the SQLSTATE. */
async function insert(open: string, close: string, cutoff: number): Promise<string> {
  try {
    await runtime.query(`INSERT INTO store_schedules (id, day_of_week, open_time_ist, close_time_ist, last_order_cutoff_min) VALUES (gen_random_uuid(), 1, $1, $2, $3)`, [open, close, cutoff]);
    return 'ok';
  } catch (e) { return (e as { code: string }).code; }
}

describe('AT-12: store_schedules cutoff CHECK (C1:L696–705)', () => {
  it.each([
    ['11:30', '15:30', 239, 'ok'], ['11:30', '15:30', 240, '23514'], ['11:30', '15:30', 0, 'ok'], ['11:30', '15:30', -1, '23514'],
    ['18:30', '00:30', 359, 'ok'], ['18:30', '00:30', 360, '23514'], // crosses midnight: 6 h shift
    ['23:50', '00:10', 19, 'ok'], ['23:50', '00:10', 20, '23514'],
    ['12:00', '12:00', 0, '23514'], // zero-length shift
  ])('%s–%s cutoff %i → %s', async (open, close, cutoff, want) => {
    expect(await insert(open, close, cutoff)).toBe(want);
  });

  it('crosses_midnight is derived by the database, never written', async () => {
    const r = await adminQuery(tdb, `SELECT open_time_ist::text AS o, crosses_midnight FROM store_schedules WHERE open_time_ist IN ('18:30','23:50') ORDER BY 1`);
    expect(r.rows).toEqual([{ o: '18:30:00', crosses_midnight: true }, { o: '23:50:00', crosses_midnight: true }]);
    expect(await runtime.query(`INSERT INTO store_schedules (id, day_of_week, open_time_ist, close_time_ist, crosses_midnight) VALUES (gen_random_uuid(), 1, '10:00', '11:00', false)`).then(() => 'ok', (e: { code: string }) => e.code)).toBe('428C9');
  });
});
