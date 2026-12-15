#!/usr/bin/env node
// Slice 4.2 (SLICE_4_PLAN; BD-27, BD-39, README errata #1, N-13): proof of infra/prod/bootstrap-roles.sql.
// In a throwaway postgres:16-alpine container it plays AWS RDS: the database `bangaruvakili_bvr` is owned by a
// NON-superuser master (CREATEROLE + CREATEDB only, like rds_superuser), which runs the script. Then it checks:
//   1. refusals that change nothing: no passwords in the environment, a short password, statement logging on;
//   2. the script runs as that master, and again (idempotent); migrations apply, and the script runs again after
//      them without giving app_runtime DELETE on future tables back (BD-39 guard);
//   3. every database, schema, table, sequence and default privilege equals a dev database bootstrapped by
//      infra/dev/init-db.sql and migrated the same way (same cluster, same roles);
//   4. app_migrator and app_runtime log in with the passwords given; a role with no grant cannot connect (BD-27);
//   5. no password appears in the server log.
//   pnpm prod-db:check     needs Docker; builds nothing (run `pnpm -s exec tsc -b packages/db` first if dist is stale)
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
const rel = (p) => new URL(p, ROOT);
const SQL = readFileSafe('infra/prod/bootstrap-roles.sql');
const DEV_SQL = readFileSync(rel('infra/dev/init-db.sql'), 'utf8');
const MIGRATE = rel('packages/db/dist/cli/migrate.js');
const IMAGE = 'postgres:16-alpine';
const DB = 'bangaruvakili_bvr';
const MASTER = 'fake_rds_master';
const pw = () => randomBytes(24).toString('base64url'); // 32 characters
const PW = { BVR_MIGRATOR_PW: pw(), BVR_RUNTIME_PW: pw(), BVR_BACKUP_PW: pw() };
const name = `bvr-prod-db-check-${randomBytes(4).toString('hex')}`;

function readFileSafe(p) { return existsSync(rel(p)) ? readFileSync(rel(p), 'utf8') : null; }
function docker(argv, { input, allowFail = false } = {}) {
  const r = spawnSync('docker', argv, { encoding: 'utf8', input, maxBuffer: 32 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (!allowFail && r.status !== 0) throw new Error(`docker ${argv.slice(0, 3).join(' ')} exited ${r.status}: ${(r.stderr || r.stdout).slice(-700)}`);
  return r;
}
const envArgs = (env) => Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
/** psql inside the container over the local socket (trust), as `user`, reading SQL from stdin. */
const psql = (user, db, sql, env = {}, allowFail = false) =>
  docker(['exec', '-i', ...envArgs(env), name, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', db, '-At', '-f', '-'], { input: sql, allowFail });
const one = (sql, db = 'postgres') => psql('postgres', db, sql).stdout.trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
async function check(label, fn) {
  try { results.push(['PASS', label, (await fn()) ?? '']); } catch (e) { results.push(['FAIL', label, e instanceof Error ? e.message : String(e)]); }
}
const roleCount = () => Number(one("SELECT count(*) FROM pg_roles WHERE rolname IN ('app_migrator','app_runtime','app_backup')"));
function mustRefuse(env, why) {
  const before = roleCount();
  const r = psql(MASTER, DB, SQL, env, true);
  if (r.status === 0) throw new Error(`the script ran (${why})`);
  if (roleCount() !== before) throw new Error(`roles changed although the script refused (${why})`);
  return (r.stderr.split('\n').find((l) => /ERROR/.test(l)) ?? '').slice(0, 140);
}
function migrate(db, port) {
  const url = `postgres://app_migrator:${encodeURIComponent(PW.BVR_MIGRATOR_PW)}@127.0.0.1:${port}/${db}?sslmode=disable`;
  const r = spawnSync(process.execPath, [fileURLToPath(MIGRATE)], { encoding: 'utf8', env: { ...process.env, MIGRATOR_DATABASE_URL: url } });
  if (r.status !== 0) throw new Error(`migrate ${db}: ${(r.stderr || r.stdout).slice(-400)}`);
  return r.stdout.trim().split('\n').pop();
}

const SNAPSHOT = `
SELECT json_build_object(
  'db_owner', (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()),
  'db', (SELECT json_object_agg(r || ':' || p, has_database_privilege(r, current_database(), p) ORDER BY r, p)
           FROM unnest(ARRAY['public','app_migrator','app_runtime','app_backup']) r, unnest(ARRAY['CONNECT','TEMP','CREATE']) p),
  'schemas', (SELECT json_object_agg(s || ':' || r || ':' || p, has_schema_privilege(r, s, p) ORDER BY s, r, p)
           FROM unnest(ARRAY['public','pgboss','bvr_meta']) s, unnest(ARRAY['public','app_migrator','app_runtime','app_backup']) r, unnest(ARRAY['USAGE','CREATE']) p),
  'owners', (SELECT json_object_agg(nspname, pg_get_userbyid(nspowner) ORDER BY nspname) FROM pg_namespace WHERE nspname IN ('public','pgboss','bvr_meta')),
  'tables', (SELECT json_object_agg(c.oid::regclass::text || ':' || r || ':' || p, has_table_privilege(r, c.oid, p) ORDER BY 1)
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, unnest(ARRAY['app_runtime','app_backup']) r,
                unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
          WHERE n.nspname IN ('public','bvr_meta') AND c.relkind IN ('r','p','v','m')),
  'sequences', (SELECT json_object_agg(c.oid::regclass::text || ':' || r || ':' || p, has_sequence_privilege(r, c.oid, p) ORDER BY 1)
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, unnest(ARRAY['app_runtime','app_backup']) r, unnest(ARRAY['USAGE','SELECT','UPDATE']) p
          WHERE n.nspname IN ('public','bvr_meta') AND c.relkind = 'S'),
  'default_acl', (SELECT json_agg(pg_get_userbyid(defaclrole) || ' ' || COALESCE(defaclnamespace::regnamespace::text, '*') || ' ' || defaclobjtype::text || ' ' || defaclacl::text ORDER BY 1) FROM pg_default_acl)
)`;
function diff(a, b, path = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => diff(a[k], b[k], `${path}.${k}`));
  }
  return [`${path}: prod ${JSON.stringify(a)} vs dev ${JSON.stringify(b)}`];
}

try {
  if (!SQL) throw new Error('infra/prod/bootstrap-roles.sql does not exist');
  if (!existsSync(MIGRATE)) throw new Error('packages/db/dist/cli/migrate.js missing: pnpm -s exec tsc -b packages/db');
  docker(['run', '-d', '--name', name, '-e', `POSTGRES_PASSWORD=${pw()}`, '-p', '127.0.0.1::5432', IMAGE]);
  const port = docker(['port', name, '5432/tcp']).stdout.trim().split('\n')[0].split(':').pop();
  for (let i = 0; i < 60; i++) {
    if (docker(['exec', name, 'pg_isready', '-U', 'postgres', '-h', '127.0.0.1'], { allowFail: true }).status === 0) break;
    await sleep(500);
  }
  await sleep(1500); // the image restarts the server once after initdb
  for (let i = 0; i < 40 && docker(['exec', name, 'pg_isready', '-U', 'postgres', '-h', '127.0.0.1'], { allowFail: true }).status !== 0; i++) await sleep(500);
  one(`CREATE ROLE ${MASTER} LOGIN CREATEROLE CREATEDB; CREATE DATABASE ${DB} OWNER ${MASTER};`);

  await check('RDS stand-in: the master is not a superuser and owns the database', () => {
    const r = one(`SELECT rolsuper::text || ' ' || pg_get_userbyid((SELECT datdba FROM pg_database WHERE datname = '${DB}')) FROM pg_roles WHERE rolname = '${MASTER}'`);
    if (r !== `false ${MASTER}`) throw new Error(r);
    return r;
  });
  await check('refuses without the three passwords, changing nothing', () => mustRefuse({}, 'no passwords'));
  await check('refuses a password shorter than 24 characters, changing nothing', () => mustRefuse({ ...PW, BVR_RUNTIME_PW: 'short-password' }, 'short password'));
  await check('refuses while log_statement would write the passwords to the log, changing nothing', () => {
    one("ALTER SYSTEM SET log_statement = 'ddl'; SELECT pg_reload_conf();");
    try { return mustRefuse(PW, 'log_statement=ddl'); } finally { one('ALTER SYSTEM RESET log_statement; SELECT pg_reload_conf();'); }
  });
  await check('runs as the non-superuser master', () => { psql(MASTER, DB, SQL, PW); return `${roleCount()} roles`; });
  await check('the master can still connect and runs it again (idempotent)', () => { psql(MASTER, DB, SQL, PW); });
  await check('migrations apply as app_migrator with its password, twice', () => {
    const a = migrate(DB, port), b = migrate(DB, port);
    if (!/OK \(0 applied\)/.test(b)) throw new Error(`second run: ${b}`);
    return `${a}; ${b}`;
  });
  await check('runs again after the migrations; app_runtime still gets no DELETE on future tables (BD-39)', () => {
    psql(MASTER, DB, SQL, PW);
    const acl = one(`SELECT defaclacl::text FROM pg_default_acl WHERE defaclobjtype = 'r' AND pg_get_userbyid(defaclrole) = 'app_migrator'`, DB);
    const runtime = acl.match(/app_runtime=([a-zA-Z]*)\//)?.[1] ?? '';
    if (runtime.includes('d')) throw new Error(`default privileges give app_runtime DELETE: ${acl}`);
    return `app_runtime=${runtime}`;
  });
  await check('every privilege equals a dev database built by infra/dev/init-db.sql', () => {
    one('CREATE DATABASE dev_compare');
    psql('postgres', 'dev_compare', DEV_SQL);
    migrate('dev_compare', port);
    const prod = JSON.parse(one(SNAPSHOT, DB)), dev = JSON.parse(one(SNAPSHOT, 'dev_compare'));
    const d = diff(prod, dev);
    if (d.length) throw new Error(`${d.length} difference(s): ${d.slice(0, 6).join('; ')}`);
    return `${Object.keys(prod.tables).length} table, ${Object.keys(prod.sequences).length} sequence privileges compared`;
  });
  await check('app_runtime logs in with its password; a role with no grant cannot connect (BD-27)', () => {
    const login = (user, pass) => docker(['exec', '-e', `PGPASSWORD=${pass}`, name, 'psql', '-X', '-h', '127.0.0.1', '-U', user, '-d', DB, '-Atc', 'SELECT current_user'], { allowFail: true });
    const ok = login('app_runtime', PW.BVR_RUNTIME_PW);
    if (ok.status !== 0) throw new Error(`app_runtime: ${ok.stderr.trim()}`);
    one(`CREATE ROLE no_grant LOGIN PASSWORD 'no-grant-check-password'`);
    const no = login('no_grant', 'no-grant-check-password');
    if (no.status === 0 || !/permission denied for database/.test(no.stderr)) throw new Error(`no_grant: ${no.stderr.trim() || 'connected'}`);
    return 'permission denied for database';
  });
  await check('no password appears in the server log', () => {
    const r = docker(['logs', name]);
    const logs = r.stdout + r.stderr;
    const leaked = Object.keys(PW).filter((k) => logs.includes(PW[k]));
    if (leaked.length) throw new Error(`leaked: ${leaked.join(', ')}`);
  });
} catch (e) {
  results.push(['FAIL', 'setup', e instanceof Error ? e.message : String(e)]);
} finally {
  docker(['rm', '-f', name], { allowFail: true });
}

for (const [s, l, note] of results) console.log(`${s.padEnd(5)} ${l}${note ? `  (${note})` : ''}`);
const failed = results.some(([s]) => s === 'FAIL');
console.log(failed ? 'FAILED' : 'ALL PASS');
process.exitCode = failed ? 1 : 0;
