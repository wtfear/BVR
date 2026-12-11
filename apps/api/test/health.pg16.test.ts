// #86 /api/readyz against a live PG16 database as app_runtime (the role the api runs as).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { migrate, createKysely, type DB, type Kysely } from '@bvr/db';
import { createTestDb, type TestDb } from '../../../packages/db/test/support/pg16.js';
import { testApp, type TestApp } from './support/app.js';

let tdb: TestDb;
let db: Kysely<DB>;
let t: TestApp;
let shuttingDown = false;

beforeAll(async () => {
  tdb = await createTestDb();
  await migrate({ connectionString: tdb.url('app_migrator') });
  db = createKysely<DB>('api', tdb.url('app_runtime'));
  t = await testApp({ db, isShuttingDown: () => shuttingDown });
});
afterAll(async () => { await t?.app.close(); await db?.destroy(); await tdb?.drop(); });

describe('readyz with a live database (#86)', () => {
  it('is 200 { status: "ok" } when the database answers', async () => {
    const r = await t.app.inject({ method: 'GET', url: '/api/readyz' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: 'ok' });
  });

  it('flips to 503 when the drain starts, then back if it is cancelled', async () => {
    shuttingDown = true;
    expect((await t.app.inject({ method: 'GET', url: '/api/readyz' })).statusCode).toBe(503);
    shuttingDown = false;
    expect((await t.app.inject({ method: 'GET', url: '/api/readyz' })).statusCode).toBe(200);
  });
});
