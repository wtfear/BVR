// Slice 1.6 — migration 0006 integrity hardening (BD-35; DB_ANALYSIS §7-8; probes/flows from
// docs/plans/db-review/02_gap_probes.sql + 04_flow_tests.sql made permanent).
// Each gap probe runs twice: at 0005 it must be ACCEPTED (proving the probe really exercises a gap), and at
// 0006 it must be REJECTED by the named constraint or by a privilege error. Legitimate C1 flows must still commit.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createTestDb, adminQuery, type TestDb } from './support/pg16.js';

const V5 = '0005_bvr_import_keys_and_settings';
const V6 = '0006_bvr_integrity_hardening';
const ID = (suffix: string): string => `00000000-0000-7000-8000-${suffix.padStart(12, '0')}`;
const COUNTER = ID('1');
const RIDER = ID('2');
const NOT_RIDER = ID('9');
const CUST = ID('c1');
const SESS = ID('a1');
const ORDER = ID('b1');
const ASSIGN = ID('d1');

const FIXTURES = `
INSERT INTO staff_users(id,name,phone_e164,role,pin_hash) VALUES
 ('${COUNTER}','Counter','+919000000002','COUNTER','x'),
 ('${RIDER}','Rider','+919000000004','DELIVERY_BOY','x'),
 ('${NOT_RIDER}','NotARider','+919000000009','KOT','x');
INSERT INTO customers(id,phone_e164) VALUES ('${CUST}','+919848000002');
INSERT INTO checkout_sessions(id,status,menu_version,expires_at) VALUES ('${SESS}','LOCKED',1,now()+interval '30 min');
INSERT INTO orders(id,display_code,area_tag,checkout_session_id,status_token,customer_id,customer_name,customer_phone_e164,
  delivery_address_json,items_snapshot_json,total_paise,payment_mode,status,subtotal_paise,taxable_value_paise,cgst_paise,sgst_paise)
 VALUES ('${ORDER}','NLG-261210-001','Core','${SESS}','tok1','${CUST}','A','+919848000002','{}','[]',20000,'COD','DISPATCHED',
  19048,19048,476,476);
INSERT INTO delivery_assignments(id,order_id,rider_id,status,otp_hash,otp_salt,otp_expires_at,otp_ciphertext) VALUES
 ('${ASSIGN}','${ORDER}','${RIDER}','ASSIGNED','h','s',now()+interval '60 min','c');
INSERT INTO cod_settlements(order_id,expected_paise,status) VALUES ('${ORDER}',20000,'UNCOLLECTED');`;

interface Outcome { ok: boolean; code?: string; constraint?: string }

async function freshDb(target: string): Promise<TestDb> {
  const db = await createTestDb();
  try {
    await migrate({ connectionString: db.url('app_migrator'), target });
    await adminQuery(db, FIXTURES);
  } catch (err) {
    await db.drop(); // setup failed before the caller holds a handle: never leak the database
    throw err;
  }
  return db;
}

/** Run SQL as app_runtime inside a transaction that is always rolled back. */
async function probe(db: TestDb, sql: string): Promise<Outcome> {
  const c = new pg.Client({ connectionString: db.url('app_runtime') });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query(sql);
    return { ok: true };
  } catch (e) {
    const err = e as { code?: string; constraint?: string };
    return { ok: false, ...(err.code ? { code: err.code } : {}), ...(err.constraint ? { constraint: err.constraint } : {}) };
  } finally {
    await c.query('ROLLBACK').catch(() => undefined);
    await c.end();
  }
}

// [id, description, sql, expected rejection at 0006]
type Gap = readonly [string, string, string, Outcome];
const GAPS: readonly Gap[] = [
  ['P1', 'two INITIATED prepaid attempts with NULL checkout_session_id escape uq_one_inflight',
    `INSERT INTO payment_attempts(id,purpose,gateway_order_id,amount_paise,status,expires_at) VALUES
      ('${ID('e1')}','CHECKOUT_PREPAID','CS-x-ATT1',100,'INITIATED',now()),
      ('${ID('e2')}','CHECKOUT_PREPAID','CS-x-ATT2',100,'INITIATED',now())`,
    { ok: false, code: '23514', constraint: 'chk_pa_purpose_parent' }],
  ['P2', 'second live cash liability for the same order',
    `INSERT INTO cash_handover_ledger(id,rider_id,order_id,assignment_id,amount_paise,status) VALUES
      ('${ID('f1')}','${RIDER}','${ORDER}','${ASSIGN}',20000,'PENDING_HANDOVER'),
      ('${ID('f2')}','${RIDER}','${ORDER}','${ASSIGN}',20000,'PENDING_HANDOVER')`,
    { ok: false, code: '23505', constraint: 'uq_one_live_cash_per_order' }],
  ['P3', 'ACKNOWLEDGED cash row with no acknowledged_by, wrong rider',
    `INSERT INTO cash_handover_ledger(id,rider_id,order_id,assignment_id,amount_paise,status) VALUES
      ('${ID('f3')}','${NOT_RIDER}','${ORDER}','${ASSIGN}',1,'ACKNOWLEDGED')`,
    { ok: false, code: '23514', constraint: 'chk_cash_ack_evidence' }],
  ['P4', 'tax reconciliation bypassed with subtotal_paise = 0',
    `UPDATE orders SET subtotal_paise=0, taxable_value_paise=1, cgst_paise=0, sgst_paise=0 WHERE id='${ORDER}'`,
    { ok: false, code: '23514', constraint: 'chk_orders_breakdown_present' }],
  ['P5', 'DELIVERED without delivered_at',
    `UPDATE orders SET status='DELIVERED' WHERE id='${ORDER}'`,
    { ok: false, code: '23514', constraint: 'chk_orders_delivered_at' }],
  ['P6', 'otp_attempts 99 / otp_resend_count 50',
    'UPDATE delivery_assignments SET otp_attempts=99, otp_resend_count=50',
    { ok: false, code: '23514', constraint: 'chk_da_otp_bounds' }],
  ['P7', 'a 30-day manual override',
    `INSERT INTO store_manual_overrides(id,mode,reason,expires_at,created_by) VALUES
      (gen_random_uuid(),'FORCE_OPEN','x',now()+interval '30 days','${COUNTER}')`,
    { ok: false, code: '23514', constraint: 'chk_override_window' }],
  ['P8', 'refund closed as MANUAL_DASHBOARD_CONFIRMED with no evidence',
    `INSERT INTO payment_attempts(id,purpose,order_id,gateway_order_id,amount_paise,status,expires_at)
       VALUES ('${ID('e9')}','DOORSTEP_COD_UPI','${ORDER}','NLG-x-COD1',20000,'CAPTURED',now());
     INSERT INTO refund_ledger(id,payment_attempt_id,refund_id,amount_paise,reason,status)
       VALUES (gen_random_uuid(),'${ID('e9')}','rf_1',20000,'x','MANUAL_DASHBOARD_CONFIRMED')`,
    { ok: false, code: '23514', constraint: 'chk_refund_manual_evidence' }],
  ['P9', 'app_runtime deletes money rows (cod_settlements)',
    'DELETE FROM cod_settlements', { ok: false, code: '42501' }],
  ['P9b', 'app_runtime deletes delivery_assignments',
    'DELETE FROM delivery_assignments', { ok: false, code: '42501' }],
];

// Negative cases that only exist after 0006 (DB_ANALYSIS N1-N6) and protections that held already (P10-P13).
const ALWAYS_REJECTED: readonly Gap[] = [
  ['P10', 'UPDATE order_state_events', "UPDATE order_state_events SET reason='tamper'", { ok: false, code: '42501' }],
  ['P10b', 'DELETE order_state_events', 'DELETE FROM order_state_events', { ok: false, code: '42501' }],
  ['P11', 'CREATE TABLE in public', 'CREATE TABLE public.evil(x int)', { ok: false, code: '42501' }],
  ['P12', 'second order for one checkout session (Invariant 3)',
    `INSERT INTO orders(id,display_code,area_tag,checkout_session_id,status_token,customer_id,customer_name,customer_phone_e164,
       delivery_address_json,items_snapshot_json,total_paise,payment_mode,status,subtotal_paise,taxable_value_paise,cgst_paise,sgst_paise)
     VALUES (gen_random_uuid(),'NLG-261210-002','Core','${SESS}','tok2','${CUST}','A','+9','{}','[]',100,'COD','ORDER_PLACED',95,95,2,3)`,
    { ok: false, code: '23505' }],
  ['P13', 'second active assignment for one order',
    `INSERT INTO delivery_assignments(id,order_id,rider_id,status,otp_hash,otp_salt,otp_expires_at,otp_ciphertext)
     VALUES (gen_random_uuid(),'${ORDER}','${RIDER}','ASSIGNED','h','s',now(),'c')`, { ok: false, code: '23505' }],
];
const NEW_REJECTIONS: readonly Gap[] = [
  ['N1', 'cash row whose rider differs from the assignment rider',
    `INSERT INTO cash_handover_ledger(id,rider_id,order_id,assignment_id,amount_paise,status)
     VALUES (gen_random_uuid(),'${NOT_RIDER}','${ORDER}','${ASSIGN}',20000,'PENDING_HANDOVER')`,
    { ok: false, code: '23503', constraint: 'fk_cash_assignment_coherent' }],
  ['N2', 'DELIVERY_FAILED without fault class', `UPDATE orders SET status='DELIVERY_FAILED' WHERE id='${ORDER}'`,
    { ok: false, code: '23514', constraint: 'chk_orders_failed_fault' }],
  ['N3', 'two uncleared manual overrides',
    `INSERT INTO store_manual_overrides(id,mode,reason,expires_at,created_by) VALUES
      (gen_random_uuid(),'FORCE_OPEN','a',now()+interval '1 hour','${COUNTER}'),
      (gen_random_uuid(),'FORCE_CLOSED','b',now()+interval '1 hour','${COUNTER}')`,
    { ok: false, code: '23505', constraint: 'uq_one_uncleared_manual_override' }],
  ['N4', 'PRINTER_KOT cancel without verbal kitchen-stop confirmation (BD-07c)',
    `UPDATE orders SET status='CANCELLED_BY_COUNTER' WHERE id='${ORDER}'`,
    { ok: false, code: '23514', constraint: 'chk_orders_printer_kot_verbal_cancel' }],
  ['N5a', 'DELETE refund_ledger', 'DELETE FROM refund_ledger', { ok: false, code: '42501' }],
  ['N5b', 'DELETE orders', 'DELETE FROM orders', { ok: false, code: '42501' }],
  ['N5c', 'DELETE customers', 'DELETE FROM customers', { ok: false, code: '42501' }],
  ['N6', 'UPDATE rider_shift_settlements (immutable tally)', "UPDATE rider_shift_settlements SET discrepancy_note='x'",
    { ok: false, code: '42501' }],
  ['N7', 'UPDATE webhook_events (immutable)', "UPDATE webhook_events SET event_type = event_type", { ok: false, code: '42501' }],
];

describe('at 0005 the gaps are real (probes accepted)', () => {
  let db: TestDb;
  beforeAll(async () => { db = await freshDb(V5); });
  afterAll(async () => { await db.drop(); });
  it.each(GAPS)('%s %s → accepted before 0006', async (_id, _d, sql) => {
    expect(await probe(db, sql)).toEqual({ ok: true });
  });
  it.each(ALWAYS_REJECTED)('%s %s → already rejected', async (_id, _d, sql, expected) => {
    expect(await probe(db, sql)).toMatchObject(expected);
  });
});

describe('at 0006 every gap is closed', () => {
  let db: TestDb;
  beforeAll(async () => { db = await freshDb(V6); });
  afterAll(async () => { await db.drop(); });

  it.each([...GAPS, ...ALWAYS_REJECTED, ...NEW_REJECTIONS])('%s %s → rejected', async (_id, _d, sql, expected) => {
    expect(await probe(db, sql)).toMatchObject(expected);
  });

  it('legitimate C1 flows F1-F6 still commit as app_runtime', async () => {
    const flows = readFileSync(new URL('../../../docs/plans/db-review/04_flow_tests.sql', import.meta.url), 'utf8');
    const start = flows.indexOf('BEGIN; -- F1');
    const end = flows.lastIndexOf('RESET ROLE;');
    expect(start).toBeGreaterThan(0);
    const positive = flows.slice(start, end);
    expect(positive.match(/COMMIT;/g)).toHaveLength(4); // four transaction blocks: F1-F3, F4, F5, F6
    const c = new pg.Client({ connectionString: db.url('app_runtime') });
    await c.connect();
    try {
      const results = await c.query(positive);
      const oks = (Array.isArray(results) ? results : [results]).flatMap((r) => r.rows.map((x) => Object.values(x)[0]));
      expect(oks).toEqual([
        'F1-F3 OK (cash ledger, dispute coexistence, OTP/resend/complete, deliver+rate)',
        'F4 OK (prepaid retry, capture, PRINTER_KOT cancel w/ verbal, refund DUE->INITIATED->CONFIRMED)',
        'F5 OK (override replace + 12h window)',
        'F6 OK (retention deletes, DPDP anonymize)',
      ]);
    } finally {
      await c.end();
    }
  });
});

describe('0006 catalog delta (exact)', () => {
  it('adds 15 CHECKs, 1 composite FK, 1 UNIQUE, 7 explicit indexes; removes nothing', async () => {
    const db = await createTestDb();
    try {
      const snap = async (): Promise<{ con: string[]; idx: string[] }> => ({
        con: (await adminQuery<{ c: string }>(db, `SELECT contype::text || ' ' || conname AS c FROM pg_constraint k
              JOIN pg_namespace n ON n.oid = k.connamespace WHERE n.nspname = 'public' ORDER BY 1`)).rows.map((r) => r.c),
        idx: (await adminQuery<{ i: string }>(db, "SELECT indexname AS i FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1")).rows.map((r) => r.i),
      });
      await migrate({ connectionString: db.url('app_migrator'), target: V5 });
      const before = await snap();
      expect((await migrate({ connectionString: db.url('app_migrator'), target: V6 })).applied).toEqual([V6]);
      const after = await snap();
      const add = (a: string[], b: string[]): string[] => a.filter((x) => !b.includes(x));
      expect(add(after.con, before.con)).toEqual([
        'c chk_cash_ack_evidence', 'c chk_cod_otp_attempts', 'c chk_da_completed_verified', 'c chk_da_otp_bounds',
        'c chk_da_override_reason', 'c chk_orders_breakdown_present', 'c chk_orders_delivered_at',
        'c chk_orders_failed_fault', 'c chk_orders_printer_kot_verbal_cancel', 'c chk_orders_rating_after_delivery',
        'c chk_override_window', 'c chk_pa_purpose_parent', 'c chk_refund_confirmed_at', 'c chk_refund_initiated_at',
        'c chk_refund_manual_evidence', 'f fk_cash_assignment_coherent', 'u uq_assignment_order_rider',
      ]);
      expect(add(after.idx, before.idx)).toEqual([
        'idx_cash_handover_order', 'idx_order_view_sessions_checkout', 'idx_orders_customer', 'idx_outbox_order',
        'idx_refund_order', 'uq_assignment_order_rider', 'uq_one_live_cash_per_order', 'uq_one_uncleared_manual_override',
      ]);
      expect(add(before.con, after.con)).toEqual([]);
      expect(add(before.idx, after.idx)).toEqual([]);
    } finally {
      await db.drop();
    }
  });
});

describe('0006 least privilege (BD-35, NFR §5.2 retention)', () => {
  const RETENTION = ['cod_verification_otps', 'customer_sessions', 'idempotency_keys', 'order_view_sessions', 'staff_refresh_tokens', 'webhook_events'];
  let db: TestDb;
  beforeAll(async () => {
    db = await createTestDb();
    await migrate({ connectionString: db.url('app_migrator'), target: V6 });
  });
  afterAll(async () => { await db.drop(); });

  const runtimeCan = async (priv: string): Promise<string[]> =>
    (await adminQuery<{ t: string }>(db, `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND has_table_privilege('app_runtime', c.oid, '${priv}') ORDER BY 1`)).rows.map((r) => r.t);

  it('app_runtime may DELETE only the 6 retention tables', async () => {
    expect(await runtimeCan('DELETE')).toEqual(RETENTION);
  });
  it('app_runtime may not UPDATE order_state_events, rider_shift_settlements or webhook_events; SELECT/INSERT stay on all 30', async () => {
    const upd = await runtimeCan('UPDATE');
    expect(upd).toHaveLength(27);
    for (const t of ['order_state_events', 'rider_shift_settlements', 'webhook_events']) expect(upd).not.toContain(t);
    expect(await runtimeCan('SELECT')).toHaveLength(30);
    expect(await runtimeCan('INSERT')).toHaveLength(30);
  });

  it('a future table created by app_migrator gives app_runtime no DELETE', async () => {
    const c = new pg.Client({ connectionString: db.url('app_migrator') });
    await c.connect();
    try {
      await c.query('CREATE TABLE public.future_probe (x int)');
    } finally {
      await c.end();
    }
    const r = await adminQuery<{ d: boolean; s: boolean }>(db,
      "SELECT has_table_privilege('app_runtime','public.future_probe','DELETE') AS d, has_table_privilege('app_runtime','public.future_probe','SELECT') AS s");
    expect(r.rows[0]).toEqual({ d: false, s: true });
    await adminQuery(db, 'DROP TABLE public.future_probe');
  });

  it('re-running infra/dev/init-db.sql after 0006 does not give DELETE back on future tables', async () => {
    await adminQuery(db, readFileSync(new URL('../../../infra/dev/init-db.sql', import.meta.url), 'utf8'));
    const c = new pg.Client({ connectionString: db.url('app_migrator') });
    await c.connect();
    try {
      await c.query('CREATE TABLE public.future_probe2 (x int)');
    } finally {
      await c.end();
    }
    const r = await adminQuery<{ d: boolean }>(db, "SELECT has_table_privilege('app_runtime','public.future_probe2','DELETE') AS d");
    expect(r.rows[0]?.d).toBe(false);
    await adminQuery(db, 'DROP TABLE public.future_probe2');
  });
});
