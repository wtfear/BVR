// Server entry and the 12 s drain over a real listener (Slice 2.16, BD-87): C2:L474. shutdown() is called directly: on
// Windows a SIGTERM sent to a child ends it without running any handler, so that would prove nothing (BD-87 f).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { request, type IncomingMessage } from 'node:http';
import { WebSocket } from 'ws';
import { sql } from '@bvr/db';
import { ADDENDUM_ROUTES, ROUTES } from '@bvr/contracts';
import { AuthHarness, COUNTER, sha256 } from './support/authHarness.js';
import { adminQuery } from '../../../packages/db/test/support/pg16.js';
import { checkSchema, installProcessHandlers, startServer, type Server } from '../src/server.js';

const h = new AuthHarness();
let counterAt = '';

beforeAll(async () => {
  h.clock = Date.now(); // the server under test runs on the real clock
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()');
  counterAt = (await h.deviceSession(COUNTER)).at;
}, 60_000);
afterAll(async () => { await h.teardown(); });

const logs: string[] = [];
/** The server under test connects under its own name, so its connections can be counted apart from the harness's. */
const withName = (url: string) => `${url}${url.includes('?') ? '&' : '?'}application_name=bvr_drain_test`;
const serverConnections = async () => (await adminQuery<{ n: number }>(h.tdb, 'SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1', ['bvr_drain_test'])).rows[0]!.n;
const boot = (o: { hardDeadlineMs?: number } = {}): Promise<Server> => startServer({
  config: { ...h.config, DATABASE_URL: withName(h.tdb.url('app_runtime')), PORT: 0, HOST: '127.0.0.1' }, logStream: { write: (l: string) => { logs.push(l); } }, ...o });

interface Got { status: number; body: string; at: number }
function get(s: Server, path: string, headers: Record<string, string> = {}): Promise<Got> {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port: s.port, path, headers: { 'x-real-ip': '10.9.9.9', ...headers }, agent: false }, (res) => {
      let body = '';
      res.on('data', (d) => { body += String(d); }).on('end', () => resolve({ status: res.statusCode!, body, at: Date.now() }));
    }).on('error', reject).end();
  });
}
function sse(s: Server): Promise<{ res: IncomingMessage; text: () => string; ended: Promise<number> }> {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port: s.port, path: '/api/sse/stream?channel=counter', headers: { cookie: `ngr_staff_at=${counterAt}`, 'x-real-ip': '10.9.9.8' }, agent: false }, (res) => {
      let raw = '';
      const ended = new Promise<number>((r) => res.on('close', () => r(Date.now())));
      res.setEncoding('utf8').on('data', (d: string) => { raw += d; }).on('error', () => undefined);
      resolve({ res, text: () => raw, ended });
    }).on('error', reject).end();
  });
}
/** Holds a table lock so a request reading it waits, until `release`. */
async function holdLock(table: string): Promise<() => Promise<void>> {
  let release!: () => void;
  const released = new Promise<void>((r) => { release = r; });
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  const done = h.db.connection().execute(async (c) => {
    await sql`BEGIN`.execute(c);
    await sql`LOCK TABLE ${sql.table(table)} IN ACCESS EXCLUSIVE MODE`.execute(c);
    locked();
    await released;
    await sql`COMMIT`.execute(c);
  });
  await isLocked;
  return async () => { release(); await done; };
}

describe('drain (C2:L474; BD-87 c)', () => {
  it('readyz 503 at once, SERVER_RESTART to live screens, 1001 to the print agent, the request in flight finishes, then exit 0', async () => {
    const s = await boot();
    expect((await get(s, '/api/readyz')).status).toBe(200);
    expect(await serverConnections()).toBeGreaterThan(0); // API pool and pg-boss
    const stream = await sse(s);
    const token = `drain-${randomUUID()}`;
    await h.q(`INSERT INTO device_api_tokens (id, device_name, token_hash) VALUES ($1, 'Counter ST-13', $2)`, [randomUUID(), sha256(token)]);
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/wss/print-agent`, { headers: { 'x-real-ip': '10.9.9.7', authorization: `Bearer ${token}` } });
    await new Promise((r, j) => { ws.on('open', r).on('error', j); });
    const wsClosed = new Promise<{ code: number; at: number }>((r) => ws.on('close', (code) => r({ code, at: Date.now() })));

    const release = await holdLock('store_schedules');
    const slow = get(s, '/api/store/availability'); // waits on the lock
    await new Promise((r) => setTimeout(r, 200));
    const t0 = Date.now();
    const exit = s.shutdown('SIGTERM');
    const ready = await get(s, '/api/readyz'); // before the listener closes at 0.1 s
    setTimeout(() => { void release(); }, 1_000);
    const [code, done, closed, streamEnd] = await Promise.all([exit, slow, wsClosed, stream.ended]);

    expect([ready.status, JSON.parse(ready.body).error.code]).toEqual([503, 'SERVICE_UNAVAILABLE']);
    expect(stream.text()).toContain('event: SERVER_RESTART');
    expect(stream.text()).toContain('retry: 1500');
    expect(closed.code).toBe(1001);
    expect(done.status).toBe(200); // finished after the drain began
    expect(done.at - t0).toBeGreaterThanOrEqual(900);
    expect([closed.at - t0 < 1_000, streamEnd - t0 < 2_500]).toEqual([true, true]);
    expect(code).toBe(0);
    expect(Date.now() - t0).toBeLessThan(12_000);
    expect(s.stopped()).toEqual({ boss: true, pool: true, listening: false });
    await expect.poll(serverConnections).toBe(0); // both pools really closed
    await expect(get(s, '/api/healthz')).rejects.toThrow(); // nothing listens any more
  }, 20_000);

  it('a second signal does not start a second drain', async () => {
    const s = await boot();
    const [a, b] = [s.shutdown('SIGTERM'), s.shutdown('SIGINT')];
    expect(b).toBe(a);
    expect(await a).toBe(0);
  });

  it('a request that never ends cannot hold the process: exit 1 at the hard deadline', async () => {
    const s = await boot({ hardDeadlineMs: 1_500 });
    const release = await holdLock('store_schedules');
    const stuck = get(s, '/api/store/availability').catch(() => undefined);
    await new Promise((r) => setTimeout(r, 200));
    const t0 = Date.now();
    try {
      expect(await s.shutdown('SIGTERM')).toBe(1);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(1_400);
      expect(Date.now() - t0).toBeLessThan(2_500);
      expect(logs.join('')).toContain('drain deadline');
    } finally { await release(); await stuck; }
  });
});

describe('start-up (BD-87 a, b)', () => {
  it('refuses a database missing a migration of this build, and one whose migration changed; names the versions, never a secret', async () => {
    const files = [{ version: '0001_init_v2', sha256: 'a'.repeat(64) }, { version: '0009_next', sha256: 'b'.repeat(64) }];
    const ledger = [{ version: '0001_init_v2', sha256: 'c'.repeat(64) }, { version: '0010_newer', sha256: 'd'.repeat(64) }];
    expect(checkSchema(files, ledger)).toEqual({ missing: ['0009_next'], changed: ['0001_init_v2'], unknown: ['0010_newer'] });
    expect(checkSchema(files, files)).toEqual({ missing: [], changed: [], unknown: [] });

    // as postgres: app_runtime cannot write the ledger (asserted in migrate.pg16)
    const last = (await adminQuery<{ version: string; sha256: string }>(h.tdb, 'SELECT version, sha256 FROM bvr_meta.schema_migrations ORDER BY version DESC LIMIT 1')).rows[0]!;
    await adminQuery(h.tdb, 'DELETE FROM bvr_meta.schema_migrations WHERE version = $1', [last.version]);
    try {
      await expect(boot()).rejects.toThrow(new RegExp(`missing.*${last.version}`));
    } finally {
      await adminQuery(h.tdb, 'INSERT INTO bvr_meta.schema_migrations (version, sha256) VALUES ($1, $2)', [last.version, last.sha256]);
    }
    expect(logs.join('')).not.toContain(h.config.JWT_SECRET);
    const s = await boot(); // the ledger is whole again
    // the real entry serves every manifest route and every addendum row (dev routes A-24/A-25: NODE_ENV development)
    expect(s.app.bvrRoutes.registered()).toEqual(ROUTES.map((r) => r.n).sort((a, b) => a - b));
    expect(s.app.bvrRoutes.registeredAddendum()).toEqual(ADDENDUM_ROUTES.map((a) => a.id).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2))));
    expect(await s.shutdown('SIGTERM')).toBe(0);
  });

  it('an unreachable database fails the start and leaves nothing running', async () => {
    await expect(startServer({ config: { ...h.config, DATABASE_URL: 'postgres://app_runtime:x@127.0.0.1:1/none', PORT: 0 }, logStream: { write: () => undefined } }))
      .rejects.toThrow();
  });
});

describe('process handlers (BD-87 c, d)', () => {
  it('SIGTERM and SIGINT drain; an uncaught error is logged fatal, drains, and exits 1', async () => {
    const proc = new EventEmitter();
    const calls: string[] = [];
    const exits: number[] = [];
    const fatal: unknown[] = [];
    installProcessHandlers(proc, { shutdown: async (why) => { calls.push(why); return 0; }, exit: (c) => { exits.push(c); }, fatal: (e) => { fatal.push(e); } });
    proc.emit('SIGTERM');
    await new Promise((r) => setImmediate(r));
    proc.emit('SIGINT');
    proc.emit('uncaughtException', new Error('boom'));
    proc.emit('unhandledRejection', new Error('late'));
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual(['SIGTERM', 'SIGINT', 'uncaughtException', 'unhandledRejection']);
    expect(exits).toEqual([0, 0, 1, 1]); // a crash exits 1 even when the drain itself went well
    expect(fatal).toHaveLength(2);
  });
});
