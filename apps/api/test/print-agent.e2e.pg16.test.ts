// Slice 3.7g (SLICE_3_7_PLAN, BD-97): the real Go print agent binary against the api's print-WSS hub on a real
// port and two real TCP printers in their own process (tools/mock-printer). It covers C2:L476-L487, C2:L656-L661,
// C1 SM7 L452-L457, E22b and AT-14 part 1, end to end. Only `pnpm verify:slice3` runs it: that gate builds the agent
// and sets BVR_AGENT_EXE. Without the variable the suite is skipped, so test:pg16 never needs Go.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { AuthHarness, COUNTER, RIDER } from './support/authHarness.js';
import { LUNCH, placedOrder, runCmd } from './support/checkoutFlow.js';

const EXE = process.env['BVR_AGENT_EXE'];
const h = new AuthHarness();
const published: Array<{ type: string; payload: Record<string, unknown> }> = [];
let counter = '', rider = '', wssUrl = '';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await fn(); if (v) return v as NonNullable<T>; }
  throw new Error(`timed out: ${what}`);
}
const stop = (c: ChildProcess) => (c.exitCode === null && c.signalCode === null
  ? new Promise<void>((ok) => { c.once('close', () => ok()); c.kill(); })
  : Promise.resolve());

interface Slip { role: string; text: string; beeps: number }
const children: ChildProcess[] = [];
const dirs: string[] = [];

async function printers(): Promise<{ ports: Record<string, number>; slips: () => Slip[] }> {
  const child = spawn(process.execPath, ['tools/mock-printer/dist/cli.js', '--counter-port', '0', '--kitchen-port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  const lines: Array<Record<string, unknown>> = [];
  createInterface({ input: child.stdout! }).on('line', (l) => lines.push(JSON.parse(l) as Record<string, unknown>));
  const ports = (await until('mock printers', () => lines.find((l) => l['event'] === 'LISTENING')))['ports'] as Record<string, number>;
  return { ports, slips: () => lines.filter((l) => l['event'] === 'SLIP') as unknown as Slip[] };
}

/** A kitchen printer that accepts the connection and never reads or answers (mock-printer's HUNG fault). */
async function hungPrinter(): Promise<{ port: number; server: Server; sockets: Socket[] }> {
  const sockets: Socket[] = [];
  const server = createServer((s) => { s.pause(); sockets.push(s); });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { port: (server.address() as AddressInfo).port, server, sockets };
}

/** Mints a device token the way an admin does (only its SHA-256 is stored) and starts the built agent with it. */
async function agent(counterPort: number, kitchenPort: number): Promise<{ child: ChildProcess; log: () => string }> {
  const token = randomBytes(32).toString('base64url');
  await h.q(`INSERT INTO device_api_tokens (id, device_name, token_hash, is_active) VALUES ($1, 'ST-13', $2, true)`,
    [randomUUID(), createHash('sha256').update(token).digest('hex')]);
  const dir = mkdtempSync(join(tmpdir(), 'bvr-agent-e2e-'));
  dirs.push(dir);
  const cfg = join(dir, 'config.json');
  writeFileSync(cfg, JSON.stringify({
    wss_url: wssUrl, counter_bill_ip: '127.0.0.1', counter_bill_port: counterPort, kitchen_kot_ip: '127.0.0.1', kitchen_kot_port: kitchenPort,
    device_api_token_dpapi_b64: '', dev_plaintext_token: token, update_manifest_url: '', agent_ed25519_public_key: '',
  }));
  const child = spawn(EXE!, ['--config', cfg, '--ui-port', '-1'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let log = '';
  child.stdout!.on('data', (d) => { log += String(d); });
  child.stderr!.on('data', (d) => { log += String(d); });
  await until('agent connected', async () => {
    if (child.exitCode !== null) throw new Error(`agent exited ${child.exitCode}: ${log.slice(-600)}`);
    return (await h.q<{ n: string }>(`SELECT count(*) AS n FROM device_api_tokens WHERE token_hash = $1 AND last_seen_at IS NOT NULL`,
      [createHash('sha256').update(token).digest('hex')])).rows[0]!.n === '1' || log.includes('"print hub connected"') || log.includes('msg="print hub connected"');
  });
  expect(log).not.toContain(token); // the token never reaches the agent's log
  return { child, log: () => log };
}

const row = async (id: string) => (await h.q<{ status: string; printed: boolean }>('SELECT status, printed_at IS NOT NULL AS printed FROM print_jobs WHERE id = $1', [id])).rows[0]!;
const becomes = (id: string, status: string) => until(`${id} → ${status}`, async () => (await row(id)).status === status);
const jobId = (order: string, type: string) => until(`${type} job`, async () =>
  (await h.q<{ id: string }>('SELECT id FROM print_jobs WHERE order_id = $1 AND job_type = $2', [order, type])).rows[0]?.id);
const accept = (order: string) => runCmd(h, { machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: counter });
const assign = (order: string) => runCmd(h, { machine: 'order', id: order, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: counter, data: { riderId: rider } });
const kotPrinted = async (order: string) => (await h.q<{ p: boolean }>('SELECT kot_printed_at IS NOT NULL AS p FROM orders WHERE id = $1', [order])).rows[0]!.p;

describe.skipIf(!EXE)('the built Go print agent, end to end (3.7g)', () => {
  beforeAll(async () => {
    await h.setup();
    h.clock = LUNCH;
    counter = (await h.staffRow(COUNTER)).id;
    rider = (await h.staffRow(RIDER)).id;
    await h.q('UPDATE staff_users SET is_on_duty = true WHERE id = $1', [rider]);
    h.extra = { staffEvents: { publish: (type, payload) => { published.push({ type, payload: payload as Record<string, unknown> }); } } };
    await h.restart();
    await h.t.app.listen({ port: 0, host: '127.0.0.1' });
    wssUrl = `ws://127.0.0.1:${(h.t.app.server.address() as AddressInfo).port}/api/wss/print-agent`;
  }, 120_000);
  afterEach(async () => {
    await Promise.all(children.splice(0).map(stop));
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    await h.t.app.printHub.idle();
    await h.q(`UPDATE print_jobs SET status = 'PRINTED' WHERE status IN ('PENDING','CLAIMED','FAILED')`);
    await h.q('UPDATE device_api_tokens SET is_active = false');
    await h.q(`UPDATE delivery_assignments SET status = 'REVOKED' WHERE status = 'ASSIGNED'`);
    published.length = 0;
  });
  afterAll(async () => { await h.teardown(); });

  it('COD order: Counter accepts → the KOT on the kitchen printer (3 beeps, no PII); dispatch → the bill on the counter printer; both PRINTED, kot_printed_at set', async () => {
    const p = await printers();
    const a = await agent(p.ports['COUNTER_BILL']!, p.ports['KITCHEN_KOT']!);
    const order = await placedOrder(h);
    await accept(order.order);
    const kot = await jobId(order.order, 'KOT_SLIP');
    await becomes(kot, 'PRINTED');
    expect(await kotPrinted(order.order)).toBe(true);
    await assign(order.order);
    const bill = await jobId(order.order, 'ORDER_BILL');
    await becomes(bill, 'PRINTED');
    const slips = await until('2 slips', () => (p.slips().length >= 2 ? p.slips() : null));
    await sleep(300); // room for a duplicate to show up
    expect(p.slips().map((s) => [s.role, s.beeps])).toEqual([['KITCHEN_KOT', 3], ['COUNTER_BILL', 0]]);
    expect(slips[0]!.text).toContain('DIRECT DELIVERY KOT');
    expect(slips[0]!.text).not.toContain(order.phone.slice(3));
    expect(slips[1]!.text).toContain('DIRECT DELIVERY - TAX INVOICE');
    expect(a.log()).not.toMatch(/panic|level=ERROR/);
  });

  it('AT-14 part 1: the kitchen printer hangs → the bill still prints at once; the KOT fails → PRINT_FAIL → KOT_PRINT_ALERT (RED)', async () => {
    const p = await printers();
    const hung = await hungPrinter();
    try {
      await agent(p.ports['COUNTER_BILL']!, hung.port);
      const order = await placedOrder(h);
      await accept(order.order);
      const kot = await jobId(order.order, 'KOT_SLIP');
      await assign(order.order);
      const bill = await jobId(order.order, 'ORDER_BILL');
      const t0 = Date.now();
      await becomes(bill, 'PRINTED');
      expect(Date.now() - t0).toBeLessThan(3000); // not queued behind the 4 s kitchen check
      expect(p.slips().map((s) => s.role)).toEqual(['COUNTER_BILL']);
      await becomes(kot, 'FAILED');
      const alert = await until('KOT_PRINT_ALERT', () => published.find((e) => e.type === 'KOT_PRINT_ALERT'));
      expect(alert.payload).toMatchObject({ order_id: order.order, job_id: kot, printer_role: 'KITCHEN_KOT', severity: 'RED' });
      expect(await kotPrinted(order.order)).toBe(false);
    } finally {
      for (const s of hung.sockets) s.destroy();
      await new Promise((ok) => hung.server.close(ok));
    }
  });

  it('the agent restarts mid-shift: an unanswered job is resent and printed once; a printed one is not printed again', async () => {
    const p = await printers();
    const first = await agent(p.ports['COUNTER_BILL']!, p.ports['KITCHEN_KOT']!);
    const o1 = await placedOrder(h);
    await accept(o1.order);
    await becomes(await jobId(o1.order, 'KOT_SLIP'), 'PRINTED');
    await stop(first.child);
    const o2 = await placedOrder(h);
    await accept(o2.order); // queued while the agent is away
    const kot2 = await jobId(o2.order, 'KOT_SLIP');
    expect((await row(kot2)).status).not.toBe('PRINTED');
    await h.q('UPDATE device_api_tokens SET is_active = false');
    await agent(p.ports['COUNTER_BILL']!, p.ports['KITCHEN_KOT']!);
    await becomes(kot2, 'PRINTED');
    await sleep(500);
    expect(p.slips().map((s) => s.role)).toEqual(['KITCHEN_KOT', 'KITCHEN_KOT']);
  });
});
