// BD-26(a): Class B Txn 1 of SELECT_PREPAID / RETRY_PREPAID extends the checkout expiry with a conditional
// UPDATE (GREATEST(expires_at, now()+27m) WHERE status = expected AND expires_at > now()); rowcount ≠ 1 →
// SESSION_EXPIRED and Cashfree is never called. The rank-1 row lock serializes it against the expiry sweep.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { extendCheckoutForClassB, runClassB, GatewayError, CLASS_B_CHECKOUT_EXTENSION_MIN, type ExternalOutcome, type TxCtx } from '../../src/gateway/index.js';
import { sql } from '@bvr/db';
import {
  gatewayEnv, fakePorts, deferred, stillPending, insertSession, sessionRow, sweepSession, insertInitiatedAttempt, uuidv7, type GatewayEnv,
} from './support.js';

let env: GatewayEnv;
beforeAll(async () => { env = await gatewayEnv(); });
afterAll(async () => { await env.close(); });

function selectPrepaid(sid: string, calls: string[], outcome: () => Promise<ExternalOutcome<null>> = async () => ({ kind: 'ok', value: null })) {
  return runClassB(env.db, fakePorts(), {
    claim: { key: uuidv7(), actorId: 'cust', requestHash: 'h' },
    txn1: async (tx: TxCtx) => {
      await extendCheckoutForClassB(tx, sid, 'PAYMENT_METHOD');
      return insertInitiatedAttempt(tx.trx, sid);
    },
    call: async (attemptId: string) => { calls.push(attemptId); return outcome(); },
    txn2: async () => ({ code: 201, body: {} }),
  });
}
const codeOf = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof GatewayError ? e.code : String(e)));

describe('checkout Class B expiry race (BD-26)', () => {
  it('the constant is C1\'s formula: 22 m attempt expiry + 5 m = 27 m', () => {
    expect(CLASS_B_CHECKOUT_EXTENSION_MIN).toBe(33); // BD-109: 28 min attempt + 5
  });

  it('Txn1 extends expires_at to ≥ now()+27m, never shortens it, and does not bump version (no status change)', async () => {
    const short = await insertSession(env.db, { expiresIn: '2 minutes' });
    await selectPrepaid(short, []);
    expect((await sessionRow(env.db, short))?.secs_left).toBeGreaterThanOrEqual(27 * 60 - 5);
    expect((await sessionRow(env.db, short))?.version).toBe(1);
    const long = await insertSession(env.db, { expiresIn: '40 minutes' });
    await selectPrepaid(long, []);
    expect((await sessionRow(env.db, long))?.secs_left).toBeGreaterThan(39 * 60);
  });

  it('(1) the sweep runs while the external call is in flight: the session survives (extended + INITIATED attempt)', async () => {
    const sid = await insertSession(env.db, { expiresIn: '1 second' });
    const hold = deferred<ExternalOutcome<null>>();
    const calls: string[] = [];
    const p = selectPrepaid(sid, calls, () => hold.promise);
    await new Promise((r) => setTimeout(r, 300));
    expect(calls).toHaveLength(1);
    expect(await sweepSession(env.db, sid, '5 minutes')).toBe(0); // even "5 minutes later"
    hold.resolve({ kind: 'ok', value: null });
    await p;
    expect((await sessionRow(env.db, sid))?.status).toBe('PAYMENT_METHOD');
  });

  it('(2) the sweep commits first: Txn1 answers SESSION_EXPIRED and Cashfree is called 0 times', async () => {
    const sid = await insertSession(env.db, { expiresIn: '-1 second' });
    expect(await sweepSession(env.db, sid)).toBe(1);
    const calls: string[] = [];
    expect(await codeOf(selectPrepaid(sid, calls))).toBe('SESSION_EXPIRED');
    expect(calls).toHaveLength(0);
    const n = await sql<{ n: string }>`SELECT count(*) AS n FROM payment_attempts WHERE checkout_session_id = ${sid}`.execute(env.db);
    expect(n.rows[0]?.n).toBe('0');
  });

  it('(3) already past expires_at but not yet swept: still SESSION_EXPIRED, 0 calls (no read-then-check gap)', async () => {
    const sid = await insertSession(env.db, { expiresIn: '-1 second' });
    const calls: string[] = [];
    expect(await codeOf(selectPrepaid(sid, calls))).toBe('SESSION_EXPIRED');
    expect(calls).toHaveLength(0);
  });

  it('(4) the sweep holds the row lock: Txn1 waits, then re-checks the committed row and refuses', async () => {
    // Still live when Txn1 reads it (an already-expired row fails the WHERE without waiting); the sweep
    // "5 minutes later" abandons it and holds the lock.
    const sid = await insertSession(env.db, { expiresIn: '1 minute' });
    const hold = deferred();
    const sweeper = env.db.transaction().execute(async (trx) => {
      expect(await sweepSession(trx, sid, '5 minutes')).toBe(1);
      await hold.promise;
    });
    await new Promise((r) => setTimeout(r, 150));
    const calls: string[] = [];
    const txn = codeOf(selectPrepaid(sid, calls));
    const blocked = await stillPending(txn);
    hold.resolve();
    await sweeper;
    expect(blocked).toBe('pending');
    expect(await txn).toBe('SESSION_EXPIRED');
    expect(calls).toHaveLength(0);
  });

  it('BD-44: a live session in another state → VERSION_CONFLICT (not "expired"); an unknown id → NOT_FOUND; 0 calls either way', async () => {
    const sid = await insertSession(env.db, { status: 'CART' });
    const calls: string[] = [];
    expect(await codeOf(selectPrepaid(sid, calls))).toBe('VERSION_CONFLICT');
    expect(await codeOf(selectPrepaid(uuidv7(), calls))).toBe('NOT_FOUND');
    expect(calls).toHaveLength(0);
  });
});
