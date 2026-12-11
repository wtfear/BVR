// Slice 1.13 — AT-09 index half (C2:L846, RT-15a): EXPLAIN ANALYZE of the due-row query on each of the 5 hot worker
// tables (indexes from 0002, C2:L375–384) uses that partial index and never a Seq Scan. Each table holds ~20k
// finished rows and 50 live ones, then ANALYZE, so the planner sees production-like selectivity. Runs as
// app_runtime inside a rolled-back transaction (FOR UPDATE SKIP LOCKED / DELETE leave nothing behind).
// These are the RT-11b query shapes (SKIP LOCKED LIMIT 25); the Slice 2 workers must keep them (BD-52).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import { sql } from '@bvr/db';
import { adminQuery } from '../../../db/test/support/pg16.js';
import { executeCommand, type ExecutorDeps, type Facts } from '../../src/executor/index.js';
import { secretKeys } from '../../src/effects/index.js';
import { gatewayEnv, fakePorts, uuidv7, type GatewayEnv } from '../gateway/support.js';

let env: GatewayEnv;
const N = 20_000;
const deps: ExecutorDeps = { keys: secretKeys(`v1:${randomBytes(32).toString('hex')}`), render: (t, v) => `${t} ${v.displayCode}` };
const OPEN: Facts = { store: 'OPEN', stockValid: true, menuAndZoneCurrent: true, codAllowedByValue: true, openCodCap: 2, gstMode: 'INCLUSIVE' };
const PRICING = { subtotal_paise: 40000, packaging_fee_paise: 1000, delivery_fee_paise: 2000, taxable_value_paise: 40952, cgst_paise: 1024, sgst_paise: 1024, round_off_paise: 0, total_paise: 43000, gst_mode: 'INCLUSIVE' as const };
const q = (text: string, v: unknown[] = []) => adminQuery(env.tdb, text, v);

beforeAll(async () => {
  env = await gatewayEnv();
  const zone = uuidv7();
  const counter = uuidv7();
  await q(`INSERT INTO delivery_zones (id, name, zone_type, geojson) VALUES ($1, 'Core', 'RADIUS', '{}')`, [zone]);
  await q(`INSERT INTO staff_users (id, name, phone_e164, role, pin_hash, is_active, is_on_duty) VALUES ($1, 'Counter', '+919000000001', 'COUNTER', 'x', true, false)`, [counter]);
  await q(`INSERT INTO customers (id, phone_e164, name, delivered_orders_count) VALUES ($1, '+919848000001', 'R', 3)`, [uuidv7()]);
  // one real COD order (all CHECKs satisfied by the executor), cloned below for print_jobs volume
  const exec = (c: Parameters<typeof executeCommand>[3]) => executeCommand(env.db, fakePorts(), deps, c);
  const sid = (await exec({ machine: 'checkout', id: null, event: 'QR_SCANNED', actor: 'CUSTOMER', data: { menuVersion: 1 } })).id;
  await exec({ machine: 'checkout', id: sid, event: 'UPDATE_CART', actor: 'CUSTOMER', data: { cart: [{ item_id: 'biryani', qty: 1 }] } });
  await exec({ machine: 'checkout', id: sid, event: 'PROCEED_DETAILS', actor: 'CUSTOMER', facts: OPEN });
  await exec({ machine: 'checkout', id: sid, event: 'SUBMIT_DETAILS', actor: 'CUSTOMER', facts: { dpdpConsent: true },
    data: { customerName: 'R', phone: '+919848000001', address: { label: 'Home', house_no: '4-2-118', colony_or_street: 'Prakasham Bazar', landmark: 'Near Clock Tower', area_tag: 'Ramagiri', zone_id: zone }, dpdpConsentVersion: 'v1' } });
  await exec({ machine: 'checkout', id: sid, event: 'BOUNDARY_PASSED', actor: 'SYSTEM', facts: { insideZone: true, store: 'OPEN' }, data: { zoneId: zone } });
  const r = await exec({ machine: 'checkout', id: sid, event: 'SELECT_COD_VERIFIED', actor: 'CUSTOMER', facts: { ...OPEN, custSessionBound: true }, data: { pricing: PRICING } });
  const order = r.transitions.find((t) => t.machine === 'order' && t.from === null)!.id;

  // checkout_sessions: N finished + 50 live (25 already expired)
  await q(`INSERT INTO checkout_sessions (id, status, menu_version, expires_at)
           SELECT gen_random_uuid(), CASE WHEN g % 2 = 0 THEN 'LOCKED' ELSE 'ABANDONED' END, 1, now() - interval '1 day' FROM generate_series(1, $1) g`, [N]);
  await q(`INSERT INTO checkout_sessions (id, status, menu_version, expires_at)
           SELECT gen_random_uuid(), 'PAYMENT_METHOD', 1, now() + (g - 25) * interval '1 minute' FROM generate_series(1, 50) g`);
  // payment_attempts: N finished on the finished sessions, 50 in flight on the live ones (uq_one_inflight: one each)
  await q(`INSERT INTO payment_attempts (id, purpose, checkout_session_id, gateway_order_id, amount_paise, status, expires_at)
           SELECT gen_random_uuid(), 'CHECKOUT_PREPAID', s.id, 'GO-' || s.id, 43000, CASE WHEN s.status = 'LOCKED' THEN 'EXPIRED' ELSE 'FAILED' END, now() - interval '1 day'
             FROM checkout_sessions s WHERE s.status IN ('LOCKED','ABANDONED') AND s.id <> $1`, [sid]);
  await q(`INSERT INTO payment_attempts (id, purpose, checkout_session_id, gateway_order_id, amount_paise, status, expires_at)
           SELECT gen_random_uuid(), 'CHECKOUT_PREPAID', s.id, 'GO-' || s.id, 43000, 'PENDING', s.expires_at FROM checkout_sessions s WHERE s.status = 'PAYMENT_METHOD'`);
  // notification_outbox: N sent + 50 due
  await q(`INSERT INTO notification_outbox (id, order_id, template_name, recipient_phone, template_vars_json, dedup_key, status, next_retry_at)
           SELECT gen_random_uuid(), $1, 'order_confirmed_cod', '+919848000001', '{}', 'd-' || g, CASE WHEN g <= $2 THEN 'DELIVERED' ELSE 'PENDING' END, now() - interval '1 minute'
             FROM generate_series(1, $2 + 50) g`, [order, N]);
  // print_jobs: N/2 orders cloned from the real one, each with a PRINTED KOT and bill; 50 pending
  await q(`
    WITH s AS (INSERT INTO checkout_sessions (id, status, menu_version, expires_at) SELECT gen_random_uuid(), 'LOCKED', 1, now() FROM generate_series(1, $2) RETURNING id),
         o AS (INSERT INTO orders (id, display_code, area_tag, checkout_session_id, status_token, customer_id, customer_name, customer_phone_e164, delivery_address_json,
                 items_snapshot_json, total_paise, payment_mode, status, subtotal_paise, taxable_value_paise, cgst_paise, sgst_paise)
               SELECT gen_random_uuid(), 'NLG-' || to_char(990000 + (row_number() OVER ()) / 1000, 'FM000000') || '-' || lpad(((row_number() OVER ()) % 1000)::text, 3, '0'),
                      t.area_tag, s.id, md5(s.id::text) || md5(s.id::text), t.customer_id, t.customer_name, t.customer_phone_e164, t.delivery_address_json, t.items_snapshot_json,
                      t.total_paise, t.payment_mode, 'COUNTER_REJECTED', t.subtotal_paise, t.taxable_value_paise, t.cgst_paise, t.sgst_paise
                 FROM s, orders t WHERE t.id = $1 RETURNING id)
    INSERT INTO print_jobs (id, order_id, job_type, printer_role, payload_escpos, status, printed_at)
    SELECT gen_random_uuid(), o.id, j, CASE j WHEN 'KOT_SLIP' THEN 'KITCHEN_KOT' ELSE 'COUNTER_BILL' END, 'x', 'PRINTED', now() FROM o, unnest(ARRAY['KOT_SLIP','ORDER_BILL']) j`, [order, N / 2]);
  await q(`UPDATE print_jobs SET status = 'PENDING' WHERE id IN (SELECT id FROM print_jobs ORDER BY id LIMIT 50)`);
  // idempotency_keys: N live keys + 50 expired
  await q(`INSERT INTO idempotency_keys (key, actor_id, request_hash, status, expires_at)
           SELECT 'k-' || g, 'a', 'h', 'COMPLETED', now() + CASE WHEN g <= $1 THEN interval '1 day' ELSE interval '-1 hour' END FROM generate_series(1, $1 + 50) g`, [N]);
  await q(`ANALYZE checkout_sessions, payment_attempts, notification_outbox, print_jobs, idempotency_keys`);
}, 180_000);
afterAll(async () => { await env?.close(); });

interface PlanNode { 'Node Type': string; 'Relation Name'?: string; 'Index Name'?: string; 'Actual Rows'?: number; Plans?: PlanNode[] }
const flat = (n: PlanNode): PlanNode[] => [n, ...(n.Plans ?? []).flatMap(flat)];

/** EXPLAIN ANALYZE as app_runtime in a transaction that is always rolled back. */
async function explain(query: string): Promise<PlanNode[]> {
  let plan: PlanNode[] = [];
  await env.db.transaction().execute(async (trx) => {
    const r = await sql<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>`EXPLAIN (ANALYZE, FORMAT JSON) ${sql.raw(query)}`.execute(trx);
    plan = flat(r.rows[0]!['QUERY PLAN'][0]!.Plan);
    throw new Error('rollback');
  }).catch((e: unknown) => { if ((e as Error).message !== 'rollback') throw e; });
  return plan;
}

describe('AT-09: hot worker queries use their partial index, never a Seq Scan (RT-15a)', () => {
  it.each([
    ['checkout_sessions', 'idx_checkout_expiring', 25,
      `SELECT id FROM checkout_sessions WHERE status NOT IN ('LOCKED','ABANDONED') AND expires_at < now() ORDER BY expires_at LIMIT 25 FOR UPDATE SKIP LOCKED`],
    ['payment_attempts', 'idx_pay_attempts_expiring', 25,
      `SELECT id FROM payment_attempts WHERE status IN ('INITIATED','PENDING','TERMINATION_PENDING') AND expires_at < now() ORDER BY expires_at LIMIT 25 FOR UPDATE SKIP LOCKED`],
    ['notification_outbox', 'idx_outbox_pending', 25,
      `SELECT id FROM notification_outbox WHERE status IN ('PENDING','FAILED_RETRYABLE') AND next_retry_at <= now() ORDER BY next_retry_at LIMIT 25 FOR UPDATE SKIP LOCKED`],
    ['print_jobs', 'idx_print_jobs_pending', 25,
      `SELECT id FROM print_jobs WHERE status IN ('PENDING','CLAIMED') ORDER BY created_at LIMIT 25 FOR UPDATE SKIP LOCKED`],
    ['idempotency_keys', 'idx_idempotency_expires', 50,
      `DELETE FROM idempotency_keys WHERE expires_at < now()`],
  ])('%s → %s', async (table, index, due, query) => {
    const nodes = (await explain(query)).filter((n) => n['Relation Name'] === table);
    expect(nodes.filter((n) => n['Node Type'] === 'Seq Scan')).toEqual([]);
    const scan = nodes.find((n) => n['Index Name'] === index);
    expect(scan?.['Node Type']).toMatch(/^(Index Scan|Index Only Scan|Bitmap Index Scan)$/);
    // the query finds exactly the due rows (not a vacuous plan over an empty set)
    const found = scan?.['Actual Rows'] ?? -1; // rows the index scan produced (DELETE's ModifyTable reports 0)
    expect(found).toBeGreaterThan(0);
    expect(found).toBeLessThanOrEqual(due);
  });

  it('the volumes are real: each table holds ≥ 20k rows and the due sets are non-empty', async () => {
    const r = (await q(`SELECT (SELECT count(*) FROM checkout_sessions)::int AS cs, (SELECT count(*) FROM payment_attempts)::int AS pa,
      (SELECT count(*) FROM notification_outbox)::int AS nob, (SELECT count(*) FROM print_jobs)::int AS pj, (SELECT count(*) FROM idempotency_keys)::int AS ik,
      (SELECT count(*) FROM checkout_sessions WHERE status NOT IN ('LOCKED','ABANDONED') AND expires_at < now())::int AS cs_due,
      (SELECT count(*) FROM print_jobs WHERE status IN ('PENDING','CLAIMED'))::int AS pj_due`)).rows[0] as Record<string, number>;
    for (const k of ['cs', 'pa', 'nob', 'pj', 'ik']) expect(r[k], k).toBeGreaterThanOrEqual(N);
    expect(r['cs_due']).toBeGreaterThan(0);
    expect(r['pj_due']).toBe(50);
  });
});
