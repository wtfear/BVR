#!/usr/bin/env node
// Drops throwaway pg16 test databases left behind by an interrupted test run. Only names the harness creates
// (bvr_t_ + 32 hex chars) are touched, and only on a loopback server; the dev DB can never match.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const ROOT = new URL('../', import.meta.url);
const pg = createRequire(new URL('packages/db/package.json', ROOT))('pg');
if (existsSync(new URL('.env', ROOT))) process.loadEnvFile(new URL('.env', ROOT));

const u = new URL(process.env.BVR_PG16_ADMIN_URL ?? `postgres://postgres:dev_super_pw@127.0.0.1:${process.env.BVR_PG_PORT ?? '5432'}/postgres`);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Error(`refusing non-loopback database host ${u.hostname}`);
u.pathname = '/postgres';

const c = new pg.Client({ connectionString: u.toString(), connectionTimeoutMillis: 3000 });
await c.connect();
try {
  const { rows } = await c.query("SELECT datname FROM pg_database WHERE datname ~ '^bvr_t_[0-9a-f]{32}$' ORDER BY 1");
  for (const { datname } of rows) {
    if (!/^bvr_t_[0-9a-f]{32}$/.test(datname)) continue; // belt and braces: never interpolate anything else
    await c.query(`DROP DATABASE ${datname} WITH (FORCE)`);
    process.stdout.write(`dropped ${datname}\n`);
  }
  process.stdout.write(`${rows.length} throwaway test database(s) removed\n`);
} finally {
  await c.end();
}
