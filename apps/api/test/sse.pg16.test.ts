// #83 GET /api/sse/stream over a real listener (Slice 2.12, BD-79): C2 §6.1-§6.2 L463-L474, API §6 L284-L300,
// API:L229, BD-50 (role scoping), BD-64(1) (revoked sessions), AT-01 end to end.
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { request, type ClientRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SSE_PAYLOAD_SCHEMAS } from '@bvr/contracts';
import { adminClient } from '../../../packages/db/test/support/pg16.js';
import { ADMIN, AuthHarness, COUNTER, KOT, RIDER, RIDER2, type Session } from './support/authHarness.js';
import { LUNCH, dispatch, placedOrder, runCmd, type Placed } from './support/checkoutFlow.js';

interface Frame { id?: string; event?: string; data?: Record<string, unknown> & { event_seq?: string; aggregate?: string; to_status?: string }; comment?: string }
type Who = 'counter' | 'kot' | 'admin' | 'rider' | 'rider2';
const CHANNEL: Record<Who, string> = { counter: 'counter', kot: 'kot', admin: 'admin', rider: 'delivery', rider2: 'delivery' };

const h = new AuthHarness();
const at = {} as Record<Who, string>;
const ids = {} as Record<Who, string>;
let port = 0;
let order: Placed;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 8000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) { const v = await fn(); if (v) return v as NonNullable<T>; }
  throw new Error(`timed out: ${what}`);
}

class Stream {
  raw = '';
  closed = false;
  constructor(readonly req: ClientRequest, readonly res: IncomingMessage) {
    res.setEncoding('utf8').on('data', (d: string) => { this.raw += d; });
    res.on('close', () => { this.closed = true; }).on('error', () => undefined);
  }
  get frames(): Frame[] {
    return this.raw.split('\n\n').slice(0, -1).map((block) => {
      const f: Frame = {};
      for (const line of block.split('\n')) {
        if (line.startsWith(': ')) f.comment = line.slice(2);
        else if (line.startsWith('id: ')) f.id = line.slice(4);
        else if (line.startsWith('event: ')) f.event = line.slice(7);
        else if (line.startsWith('data: ')) f.data = JSON.parse(line.slice(6)) as NonNullable<Frame['data']>;
      }
      return f;
    });
  }
  of(type: string) { return this.frames.filter((f) => f.event === type); }
  seqs() { return this.of('ORDER_EVENT').map((f) => f.data!.event_seq!); }
  /** What a browser would send as Last-Event-ID after losing this stream now. */
  lastId() { return this.frames.findLast((f) => f.id !== undefined)!.id!; }
  has(seq: string) { return until(`event ${seq}`, () => this.seqs().includes(seq)); }
}
const streams: Stream[] = [];
const pending: ClientRequest[] = [];

function connect(path: string, headers: Record<string, string>): Promise<Stream | { status: number; code?: string; headers: IncomingMessage['headers'] }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { 'x-real-ip': h.ip(), ...headers }, agent: false }, (res) => {
      if (res.statusCode === 200) { const s = new Stream(req, res); streams.push(s); resolve(s); return; }
      let b = '';
      res.on('data', (d) => { b += String(d); }).on('end', () => resolve({ status: res.statusCode!, code: (JSON.parse(b) as { error: { code: string } }).error.code, headers: res.headers }));
    });
    pending.push(req);
    req.on('error', reject).end();
  });
}
const cookieOf = (token: string) => ({ cookie: `ngr_staff_at=${token}` });
async function open(who: Who, lastId?: string, channel = CHANNEL[who]): Promise<Stream> {
  const s = await connect(`/api/sse/stream?channel=${channel}`, { ...cookieOf(at[who]), ...(lastId === undefined ? {} : { 'last-event-id': lastId }) });
  if (!(s instanceof Stream)) throw new Error(`refused: ${JSON.stringify(s)}`);
  return s;
}
const sse = () => h.t.app.sseHub;
/** What the gateway does after COMMIT. The hub reads the rows itself; the list is only the signal. */
const committed = () => h.t.app.commandDeps.ports.rt.emitEvents([]);

async function boot(timings?: { heartbeatMs?: number; recheckMs?: number }): Promise<void> {
  h.extra = timings ? { sse: timings } : {};
  await h.restart();
  await h.t.app.listen({ port: 0, host: '127.0.0.1' });
  port = (h.t.app.server.address() as AddressInfo).port;
}
async function signIn(): Promise<void> {
  at.counter = (await h.deviceSession(COUNTER)).at;
  at.kot = (await h.deviceSession(KOT)).at;
  at.admin = (await h.adminSession()).at;
  at.rider = (await h.session(RIDER)).at;
  at.rider2 = (await h.session(RIDER2)).at;
}
type Client = Awaited<ReturnType<typeof adminClient>>;
const client = () => adminClient(h.tdb);
/** One event row written by hand, without the BD-07a lock, so a test can build the interleaving it needs. */
async function ev(c?: Client, to = 'KOT_PREPARING', id = order.order, aggregate = 'order'): Promise<string> {
  const text = `INSERT INTO order_state_events (aggregate, aggregate_id, order_id, from_status, to_status, actor_role, metadata_json)
    VALUES ($3, $1, $1, 'KOT_ACCEPTED', $2, 'COUNTER', '{"version":3}') RETURNING event_seq::text AS s`;
  return (c ? await c.query<{ s: string }>(text, [id, to, aggregate]) : await h.q<{ s: string }>(text, [id, to, aggregate])).rows[0]!.s;
}

beforeAll(async () => {
  await h.setup();
  h.clock = LUNCH;
  await boot();
  for (const [w, phone] of [['counter', COUNTER], ['kot', KOT], ['admin', ADMIN], ['rider', RIDER], ['rider2', RIDER2]] as const) ids[w] = (await h.staffRow(phone)).id;
  await h.q(`UPDATE staff_users SET pin_changed_at = now(), is_on_duty = (role = 'DELIVERY_BOY')`);
  await signIn();
  order = await placedOrder(h);
}, 120_000);
// The watermark waits for every open write transaction on the server, also those of suites running beside this one.
beforeEach(() => until('earlier events are below the watermark', async () =>
  (await h.q<{ n: number }>('SELECT count(*)::int AS n FROM order_state_events WHERE txid >= pg_snapshot_xmin(pg_current_snapshot())')).rows[0]!.n === 0, 20_000));
afterEach(async () => {
  for (const r of pending.splice(0)) r.destroy();
  streams.length = 0;
  await until('all streams gone', () => sse().size() === 0);
});
afterAll(async () => { await h.teardown(); });

describe('who may open which channel (API:L229, UX §2 portal guards)', () => {
  it('each role opens only its own portal channels; a bad channel or Last-Event-ID is refused before any stream', async () => {
    const ok: Record<Who, string[]> = { counter: ['counter'], kot: ['kot'], admin: ['counter', 'kot', 'admin'], rider: ['delivery'], rider2: ['delivery'] };
    for (const who of ['counter', 'kot', 'admin', 'rider'] as const) {
      for (const ch of ['counter', 'kot', 'delivery', 'admin']) {
        const s = await connect(`/api/sse/stream?channel=${ch}`, cookieOf(at[who]));
        if (ok[who].includes(ch)) expect(s, `${who} ${ch}`).toBeInstanceOf(Stream);
        else expect(s, `${who} ${ch}`).toMatchObject({ status: 403, code: 'FORBIDDEN_ROLE' });
      }
    }
    const s = streams[0]!;
    expect(s.res.headers).toMatchObject({ 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' });
    expect(s.res.headers['x-request-id']).toBeTruthy();
    await until('opening frame', () => s.frames[0]);
    expect(s.raw).toMatch(/^id: \d+\nretry: 1500\n\n/); // a screen that drops before its first event still has an id to resume from

    expect(await connect('/api/sse/stream?channel=counter', {})).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
    for (const bad of ['', '?channel=orders', '?channel=counter&channel=admin', '?channel=counter&rider_id=x']) {
      expect(await connect(`/api/sse/stream${bad}`, cookieOf(at.admin)), bad).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    }
    for (const id of ['abc', '-1', '1.5', '9'.repeat(19), '1 OR 1=1']) {
      expect(await connect('/api/sse/stream?channel=admin', { ...cookieOf(at.admin), 'last-event-id': id }), id).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    }
  });
});

describe('live events, scoped by role (C2:L471, API:L290-L299, BD-50 R1/R2)', () => {
  it('a real order flow reaches each screen with only what its role may see, and nothing personal', async () => {
    const all = { counter: await open('counter'), kot: await open('kot'), admin: await open('admin'), rider: await open('rider'), rider2: await open('rider2') };
    const p = await placedOrder(h);
    const a1 = await dispatch(h, p.order, RIDER, COUNTER);
    await runCmd(h, { machine: 'assignment', id: a1, event: 'COUNTER_REASSIGN_RIDER', actor: 'COUNTER', actorId: ids.counter, data: { riderId: ids.rider2 }, facts: { custodyConfirmed: true } });
    await ev(undefined, 'REFUND_DUE', p.order, 'refund'); // money: no rider, no kitchen
    const later = await ev(undefined, 'DISPATCHED', p.order); // the order moves on with its new rider
    committed();

    const rows = (await h.q<{ s: string; aggregate: string; aggregate_id: string; to_status: string }>(
      `SELECT event_seq::text AS s, aggregate, aggregate_id, to_status FROM order_state_events WHERE order_id = $1 ORDER BY event_seq`, [p.order])).rows;
    const last = rows.at(-1)!.s;
    expect(last).toBe(later);
    await Promise.all([all.counter, all.admin, all.kot, all.rider2].map((s) => s.has(last)));

    const every = rows.map((r) => r.s);
    expect(all.counter.seqs()).toEqual(every);
    expect(all.admin.seqs()).toEqual(every);
    expect(all.kot.seqs()).toEqual(rows.filter((r) => r.aggregate === 'order').map((r) => r.s));
    // Each rider gets their own assignment rows; the first one sees the REVOKED and nothing of the order after it.
    const asg = (s: Stream) => s.of('ORDER_EVENT').filter((f) => f.data!.aggregate === 'assignment').map((f) => f.data!.event_seq);
    expect(asg(all.rider)).toEqual(rows.filter((r) => r.aggregate_id === a1).map((r) => r.s));
    expect(all.rider.of('ORDER_EVENT').at(-1)!.data).toMatchObject({ aggregate: 'assignment', to_status: 'REVOKED' });
    expect(asg(all.rider2)).toEqual(rows.filter((r) => r.aggregate === 'assignment' && r.aggregate_id !== a1).map((r) => r.s));
    for (const s of [all.rider, all.rider2]) expect(s.of('ORDER_EVENT').every((f) => ['order', 'assignment', 'cod'].includes(f.data!.aggregate!))).toBe(true);

    for (const [who, s] of Object.entries(all)) {
      for (const f of s.of('ORDER_EVENT')) SSE_PAYLOAD_SCHEMAS.ORDER_EVENT.parse(f.data);
      const sent = s.frames.filter((f) => f.id !== undefined).map((f) => BigInt(f.id!));
      expect(sent.every((x, i) => i === 0 || x >= sent[i - 1]!), `${who} ids never go back`).toBe(true);
      expect(s.raw, who).not.toMatch(new RegExp(`${p.phone.slice(3)}|Lakshmi|Prakasham|SBI Main|512398765432|${p.token}`));
    }
  });

  it('staff events go only to their channels, and a rider sees only their own duty change', async () => {
    const all = { counter: await open('counter'), kot: await open('kot'), admin: await open('admin'), rider: await open('rider'), rider2: await open('rider2') };
    const duty = await h.t.app.inject({ method: 'PATCH', url: `/api/riders/${ids.rider}/duty`, headers: { origin: 'http://localhost:5173', 'content-type': 'application/json', 'x-real-ip': h.ip() },
      cookies: { ngr_staff_at: at.counter }, payload: { is_on_duty: false } });
    expect(duty.statusCode, duty.body).toBe(200);
    sse().publish('MENU_UPDATED', { menu_version: 2, changed_entity: 'ITEM', entity_id: randomUUID(), is_available: false });
    sse().publish('PRINTER_HEALTH', { device_name: 'ST-13', printers: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'PAPER_OUT' }, audio_muted: true, last_seen_at: new Date().toISOString() });
    // a producer that adds a field outside API §6 is dropped, not forwarded
    sse().publish('STORE_STATUS_UPDATED', { state: 'CLOSED', checkout_allowed: false, customer_phone: '+919848000001' } as never);
    sse().publish('STORE_STATUS_UPDATED', { state: 'OPEN', checkout_allowed: true });
    await Promise.all(Object.values(all).map((s) => until('the last one', () => s.of('STORE_STATUS_UPDATED')[0])));
    const got = Object.fromEntries(Object.entries(all).map(([w, s]) => [w, s.frames.slice(1).map((f) => f.event)]));
    expect(got).toEqual({
      counter: ['RIDER_DUTY_UPDATED', 'MENU_UPDATED', 'PRINTER_HEALTH', 'STORE_STATUS_UPDATED'], admin: ['RIDER_DUTY_UPDATED', 'MENU_UPDATED', 'PRINTER_HEALTH', 'STORE_STATUS_UPDATED'],
      kot: ['MENU_UPDATED', 'STORE_STATUS_UPDATED'], rider: ['RIDER_DUTY_UPDATED', 'STORE_STATUS_UPDATED'], rider2: ['STORE_STATUS_UPDATED'],
    });
    expect(all.counter.frames.slice(1).every((f) => f.id === undefined)).toBe(true); // only order events move the resume point
    expect(h.t.logs.join('')).not.toContain('+919848000001');
    await h.q('UPDATE staff_users SET is_on_duty = true WHERE id = $1', [ids.rider]);
  });
});

describe('nothing lost, nothing doubled (C2 §6.1 L463-L468, RT-01)', () => {
  it('AT-01: B commits while the lower A is open; both arrive, the id waits for A, and a reconnect with that id loses nothing', async () => {
    const live = await open('counter');
    const before = live.lastId();
    const a = await client();
    try {
      await a.query('BEGIN');
      const seqA = await ev(a, 'KOT_READY');
      const seqB = await ev();
      committed();
      await live.has(seqB);
      const seqC = await ev();
      committed();
      await live.has(seqC);
      expect(BigInt(live.lastId()) < BigInt(seqA)).toBe(true);
      const held = live.lastId();
      const back = await open('counter', held); // connects while A is still open
      await back.has(seqC);
      expect(BigInt(back.lastId()) < BigInt(seqA)).toBe(true);
      await a.query('COMMIT');
      committed();
      await Promise.all([live.has(seqA), back.has(seqA)]);
      expect(live.seqs()).toEqual([seqB, seqC, seqA]);
      expect(back.seqs()).toEqual([seqB, seqC, seqA]);
      const again = await open('counter', held);
      await again.has(seqC);
      expect(again.seqs()).toEqual([seqA, seqB, seqC]);
      expect(BigInt(before) <= BigInt(held)).toBe(true);
    } finally { await a.end(); }
  });

  // Events table locked: the replay finds the events first and their commit signal comes after it. Sessions locked: only
  // the opening screen waits, so the live read has already queued the events when the replay finds them again.
  it.each(['order_state_events', 'staff_refresh_tokens'])('events committed while a screen is still opening (held on %s) arrive exactly once', async (table) => {
    const live = await open('counter');
    const s0 = await ev();
    committed();
    await live.has(s0);
    const from = live.lastId();
    const lock = await client();
    try {
      await lock.query('BEGIN');
      await lock.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
      const opening = open('counter', from);
      await until('both subscribed', () => sse().size() === 2);
      const by = table === 'order_state_events' ? lock : undefined;
      const s1 = await ev(by), s2 = await ev(by);
      if (!by) { committed(); await live.has(s2); }
      await lock.query('COMMIT');
      const back = await opening;
      await back.has(s2);
      committed();
      const s3 = await ev();
      committed();
      await Promise.all([back.has(s3), live.has(s3)]);
      expect(back.seqs().filter((s) => BigInt(s) > BigInt(s0))).toEqual([s1, s2, s3]);
      expect(live.seqs()).toEqual([s0, s1, s2, s3]);
    } finally { await lock.end(); }
  });

  it('a first screen is not sent old events as live ones, also while another transaction holds the watermark back', async () => {
    const other = await client();
    try {
      await other.query('BEGIN');
      await other.query('SELECT pg_current_xact_id()'); // any write anywhere: the watermark cannot pass it
      const old = await ev();
      const s = await open('counter'), id = s.lastId();
      const fresh = await ev();
      committed();
      await s.has(fresh);
      expect(s.seqs()).toEqual([fresh]);
      expect(BigInt(s.lastId()) < BigInt(old)).toBe(true); // a reconnect reads both again: repeated, never lost
      await other.query('COMMIT');
      const back = await open('counter', id);
      await back.has(fresh);
      expect(back.seqs()).toEqual([old, fresh]);
    } finally { await other.end(); }
  });

  it('200 missed events replay (over 64 KB in one go, the screen stays connected); 201 → FULL_RESYNC with a resume id, then live', async () => {
    const s = await open('admin');
    const from = s.lastId();
    await h.q(`INSERT INTO order_state_events (aggregate, aggregate_id, order_id, from_status, to_status, actor_role, metadata_json)
               SELECT 'order', $1, $1, 'KOT_ACCEPTED', 'KOT_PREPARING', 'COUNTER', '{"version":3}' FROM generate_series(1, 200)`, [order.order]);
    committed();
    await until('200 live', () => s.seqs().length === 200);
    const r = await open('admin', from);
    await until('200 replayed', () => r.seqs().length === 200);
    expect(r.seqs()).toEqual(s.seqs());
    // an id never runs ahead of what was sent: losing the connection half-way through costs nothing
    for (const x of [s, r]) expect(x.of('ORDER_EVENT').every((f) => BigInt(f.id!) <= BigInt(f.data!.event_seq!))).toBe(true);
    const extra = await ev();
    committed();
    await r.has(extra);

    const lost = await open('admin', from);
    const f = await until('resync', () => lost.of('FULL_RESYNC')[0]);
    expect(SSE_PAYLOAD_SCHEMAS.FULL_RESYNC.parse(f.data)).toEqual({ reason: 'GAP_EXCEEDS_200', latest_seq: f.id });
    expect(lost.seqs()).toEqual([]);
    const next = await ev();
    committed();
    await lost.has(next);
    expect(lost.seqs().at(-1)).toBe(next);

    // a burst: 450 events (about 170 KB) behind one signal, read in three pages, cut nobody off and skip nothing
    const had = lost.seqs().length;
    await h.q(`INSERT INTO order_state_events (aggregate, aggregate_id, order_id, from_status, to_status, actor_role, metadata_json)
               SELECT 'order', $1, $1, 'KOT_ACCEPTED', 'KOT_PREPARING', 'COUNTER', '{"version":3}' FROM generate_series(1, 450)`, [order.order]);
    committed();
    await until('the whole burst', () => lost.seqs().length === had + 450, 5000);
    expect(lost.closed).toBe(false);
  });

  it('a read that fails is tried again by itself, long before the next heartbeat', async () => {
    const s = await open('counter');
    await h.q('ALTER TABLE order_state_events RENAME TO order_state_events_away');
    committed();
    await until('failure logged', () => h.t.logs.some((l) => l.includes('reading new events failed')));
    await h.q('ALTER TABLE order_state_events_away RENAME TO order_state_events');
    await s.has(await ev()); // no signal for this one
  });

  it('a lost commit signal or a failed read is made good by the next heartbeat, which is a comment frame', async () => {
    await boot({ heartbeatMs: 150 });
    (await open('counter')).req.destroy();
    await until('nobody connected', () => sse().size() === 0);
    await ev(); // while nobody was connected: a screen without a Last-Event-ID loads its own data and is not sent the past
    const s = await open('counter');
    const seq = await ev(); // committed, but nobody told the hub
    await s.has(seq);
    expect(s.seqs()).toEqual([seq]);
    const beat = await until('heartbeat', () => s.frames.find((f) => f.comment !== undefined));
    expect(beat).toEqual({ comment: expect.stringMatching(/^heartbeat \d{10}$/) as string });
    await boot();
  });
});

describe('a stream ends with its session (BD-64(1))', () => {
  it('a new login, a logout and a device re-pair close that person\'s streams at once and nobody else\'s', async () => {
    const counter = await open('counter'), rider = await open('rider'), rider2 = await open('rider2');
    const fresh: Session = await h.session(RIDER);
    await until('kicked', () => rider.closed, 1000);
    expect(await connect('/api/sse/stream?channel=delivery', cookieOf(at.rider))).toMatchObject({ status: 401 });
    at.rider = fresh.at;
    const again = await open('rider');
    const out = await h.post('/api/auth/staff/logout', {}, { ngr_staff_at: at.rider });
    expect(out.statusCode).toBeLessThan(300);
    await until('logged out', () => again.closed, 1000);
    expect([counter.closed, rider2.closed]).toEqual([false, false]);
    at.rider = (await h.session(RIDER)).at;
  });

  it('a session revoked while its stream is still opening never gets a stream', async () => {
    const lock = await client();
    try {
      await lock.query('BEGIN');
      await lock.query('LOCK TABLE order_state_events IN ACCESS EXCLUSIVE MODE');
      const opening = connect('/api/sse/stream?channel=delivery', cookieOf(at.rider2));
      await until('subscribed', () => sse().size() === 1);
      at.rider2 = (await h.session(RIDER2)).at;
      await lock.query('COMMIT');
      expect(await opening).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
      expect(sse().size()).toBe(0);
    } finally { await lock.end(); }
  });

  it('a session replaced between the login check and the subscription is refused', async () => {
    const tv = (await h.staffRow(RIDER)).token_version;
    const reply = { raw: { on: () => undefined } } as never;
    await expect(sse().open({ id: ids.rider, role: 'DELIVERY_BOY', tokenVersion: tv - 1, sessionId: randomUUID(), mustChangePin: false }, 'delivery', null, reply)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(sse().size()).toBe(0);
  });

  it('with no signal at all (changed straight in the database), the re-check closes the stream; a healthy one stays', async () => {
    await boot({ recheckMs: 100 });
    const counter = await open('counter'), rider = await open('rider'), rider2 = await open('rider2');
    await h.q('UPDATE staff_users SET is_active = false WHERE id = $1', [ids.rider]);
    await h.q('UPDATE staff_refresh_tokens SET revoked_at = now() WHERE staff_user_id = $1', [ids.rider2]); // signed out elsewhere
    await until('both closed', () => rider.closed && rider2.closed, 2000);
    await sleep(250);
    expect(counter.closed).toBe(false);
    await h.q('UPDATE staff_users SET is_active = true WHERE id = $1', [ids.rider]);
    await boot();
    at.rider = (await h.session(RIDER)).at;
    at.rider2 = (await h.session(RIDER2)).at;
  });
});

describe('limits and shutdown (C2:L135, L472, L474; API:L229 `20` conns)', () => {
  it('a screen that stops reading is cut off once 64 KB wait for it; the others keep going', async () => {
    const good = await open('counter'), dead = await open('admin');
    dead.res.pause();
    let n = 0;
    while (sse().size() === 2 && n < 5000) {
      sse().publish('PRINTER_HEALTH', { device_name: 'x'.repeat(20_000), printers: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'ONLINE' }, audio_muted: false, last_seen_at: new Date().toISOString() });
      if (++n % 2 === 0) await sleep(1);
    }
    expect(sse().size()).toBe(1);
    const seq = await ev();
    committed();
    await good.has(seq);
    expect(good.closed).toBe(false);
  });

  it('a fifth stream of one person replaces their oldest; the 21st stream overall is refused until one closes', async () => {
    const first = await open('counter');
    for (let i = 0; i < 3; i++) await open('counter');
    const fifth = await open('counter');
    await until('oldest replaced', () => first.closed);
    expect(sse().size()).toBe(4);
    for (const w of ['kot', 'admin', 'rider', 'rider2'] as const) for (let i = 0; i < 4; i++) await open(w);
    expect(sse().size()).toBe(20);

    const phone = '+919000000077', id = await h.addRider(phone);
    await h.q('UPDATE staff_users SET pin_changed_at = now() WHERE id = $1', [id]);
    const extra = (await h.session(phone)).at;
    const no = await connect('/api/sse/stream?channel=delivery', cookieOf(extra));
    expect(no).toMatchObject({ status: 429, code: 'RATE_LIMITED', headers: { 'retry-after': expect.stringMatching(/^\d+$/) as string } });
    fifth.req.destroy();
    await until('slot free', () => sse().size() === 19);
    expect(await connect('/api/sse/stream?channel=delivery', cookieOf(extra))).toBeInstanceOf(Stream);
  });

  it('closing the server tells every screen to come back and does not hang on open streams', async () => {
    const s = await open('counter');
    const t0 = Date.now();
    await h.t.app.close();
    expect(Date.now() - t0).toBeLessThan(3000);
    await until('ended', () => s.closed);
    expect(s.frames.at(-1)).toEqual({ event: 'SERVER_RESTART', data: { retry_ms: 1500 } });
    await boot();
  });
});
