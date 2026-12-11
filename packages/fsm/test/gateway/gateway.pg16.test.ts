// Slice 1.10a gateway core on live PG16, as app_runtime: runTransition post-commit effects (C2 §5.3 L258-296),
// lock ranks (BD-07b), version CAS → {status, version} (C2:L255 "409 returns latest"), event_seq last + AT-01b
// (BD-07a), Class A / Class B idempotency (C2 §5.4 L298-308, BD-R12, BD-44).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from '@bvr/db';
import {
  runTransition, casTransition, lockRows, appendEvent, runClassA, runClassB, GatewayError, LockOrderError, IDEMPOTENCY_TTL_MS,
  type ExternalOutcome,
} from '../../src/gateway/index.js';
import {
  gatewayEnv, fakePorts, deferred, stillPending, insertSession, sessionRow, idemRow, insertInitiatedAttempt, uuidv7, type GatewayEnv,
} from './support.js';

let env: GatewayEnv;
beforeAll(async () => { env = await gatewayEnv(); });
afterAll(async () => { await env.close(); });

const code = async (p: Promise<unknown>): Promise<string> => {
  try { await p; return 'ok'; } catch (e) { return e instanceof GatewayError ? e.code : e instanceof LockOrderError ? 'LOCK_ORDER' : `other:${String(e)}`; }
};

describe('runTransition (C2 §5.3)', () => {
  it('post-commit effects run only after COMMIT, in order: cache, events, print, jobs; a failing job send is swallowed', async () => {
    const ports = fakePorts({ failJobs: true });
    const sid = await insertSession(env.db);
    const out = await runTransition(env.db, ports, async (tx) => {
      tx.effects.invalidateCacheKeys.push('config:store');
      tx.effects.printJobIds.push('pj-1', 'pj-2');
      tx.effects.bossJobs.push({ queue: 'cf-recon', data: { sid } });
      await appendEvent(tx, { aggregate: 'checkout', aggregateId: sid, orderId: null, fromStatus: 'PAYMENT_METHOD', toStatus: 'AWAITING_PAYMENT', actorRole: 'CUSTOMER', actorId: null });
      expect(ports.log).toEqual([]); // nothing leaks before commit
      return 42;
    });
    expect(out).toBe(42);
    expect(ports.log).toEqual(['cache:config:store', 'events:checkout:AWAITING_PAYMENT', 'print:pj-1', 'print:pj-2', 'job:cf-recon']);
  });

  it('a rolled-back transaction leaks nothing: no ports called, no rows written', async () => {
    const ports = fakePorts();
    const sid = await insertSession(env.db);
    await expect(runTransition(env.db, ports, async (tx) => {
      tx.effects.invalidateCacheKeys.push('x');
      await appendEvent(tx, { aggregate: 'checkout', aggregateId: sid, orderId: null, fromStatus: null, toStatus: 'MENU', actorRole: 'CUSTOMER', actorId: null });
      throw new Error('boom');
    })).rejects.toThrow('boom');
    expect(ports.log).toEqual([]);
    const n = await sql<{ n: string }>`SELECT count(*) AS n FROM order_state_events WHERE aggregate_id = ${sid}`.execute(env.db);
    expect(n.rows[0]?.n).toBe('0');
  });

  it('a lock-order violation throws before any SQL and rolls the transaction back (BD-07b)', async () => {
    const sid = await insertSession(env.db);
    expect(await code(runTransition(env.db, fakePorts(), async (tx) => {
      await lockRows(tx, 'orders', [uuidv7()]);
      await lockRows(tx, 'checkout_sessions', [sid]);
    }))).toBe('LOCK_ORDER');
  });
});

describe('version CAS', () => {
  it('moves status, bumps version, returns the new version', async () => {
    const sid = await insertSession(env.db);
    const r = await runTransition(env.db, fakePorts(), (tx) => casTransition(tx, { table: 'checkout_sessions', id: sid, expectedVersion: 1, from: 'PAYMENT_METHOD', to: 'AWAITING_PAYMENT' }));
    expect(r).toEqual({ version: 2 });
    expect(await sessionRow(env.db, sid)).toMatchObject({ status: 'AWAITING_PAYMENT', version: 2 });
  });

  it('stale version or wrong source state → VERSION_CONFLICT carrying the latest {status, version}; unknown id → NOT_FOUND', async () => {
    const sid = await insertSession(env.db, { status: 'CART' });
    for (const p of [{ expectedVersion: 7, from: 'CART' }, { expectedVersion: 1, from: 'DETAILS' }]) {
      const err = await runTransition(env.db, fakePorts(), (tx) => casTransition(tx, { table: 'checkout_sessions', id: sid, to: 'DETAILS', ...p })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GatewayError);
      expect(err).toMatchObject({ code: 'VERSION_CONFLICT', current: { status: 'CART', version: 1 } });
    }
    expect(await code(runTransition(env.db, fakePorts(), (tx) => casTransition(tx, { table: 'checkout_sessions', id: uuidv7(), expectedVersion: 1, from: 'CART', to: 'DETAILS' })))).toBe('NOT_FOUND');
  });

  it('two racing writers on the same version: exactly one wins, the other gets VERSION_CONFLICT', async () => {
    const sid = await insertSession(env.db);
    const hold = deferred();
    const first = runTransition(env.db, fakePorts(), async (tx) => {
      await casTransition(tx, { table: 'checkout_sessions', id: sid, expectedVersion: 1, from: 'PAYMENT_METHOD', to: 'AWAITING_PAYMENT' });
      await hold.promise;
    });
    await new Promise((r) => setTimeout(r, 100));
    const second = code(runTransition(env.db, fakePorts(), (tx) => casTransition(tx, { table: 'checkout_sessions', id: sid, expectedVersion: 1, from: 'PAYMENT_METHOD', to: 'ABANDONED' })));
    expect(await stillPending(second)).toBe('pending'); // blocked on the row lock
    hold.resolve();
    await first;
    expect(await second).toBe('VERSION_CONFLICT');
    expect(await sessionRow(env.db, sid)).toMatchObject({ status: 'AWAITING_PAYMENT', version: 2 });
  });

  it('lockRows really holds row locks: a concurrent writer waits until the holder commits (G22)', async () => {
    const sid = await insertSession(env.db);
    const hold = deferred();
    const holder = runTransition(env.db, fakePorts(), async (tx) => {
      const m = await lockRows(tx, 'checkout_sessions', [sid]);
      expect(m.get(sid)).toEqual({ status: 'PAYMENT_METHOD', version: 1 });
      await hold.promise;
    });
    await new Promise((r) => setTimeout(r, 150));
    const writer = runTransition(env.db, fakePorts(), (tx) => casTransition(tx, { table: 'checkout_sessions', id: sid, expectedVersion: 1, from: 'PAYMENT_METHOD', to: 'AWAITING_PAYMENT' }));
    const blocked = await stillPending(writer);
    hold.resolve();
    await holder;
    expect(blocked).toBe('pending');
    expect(await writer).toEqual({ version: 2 });
  });

  it('cod_settlements uses order_id as its key (no id column)', async () => {
    // Unknown order → NOT_FOUND proves the key column resolves (a wrong column name would be a SQL error).
    expect(await code(runTransition(env.db, fakePorts(), (tx) => casTransition(tx, { table: 'cod_settlements', id: uuidv7(), expectedVersion: 1, from: 'UNCOLLECTED', to: 'CASH_COLLECTED' })))).toBe('NOT_FOUND');
  });
});

describe('order_state_events (BD-07a)', () => {
  const ev = (aggregateId: string, toStatus: string) =>
    ({ aggregate: 'checkout', aggregateId, orderId: null, fromStatus: null, toStatus, actorRole: 'SYSTEM', actorId: null } as const);

  it('appends with metadata and reports event_seq as a string (BIGINT, never a JS number)', async () => {
    const sid = await insertSession(env.db);
    const ports = fakePorts();
    const seqs = await runTransition(env.db, ports, async (tx) => [
      await appendEvent(tx, { ...ev(sid, 'CART'), metadata: { event: 'UPDATE_CART', version: 2 } }),
      await appendEvent(tx, ev(sid, 'DETAILS')),
    ]);
    expect(seqs.every((s) => typeof s === 'string')).toBe(true);
    expect(BigInt(seqs[1]!)).toBe(BigInt(seqs[0]!) + 1n);
    const rows = await sql<{ to_status: string; metadata_json: unknown; txid: string }>`
      SELECT to_status, metadata_json, txid::text AS txid FROM order_state_events WHERE aggregate_id = ${sid} ORDER BY event_seq`.execute(env.db);
    expect(rows.rows.map((r) => r.to_status)).toEqual(['CART', 'DETAILS']);
    expect(rows.rows[0]?.metadata_json).toEqual({ event: 'UPDATE_CART', version: 2 });
    expect(rows.rows[0]?.txid).toBe(rows.rows[1]?.txid);
  });

  it('CLAUDE.md §5: metadata is allow-listed and refuses phone numbers / unknown keys', async () => {
    const sid = await insertSession(env.db);
    for (const metadata of [{ customer_phone: '+919848000002' }, { detail: 'call 9848000002' }, { detail: 'x'.repeat(200) }] as never[]) {
      await expect(runTransition(env.db, fakePorts(), (tx) => appendEvent(tx, { ...ev(sid, 'CART'), metadata }))).rejects.toThrow(/metadata/);
    }
  });

  it('nothing may lock after the event (event_seq is the last lock)', async () => {
    const sid = await insertSession(env.db);
    expect(await code(runTransition(env.db, fakePorts(), async (tx) => {
      await appendEvent(tx, ev(sid, 'CART'));
      await lockRows(tx, 'refund_ledger', [uuidv7()]);
    }))).toBe('LOCK_ORDER');
  });

  it('AT-01b: an event writer that started later waits for the earlier one to COMMIT, so event_seq follows commit order', async () => {
    const s1 = await insertSession(env.db);
    const s2 = await insertSession(env.db);
    const hold = deferred();
    let seqA = '';
    const a = runTransition(env.db, fakePorts(), async (tx) => { seqA = await appendEvent(tx, ev(s1, 'CART')); await hold.promise; });
    await new Promise((r) => setTimeout(r, 150));
    const b = runTransition(env.db, fakePorts(), (tx) => appendEvent(tx, ev(s2, 'CART')));
    expect(await stillPending(b)).toBe('pending');
    // While A is open, no reader can see B's row ahead of A's (B has not even drawn a sequence number yet).
    const visible = await sql<{ n: string }>`SELECT count(*) AS n FROM order_state_events WHERE aggregate_id IN (${s1}, ${s2})`.execute(env.db);
    expect(visible.rows[0]?.n).toBe('0');
    hold.resolve();
    await a;
    const seqB = await b;
    expect(BigInt(seqB)).toBeGreaterThan(BigInt(seqA));
  });
});

describe('Class A idempotency (C2:L300, BD-R12, BD-44)', () => {
  const claim = (key: string, requestHash = 'h1', actorId = 'staff-1') => ({ key, actorId, requestHash });

  it('first call runs and stores the response with a 24 h TTL; a repeat replays without running', async () => {
    const key = uuidv7();
    let runs = 0;
    const fn = async () => { runs++; return { code: 201, body: { ok: runs } }; };
    expect(await runClassA(env.db, fakePorts(), claim(key), fn)).toEqual({ code: 201, body: { ok: 1 }, replayed: false });
    expect(await runClassA(env.db, fakePorts(), claim(key), fn)).toEqual({ code: 201, body: { ok: 1 }, replayed: true });
    expect(runs).toBe(1);
    expect(await idemRow(env.db, key)).toMatchObject({ status: 'COMPLETED', response_code: 201, ttl_hours: IDEMPOTENCY_TTL_MS / 3_600_000 });
  });

  it('same key, different body or different actor → IDEMPOTENCY_HASH_MISMATCH', async () => {
    const key = uuidv7();
    await runClassA(env.db, fakePorts(), claim(key), async () => ({ code: 200, body: {} }));
    expect(await code(runClassA(env.db, fakePorts(), claim(key, 'h2'), async () => ({ code: 200, body: {} })))).toBe('IDEMPOTENCY_HASH_MISMATCH');
    expect(await code(runClassA(env.db, fakePorts(), claim(key, 'h1', 'staff-2'), async () => ({ code: 200, body: {} })))).toBe('IDEMPOTENCY_HASH_MISMATCH');
  });

  it('an expired key (past its 24 h TTL) is a fresh key again, whatever it stored', async () => {
    const key = uuidv7();
    await sql`INSERT INTO idempotency_keys (key, actor_id, request_hash, status, response_code, response_json, expires_at, created_at)
              VALUES (${key}, 'someone', 'old', 'COMPLETED', 200, '{}', now() - interval '1 second', now() - interval '25 hours')`.execute(env.db);
    expect(await runClassA(env.db, fakePorts(), claim(key), async () => ({ code: 201, body: { new: true } }))).toEqual({ code: 201, body: { new: true }, replayed: false });
    expect(await idemRow(env.db, key)).toMatchObject({ status: 'COMPLETED', response_code: 201, ttl_hours: 24 });
  });

  it('a failed mutation stores nothing: the retry runs again', async () => {
    const key = uuidv7();
    let runs = 0;
    await expect(runClassA(env.db, fakePorts(), claim(key), async () => { runs++; throw new GatewayError('VERSION_CONFLICT'); })).rejects.toThrow();
    expect(await idemRow(env.db, key)).toBeUndefined();
    await runClassA(env.db, fakePorts(), claim(key), async () => { runs++; return { code: 200, body: {} }; });
    expect(runs).toBe(2);
  });

  it('concurrent duplicates: the mutation runs once, the other request replays its response', async () => {
    const key = uuidv7();
    const hold = deferred();
    let runs = 0;
    const fn = async () => { runs++; await hold.promise; return { code: 201, body: { n: runs } }; };
    const first = runClassA(env.db, fakePorts(), claim(key), fn);
    await new Promise((r) => setTimeout(r, 150));
    const second = runClassA(env.db, fakePorts(), claim(key), fn);
    expect(await stillPending(second)).toBe('pending'); // waits on the key's unique index
    hold.resolve();
    expect(await first).toMatchObject({ replayed: false });
    expect(await second).toEqual({ code: 201, body: { n: 1 }, replayed: true });
    expect(runs).toBe(1);
  });
});

describe('Class B two-transaction protocol (C2:L301-308, BD-44)', () => {
  interface Intent { attemptId: string; reclaimed: boolean }
  const spec = (key: string, sid: string, outcome: () => Promise<ExternalOutcome<{ cf: string }>>, calls: string[], hash = 'hb') => ({
    claim: { key, actorId: 'cust', requestHash: hash },
    txn1: async (tx: Parameters<Parameters<typeof runTransition>[2]>[0], info: { reclaimed: boolean }): Promise<Intent> => {
      const existing = info.reclaimed
        ? (await sql<{ id: string }>`SELECT id FROM payment_attempts WHERE checkout_session_id = ${sid} AND status = 'INITIATED'`.execute(tx.trx)).rows[0]?.id
        : undefined;
      return { attemptId: existing ?? (await insertInitiatedAttempt(tx.trx, sid)), reclaimed: info.reclaimed };
    },
    call: async (i: Intent) => { calls.push(i.attemptId); return outcome(); },
    txn2: async (tx: Parameters<Parameters<typeof runTransition>[2]>[0], i: Intent, o: ExternalOutcome<{ cf: string }>) => {
      const to = o.kind === 'ok' ? 'PENDING' : o.kind === 'failed' ? 'FAILED' : 'INITIATED';
      await sql`UPDATE payment_attempts SET status = ${to} WHERE id = ${i.attemptId}`.execute(tx.trx);
      return o.kind === 'ok' ? { code: 201, body: { attempt_id: i.attemptId, cf: o.value.cf } } : { code: 502, body: { error: 'cf' } };
    },
  });

  it('2xx: Txn1 persists INITIATED before the call; Txn2 finalizes and COMPLETES the key; a repeat replays without calling', async () => {
    const sid = await insertSession(env.db);
    const key = uuidv7();
    const calls: string[] = [];
    const ok = spec(key, sid, async () => {
      const st = await sql<{ status: string }>`SELECT status FROM payment_attempts WHERE checkout_session_id = ${sid}`.execute(env.db);
      expect(st.rows.map((r) => r.status)).toEqual(['INITIATED']); // committed before the external call
      expect(await idemRow(env.db, key)).toMatchObject({ status: 'IN_PROGRESS', lease_active: true });
      return { kind: 'ok', value: { cf: 'cf_1' } };
    }, calls);
    const r = await runClassB(env.db, fakePorts(), ok);
    expect(r).toMatchObject({ code: 201, replayed: false });
    expect(await idemRow(env.db, key)).toMatchObject({ status: 'COMPLETED', response_code: 201, lease_active: null });
    expect(await runClassB(env.db, fakePorts(), ok)).toMatchObject({ code: 201, replayed: true });
    expect(calls).toHaveLength(1);
  });

  it('confirmed Cashfree error: attempt FAILED, key DELETED, so a retry with the same key runs again', async () => {
    const sid = await insertSession(env.db);
    const key = uuidv7();
    const calls: string[] = [];
    expect(await runClassB(env.db, fakePorts(), spec(key, sid, async () => ({ kind: 'failed', value: { http: 400 } }), calls))).toMatchObject({ code: 502, replayed: false });
    expect(await idemRow(env.db, key)).toBeUndefined();
    await runClassB(env.db, fakePorts(), spec(key, sid, async () => ({ kind: 'ok', value: { cf: 'x' } }), calls));
    expect(calls).toHaveLength(2);
  });

  it('ambiguous timeout (or a throwing call): GATEWAY_TIMEOUT_RETRY, attempt kept INITIATED, lease released; the retry reclaims and reuses the attempt', async () => {
    const sid = await insertSession(env.db);
    const key = uuidv7();
    const calls: string[] = [];
    expect(await code(runClassB(env.db, fakePorts(), spec(key, sid, async () => { throw new Error('ETIMEDOUT'); }, calls)))).toBe('GATEWAY_TIMEOUT_RETRY');
    expect(await idemRow(env.db, key)).toMatchObject({ status: 'IN_PROGRESS', lease_active: false });
    const r = await runClassB(env.db, fakePorts(), spec(key, sid, async () => ({ kind: 'ok', value: { cf: 'y' } }), calls));
    expect(r).toMatchObject({ code: 201 });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBe(calls[0]); // same attempt → same deterministic gateway_order_id
    const n = await sql<{ n: string }>`SELECT count(*) AS n FROM payment_attempts WHERE checkout_session_id = ${sid}`.execute(env.db);
    expect(n.rows[0]?.n).toBe('1');
  });

  it('an active lease answers IDEMPOTENCY_IN_PROGRESS (Retry-After 1) and never calls Cashfree twice', async () => {
    const sid = await insertSession(env.db);
    const key = uuidv7();
    const calls: string[] = [];
    const hold = deferred<ExternalOutcome<{ cf: string }>>();
    const first = runClassB(env.db, fakePorts(), spec(key, sid, () => hold.promise, calls));
    await new Promise((r) => setTimeout(r, 200));
    const err = await runClassB(env.db, fakePorts(), spec(key, sid, async () => ({ kind: 'ok', value: { cf: 'z' } }), calls)).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'IDEMPOTENCY_IN_PROGRESS', retryAfterS: 1 });
    hold.resolve({ kind: 'ok', value: { cf: 'w' } });
    await first;
    expect(calls).toHaveLength(1);
  });

  it('a stale lease is reclaimed only by the identical request; another body gets IDEMPOTENCY_HASH_MISMATCH', async () => {
    const sid = await insertSession(env.db);
    const key = uuidv7();
    await sql`INSERT INTO idempotency_keys (key, actor_id, request_hash, status, locked_until, expires_at)
              VALUES (${key}, 'cust', 'hb', 'IN_PROGRESS', now() - interval '1 second', now() + interval '1 day')`.execute(env.db);
    const calls: string[] = [];
    expect(await code(runClassB(env.db, fakePorts(), spec(key, sid, async () => ({ kind: 'ok', value: { cf: 'a' } }), calls, 'other')))).toBe('IDEMPOTENCY_HASH_MISMATCH');
    expect(calls).toHaveLength(0);
    await runClassB(env.db, fakePorts(), spec(key, sid, async () => ({ kind: 'ok', value: { cf: 'a' } }), calls));
    expect(calls).toHaveLength(1);
  });

  it('Txn1 refusing (guard failure) persists nothing and never calls Cashfree', async () => {
    const sid = await insertSession(env.db);
    const key = uuidv7();
    const calls: string[] = [];
    const s = spec(key, sid, async () => ({ kind: 'ok', value: { cf: 'a' } }), calls);
    expect(await code(runClassB(env.db, fakePorts(), { ...s, txn1: async () => { throw new GatewayError('STORE_CLOSED'); } }))).toBe('STORE_CLOSED');
    expect(calls).toHaveLength(0);
    expect(await idemRow(env.db, key)).toBeUndefined();
  });
});
