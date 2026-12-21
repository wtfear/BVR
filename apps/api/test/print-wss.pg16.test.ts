// #84 print-agent WSS over a real listener (Slice 2.9, BD-74): C2 §6.3 L476-L487, C1 SM7 L452-L457, E23b, E26,
// BD-R18, and the server side of AT-14 part 1. The last test drives the real mock-printer process.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { connect as tcp, type AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import WebSocket from 'ws';
import { SSE_PAYLOAD_SCHEMAS, ServerToAgentFrameSchema, type ServerToAgentFrame } from '@bvr/contracts';
import { AuthHarness, COUNTER, RIDER } from './support/authHarness.js';
import { LUNCH, placedOrder, runCmd } from './support/checkoutFlow.js';

type PrintJob = Extract<ServerToAgentFrame, { type: 'PRINT_JOB' }>;
const h = new AuthHarness();
const published: Array<{ type: string; payload: Record<string, unknown> }> = [];
let counter = '', rider = '', url = '';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 5000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(15)) { const v = await fn(); if (v) return v as NonNullable<T>; }
  throw new Error(`timed out: ${what}`);
}

class Agent {
  readonly jobs: PrintJob[] = [];
  closed: { code: number } | null = null;
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => { const f = ServerToAgentFrameSchema.parse(JSON.parse(String(d))); if (f.type === 'PRINT_JOB') this.jobs.push(f); });
    ws.on('close', (code) => { this.closed = { code }; });
    ws.on('error', () => undefined);
  }
  send(f: unknown) { this.ws.send(typeof f === 'string' || Buffer.isBuffer(f) ? f : JSON.stringify(f)); }
  ack(j: { jobId: string; printerRole: string }) { this.send({ type: 'PRINT_ACK', jobId: j.jobId, printerRole: j.printerRole, printedAt: new Date().toISOString() }); }
  fail(j: { jobId: string; printerRole: string }, errorCode = 'PAPER_OUT') { this.send({ type: 'PRINT_FAIL', jobId: j.jobId, printerRole: j.printerRole, errorCode, detail: 'x' }); }
  beat(o: Record<string, unknown> = {}) {
    this.send({ type: 'HEARTBEAT', ts: 1796826100, agentVersion: '2.1.0', printers: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'PAPER_OUT' }, audioMuted: true, audioVolumePct: 85, ...o });
  }
  job(id: string) { return until(`job ${id}`, () => this.jobs.find((j) => j.jobId === id)); }
}
const agents: Agent[] = [];

async function device(o: { active?: boolean; expires?: string } = {}): Promise<{ id: string; token: string }> {
  const id = randomUUID(), token = randomBytes(32).toString('base64url');
  await h.q(`INSERT INTO device_api_tokens (id, device_name, token_hash, is_active, expires_at) VALUES ($1, 'ST-13', $2, $3, ${o.expires ? `now() + interval '${o.expires}'` : 'NULL'})`,
    [id, createHash('sha256').update(token).digest('hex'), o.active ?? true]);
  return { id, token };
}
function open(token: string | null, opts: WebSocket.ClientOptions = {}): Promise<Agent> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { ...opts, headers: { 'x-real-ip': h.ip(), ...(token === null ? {} : { authorization: `Bearer ${token}` }) } });
    const a = new Agent(ws); // listening before 'open', so no early frame is missed
    ws.on('open', () => { agents.push(a); resolve(a); }).on('error', reject); // a refusal rejects with its status first
    ws.on('unexpected-response', (_rq, res) => {
      let b = '';
      res.on('data', (d) => { b += String(d); }).on('end', () => reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode, body: b })));
    });
  });
}
const refused = async (p: Promise<Agent>) => p.then(() => { throw new Error('was accepted'); }, (e: { status?: number; body?: string }) =>
  ({ status: e.status, code: (JSON.parse(e.body ?? '{}') as { error?: { code?: string } }).error?.code }));

const row = async (id: string) => (await h.q<{ status: string; attempts: number; printed: boolean }>('SELECT status, attempts, printed_at IS NOT NULL AS printed FROM print_jobs WHERE id = $1', [id])).rows[0]!;
const becomes = (id: string, status: string) => until(`${id} → ${status}`, async () => (await row(id)).status === status);
const jobId = async (order: string, type: string) => (await h.q<{ id: string }>('SELECT id FROM print_jobs WHERE order_id = $1 AND job_type = $2', [order, type])).rows[0]!.id;
const accept = (order: string) => runCmd(h, { machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: counter });
const assign = (order: string) => runCmd(h, { machine: 'order', id: order, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: counter, data: { riderId: rider } });
/** A job of any type and age, as if queued while the agent was away. */
async function queued(order: string, type: string, ageMin: number, o: { role?: string; status?: string } = {}): Promise<string> {
  const id = randomUUID();
  await h.q(`INSERT INTO print_jobs (id, order_id, job_type, printer_role, payload_escpos, status, created_at)
             VALUES ($1, $2, $3, $4, 'QUJD', $5, now() - $6 * interval '1 minute')`, [id, order, type, o.role ?? 'KITCHEN_KOT', o.status ?? 'PENDING', ageMin]);
  return id;
}
const kotPrinted = async (order: string) => (await h.q<{ p: boolean }>('SELECT kot_printed_at IS NOT NULL AS p FROM orders WHERE id = $1', [order])).rows[0]!.p;
const events = async (id: string) => (await h.q<{ from_status: string; to_status: string; actor_role: string }>(
  `SELECT from_status, to_status, actor_role FROM order_state_events WHERE aggregate = 'print_job' AND aggregate_id = $1 ORDER BY event_seq`, [id])).rows;

async function boot(printHub?: { pingMs?: number; pongMs?: number; ackMs?: number }): Promise<void> {
  h.extra = { staffEvents: { publish: (type, payload) => { published.push({ type, payload: payload as Record<string, unknown> }); } }, ...(printHub ? { printHub } : {}) };
  await h.restart();
  await h.t.app.listen({ port: 0, host: '127.0.0.1' });
  url = `ws://127.0.0.1:${(h.t.app.server.address() as AddressInfo).port}/api/wss/print-agent`;
}

beforeAll(async () => {
  await h.setup();
  h.clock = LUNCH;
  counter = (await h.staffRow(COUNTER)).id;
  rider = (await h.staffRow(RIDER)).id;
  await h.q('UPDATE staff_users SET is_on_duty = true WHERE id = $1', [rider]);
  await boot();
}, 120_000);
afterEach(async () => {
  for (const a of agents.splice(0)) a.ws.terminate();
  await h.t.app.printHub.idle();
  await h.q(`UPDATE print_jobs SET status = 'PRINTED' WHERE status IN ('PENDING','CLAIMED','FAILED')`); // nothing left for the next test's agent
  await h.q('UPDATE device_api_tokens SET is_active = false');
  await h.q(`UPDATE delivery_assignments SET status = 'REVOKED' WHERE status = 'ASSIGNED'`); // keep the rider under the bag cap
  published.length = 0;
});
afterAll(async () => { await h.teardown(); });

describe('who may connect (C2:L477)', () => {
  it('no token, a malformed, unknown, inactive or expired token: 401 before any upgrade', async () => {
    const off = await device({ active: false }), old = await device({ expires: '-1 minute' });
    for (const t of [null, '', 'x', `${'a'.repeat(300)}`, randomBytes(32).toString('base64url'), off.token, old.token]) {
      expect(await refused(open(t)), String(t).slice(0, 8)).toEqual({ status: 401, code: 'UNAUTHENTICATED' });
    }
  });
  it('the raw token is never stored or logged; a request that is not an upgrade is refused after the token check', async () => {
    const d = await device();
    await open(d.token);
    const r = await h.t.app.inject({ method: 'GET', url: '/api/wss/print-agent', headers: { authorization: `Bearer ${d.token}`, 'x-real-ip': h.ip() } });
    expect([r.statusCode, (r.json() as { error: { code: string } }).error.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect((await h.t.app.inject({ method: 'GET', url: '/api/wss/print-agent', headers: { 'x-real-ip': h.ip() } })).statusCode).toBe(401);
    expect(h.t.logs.join('\n')).not.toContain(d.token);
  });
  it('two active tokens connect at once (zero-downtime rotation); a third device is refused', async () => {
    const [a, b, c] = [await device(), await device({ expires: '1 hour' }), await device()];
    await open(a.token); await open(b.token);
    expect(await refused(open(c.token))).toEqual({ status: 429, code: 'RATE_LIMITED' });
  });
  it('the same token connecting again replaces its old socket, so a power cut never locks the agent out', async () => {
    const d = await device(), other = await device();
    const first = await open(d.token);
    await open(other.token);
    const second = await open(d.token);
    await until('old socket closed', () => first.closed);
    expect(first.closed).toEqual({ code: 4001 });
    expect(second.closed).toBeNull();
  });
});

describe('jobs (C1:L453-L457)', () => {
  it('accepting an order pushes its KOT at once; PRINT_ACK marks it PRINTED and stamps orders.kot_printed_at', async () => {
    const a = await open((await device()).token);
    const p = await placedOrder(h);
    await accept(p.order);
    const id = await jobId(p.order, 'KOT_SLIP');
    const j = await a.job(id);
    expect(j).toMatchObject({ orderId: p.order, printerRole: 'KITCHEN_KOT', jobType: 'KOT_SLIP' });
    expect(Buffer.from(j.payloadEscposB64, 'base64').toString('latin1')).toContain('DIRECT DELIVERY KOT');
    expect(await row(id)).toEqual({ status: 'CLAIMED', attempts: 1, printed: false });
    expect(await kotPrinted(p.order)).toBe(false);
    a.ack(j);
    await becomes(id, 'PRINTED');
    expect(await kotPrinted(p.order)).toBe(true);
    expect((await row(id)).printed).toBe(true);
    expect(await events(id)).toEqual([{ from_status: 'CLAIMED', to_status: 'PRINTED', actor_role: 'PRINT_AGENT' }]); // BD-R14: the only print hop that is logged
  });

  it('a bill ACK does not stamp the KOT; a repeated, unknown, wrong-printer or too-early ACK changes nothing', async () => {
    const p = await placedOrder(h);
    const bill = await queued(p.order, 'ORDER_BILL', 0, { role: 'COUNTER_BILL' });
    const kot = await queued(p.order, 'KOT_SLIP', 0);
    const a = await open((await device()).token);
    await a.job(bill); await a.job(kot);
    a.ack({ jobId: kot, printerRole: 'COUNTER_BILL' });
    a.ack({ jobId: randomUUID(), printerRole: 'KITCHEN_KOT' });
    a.ack({ jobId: bill, printerRole: 'COUNTER_BILL' });
    await becomes(bill, 'PRINTED');
    expect([(await row(kot)).status, await kotPrinted(p.order)]).toEqual(['CLAIMED', false]);
    a.ack({ jobId: bill, printerRole: 'COUNTER_BILL' });
    a.fail({ jobId: bill, printerRole: 'COUNTER_BILL' });
    const early = await queued(p.order, 'KOT_REPRINT', 0, { status: 'FAILED' });
    a.ack({ jobId: early, printerRole: 'KITCHEN_KOT' });
    await sleep(300);
    expect([(await row(bill)).status, (await row(early)).status]).toEqual(['PRINTED', 'FAILED']);
    expect(await events(bill)).toEqual([]);
    expect(a.closed).toBeNull();
  });

  it('PRINT_FAIL on the kitchen printer: FAILED, the order untouched, and a RED alert the Counter can answer with E26', async () => {
    const a = await open((await device()).token);
    const p = await placedOrder(h);
    await accept(p.order);
    const id = await jobId(p.order, 'KOT_SLIP');
    a.fail(await a.job(id), 'TCP_REFUSED');
    await becomes(id, 'FAILED');
    const alert = await until('alert', () => published.find((e) => e.type === 'KOT_PRINT_ALERT'));
    expect(SSE_PAYLOAD_SCHEMAS.KOT_PRINT_ALERT.parse(alert.payload)).toMatchObject({ order_id: p.order, job_id: id, job_type: 'KOT_SLIP', printer_role: 'KITCHEN_KOT', severity: 'RED' });
    expect((await h.q<{ status: string }>('SELECT status FROM orders WHERE id = $1', [p.order])).rows[0]!.status).toBe('KOT_PREPARING');
    expect((await h.q<{ a: Date | null }>('SELECT alerted_at AS a FROM print_jobs WHERE id = $1', [id])).rows[0]!.a).toBeNull(); // the 90 s sweep still runs (E22b)
  });

  it('PRINT_FAIL on the counter printer raises no kitchen alert', async () => {
    const p = await placedOrder(h);
    const bill = await queued(p.order, 'REPRINT', 0, { role: 'COUNTER_BILL' });
    const a = await open((await device()).token);
    a.fail(await a.job(bill));
    await becomes(bill, 'FAILED');
    await h.t.app.printHub.idle();
    expect(published.filter((e) => e.type === 'KOT_PRINT_ALERT')).toEqual([]);
  });

  it('AT-14 part 1: a kitchen printer that never answers does not delay the bill', async () => {
    const a = await open((await device()).token);
    const p = await placedOrder(h);
    await accept(p.order);
    await a.job(await jobId(p.order, 'KOT_SLIP')); // received, never acknowledged
    const t0 = Date.now();
    await assign(p.order);
    const bill = await a.job(await jobId(p.order, 'ORDER_BILL'));
    expect(bill.printerRole).toBe('COUNTER_BILL');
    expect(Date.now() - t0).toBeLessThan(1500);
    a.ack(bill);
    await becomes(bill.jobId, 'PRINTED');
    expect((await row(await jobId(p.order, 'KOT_SLIP'))).status).toBe('CLAIMED');
  });
});

describe('reconnect (E23b, C1:L455)', () => {
  it('bills and KOTs of 15 minutes are skipped, a cancel slip prints until 30, staff reprints always; oldest first', async () => {
    const [p1, p2, p3] = [await placedOrder(h), await placedOrder(h), await placedOrder(h)];
    const id = {
      bill16: await queued(p1.order, 'ORDER_BILL', 16, { role: 'COUNTER_BILL' }), kot15: await queued(p1.order, 'KOT_SLIP', 15), bill14: await queued(p2.order, 'ORDER_BILL', 14, { role: 'COUNTER_BILL' }),
      kot14: await queued(p2.order, 'KOT_SLIP', 14), cancel29: await queued(p1.order, 'KOT_CANCEL_SLIP', 29), cancel31: await queued(p2.order, 'KOT_CANCEL_SLIP', 31), reprint: await queued(p3.order, 'KOT_REPRINT', 120),
    };
    const a = await open((await device()).token);
    await a.job(id.kot14);
    await h.t.app.printHub.idle();
    expect(a.jobs.map((j) => j.jobId)).toEqual([id.reprint, id.cancel29, id.bill14, id.kot14]);
    for (const k of ['bill16', 'kot15', 'cancel31'] as const) expect([k, (await row(id[k])).status]).toEqual([k, 'STALE_SKIPPED']);
    expect(await events(id.kot15)).toEqual([]);
  });

  it('a job sent to an agent that died before answering is sent again with the same id (the agent drops repeats); an old one is not', async () => {
    const p = await placedOrder(h);
    const d = await device();
    const first = await open(d.token);
    await accept(p.order);
    const id = await jobId(p.order, 'KOT_SLIP');
    await first.job(id);
    const old = await queued(p.order, 'KOT_REPRINT', 20, { status: 'CLAIMED' });
    first.ws.terminate();
    const second = await open(d.token);
    await second.job(id);
    await h.t.app.printHub.idle();
    expect(second.jobs.map((j) => j.jobId)).toEqual([id]);
    expect(await row(id)).toMatchObject({ status: 'CLAIMED', attempts: 2 });
    expect((await row(old)).status).toBe('CLAIMED');
  });

  it('during rotation each job goes to exactly one socket, the newest; jobs of a dropped socket move to the other', async () => {
    const a = await open((await device()).token);
    const p = await placedOrder(h);
    await accept(p.order);
    const kot = await jobId(p.order, 'KOT_SLIP');
    await a.job(kot);
    const b = await open((await device()).token);
    await assign(p.order);
    const bill = await jobId(p.order, 'ORDER_BILL');
    await b.job(bill);
    await h.t.app.printHub.idle();
    expect([a.jobs.map((j) => j.jobId), b.jobs.map((j) => j.jobId)]).toEqual([[kot], [bill]]); // the KOT is still in a's hands
    a.ws.terminate();
    await b.job(kot);
  });

  it('a cancel while the agent is away: the unprinted KOT never prints (E25)', async () => {
    const p = await placedOrder(h);
    await accept(p.order);
    await runCmd(h, { machine: 'order', id: p.order, event: 'COUNTER_CANCEL_OVERRIDE', actor: 'COUNTER', actorId: counter, facts: { reason: 'x', verbalKitchenStopConfirmed: true } });
    const a = await open((await device()).token);
    a.beat();
    await until('heartbeat', () => published.find((e) => e.type === 'PRINTER_HEALTH'));
    await h.t.app.printHub.idle();
    expect(a.jobs).toEqual([]);
  });

  it('a heartbeat picks up a job whose push was lost', async () => {
    const a = await open((await device()).token);
    const p = await placedOrder(h);
    await h.t.app.printHub.idle();
    const id = await queued(p.order, 'KOT_SLIP', 1); // inserted behind the hub's back
    a.beat();
    await a.job(id);
  });
});

describe('heartbeat and socket health', () => {
  it('HEARTBEAT stores both printers and publishes PRINTER_HEALTH', async () => {
    const d = await device();
    (await open(d.token)).beat();
    const e = await until('health', () => published.find((x) => x.type === 'PRINTER_HEALTH'));
    expect(SSE_PAYLOAD_SCHEMAS.PRINTER_HEALTH.parse(e.payload)).toMatchObject({ device_name: 'ST-13', printers: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'PAPER_OUT' }, audio_muted: true });
    const r = (await h.q(`SELECT printer_status, audio_muted, printers_health_json AS p, last_seen_at > now() - interval '5 s' AS seen FROM device_api_tokens WHERE id = $1`, [d.id])).rows[0];
    expect(r).toEqual({ printer_status: 'ONLINE', audio_muted: true, p: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'PAPER_OUT' }, seen: true });
  });

  it('a token switched off while connected: the next heartbeat closes the socket and nothing is recorded', async () => {
    const d = await device();
    const a = await open(d.token);
    await h.q('UPDATE device_api_tokens SET is_active = false WHERE id = $1', [d.id]);
    a.beat();
    await until('closed', () => a.closed);
    expect(a.closed).toEqual({ code: 4401 });
    expect(published).toEqual([]);
  });

  it('garbage, snake_case, server-only and binary frames are ignored; the socket and the next good frame survive', async () => {
    const d = await device();
    const a = await open(d.token);
    for (const f of ['{', '[]', 'null', { type: 'PRINT_ACK', job_id: randomUUID(), printer_role: 'KITCHEN_KOT' }, { type: 'OVERLAY_SYNC' }, { type: 'PRINT_JOB' }, Buffer.from([0, 1, 2])]) a.send(f);
    a.beat();
    await until('health', () => published.length > 0);
    expect(a.closed).toBeNull();
  });

  it('an oversized frame or a flood closes the socket', async () => {
    const big = await open((await device()).token);
    big.send('x'.repeat(70_000));
    await until('closed', () => big.closed);
    expect(big.closed).toEqual({ code: 1009 });
    const flood = await open((await device()).token);
    for (let i = 0; i < 400; i++) flood.beat();
    await until('closed', () => flood.closed);
    expect(flood.closed).toEqual({ code: 1008 });
  });

  it('pings every interval; a socket that stops answering is dropped, a live one and its token are re-checked and kept', async () => {
    await boot({ pingMs: 80, pongMs: 60 });
    const dead = await open((await device()).token, { autoPong: false });
    const d = await device();
    const live = await open(d.token);
    await until('dead socket dropped', () => dead.closed);
    await sleep(400);
    expect(live.closed).toBeNull();
    await h.q('UPDATE device_api_tokens SET is_active = false WHERE id = $1', [d.id]); // no heartbeat needed to notice
    await until('revoked socket closed', () => live.closed);
    expect(live.closed).toEqual({ code: 4401 });
  });

  it('server shutdown closes agents with 1001 (C2:L474)', async () => {
    await boot();
    const a = await open((await device()).token);
    await boot(); // closes the old app first
    await until('closed', () => a.closed);
    expect(a.closed).toEqual({ code: 1001 });
  });
});

describe('end to end with tools/mock-printer: which printer gets what (BD-75)', () => {
  interface Printed { role: string; text: string; beeps: number }
  /** Two real TCP printers in their own process and an agent that forwards each frame to the printer it names. */
  async function withPrinters(fn: (slips: (n: number) => Promise<Printed[]>, agent: Agent) => Promise<void>): Promise<void> {
    const child = spawn(process.execPath, ['tools/mock-printer/dist/cli.js', '--counter-port', '0', '--kitchen-port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      const lines: Array<Record<string, unknown>> = [];
      createInterface({ input: child.stdout }).on('line', (l) => lines.push(JSON.parse(l) as Record<string, unknown>));
      const ports = (await until('mock printers', () => lines.find((l) => l['event'] === 'LISTENING')))['ports'] as Record<string, number>;
      const a = await open((await device()).token);
      a.ws.on('message', (d) => {
        const f = JSON.parse(String(d)) as PrintJob;
        if (f.type !== 'PRINT_JOB') return; // OVERLAY_SYNC is for the screen
        const s = tcp(ports[f.printerRole]!, '127.0.0.1', () => s.end(Buffer.from(f.payloadEscposB64, 'base64'), () => a.ack(f)));
      });
      const printed = () => lines.filter((l) => l['event'] === 'SLIP') as unknown as Printed[];
      await fn(async (n) => {
        await until(`${n} slips`, () => printed().length >= n);
        await sleep(150); // room for one slip too many to show up
        expect(printed()).toHaveLength(n);
        return printed();
      }, a);
    } finally { child.kill(); }
  }
  const printedJob = async (order: string, type: string) => becomes(await jobId(order, type), 'PRINTED');
  const cancel = (order: string, reason: string) => runCmd(h, { machine: 'order', id: order, event: 'COUNTER_CANCEL_OVERRIDE', actor: 'COUNTER', actorId: counter, facts: { reason, verbalKitchenStopConfirmed: true } });
  const setting = (key: string, v: unknown) => h.q(`INSERT INTO store_settings (key, value_json) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json`, [key, JSON.stringify(v)]);

  it('accept → the KOT on the kitchen printer only, 3 beeps; dispatch → the bill on the counter printer only', async () => {
    await withPrinters(async (slips) => {
      const p = await placedOrder(h);
      await accept(p.order);
      await printedJob(p.order, 'KOT_SLIP');
      const [kot] = await slips(1);
      expect([kot!.role, kot!.beeps]).toEqual(['KITCHEN_KOT', 3]);
      expect(kot!.text).toContain('CHICKEN DUM BIRYANI');
      expect(kot!.text).not.toContain('STANDARD');
      expect(kot!.text).not.toContain('Lakshmi');
      await assign(p.order);
      await printedJob(p.order, 'ORDER_BILL');
      const bill = (await slips(2))[1]!;
      expect([bill.role, bill.beeps]).toEqual(['COUNTER_BILL', 0]);
      expect(bill.text).toContain('DIRECT DELIVERY - TAX INVOICE');
    });
  });

  it('cancel after the KOT printed → the cancel slip on the kitchen printer only, 5 beeps', async () => {
    await withPrinters(async (slips) => {
      const p = await placedOrder(h);
      await accept(p.order);
      await printedJob(p.order, 'KOT_SLIP');
      await cancel(p.order, 'Customer called');
      await printedJob(p.order, 'KOT_CANCEL_SLIP');
      const s = await slips(2);
      expect(s.map((x) => [x.role, x.beeps])).toEqual([['KITCHEN_KOT', 3], ['KITCHEN_KOT', 5]]);
      expect(s[1]!.text).toMatch(/CANCELLED - STOP COOKING![\s\S]*Reason: Customer called/);
    });
  });

  it('a saved FSSAI, GSTIN and slip template are on the very next KOT and bill; commands and customer data still cannot get in', async () => {
    const before = (await h.q<{ v: unknown }>(`SELECT value_json AS v FROM store_settings WHERE key = 'merchant_legal'`)).rows[0]!.v as Record<string, unknown>;
    try {
      await withPrinters(async (slips) => {
        const p1 = await placedOrder(h);
        await accept(p1.order);
        await printedJob(p1.order, 'KOT_SLIP');
        await assign(p1.order);
        await printedJob(p1.order, 'ORDER_BILL');
        const [k1, b1] = await slips(2);
        expect(k1!.text).toContain('DIRECT DELIVERY KOT');
        expect(b1!.text).not.toContain('FSSAI'); // BD-157: the bill carries no FSSAI number

        await setting('merchant_legal', { ...before, fssai_number: '13624012000123', gstin: '36ABCDE1234F1Z5', address_line: 'Clock Tower\u001B@, Nalgonda' });
        await setting('print_slip_config', { bill: { header_name: 'Bangaru Vakili', footer_lines: ['Come again soon'] }, kot: { title: 'BANGARU KITCHEN', footer_line: 'CHECK SPICE LEVEL', buzzer: { beeps: 4, length: 2 } } });
        const p2 = await placedOrder(h);
        await h.q(`UPDATE orders SET items_snapshot_json = jsonb_set(items_snapshot_json, '{0,note}', '"call Lakshmi Devi"') WHERE id = $1`, [p2.order]); // a dish note (BD-144: the order note is not on the KOT)
        await accept(p2.order);
        await printedJob(p2.order, 'KOT_SLIP');
        await assign(p2.order);
        await printedJob(p2.order, 'ORDER_BILL');
        const [, , k2, b2] = await slips(4);
        expect([k2!.role, k2!.beeps, b2!.role]).toEqual(['KITCHEN_KOT', 4, 'COUNTER_BILL']);
        for (const s of ['BANGARU KITCHEN', 'CHECK SPICE LEVEL', 'NOTE WITHHELD - ASK COUNTER']) expect(k2!.text).toContain(s);
        expect(k2!.text).not.toMatch(/Lakshmi|\d\.\d\d/i);
        expect(k2!.text).not.toContain(p2.phone.slice(3));
        for (const s of ['BANGARU VAKILI', 'Nagaraju Restaurant', 'Clock Tower@, Nalgonda', 'GSTIN: 36ABCDE1234F1Z5', 'Come again soon', 'DIRECT DELIVERY - TAX INVOICE']) expect(b2!.text).toContain(s);
        expect(b2!.text).not.toContain('Thank you for ordering direct!');
        expect(b2!.text).not.toMatch(/FSSAI|13624012000123/); // BD-157: even once saved, not on the bill
        // the web receipt reads the same live setting
        const r = (await h.t.app.inject({ method: 'GET', url: `/api/orders/${p2.order}/receipt?t=${p2.token}`, headers: { 'x-real-ip': h.ip() } })).json() as { merchant: unknown };
        expect(r.merchant).toMatchObject({ fssai_number: '13624012000123', gstin: '36ABCDE1234F1Z5', legal_name: 'Nagaraju Restaurant', trade_name: 'Nagaraju Restaurant', support_phone_e164: '+919000000000' });
      });
    } finally {
      await setting('merchant_legal', before);
      await h.q(`DELETE FROM store_settings WHERE key = 'print_slip_config'`);
    }
  });

  it('a damaged template never stops an order: the bad fields fall back to the frozen layout', async () => {
    try {
      await setting('print_slip_config', { bill: 'x', kot: { title: 'CALL 9848012345', copies: 900, footer_line: 5 } });
      const a = await open((await device()).token);
      const p = await placedOrder(h);
      await accept(p.order);
      const raw = Buffer.from((await a.job(await jobId(p.order, 'KOT_SLIP'))).payloadEscposB64, 'base64').toString('latin1');
      expect(raw).toContain('DIRECT DELIVERY KOT');
      expect(raw).toContain('NO PRICES / NO PHONE');
      expect(raw.split('\x1DVB\x00')).toHaveLength(2);
    } finally { await h.q(`DELETE FROM store_settings WHERE key = 'print_slip_config'`); }
  });
});
