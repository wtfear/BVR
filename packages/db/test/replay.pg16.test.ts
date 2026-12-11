// Slice 1.11 — role-scoped SSE replay (C2 §6.1 L463–468 RT-01, API §6 L284–299, BD-07a, BD-50 R1–R3).
// AT-01 (C2:L838) at DB level: an uncommitted lower event_seq must never be skipped by the watermark. Fixtures
// are written as the admin; replay runs as app_runtime, as the api will.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { SSE_PAYLOAD_SCHEMAS } from '@bvr/contracts';
import { migrate } from '../src/migrate.js';
import { createKysely } from '../src/pools.js';
import { replayEvents, buildReplayQuery, ReplayInputError, REPLAY_LIMIT, type ReplayResult } from '../src/replay.js';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../src/schema.js';
import { createTestDb, adminQuery, type TestDb } from './support/pg16.js';

let tdb: TestDb;
let rt: Kysely<DB>;
const RIDER_A = randomUUID();
const RIDER_B = randomUUID();

beforeAll(async () => {
  tdb = await createTestDb();
  await migrate({ connectionString: tdb.url('app_migrator') });
  rt = createKysely<DB>('api', tdb.url('app_runtime'));
  await q(`INSERT INTO staff_users (id, name, phone_e164, role, pin_hash, is_active, is_on_duty) VALUES
    ($1, 'Rider A', '+919100000001', 'DELIVERY_BOY', 'x', true, true), ($2, 'Rider B', '+919100000002', 'DELIVERY_BOY', 'x', true, true)`, [RIDER_A, RIDER_B]);
});
afterAll(async () => { await rt?.destroy(); await tdb?.drop(); });

const q = <R extends pg.QueryResultRow>(text: string, values: unknown[] = []) => adminQuery<R>(tdb, text, values);
let n = 0;
async function order(status = 'KOT_ACCEPTED'): Promise<string> {
  const id = randomUUID();
  const sid = randomUUID();
  const cust = randomUUID();
  n++;
  await q(`INSERT INTO customers (id, phone_e164, name) VALUES ($1, $2, 'Lakshmi Devi')`, [cust, `+9198${String(n).padStart(8, '0')}`]);
  await q(`INSERT INTO checkout_sessions (id, status, menu_version, expires_at) VALUES ($1, 'LOCKED', 1, now())`, [sid]);
  await q(`INSERT INTO orders (id, display_code, area_tag, checkout_session_id, status_token, customer_id, customer_name, customer_phone_e164,
      delivery_address_json, items_snapshot_json, total_paise, payment_mode, status, subtotal_paise, taxable_value_paise, cgst_paise, sgst_paise)
    VALUES ($1, $2, 'Ramagiri', $3, $4, $5, 'Lakshmi Devi', '+919848000001', '{"house_no":"4-2-118"}', '[]', 43000, 'PREPAID', $6, 40000, 40952, 1024, 1024)`,
    [id, `NLG-261211-${String(n).padStart(3, '0')}`, sid, randomUUID() + randomUUID(), cust, status]);
  return id;
}
async function assign(orderId: string, rider: string, status = 'ASSIGNED'): Promise<string> {
  const id = randomUUID();
  await q(`INSERT INTO delivery_assignments (id, order_id, rider_id, status, otp_hash, otp_salt, otp_expires_at, otp_ciphertext) VALUES ($1, $2, $3, $4, 'h', 's', now() + interval '1 hour', 'c')`, [id, orderId, rider, status]);
  return id;
}
/** Append one event as the admin (no BD-07a lock: these tests build the interleavings by hand). Returns its seq. */
async function ev(orderId: string | null, aggregate = 'order', to = 'KOT_PREPARING', aggregateId?: string, c?: pg.Client): Promise<string> {
  const text = `INSERT INTO order_state_events (aggregate, aggregate_id, order_id, from_status, to_status, actor_role, metadata_json)
    VALUES ($1, $2, $3, 'KOT_ACCEPTED', $4, 'COUNTER', '{"event":"X","version":3}') RETURNING event_seq::text AS s`;
  const vals = [aggregate, aggregateId ?? orderId ?? randomUUID(), orderId, to];
  const r = c ? await c.query<{ s: string }>(text, vals) : await q<{ s: string }>(text, vals);
  return r.rows[0]!.s;
}
const head = async () => (await q<{ s: string }>(`SELECT COALESCE(max(event_seq), 0)::text AS s FROM order_state_events`)).rows[0]!.s;
const prev = (s: string) => (BigInt(s) - 1n).toString();
const seqs = (r: ReplayResult) => (r.kind === 'EVENTS' ? r.events.map((e) => e.event_seq) : []);
/**
 * snap_xmin is cluster-wide: an open transaction in ANY database (the other pg16 test files run in parallel)
 * holds the watermark back. "Advances" is therefore asserted as "advances once older transactions end";
 * "never passes an open transaction" stays a strict, immediate assertion.
 */
async function eventually(fn: () => Promise<ReplayResult>, ok: (r: ReplayResult) => boolean): Promise<ReplayResult> {
  const until = Date.now() + 20_000;
  for (;;) {
    const r = await fn();
    if (ok(r) || Date.now() > until) return r;
    await new Promise((res) => setTimeout(res, 100));
  }
}
const safeOf = (r: ReplayResult) => (r.kind === 'EVENTS' ? r.safeSeq : r.latestSeq);
async function client(): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: tdb.url('postgres') });
  await c.connect();
  return c;
}

describe('replay basics (C2:L466, API:L290)', () => {
  it('returns order-linked events after Last-Event-ID in order, as strict ORDER_EVENT payloads; skips events with no order', async () => {
    const o = await order();
    const start = await head();
    const s1 = await ev(o);
    await ev(null, 'checkout', 'CART');
    const s3 = await ev(o, 'order', 'KOT_PACKED');
    const r = await eventually(() => replayEvents(rt, { channel: 'counter' }, start), (x) => safeOf(x) === s3);
    expect(r.kind).toBe('EVENTS');
    if (r.kind !== 'EVENTS') return;
    expect(seqs(r)).toEqual([s1, s3]);
    expect(r.safeSeq).toBe(s3);
    for (const e of r.events) expect(SSE_PAYLOAD_SCHEMAS.ORDER_EVENT.parse(e)).toEqual(e);
    expect(r.events[0]).toMatchObject({ order_id: o, area_tag: 'Ramagiri', aggregate: 'order', from_status: 'KOT_ACCEPTED', to_status: 'KOT_PREPARING', version: 3 });
    expect(r.events[0]?.display_code).toMatch(/^NLG-261211-\d{3}$/);
    expect(JSON.stringify(r)).not.toMatch(/Lakshmi|\+9198|4-2-118/); // zero PII (API:L290)
  });

  it('R3: no Last-Event-ID → no replay; the watermark starts at the current safe head', async () => {
    await ev(await order());
    const h = await head();
    const r = await eventually(() => replayEvents(rt, { channel: 'admin' }, null), (x) => safeOf(x) === h);
    expect(r).toEqual({ kind: 'EVENTS', events: [], safeSeq: h });
  });

  it('an empty replay keeps the caller\'s watermark', async () => {
    const h = await head();
    expect(await replayEvents(rt, { channel: 'counter' }, h)).toEqual({ kind: 'EVENTS', events: [], safeSeq: h });
  });

  it(`exactly ${REPLAY_LIMIT} missed events replay; ${REPLAY_LIMIT + 1} → FULL_RESYNC with the safe head (C2:L466)`, async () => {
    const o = await order();
    const start = await head();
    await q(`INSERT INTO order_state_events (aggregate, aggregate_id, order_id, to_status, actor_role, metadata_json)
      SELECT 'order', $1, $1, 'KOT_PREPARING', 'COUNTER', '{"version":1}' FROM generate_series(1, $2)`, [o, REPLAY_LIMIT]);
    const full = await replayEvents(rt, { channel: 'counter' }, start);
    expect(seqs(full)).toHaveLength(REPLAY_LIMIT);
    await ev(o);
    const h = await head();
    expect(await eventually(() => replayEvents(rt, { channel: 'counter' }, start), (x) => safeOf(x) === h)).toEqual({ kind: 'FULL_RESYNC', latestSeq: h });
    expect(SSE_PAYLOAD_SCHEMAS.FULL_RESYNC.parse({ reason: 'GAP_EXCEEDS_200', latest_seq: h })).toBeTruthy();
  });
});

describe('limit counts only events the role can receive', () => {
  it('events with no order (checkout before capture) never push a replay into FULL_RESYNC', async () => {
    const o = await order();
    const start = await head();
    await q(`INSERT INTO order_state_events (aggregate, aggregate_id, to_status, actor_role) SELECT 'checkout', gen_random_uuid(), 'CART', 'CUSTOMER' FROM generate_series(1, 50)`);
    await q(`INSERT INTO order_state_events (aggregate, aggregate_id, order_id, to_status, actor_role) SELECT 'order', $1, $1, 'KOT_PREPARING', 'COUNTER' FROM generate_series(1, $2)`, [o, REPLAY_LIMIT]);
    const r = await replayEvents(rt, { channel: 'counter' }, start);
    expect(r.kind).toBe('EVENTS');
    expect(seqs(r)).toHaveLength(REPLAY_LIMIT);
  });
});

describe('AT-01 MVCC-safe watermark (C2:L838)', () => {
  it('an uncommitted lower seq is not skipped: the later row is sent, the watermark waits, nothing is lost or duplicated', async () => {
    const o = await order();
    const last = await head();
    const a = await client();
    const b = await client();
    try {
      await a.query('BEGIN');
      const s100 = await ev(o, 'order', 'KOT_PREPARING', undefined, a); // Txn A holds the lower seq
      await b.query('BEGIN');
      const s101 = await ev(o, 'order', 'KOT_PACKED', undefined, b);
      await b.query('COMMIT'); // Txn B commits first
      const r1 = await replayEvents(rt, { channel: 'counter' }, last);
      expect(seqs(r1)).toEqual([s101]);
      expect(r1.kind === 'EVENTS' && r1.safeSeq).toBe(last); // id: stays at 99 until 100 commits
      await a.query('COMMIT');
      const r2 = await eventually(() => replayEvents(rt, { channel: 'counter' }, r1.kind === 'EVENTS' ? r1.safeSeq : 'x'), (x) => safeOf(x) === s101);
      expect(seqs(r2)).toEqual([s100, s101]);
      expect(r2.kind === 'EVENTS' && r2.safeSeq).toBe(s101);
      // the client dedupes by event_seq: the union is exactly {100, 101}
      expect([...new Set([...seqs(r1), ...seqs(r2)])].sort()).toEqual([s100, s101].sort());
    } finally {
      await a.end();
      await b.end();
    }
  });

  it('R3 / FULL_RESYNC head is also MVCC-safe: a first connect never starts past a row newer than an open transaction', async () => {
    const o = await order();
    const before = await head();
    const old = await client();
    try {
      await old.query('BEGIN');
      await old.query('SELECT pg_current_xact_id()');
      await ev(o);
      const r = await replayEvents(rt, { channel: 'counter' }, null);
      expect(r.kind === 'EVENTS' && r.events).toEqual([]);
      expect(BigInt(safeOf(r)) <= BigInt(before)).toBe(true); // never past the row written after the open transaction
    } finally {
      await old.query('ROLLBACK');
      await old.end();
    }
  });

  it('AT-01b: any open transaction older than a committed event row holds the watermark back', async () => {
    const o = await order();
    const last = await head();
    const old = await client();
    try {
      await old.query('BEGIN');
      await old.query('SELECT pg_current_xact_id()'); // takes an xid now: snap_xmin can no longer pass it
      const s = await ev(o);
      const r = await replayEvents(rt, { channel: 'counter' }, last);
      expect(seqs(r)).toEqual([s]);
      expect(r.kind === 'EVENTS' && r.safeSeq).toBe(last);
      await old.query('ROLLBACK');
      const r2 = await eventually(() => replayEvents(rt, { channel: 'counter' }, last), (x) => safeOf(x) === s);
      expect(r2.kind === 'EVENTS' && r2.safeSeq).toBe(s);
    } finally {
      await old.end();
    }
  });
});

describe('role scoping (C2:L471, API:L290; BD-50 R1, R2)', () => {
  it('R1: a rider sees only orders they hold, only order/assignment/cod aggregates', async () => {
    const mine = await order();
    const theirs = await order();
    const last = await head();
    const aMine = await assign(mine, RIDER_A);
    await assign(theirs, RIDER_B);
    const s1 = await ev(mine);
    const s2 = await ev(mine, 'assignment', 'AWAITING_OTP', aMine);
    await ev(mine, 'payment', 'CAPTURED', randomUUID());
    await ev(mine, 'refund', 'REFUND_DUE', randomUUID());
    await ev(theirs);
    const r = await replayEvents(rt, { channel: 'delivery', riderId: RIDER_A }, last);
    expect(seqs(r)).toEqual([s1, s2]);
    expect(r.kind === 'EVENTS' && r.events[0]?.assigned_rider_id).toBe(RIDER_A);
  });

  it('R1: after reassignment the old rider gets their own REVOKED event and nothing later; the new rider gets the order and only their own assignment rows', async () => {
    const o = await order('DISPATCHED');
    const old = await assign(o, RIDER_A, 'REVOKED');
    await assign(o, RIDER_B);
    const last = await head();
    const sRevoked = await ev(o, 'assignment', 'REVOKED', old);
    const sAfter = await ev(o, 'order', 'DELIVERED');
    const bMine = (await q<{ id: string }>(`SELECT id FROM delivery_assignments WHERE order_id = $1 AND rider_id = $2`, [o, RIDER_B])).rows[0]!.id;
    const sBOwn = await ev(o, 'assignment', 'AWAITING_OTP', bMine);
    expect(seqs(await replayEvents(rt, { channel: 'delivery', riderId: RIDER_A }, last))).toEqual([sRevoked]);
    const b = await replayEvents(rt, { channel: 'delivery', riderId: RIDER_B }, last);
    expect(seqs(b)).toEqual([sAfter, sBOwn]); // not rider A's REVOKED row
    expect(b.kind === 'EVENTS' && b.events[0]?.assigned_rider_id).toBe(RIDER_B);
  });

  it('R2: the kitchen gets only order-aggregate events; counter and admin get every order-linked aggregate', async () => {
    const o = await order();
    const last = await head();
    const sOrder = await ev(o);
    const sPay = await ev(o, 'payment', 'CAPTURED', randomUUID());
    const sRef = await ev(o, 'refund', 'REFUND_DUE', randomUUID());
    expect(seqs(await replayEvents(rt, { channel: 'kot' }, last))).toEqual([sOrder]);
    expect(seqs(await replayEvents(rt, { channel: 'counter' }, last))).toEqual([sOrder, sPay, sRef]);
    expect(seqs(await replayEvents(rt, { channel: 'admin' }, last))).toEqual([sOrder, sPay, sRef]);
  });

  it('the safe watermark advances over events a role cannot see only through its own rows (C2 rule, per scope)', async () => {
    const o = await order();
    const last = await head();
    await ev(o, 'payment', 'CAPTURED', randomUUID());
    expect(await replayEvents(rt, { channel: 'kot' }, last)).toEqual({ kind: 'EVENTS', events: [], safeSeq: last });
  });
});

describe('hostile input', () => {
  it.each([['abc'], ['-1'], ['1e3'], [' 5'], ['5 '], ['0x10'], ['9223372036854775808'], ['12345678901234567890'], ['']])(
    'Last-Event-ID %j is refused as VALIDATION_ERROR', async (bad) => {
      await expect(replayEvents(rt, { channel: 'counter' }, bad)).rejects.toBeInstanceOf(ReplayInputError);
    });
  it('a malformed rider id or unknown channel is refused', async () => {
    await expect(replayEvents(rt, { channel: 'delivery', riderId: "x' OR '1'='1" }, '0')).rejects.toBeInstanceOf(ReplayInputError);
    await expect(replayEvents(rt, { channel: 'customer' } as never, '0')).rejects.toBeInstanceOf(ReplayInputError);
    await expect(replayEvents(rt, { channel: 'delivery' } as never, '0')).rejects.toBeInstanceOf(ReplayInputError);
  });
  it('the BIGINT maximum is accepted', async () => {
    expect(await replayEvents(rt, { channel: 'counter' }, '9223372036854775807')).toMatchObject({ kind: 'EVENTS', events: [] });
  });
});

type PlanNode = { 'Node Type': string; 'Relation Name'?: string; Plans?: PlanNode[] };
const nodes = (p: PlanNode): PlanNode[] => [p, ...(p.Plans ?? []).flatMap(nodes)];

describe('performance', () => {
  it('replay reads the event_seq index, not the whole table (EXPLAIN)', async () => {
    const o = await order();
    await q(`INSERT INTO order_state_events (aggregate, aggregate_id, order_id, to_status, actor_role) SELECT 'order', $1, $1, 'KOT_PREPARING', 'COUNTER' FROM generate_series(1, 20000)`, [o]);
    await q('ANALYZE order_state_events');
    const h = await head();
    for (const scope of [{ channel: 'counter' }, { channel: 'kot' }, { channel: 'delivery', riderId: RIDER_A }] as const) {
      const plan = (await sql<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>`EXPLAIN (FORMAT JSON) ${buildReplayQuery(scope, (BigInt(h) - 50n).toString())}`.execute(rt)).rows[0]!['QUERY PLAN'][0]!.Plan;
      const eventScans = nodes(plan).filter((p) => p['Relation Name'] === 'order_state_events').map((p) => p['Node Type']);
      expect(eventScans.length, scope.channel).toBeGreaterThan(0);
      expect(eventScans, scope.channel).not.toContain('Seq Scan');
    }
  });
});

describe('BIGINT exactness (BD-07a: event_seq stays a string)', () => {
  it('sequence numbers above 2^53 come back exact', async () => {
    const o = await order();
    await q(`SELECT setval(pg_get_serial_sequence('order_state_events', 'event_seq'), 9007199254740993)`);
    const s = await ev(o);
    expect(s).toBe('9007199254740994');
    const r = await replayEvents(rt, { channel: 'counter' }, prev(s));
    expect(seqs(r)).toEqual(['9007199254740994']);
  });
});
