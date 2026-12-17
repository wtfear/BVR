#!/usr/bin/env node
// Slice 1 verification gate: one command runs every Slice 1 check and prints a summary table.
//   pnpm verify:slice1              all steps (needs the local PG16 container: pnpm db:up)
//   pnpm verify:slice1 --no-dev-db  skip the dev-DB ledger comparison (CI has no dev DB)
// Every step runs even if an earlier one fails, so one run shows every problem; exit code 1 if any failed.
// Database access is loopback-only and read-only (catalog queries); nothing here creates or drops anything.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
const pg = createRequire(new URL('packages/db/package.json', ROOT))('pg');
if (existsSync(new URL('.env', ROOT))) process.loadEnvFile(new URL('.env', ROOT));

const args = new Set(process.argv.slice(2));
const DEV_DB = process.env.BVR_DEV_DB_NAME ?? 'nagaraju_bvr';

function adminUrl(database) {
  const base = process.env.BVR_PG16_ADMIN_URL ?? `postgres://postgres:dev_super_pw@127.0.0.1:${process.env.BVR_PG_PORT ?? '5432'}/postgres`;
  const u = new URL(base);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Error(`refusing non-loopback database host ${u.hostname}`);
  u.pathname = `/${database}`;
  return u.toString();
}

async function query(database, text) {
  const c = new pg.Client({ connectionString: adminUrl(database), connectionTimeoutMillis: 3000 });
  await c.connect();
  try { return (await c.query(text)).rows; } finally { await c.end(); }
}

const pnpm = (script) => () => {
  const r = spawnSync('pnpm', [script], { stdio: 'inherit', shell: process.platform === 'win32', cwd: ROOT });
  if (r.status !== 0) throw new Error(`pnpm ${script} exited ${r.status}`);
};

// [name, check, id]; the id is how ci-job.mjs shares the steps out between CI jobs (BD-134)
export const steps = [
  ['static: docs, EOL, typecheck, lint, import DAG (+selftest), unit tests', pnpm('verify:slice0'), 'static'],
  ['frozen migrations 0001-0004 match their checksums', pnpm('db:migrations:checksum'), 'checksums'],
  ['PostgreSQL 16 reachable on loopback', async () => {
    const [{ v }] = await query('postgres', "SELECT current_setting('server_version') AS v");
    if (!/^16\./.test(v)) throw new Error(`server is ${v}, expected 16.x`);
    return `PostgreSQL ${v}`;
  }, 'pg-version'],
  ['live PG16 suites (schema, roles, integrity, gateway, races)', pnpm('test:pg16'), 'pg16'],
  ['generated Kysely schema is up to date', pnpm('db:codegen:check'), 'codegen'],
  ['no throwaway test databases left behind', async () => {
    const left = await query('postgres', "SELECT datname FROM pg_database WHERE datname LIKE 'bvr\\_t\\_%'");
    if (left.length) throw new Error(`${left.length} left: ${left.map((r) => r.datname).join(', ')}; remove them with pnpm db:test:clean`);
    return '0 left';
  }, 'leftover-dbs'],
  ['dev DB ledger equals the migration files (version + sha256)', async () => {
    if (args.has('--no-dev-db')) return 'skipped (--no-dev-db)';
    // Same reader and hash as the migrator (packages/db dist is built by the typecheck step).
    const { readMigrationFiles } = await import(new URL('packages/db/dist/migrate.js', ROOT).href);
    const files = readMigrationFiles().map((m) => `${m.version} ${m.sha256}`);
    const exists = await query('postgres', `SELECT 1 FROM pg_database WHERE datname = '${DEV_DB.replace(/'/g, "''")}'`);
    if (!exists.length) throw new Error(`dev DB ${DEV_DB} not found (create it with pnpm db:migrate, or pass --no-dev-db)`);
    const ledger = (await query(DEV_DB, 'SELECT version, sha256 FROM bvr_meta.schema_migrations ORDER BY version')).map((r) => `${r.version} ${r.sha256}`);
    const missing = files.filter((f) => !ledger.includes(f));
    const extra = ledger.filter((l) => !files.includes(l));
    if (missing.length || extra.length) throw new Error(`pending/changed: [${missing.join('; ')}] unknown to the files: [${extra.join('; ')}]`);
    return `${ledger.length} migrations applied, all hashes match`;
  }, 'ledger'],
];

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolvePath(process.argv[1])) {
  const results = [];
  for (const [name, fn] of steps) {
    const t0 = Date.now();
    process.stdout.write(`\n=== ${name}\n`);
    try {
      const note = await fn();
      results.push({ name, ok: true, note: note ?? '', s: (Date.now() - t0) / 1000 });
    } catch (e) {
      results.push({ name, ok: false, note: e instanceof Error ? e.message : String(e), s: (Date.now() - t0) / 1000 });
    }
  }

  process.stdout.write('\n==================== Slice 1 verification ====================\n');
  for (const r of results) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'}  ${r.s.toFixed(1).padStart(6)}s  ${r.name}${r.note ? `  (${r.note})` : ''}\n`);
  const failed = results.filter((r) => !r.ok).length;
  process.stdout.write(failed ? `\n${failed} step(s) FAILED\n` : '\nALL PASS\n');
  process.exit(failed ? 1 : 0);
}
