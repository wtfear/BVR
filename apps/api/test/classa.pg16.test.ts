// Class A through the bridge on live PG16 (C2 §5.4 L299; BD-44h, BD-63): the key is claimed (rank 0) in the SAME
// transaction as the command, so a duplicate waits and replays, a failed command leaves no key, and session
// cookies are minted in that transaction with only a non-secret ref stored for replays.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { migrate, createKysely, type DB, type Kysely } from '@bvr/db';
import { executeCommandInTx, secretKeys, GatewayError, type Command } from '@bvr/fsm';
import { createTestDb, adminQuery, type TestDb } from '../../../packages/db/test/support/pg16.js';
import { commandClassA, type BridgeDeps, type SessionMinter } from '../src/bridge.js';
import { buildPorts } from '../src/ports.js';
import { CacheStore } from '../src/cache/store.js';

let tdb: TestDb;
let db: Kysely<DB>;
let deps: BridgeDeps;
const minted: string[] = [];
const reminted: string[] = [];
const minter: SessionMinter = {
  async mint(tx, r) {
    await tx.selectFrom('checkout_sessions').select('id').where('id', '=', r.id).executeTakeFirstOrThrow(); // runs inside the command's txn
    const v = `tok-${randomBytes(8).toString('hex')}`; minted.push(v); return { value: v, ref: r.id };
  },
  async remint(ref) { const v = `re-${randomBytes(8).toString('hex')}`; reminted.push(ref); return v; },
};

beforeAll(async () => {
  tdb = await createTestDb();
  await migrate({ connectionString: tdb.url('app_migrator') });
  db = createKysely<DB>('api', tdb.url('app_runtime'));
  deps = { db, ports: buildPorts({ cache: new CacheStore(), log: { warn: () => {} } }), exec: { keys: secretKeys(`v1:${randomBytes(32).toString('hex')}`), render: () => 'SLIP' }, minters: { ngr_order_sess: minter } };
}, 60_000);
afterAll(async () => { await db?.destroy(); await tdb?.drop(); });

const qr: Command = { machine: 'checkout', id: null, event: 'QR_SCANNED', actor: 'CUSTOMER', data: { menuVersion: 1 } };
const shape = async (r: { id: string }) => ({ status: 201, body: { sid: r.id } });
const claim = (key = randomUUID(), requestHash = 'h1') => ({ key, actorId: 'anon', requestHash });
const count = async (t: string) => (await adminQuery(tdb, `SELECT count(*)::int AS n FROM ${t}`)).rows[0].n as number;
const keyRow = async (k: string) => (await adminQuery(tdb, 'SELECT status, response_code, response_json FROM idempotency_keys WHERE key = $1', [k])).rows[0];

describe('commandClassA', () => {
  it('commits once, stores the response, replays it with no second row', async () => {
    const c = claim();
    const before = await count('checkout_sessions');
    const first = await commandClassA(deps, c, qr, shape);
    expect(first).toMatchObject({ status: 201, replayed: false });
    const again = await commandClassA(deps, c, qr, shape);
    expect(again).toMatchObject({ status: 201, body: first.body, replayed: true });
    expect(await count('checkout_sessions')).toBe(before + 1);
    expect(await keyRow(c.key)).toMatchObject({ status: 'COMPLETED', response_code: 201 });
  });

  it('the same key with another request hash is IDEMPOTENCY_HASH_MISMATCH (422)', async () => {
    const c = claim();
    await commandClassA(deps, c, qr, shape);
    await expect(commandClassA(deps, { ...c, requestHash: 'h2' }, qr, shape)).rejects.toMatchObject({ code: 'IDEMPOTENCY_HASH_MISMATCH' });
    await expect(commandClassA(deps, { ...c, actorId: 'staff:other' }, qr, shape)).rejects.toMatchObject({ code: 'IDEMPOTENCY_HASH_MISMATCH' });
  });

  it('5 concurrent duplicates: one commit, every caller gets the same body', async () => {
    const c = claim();
    const before = await count('checkout_sessions');
    const outs = await Promise.all(Array.from({ length: 5 }, () => commandClassA(deps, c, qr, shape)));
    expect(new Set(outs.map((o) => JSON.stringify(o.body))).size).toBe(1);
    expect(outs.filter((o) => !o.replayed)).toHaveLength(1);
    expect(await count('checkout_sessions')).toBe(before + 1);
  });

  it('a failed command leaves no key, so the same key may run again', async () => {
    const c = claim();
    await expect(commandClassA(deps, c, { ...qr, data: { menuVersion: 0 } }, shape)).rejects.toBeInstanceOf(GatewayError);
    expect(await keyRow(c.key)).toBeUndefined();
    expect((await commandClassA(deps, c, qr, shape)).replayed).toBe(false);
  });

  it('cookies are minted inside the transaction; only the ref is stored; a replay mints a fresh token', async () => {
    const withCookie: BridgeDeps = { ...deps, execInTx: async (d, tx, e, cmd) => ({ ...(await executeCommandInTx(d, tx, e, cmd)), cookies: ['ngr_order_sess'] }) };
    const c = claim();
    const first = await commandClassA(withCookie, c, qr, shape);
    expect(first.cookies).toEqual([{ name: 'ngr_order_sess', value: minted.at(-1) }]);
    const stored = JSON.stringify((await keyRow(c.key)).response_json);
    expect(stored).not.toContain(minted.at(-1)!);
    expect(stored).toContain((first.body as { sid: string }).sid);
    const again = await commandClassA(withCookie, c, qr, shape);
    expect(again.replayed).toBe(true);
    expect(reminted.at(-1)).toBe((first.body as { sid: string }).sid);
    expect(again.cookies[0]!.value).toMatch(/^re-/);
  });

  it('a result naming a cookie with no minter fails loudly and rolls everything back', async () => {
    const noMinter: BridgeDeps = { ...deps, minters: {}, execInTx: async (d, tx, e, cmd) => ({ ...(await executeCommandInTx(d, tx, e, cmd)), cookies: ['ngr_cust_sess'] }) };
    const c = claim();
    const before = await count('checkout_sessions');
    await expect(commandClassA(noMinter, c, qr, shape)).rejects.toThrow(/ngr_cust_sess/);
    expect(await count('checkout_sessions')).toBe(before);
    expect(await keyRow(c.key)).toBeUndefined();
  });

  it('a committed refusal is stored and replayed as the same error', async () => {
    const refusing: BridgeDeps = { ...deps, execInTx: async (d, tx, e, cmd) => ({ ...(await executeCommandInTx(d, tx, e, cmd)), refused: { code: 'INVALID_OTP' as const } }) };
    const c = claim();
    const first = await commandClassA(refusing, c, qr, shape);
    expect(first).toMatchObject({ status: 422, error: { code: 'INVALID_OTP' }, replayed: false });
    expect(await commandClassA(refusing, c, qr, shape)).toMatchObject({ status: 422, error: { code: 'INVALID_OTP' }, replayed: true });
  });
});
