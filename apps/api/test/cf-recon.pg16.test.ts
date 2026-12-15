// cf-recon worker and the #12 live sync on live PG16 (Slice 2.7; C2 §7.1 L497, C1:L225-L232, Invariant 2; BD-69).
// Recon trusts only Cashfree's own GET answers: PAID + a SUCCESS payment → RECON_PAID (C1:L227); EXPIRED or
// TERMINATED after the attempt's own expiry → ATTEMPT_EXPIRY_TIMER with cfConfirmsNotPaid (C1:L232); an
// INITIATED attempt left by an ambiguous create is settled by whether Cashfree has the order (BD-44d).
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { issueStatusToken } from '@bvr/fsm';
import type { ExternalOutcome } from '@bvr/fsm';
import { AuthHarness, RIDER, code } from './support/authHarness.js';
import { LUNCH, prepaidAttempt, nextIp, post, type Prepaid } from './support/checkoutFlow.js';
import { jsonHeaders } from './support/app.js';
import { MockCashfree, type CfOrder, type CfPayment } from '../src/adapters/cashfree.js';
import { startCfRecon, type ReconResult } from '../src/workers/cfRecon.js';

class SpyCashfree extends MockCashfree {
  calls: string[] = [];
  override async getOrder(id: string): Promise<ExternalOutcome<CfOrder>> { this.calls.push(`getOrder:${id}`); return super.getOrder(id); }
  override async getPayments(id: string): Promise<ExternalOutcome<CfPayment[]>> { this.calls.push(`getPayments:${id}`); return super.getPayments(id); }
}

const h = new AuthHarness();
let cf: SpyCashfree;
const status = async (aid: string) => (await h.q<{ status: string }>('SELECT status FROM payment_attempts WHERE id = $1', [aid])).rows[0]!.status;
const recon = (aid: string): Promise<ReconResult> => h.t.app.reconcileAttempt(aid);
const keys = () => h.t.app.commandDeps.exec.keys;

beforeAll(async () => { await h.setup(); await h.q("UPDATE staff_users SET pin_changed_at = now() WHERE role = 'DELIVERY_BOY'"); }, 120_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => {
  h.clock = LUNCH;
  cf = new SpyCashfree();
  h.adapters = { cashfree: cf };
  h.jobs.length = 0;
  await h.restart();
});
async function pending(): Promise<Prepaid> { const p = await prepaidAttempt(h); cf.calls.length = 0; return p; }

describe('schedule (C2:L497)', () => {
  it('a prepaid attempt queues recon at +2, +5, +12, +21 and +27 min (BD-109) with singleton keys recon:{attemptId}:{step}', async () => {
    const p = await prepaidAttempt(h);
    expect(h.jobs.filter((j) => j.queue === 'cf-recon')).toEqual([1, 2, 3, 4, 5].map((step, i) => ({
      queue: 'cf-recon', data: { attemptId: p.aid, step }, opts: { singletonKey: `recon:${p.aid}:${step}`, startAfter: [120, 300, 720, 1260, 1620][i] },
    })));
  });
});

describe('reconcileAttempt', () => {
  it('Cashfree PAID: RECON_PAID with the SUCCESS payment\'s id, UTR and rail; the order is created once', async () => {
    const p = await pending();
    cf.markPaid(p.gid);
    expect(await recon(p.aid)).toBe('CAPTURED');
    expect(cf.calls).toEqual([`getOrder:${p.gid}`, `getPayments:${p.gid}`]);
    expect((await h.q('SELECT status, cf_payment_id IS NOT NULL AS has_id, utr IS NOT NULL AS has_utr, payment_rail FROM payment_attempts WHERE id = $1', [p.aid])).rows[0])
      .toEqual({ status: 'CAPTURED', has_id: true, has_utr: true, payment_rail: 'UPI' });
    expect((await h.q('SELECT 1 FROM orders WHERE checkout_session_id = $1', [p.sid])).rows).toHaveLength(1);
    expect(await recon(p.aid)).toBe('TERMINAL'); // a second step finds it captured and calls nothing
    expect(cf.calls).toHaveLength(2);
  });

  it('PAID but the SUCCESS payment amount differs: no capture (Invariant 4)', async () => {
    const p = await pending();
    cf.markPaid(p.gid, p.total - 100);
    expect(await recon(p.aid)).toBe('REFUSED');
    expect(await status(p.aid)).toBe('PENDING');
  });

  it('Cashfree ACTIVE: nothing changes', async () => {
    const p = await pending();
    expect(await recon(p.aid)).toBe('UNCHANGED');
    expect(await status(p.aid)).toBe('PENDING');
  });

  it('Cashfree EXPIRED after the attempt expiry: EXPIRED (C1:L232); before the expiry it waits', async () => {
    const p = await pending();
    cf.setStatus(p.gid, 'EXPIRED');
    expect(await recon(p.aid)).toBe('UNCHANGED'); // the attempt's own 22 min has not passed (database clock)
    await h.q("UPDATE payment_attempts SET expires_at = now() - interval '1 second' WHERE id = $1", [p.aid]);
    expect(await recon(p.aid)).toBe('EXPIRED');
    expect(await status(p.aid)).toBe('EXPIRED');
  });

  it('expiry never happens while Cashfree reports PAID or cannot be reached', async () => {
    const p = await pending();
    await h.q("UPDATE payment_attempts SET expires_at = now() - interval '1 second' WHERE id = $1", [p.aid]);
    cf.next('getOrder', { kind: 'unknown' });
    expect(await recon(p.aid)).toBe('UNKNOWN');
    expect(await status(p.aid)).toBe('PENDING');
  });

  it('an INITIATED attempt from an ambiguous create: PAID at Cashfree → PENDING, then captured; Cashfree 404 → FAILED', async () => {
    const a = await pending();
    cf.markPaid(a.gid);
    await h.q("UPDATE payment_attempts SET status = 'INITIATED' WHERE id = $1", [a.aid]); // fixture: the create's Txn 2 never ran
    expect(await recon(a.aid)).toBe('PENDING');
    expect(await status(a.aid)).toBe('PENDING');
    expect(await recon(a.aid)).toBe('CAPTURED');
    const b = await pending();
    await h.q("UPDATE payment_attempts SET status = 'INITIATED' WHERE id = $1", [b.aid]);
    cf.forget(b.gid);
    expect(await recon(b.aid)).toBe('FAILED');
    expect(await status(b.aid)).toBe('FAILED');
  });

  it('PAID after termination was requested is left to Cashfree\'s late webhook (C1:L233): no payments call, no change', async () => {
    const p = await pending();
    await h.q("UPDATE payment_attempts SET status = 'TERMINATION_PENDING' WHERE id = $1", [p.aid]);
    cf.markPaid(p.gid);
    expect(await recon(p.aid)).toBe('UNCHANGED');
    expect(cf.calls).toEqual([`getOrder:${p.gid}`]);
    expect(await status(p.aid)).toBe('TERMINATION_PENDING');
  });

  it('INITIATED and still ACTIVE at Cashfree: left for #8 to resume (nobody holds its payment session, BD-73); past its expiry → PENDING', async () => {
    const p = await pending();
    await h.q("UPDATE payment_attempts SET status = 'INITIATED' WHERE id = $1", [p.aid]);
    expect(await recon(p.aid)).toBe('UNCHANGED');
    expect(await status(p.aid)).toBe('INITIATED');
    await h.q("UPDATE payment_attempts SET expires_at = now() - interval '1 second' WHERE id = $1", [p.aid]);
    expect(await recon(p.aid)).toBe('PENDING');
  });

  it('INITIATED and Cashfree unreachable or answering 5xx-like failures: stays INITIATED (only a definite 404 fails it)', async () => {
    const p = await pending();
    await h.q("UPDATE payment_attempts SET status = 'INITIATED' WHERE id = $1", [p.aid]);
    cf.next('getOrder', { kind: 'unknown' });
    expect(await recon(p.aid)).toBe('UNKNOWN');
    cf.next('getOrder', { kind: 'failed', value: { status: 401, code: 'authentication_failed' } });
    expect(await recon(p.aid)).toBe('UNKNOWN');
    expect(await status(p.aid)).toBe('INITIATED');
  });

  it('a terminal or unknown attempt makes no Cashfree call', async () => {
    const p = await pending();
    await h.q("UPDATE payment_attempts SET status = 'FAILED' WHERE id = $1", [p.aid]);
    expect(await recon(p.aid)).toBe('TERMINAL');
    expect(await recon(randomUUID())).toBe('TERMINAL');
    expect(cf.calls).toEqual([]);
  });
});

describe('worker wiring (pg-boss 12)', () => {
  it('works the cf-recon queue with C2 concurrency 2 / poll 5 s and reconciles each job\'s attempt', async () => {
    const p = await pending();
    cf.markPaid(p.gid);
    const seen: Array<{ name: string; opts: unknown }> = [];
    let handler: ((jobs: Array<{ data: unknown }>) => Promise<unknown>) | undefined;
    await startCfRecon({ work: async (name: string, opts: unknown, fn: typeof handler) => { seen.push({ name, opts }); handler = fn; return 'w1'; } },
      (aid) => h.t.app.reconcileAttempt(aid));
    expect(seen).toEqual([{ name: 'cf-recon', opts: { localConcurrency: 2, pollingIntervalSeconds: 5 } }]);
    await handler!([{ data: { attemptId: p.aid, step: 1 } }, { data: { attemptId: 'not-a-uuid', step: 1 } }]);
    expect(await status(p.aid)).toBe('CAPTURED');
  });
});

describe('#12 live sync (BD-68 h → BD-69)', () => {
  const poll = (aid: string, cookies: Record<string, string>) => h.t.app.inject({ method: 'POST', url: `/api/payments/${aid}/poll-cashfree`, payload: {}, cookies,
    headers: { ...jsonHeaders, 'x-real-ip': nextIp() } });

  it('a non-terminal attempt is synced with Cashfree before answering: PAID → CAPTURED with order_id and status_token', async () => {
    const p = await pending();
    expect((await poll(p.aid, { ngr_order_sess: p.orderSess })).json()).toEqual({ attempt_status: 'PENDING' });
    expect(cf.calls).toEqual([`getOrder:${p.gid}`]);
    cf.markPaid(p.gid);
    const r = (await poll(p.aid, { ngr_order_sess: p.orderSess })).json() as { attempt_status: string; order_id: string; status_token: string };
    expect(r.attempt_status).toBe('CAPTURED');
    expect(r.status_token).toBe(issueStatusToken(keys(), r.order_id).token);
  });

  it('ownership is checked before any Cashfree call; a terminal attempt is answered from the database', async () => {
    const p = await pending();
    const other = await prepaidAttempt(h);
    cf.calls.length = 0;
    expect(code(await poll(p.aid, { ngr_order_sess: other.orderSess }))).toBe('NOT_FOUND');
    expect(code(await poll(p.aid, {}))).toBe('UNAUTHENTICATED');
    expect(cf.calls).toEqual([]);
    await h.q("UPDATE payment_attempts SET status = 'FAILED' WHERE id = $1", [p.aid]);
    expect((await poll(p.aid, { ngr_order_sess: p.orderSess })).json()).toEqual({ attempt_status: 'FAILED' });
    expect(cf.calls).toEqual([]);
  });

  it('Cashfree unreachable: the database answer, never an error', async () => {
    const p = await pending();
    cf.next('getOrder', { kind: 'unknown' });
    const r = await poll(p.aid, { ngr_order_sess: p.orderSess });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ attempt_status: 'PENDING' });
  });

  it('staff may poll any attempt (rider at the door)', async () => {
    const p = await pending();
    const rider = await h.session(RIDER);
    const r = await h.t.app.inject({ method: 'POST', url: `/api/payments/${p.aid}/poll-cashfree`, payload: {}, cookies: { ngr_staff_at: rider.at }, headers: { ...jsonHeaders, 'x-real-ip': nextIp() } });
    expect(r.statusCode).toBe(200);
    void post;
  });
});
