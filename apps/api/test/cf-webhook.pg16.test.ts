// POST /api/webhooks/cashfree (#80) on live PG16 (Slice 2.7; C2 §7.2 L505-L510, API:L227, AT-11 part, RT-18a,
// RT-11a, Invariants 2 and 4; BD-69). Cashfree signs Base64(HMAC-SHA256(client secret, x-webhook-timestamp +
// raw body)); the timestamp is in milliseconds. Bodies are sent as exact text so "430.00" survives to the HMAC.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { AuthHarness, code, type Res } from './support/authHarness.js';
import { LUNCH, prepaidAttempt, newPhone, nextIp, type Prepaid } from './support/checkoutFlow.js';
import { MockCashfree, type CfOrder, type CfPayment } from '../src/adapters/cashfree.js';
import { SSE_PAYLOAD_SCHEMAS } from '@bvr/contracts';
import type { ExternalOutcome } from '@bvr/fsm';

class SpyCashfree extends MockCashfree {
  calls: string[] = [];
  override async getOrder(id: string): Promise<ExternalOutcome<CfOrder>> { this.calls.push(`getOrder:${id}`); return super.getOrder(id); }
  override async getPayments(id: string): Promise<ExternalOutcome<CfPayment[]>> { this.calls.push(`getPayments:${id}`); return super.getPayments(id); }
}

const h = new AuthHarness();
let cf: SpyCashfree;
const MIN = 60_000;
const secret = () => h.config.CASHFREE_CLIENT_SECRET;
const rupees = (paise: number) => (paise / 100).toFixed(2); // keeps "430.00", as Cashfree sends it

type Kind = 'PAYMENT_SUCCESS_WEBHOOK' | 'PAYMENT_FAILED_WEBHOOK' | 'PAYMENT_USER_DROPPED_WEBHOOK';
const STATUS: Record<Kind, string> = { PAYMENT_SUCCESS_WEBHOOK: 'SUCCESS', PAYMENT_FAILED_WEBHOOK: 'FAILED', PAYMENT_USER_DROPPED_WEBHOOK: 'USER_DROPPED' };
let paySeq = 0;
/** A 2026-01-01 payment webhook body, as raw text with the amount's decimals intact. */
function body(kind: Kind, gid: string, paise: number, o: { cfPaymentId?: string; group?: string; bankRef?: string } = {}): string {
  const cfp = o.cfPaymentId ?? `5114${String(++paySeq).padStart(12, '0')}`;
  return `{"data":{"order":{"order_id":"${gid}","order_amount":${rupees(paise)},"order_currency":"INR","order_tags":null},`
    + `"payment":{"cf_payment_id":"${cfp}","payment_status":"${STATUS[kind]}","payment_amount":${rupees(paise)},"payment_currency":"INR",`
    + `"payment_message":"${kind === 'PAYMENT_FAILED_WEBHOOK' ? 'Transaction declined by bank' : 'Transaction successful'}",`
    + `"payment_time":"2026-12-11T13:05:00+05:30","bank_reference":"${o.bankRef ?? '412345678901'}","auth_id":null,`
    + `"payment_method":{"upi":{"channel":"collect","upi_id":"x@ybl"}},"payment_group":"${o.group ?? 'upi'}"},`
    + `"customer_details":{"customer_name":null,"customer_id":"c1","customer_email":null,"customer_phone":"9999999999"}},`
    + `"event_time":"2026-12-11T13:05:01+05:30","type":"${kind}"}`;
}
const sign = (ts: string, raw: string, key = secret()) => createHmac('sha256', key).update(ts + raw).digest('base64');

function send(raw: string, o: { ts?: number; sig?: string | null; tsHeader?: string | null } = {}): Promise<Res> {
  const ts = o.tsHeader === undefined ? String(o.ts ?? h.clock) : o.tsHeader;
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-real-ip': nextIp(), 'x-webhook-version': '2026-01-01' };
  if (ts !== null) headers['x-webhook-timestamp'] = ts;
  const sig = o.sig === undefined ? sign(ts ?? '', raw) : o.sig;
  if (sig !== null) headers['x-webhook-signature'] = sig;
  return h.t.app.inject({ method: 'POST', url: '/api/webhooks/cashfree', headers, payload: raw });
}
const one = async <R extends Record<string, unknown>>(sql: string, v: unknown[] = []) => (await h.q<R>(sql, v)).rows[0];
const attempt = (id: string) => one<{ status: string; cf_payment_id: string | null; utr: string | null; payment_rail: string | null }>(
  'SELECT status, cf_payment_id, utr, payment_rail FROM payment_attempts WHERE id = $1', [id]);
const orders = async (sid: string) => (await h.q<{ id: string; status: string }>('SELECT id::text AS id, status FROM orders WHERE checkout_session_id = $1', [sid])).rows;
const hooks = async () => Number((await one<{ n: string }>(`SELECT count(*)::text AS n FROM webhook_events WHERE provider = 'CASHFREE'`))!.n);

beforeAll(async () => { await h.setup(); }, 120_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => {
  h.clock = LUNCH;
  cf = new SpyCashfree();
  h.adapters = { cashfree: cf };
  await h.restart();
});

async function pending(): Promise<Prepaid> { const p = await prepaidAttempt(h); cf.calls.length = 0; return p; }

describe('signature (C2:L506, N-11 closed by BD-69)', () => {
  it('a bad, missing, hex-encoded or other-key signature is 401 INVALID_SIGNATURE and writes nothing', async () => {
    const p = await pending();
    const raw = body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total);
    const ts = String(h.clock);
    const before = await hooks();
    for (const r of [
      await send(raw, { sig: sign(ts, raw).replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) }),
      await send(raw, { sig: null }),
      await send(raw, { tsHeader: null }),
      await send(raw, { sig: createHmac('sha256', secret()).update(ts + raw).digest('hex') }),
      await send(raw, { sig: sign(ts, raw, 'some-other-secret') }),
      await send(raw, { sig: sign(ts, raw.replace(rupees(p.total), rupees(p.total + 100))) }), // signed a different body
      await send(raw, { tsHeader: 'yesterday', sig: sign('yesterday', raw) }),
    ]) { expect(r.statusCode).toBe(401); expect(code(r)).toBe('INVALID_SIGNATURE'); }
    expect(await hooks()).toBe(before);
    expect((await attempt(p.aid))!.status).toBe('PENDING');
    expect(cf.calls).toEqual([]);
  });

  it('the signature covers the exact raw bytes: "430.00" verifies, and is never re-serialised to 430', async () => {
    const p = await pending();
    const raw = body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total);
    expect(raw).toContain(`"payment_amount":${rupees(p.total)}`);
    expect(rupees(p.total)).toMatch(/\.00$/);
    expect((await send(raw)).statusCode).toBe(200);
  });

  it('is signed with CASHFREE_CLIENT_SECRET: the app no longer reads a separate webhook secret (BD-69 a)', () => {
    expect(Object.keys(h.config)).not.toContain('CASHFREE_WEBHOOK_SECRET');
  });
});

describe('capture (C1:L227, Invariant 4)', () => {
  it('a fresh success creates the order once, stores payment id, UTR and rail, and answers 200 { ok: true }', async () => {
    const p = await pending();
    const r = await send(body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total, { cfPaymentId: '5114000000099001', bankRef: '512398765432' }));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true });
    expect(await attempt(p.aid)).toEqual({ status: 'CAPTURED', cf_payment_id: '5114000000099001', utr: '512398765432', payment_rail: 'UPI' });
    const o = await orders(p.sid);
    expect(o).toHaveLength(1);
    expect(await one('SELECT payment_mode, gst_mode, total_paise FROM orders WHERE id = $1', [o[0]!.id])).toEqual({ payment_mode: 'PREPAID', gst_mode: 'INCLUSIVE', total_paise: p.total });
    expect(await one(`SELECT event_type FROM webhook_events WHERE provider = 'CASHFREE' AND event_id = $1`, [`PAYMENT_SUCCESS_WEBHOOK:${p.gid}:5114000000099001`]))
      .toEqual({ event_type: 'PAYMENT_SUCCESS_WEBHOOK' });
    // the customer's ngr_order_sess now names the order (bound after commit; readers also join on the session)
    expect(await one('SELECT order_id::text AS o FROM order_view_sessions WHERE checkout_session_id = $1 LIMIT 1', [p.sid])).toEqual({ o: o[0]!.id });
    expect(cf.calls).toEqual([]); // a fresh webhook needs no Cashfree call
  });

  it('a duplicate delivery (new timestamp and signature, same payload) answers 200 with 0 Cashfree calls and no second order (RT-18a, AT-11: 5 replays)', async () => {
    const p = await pending();
    const raw = body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total);
    const first = h.clock;
    expect((await send(raw, { ts: first })).statusCode).toBe(200);
    const n = await hooks();
    h.clock += 10 * MIN; // Cashfree's retry 10 min later, with the original (now stale) timestamp
    for (let i = 0; i < 5; i++) expect((await send(raw, { ts: first })).statusCode).toBe(200); // AT-11: 5 replays, 10 min old
    expect(await send(raw, { ts: h.clock })).toMatchObject({ statusCode: 200 }); // or re-stamped
    expect(cf.calls).toEqual([]); // the dedup pre-check runs before the stale GET (RT-18a)
    expect(await hooks()).toBe(n);
    expect(await orders(p.sid)).toHaveLength(1);
  });

  it('a success whose amount differs from the attempt creates no order, the attempt stays PENDING (Invariant 4), and Counter/Admin are alerted once per payment (BD-75 c, BD-08.8)', async () => {
    const p = await pending();
    const alerts: unknown[] = [];
    const publish = vi.spyOn(h.t.app.sseHub, 'publish').mockImplementation((type, payload) => { alerts.push({ type, ...SSE_PAYLOAD_SCHEMAS[type].parse(payload) }); });
    for (const paise of [p.total - 1, p.total + 1]) {
      const raw = body('PAYMENT_SUCCESS_WEBHOOK', p.gid, paise);
      const sent = [...await Promise.all([send(raw), send(raw)]), await send(raw)]; // Cashfree's retries do not alert again
      expect(sent.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    }
    // a failed try takes no money, and another refusal (this attempt is now closed) is not an amount problem
    await send(body('PAYMENT_FAILED_WEBHOOK', p.gid, p.total + 5));
    await send(body('PAYMENT_USER_DROPPED_WEBHOOK', p.gid, p.total));
    expect(alerts).toEqual([p.total - 1, p.total + 1].map((received) => ({
      type: 'PAYMENT_ALERT', reason: 'AMOUNT_MISMATCH', gateway_order_id: p.gid, expected_paise: p.total, received_paise: received, detected_at: new Date(h.clock).toISOString(),
    })));
    publish.mockRestore();
    expect((await attempt(p.aid))!.status).toBe('FAILED');
    expect(await orders(p.sid)).toEqual([]);
  });

  it('a capture after the attempt failed is LATE_CAPTURED with one refund row (C1:L233)', async () => {
    const p = await pending();
    expect((await send(body('PAYMENT_FAILED_WEBHOOK', p.gid, p.total))).statusCode).toBe(200);
    expect((await attempt(p.aid))!.status).toBe('FAILED');
    expect((await send(body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total))).statusCode).toBe(200);
    expect((await attempt(p.aid))!.status).toBe('LATE_CAPTURED');
    expect(await one('SELECT count(*)::int AS n FROM refund_ledger WHERE payment_attempt_id = $1', [p.aid])).toEqual({ n: 1 });
    expect(await orders(p.sid)).toEqual([]);
  });

  it('a capture reusing another attempt\'s cf_payment_id is a typed refusal, not a 500 (audit L208)', async () => {
    const a = await pending();
    const b = await pending();
    expect((await send(body('PAYMENT_SUCCESS_WEBHOOK', a.gid, a.total, { cfPaymentId: '5114000000077777' }))).statusCode).toBe(200);
    const publish = vi.spyOn(h.t.app.sseHub, 'publish');
    const r = await send(body('PAYMENT_SUCCESS_WEBHOOK', b.gid, b.total, { cfPaymentId: '5114000000077777' }));
    expect(r.statusCode).toBe(200);
    expect(publish).not.toHaveBeenCalled(); // not an amount problem
    expect((await attempt(b.aid))!.status).toBe('PENDING');
    expect(await orders(b.sid)).toEqual([]);
    // recorded, so Cashfree's retries stop
    expect(await one(`SELECT 1 AS x FROM webhook_events WHERE event_id = $1`, [`PAYMENT_SUCCESS_WEBHOOK:${b.gid}:5114000000077777`])).toEqual({ x: 1 });
  });

  it('a webhook that beats the create\'s Txn 2 (attempt still INITIATED) is 503 and not recorded, so Cashfree retries', async () => {
    const p = await pending();
    await h.q("UPDATE payment_attempts SET status = 'INITIATED' WHERE id = $1", [p.aid]); // fixture: Txn 2 not committed yet
    const raw = body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total);
    const before = await hooks();
    expect((await send(raw)).statusCode).toBe(503);
    expect(await hooks()).toBe(before);
    await h.q("UPDATE payment_attempts SET status = 'PENDING' WHERE id = $1", [p.aid]); // Txn 2 commits
    expect((await send(raw)).statusCode).toBe(200); // Cashfree's retry now captures
    expect((await attempt(p.aid))!.status).toBe('CAPTURED');
  });

  it('two deliveries at the same moment create exactly one order', async () => {
    const p = await pending();
    const raw = body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total);
    const rs = await Promise.all([send(raw), send(raw), send(raw)]);
    expect(rs.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(await orders(p.sid)).toHaveLength(1);
  });
});

describe('failure, drop and foreign events (C1:L228-L229)', () => {
  it('PAYMENT_FAILED → FAILED; USER_DROPPED → USER_DROPPED', async () => {
    const a = await pending();
    expect((await send(body('PAYMENT_FAILED_WEBHOOK', a.gid, a.total))).statusCode).toBe(200);
    expect((await attempt(a.aid))!.status).toBe('FAILED');
    const b = await pending();
    expect((await send(body('PAYMENT_USER_DROPPED_WEBHOOK', b.gid, b.total))).statusCode).toBe(200);
    expect((await attempt(b.aid))!.status).toBe('USER_DROPPED');
  });

  it('an unknown order id or an unhandled event type answers 200 and writes nothing', async () => {
    const before = await hooks();
    expect((await send(body('PAYMENT_SUCCESS_WEBHOOK', 'CS-000000000000-ATT1', 43000))).statusCode).toBe(200);
    const p = await pending();
    const charges = body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total).replace('"type":"PAYMENT_SUCCESS_WEBHOOK"', '"type":"PAYMENT_CHARGES_WEBHOOK"')
      .replace(/"cf_payment_id":"\d+"/, '"cf_payment_id":1453995084705707520'); // Cashfree's charges example has a numeric id
    expect((await send(charges)).statusCode).toBe(200);
    expect(await hooks()).toBe(before);
    expect((await attempt(p.aid))!.status).toBe('PENDING');
  });

  it('a signed body that is not a payment webhook is 400 VALIDATION_ERROR', async () => {
    expect(code(await send('{"type":"PAYMENT_SUCCESS_WEBHOOK","data":{}}'))).toBe('VALIDATION_ERROR');
    expect(code(await send('not json'))).toBe('VALIDATION_ERROR');
  });
});

describe('stale or future-dated webhooks (C2:L508, Invariant 2)', () => {
  it('> 5 min old: exactly one GET /pg/orders, and the capture commits only after Cashfree says PAID', async () => {
    const p = await pending();
    cf.markPaid(p.gid);
    const r = await send(body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total), { ts: h.clock - 5 * MIN - 1 });
    expect(r.statusCode).toBe(200);
    expect(cf.calls).toEqual([`getOrder:${p.gid}`]);
    expect((await attempt(p.aid))!.status).toBe('CAPTURED');
  });

  it('> 5 min in the future is treated the same way', async () => {
    const p = await pending();
    cf.markPaid(p.gid);
    expect((await send(body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total), { ts: h.clock + 5 * MIN + 1 })).statusCode).toBe(200);
    expect(cf.calls).toEqual([`getOrder:${p.gid}`]);
    expect((await attempt(p.aid))!.status).toBe('CAPTURED');
  });

  it('a stale success Cashfree does not confirm is ignored (200, nothing written); exactly 5 min is still fresh', async () => {
    const p = await pending();
    const before = await hooks();
    expect((await send(body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total), { ts: h.clock - 6 * MIN })).statusCode).toBe(200);
    expect((await attempt(p.aid))!.status).toBe('PENDING');
    expect(await hooks()).toBe(before);
    cf.calls.length = 0;
    expect((await send(body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total), { ts: h.clock - 5 * MIN })).statusCode).toBe(200);
    expect(cf.calls).toEqual([]);
    expect((await attempt(p.aid))!.status).toBe('CAPTURED');
  });

  it('a stale failure is not applied when Cashfree says the order is PAID', async () => {
    const p = await pending();
    cf.markPaid(p.gid);
    expect((await send(body('PAYMENT_FAILED_WEBHOOK', p.gid, p.total), { ts: h.clock - 10 * MIN })).statusCode).toBe(200);
    expect((await attempt(p.aid))!.status).toBe('PENDING');
  });

  it('Cashfree unreachable during the stale check: 503 so Cashfree retries, nothing written', async () => {
    const p = await pending();
    cf.next('getOrder', { kind: 'unknown' });
    const before = await hooks();
    expect((await send(body('PAYMENT_SUCCESS_WEBHOOK', p.gid, p.total), { ts: h.clock - 10 * MIN })).statusCode).toBe(503);
    expect(await hooks()).toBe(before);
    expect((await attempt(p.aid))!.status).toBe('PENDING');
  });
});

describe('route wiring', () => {
  it('has no rate limit and no CSRF Origin check (Bypass WAF; the signature is the gate)', async () => {
    const p = await pending();
    for (let i = 0; i < 70; i++) expect((await send(body('PAYMENT_USER_DROPPED_WEBHOOK', p.gid, p.total, { cfPaymentId: `9${i}` }))).statusCode).toBe(200);
  });
  it('the raw-body capture is on this route only: other JSON routes still parse normally', async () => {
    const r = await h.t.app.inject({ method: 'POST', url: '/api/checkout/sessions', headers: { 'content-type': 'application/json', origin: h.config.APP_ORIGIN, 'x-real-ip': nextIp() }, payload: '{}' });
    expect(r.statusCode).toBe(201);
    void newPhone;
  });
});
