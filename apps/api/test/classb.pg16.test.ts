// Class B over a real HTTP listener on live PG16 (C2 §5.4 L300-L308, RT-03; BD-44d, BD-63). No transaction is
// open while the external call runs; a client that disconnects mid-call does not stop Txn 2; an ambiguous outcome
// answers 503 GATEWAY_TIMEOUT_RETRY and the identical retry reclaims the lease at once.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { migrate, createKysely, type DB, type Kysely } from '@bvr/db';
import type { ExternalOutcome } from '@bvr/fsm';
import { createTestDb, adminQuery, type TestDb } from '../../../packages/db/test/support/pg16.js';
import { classB, claimFor, sendOut } from '../src/bridge.js';
import { testApp, stubStaffAuth, jsonHeaders, type TestApp } from './support/app.js';

let tdb: TestDb;
let db: Kysely<DB>;
let t: TestApp;
let port = 0;
let nextOutcome: () => Promise<ExternalOutcome<string>> = async () => ({ kind: 'ok', value: 'cf-1' });
let calls = 0;
let openTxDuringCall: number | null = null;

beforeAll(async () => {
  tdb = await createTestDb();
  await migrate({ connectionString: tdb.url('app_migrator') });
  db = createKysely<DB>('api', tdb.url('app_runtime'));
  t = await testApp({ db, authenticateStaff: stubStaffAuth });
  t.app.bvrRoutes.register(33, { handler: async (req, reply) => {
    const out = await classB(t.app.commandDeps, claimFor(req), {
      txn1: async () => 'intent-1',
      call: async () => {
        calls++;
        openTxDuringCall = Number((await adminQuery(tdb, `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = $1 AND application_name = 'bvr-api' AND state LIKE 'idle in transaction%'`, [tdb.name])).rows[0].n);
        return nextOutcome();
      },
      txn2: async (_tx, _i, o) => (o.kind === 'ok' ? { code: 201, body: { ok: o.value } } : { code: 502, body: { failed: o.kind } }),
    });
    return sendOut(reply, out);
  } });
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  port = (t.app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => { await t?.app.close(); await db?.destroy(); await tdb?.drop(); });

const URL_33 = '/api/refunds/019b0000-0000-7000-8000-000000000001/execute';
const headers = (key: string) => ({ ...jsonHeaders, 'x-test-staff': 'ADMIN:019b0000-0000-7000-8000-0000000000ad', 'idempotency-key': key });
const inject = (key: string, body: Record<string, unknown> = { amount_paise: 100 }) => t.app.inject({ method: 'POST', url: URL_33, headers: headers(key), payload: body });
const keyRow = async (k: string) => (await adminQuery(tdb, 'SELECT status, locked_until <= now() AS released FROM idempotency_keys WHERE key = $1', [k])).rows[0];

describe('Class B through the bridge', () => {
  it('ok: 201, key COMPLETED, no transaction open during the call, a retry replays without calling again', async () => {
    const k = randomUUID();
    calls = 0;
    const r = await inject(k);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ ok: 'cf-1' });
    expect(openTxDuringCall).toBe(0);
    expect(await keyRow(k)).toMatchObject({ status: 'COMPLETED' });
    const again = await inject(k);
    expect(again.json()).toEqual({ ok: 'cf-1' });
    expect(calls).toBe(1);
    expect((await inject(k, { amount_paise: 101 })).json().error.code).toBe('IDEMPOTENCY_HASH_MISMATCH');
  });

  it('the client disconnecting mid-call still completes Txn 2', async () => {
    const k = randomUUID();
    let release!: () => void;
    let started!: () => void;
    const callStarted = new Promise<void>((r) => { started = r; });
    nextOutcome = () => { started(); return new Promise((r) => { release = () => r({ kind: 'ok', value: 'cf-late' }); }); };
    const body = JSON.stringify({ amount_paise: 100 });
    const req = request({ host: '127.0.0.1', port, method: 'POST', path: URL_33, headers: { ...headers(k), 'content-length': Buffer.byteLength(body) } });
    req.on('error', () => {});
    req.end(body);
    await callStarted;
    req.destroy();
    await new Promise((r) => setTimeout(r, 50));
    release();
    for (let i = 0; i < 60 && (await keyRow(k))?.status !== 'COMPLETED'; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await keyRow(k)).toMatchObject({ status: 'COMPLETED' });
    nextOutcome = async () => ({ kind: 'ok', value: 'cf-1' });
    expect((await inject(k)).json()).toEqual({ ok: 'cf-late' });
  });

  it('unknown: 503 GATEWAY_TIMEOUT_RETRY + Retry-After 2, lease released, the identical retry runs again and completes', async () => {
    const k = randomUUID();
    calls = 0;
    nextOutcome = async () => ({ kind: 'unknown' });
    const r = await inject(k);
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe('GATEWAY_TIMEOUT_RETRY');
    expect(r.headers['retry-after']).toBe('2');
    expect(await keyRow(k)).toMatchObject({ status: 'IN_PROGRESS', released: true });
    nextOutcome = async () => ({ kind: 'ok', value: 'cf-2' });
    const again = await inject(k);
    expect(again.statusCode).toBe(201);
    expect(calls).toBe(2);
  });

  it('a call that throws counts as unknown', async () => {
    nextOutcome = async () => { throw new Error('socket hang up'); };
    expect((await inject(randomUUID())).statusCode).toBe(503);
    nextOutcome = async () => ({ kind: 'ok', value: 'cf-1' });
  });

  it('failed: Txn 2 answer is sent, the key is deleted so a retry may run again', async () => {
    const k = randomUUID();
    nextOutcome = async () => ({ kind: 'failed' });
    const r = await inject(k);
    expect(r.statusCode).toBe(502);
    expect(await keyRow(k)).toBeUndefined();
    nextOutcome = async () => ({ kind: 'ok', value: 'cf-3' });
    expect((await inject(k)).statusCode).toBe(201);
  });
});
