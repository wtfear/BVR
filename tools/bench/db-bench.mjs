#!/usr/bin/env node
// Database performance benchmark (BD-45/BD-47). Builds a throwaway PG16 database (bvr_t_<hex>, dropped at the end;
// `pnpm db:test:clean` removes it if the run is killed), loads realistic or 10x volume, and measures as app_runtime:
//   reads  : DPDP anonymize paths (revoke customer sessions, delete order-view sessions) + their query plans
//   purge  : nightly staff_refresh_tokens retention delete (FK checks active)
//   writes : single-row inserts/updates exactly as the app issues them
//   gateway: a full status change (version CAS + event append, committed), 8 concurrent workers, idempotency claim/replay
// Every timing is checked against a budget; exit 1 if any is exceeded. Timings depend on the machine (Docker Desktop
// adds ~1 ms per round trip), so this is NOT part of verify:slice1; the stable guarantees (index plans) live in
// packages/db/test/migration-0007.pg16.test.ts.
//
//   pnpm bench:db                         realistic volume, current schema
//   pnpm bench:db --scale stress       10x volume
//   pnpm bench:db --compare <version>  also measure the schema at <version> first (e.g. 0006_bvr_integrity_hardening)
import { readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = new URL('../../', import.meta.url);
if (existsSync(new URL('.env', ROOT))) process.loadEnvFile(new URL('.env', ROOT));
const { values: opt } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== '--'), options: { scale: { type: 'string', default: 'real' }, compare: { type: 'string' } } });
if (!['real', 'stress'].includes(opt.scale)) throw new Error('--scale must be real or stress');

const pg = createRequire(new URL('packages/db/package.json', ROOT))('pg');
const { migrate, createKysely, readMigrationFiles } = await import(new URL('packages/db/dist/index.js', ROOT).href);
const fsm = await import(new URL('packages/fsm/dist/index.js', ROOT).href);
const { uuidv7 } = await import(pathToFileURL(createRequire(new URL('packages/fsm/package.json', ROOT)).resolve('uuidv7')).href);

const S = opt.scale === 'stress'
  ? { customers: 200_000, sessPerCust: 3, ovOrders: 100_000, staff: 25, tokensPerStaff: 1_600, events: 2_000_000, idem: 300_000 }
  : { customers: 20_000, sessPerCust: 3, ovOrders: 1_000, staff: 25, tokensPerStaff: 600, events: 200_000, idem: 30_000 };
// Budgets (ms unless noted). Generous on purpose: they catch a lost index or an O(n^2) path, not machine jitter.
const BUDGET = { readP95: 20, purgeS: 10, writeP95: 20, txnP95: 60, idemP95: 60, minTxnPerS: 100 };

const versions = readMigrationFiles().map((m) => m.version);
if (opt.compare && !versions.includes(opt.compare)) throw new Error(`--compare ${opt.compare}: unknown migration (have ${versions.join(', ')})`);

function adminUrl(database) {
  const u = new URL(process.env.BVR_PG16_ADMIN_URL ?? `postgres://postgres:dev_super_pw@127.0.0.1:${process.env.BVR_PG_PORT ?? '5432'}/postgres`);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Error(`refusing non-loopback database host ${u.hostname}`);
  u.pathname = `/${database}`;
  return u.toString();
}
const DEV_PW = { app_migrator: 'dev_migrator_pw', app_runtime: 'dev_runtime_pw' }; // infra/dev/init-roles.sql dev values
function roleUrl(database, role) { const u = new URL(adminUrl(database)); u.username = role; u.password = DEV_PW[role]; return u.toString(); }
async function client(url) { const c = new pg.Client({ connectionString: url }); await c.connect(); return c; }
const now = () => process.hrtime.bigint();
const ms = (t0) => Number(now() - t0) / 1e6;
function stats(xs) { const s = [...xs].sort((a, b) => a - b); const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]; return { p50: q(0.5), p95: q(0.95), p99: q(0.99) }; }
const f = (x) => x.toFixed(2);
const results = [];
function record(phase, name, value, budget, unit, detail = '') {
  const ok = unit === 'txn/s' ? value >= budget : value <= budget;
  results.push({ phase, name, value, budget, unit, ok, detail });
  console.log(`${ok ? 'ok  ' : 'OVER'}  ${name.padEnd(42)} ${f(value).padStart(9)} ${unit.padEnd(5)} (budget ${unit === 'txn/s' ? '>=' : '<='} ${budget})  ${detail}`);
}

const name = `bvr_t_${randomUUID().replaceAll('-', '')}`;
const a0 = await client(adminUrl('postgres'));
await a0.query(readFileSync(new URL('infra/dev/init-roles.sql', ROOT), 'utf8'));
await a0.query(`CREATE DATABASE ${name}`); // generated name, never user input
let A; let R;
try {
  A = await client(adminUrl(name));
  await A.query(readFileSync(new URL('infra/dev/init-db.sql', ROOT), 'utf8'));
  const first = opt.compare ?? versions.at(-1);
  await migrate({ connectionString: roleUrl(name, 'app_migrator'), target: first });
  console.log(`# bench:db scale=${opt.scale} PostgreSQL ${(await A.query('SHOW server_version')).rows[0].server_version}`);

  let t = now();
  await A.query(`SET session_replication_role = replica`); // FK triggers off for the bulk load only; CHECKs still apply
  await A.query(`INSERT INTO staff_users (id, name, phone_e164, role, pin_hash)
    SELECT gen_random_uuid(), 'staff'||g, '+9190000'||lpad(g::text,5,'0'), 'COUNTER', 'x' FROM generate_series(1,${S.staff}) g`);
  await A.query(`INSERT INTO customers (id, phone_e164) SELECT gen_random_uuid(), '+9198'||lpad(g::text,8,'0') FROM generate_series(1,${S.customers}) g`);
  await A.query(`INSERT INTO customer_sessions (id, customer_id, phone_e164, token_hash, expires_at, revoked_at)
    SELECT gen_random_uuid(), c.id, c.phone_e164, md5(random()::text)||g, now() + interval '30 days', CASE WHEN g = 1 THEN now() END
      FROM customers c CROSS JOIN generate_series(1,${S.sessPerCust}) g`);
  await A.query(`CREATE TABLE bench_orders AS SELECT gen_random_uuid() AS id FROM generate_series(1,${S.ovOrders})`);
  await A.query(`INSERT INTO order_view_sessions (id, token_hash, checkout_session_id, order_id, expires_at, created_at)
    SELECT gen_random_uuid(), md5(random()::text)||g, gen_random_uuid(), o.id, now() + interval '1 day', now() - (random()*interval '2 days')
      FROM bench_orders o CROSS JOIN generate_series(1,2) g`);
  await A.query(`
    WITH chain AS (SELECT s.id AS staff_id, k, gen_random_uuid() AS id FROM staff_users s CROSS JOIN generate_series(1,${S.tokensPerStaff}) k)
    INSERT INTO staff_refresh_tokens (id, staff_user_id, token_hash, token_version, expires_at, revoked_at, replaced_by_id, created_at)
    SELECT c.id, c.staff_id, md5(random()::text)||c.k, 1,
           now() - interval '7 days' + (c.k * interval '14 days' / ${S.tokensPerStaff}),
           CASE WHEN n.id IS NOT NULL THEN now() END, n.id,
           now() - interval '14 days' + (c.k * interval '14 days' / ${S.tokensPerStaff})
      FROM chain c LEFT JOIN chain n ON n.staff_id = c.staff_id AND n.k = c.k + 1`);
  await A.query(`INSERT INTO order_state_events (aggregate, aggregate_id, order_id, from_status, to_status, actor_role, actor_id, metadata_json)
    SELECT 'checkout', gen_random_uuid(), NULL, 'CART', 'DETAILS', 'CUSTOMER', NULL, '{}'::jsonb FROM generate_series(1,${S.events})`);
  await A.query(`INSERT INTO idempotency_keys (key, actor_id, request_hash, status, response_code, response_json, expires_at)
    SELECT 'k'||g, 'cust', 'h', 'COMPLETED', 200, '{}'::jsonb, now() + interval '1 day' FROM generate_series(1,${S.idem}) g`);
  await A.query(`SET session_replication_role = origin`);
  await A.query('VACUUM ANALYZE');
  console.log(`# loaded in ${(ms(t) / 1000).toFixed(1)}s: ${S.customers * S.sessPerCust} customer sessions, ${S.ovOrders * 2} order-view sessions, ${S.staff * S.tokensPerStaff} refresh tokens, ${S.events} events, ${S.idem} idempotency keys`);

  const custIds = (await A.query(`SELECT id FROM customers ORDER BY random() LIMIT 300`)).rows.map((r) => r.id);
  const orderIds = (await A.query(`SELECT id FROM bench_orders ORDER BY random() LIMIT 900`)).rows.map((r) => r.id);
  const CS_ID = uuidv7();
  await A.query(`INSERT INTO checkout_sessions (id, status, menu_version, expires_at) VALUES ($1, 'PAYMENT_METHOD', 1, now() + interval '30 minutes')`, [CS_ID]);

  R = await client(roleUrl(name, 'app_runtime')); // what production runs as
  await R.query(`SET statement_timeout = '120s'`);
  const planOf = async (q, v) => {
    const p = (await R.query(`EXPLAIN (FORMAT JSON) ${q}`, v)).rows[0]['QUERY PLAN'][0].Plan;
    const nodes = []; const walk = (n) => { nodes.push(n['Node Type'] + (n['Index Name'] ? `(${n['Index Name']})` : '')); (n.Plans ?? []).forEach(walk); };
    walk(p); return nodes.slice(1).join(' > ');
  };
  async function rolledBack(q, argsFn, n) {
    const xs = [];
    for (let i = 0; i < n; i++) { await R.query('BEGIN'); const t0 = now(); await R.query(q, argsFn(i)); xs.push(ms(t0)); await R.query('ROLLBACK'); }
    return stats(xs);
  }

  async function phase(label) {
    console.log(`\n## schema at ${label}`);
    const qRevoke = `UPDATE customer_sessions SET revoked_at = now() WHERE customer_id = $1 AND revoked_at IS NULL`;
    const qOv = `DELETE FROM order_view_sessions WHERE order_id = ANY($1::uuid[])`;
    let s = await rolledBack(qRevoke, (i) => [custIds[i]], 300);
    record(label, 'read  anonymize: revoke sessions p95', s.p95, BUDGET.readP95, 'ms', await planOf(qRevoke, [custIds[0]]));
    s = await rolledBack(qOv, (i) => [orderIds.slice(i * 3, i * 3 + 3)], 300);
    record(label, 'read  anonymize: delete view sessions p95', s.p95, BUDGET.readP95, 'ms', await planOf(qOv, [orderIds.slice(0, 3)]));

    const purgeN = (await R.query(`SELECT count(*)::int n FROM staff_refresh_tokens WHERE created_at < now() - interval '7 days'`)).rows[0].n;
    await R.query('BEGIN'); const t0 = now(); let purgeS; let detail = `${purgeN} rows`;
    try { await R.query(`DELETE FROM staff_refresh_tokens WHERE created_at < now() - interval '7 days'`); purgeS = ms(t0) / 1000; }
    catch (e) { purgeS = ms(t0) / 1000; detail += `, FAILED: ${e.message}`; }
    await R.query('ROLLBACK');
    record(label, 'purge refresh tokens > 7 d', purgeS, BUDGET.purgeS, 's', detail);

    const w = async (lbl, q, argsFn, n) => {
      await R.query('BEGIN'); const xs = [];
      for (let i = 0; i < n; i++) { const t1 = now(); await R.query(q, argsFn(i)); xs.push(ms(t1)); }
      await R.query('ROLLBACK');
      record(label, `write ${lbl} p95`, stats(xs).p95, BUDGET.writeP95, 'ms', `${n}x`);
    };
    await w('customer session', `INSERT INTO customer_sessions (id, customer_id, phone_e164, token_hash, expires_at) VALUES ($1, $2, '+919800000001', $3, now() + interval '30 days')`, (i) => [uuidv7(), custIds[i % 300], `bench${i}`], 3000);
    await w('order-view session', `INSERT INTO order_view_sessions (id, token_hash, checkout_session_id, order_id, expires_at) VALUES ($1, $2, $3, NULL, now() + interval '1 day')`, (i) => [uuidv7(), `bench${i}`, CS_ID], 3000);
    await w('refresh token rotation', `WITH n AS (INSERT INTO staff_refresh_tokens (id, staff_user_id, token_hash, token_version, expires_at) SELECT $1, id, $2, 1, now() + interval '7 days' FROM staff_users LIMIT 1 RETURNING id)
       UPDATE staff_refresh_tokens SET revoked_at = now(), replaced_by_id = (SELECT id FROM n) WHERE id = (SELECT id FROM staff_refresh_tokens WHERE revoked_at IS NULL LIMIT 1)`, (i) => [uuidv7(), `rot${i}`], 2000);
    await w('daily stats upsert', `INSERT INTO daily_order_stats (stat_date_ist, delivered_count, gross_prepaid_paise) VALUES (DATE '2026-01-01' + $1::int, 40, 1234500)
       ON CONFLICT (stat_date_ist) DO UPDATE SET delivered_count = EXCLUDED.delivered_count, gross_prepaid_paise = EXCLUDED.gross_prepaid_paise`, (i) => [i % 365], 2000);
    const sz = (await R.query(`SELECT relname, pg_size_pretty(pg_indexes_size(oid)) idx FROM pg_class
      WHERE relname IN ('customer_sessions','order_view_sessions','staff_refresh_tokens') ORDER BY 1`)).rows;
    console.log(`      index size: ${sz.map((r) => `${r.relname} ${r.idx}`).join(', ')}`);
  }

  if (opt.compare) {
    await phase(opt.compare);
    t = now();
    await migrate({ connectionString: roleUrl(name, 'app_migrator') });
    await A.query('ANALYZE');
    console.log(`\n# migrated ${opt.compare} -> ${versions.at(-1)} on loaded data in ${ms(t).toFixed(0)} ms (write lock held on the altered tables)`);
  }
  await phase(versions.at(-1));

  console.log(`\n## gateway hot paths (${S.events} events, ${S.idem} idempotency keys already stored)`);
  const db = createKysely('api', roleUrl(name, 'app_runtime'));
  try {
    const ports = { rt: { emitEvents() {}, pushPrintJob() {} }, cache: { del() {} }, jobs: { send: async () => {} } };
    const N = 400;
    const sids = Array.from({ length: N * 2 }, () => uuidv7());
    await A.query(`INSERT INTO checkout_sessions (id, status, menu_version, expires_at) SELECT unnest($1::uuid[]), 'PAYMENT_METHOD', 1, now() + interval '30 minutes'`, [sids]);
    const transition = (sid) => fsm.runTransition(db, ports, async (tx) => {
      await fsm.casTransition(tx, { table: 'checkout_sessions', id: sid, expectedVersion: 1, from: 'PAYMENT_METHOD', to: 'AWAITING_PAYMENT' });
      await fsm.appendEvent(tx, { aggregate: 'checkout', aggregateId: sid, orderId: null, fromStatus: 'PAYMENT_METHOD', toStatus: 'AWAITING_PAYMENT', actorRole: 'CUSTOMER', actorId: null });
    });
    const xs = [];
    for (let i = 0; i < N; i++) { const t1 = now(); await transition(sids[i]); xs.push(ms(t1)); }
    let s = stats(xs);
    record('gateway', 'txn   status change (CAS + event) p95', s.p95, BUDGET.txnP95, 'ms', `p50 ${f(s.p50)} ms, ${N} serial`);
    const rest = sids.slice(N); const cx = []; t = now();
    await Promise.all(Array.from({ length: 8 }, async (_, w) => { for (let i = w; i < rest.length; i += 8) { const t1 = now(); await transition(rest[i]); cx.push(ms(t1)); } }));
    const tps = rest.length / (ms(t) / 1000); s = stats(cx);
    record('gateway', 'txn   8 concurrent workers throughput', tps, BUDGET.minTxnPerS, 'txn/s', `p95 ${f(s.p95)} ms (event_seq lock serialises appends, BD-07a)`);
    const ka = []; const kr = [];
    for (let i = 0; i < N; i++) {
      const claim = { key: `bench-${uuidv7()}`, actorId: 'cust-1', requestHash: 'h' };
      let t1 = now(); await fsm.runClassA(db, ports, claim, async () => ({ code: 201, body: { i } })); ka.push(ms(t1));
      t1 = now(); await fsm.runClassA(db, ports, claim, async () => ({ code: 201, body: { i } })); kr.push(ms(t1));
    }
    record('gateway', 'idem  first request p95', stats(ka).p95, BUDGET.idemP95, 'ms', `p50 ${f(stats(ka).p50)} ms`);
    record('gateway', 'idem  replay p95', stats(kr).p95, BUDGET.idemP95, 'ms', `p50 ${f(stats(kr).p50)} ms`);
  } finally { await db.destroy(); }
} finally {
  await R?.end().catch(() => {});
  await A?.end().catch(() => {});
  await a0.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await a0.end();
}

const latest = results.filter((r) => r.phase !== opt.compare);
const over = latest.filter((r) => !r.ok);
console.log(over.length ? `\n${over.length} measurement(s) OVER budget on the current schema` : '\nALL WITHIN BUDGET (current schema)');
process.exit(over.length ? 1 : 0);
