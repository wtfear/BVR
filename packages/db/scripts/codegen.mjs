#!/usr/bin/env node
// Generate packages/db/src/schema.ts from the migrations (Slice 1.6b).
//   node packages/db/scripts/codegen.mjs           regenerate
//   node packages/db/scripts/codegen.mjs --check   fail if the committed file differs (db:codegen:check)
// Always generates from a FRESH throwaway database bootstrapped with infra/dev/init-db.sql and migrated to the
// latest version, never from the dev DB, so the result depends only on the repo. Requires `pnpm db:up` and a
// built packages/db (the npm script runs `tsc -b packages/db` first). Loopback admin hosts only.
import { readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';
import { migrate } from '../dist/migrate.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
if (existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));
const check = process.argv.includes('--check');
const outFile = path.join(root, 'packages', 'db', 'src', 'schema.ts');

const admin = new URL(process.env.BVR_PG16_ADMIN_URL ?? `postgres://postgres:dev_super_pw@127.0.0.1:${process.env.BVR_PG_PORT ?? '5432'}/postgres`);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(admin.hostname)) {
  console.error(`codegen: refusing non-loopback admin host ${admin.hostname}`);
  process.exit(1);
}
const name = `bvr_t_${randomUUID().replaceAll('-', '')}`;
const urlFor = (db, user, password) => {
  const u = new URL(admin);
  u.pathname = `/${db}`;
  if (user) { u.username = user; u.password = password; }
  return u.toString();
};
async function adminRun(db, sql) {
  const c = new pg.Client({ connectionString: urlFor(db) });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}

let code = 0;
await adminRun('postgres', `CREATE DATABASE ${name}`);
try {
  await adminRun(name, readFileSync(path.join(root, 'infra', 'dev', 'init-db.sql'), 'utf8'));
  await migrate({ connectionString: urlFor(name, 'app_migrator', 'dev_migrator_pw') });
  const require = createRequire(path.join(root, 'packages', 'db', 'package.json'));
  const pkg = require('kysely-codegen/package.json');
  const bin = path.join(path.dirname(require.resolve('kysely-codegen/package.json')), typeof pkg.bin === 'string' ? pkg.bin : pkg.bin['kysely-codegen']);
  const args = [bin, '--dialect', 'postgres', '--url', urlFor(name, 'app_migrator', 'dev_migrator_pw'),
    '--out-file', outFile, '--include-pattern', 'public.*', '--date-parser', 'string', '--numeric-parser', 'string',
    '--log-level', 'error', ...(check ? ['--verify'] : [])];
  try {
    execFileSync(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    console.log(check ? 'codegen: OK (up to date)' : `codegen: wrote ${path.relative(root, outFile)}`);
  } catch (e) {
    console.error(`codegen: FAIL${check ? ' (schema.ts is out of date; run pnpm db:codegen)' : ''}\n${e.stdout ?? ''}${e.stderr ?? ''}`);
    code = 1;
  }
} finally {
  await adminRun('postgres', `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}
process.exit(code);
