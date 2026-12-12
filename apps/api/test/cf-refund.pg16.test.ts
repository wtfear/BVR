// cf-refund worker and Cashfree's refund webhook on live PG16 (Slice 2.13b; C2 §7.1 L498, C1 SM6 L431-L433, BD-R11,
// BD-R16, BD-81). refund_id is fixed per payment, so asking twice can never pay a customer twice.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import { SSE_PAYLOAD_SCHEMAS } from '@bvr/contracts';
import { executeCommandInTx, type ExternalOutcome } from '@bvr/fsm';
import { ADMIN, AuthHarness, COUNTER, code, type Res } from './support/authHarness.js';
import { LUNCH, nextIp, placedOrder, runCmd } from './support/checkoutFlow.js';
import { MockCashfree, type CfRefund, type RefundInput } from '../src/adapters/cashfree.js';
import { startCfRefund } from '../src/workers/cfRefund.js';

class SpyCashfree extends MockCashfree {
  asked: RefundInput[] = [];
  looked = 0;
  override async createRefund(i: RefundInput): Promise<ExternalOutcome<CfRefund>> { this.asked.push(i); return super.createRefund(i); }
  override async getRefund(gid: string, rid: string) { this.looked++; return super.getRefund(gid, rid); }
}
interface Row extends Record<string, unknown> { status: string; cf: string | null; arn: string | null; by: string | null; why: string | null; speed: string; confirmed: boolean }

const h = new AuthHarness();
const published: Array<{ type: string; payload: Record<string, unknown> }> = [];
const ids: Record<string, string> = {};
let cf: SpyCashfree;
const UNKNOWN = { kind: 'unknown' } as const;
const DUPLICATE = (refundId: string) => ({ kind: 'ok', value: { cfRefundId: null, refundId, status: null, duplicate: true } }) as const;

const run = (refundId: string, o: { attempt?: number; look?: boolean } = {}) => h.t.app.runRefundJob({ refundId, ...o });
const row = async (rid: string) => (await h.q<Row>(`SELECT status, cf_refund_id AS cf, refund_arn AS arn, initiated_by::text AS by, failure_reason AS why, refund_speed AS speed,
  confirmed_at IS NOT NULL AS confirmed FROM refund_ledger WHERE id = $1`, [rid])).rows[0]!;
const path = async (rid: string) => (await h.q<{ s: string }>(`SELECT to_status AS s FROM order_state_events WHERE aggregate = 'refund' AND aggregate_id = $1 ORDER BY event_seq`, [rid])).rows.map((r) => r.s);
const jobs = () => h.jobs.filter((j) => j.queue === 'cf-refund');
const alerts = (rid: string) => published.filter((e) => e.type === 'STAFF_ALERT' && e.payload['refund_id'] === rid).map((e) => SSE_PAYLOAD_SCHEMAS.STAFF_ALERT.parse(e.payload));

interface Due { rid: string; refundId: string; gid: string; total: number; order: string }
/** A paid order the Counter rejects: one REFUND_DUE. */
async function due(): Promise<Due> {
  const p = await placedOrder(h);
  await runCmd(h, { machine: 'order', id: p.order, event: 'COUNTER_REJECT', actor: 'COUNTER', actorId: ids[COUNTER]!, facts: { reason: 'Closing early' } });
  const r = (await h.q<{ id: string; refund_id: string }>('SELECT id::text AS id, refund_id FROM refund_ledger WHERE order_id = $1', [p.order])).rows[0]!;
  h.jobs.length = 0;
  return { rid: r.id, refundId: r.refund_id, gid: p.gid, total: p.total, order: p.order };
}

/** A REFUND_STATUS_WEBHOOK as Cashfree sends it: cf_refund_id is a number here, the amount has its decimals. */
function hook(d: Pick<Due, 'refundId' | 'gid' | 'total'>, status: string, o: { type?: string; ts?: number; sig?: string; paise?: number; gid?: string; refundId?: string } = {}): Promise<Res> {
  const raw = `{"data":{"refund":{"cf_refund_id":11325632,"cf_payment_id":789727431,"refund_id":"${o.refundId ?? d.refundId}","order_id":"${o.gid ?? d.gid}",`
    + `"refund_amount":${((o.paise ?? d.total) / 100).toFixed(2)},"refund_currency":"INR","entity":"Refund","refund_type":"MERCHANT_INITIATED","refund_arn":"205907014017",`
    + `"refund_status":"${status}","status_description":"x","created_at":"2026-12-11T13:05:00+05:30","refund_note":"x"}},"event_time":"2026-12-11T13:06:00+05:30","type":"${o.type ?? 'REFUND_STATUS_WEBHOOK'}"}`;
  const ts = String(o.ts ?? h.clock);
  return h.t.app.inject({ method: 'POST', url: '/api/webhooks/cashfree', payload: raw, headers: { 'content-type': 'application/json', 'x-real-ip': nextIp(), 'x-webhook-timestamp': ts,
    'x-webhook-signature': o.sig ?? createHmac('sha256', h.config.CASHFREE_CLIENT_SECRET).update(ts + raw).digest('base64') } });
}

beforeAll(async () => {
  await h.setup();
  for (const p of [ADMIN, COUNTER]) ids[p] = (await h.staffRow(p)).id;
}, 120_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => {
  h.clock = LUNCH;
  cf = new SpyCashfree();
  h.adapters = { cashfree: cf };
  h.extra = { staffEvents: { publish: (type, payload) => { published.push({ type, payload: payload as Record<string, unknown> }); } } };
  published.length = 0;
  h.jobs.length = 0;
  await h.restart();
});

describe('asking Cashfree (C1:L431, L433)', () => {
  it('accepted: REFUND_INITIATED with Cashfree\'s id, two later looks are queued, and a look settles it if the webhook never comes', async () => {
    const d = await due();
    expect(await run(d.refundId)).toBe('REFUND_INITIATED');
    expect(cf.asked).toEqual([{ gatewayOrderId: d.gid, refundId: d.refundId, amountPaise: d.total, speed: 'STANDARD', note: expect.any(String) }]);
    expect(await row(d.rid)).toMatchObject({ status: 'REFUND_INITIATED', cf: expect.stringMatching(/^mock_rf_/), by: null });
    expect(jobs()).toEqual([3600, 86_400].map((s) => ({ queue: 'cf-refund', data: { refundId: d.refundId, look: true }, opts: { singletonKey: `refund:${d.refundId}:look:${s}`, startAfter: s } })));

    expect(await run(d.refundId, { look: true })).toBe('REFUND_INITIATED'); // still PENDING at Cashfree
    cf.next('getRefund', UNKNOWN);
    expect(await run(d.refundId, { look: true })).toBe('REFUND_INITIATED');
    cf.setRefundStatus(d.refundId, 'SUCCESS');
    expect(await run(d.refundId, { look: true })).toBe('REFUND_CONFIRMED');
    expect(await row(d.rid)).toMatchObject({ arn: expect.any(String), confirmed: true });
    expect(await run(d.refundId)).toBe('REFUND_CONFIRMED');
    expect(cf.asked).toHaveLength(1);
    expect(await path(d.rid)).toEqual(['REFUND_DUE', 'REFUND_INITIATED', 'REFUND_CONFIRMED']);
    expect([await run('rf_' + '0'.repeat(32)), alerts(d.rid)]).toEqual(['NONE', []]);
  });

  it('no answer: asked again after 30 s, 2 min and 10 min, then REFUND_FAILED with one alert; a look never re-opens a failed refund', async () => {
    const d = await due();
    for (const [attempt, wait] of [[0, 30], [1, 120], [2, 600]] as const) {
      cf.next('createRefund', UNKNOWN);
      h.jobs.length = 0;
      expect(await run(d.refundId, attempt === 0 ? {} : { attempt })).toBe('REFUND_DUE');
      expect(jobs()).toEqual([{ queue: 'cf-refund', data: { refundId: d.refundId, attempt: attempt + 1 }, opts: { singletonKey: `refund:${d.refundId}`, startAfter: wait } }]);
    }
    expect(alerts(d.rid)).toEqual([]);
    cf.next('createRefund', UNKNOWN);
    expect(await run(d.refundId, { attempt: 3 })).toBe('REFUND_FAILED');
    expect((await row(d.rid)).why).toBe('CASHFREE_NO_ANSWER');
    expect(alerts(d.rid)).toEqual([{ kind: 'REFUND_FAILED', order_id: d.order, display_code: expect.stringMatching(/^NLG-/), refund_id: d.rid, since: new Date(LUNCH).toISOString() }]);
    expect(await run(d.refundId, { look: true })).toBe('REFUND_FAILED');
    expect(cf.asked).toHaveLength(4);
    expect(await run(d.refundId)).toBe('REFUND_INITIATED'); // REFUND_FAILED is open: asking again is allowed (C1:L431)
  });

  it('refused: REFUND_FAILED at once with Cashfree\'s reason; an Admin\'s INSTANT refund stays theirs when the worker finishes it', async () => {
    const d = await due();
    await h.q(`UPDATE refund_ledger SET refund_speed = 'INSTANT', initiated_by = $2 WHERE id = $1`, [d.rid, ids[ADMIN]]);
    cf.next('createRefund', { kind: 'failed', value: { status: 400, code: 'insufficient_balance' } });
    expect(await run(d.refundId)).toBe('REFUND_FAILED');
    expect(await row(d.rid)).toMatchObject({ why: 'CASHFREE_400_INSUFFICIENT_BALANCE', speed: 'INSTANT', by: ids[ADMIN] });
    expect(alerts(d.rid)).toHaveLength(1);
    await h.q(`UPDATE staff_users SET role = 'COUNTER' WHERE id = $1`, [ids[ADMIN]]); // no longer an Admin: the choice was theirs when they made it
    try { expect(await run(d.refundId)).toBe('REFUND_INITIATED'); } finally { await h.q(`UPDATE staff_users SET role = 'ADMIN' WHERE id = $1`, [ids[ADMIN]]); }
    expect(await row(d.rid)).toMatchObject({ speed: 'INSTANT', by: ids[ADMIN] });
    expect(cf.asked.map((a) => a.speed)).toEqual(['INSTANT', 'INSTANT']);
  });

  it.each([
    { name: 'still pending', look: { status: 'PENDING', arn: null }, want: 'REFUND_INITIATED', cf: 'cf-9', path: ['REFUND_INITIATED'] },
    { name: 'already paid back', look: { status: 'SUCCESS', arn: 'ARN9' }, want: 'REFUND_CONFIRMED', cf: 'cf-9', path: ['REFUND_INITIATED', 'REFUND_CONFIRMED'] },
    { name: 'cancelled since', look: { status: 'CANCELLED', arn: null }, want: 'REFUND_FAILED', cf: 'cf-9', path: ['REFUND_INITIATED', 'REFUND_FAILED'] },
    { name: 'cannot be read now', look: null, want: 'REFUND_INITIATED', cf: null, path: ['REFUND_INITIATED'] },
  ])('409 is success (C2:L498), and Cashfree\'s own record says how far it got: $name', async (c) => {
    const d = await due();
    const cfId = c.cf === null ? null : `${c.cf}-${randomUUID().slice(0, 8)}`;
    cf.next('createRefund', DUPLICATE(d.refundId));
    cf.next('getRefund', c.look === null ? UNKNOWN : { kind: 'ok', value: { cfRefundId: cfId, refundId: d.refundId, ...c.look } });
    expect(await run(d.refundId)).toBe(c.want);
    expect((await row(d.rid)).cf).toBe(cfId);
    expect((await path(d.rid)).slice(1)).toEqual(c.path);
    expect(alerts(d.rid)).toHaveLength(c.want === 'REFUND_FAILED' ? 1 : 0);
  });

  it('the pg-boss handler passes refundId, attempt and look on, and drops malformed data', async () => {
    const seen: unknown[] = [];
    let handler: (jobs: Array<{ data: unknown }>) => Promise<unknown> = async () => undefined;
    await startCfRefund({ work: async (name, _o, fn) => { expect(name).toBe('cf-refund'); handler = fn; return 'w'; } }, async (j) => { seen.push(j); });
    await handler([{ data: null }, { data: { refundId: 5 } }, { data: { refundId: 'a', attempt: -1 } }, { data: { refundId: 'b', attempt: 2 } }, { data: { refundId: 'c', look: true } }]);
    expect(seen).toEqual([{ refundId: 'a', attempt: 0, look: false }, { refundId: 'b', attempt: 2, look: false }, { refundId: 'c', attempt: 0, look: true }]);
  });
});

describe('REFUND_STATUS_WEBHOOK on #80 (C1:L432-L433)', () => {
  it('SUCCESS confirms once with the bank reference, even for a row our own transaction left REFUND_DUE; repeats and races change nothing', async () => {
    const [sent, unsent] = [await due(), await due()];
    await run(sent.refundId);
    const rs = await Promise.all([hook(sent, 'SUCCESS'), hook(sent, 'SUCCESS'), hook(sent, 'SUCCESS'), run(sent.refundId, { look: true }).then(() => null)]);
    for (const r of rs) if (r) expect([r.statusCode, r.json()]).toEqual([200, { ok: true }]);
    expect(await row(sent.rid)).toMatchObject({ status: 'REFUND_CONFIRMED', arn: '205907014017', confirmed: true });
    expect((await path(sent.rid)).filter((s) => s === 'REFUND_CONFIRMED')).toHaveLength(1);

    expect((await hook(unsent, 'SUCCESS')).statusCode).toBe(200);
    expect(await row(unsent.rid)).toMatchObject({ status: 'REFUND_CONFIRMED', cf: '11325632', arn: '205907014017' });
    expect(await path(unsent.rid)).toEqual(['REFUND_DUE', 'REFUND_INITIATED', 'REFUND_CONFIRMED']);
    expect((await hook(unsent, 'CANCELLED')).statusCode).toBe(200); // closed: nothing can re-open it
    expect((await row(unsent.rid)).status).toBe('REFUND_CONFIRMED');
    await h.q('UPDATE refund_ledger SET cf_refund_id = NULL WHERE id = $1', [unsent.rid]); // the fixture's id is the same for every test

    const moved = await due(); // the worker finishes between the webhook's read and its locks
    const deps = h.t.app.commandDeps;
    deps.execInTx = async (...a) => {
      delete deps.execInTx;
      expect(await run(moved.refundId)).toBe('REFUND_INITIATED');
      return executeCommandInTx(...a);
    };
    expect((await hook(moved, 'SUCCESS')).statusCode).toBe(200);
    expect(await path(moved.rid)).toEqual(['REFUND_DUE', 'REFUND_INITIATED', 'REFUND_CONFIRMED']);
  });

  it('CANCELLED fails the refund and tells the Counter; PENDING, an unknown refund, another amount or another order change nothing', async () => {
    const d = await due();
    await run(d.refundId);
    for (const r of [await hook(d, 'PENDING'), await hook(d, 'ONHOLD'), await hook(d, 'SUCCESS', { paise: d.total - 100 }), await hook(d, 'SUCCESS', { gid: 'CS-other-ATT1' }),
      await hook(d, 'SUCCESS', { refundId: 'made_in_dashboard_1' }), await hook(d, 'SUCCESS', { type: 'AUTO_REFUND_STATUS_WEBHOOK' })]) expect([r.statusCode, r.json()]).toEqual([200, { ok: true }]);
    expect((await hook(d, 'SUCCESS', { sig: 'x'.repeat(44) })).statusCode).toBe(401);
    expect((await row(d.rid)).status).toBe('REFUND_INITIATED');
    const errors = h.t.logs.filter((l) => (JSON.parse(l) as { level: number }).level >= 50).join('\n');
    for (const w of ['does not match', 'auto refund']) expect(errors).toContain(w); // money moved in a way we did not ask for
    expect((await hook(d, 'CANCELLED')).statusCode).toBe(200);
    expect(await row(d.rid)).toMatchObject({ status: 'REFUND_FAILED', why: 'CASHFREE_CANCELLED' });
    expect(alerts(d.rid)).toHaveLength(1);
  });

  it('older than five minutes: Cashfree\'s live record decides, and if it cannot be read the webhook is retried (C2:L508)', async () => {
    const d = await due();
    await run(d.refundId);
    const old = { ts: LUNCH - 301_000 };
    cf.next('getRefund', UNKNOWN);
    expect(code(await hook(d, 'SUCCESS', old))).toBe('SERVICE_UNAVAILABLE');
    expect((await hook(d, 'SUCCESS', old)).statusCode).toBe(200); // Cashfree says PENDING: the replay is not believed
    expect((await row(d.rid)).status).toBe('REFUND_INITIATED');
    cf.setRefundStatus(d.refundId, 'SUCCESS');
    expect((await hook(d, 'SUCCESS', old)).statusCode).toBe(200);
    expect((await row(d.rid)).status).toBe('REFUND_CONFIRMED');
    const looks = cf.looked;
    expect((await hook(d, 'SUCCESS', old)).statusCode).toBe(200);
    expect(cf.looked).toBe(looks); // a replay of a handled event costs no Cashfree call
  });
});
