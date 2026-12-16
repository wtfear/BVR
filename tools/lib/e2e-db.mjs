// A throwaway database for the E2E suite (Slice 4.10): bootstrapped, migrated and seeded like the dev DB, and dropped
// afterwards, so test orders never reach the dev DB. The store is forced open, so the result does not depend on the
// time of day. Loopback only. Needs a built packages/db.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const ROOT = new URL('../../', import.meta.url);
const pg = createRequire(new URL('packages/db/package.json', ROOT))('pg');

export async function createE2eDb() {
  const { migrate, createKysely } = await import(new URL('packages/db/dist/index.js', ROOT));
  const { seedDev } = await import(new URL('packages/db/dist/seed.js', ROOT));
  const admin = new URL(process.env.BVR_PG16_ADMIN_URL ?? `postgres://postgres:dev_super_pw@127.0.0.1:${process.env.BVR_PG_PORT ?? '5432'}/postgres`);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(admin.hostname)) throw new Error(`refusing non-loopback admin host ${admin.hostname}`);
  const name = `bvr_t_${randomUUID().replaceAll('-', '')}`; // generated here, never user input
  const urlFor = (db, user, password) => {
    const u = new URL(admin);
    u.pathname = `/${db}`;
    if (user) { u.username = user; u.password = password; }
    return u.toString();
  };
  const adminRun = async (db, sql) => {
    const c = new pg.Client({ connectionString: urlFor(db) });
    await c.connect();
    try { return await c.query(sql); } finally { await c.end(); }
  };
  const drop = () => adminRun('postgres', `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await adminRun('postgres', `CREATE DATABASE ${name}`);
  try {
    await adminRun(name, readFileSync(new URL('infra/dev/init-db.sql', ROOT), 'utf8'));
    const migrator = urlFor(name, 'app_migrator', 'dev_migrator_pw');
    await migrate({ connectionString: migrator });
    const db = createKysely('migrator', migrator);
    try { await seedDev(db); } finally { await db.destroy(); }
    await adminRun(name, `INSERT INTO store_manual_overrides (id, mode, reason, expires_at, created_by)
      SELECT '${randomUUID()}', 'FORCE_OPEN', 'E2E', now() + interval '2 hours', id FROM staff_users WHERE role = 'ADMIN' LIMIT 1`);
  } catch (e) { await drop(); throw e; }
  return { runtimeUrl: urlFor(name, 'app_runtime', 'dev_runtime_pw'), adminUrl: urlFor(name), drop };
}
