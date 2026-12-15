// Cashfree PG adapter (Slice 2.5, BD-65). C2:L502-L505, C1:L431, RT-14, G1 (DX:L17).
// Request shapes follow the Cashfree PG API reference, x-api-version 2026-01-01 (read 2026-12-11; BD-65).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MockAgent } from 'undici';
import {
  createCashfree, MockCashfree, paiseToRupeesLiteral, refundIdempotencyKey, istIso, CF_MAX_ORDER_PAISE, rupeesToPaise, railOf,
} from '../src/adapters/cashfree.js';
import { createHmac } from 'node:crypto';
import { cashfreeSignatureOk } from '../src/routes/webhooks.js';

const BASE = 'https://sandbox.cashfree.com';
const ORIGIN = 'https://order.example.in';
let agent: MockAgent;
const cf = (timeoutMs = 200) => createCashfree({
  env: 'sandbox', apiVersion: '2026-01-01', clientId: 'cid', clientSecret: 'csecret', appOrigin: ORIGIN,
}, { dispatcher: agent, timeoutMs, now: () => Date.parse('2026-12-11T10:00:00.250Z') });
const order = (status: string, extra: Record<string, unknown> = {}) =>
  ({ cf_order_id: '2149460581', order_id: 'CS-ab12-ATT1', order_status: status, payment_session_id: 'session_x', ...extra });
const input = {
  gatewayOrderId: 'CS-ab12-ATT1', amountPaise: 42315, customerId: 'c0123456789abcdef', phoneE164: '+919876543210',
  checkoutSessionId: '019b0000-0000-7000-8000-000000000001', attemptId: '019b0000-0000-7000-8000-000000000002',
};

beforeEach(() => { agent = new MockAgent(); agent.disableNetConnect(); });
afterEach(async () => { await agent.close(); });

describe('pure helpers', () => {
  it('paise → a rupee literal with exactly two decimals and no float arithmetic (CLAUDE.md §6)', () => {
    expect(paiseToRupeesLiteral(42315)).toBe('423.15');
    expect(paiseToRupeesLiteral(100)).toBe('1.00');
    expect(paiseToRupeesLiteral(105)).toBe('1.05');
    expect(paiseToRupeesLiteral(500000)).toBe('5000.00');
    expect(() => paiseToRupeesLiteral(10.5)).toThrow();
    expect(() => paiseToRupeesLiteral(-1)).toThrow();
  });
  it('refund idempotency key is a UUID derived from refund_id (Cashfree: x-idempotency-key is UUID-format)', () => {
    expect(refundIdempotencyKey('rf_019b00000000700080000000000000aa')).toBe('019b0000-0000-7000-8000-0000000000aa');
    expect(() => refundIdempotencyKey('rf_short')).toThrow();
  });
  it('expiry is sent as IST ISO 8601 with an explicit +05:30 offset', () => {
    expect(istIso(new Date('2026-12-11T10:00:00Z'))).toBe('2026-12-11T15:30:00+05:30');
    expect(istIso(new Date('2026-12-11T20:15:07.900Z'))).toBe('2026-12-12T01:45:07+05:30');
  });
});

describe('createOrder (POST /pg/orders)', () => {
  it('sends the exact headers and body: UPI only, G1 return URL, 10-digit phone, rupee amount literal', async () => {
    let seen: { headers: Record<string, string>; body: string } | undefined;
    agent.get(BASE).intercept({ path: '/pg/orders', method: 'POST' }).reply((o) => {
      seen = { headers: o.headers as Record<string, string>, body: String(o.body) };
      return { statusCode: 200, data: order('ACTIVE') };
    });
    const r = await cf().createOrder(input);
    expect(r).toEqual({ kind: 'ok', value: { cfOrderId: '2149460581', orderId: 'CS-ab12-ATT1', status: 'ACTIVE', paymentSessionId: 'session_x' } });
    expect(seen!.headers['x-api-version']).toBe('2026-01-01');
    expect(seen!.headers['x-client-id']).toBe('cid');
    expect(seen!.headers['x-client-secret']).toBe('csecret');
    expect(seen!.headers['content-type']).toBe('application/json');
    expect(seen!.body).toContain('"order_amount":423.15');
    const b = JSON.parse(seen!.body) as Record<string, unknown>;
    expect(b).toEqual({
      order_id: 'CS-ab12-ATT1', order_amount: 423.15, order_currency: 'INR',
      customer_details: { customer_id: 'c0123456789abcdef', customer_phone: '9876543210' },
      order_meta: { return_url: `${ORIGIN}/order/return?sid=${input.checkoutSessionId}&aid=${input.attemptId}`, payment_methods: 'upi' },
      order_expiry_time: '2026-12-11T15:46:01+05:30', // 16 min from the call, rounded up to the second (BD-109 amends C1:L225)
    });
  });

  it('a doorstep order (no checkout session) lives 16 minutes too: Cashfree refuses 15 or less (BD-109) and returns only to the page it was given (BD-78)', async () => {
    let body = '';
    agent.get(BASE).intercept({ path: '/pg/orders', method: 'POST' }).reply((o) => { body = String(o.body); return { statusCode: 200, data: order('ACTIVE') }; });
    await cf().createOrder({ ...input, checkoutSessionId: null });
    expect(JSON.parse(body)).toMatchObject({ order_meta: { payment_methods: 'upi' }, order_expiry_time: '2026-12-11T15:46:01+05:30' });
    expect((JSON.parse(body) as { order_meta: unknown }).order_meta).toEqual({ payment_methods: 'upi' });
    const returnUrl = `${ORIGIN}/pay/doorstep?aid=${input.attemptId}`;
    agent.get(BASE).intercept({ path: '/pg/orders', method: 'POST' }).reply((o) => { body = String(o.body); return { statusCode: 200, data: order('ACTIVE') }; });
    await cf().createOrder({ ...input, checkoutSessionId: null, returnUrl });
    expect((JSON.parse(body) as { order_meta: unknown }).order_meta).toEqual({ return_url: returnUrl, payment_methods: 'upi' });
  });

  it('refuses amounts outside 1 … 5000 rupees (RT-14) and bad ids before any network call', async () => {
    await expect(cf().createOrder({ ...input, amountPaise: CF_MAX_ORDER_PAISE + 1 })).rejects.toThrow();
    await expect(cf().createOrder({ ...input, amountPaise: 99 })).rejects.toThrow();
    await expect(cf().createOrder({ ...input, customerId: 'has-dash' })).rejects.toThrow();
    await expect(cf().createOrder({ ...input, phoneE164: '+14155550100' })).rejects.toThrow();
    agent.assertNoPendingInterceptors();
  });

  it('a 5 s timeout (here 200 ms), a network error, 429 or 5xx → unknown (C2:L503)', async () => {
    const p = agent.get(BASE);
    p.intercept({ path: '/pg/orders', method: 'POST' }).reply(200, order('ACTIVE')).delay(1000);
    expect(await cf().createOrder(input)).toEqual({ kind: 'unknown' });
    p.intercept({ path: '/pg/orders', method: 'POST' }).replyWithError(new Error('ECONNRESET'));
    expect(await cf().createOrder(input)).toEqual({ kind: 'unknown' });
    p.intercept({ path: '/pg/orders', method: 'POST' }).reply(429, { code: 'rate_limit' });
    expect(await cf().createOrder(input)).toEqual({ kind: 'unknown' });
    p.intercept({ path: '/pg/orders', method: 'POST' }).reply(502, 'bad gateway');
    expect(await cf().createOrder(input)).toEqual({ kind: 'unknown' });
  });

  it('a 200 with an unrecognised body is unknown, never ok (money safety)', async () => {
    agent.get(BASE).intercept({ path: '/pg/orders', method: 'POST' }).reply(200, { order_status: 'WEIRD' });
    expect(await cf().createOrder(input)).toEqual({ kind: 'unknown' });
  });

  it('409 order_already_exists (a retry after an unknown) resolves through GET', async () => {
    const p = agent.get(BASE);
    p.intercept({ path: '/pg/orders', method: 'POST' }).reply(409, { code: 'order_already_exists' });
    p.intercept({ path: '/pg/orders/CS-ab12-ATT1', method: 'GET' }).reply(200, order('ACTIVE'));
    expect(await cf().createOrder(input)).toMatchObject({ kind: 'ok', value: { status: 'ACTIVE' } });
  });

  it('another 4xx → failed with the status and Cashfree code only', async () => {
    agent.get(BASE).intercept({ path: '/pg/orders', method: 'POST' }).reply(400, { code: 'order_amount_invalid', message: 'x' });
    expect(await cf().createOrder(input)).toEqual({ kind: 'failed', value: { status: 400, code: 'order_amount_invalid' } });
  });
});

describe('terminateOrder (PATCH /pg/orders/{id})', () => {
  it('sends {"order_status":"TERMINATED"} and returns the order state', async () => {
    let body = '';
    agent.get(BASE).intercept({ path: '/pg/orders/CS-ab12-ATT1', method: 'PATCH' }).reply((o) => { body = String(o.body); return { statusCode: 200, data: order('TERMINATION_REQUESTED') }; });
    expect(await cf().terminateOrder('CS-ab12-ATT1')).toMatchObject({ kind: 'ok', value: { status: 'TERMINATION_REQUESTED' } });
    expect(JSON.parse(body)).toEqual({ order_status: 'TERMINATED' });
  });
  it('PAID on terminate is reported as PAID so the caller aborts the cash switch (C2:L504)', async () => {
    agent.get(BASE).intercept({ path: '/pg/orders/CS-ab12-ATT1', method: 'PATCH' }).reply(200, order('PAID'));
    expect(await cf().terminateOrder('CS-ab12-ATT1')).toMatchObject({ kind: 'ok', value: { status: 'PAID' } });
  });
  it('a 4xx on terminate (undocumented for PAID orders) is resolved by GET', async () => {
    const p = agent.get(BASE);
    p.intercept({ path: '/pg/orders/CS-ab12-ATT1', method: 'PATCH' }).reply(400, { code: 'order_paid' });
    p.intercept({ path: '/pg/orders/CS-ab12-ATT1', method: 'GET' }).reply(200, order('PAID'));
    expect(await cf().terminateOrder('CS-ab12-ATT1')).toMatchObject({ kind: 'ok', value: { status: 'PAID' } });
  });
  it('a timeout on terminate → unknown', async () => {
    agent.get(BASE).intercept({ path: '/pg/orders/CS-ab12-ATT1', method: 'PATCH' }).reply(200, order('TERMINATED')).delay(1000);
    expect(await cf().terminateOrder('CS-ab12-ATT1')).toEqual({ kind: 'unknown' });
  });
});

describe('createUpiQr (POST /pg/orders/sessions, BD-77)', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const reply = (status: number, data: unknown) => {
    let seen: { headers: Record<string, string>; body: string } | null = null;
    agent.get(BASE).intercept({ path: '/pg/orders/sessions', method: 'POST' }).reply((o) => { seen = o as unknown as typeof seen; return { statusCode: status, data: data as object }; });
    return () => seen!;
  };
  it('asks for one dynamic QR with the payment session alone (no client secret) and returns the PNG', async () => {
    const seen = reply(200, { cf_payment_id: 1, payment_method: 'upi', channel: 'qrcode', action: 'custom', data: { url: null, payload: { qrcode: PNG } } });
    expect(await cf().createUpiQr('session_x')).toEqual({ kind: 'ok', value: { qrPayload: PNG } });
    expect(JSON.parse(seen().body)).toEqual({ payment_session_id: 'session_x', payment_method: { upi: { channel: 'qrcode' } } });
    expect(JSON.stringify(seen().headers)).not.toContain('csecret');
  });
  it.each([
    ['refused (S2S not enabled)', 400, { code: 'request_failed' }, { kind: 'failed', value: { status: 400, code: 'request_failed' } }],
    ['server error', 502, {}, { kind: 'unknown' }],
    ['no image', 200, { data: { payload: {} } }, { kind: 'unknown' }],
    ['not a PNG data URL', 200, { data: { payload: { qrcode: 'https://evil.example/x.png' } } }, { kind: 'unknown' }],
  ])('%s', async (_, status, data, out) => { reply(status, data); expect(await cf().createUpiQr('session_x')).toEqual(out); });
});

describe('getOrder and createRefund', () => {
  it('GET returns the state; 404 → failed', async () => {
    const p = agent.get(BASE);
    p.intercept({ path: '/pg/orders/CS-ab12-ATT1', method: 'GET' }).reply(200, order('EXPIRED'));
    expect(await cf().getOrder('CS-ab12-ATT1')).toMatchObject({ kind: 'ok', value: { status: 'EXPIRED' } });
    p.intercept({ path: '/pg/orders/CS-nope', method: 'GET' }).reply(404, { code: 'order_not_found' });
    expect(await cf().getOrder('CS-nope')).toEqual({ kind: 'failed', value: { status: 404, code: 'order_not_found' } });
  });

  it('refund: body, UUID idempotency key, STANDARD default (C1:L431, RT-14)', async () => {
    let seen: { headers: Record<string, string>; body: string } | undefined;
    agent.get(BASE).intercept({ path: '/pg/orders/CS-ab12-ATT1/refunds', method: 'POST' }).reply((o) => {
      seen = { headers: o.headers as Record<string, string>, body: String(o.body) };
      return { statusCode: 200, data: { cf_refund_id: '1553338', refund_id: 'rf_019b00000000700080000000000000aa', refund_status: 'PENDING' } };
    });
    const r = await cf().createRefund({ gatewayOrderId: 'CS-ab12-ATT1', refundId: 'rf_019b00000000700080000000000000aa', amountPaise: 42315, speed: 'STANDARD', note: 'Order cancelled' });
    expect(r).toEqual({ kind: 'ok', value: { cfRefundId: '1553338', refundId: 'rf_019b00000000700080000000000000aa', status: 'PENDING', duplicate: false } });
    expect(seen!.headers['x-idempotency-key']).toBe('019b0000-0000-7000-8000-0000000000aa');
    expect(seen!.body).toContain('"refund_amount":423.15');
    expect(JSON.parse(seen!.body)).toEqual({ refund_id: 'rf_019b00000000700080000000000000aa', refund_amount: 423.15, refund_speed: 'STANDARD', refund_note: 'Order cancelled' });
  });

  it('refund 409 = idempotent success (C2:L497); 5xx/timeout → unknown; 400 → failed', async () => {
    const p = agent.get(BASE);
    const i = { gatewayOrderId: 'CS-ab12-ATT1', refundId: 'rf_019b00000000700080000000000000aa', amountPaise: 100, speed: 'STANDARD' as const, note: 'Refund' };
    p.intercept({ path: '/pg/orders/CS-ab12-ATT1/refunds', method: 'POST' }).reply(409, { code: 'refund_already_exists' });
    expect(await cf().createRefund(i)).toEqual({ kind: 'ok', value: { cfRefundId: null, refundId: i.refundId, status: null, duplicate: true } });
    p.intercept({ path: '/pg/orders/CS-ab12-ATT1/refunds', method: 'POST' }).reply(500, {});
    expect(await cf().createRefund(i)).toEqual({ kind: 'unknown' });
    p.intercept({ path: '/pg/orders/CS-ab12-ATT1/refunds', method: 'POST' }).reply(400, { code: 'refund_amount_invalid' });
    expect(await cf().createRefund(i)).toEqual({ kind: 'failed', value: { status: 400, code: 'refund_amount_invalid' } });
  });

  it('GET refund: status, id and bank reference; another refund’s answer, an unknown status or no answer → unknown; 404 → failed', async () => {
    const p = agent.get(BASE), id = 'rf_019b00000000700080000000000000aa';
    const reply = (status: number, data: object) => p.intercept({ path: `/pg/orders/CS-ab12-ATT1/refunds/${id}`, method: 'GET' }).reply(status, data);
    const look = () => cf().getRefund('CS-ab12-ATT1', id);
    reply(200, { refund_id: id, cf_refund_id: 11325632, refund_status: 'SUCCESS', refund_arn: '205907014017' });
    expect(await look()).toEqual({ kind: 'ok', value: { refundId: id, cfRefundId: '11325632', status: 'SUCCESS', arn: '205907014017' } });
    reply(200, { refund_id: id, cf_refund_id: null, refund_status: 'PENDING', refund_arn: null });
    expect(await look()).toEqual({ kind: 'ok', value: { refundId: id, cfRefundId: null, status: 'PENDING', arn: null } });
    for (const bad of [{ refund_id: 'rf_other', refund_status: 'SUCCESS' }, { refund_id: id, refund_status: 'NEW_WORD' }, {}]) { reply(200, bad); expect(await look()).toEqual({ kind: 'unknown' }); }
    reply(500, {});
    expect(await look()).toEqual({ kind: 'unknown' });
    reply(404, { code: 'refund_not_found' });
    expect(await look()).toEqual({ kind: 'failed', value: { status: 404, code: 'refund_not_found' } });
  });

  it('a refund note shorter than Cashfree’s 3 characters is padded, longer than 100 is cut', async () => {
    const bodies: string[] = [];
    const p = agent.get(BASE);
    for (let k = 0; k < 2; k++) p.intercept({ path: '/pg/orders/CS-ab12-ATT1/refunds', method: 'POST' }).reply((o) => { bodies.push(String(o.body)); return { statusCode: 200, data: { refund_id: 'rf_019b00000000700080000000000000aa', refund_status: 'PENDING' } }; });
    const i = { gatewayOrderId: 'CS-ab12-ATT1', refundId: 'rf_019b00000000700080000000000000aa', amountPaise: 100, speed: 'STANDARD' as const };
    await cf().createRefund({ ...i, note: 'x' });
    await cf().createRefund({ ...i, note: 'y'.repeat(150) });
    expect((JSON.parse(bodies[0]!) as { refund_note: string }).refund_note).toBe('Refund');
    expect((JSON.parse(bodies[1]!) as { refund_note: string }).refund_note).toHaveLength(100);
  });

  it('production uses api.cashfree.com', async () => {
    const prod = createCashfree({ env: 'production', apiVersion: '2026-01-01', clientId: 'c', clientSecret: 's', appOrigin: ORIGIN }, { dispatcher: agent, timeoutMs: 200 });
    agent.get('https://api.cashfree.com').intercept({ path: '/pg/orders/X-1', method: 'GET' }).reply(200, order('ACTIVE', { order_id: 'X-1' }));
    expect(await prod.getOrder('X-1')).toMatchObject({ kind: 'ok' });
  });
});

describe('MockCashfree (CASHFREE_ADAPTER=mock)', () => {
  it('create → ACTIVE, replays the same order, terminate → TERMINATED unless paid, refund → PENDING once', async () => {
    const m = new MockCashfree();
    const first = await m.createOrder(input);
    expect(first).toMatchObject({ kind: 'ok', value: { status: 'ACTIVE' } });
    m.markPaid(input.gatewayOrderId);
    const again = await m.createOrder(input); // a retried create returns the same order, not a fresh ACTIVE one
    expect(again).toMatchObject({ kind: 'ok', value: { status: 'PAID' } });
    expect(again.kind === 'ok' && first.kind === 'ok' && again.value.cfOrderId === first.value.cfOrderId).toBe(true);
    await m.createOrder({ ...input, gatewayOrderId: 'CS-t-ATT3' });
    expect(await m.terminateOrder('CS-t-ATT3')).toMatchObject({ kind: 'ok', value: { status: 'TERMINATED' } });
    await m.createOrder({ ...input, gatewayOrderId: 'CS-p-ATT2' });
    m.markPaid('CS-p-ATT2');
    expect(await m.terminateOrder('CS-p-ATT2')).toMatchObject({ kind: 'ok', value: { status: 'PAID' } });
    const rf = { gatewayOrderId: 'CS-p-ATT2', refundId: 'rf_019b00000000700080000000000000aa', amountPaise: 100, speed: 'STANDARD' as const, note: 'r' };
    expect(await m.createRefund(rf)).toMatchObject({ kind: 'ok', value: { status: 'PENDING', duplicate: false } });
    expect(await m.createRefund(rf)).toMatchObject({ kind: 'ok', value: { duplicate: true } });
    expect(await m.getOrder('CS-missing')).toMatchObject({ kind: 'failed', value: { status: 404 } });
  });
  it('can script the next outcome of an operation (for route tests)', async () => {
    const m = new MockCashfree();
    m.next('createOrder', { kind: 'unknown' });
    expect(await m.createOrder(input)).toEqual({ kind: 'unknown' });
    expect(await m.createOrder(input)).toMatchObject({ kind: 'ok' });
  });
});

describe('Slice 2.7 helpers (BD-69)', () => {
  it('rupeesToPaise: exact for ≤ 2 decimals, null for anything a money decision cannot trust (Invariant 4)', () => {
    expect([rupeesToPaise(430), rupeesToPaise(430.5), rupeesToPaise(430.05), rupeesToPaise(0.01), rupeesToPaise(1.1)]).toEqual([43000, 43050, 43005, 1, 110]);
    for (const bad of [430.005, -1, Number.NaN, Infinity, 1e21, '430', null, undefined]) expect(rupeesToPaise(bad), String(bad)).toBeNull();
  });
  it('railOf maps Cashfree payment_group to PAYMENT_RAILS and leaves unknown groups null', () => {
    expect(['upi', 'upi_ppi', 'sbc_upi', 'upi_credit_card', 'credit_card', 'debit_card_emi', 'net_banking', 'wallet', 'pay_later', 'cash', 'bank_transfer', null]
      .map((g) => railOf(g))).toEqual(['UPI', 'UPI', 'UPI', 'CARD', 'CARD', 'CARD', 'NETBANKING', 'WALLET', 'WALLET', null, null, null]);
  });
  it('signature: Base64 HMAC-SHA256(secret, timestamp + raw bytes); anything else fails, in constant time', () => {
    const raw = Buffer.from('{"payment_amount":430.00}');
    const good = createHmac('sha256', 'k').update('1765440000000').update(raw).digest('base64');
    expect(cashfreeSignatureOk('k', '1765440000000', good, raw)).toBe(true);
    expect(cashfreeSignatureOk('k', '1765440000001', good, raw)).toBe(false);
    expect(cashfreeSignatureOk('other', '1765440000000', good, raw)).toBe(false);
    expect(cashfreeSignatureOk('k', '1765440000000', good, Buffer.from('{"payment_amount":430}'))).toBe(false);
    expect(cashfreeSignatureOk('k', null, good, raw)).toBe(false);
    expect(cashfreeSignatureOk('k', '1765440000000', null, raw)).toBe(false);
    expect(cashfreeSignatureOk('k', '17654400x0000', good, raw)).toBe(false);
    expect(cashfreeSignatureOk('k', '1765440000000', good + 'A', raw)).toBe(false);
  });
  it('getPayments reads GET /pg/orders/{id}/payments; an entry it cannot read makes the whole answer unknown', async () => {
    agent.get(BASE).intercept({ path: '/pg/orders/CS-ab12-ATT1/payments', method: 'GET' }).reply(200, [
      { cf_payment_id: 5979305158, payment_status: 'SUCCESS', payment_amount: 423.15, bank_reference: '512398765432', payment_group: 'upi' },
      { cf_payment_id: '99', payment_status: 'FAILED', payment_amount: 423.15, bank_reference: 'NA', payment_group: 'upi' },
    ]);
    expect(await cf().getPayments('CS-ab12-ATT1')).toEqual({ kind: 'ok', value: [
      { cfPaymentId: '5979305158', status: 'SUCCESS', amountPaise: 42315, bankReference: '512398765432', group: 'upi' },
      { cfPaymentId: '99', status: 'FAILED', amountPaise: 42315, bankReference: null, group: 'upi' },
    ] });
    agent.get(BASE).intercept({ path: '/pg/orders/CS-ab12-ATT1/payments', method: 'GET' }).reply(200, [{ cf_payment_id: '1', payment_status: 'SUCCESS', payment_amount: 1.005 }]);
    expect(await cf().getPayments('CS-ab12-ATT1')).toEqual({ kind: 'unknown' });
    // a numeric id past 2^53 has already lost digits in JSON.parse: unreadable, never a wrong id
    agent.get(BASE).intercept({ path: '/pg/orders/CS-ab12-ATT1/payments', method: 'GET' }).reply(200, '[{"cf_payment_id":1453995084705707520,"payment_status":"SUCCESS","payment_amount":423.15}]', { headers: { 'content-type': 'application/json' } });
    expect(await cf().getPayments('CS-ab12-ATT1')).toEqual({ kind: 'unknown' });
    agent.get(BASE).intercept({ path: '/pg/orders/CS-ab12-ATT1/payments', method: 'GET' }).reply(503, {});
    expect(await cf().getPayments('CS-ab12-ATT1')).toEqual({ kind: 'unknown' });
    agent.get(BASE).intercept({ path: '/pg/orders/CS-ab12-ATT1/payments', method: 'GET' }).reply(404, { code: 'order_not_found' });
    expect(await cf().getPayments('CS-ab12-ATT1')).toEqual({ kind: 'failed', value: { status: 404, code: 'order_not_found' } });
  });
});
