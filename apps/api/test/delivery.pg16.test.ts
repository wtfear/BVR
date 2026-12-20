// Delivery Boy routes #40-#49 on live PG16 (Slice 2.11, BD-77): API:L194-L203; C1 SM4/SM5 rows; AT-03; AT-04 server
// side; RT-03, RT-04. Requests go through the real login, guards, idempotency and executor.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import { DoorstepCheckoutResponseSchema, OrderDetailSchema, DoorstepQrResponseSchema, RiderBagsResponseSchema, RiderHistoryResponseSchema, type RiderBag } from '@bvr/contracts';
import { ASSIGNMENT_PIN_PURPOSE, open as unseal } from '@bvr/fsm';
import { MockCashfree } from '../src/adapters/cashfree.js';
import { AuthHarness, code, COUNTER, reason, RIDER, RIDER2, type Res } from './support/authHarness.js';
import { jsonHeaders } from './support/app.js';
import { dispatch, LUNCH, placedOrder, runCmd, type Placed } from './support/checkoutFlow.js';

const h = new AuthHarness();
const cf = new MockCashfree();
const at: Record<string, string> = {};
const ids: Record<string, string> = {};

beforeAll(async () => {
  h.clock = LUNCH;
  h.adapters = { cashfree: cf, turnstile: { verify: async () => true } };
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()');
  for (const p of [COUNTER, RIDER, RIDER2]) ids[p] = (await h.staffRow(p)).id;
  for (const p of [RIDER, RIDER2]) at[p] = (await h.session(p)).at;
  at[COUNTER] = (await h.deviceSession(COUNTER)).at;
}, 60_000);
afterAll(() => h.teardown());
/** Deliveries from other tests must not fill the riders' bags or their cash. */
beforeEach(async () => {
  h.jobs.length = 0;
  await h.q(`UPDATE delivery_assignments SET status = 'FAILED' WHERE status IN ('ASSIGNED','AWAITING_COD_SETTLEMENT','AWAITING_OTP','OTP_LOCKED','FAILURE_REQUESTED')`);
});

const call = (who: string, method: 'GET' | 'POST', url: string, body?: unknown, key: string = randomUUID()): Promise<Res> =>
  h.t.app.inject({ method, url, cookies: { ngr_staff_at: at[who]! }, headers: { 'x-real-ip': h.ip(), ...(method === 'GET' ? {} : { ...jsonHeaders, 'idempotency-key': key }) },
    ...(body === undefined ? {} : { payload: body as object }) });
const bags = async (who = RIDER) => RiderBagsResponseSchema.parse((await call(who, 'GET', '/api/delivery/assignments')).json());
const bag = async (aid: string, who = RIDER): Promise<RiderBag> => (await bags(who)).assignments.find((b) => b.assignment_id === aid)!;
const asg = async (aid: string) => (await h.q<{ status: string; version: number; otp_attempts: number }>('SELECT status, version, otp_attempts FROM delivery_assignments WHERE id = $1', [aid])).rows[0]!;
/** POST /api/assignments/:aid/<path> with the live version unless the body names one. */
async function act(aid: string, path: string, body: Record<string, unknown> = {}, who = RIDER, key?: string): Promise<Res> {
  return call(who, 'POST', `/api/assignments/${aid}/${path}`, { expected_version: (await asg(aid)).version, ...body }, key);
}
const status = (r: Res) => [r.statusCode, r.statusCode < 300 ? 'ok' : code(r)];
const details = (r: Res) => (r.json() as { error: { details: unknown } }).error.details;
async function pinOf(aid: string): Promise<{ right: string; wrong: string }> {
  const enc = (await h.q<{ enc: string }>('SELECT otp_ciphertext AS enc FROM delivery_assignments WHERE id = $1', [aid])).rows[0]!.enc;
  const right = unseal(h.t.app.commandDeps.exec.keys, { enc }, ASSIGNMENT_PIN_PURPOSE);
  return { right, wrong: right === '1111' ? '2222' : '1111' };
}
type Out = Placed & { aid: string };
async function out(mode: 'PREPAID' | 'COD', rider = RIDER): Promise<Out> {
  const p = await placedOrder(h);
  await h.q(`UPDATE orders SET payment_mode = $2 WHERE id = $1`, [p.order, mode]);
  return { ...p, aid: await dispatch(h, p.order, rider, COUNTER) };
}
/** A COD bag at the door: the wizard shows Cash or QR. */
async function atDoor(): Promise<Out> {
  const p = await out('COD');
  expect((await act(p.aid, 'start-handover')).json()).toEqual({ status: 'AWAITING_COD_SETTLEMENT', version: 2 });
  return p;
}
const cod = async (order: string) => (await h.q<{ status: string; attempt: string | null }>('SELECT status, payment_attempt_id AS attempt FROM cod_settlements WHERE order_id = $1', [order])).rows[0]!;
const attempts = async (order: string) => (await h.q<{ id: string; status: string; gid: string }>(
  `SELECT id, status, gateway_order_id AS gid FROM payment_attempts WHERE order_id = $1 AND purpose = 'DOORSTEP_COD_UPI' ORDER BY id`, [order])).rows;
const cash = async (order: string) => (await h.q<{ status: string; amount: number; rider: string }>(
  'SELECT status, amount_paise AS amount, rider_id AS rider FROM cash_handover_ledger WHERE order_id = $1 ORDER BY id', [order])).rows;
const reconJobs = (attemptId: string) => h.jobs.filter((j) => String(j.opts?.singletonKey).startsWith(`recon:${attemptId}:`)).map((j) => [String(j.opts?.singletonKey).split(':')[2], j.opts?.startAfter]);
const orderStatus = async (id: string) => (await h.q<{ status: string }>('SELECT status FROM orders WHERE id = $1', [id])).rows[0]!.status;
const reassign = (aid: string) => runCmd(h, { machine: 'assignment', id: aid, event: 'COUNTER_REASSIGN_RIDER', actor: 'COUNTER', actorId: ids[COUNTER]!, data: { riderId: ids[RIDER2]! }, facts: { custodyConfirmed: true } });
const capture = (p: Out, attemptId: string) => runCmd(h, { machine: 'payment', id: attemptId, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE',
  data: { webhook: { amountPaise: p.total, cfPaymentId: `cfd_${attemptId.slice(-12)}`, utr: '512398765999', rail: 'UPI' } } });

describe('#40 / #41 what a rider sees', () => {
  it('only their own live bags, with what to collect and whom to call, never the PIN; history and cash in hand carry no customer data', async () => {
    const [cashBag, prepaid, other] = [await out('COD'), await out('PREPAID'), await out('COD', RIDER2)];
    const before = (await bags()).cash_in_hand_paise;
    // BD-145 (owner 2026-12-20): the customer's order note left the bill and the KOT, so the rider app shows it
    await h.q('UPDATE orders SET special_instructions = $2 WHERE id = $1', [cashBag.order, 'Ring the bell twice']);
    const r = await call(RIDER, 'GET', '/api/delivery/assignments');
    const mine = RiderBagsResponseSchema.parse(r.json()).assignments;
    expect(mine.map((b) => [b.assignment_id, b.payment_mode, b.collect_paise])).toEqual([[cashBag.aid, 'COD', cashBag.total], [prepaid.aid, 'PREPAID', 0]]); // oldest first
    expect(mine[0]).toMatchObject({ status: 'ASSIGNED', version: 1, cod_status: 'UNCOLLECTED', otp_attempts_left: 5, doorstep_attempt_id: null,
      customer: { name: 'Lakshmi Devi', phone_e164: cashBag.phone, address: { house_no: '4-2' }, note: 'Ring the bell twice' } });
    expect(mine[1]!.customer.note).toBeNull();
    for (const secret of [(await pinOf(cashBag.aid)).right, 'otp_hash', 'otp_cipher', cashBag.token, other.phone, other.aid]) expect(r.body, secret).not.toContain(secret);

    await act(cashBag.aid, 'start-handover');
    await act(cashBag.aid, 'confirm-cash');
    expect((await bag(cashBag.aid)).collect_paise).toBe(0);
    expect((await act(cashBag.aid, 'submit-otp', { otp: (await pinOf(cashBag.aid)).right })).statusCode).toBe(200);
    expect(await bags()).toMatchObject({ cash_in_hand_paise: before + cashBag.total, assignments: [{ assignment_id: prepaid.aid }] });
    const hist = await call(RIDER, 'GET', '/api/delivery/history?limit=1');
    const page = RiderHistoryResponseSchema.parse(hist.json());
    expect(page).toMatchObject({ data: [{ assignment_id: cashBag.aid, status: 'COMPLETED', payment_mode: 'COD', cash_collected_paise: cashBag.total }], pagination: { limit: 1 } });
    for (const secret of ['Lakshmi', cashBag.phone.slice(3), 'Prakasham', 'Ring the bell', other.aid]) expect(hist.body).not.toContain(secret);
    expect(RiderHistoryResponseSchema.parse((await call(RIDER, 'GET', '/api/delivery/history?date_ist=2020-01-01')).json()).data).toEqual([]);
    for (const q of ['limit=101', 'date_ist=2026-13-01', `rider_id=${ids[RIDER2]}`]) expect(code(await call(RIDER, 'GET', `/api/delivery/history?${q}`)), q).toBe('VALIDATION_ERROR');
  });

  it('every action refuses another rider (IDOR), the Counter, an unknown bag and unknown fields, and changes nothing', async () => {
    const p = await out('COD');
    const otp = (await pinOf(p.aid)).right;
    const offline = { expected_assignment_version: 1, cash_collected: true, otp, offline_recorded_at: '2026-12-11T07:30:00.000Z' };
    const all: Array<[string, Record<string, unknown>]> = [['start-trip', { expected_version: 1 }], ['start-handover', { expected_version: 1 }], ['confirm-cash', { expected_version: 1 }], ['doorstep-qr', { expected_version: 1 }], ['switch-cash', { expected_version: 1 }],
      ['submit-otp', { expected_version: 1, otp }], ['complete-offline-handover', offline], ['request-failure', { expected_version: 1, reason: 'Door locked' }], ['report-revoked-cash', {}]];
    for (const [path, body] of all) {
      const go = (who: string, aid = p.aid, extra = {}) => call(who, 'POST', `/api/assignments/${aid}/${path}`, { ...body, ...extra });
      expect([path, ...status(await go(RIDER2))]).toEqual([path, 403, 'FORBIDDEN_ROLE']);
      expect([path, ...status(await go(COUNTER))]).toEqual([path, 403, 'FORBIDDEN_ROLE']);
      expect([path, ...status(await go(RIDER, randomUUID()))]).toEqual([path, 404, 'NOT_FOUND']);
      expect([path, ...status(await go(RIDER, p.aid, { amount_paise: 1 }))]).toEqual([path, 400, 'VALIDATION_ERROR']); // the amount is never the rider's to say (C1:L404)
    }
    expect([await asg(p.aid), await cod(p.order), await cash(p.order), await attempts(p.order)]).toEqual([{ status: 'ASSIGNED', version: 1, otp_attempts: 0 }, { status: 'UNCOLLECTED', attempt: null }, [], []]);
  });
});

// BD-139 (owner, 19 Dec 2026): "Start delivery" tells the Counter the rider has left; it is optional for the door steps.
describe('A-28 start delivery', () => {
  it('stamps the time once, the rider and the Counter both see it, a second tap is refused, and the door steps still work', async () => {
    const p = await out('PREPAID');
    expect((await bag(p.aid)).started_at).toBeNull();
    const r = await act(p.aid, 'start-trip');
    expect(r.statusCode).toBe(200);
    const body = r.json() as { status: string; version: number; started_at: string };
    expect(body).toMatchObject({ status: 'ASSIGNED', version: 2 });
    expect(Date.parse(body.started_at)).toBeGreaterThan(Date.now() - 60_000);
    expect((await bag(p.aid)).started_at).toBe(body.started_at);
    const seen = OrderDetailSchema.parse((await call(COUNTER, 'GET', `/api/orders/${p.order}`)).json());
    expect(seen.assignment).toMatchObject({ id: p.aid, started_at: body.started_at });
    expect(Date.parse(seen.assignment!.assigned_at)).toBeLessThanOrEqual(Date.parse(body.started_at));
    expect(status(await act(p.aid, 'start-trip'))).toEqual([409, 'INVALID_STATE_TRANSITION']); // only once
    const events = (await h.q<{ n: number }>("SELECT count(*)::int AS n FROM order_state_events WHERE aggregate_id = $1 AND metadata_json->>'event' = 'RIDER_START_TRIP'", [p.aid])).rows[0]!.n;
    expect(events).toBe(1); // the Counter's live screen is told through this event
    expect((await act(p.aid, 'start-handover')).json()).toEqual({ status: 'AWAITING_OTP', version: 3 });
    expect(status(await act(p.aid, 'start-trip'))).toEqual([409, 'INVALID_STATE_TRANSITION']); // not after the door
  });
});

describe('#42 / #43 / #46 / #48 the doorstep steps', () => {
  it('prepaid goes straight to the PIN: wrong tries are counted and explained, the 5th locks, a resend reopens, the right PIN delivers once', async () => {
    const p = await out('PREPAID');
    expect((await act(p.aid, 'start-handover')).json()).toEqual({ status: 'AWAITING_OTP', version: 2 });
    const { wrong } = await pinOf(p.aid);
    const key = randomUUID(), body = { expected_version: 2, otp: wrong };
    const first = await act(p.aid, 'submit-otp', body, RIDER, key);
    expect([...status(first), details(first)]).toEqual([422, 'INVALID_OTP', { attempts_left: 4, latest: { status: 'AWAITING_OTP', version: 3 } }]);
    const again = await act(p.aid, 'submit-otp', body, RIDER, key); // a resent request is not a second wrong try
    expect([...status(again), details(again)]).toEqual([422, 'INVALID_OTP', details(first)]);
    expect((await asg(p.aid)).otp_attempts).toBe(1);
    expect((await bag(p.aid)).otp_attempts_left).toBe(4); // Stryker 2026-12-20: the rider app counts down, not up
    expect(status(await act(p.aid, 'submit-otp', { expected_version: 2, otp: wrong }))).toEqual([409, 'VERSION_CONFLICT']);
    for (const bad of ['123', '12345', 1234, 'abcd']) expect(code(await act(p.aid, 'submit-otp', { otp: bad }))).toBe('VALIDATION_ERROR');
    for (let i = 2; i <= 4; i++) expect(code(await act(p.aid, 'submit-otp', { otp: wrong }))).toBe('INVALID_OTP');
    expect(status(await act(p.aid, 'submit-otp', { otp: wrong }))).toEqual([409, 'OTP_LOCKED']);
    expect(status(await act(p.aid, 'submit-otp', { otp: (await pinOf(p.aid)).right }))).toEqual([409, 'OTP_LOCKED']);
    await runCmd(h, { machine: 'assignment', id: p.aid, event: 'COUNTER_RESEND_OTP', actor: 'COUNTER', actorId: ids[COUNTER]! });

    const good = { expected_version: (await asg(p.aid)).version, otp: (await pinOf(p.aid)).right }, k2 = randomUUID();
    const done = await act(p.aid, 'submit-otp', good, RIDER, k2);
    expect([done.statusCode, done.json()]).toEqual([200, { status: 'COMPLETED', delivered_at: expect.any(String) }]);
    expect((await act(p.aid, 'submit-otp', good, RIDER, k2)).json()).toEqual(done.json());
    expect(await orderStatus(p.order)).toBe('DELIVERED');
  });

  it('COD: cash first, PIN second; two cash taps record one liability of exactly the order total; a failure request freezes the bag', async () => {
    const p = await out('COD');
    for (const path of ['confirm-cash', 'doorstep-qr']) expect(status(await act(p.aid, path))).toEqual([409, 'INVALID_STATE_TRANSITION']); // not at the door yet
    await act(p.aid, 'start-handover');
    expect(status(await act(p.aid, 'submit-otp', { otp: (await pinOf(p.aid)).right }))).toEqual([409, 'INVALID_STATE_TRANSITION']); // Invariant 7
    const taps = await Promise.all([act(p.aid, 'confirm-cash', { expected_version: 2 }), act(p.aid, 'confirm-cash', { expected_version: 2 })]);
    expect(taps.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(taps.find((r) => r.statusCode === 200)!.json()).toEqual({ cod_status: 'CASH_COLLECTED', assignment_status: 'AWAITING_OTP', version: 3 });
    expect(await cash(p.order)).toEqual([{ status: 'PENDING_HANDOVER', amount: p.total, rider: ids[RIDER] }]);

    expect(code(await act(p.aid, 'request-failure', { reason: '   ' }))).toBe('VALIDATION_ERROR');
    expect((await act(p.aid, 'request-failure', { reason: `Lakshmi Devi ${p.phone} will not open` })).json()).toEqual({ status: 'FAILURE_REQUESTED', version: 4 });
    expect((await h.q(`SELECT reason FROM order_state_events WHERE aggregate_id = $1 AND to_status = 'FAILURE_REQUESTED'`, [p.aid])).rows).toEqual([{ reason: 'WITHHELD - CUSTOMER DETAILS' }]);
    expect(status(await act(p.aid, 'submit-otp', { otp: (await pinOf(p.aid)).right }))).toEqual([409, 'INVALID_STATE_TRANSITION']);
  });
});

/** The app with the other doorstep setting (BD-78); a restart also opens new rate-limit windows. */
const qrMode = async (m: 'hosted_url' | 's2s_qrcode') => { h.config = { ...h.config, CASHFREE_DOORSTEP_QR_MODE: m }; await h.restart(); };
const payUrl = (attemptId: string) => `${h.config.APP_ORIGIN}/pay/doorstep?aid=${attemptId}`;

describe('#44 doorstep QR (RT-03, AT-03)', () => {
  afterAll(() => qrMode('hosted_url'));
  it.each([
    { mode: 'hosted_url', shows: 'the address of the hosted checkout page', upiQrCalls: 0, answer: (id: string) => ({ qr_mode: 'HOSTED_URL', payment_link_url: payUrl(id), qr_payload: payUrl(id) }) },
    { mode: 's2s_qrcode', shows: 'a ready UPI QR', upiQrCalls: 3, answer: () => ({ qr_mode: 'UPI_QR', payment_link_url: null, qr_payload: expect.stringMatching(/^data:image\/png;base64,/) }) },
  ] as const)('$mode shows $shows: two taps at once share one attempt; the QR can be shown again; a UPI payment settles the COD and no cash is owed', async (m) => {
    await qrMode(m.mode);
    const upiQr = vi.spyOn(cf, 'createUpiQr'), create = vi.spyOn(cf, 'createOrder');
    const p = await atDoor();
    const taps = await Promise.all([act(p.aid, 'doorstep-qr'), act(p.aid, 'doorstep-qr')]);
    const [a] = await attempts(p.order);
    for (const r of [...taps, await act(p.aid, 'doorstep-qr')]) { // the third: the rider's page reloaded
      expect([r.statusCode, DoorstepQrResponseSchema.parse(r.json())]).toEqual([201, { attempt_id: a!.id, gateway_order_id: a!.gid, ...m.answer(a!.id), expires_at: expect.any(String) }]);
    }
    expect(upiQr).toHaveBeenCalledTimes(m.upiQrCalls);
    expect(create.mock.calls.find(([i]) => i.attemptId === a!.id)![0].returnUrl).toBe(m.mode === 'hosted_url' ? payUrl(a!.id) : undefined); // where Cashfree sends the customer after paying
    upiQr.mockRestore();
    create.mockRestore();
    const ttl = Date.parse((taps[0]!.json() as { expires_at: string }).expires_at) - Date.now();
    expect(ttl).toBeGreaterThan(15 * 60_000);
    expect(ttl).toBeLessThanOrEqual(16 * 60_000 + 1000); // what the customer really has (BD-109: Cashfree's 16 min), not our 28 min recon window
    expect((await attempts(p.order)).map((x) => x.status)).toEqual(['PENDING']);
    expect(await cod(p.order)).toEqual({ status: 'UPI_QR_PENDING', attempt: a!.id });
    expect((await bag(p.aid)).doorstep_attempt_id).toBe(a!.id); // "Check Payment Status" survives a reload (#12)
    expect(reconJobs(a!.id)).toEqual([['1', 27 * 60]]); // BD-109: one look a minute before the 28 min expiry
    expect(status(await act(p.aid, 'confirm-cash'))).toEqual([409, 'INVALID_STATE_TRANSITION']); // the QR is live: only switch-cash may take cash

    await capture(p, a!.id);
    expect(await bag(p.aid)).toMatchObject({ status: 'AWAITING_OTP', cod_status: 'SETTLED_VIA_PG', collect_paise: 0 });
    expect(await cash(p.order)).toEqual([]);
  });

  it.each([
    { mode: 'hosted_url', name: 'create timed out', script: () => cf.next('createOrder', { kind: 'unknown' }), first: 'INITIATED', after: ['PENDING'] },
    { mode: 's2s_qrcode', name: 'the QR call timed out', script: () => cf.next('createUpiQr', { kind: 'unknown' }), first: 'INITIATED', after: ['PENDING'] },
    { mode: 'hosted_url', name: 'create refused', script: () => cf.next('createOrder', { kind: 'failed', value: { status: 400, code: 'x' } }), first: 'FAILED', after: ['FAILED', 'PENDING'] },
    { mode: 's2s_qrcode', name: 'the QR call refused', script: () => cf.next('createUpiQr', { kind: 'failed', value: { status: 400, code: 'request_failed' } }), first: 'FAILED', after: ['FAILED', 'PENDING'] },
  ] as const)('$mode, $name: 503 to retry, the COD stays UNCOLLECTED, and the next tap shows a QR', async (c) => {
    await qrMode(c.mode);
    const p = await atDoor(), key = randomUUID();
    c.script();
    const r = await act(p.aid, 'doorstep-qr', {}, RIDER, key);
    expect(status(r)).toEqual([503, 'GATEWAY_TIMEOUT_RETRY']);
    expect(await cod(p.order)).toEqual({ status: 'UNCOLLECTED', attempt: null });
    const [a] = await attempts(p.order);
    expect([a!.status, reconJobs(a!.id)]).toEqual([c.first, c.first === 'INITIATED' ? [['0', 15]] : []]);
    expect((await act(p.aid, 'doorstep-qr', {}, RIDER, key)).statusCode).toBe(201);
    expect((await attempts(p.order)).map((a) => a.status)).toEqual(c.after);
    expect(await cod(p.order)).toMatchObject({ status: 'UPI_QR_PENDING' });
  });

  it('cash taken while Cashfree was still answering: no QR is shown, the attempt is stopped, the cash stands', async () => {
    const p = await atDoor();
    const real = cf.createUpiQr.bind(cf);
    cf.createUpiQr = async (i) => { expect((await act(p.aid, 'confirm-cash')).statusCode).toBe(200); return real(i); };
    try { expect(status(await act(p.aid, 'doorstep-qr'))).toEqual([409, 'VERSION_CONFLICT']); } finally { cf.createUpiQr = real; }
    const [a] = await attempts(p.order);
    expect([a!.status, (await cf.getOrder(a!.gid))]).toMatchObject(['TERMINATION_PENDING', { value: { status: 'TERMINATED' } }]);
    expect([(await cod(p.order)).status, (await cash(p.order)).length]).toEqual(['CASH_COLLECTED', 1]);
  });

  it('a QR that ran out unpaid before anyone saw it is replaced; one that was shown says so and only cash is left', async () => {
    const p = await atDoor();
    cf.next('createUpiQr', { kind: 'unknown' });
    await act(p.aid, 'doorstep-qr');
    const [a] = await attempts(p.order);
    expect(await h.t.app.reconcileAttempt(a!.id)).toBe('UNCHANGED'); // PENDING would strand it: no QR, and no way to open another
    cf.setStatus(a!.gid, 'EXPIRED');
    expect(code(await act(p.aid, 'doorstep-qr'))).toBe('GATEWAY_TIMEOUT_RETRY');
    expect((await act(p.aid, 'doorstep-qr')).statusCode).toBe(201);
    const [, b] = await attempts(p.order);
    cf.setStatus(b!.gid, 'EXPIRED');
    const late = await act(p.aid, 'doorstep-qr');
    expect([...status(late), reason(late)]).toEqual([409, 'INVALID_STATE_TRANSITION', 'QR_EXPIRED_SWITCH_TO_CASH']);
    expect((await act(p.aid, 'switch-cash')).json()).toMatchObject({ cod_status: 'CASH_COLLECTED' });
  });
});

describe('A-23 the customer opens the hosted doorstep checkout (BD-78)', () => {
  beforeAll(() => h.restart());
  const open = (id: string) => h.t.app.inject({ method: 'GET', url: `/api/payments/${id}/doorstep`, headers: { 'x-real-ip': h.ip() } });
  const seen = async (id: string) => { const r = await open(id); expect(r.statusCode, r.body).toBe(200); return DoorstepCheckoutResponseSchema.parse(r.json()); };
  const withQr = async () => { const p = await atDoor(); expect((await act(p.aid, 'doorstep-qr')).statusCode).toBe(201); return { ...p, a: (await attempts(p.order))[0]! }; };
  const webhook = (type: string, gid: string, paise: number) => {
    const raw = JSON.stringify({ type, data: { order: { order_id: gid }, payment: { cf_payment_id: randomUUID(), payment_amount: paise / 100, payment_message: 'Wrong UPI PIN', payment_group: 'upi' } } });
    const ts = String(h.clock);
    return h.t.app.inject({ method: 'POST', url: '/api/webhooks/cashfree', payload: raw, headers: { 'content-type': 'application/json', 'x-real-ip': h.ip(), 'x-webhook-timestamp': ts,
      'x-webhook-signature': createHmac('sha256', h.config.CASHFREE_CLIENT_SECRET).update(ts + raw).digest('base64') } });
  };

  it('without signing in: only a shown doorstep QR opens, with nothing personal; paid is settled at once, even before the webhook', async () => {
    const p = await withQr();
    const r = await open(p.a.id);
    expect([r.statusCode, r.headers['cache-control'], DoorstepCheckoutResponseSchema.parse(r.json())]).toEqual([200, 'no-store',
      { status: 'OPEN', payment_session_id: `session_mock_${p.a.gid}`, amount_paise: p.total, expires_at: expect.any(String) }]);

    for (const o of [{ kind: 'unknown' }, { kind: 'ok', value: { cfOrderId: null, orderId: p.a.gid, status: 'ACTIVE', paymentSessionId: null } }] as const) {
      cf.next('getOrder', o); // no answer, or an open order without its session: try again, never "closed"
      expect(status(await open(p.a.id))).toEqual([503, 'GATEWAY_TIMEOUT_RETRY']);
    }
    cf.markPaid(p.a.gid); // Cashfree sends the customer back to the page before its webhook arrives
    expect([await seen(p.a.id), await seen(p.a.id)]).toEqual([{ status: 'PAID' }, { status: 'PAID' }]);
    expect(await bag(p.aid)).toMatchObject({ status: 'AWAITING_OTP', cod_status: 'SETTLED_VIA_PG', collect_paise: 0 });

    const checkout = (await h.q<{ id: string }>(`SELECT id FROM payment_attempts WHERE purpose = 'CHECKOUT_PREPAID' LIMIT 1`)).rows[0]!.id;
    const q = await atDoor();
    cf.next('createOrder', { kind: 'unknown' });
    await act(q.aid, 'doorstep-qr');
    for (const id of [randomUUID(), checkout, (await attempts(q.order))[0]!.id]) expect(status(await open(id)), id).toEqual([404, 'NOT_FOUND']); // unknown; a checkout payment; a QR nobody was shown
    expect(status(await open('not-a-uuid'))).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('closed means closed: after expiry, after cash, and after a failed try, which also closes the Cashfree order so no second try can be paid into it', async () => {
    const late = await withQr();
    cf.setStatus(late.a.gid, 'EXPIRED');
    expect(await seen(late.a.id)).toEqual({ status: 'CLOSED' });

    const paidCash = await withQr();
    expect((await act(paidCash.aid, 'switch-cash')).statusCode).toBe(200);
    expect(await seen(paidCash.a.id)).toEqual({ status: 'CLOSED' });

    for (const [type, to] of [['PAYMENT_FAILED_WEBHOOK', 'FAILED'], ['PAYMENT_USER_DROPPED_WEBHOOK', 'USER_DROPPED']] as const) {
      const p = await withQr();
      if (to === 'USER_DROPPED') cf.next('terminateOrder', { kind: 'unknown' }); // best effort: Cashfree still gets its 200
      expect((await webhook(type, p.a.gid, p.total)).statusCode).toBe(200);
      expect([(await attempts(p.order))[0]!.status, await cf.getOrder(p.a.gid)]).toMatchObject([to, { value: { status: to === 'FAILED' ? 'TERMINATED' : 'ACTIVE' } }]);
      expect(await seen(p.a.id)).toEqual({ status: 'CLOSED' });
      const again = await act(p.aid, 'doorstep-qr');
      expect([...status(again), reason(again)]).toEqual([409, 'INVALID_STATE_TRANSITION', 'QR_EXPIRED_SWITCH_TO_CASH']);
      expect((await act(p.aid, 'switch-cash')).json()).toMatchObject({ cod_status: 'CASH_COLLECTED' });
    }

    await qrMode('s2s_qrcode'); // a native QR ends by itself on a failed try: nothing more is sent
    const native = await withQr();
    const stop = vi.spyOn(cf, 'terminateOrder');
    expect((await webhook('PAYMENT_FAILED_WEBHOOK', native.a.gid, native.total)).statusCode).toBe(200);
    expect([(await attempts(native.order))[0]!.status, stop.mock.calls.length]).toEqual(['FAILED', 0]);
    stop.mockRestore();
    await qrMode('hosted_url');
  });
});

describe('#45 switch to cash (C1:L397, AT-03)', () => {
  beforeAll(() => h.restart()); // a fresh 20/min window for this rider
  const withQr = async () => { const p = await atDoor(); expect((await act(p.aid, 'doorstep-qr')).statusCode).toBe(201); return { ...p, a: (await attempts(p.order))[0]! }; };

  it.each([
    { name: 'Cashfree stops the QR', script: () => undefined, attempt: 'TERMINATED', cod: 'CASH_COLLECTED' },
    { name: 'the stop call times out', script: () => cf.next('terminateOrder', { kind: 'unknown' }), attempt: 'TERMINATION_PENDING', cod: 'CASH_COLLECTED' },
    { name: 'the customer had already paid', script: (gid: string) => cf.markPaid(gid), attempt: 'CAPTURED', cod: 'SETTLED_VIA_PG' },
  ])('$name: the attempt ends $attempt, the COD $cod, the PIN step opens, and a replay changes nothing', async (c) => {
    const p = await withQr(), key = randomUUID(), body = { expected_version: 2 };
    c.script(p.a.gid);
    const r = await act(p.aid, 'switch-cash', body, RIDER, key);
    expect([r.statusCode, r.json()]).toEqual([200, { cod_status: c.cod, assignment_status: 'AWAITING_OTP', version: 3 }]);
    expect((await act(p.aid, 'switch-cash', body, RIDER, key)).json()).toEqual(r.json());
    expect([(await attempts(p.order))[0]!.status, (await cod(p.order)).status]).toEqual([c.attempt, c.cod]);
    expect(await cash(p.order)).toEqual(c.cod === 'CASH_COLLECTED' ? [{ status: 'PENDING_HANDOVER', amount: p.total, rider: ids[RIDER] }] : []);
    if (c.attempt === 'TERMINATION_PENDING') { // paid after all: the customer gets that money back, the cash stands
      await capture(p, p.a.id);
      expect((await h.q('SELECT reason, amount_paise FROM refund_ledger WHERE payment_attempt_id = $1', [p.a.id])).rows).toEqual([{ reason: 'DOORSTEP_DUPLICATE_QR', amount_paise: p.total }]);
    }
  });

  it('paid but unreadable: 503 and no cash is recorded; reassigned during the call: refused and no cash is recorded; no QR: refused', async () => {
    const p = await withQr();
    cf.markPaid(p.a.gid);
    cf.next('getPayments', { kind: 'unknown' });
    expect(status(await act(p.aid, 'switch-cash'))).toEqual([503, 'GATEWAY_TIMEOUT_RETRY']);
    expect([(await cod(p.order)).status, await cash(p.order)]).toEqual(['UPI_QR_PENDING', []]);
    expect((await act(p.aid, 'switch-cash')).json()).toMatchObject({ cod_status: 'SETTLED_VIA_PG' });

    const q = await withQr();
    await h.q('UPDATE staff_users SET is_on_duty = true WHERE id = $1', [ids[RIDER2]]);
    const real = cf.terminateOrder.bind(cf);
    cf.terminateOrder = async (g) => { await reassign(q.aid); return real(g); };
    try { expect(status(await act(q.aid, 'switch-cash'))).toEqual([409, 'ASSIGNMENT_REVOKED']); } finally { cf.terminateOrder = real; }
    expect([(await cod(q.order)).status, await cash(q.order)]).toEqual(['UNCOLLECTED', []]);
    expect(status(await act((await atDoor()).aid, 'switch-cash'))).toEqual([409, 'INVALID_STATE_TRANSITION']);
  });
});

describe('#47 offline handover (RT-04, AT-04 server side)', () => {
  beforeAll(() => h.restart());
  const sync = (aid: string, b: Record<string, unknown>, key?: string) =>
    call(RIDER, 'POST', `/api/assignments/${aid}/complete-offline-handover`, { expected_assignment_version: 1, cash_collected: true, offline_recorded_at: '2026-12-11T07:30:00.000Z', ...b }, key);

  it('right PIN: cash and delivery in one step, replayed without a 409; wrong PIN: the cash is kept, 422, and the PIN can be typed again', async () => {
    const good = await out('COD'), key = randomUUID(), body = { otp: (await pinOf(good.aid)).right };
    const r = await sync(good.aid, body, key);
    expect([r.statusCode, r.json()]).toEqual([200, { status: 'COMPLETED', delivered_at: expect.any(String) }]);
    const replay = await sync(good.aid, body, key); // the phone died before it deleted the queued item
    expect([replay.statusCode, replay.json()]).toEqual([200, r.json()]);
    expect([await orderStatus(good.order), await cash(good.order)]).toEqual(['DELIVERED', [{ status: 'PENDING_HANDOVER', amount: good.total, rider: ids[RIDER] }]]);
    expect((await h.q(`SELECT reason FROM order_state_events WHERE aggregate_id = $1 AND to_status = 'COMPLETED'`, [good.aid])).rows).toEqual([{ reason: 'OFFLINE 2026-12-11T07:30:00.000Z' }]);

    const typo = await out('COD'), k2 = randomUUID(), { right, wrong } = await pinOf(typo.aid);
    const w = await sync(typo.aid, { otp: wrong }, k2);
    expect([...status(w), details(w)]).toEqual([422, 'INVALID_OTP_CASH_RECORDED', { attempts_left: 4, latest: { status: 'AWAITING_OTP', version: 2 } }]);
    const w2 = await sync(typo.aid, { otp: wrong }, k2);
    expect([...status(w2), details(w2)]).toEqual([422, 'INVALID_OTP_CASH_RECORDED', details(w)]);
    expect([await asg(typo.aid), (await cod(typo.order)).status, (await cash(typo.order)).length]).toEqual([{ status: 'AWAITING_OTP', version: 2, otp_attempts: 1 }, 'CASH_COLLECTED', 1]);
    expect((await act(typo.aid, 'submit-otp', { otp: right })).statusCode).toBe(200);

    // BD-135: C1:L354 takes an offline handover only before the PIN step, so the phone sends a corrected PIN as #46.
    const fix = await out('COD'), f = await pinOf(fix.aid);
    const bad = await sync(fix.aid, { otp: f.wrong });
    const { version } = (details(bad) as { latest: { version: number } }).latest;
    expect((await sync(fix.aid, { otp: f.right, expected_assignment_version: version })).statusCode).toBe(409);
    const fixed = await act(fix.aid, 'submit-otp', { expected_version: version, otp: f.right });
    expect([fixed.statusCode, await orderStatus(fix.order), (await cash(fix.order)).length]).toEqual([200, 'DELIVERED', 1]);
  });

  it('COD without the cash is refused whole; a live QR must be switched first; prepaid needs no cash; a wrong prepaid PIN is plain INVALID_OTP', async () => {
    const p = await out('COD');
    const no = await sync(p.aid, { cash_collected: false, otp: (await pinOf(p.aid)).right });
    expect([...status(no), reason(no)]).toEqual([400, 'VALIDATION_ERROR', 'CASH_AMOUNT_MISMATCH']);
    expect([(await asg(p.aid)).status, await cash(p.order)]).toEqual(['ASSIGNED', []]);
    const q = await atDoor();
    await act(q.aid, 'doorstep-qr');
    const qr = await sync(q.aid, { expected_assignment_version: 2, otp: (await pinOf(q.aid)).right });
    expect([...status(qr), reason(qr)]).toEqual([409, 'INVALID_STATE_TRANSITION', 'SWITCH_QR_TO_CASH_FIRST']);
    const u = await out('PREPAID'), pin = await pinOf(u.aid);
    expect(code(await sync(u.aid, { cash_collected: false, otp: pin.wrong }))).toBe('INVALID_OTP');
    expect((await act(u.aid, 'submit-otp', { otp: pin.right })).statusCode).toBe(200);
  });
});

describe('#49 a revoked rider (C1:L361, C1:L993)', () => {
  beforeAll(() => h.restart());
  it('every late action answers ASSIGNMENT_REVOKED whatever its version; the cash report is one DISPUTED row and never blocks the new rider', async () => {
    const p = await out('COD');
    await h.q('UPDATE staff_users SET is_on_duty = true WHERE id = $1', [ids[RIDER2]]);
    const report = (b: Record<string, unknown> = {}, who = RIDER, key?: string) => call(who, 'POST', `/api/assignments/${p.aid}/report-revoked-cash`, b, key);
    expect(status(await report())).toEqual([409, 'INVALID_STATE_TRANSITION']); // still their bag
    const next = (await reassign(p.aid)).transitions.find((t) => t.machine === 'assignment' && t.from === null)!.id;
    const offline = { expected_assignment_version: 1, cash_collected: true, otp: '1234', offline_recorded_at: '2026-12-11T07:30:00.000Z' };
    for (const [path, b] of [['start-handover', {}], ['confirm-cash', {}], ['doorstep-qr', {}], ['switch-cash', {}], ['submit-otp', { otp: '1234' }], ['request-failure', { reason: 'Door locked' }]] as const) {
      for (const expected_version of [1, 2]) expect([path, code(await act(p.aid, path, { ...b, expected_version }))]).toEqual([path, 'ASSIGNMENT_REVOKED']);
    }
    expect(status(await call(RIDER, 'POST', `/api/assignments/${p.aid}/complete-offline-handover`, offline))).toEqual([409, 'ASSIGNMENT_REVOKED']);
    expect((await bags()).assignments).toEqual([]);

    const note = { note: `gave ${p.phone} change` };
    const both = await Promise.all([report(note), report(note)]);
    for (const r of [...both, await report()]) expect([r.statusCode, r.json()]).toEqual([201, { ledger_status: 'DISPUTED' }]);
    expect(await cash(p.order)).toEqual([{ status: 'DISPUTED', amount: p.total, rider: ids[RIDER] }]);
    const ev = (await h.q<{ reason: string | null }>(`SELECT reason FROM order_state_events WHERE order_id = $1 AND to_status = 'DISPUTED'`, [p.order])).rows;
    expect(ev).toEqual([{ reason: 'WITHHELD - CUSTOMER DETAILS' }]);
    expect((await bags()).cash_in_hand_paise).toBe((await h.q<{ n: number }>(`SELECT COALESCE(sum(amount_paise), 0)::int AS n FROM cash_handover_ledger WHERE rider_id = $1 AND status = 'PENDING_HANDOVER'`, [ids[RIDER]])).rows[0]!.n);

    await act(next, 'start-handover', {}, RIDER2);
    expect((await act(next, 'confirm-cash', {}, RIDER2)).statusCode).toBe(200);
    expect((await act(next, 'submit-otp', { otp: (await pinOf(next)).right }, RIDER2)).statusCode).toBe(200);
    expect((await cash(p.order)).map((c) => [c.status, c.rider])).toEqual([['DISPUTED', ids[RIDER]], ['PENDING_HANDOVER', ids[RIDER2]]]);
    const seen = async (who: string) => RiderHistoryResponseSchema.parse((await call(who, 'GET', '/api/delivery/history?limit=100')).json()).data.map((d) => d.assignment_id).filter((a) => a === p.aid || a === next);
    expect([await seen(RIDER), await seen(RIDER2)]).toEqual([[p.aid], [next]]); // each rider their own part of one order

    const u = await out('PREPAID');
    await reassign(u.aid);
    const none = await call(RIDER, 'POST', `/api/assignments/${u.aid}/report-revoked-cash`, {});
    expect([...status(none), reason(none)]).toEqual([409, 'INVALID_STATE_TRANSITION', 'NOT_A_COD_ORDER']);
  });
});
