// sla-timers on live PG16 (Slice 2.13b; C2 §7.1 L499, C1 E1, E3, E19, E22b, RT-11, RT-16, AT-14 part 3; BD-04, BD-26,
// BD-52(b), BD-81). One tick looks at every clock; ages are made by moving rows back, never by waiting.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { SSE_PAYLOAD_SCHEMAS, ServerToAgentFrameSchema, type ServerToAgentFrame } from '@bvr/contracts';
import { ADMIN, AuthHarness, COUNTER } from './support/authHarness.js';
import { LUNCH, nextIp, placedOrder, prepaidAttempt, runCmd, type Placed } from './support/checkoutFlow.js';
import { MockCashfree } from '../src/adapters/cashfree.js';
import { storeClosedSince } from '../src/checkout/catalog.js';
import { startSlaTimers } from '../src/workers/slaTimers.js';

type Overlay = Extract<ServerToAgentFrame, { type: 'OVERLAY_SYNC' }>;
const h = new AuthHarness();
let cf: MockCashfree;
let counter = '', admin = '';
const published: Array<{ type: string; payload: Record<string, unknown> }> = [];
const of = (type: string) => published.filter((e) => e.type === type).map((e) => e.payload);
const tick = () => h.t.app.slaTick();
const one = async <R extends Record<string, unknown>>(sql: string, v: unknown[] = []) => (await h.q<R>(sql, v)).rows[0]!;
const status = async (table: string, id: string) => (await one<{ s: string }>(`SELECT status AS s FROM ${table} WHERE id = $1`, [id])).s;
const jobs = (queue: string) => h.jobs.filter((j) => j.queue === queue);
const errors = () => h.t.logs.map((l) => JSON.parse(l) as { level: number; msg: string }).filter((l) => l.level >= 50);
const at = (o: { order: string }, event: string, more: Record<string, unknown> = {}) => runCmd(h, { machine: 'order', id: o.order, event, actor: 'COUNTER', actorId: counter, ...more });
/** The order entered its present state this long ago. */
const entered = (o: { order: string }, seconds: number) => h.q(`UPDATE order_state_events SET created_at = now() - $2 * interval '1 second' WHERE aggregate = 'order' AND aggregate_id = $1
  AND to_status = (SELECT status FROM orders WHERE id = $1)`, [o.order, seconds]);
const kot = async (o: Placed) => (await one<{ id: string }>(`SELECT id::text AS id FROM print_jobs WHERE order_id = $1 AND job_type = 'KOT_SLIP'`, [o.order])).id;
const aged = (table: string, col: string, id: string, seconds: number) => h.q(`UPDATE ${table} SET ${col} = now() - $2 * interval '1 second' WHERE id = $1`, [id, seconds]);
async function device(lastSeenS: number | null): Promise<{ id: string; token: string }> {
  const id = randomUUID(), token = randomBytes(32).toString('base64url');
  await h.q(`INSERT INTO device_api_tokens (id, device_name, token_hash, last_seen_at) VALUES ($1, 'ST-13', $2, now() - $3 * interval '1 second')`, [id, createHash('sha256').update(token).digest('hex'), lastSeenS]);
  return { id, token };
}
async function codOrder(): Promise<Placed> {
  const p = await placedOrder(h);
  await h.q(`UPDATE orders SET payment_mode = 'COD' WHERE id = $1`, [p.order]);
  return p;
}
const review = (o: Placed) => h.q(`UPDATE orders SET status = 'EXCEPTION_REVIEW', exception_reasons = '{STOCK_CONFLICT}' WHERE id = $1`, [o.order]);
const store = (mode: 'FORCE_OPEN' | 'FORCE_CLOSED', agoMin: number) => h.q(`INSERT INTO store_manual_overrides (id, mode, reason, expires_at, created_by, created_at)
  VALUES ($1, $2, 'test', now() - $4 * interval '1 minute' + interval '12 hours', $3, now() - $4 * interval '1 minute')`, [randomUUID(), mode, admin, agoMin]);

beforeAll(async () => {
  await h.setup();
  counter = (await h.staffRow(COUNTER)).id;
  admin = (await h.staffRow(ADMIN)).id;
}, 120_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => {
  // a quiet restaurant: nothing a former test left can be due
  await h.q(`UPDATE orders SET status = 'COUNTER_REJECTED' WHERE status NOT IN ('DELIVERED')`);
  await h.q(`UPDATE print_jobs SET status = 'PRINTED'`);
  await h.q(`UPDATE checkout_sessions SET status = 'ABANDONED' WHERE status <> 'LOCKED'`);
  await h.q(`UPDATE payment_attempts SET status = 'FAILED' WHERE status IN ('INITIATED','PENDING','TERMINATION_PENDING')`);
  await h.q(`UPDATE refund_ledger SET status = 'MANUAL_DASHBOARD_CONFIRMED', refund_arn = 'x' WHERE status <> 'REFUND_CONFIRMED'`);
  await h.q(`UPDATE notification_outbox SET status = 'FAILED_TERMINAL'`);
  await h.q('UPDATE device_api_tokens SET is_active = false');
  await h.q(`UPDATE store_manual_overrides SET cleared_at = created_at WHERE cleared_at IS NULL`);
  await h.q(`UPDATE store_settings SET value_json = value_json || '{"mode":"PRINTER_KOT"}' WHERE key = 'kitchen_mode'`);
  h.clock = LUNCH;
  cf = new MockCashfree();
  h.adapters = { cashfree: cf };
  h.extra = { staffEvents: { publish: (type, payload) => { published.push({ type, payload: payload as Record<string, unknown> }); } } };
  await h.restart();
  published.length = 0;
  h.jobs.length = 0;
});

describe('kitchen slips and the alarm on the Counter PC (E22b, C1:L456, C2:L485, AT-14 part 3)', () => {
  it('90 s unprinted: alerted once, the PC goes RED and rings; a slip already reprinted raises nothing; a printed copy ends the alarm', async () => {
    await h.t.app.listen({ port: 0, host: '127.0.0.1' });
    const frames: Overlay[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${(h.t.app.server.address() as AddressInfo).port}/api/wss/print-agent`, { headers: { authorization: `Bearer ${(await device(0)).token}`, 'x-real-ip': h.ip() } });
    ws.on('message', (d) => { const f = ServerToAgentFrameSchema.parse(JSON.parse(String(d))); if (f.type === 'OVERLAY_SYNC') frames.push(f); });
    const last = async (want: Partial<Overlay>) => {
      for (const end = Date.now() + 5000; Date.now() < end;) {
        const f = frames.at(-1);
        if (f && Object.entries(want).every(([k, v]) => f[k as keyof Overlay] === v)) return f;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`no frame ${JSON.stringify(want)}, last ${JSON.stringify(frames.at(-1))}`);
    };
    try {
      expect(await last({ severity: 'NORMAL' })).toMatchObject({ pendingCounterCount: 0, chime: false }); // told at once, even when all is quiet
      const [late, early, copied] = [await placedOrder(h), await placedOrder(h), await placedOrder(h)];
      expect((await last({ pendingCounterCount: 3 })).chime).toBe(true); // a new order rings without waiting for a tick
      for (const o of [late, early, copied]) await at(o, 'COUNTER_ACCEPT');
      await last({ pendingCounterCount: 0, severity: 'NORMAL' });
      await aged('print_jobs', 'created_at', await kot(late), 91);
      await aged('print_jobs', 'created_at', await kot(early), 85);
      await aged('print_jobs', 'created_at', await kot(copied), 91);
      await h.q(`INSERT INTO print_jobs (id, order_id, job_type, printer_role, payload_escpos, status, printed_at) VALUES ($1, $2, 'KOT_REPRINT', 'KITCHEN_KOT', 'QUJD', 'PRINTED', now())`, [randomUUID(), copied.order]);

      await tick();
      await tick();
      expect(of('KOT_PRINT_ALERT').map((p) => SSE_PAYLOAD_SCHEMAS.KOT_PRINT_ALERT.parse(p))).toEqual([
        { order_id: late.order, display_code: expect.any(String), job_id: await kot(late), job_type: 'KOT_SLIP', printer_role: 'KITCHEN_KOT', elapsed_sec: expect.any(Number), severity: 'RED' }]);
      const marked = async (o: Placed) => (await one<{ a: boolean }>('SELECT alerted_at IS NOT NULL AS a FROM print_jobs WHERE id = $1', [await kot(o)])).a;
      expect([await marked(late), await marked(early), await marked(copied)]).toEqual([true, false, true]);
      expect(await last({ kotPrintAlertCount: 1 })).toMatchObject({ severity: 'RED', chime: true });

      const sent = frames.length;
      h.clock += 60_000; await tick(); await h.t.app.overlay.idle();
      expect(frames).toHaveLength(sent); // nothing changed
      h.clock += 61_000; await tick(); // still RED after two minutes: ring again
      await h.t.app.overlay.idle();
      for (const end = Date.now() + 3000; frames.length === sent && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
      expect(frames.slice(sent)).toMatchObject([{ kotPrintAlertCount: 1, chime: true }]);

      await h.q(`UPDATE print_jobs SET status = 'STALE_SKIPPED' WHERE id = $1`, [await kot(late)]); // the agent came back after 15 minutes (E23b)
      await tick(); await h.t.app.overlay.idle(); await new Promise((r) => setTimeout(r, 100));
      expect(frames.at(-1)).toMatchObject({ kotPrintAlertCount: 1, severity: 'RED' }); // the kitchen still has nothing
      await h.q(`INSERT INTO print_jobs (id, order_id, job_type, printer_role, payload_escpos, status, printed_at) VALUES ($1, $2, 'KOT_REPRINT', 'KITCHEN_KOT', 'QUJD', 'PRINTED', now())`, [randomUUID(), late.order]);
      await tick();
      expect(await last({ kotPrintAlertCount: 0 })).toMatchObject({ severity: 'NORMAL', chime: false });

      const waiting = await placedOrder(h);
      await aged('orders', 'created_at', waiting.order, 181);
      await tick();
      expect(await last({ severity: 'AMBER' })).toMatchObject({ pendingCounterCount: 1, chime: true }); // E1: 3 minutes
      await aged('orders', 'created_at', waiting.order, 301);
      await tick();
      expect((await last({ severity: 'RED' })).chime).toBe(true); // 5 minutes
    } finally { ws.terminate(); }
  }, 30_000);
});

describe('clocks of checkouts and orders (C1:L185, L232, L284, L286)', () => {
  it('only what is overdue moves, through the C1 command; an expired payment is left to Cashfree\'s word', async () => {
    const open = await prepaidAttempt(h), paying = await prepaidAttempt(h), idle = await prepaidAttempt(h);
    await h.q(`UPDATE payment_attempts SET status = 'FAILED' WHERE id = $1`, [idle.aid]);
    await h.q(`UPDATE checkout_sessions SET expires_at = now() - interval '2 seconds' WHERE id = ANY($1)`, [[paying.sid, idle.sid]]);
    await h.q(`UPDATE payment_attempts SET expires_at = now() - interval '1 second' WHERE id = $1`, [paying.aid]);
    const [cod, codYoung, prepaid] = [await codOrder(), await codOrder(), await placedOrder(h)];
    for (const o of [cod, prepaid]) await aged('orders', 'created_at', o.order, 602);
    await aged('orders', 'created_at', codYoung.order, 595);
    await h.q(`UPDATE store_settings SET value_json = value_json || '{"mode":"KDS"}' WHERE key = 'kitchen_mode'`);
    const [kds, kdsYoung] = [await placedOrder(h), await placedOrder(h)];
    for (const o of [kds, kdsYoung]) await at(o, 'COUNTER_ACCEPT');
    await entered(kds, 302); await entered(kdsYoung, 295);
    h.jobs.length = 0;

    await tick();
    expect([await status('checkout_sessions', open.sid), await status('checkout_sessions', paying.sid), await status('checkout_sessions', idle.sid)])
      .toEqual(['AWAITING_PAYMENT', 'AWAITING_PAYMENT', 'ABANDONED']); // BD-26(b)
    expect(await status('payment_attempts', paying.aid)).toBe('PENDING'); // Invariant 2
    expect(jobs('cf-recon')).toEqual([{ queue: 'cf-recon', data: { attemptId: paying.aid }, opts: { singletonKey: `recon:${paying.aid}:sweep` } }]);
    expect([await status('orders', cod.order), await status('orders', codYoung.order), await status('orders', prepaid.order)]).toEqual(['COUNTER_REJECTED', 'ORDER_PLACED', 'ORDER_PLACED']); // D-10
    expect([await status('orders', kds.order), await status('orders', kdsYoung.order)]).toEqual(['KOT_REJECT_REQUESTED', 'KOT_SENT']);
    expect((await one<{ a: string }>(`SELECT actor_role AS a FROM order_state_events WHERE aggregate_id = $1 ORDER BY event_seq DESC LIMIT 1`, [kds.order])).a).toBe('SCHEDULER');

    await tick();
    expect(jobs('cf-recon')).toHaveLength(1); // not every 15 s
    h.clock += 121_000; await tick();
    expect(jobs('cf-recon')).toHaveLength(2);
    expect(errors()).toEqual([]);
  });

  it('RT-16: an unreviewed order is rejected and refunded 90 minutes after closing, not after the order; the refund is then sent by itself', async () => {
    const ist = (hour: number, min: number) => Date.UTC(2026, 11, 11, hour - 5, min - 30);
    const closedFor = async (t: number) => { const s = await storeClosedSince(h.db, t); return s === null ? null : (t - s) / 60_000; };
    expect(await Promise.all([ist(13, 0), ist(15, 29), ist(16, 59), ist(17, 0)].map(closedFor))).toEqual([null, null, 89, 90]); // lunch ends at 15:30
    expect(await Promise.all([ist(24, 29), ist(24, 35)].map(closedFor))).toEqual([null, 5]); // dinner runs past midnight
    const early = randomUUID(); // kept open after lunch, then closed by hand at 16:00, long before the override would have ended
    await h.q(`INSERT INTO store_manual_overrides (id, mode, reason, expires_at, created_by, created_at, cleared_at) VALUES ($1, 'FORCE_OPEN', 'test', $2, $3, $4, $5)`,
      [early, new Date(ist(23, 0)), admin, new Date(ist(15, 20)), new Date(ist(16, 0))]);
    expect(await Promise.all([ist(15, 59), ist(16, 20)].map(closedFor))).toEqual([null, 20]);
    await h.q('DELETE FROM store_manual_overrides WHERE id = $1', [early]);

    h.clock = Date.now(); // the guard reads the database clock
    const open = randomUUID(); // whatever the time of day the suite runs at, the store takes this one order
    await h.q(`INSERT INTO store_manual_overrides (id, mode, reason, expires_at, created_by) VALUES ($1, 'FORCE_OPEN', 'test', now() + interval '10 minutes', $2)`, [open, admin]);
    const p = await placedOrder(h);
    await h.q('DELETE FROM store_manual_overrides WHERE id = $1', [open]);
    await review(p);
    await aged('orders', 'created_at', p.order, 5 * 3600);
    await store('FORCE_OPEN', 300);
    await tick();
    expect(await status('orders', p.order)).toBe('EXCEPTION_REVIEW');
    await h.q(`UPDATE store_manual_overrides SET cleared_at = now() - interval '88 minutes' WHERE cleared_at IS NULL`);
    await store('FORCE_CLOSED', 88);
    await tick();
    expect(await status('orders', p.order)).toBe('EXCEPTION_REVIEW');
    await h.q(`UPDATE store_manual_overrides SET cleared_at = now() - interval '92 minutes' WHERE mode = 'FORCE_OPEN'`);
    await h.q(`UPDATE store_manual_overrides SET created_at = now() - interval '92 minutes', expires_at = now() + interval '1 hour' WHERE mode = 'FORCE_CLOSED' AND cleared_at IS NULL`);
    await tick();
    expect(await status('orders', p.order)).toBe('COUNTER_REJECTED');
    const r = await one<{ id: string; refund_id: string; status: string }>('SELECT id::text AS id, refund_id, status FROM refund_ledger WHERE order_id = $1', [p.order]);
    expect(r.status).toBe('REFUND_DUE');
    await aged('refund_ledger', 'updated_at', r.id, 16);
    h.jobs.length = 0;
    await tick();
    expect(jobs('cf-refund')).toEqual([{ queue: 'cf-refund', data: { refundId: r.refund_id }, opts: { singletonKey: `refund:${r.refund_id}` } }]);
  });
});

describe('refunds that are stuck, and things people forget (C1:L429, L433; BD-R11; BD-76 g)', () => {
  it('a lost refund job is queued again, a refund waiting for the Counter is not; unstarted and failed ones are reminded about', async () => {
    const make = async (reason: string | null, by: string | null, ageS: number): Promise<{ order: string; rid: string; refundId: string }> => {
      const p = await placedOrder(h);
      await at(p, 'COUNTER_REJECT', { facts: { reason: 'Closing early' } });
      const r = (await h.q<{ id: string; refund_id: string }>(`UPDATE refund_ledger SET reason = COALESCE($2, reason), initiated_by = $3, updated_at = now() - $4 * interval '1 second', created_at = now() - $4 * interval '1 second'
        WHERE order_id = $1 RETURNING id::text AS id, refund_id`, [p.order, reason, by, ageS])).rows[0]!;
      return { order: p.order, rid: r.id, refundId: r.refund_id };
    };
    const auto = await make('LATE_CAPTURE', null, 20), young = await make('LATE_CAPTURE', null, 10), clicked = await make(null, counter, 20), waiting = await make(null, null, 16 * 60);
    const failed = await make(null, null, 20);
    await runCmd(h, { machine: 'refund', id: failed.rid, event: 'TRIGGER_CF_REFUND_API', actor: 'SYSTEM', facts: { cfRefundSent: true } });
    await runCmd(h, { machine: 'refund', id: failed.rid, event: 'API_ERROR', actor: 'SYSTEM', facts: { reason: 'x' } });
    h.jobs.length = 0;
    const kinds = () => of('STAFF_ALERT').map((p) => SSE_PAYLOAD_SCHEMAS.STAFF_ALERT.parse(p)).map((p) => [p.kind, p.refund_id, p.order_id]);

    await tick();
    expect(jobs('cf-refund').map((j) => j.data['refundId']).sort()).toEqual([auto.refundId, clicked.refundId].sort());
    expect(jobs('cf-refund').map((j) => j.data['refundId'])).not.toContain(young.refundId);
    expect(kinds()).toEqual([['REFUND_OVERDUE', waiting.rid, waiting.order]]);
    await h.q(`UPDATE order_state_events SET created_at = now() - interval '31 minutes' WHERE aggregate_id = $1 AND to_status = 'REFUND_FAILED'`, [failed.rid]);
    published.length = 0;
    await tick(); await tick();
    expect(kinds()).toEqual([['REFUND_FAILED', failed.rid, failed.order]]);
    published.length = 0;
    h.clock += 15 * 60_000 + 1000; await tick();
    expect(kinds()).toEqual([['REFUND_OVERDUE', waiting.rid, waiting.order]]);
    published.length = 0;
    h.clock += 15 * 60_000; await tick();
    expect(kinds().map((k) => k[0]).sort()).toEqual(['REFUND_FAILED', 'REFUND_OVERDUE']);
  });

  it('orders waiting for the Counter and a slow kitchen are called out at their C1 times, and again while it lasts', async () => {
    const [placed, odd, cooking, fresh] = [await placedOrder(h), await placedOrder(h), await placedOrder(h), await placedOrder(h)];
    await review(odd);
    await aged('orders', 'updated_at', odd.order, 181);
    await at(cooking, 'COUNTER_ACCEPT');
    await entered(placed, 301); await entered(cooking, 25 * 60 + 1); await entered(fresh, 290);
    const seen = () => of('STAFF_ALERT').map((p) => `${String(p['kind'])}:${String(p['order_id'])}`).sort();
    const all = [`KITCHEN_SLOW:${cooking.order}`, `ORDER_WAITING:${placed.order}`, `ORDER_WAITING:${odd.order}`].sort();
    await tick(); await tick();
    expect(seen()).toEqual(all);
    expect(JSON.stringify(of('STAFF_ALERT'))).not.toMatch(/\+91|Lakshmi/);
    published.length = 0;
    h.clock += 3 * 60_000 + 1000; await tick();
    expect(seen()).toEqual([`ORDER_WAITING:${odd.order}`]);
  });
});

describe('messages and the Counter PC (C2:L291, L499; E19, AT-02)', () => {
  it('a message whose job was lost is queued again after 15 s; one being sent, waiting for its retry, or finished is not', async () => {
    const p = await placedOrder(h);
    await h.q(`UPDATE notification_outbox SET status = 'FAILED_TERMINAL'`);
    const add = async (st: string, dueS: number) => {
      const id = randomUUID();
      await h.q(`INSERT INTO notification_outbox (id, dedup_key, order_id, recipient_phone, template_name, template_vars_json, status, next_retry_at) VALUES ($1, $2, $3, '+919800000001', 'order_placed_cod', '{"body":[]}', $4, now() - $5 * interval '1 second')`,
        [id, id, p.order, st, dueS]);
      return id;
    };
    const lost = await add('PENDING', 16), retry = await add('FAILED_RETRYABLE', 16);
    for (const [s, n] of [['PENDING', 10], ['PENDING', -50], ['FAILED_RETRYABLE', -5], ['SENT_ACCEPTED', 99], ['DELIVERED', 99]] as const) await add(s, n);
    h.jobs.length = 0;
    await tick();
    expect(jobs('wa-dispatch').map((j) => j.data['outboxId']).sort()).toEqual([lost, retry].sort());
    expect(jobs('wa-dispatch')).toContainEqual({ queue: 'wa-dispatch', data: { outboxId: lost }, opts: { singletonKey: `outbox:${lost}` } });
  });

  it('print agent silent for more than 45 s while open: each Admin gets one WhatsApp per quarter hour; closed, or a second agent alive, none', async () => {
    const sent = async () => (await h.q<{ to: string; body: string[] }>(`SELECT recipient_phone AS to, template_vars_json->'body' AS body FROM notification_outbox WHERE template_name = 'counter_offline_alert' ORDER BY created_at`)).rows;
    await tick();
    expect(await sent()).toEqual([]); // no agent was ever installed
    const d = await device(44);
    await tick();
    expect(await sent()).toEqual([]);
    await aged('device_api_tokens', 'last_seen_at', d.id, 50);
    const spare = await device(3);
    await tick();
    expect(await sent()).toEqual([]);
    await h.q('UPDATE device_api_tokens SET is_active = false WHERE id = $1', [spare.id]);
    h.clock = Date.UTC(2026, 11, 11, 11, 30); // 17:00 IST, between the shifts
    await tick();
    expect(await sent()).toEqual([]);
    h.clock = LUNCH;
    h.jobs.length = 0;
    await tick(); await tick();
    expect(await sent()).toEqual([{ to: ADMIN, body: [expect.stringMatching(/^5\d$/)] }]);
    expect(jobs('wa-dispatch')).toHaveLength(1);
    const row = await one<{ id: string }>(`SELECT id::text AS id FROM notification_outbox WHERE template_name = 'counter_offline_alert'`);
    expect(await h.t.app.dispatchWa(row.id)).toBe('SENT_ACCEPTED');
    await h.restart(); // a restart forgets the pause, the dedup key does not
    await tick();
    expect(await sent()).toHaveLength(1);
    h.clock += 16 * 60_000; await tick();
    expect(await sent()).toHaveLength(2);
  });
});

describe('one bad row or step never stops the rest (RT-11)', () => {
  it('a row somebody is holding is skipped without waiting; a row whose command keeps failing is set aside for a minute', async () => {
    const [held, broken, fine] = [await codOrder(), await codOrder(), await codOrder()];
    for (const o of [held, broken, fine]) await aged('orders', 'created_at', o.order, 700);
    const real = h.t.app.commandDeps.execInTx;
    const { executeCommandInTx } = await import('@bvr/fsm');
    const tried: string[] = [];
    h.t.app.commandDeps.execInTx = async (db, tx, deps, cmd) => {
      if (cmd.id === broken.order) { tried.push(cmd.id); throw new Error('boom'); }
      return executeCommandInTx(db, tx, deps, cmd);
    };
    try {
      let release = () => undefined as void;
      const gate = new Promise<void>((r) => { release = r; });
      let locked = () => undefined as void;
      const ready = new Promise<void>((r) => { locked = r; });
      const { sql } = await import('@bvr/db');
      const holder = h.db.transaction().execute(async (trx) => { await sql`SELECT 1 FROM orders WHERE id = ${held.order}::uuid FOR UPDATE`.execute(trx); locked(); await gate; });
      await ready;
      const t0 = Date.now();
      await tick();
      expect(Date.now() - t0).toBeLessThan(2000);
      expect([await status('orders', held.order), await status('orders', broken.order), await status('orders', fine.order)]).toEqual(['ORDER_PLACED', 'ORDER_PLACED', 'COUNTER_REJECTED']);
      release();
      await holder;
      await tick();
      expect(await status('orders', held.order)).toBe('COUNTER_REJECTED');
      expect(tried).toHaveLength(1);
      h.clock += 60_001; await tick();
      expect(tried).toHaveLength(2);
      expect(errors().map((e) => e.msg)).toContain('timer command failed');
    } finally { if (real) h.t.app.commandDeps.execInTx = real; else delete h.t.app.commandDeps.execInTx; }
  });

  it('each tick queues the next, a cron backs it up, and a failing step or a lost send does not end the chain', async () => {
    const log: string[] = [];
    let handler: (jobs: Array<{ data: unknown }>) => Promise<unknown> = async () => undefined;
    const boss = {
      work: async (q: string, _o: object, fn: typeof handler) => { log.push(`work ${q}`); handler = fn; return 'w'; },
      send: async (q: string, d: object, o: object) => { log.push(`send ${q} ${JSON.stringify(d)} ${JSON.stringify(o)}`); return null; },
      schedule: async (q: string, cron: string, _d: object, o: object) => { log.push(`cron ${q} ${cron} ${JSON.stringify(o)}`); },
    };
    let ticks = 0;
    await startSlaTimers(boss, async () => { ticks++; });
    expect(log).toEqual(['work sla-timers', 'cron sla-timers * * * * * {"singletonKey":"sla:sweep"}', 'send sla-timers {} {"singletonKey":"sla:sweep"}']);
    await handler([{ data: {} }]);
    expect([ticks, log.at(-1)]).toEqual([1, 'send sla-timers {} {"singletonKey":"sla:sweep","startAfter":10}']);

    // one step fails (its table is gone): the steps after it still run
    const p = await placedOrder(h);
    await entered(p, 301);
    await h.q('ALTER TABLE print_jobs RENAME TO print_jobs_away');
    try { await tick(); } finally { await h.q('ALTER TABLE print_jobs_away RENAME TO print_jobs'); }
    expect(errors().some((e) => e.msg === 'sla-timers step failed')).toBe(true);
    expect(of('STAFF_ALERT')).toHaveLength(1);
  });
});

describe('checklist #3, BD-52(b): the timers against a capture webhook, 50 times', () => {
  it('no deadlock, no lock timeout, and every rupee either pays the one order or is refunded once', async () => {
    const N = 50, WAVE = 5;
    const end: string[] = [];
    // The side that wins a wave starts later in the next (lag > 0: the timers wait; < 0: the webhooks do), by a step that
    // doubles until the winner changes and then halves. So the two meet at any machine speed and each side gets to win.
    let lag = 0, step = 10, lastWinner = 0;
    const sign = (ts: string, raw: string) => createHmac('sha256', h.config.CASHFREE_CLIENT_SECRET).update(ts + raw).digest('base64');
    const pay = (gid: string, paise: number) => {
      const raw = `{"data":{"order":{"order_id":"${gid}"},"payment":{"cf_payment_id":"${randomUUID().slice(0, 12)}","payment_status":"SUCCESS","payment_amount":${(paise / 100).toFixed(2)},"bank_reference":"412345678901","payment_group":"upi"}},"type":"PAYMENT_SUCCESS_WEBHOOK"}`;
      const ts = String(h.clock);
      return h.t.app.inject({ method: 'POST', url: '/api/webhooks/cashfree', payload: raw, headers: { 'content-type': 'application/json', 'x-real-ip': nextIp(), 'x-webhook-timestamp': ts, 'x-webhook-signature': sign(ts, raw) } });
    };
    for (let w = 0; w < N; w += WAVE) {
      const batch = await Promise.all(Array.from({ length: WAVE }, async (_, i) => ({ p: await prepaidAttempt(h), dropped: (w + i) % 2 === 0 })));
      for (const { p, dropped } of batch) {
        if (dropped) await h.q(`UPDATE payment_attempts SET status = 'USER_DROPPED' WHERE id = $1`, [p.aid]); // the session sweep may take it
        else cf.setStatus(p.gid, 'EXPIRED'); // the attempt timer may take it
      }
      await h.q(`UPDATE payment_attempts SET expires_at = now() - interval '5 seconds' WHERE id = ANY($1)`, [batch.map((b) => b.p.aid)]);
      await h.q(`UPDATE checkout_sessions SET expires_at = now() - interval '5 seconds' WHERE id = ANY($1)`, [batch.map((b) => b.p.sid)]);
      const after = async <T>(ms: number, fn: () => Promise<T>): Promise<T> => { await new Promise((r) => setTimeout(r, ms)); return fn(); };
      const hooks = Math.max(0, -lag), timers = Math.max(0, lag);
      const [webhooks] = await Promise.all([Promise.all(batch.map(({ p }, i) => after(hooks + i * 4, () => pay(p.gid, p.total)))), after(timers, tick), after(timers + 10, tick),
        ...batch.map(({ p }, i) => after(timers + i * 3, () => h.t.app.reconcileAttempt(p.aid)))]);
      for (const r of webhooks) expect(r.statusCode, r.body).toBe(200);
      for (const { p, dropped } of batch) {
        const x = await one<{ attempt: string; session: string; orders: number; refunds: number; refunded: number | null }>(`SELECT a.status AS attempt, s.status AS session,
          (SELECT count(*)::int FROM orders o WHERE o.checkout_session_id = s.id) AS orders, (SELECT count(*)::int FROM refund_ledger r WHERE r.payment_attempt_id = a.id) AS refunds,
          (SELECT sum(amount_paise)::int FROM refund_ledger r WHERE r.payment_attempt_id = a.id) AS refunded FROM payment_attempts a JOIN checkout_sessions s ON s.id = a.checkout_session_id WHERE a.id = $1`, [p.aid]);
        if (x.orders === 1) expect(x).toMatchObject({ attempt: 'CAPTURED', session: 'LOCKED', refunds: 0 });
        else expect(x).toMatchObject({ orders: 0, refunds: 1, refunded: p.total });
        end.push(`${dropped ? 'dropped' : 'expired'}:${x.orders === 1 ? 'webhook first' : 'timer first'}`);
      }
      const timerWins = end.slice(-WAVE).filter((e) => e === 'expired:timer first').length, webhookWins = end.slice(-WAVE).filter((e) => e === 'expired:webhook first').length;
      const winner = timerWins >= webhookWins ? 1 : -1;
      step = lastWinner === 0 || winner === lastWinner ? step * 2 : Math.max(5, step / 4);
      lag += winner * step;
      lastWinner = winner;
    }
    expect(errors()).toEqual([]);
    expect(end).toHaveLength(N);
    for (const won of ['webhook first', 'timer first']) expect(end.filter((e) => e === `expired:${won}`).length, `${won}: ${JSON.stringify(end)}`).toBeGreaterThan(0);
  }, 240_000);
});
