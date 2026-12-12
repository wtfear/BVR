// Staff routes #26-#39 on live PG16 (Slice 2.10, BD-76): API:L175-L188; C1 SM3/SM4/SM6/SM7; PRD §7; AT-11 (part),
// AT-14 parts 2, 4, 5. Requests go through the real login, guards, idempotency and executor.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DispatchableResponseSchema, KitchenOrderSchema, OrderDetailSchema, SettlementsResponseSchema, SSE_PAYLOAD_SCHEMAS, type OrderDetail } from '@bvr/contracts';
import { GraphChanged } from '@bvr/fsm';
import { MockCashfree } from '../src/adapters/cashfree.js';
import { ADMIN, AuthHarness, code, COUNTER, KOT, reason, RIDER, RIDER2, type Res } from './support/authHarness.js';
import { jsonHeaders } from './support/app.js';
import { dispatch, LUNCH, placedOrder, post, runCmd, type Placed } from './support/checkoutFlow.js';

const h = new AuthHarness();
const cf = new MockCashfree();
const published: Array<{ type: string; payload: Record<string, unknown> }> = [];
const at: Record<string, string> = {};
const ids: Record<string, string> = {};

beforeAll(async () => {
  h.clock = LUNCH;
  h.adapters = { cashfree: cf, turnstile: { verify: async () => true } };
  h.extra = { staffEvents: { publish: (type, payload) => { published.push({ type, payload: payload as Record<string, unknown> }); } } };
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()');
  for (const p of [ADMIN, COUNTER, KOT, RIDER, RIDER2]) ids[p] = (await h.staffRow(p)).id;
  at[COUNTER] = (await h.deviceSession(COUNTER)).at;
  at[KOT] = (await h.deviceSession(KOT)).at;
  at[RIDER] = (await h.session(RIDER)).at;
  at[ADMIN] = (await h.adminSession()).at;
}, 60_000);
afterAll(() => h.teardown());
beforeEach(() => { published.length = 0; h.jobs.length = 0; });

const call = (who: string, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown, key: string = randomUUID()): Promise<Res> =>
  h.t.app.inject({ method, url, cookies: { ngr_staff_at: at[who]! }, headers: { 'x-real-ip': h.ip(), ...(method === 'GET' ? {} : { ...jsonHeaders, 'idempotency-key': key }) },
    ...(body === undefined ? {} : { payload: body as object }) });
const get = async (id: string, who = COUNTER) => OrderDetailSchema.parse((await call(who, 'GET', `/api/orders/${id}`)).json());
async function event(id: string, name: string, body: Record<string, unknown> = {}, who = COUNTER, key?: string): Promise<Res> {
  const v = (await h.q<{ version: number }>('SELECT version FROM orders WHERE id = $1', [id])).rows[0]?.version ?? 1;
  return call(who, 'POST', `/api/orders/${id}/transition`, { event: name, expected_version: v, ...body }, key);
}
const ok = (r: Res): OrderDetail => { expect(r.statusCode, r.body).toBe(200); return (r.json() as { order: OrderDetail }).order; };
const jobs = async (id: string) => (await h.q<{ job_type: string; printer_role: string; status: string; bytes: string }>(
  `SELECT job_type, printer_role, status, payload_escpos AS bytes FROM print_jobs WHERE order_id = $1 ORDER BY id`, [id])).rows;
const slip = (b: string) => Buffer.from(b, 'base64').toString('latin1');
const mode = (m: 'KDS' | 'PRINTER_KOT') => h.q(`UPDATE store_settings SET value_json = jsonb_set(value_json, '{mode}', to_jsonb($1::text)) WHERE key = 'kitchen_mode'`, [m]);
const onDuty = (p: string, v = true) => h.q('UPDATE staff_users SET is_on_duty = $2 WHERE id = $1', [ids[p], v]);

/** A dispatched COD order: the placed prepaid order rewritten as COD (no cookie-bound COD checkout needed here). */
async function codOut(rider = RIDER): Promise<Placed & { aid: string }> {
  const p = await placedOrder(h);
  await h.q(`UPDATE orders SET payment_mode = 'COD' WHERE id = $1`, [p.order]);
  return { ...p, aid: await dispatch(h, p.order, rider, COUNTER) };
}
async function cashCollected(rider = RIDER) {
  const p = await codOut(rider);
  await runCmd(h, { machine: 'assignment', id: p.aid, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: ids[rider]! });
  await runCmd(h, { machine: 'cod', id: p.order, event: 'CONFIRM_FIXED_CASH', actor: 'DELIVERY_BOY', actorId: ids[rider]! });
  return p;
}
/** Deliveries from other tests must not fill the riders' five bags. */
const emptyBags = () => h.q(`UPDATE delivery_assignments SET status = 'REVOKED' WHERE status IN ('ASSIGNED','AWAITING_COD_SETTLEMENT','AWAITING_OTP','OTP_LOCKED','FAILURE_REQUESTED')`);

describe('#26 / #27 order reads (BD-R23)', () => {
  it('COUNTER and ADMIN get the full order; KOT gets no name, phone, address, rider, price or status token', async () => {
    const p = await placedOrder(h);
    await h.q(`UPDATE orders SET special_instructions = 'less spicy' WHERE id = $1`, [p.order]);
    await dispatch(h, p.order, RIDER, COUNTER);
    const full = await get(p.order);
    expect(full).toMatchObject({ customer: { name: 'Lakshmi Devi', phone_e164: p.phone, address: { house_no: '4-2' } }, status: 'DISPATCHED', assignment: { rider_id: ids[RIDER], status: 'ASSIGNED', version: 1 } });
    expect((await get(p.order, ADMIN)).customer.phone_e164).toBe(p.phone);
    for (const r of [await call(KOT, 'GET', `/api/orders/${p.order}`), await call(KOT, 'GET', '/api/orders?limit=100')]) {
      expect(r.statusCode).toBe(200);
      for (const secret of ['Lakshmi', p.phone, p.phone.slice(3), 'Prakasham', 'SBI Main', '4-2', RIDER, 'paise', p.token]) expect(r.body, secret).not.toContain(secret);
    }
    expect(KitchenOrderSchema.parse((await call(KOT, 'GET', `/api/orders/${p.order}`)).json())).toMatchObject({ special_instructions: 'less spicy', note_withheld: false });
    expect(JSON.stringify(full)).not.toContain(p.token);
    expect(JSON.stringify(full)).not.toMatch(/otp_(hash|salt|ciphertext|expires)|delivery_pin|status_token/);
  });

  it('a note that names the customer is withheld from KOT and still shown to the Counter (BD-59)', async () => {
    const p = await placedOrder(h);
    await h.q(`UPDATE orders SET special_instructions = $2 WHERE id = $1`, [p.order, `call ${p.phone.slice(3, 8)} ${p.phone.slice(8)} lakshmi devi`]);
    expect((await call(KOT, 'GET', `/api/orders/${p.order}`)).json()).toMatchObject({ special_instructions: null, note_withheld: true });
    expect((await get(p.order)).special_instructions).toContain('lakshmi devi');
  });

  it('filters by status and IST date, pages newest first without repeats, and refuses bad queries', async () => {
    const [a, b, c] = [await placedOrder(h), await placedOrder(h), await placedOrder(h)];
    // 18:31 UTC on the 1st is 00:01 IST on the 2nd
    await h.q(`UPDATE orders SET created_at = '2026-11-01T18:31:00Z' WHERE id = $1`, [a.order]);
    await h.q(`UPDATE orders SET created_at = '2026-11-01T18:29:00Z' WHERE id = $1`, [b.order]);
    type Page = { data: Array<{ id: string }>; pagination: { limit: number; next_cursor: string | null; has_more: boolean } };
    const list = async (q: string) => { const r = await call(COUNTER, 'GET', `/api/orders?${q}`); expect(r.statusCode, r.body).toBe(200); return r.json() as Page; };
    expect((await list('date_ist=2026-11-02')).data.map((o) => o.id)).toEqual([a.order]);
    expect((await list('date_ist=2026-11-01')).data.map((o) => o.id)).toEqual([b.order]);
    expect((await list('status=COUNTER_REJECTED,DELIVERED')).data).toEqual([]);
    const seen: string[] = [];
    for (let cursor = ''; ;) {
      const p = await list(`status=ORDER_PLACED&limit=2${cursor && `&cursor=${cursor}`}`);
      seen.push(...p.data.map((o) => o.id));
      expect(p.pagination.has_more).toBe(p.pagination.next_cursor !== null);
      if (p.pagination.next_cursor === null) break;
      cursor = p.pagination.next_cursor;
    }
    expect(seen).toEqual([...new Set(seen)].sort().reverse());
    expect(seen).toEqual(expect.arrayContaining([a.order, b.order, c.order]));
    for (const q of ['status=PAID', 'date_ist=2026-13-01', 'limit=0', 'limit=101', 'cursor=x', "cursor=' OR 1=1", 'foo=1']) {
      const r = await call(COUNTER, 'GET', `/api/orders?${encodeURI(q)}`);
      expect([r.statusCode, code(r)], q).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(code(await call(COUNTER, 'GET', `/api/orders/${randomUUID()}`))).toBe('NOT_FOUND');
    expect(code(await call(RIDER, 'GET', '/api/orders'))).toBe('FORBIDDEN_ROLE');
  });
});

describe('#28 transitions', () => {
  it('COUNTER_ACCEPT returns the new order, prints one KOT, and a replay answers the same without acting twice', async () => {
    const p = await placedOrder(h);
    const key = randomUUID();
    const body = { event: 'COUNTER_ACCEPT', expected_version: 1 };
    const url = `/api/orders/${p.order}/transition`;
    expect(ok(await call(COUNTER, 'POST', url, body, key))).toMatchObject({ id: p.order, status: 'KOT_PREPARING', version: 2, kitchen_mode_snapshot: 'PRINTER_KOT' });
    expect(ok(await call(COUNTER, 'POST', url, body, key))).toMatchObject({ status: 'KOT_PREPARING', version: 2 });
    expect((await jobs(p.order)).map((j) => j.job_type)).toEqual(['KOT_SLIP']);
    expect(code(await call(COUNTER, 'POST', url, { ...body, expected_version: 2 }, key))).toBe('IDEMPOTENCY_HASH_MISMATCH');
    // the stored replay holds no customer data: only which order it was
    const stored = (await h.q<{ j: unknown }>('SELECT response_json AS j FROM idempotency_keys WHERE key = $1', [key])).rows[0]!.j;
    expect(JSON.stringify(stored)).not.toMatch(/Lakshmi|\+91|Prakasham/);
  });

  it('a stale expected_version is VERSION_CONFLICT with the latest state, and nothing changes; two taps race to one win', async () => {
    const p = await placedOrder(h);
    const stale = await call(COUNTER, 'POST', `/api/orders/${p.order}/transition`, { event: 'COUNTER_ACCEPT', expected_version: 9 });
    expect([stale.statusCode, code(stale)]).toEqual([409, 'VERSION_CONFLICT']);
    expect(stale.json()).toMatchObject({ error: { details: { latest: { status: 'ORDER_PLACED', version: 1 } } } });
    const two = await Promise.all([0, 1].map(() => call(COUNTER, 'POST', `/api/orders/${p.order}/transition`, { event: 'COUNTER_ACCEPT', expected_version: 1 })));
    expect(two.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await jobs(p.order)).toHaveLength(1);
  });

  it('each event only from the roles of its C1 rows; system events are not accepted at all (G4)', async () => {
    const p = await placedOrder(h);
    const roles: Array<[string, string[]]> = [
      ['COUNTER_ACCEPT', [KOT, ADMIN]], ['COUNTER_REJECT', [KOT, ADMIN]], ['COUNTER_CANCEL_OVERRIDE', [KOT]], ['COUNTER_APPROVE_EXCEPTION', [KOT]],
      ['ASSIGN_RIDER_DISPATCH', [KOT, ADMIN]], ['KOT_ACCEPT', [COUNTER, ADMIN]], ['MARK_PACKED', [COUNTER, ADMIN]], ['COUNTER_REASSIGN_RIDER', [KOT, ADMIN]],
      ['ADMIN_DISPUTE_REASSIGN', [KOT, COUNTER]], ['ADMIN_DISCRETIONARY_REFUND', [KOT, COUNTER]],
    ];
    for (const [name, no] of roles) for (const who of no) expect([name, code(await event(p.order, name, {}, who))]).toEqual([name, 'FORBIDDEN_ROLE']);
    for (const name of ['ASSIGNMENT_COMPLETED', 'COD_QUEUE_TIMEOUT', 'CREATE_ORDER_CLEAN', 'PAYMENT_SUCCESS', 'SUBMIT_OTP_VALID', 'CREATE_REFUND_OBLIGATION', 'constructor']) {
      expect([name, code(await event(p.order, name, {}, ADMIN))]).toEqual([name, 'VALIDATION_ERROR']);
    }
    expect(code(await event(p.order, 'COUNTER_ACCEPT', { total_paise: 1 }))).toBe('VALIDATION_ERROR'); // strict body
    expect(code(await event(p.order, 'COUNTER_REJECT', { reason: 'x\u0000y' }))).toBe('VALIDATION_ERROR');
    expect((await get(p.order))).toMatchObject({ status: 'ORDER_PLACED', version: 1 });
    expect(code(await event(randomUUID(), 'COUNTER_ACCEPT'))).toBe('NOT_FOUND');
    expect(code(await event(randomUUID(), 'COUNTER_RESEND_OTP'))).toBe('NOT_FOUND');
    const none = await event(p.order, 'COUNTER_RESEND_OTP');
    expect([code(none), reason(none)]).toEqual(['INVALID_STATE_TRANSITION', 'NO_ASSIGNMENT']);
  });

  it('a PRINTER_KOT cancel needs the verbal stop; before printing it skips the KOT, after printing it prints a cancel slip (E25, AT-14 part 2)', async () => {
    const [before, after] = [await placedOrder(h), await placedOrder(h)];
    for (const p of [before, after]) ok(await event(p.order, 'COUNTER_ACCEPT'));
    await h.q(`UPDATE print_jobs SET status = 'PRINTED' WHERE order_id = $1`, [after.order]);
    const no = await event(before.order, 'COUNTER_CANCEL_OVERRIDE', { reason: 'Customer called' });
    expect([no.statusCode, code(no)]).toEqual([422, 'VERBAL_KITCHEN_STOP_REQUIRED']);
    expect(code(await event(before.order, 'COUNTER_CANCEL_OVERRIDE', { reason: 'x', verbal_kitchen_stop_confirmed: false }))).toBe('VERBAL_KITCHEN_STOP_REQUIRED');
    expect(code(await event(before.order, 'COUNTER_CANCEL_OVERRIDE', { verbal_kitchen_stop_confirmed: true }))).toBe('VALIDATION_ERROR');
    for (const p of [before, after]) expect(ok(await event(p.order, 'COUNTER_CANCEL_OVERRIDE', { reason: 'Customer called', verbal_kitchen_stop_confirmed: true }))).toMatchObject({ status: 'CANCELLED_BY_COUNTER', refund: { status: 'REFUND_DUE' } });
    expect((await jobs(before.order)).map((j) => [j.job_type, j.status])).toEqual([['KOT_SLIP', 'STALE_SKIPPED']]);
    expect((await jobs(after.order)).map((j) => [j.job_type, j.printer_role, j.status])).toEqual([['KOT_SLIP', 'KITCHEN_KOT', 'PRINTED'], ['KOT_CANCEL_SLIP', 'KITCHEN_KOT', 'PENDING']]);
  });

  it('the reason is kept in the audit log, without customer details (append-only rows outlive an erasure request)', async () => {
    const why = async (id: string) => (await h.q<{ reason: string | null }>(`SELECT reason FROM order_state_events WHERE aggregate = 'order' AND aggregate_id = $1 AND to_status = 'COUNTER_REJECTED'`, [id])).rows;
    const [a, b] = [await placedOrder(h), await placedOrder(h)];
    ok(await event(a.order, 'COUNTER_REJECT', { reason: 'Out of chicken' }));
    expect(await why(a.order)).toEqual([{ reason: 'Out of chicken' }]);
    const cascaded = (await h.q<{ aggregate: string; reason: string | null }>(`SELECT aggregate, reason FROM order_state_events WHERE order_id = $1 AND aggregate = 'refund'`, [a.order])).rows;
    expect(cascaded).toEqual([{ aggregate: 'refund', reason: null }]); // only the row staff acted on carries their words
    ok(await event(b.order, 'COUNTER_REJECT', { reason: `Lakshmi Devi ${b.phone} refused` }));
    expect(await why(b.order)).toEqual([{ reason: 'WITHHELD - CUSTOMER DETAILS' }]);
  });

  it('a kitchen_mode flip mid-shift leaves running orders on their own mode (AT-14 part 5)', async () => {
    await emptyBags(); await onDuty(RIDER);
    const printer = await placedOrder(h), kds = await placedOrder(h);
    ok(await event(printer.order, 'COUNTER_ACCEPT'));
    await mode('KDS');
    try {
      expect(ok(await event(kds.order, 'COUNTER_ACCEPT'))).toMatchObject({ status: 'KOT_SENT', kitchen_mode_snapshot: 'KDS' });
      expect(ok(await event(printer.order, 'ASSIGN_RIDER_DISPATCH', { rider_id: ids[RIDER] }))).toMatchObject({ status: 'DISPATCHED', kitchen_mode_snapshot: 'PRINTER_KOT' });
      // the kitchen tablet drives the KDS order, and never sees the customer in the answer either
      for (const [e, s] of [['KOT_ACCEPT', 'KOT_ACCEPTED'], ['START_COOKING', 'KOT_PREPARING'], ['MARK_PACKED', 'KOT_PACKED']]) {
        const r = await event(kds.order, e!, {}, KOT);
        expect(r.statusCode, r.body).toBe(200);
        expect(KitchenOrderSchema.parse((r.json() as { order: unknown }).order).status).toBe(s);
      }
      expect(code(await event(printer.order, 'KOT_ACCEPT', {}, KOT))).toBe('INVALID_STATE_TRANSITION');
    } finally { await mode('PRINTER_KOT'); }
  });

  it('dispatch: rider required, off duty refused unless forced (which tells the screens), five bags is the cap', async () => {
    await emptyBags(); await onDuty(RIDER2, false);
    const p = await placedOrder(h);
    ok(await event(p.order, 'COUNTER_ACCEPT'));
    expect(code(await event(p.order, 'ASSIGN_RIDER_DISPATCH'))).toBe('VALIDATION_ERROR');
    expect(code(await event(p.order, 'ASSIGN_RIDER_DISPATCH', { rider_id: ids[COUNTER] }))).toBe('VALIDATION_ERROR');
    expect(code(await event(p.order, 'ASSIGN_RIDER_DISPATCH', { rider_id: ids[RIDER2] }))).toBe('RIDER_OFF_DUTY');
    expect(published).toEqual([]);
    const key = randomUUID(), expected_version = (await get(p.order)).version;
    const go = () => call(COUNTER, 'POST', `/api/orders/${p.order}/transition`, { event: 'ASSIGN_RIDER_DISPATCH', expected_version, rider_id: ids[RIDER2], force_mark_on_duty: true }, key);
    expect(ok(await go()).assignment?.rider_id).toBe(ids[RIDER2]);
    expect(ok(await go()).status).toBe('DISPATCHED'); // a replay answers again but tells the screens nothing new
    expect(published).toEqual([{ type: 'RIDER_DUTY_UPDATED', payload: { rider_id: ids[RIDER2], is_on_duty: true, active_bags: 1, duty_updated_at: expect.any(String) } }]);
    SSE_PAYLOAD_SCHEMAS.RIDER_DUTY_UPDATED.parse(published[0]!.payload);
  });

  it('reassigning (E5) needs custody, records who took the bag back, and obeys the same duty and bag rules as a dispatch (PRD §7.1)', async () => {
    await emptyBags(); await onDuty(RIDER2, false);
    const p = await placedOrder(h);
    const aid = await dispatch(h, p.order, RIDER, COUNTER);
    const move = (b: Record<string, unknown>) => event(p.order, 'COUNTER_REASSIGN_RIDER', { expected_version: 1, rider_id: ids[RIDER2], ...b });
    expect(code(await move({}))).toBe('VALIDATION_ERROR');
    expect(code(await move({ custody_confirmed: true, expected_version: 7 }))).toBe('VERSION_CONFLICT');
    expect(code(await move({ custody_confirmed: true }))).toBe('RIDER_OFF_DUTY');
    await onDuty(RIDER2);
    const bags: string[] = [];
    for (let i = 0; i < 5; i++) bags.push(await dispatch(h, (await placedOrder(h)).order, RIDER2, COUNTER));
    expect(code(await move({ custody_confirmed: true }))).toBe('RIDER_BAG_CAP_REACHED');
    expect((await get(p.order)).assignment).toMatchObject({ id: aid, status: 'ASSIGNED' }); // refused as a whole
    await h.q(`UPDATE delivery_assignments SET status = 'REVOKED' WHERE id = $1`, [bags[0]]);
    const o = ok(await move({ custody_confirmed: true }));
    expect(o.assignment).toMatchObject({ rider_id: ids[RIDER2], status: 'ASSIGNED' });
    expect((await h.q('SELECT status, custody_confirmed_by AS by FROM delivery_assignments WHERE id = $1', [aid])).rows).toEqual([{ status: 'REVOKED', by: ids[COUNTER] }]);
    await emptyBags();
  });

  it('a failed delivery needs the call, the food back and a fault class; customer fault then lets only the Admin refund', async () => {
    await emptyBags();
    const p = await placedOrder(h);
    await dispatch(h, p.order, RIDER, COUNTER);
    expect(code(await event(p.order, 'COUNTER_CONFIRM_DELIVERY_FAILED', { failure_fault_class: 'CUSTOMER_FAULT', voice_verified: true, custody_confirmed: true }))).toBe('INVALID_STATE_TRANSITION');
    ok(await event(p.order, 'RIDER_REQUEST_FAILURE', { expected_version: 1, reason: 'Door locked', voice_verified: true }));
    for (const miss of [{ voice_verified: true }, { custody_confirmed: true }]) expect(code(await event(p.order, 'COUNTER_CONFIRM_DELIVERY_FAILED', { failure_fault_class: 'CUSTOMER_FAULT', ...miss }))).toBe('VALIDATION_ERROR');
    expect(ok(await event(p.order, 'COUNTER_CONFIRM_DELIVERY_FAILED', { failure_fault_class: 'CUSTOMER_FAULT', voice_verified: true, custody_confirmed: true })))
      .toMatchObject({ status: 'DELIVERY_FAILED', refund_eligibility: 'ADMIN_DISCRETION', refund: null, assignment: { status: 'FAILED' } });
    expect(code(await event(p.order, 'ADMIN_DISCRETIONARY_REFUND', { reason: 'Goodwill' }))).toBe('FORBIDDEN_ROLE');
    expect(code(await event(p.order, 'ADMIN_DISCRETIONARY_REFUND', { reason: 'Goodwill', expected_version: 1 }, ADMIN))).toBe('VERSION_CONFLICT');
    expect(ok(await event(p.order, 'ADMIN_DISCRETIONARY_REFUND', { reason: 'Goodwill' }, ADMIN)).refund).toMatchObject({ status: 'REFUND_DUE', amount_paise: p.total, reason: 'ADMIN_DISCRETION' });
    expect((await event(p.order, 'ADMIN_DISCRETIONARY_REFUND', { reason: 'Again' }, ADMIN)).statusCode).toBe(409);
    expect((await h.q('SELECT 1 FROM refund_ledger WHERE order_id = $1', [p.order])).rows).toHaveLength(1);
  });

  it('COD failure after the cash was taken needs the cash answer (BD-43c)', async () => {
    await emptyBags();
    const p = await cashCollected();
    const v = (await get(p.order)).assignment!.version;
    ok(await event(p.order, 'RIDER_REQUEST_FAILURE', { expected_version: v, reason: 'Wrong address', voice_verified: true }));
    const fail = { failure_fault_class: 'CUSTOMER_FAULT', voice_verified: true, custody_confirmed: true };
    expect(reason(await event(p.order, 'COUNTER_CONFIRM_DELIVERY_FAILED', fail))).toBe('CASH_RETURNED_ANSWER_REQUIRED');
    expect(ok(await event(p.order, 'COUNTER_CONFIRM_DELIVERY_FAILED', { ...fail, cash_returned: true }))).toMatchObject({ status: 'DELIVERY_FAILED', cod: { status: 'VOIDED_ON_FAILURE' } });
  });
});

describe('#29 ack-cancel', () => {
  it('the kitchen acknowledges a cancelled KDS order once; nothing else can be acknowledged', async () => {
    const [p, q] = [await placedOrder(h), await placedOrder(h)];
    const ack = (id: string, who = KOT) => call(who, 'POST', `/api/orders/${id}/ack-cancel`, {});
    await mode('KDS');
    try { ok(await event(p.order, 'COUNTER_ACCEPT')); } finally { await mode('PRINTER_KOT'); }
    expect(code(await ack(p.order))).toBe('INVALID_STATE_TRANSITION');
    ok(await event(p.order, 'COUNTER_CANCEL_OVERRIDE', { reason: 'Customer called' })); // KDS: no verbal stop needed
    const first = await ack(p.order);
    expect(first.statusCode, first.body).toBe(200);
    const when = (first.json() as { kds_cancel_acked_at: string }).kds_cancel_acked_at;
    expect(((await ack(p.order, ADMIN)).json() as { kds_cancel_acked_at: string }).kds_cancel_acked_at).toBe(when);
    expect((await h.q(`SELECT 1 FROM order_state_events WHERE aggregate_id = $1 AND metadata_json->>'event' = 'KDS_CANCEL_ACK'`, [p.order])).rows).toHaveLength(1);
    ok(await event(q.order, 'COUNTER_ACCEPT'));
    ok(await event(q.order, 'COUNTER_CANCEL_OVERRIDE', { reason: 'x1', verbal_kitchen_stop_confirmed: true }));
    expect(code(await ack(q.order))).toBe('INVALID_STATE_TRANSITION'); // a printer order has no tablet card
    expect(code(await ack(p.order, COUNTER))).toBe('FORBIDDEN_ROLE');
    expect(code(await ack(randomUUID()))).toBe('NOT_FOUND');
  });
});

describe('#30 reprint', () => {
  const reprint = (id: string, body: unknown, key?: string) => call(COUNTER, 'POST', `/api/orders/${id}/reprint`, body, key);

  it('KOT_REPRINT goes to the kitchen by default and to the Counter printer when asked (E26, AT-14 part 4), never as a second KOT_SLIP', async () => {
    const p = await placedOrder(h);
    ok(await event(p.order, 'COUNTER_ACCEPT'));
    const key = randomUUID();
    const a = await reprint(p.order, { job_type: 'KOT_REPRINT' }, key);
    expect([a.statusCode, a.json()]).toEqual([201, { print_job_id: expect.any(String), printer_role: 'KITCHEN_KOT', job_type: 'KOT_REPRINT', status: 'PENDING' }]);
    expect((await reprint(p.order, { job_type: 'KOT_REPRINT' }, key)).json()).toEqual(a.json());
    expect((await reprint(p.order, { job_type: 'KOT_REPRINT', target_printer_role: 'COUNTER_BILL' })).json()).toMatchObject({ printer_role: 'COUNTER_BILL' });
    const all = await jobs(p.order);
    expect(all.map((j) => [j.job_type, j.printer_role])).toEqual([['KOT_SLIP', 'KITCHEN_KOT'], ['KOT_REPRINT', 'KITCHEN_KOT'], ['KOT_REPRINT', 'COUNTER_BILL']]);
    expect(slip(all[1]!.bytes)).toContain('REPRINT');
    expect(slip(all[2]!.bytes)).toContain('FALLBACK');
    for (const j of all) expect(slip(j.bytes)).not.toMatch(/Lakshmi|Prakasham/i);
    for (const b of [{}, { job_type: 'KOT_SLIP' }, { job_type: 'ORDER_BILL' }]) expect(code(await reprint(p.order, b))).toBe('VALIDATION_ERROR'); // BD-R19
    expect(code(await reprint(p.order, { job_type: 'KOT_REPRINT', target_printer_role: 'PETPOOJA' }))).toBe('INVALID_PRINTER_ROLE');
    expect(code(await reprint(randomUUID(), { job_type: 'KOT_REPRINT' }))).toBe('NOT_FOUND');
  });

  it('the bill reprints only once dispatched and only on the Counter printer; paid COD never says collect again', async () => {
    await emptyBags();
    const p = await codOut();
    const early = await placedOrder(h);
    expect(code(await reprint(early.order, { job_type: 'REPRINT' }))).toBe('INVALID_STATE_TRANSITION');
    expect(code(await reprint(p.order, { job_type: 'REPRINT', target_printer_role: 'KITCHEN_KOT' }))).toBe('INVALID_PRINTER_ROLE');
    expect(code(await reprint(p.order, { job_type: 'KOT_REPRINT' }))).toBe('INVALID_STATE_TRANSITION'); // already left: do not cook again
    const last = async () => slip((await jobs(p.order)).at(-1)!.bytes);
    expect((await reprint(p.order, { job_type: 'REPRINT' })).statusCode).toBe(201);
    expect(await last()).toContain('COLLECT RS.');
    await runCmd(h, { machine: 'assignment', id: p.aid, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: ids[RIDER]! });
    await runCmd(h, { machine: 'cod', id: p.order, event: 'CONFIRM_FIXED_CASH', actor: 'DELIVERY_BOY', actorId: ids[RIDER]! });
    expect((await reprint(p.order, { job_type: 'REPRINT' })).statusCode).toBe(201);
    expect(await last()).toContain('COD - PAID - DO NOT COLLECT');
    expect(await last()).not.toContain('COLLECT RS.');
  });

  it('a cancel slip can be repeated on the Counter printer with its reason, but only where the kitchen was told to cook', async () => {
    const [told, untold] = [await placedOrder(h), await placedOrder(h)];
    for (const p of [told, untold]) ok(await event(p.order, 'COUNTER_ACCEPT'));
    await h.q(`UPDATE print_jobs SET status = 'CLAIMED' WHERE order_id = $1`, [told.order]);
    expect(code(await reprint(told.order, { job_type: 'KOT_CANCEL_SLIP' }))).toBe('INVALID_STATE_TRANSITION'); // not cancelled
    for (const p of [told, untold]) ok(await event(p.order, 'COUNTER_CANCEL_OVERRIDE', { reason: 'Gas finished', verbal_kitchen_stop_confirmed: true }));
    expect((await reprint(told.order, { job_type: 'KOT_CANCEL_SLIP', target_printer_role: 'COUNTER_BILL' })).statusCode).toBe(201);
    const s = (await jobs(told.order)).at(-1)!;
    expect([s.job_type, s.printer_role]).toEqual(['KOT_CANCEL_SLIP', 'COUNTER_BILL']);
    expect(slip(s.bytes)).toContain('Gas finished');
    expect(code(await reprint(untold.order, { job_type: 'KOT_CANCEL_SLIP' }))).toBe('INVALID_STATE_TRANSITION');
    expect(code(await reprint(told.order, { job_type: 'KOT_REPRINT' }))).toBe('INVALID_STATE_TRANSITION'); // never cook a cancelled order
  });
});

describe('#31 / #32 riders', () => {
  it('lists active riders by duty with their bag count, and nobody else', async () => {
    await emptyBags(); await onDuty(RIDER); await onDuty(RIDER2, false);
    const gone = await h.addRider('+919000000077', false);
    await dispatch(h, (await placedOrder(h)).order, RIDER, COUNTER);
    const r = await call(COUNTER, 'GET', '/api/riders/dispatchable');
    const b = DispatchableResponseSchema.parse(r.json());
    expect(b.on_duty).toEqual([{ rider_id: ids[RIDER], name: expect.any(String), active_bags: 1 }]);
    expect(b.off_duty).toEqual([{ rider_id: ids[RIDER2], name: expect.any(String), active_bags: 0 }]);
    expect(r.body).not.toContain(gone);
    expect(code(await call(KOT, 'GET', '/api/riders/dispatchable'))).toBe('FORBIDDEN_ROLE');
  });

  it('a rider toggles only themself, the Counter anyone; bags stay; inactive and non-riders are NOT_FOUND', async () => {
    const duty = (who: string, id: string, v: unknown) => call(who, 'PATCH', `/api/riders/${id}/duty`, { is_on_duty: v });
    const r = await duty(RIDER, ids[RIDER]!, false);
    expect([r.statusCode, r.json()]).toEqual([200, { rider_id: ids[RIDER], is_on_duty: false, active_bags: 1, duty_updated_at: expect.any(String) }]);
    expect(published).toEqual([{ type: 'RIDER_DUTY_UPDATED', payload: r.json() }]);
    expect(code(await duty(RIDER, ids[RIDER2]!, true))).toBe('FORBIDDEN_ROLE');
    expect((await h.q('SELECT is_on_duty AS d FROM staff_users WHERE id = $1', [ids[RIDER2]])).rows).toEqual([{ d: false }]);
    expect((await duty(COUNTER, ids[RIDER2]!, true)).statusCode).toBe(200);
    const gone = (await h.staffRow('+919000000077')).id;
    for (const id of [gone, ids[KOT]!, randomUUID()]) expect(code(await duty(COUNTER, id, true))).toBe('NOT_FOUND');
    expect(code(await duty(COUNTER, ids[RIDER]!, 'yes'))).toBe('VALIDATION_ERROR');
    expect(code(await duty(KOT, ids[RIDER]!, true))).toBe('FORBIDDEN_ROLE');
  });
});

describe('#33 / #34 refunds (BD-R11, BD-R24, AT-11)', () => {
  /** A paid order the Counter rejects: one REFUND_DUE. */
  async function due(): Promise<{ rid: string; refundId: string; order: string }> {
    const p = await placedOrder(h);
    const o = ok(await event(p.order, 'COUNTER_REJECT', { reason: 'Closing early' }));
    h.jobs.length = 0;
    return { rid: o.refund!.id, refundId: o.refund!.refund_id, order: p.order };
  }
  const run = (who: string, rid: string, speed = 'STANDARD', key?: string) => call(who, 'POST', `/api/refunds/${rid}/execute`, { refund_speed: speed }, key);
  const row = async (rid: string) => (await h.q<{ status: string; speed: string; cf: string | null; by: string | null; why: string | null }>(
    'SELECT status, refund_speed AS speed, cf_refund_id AS cf, initiated_by AS by, failure_reason AS why FROM refund_ledger WHERE id = $1', [rid])).rows[0]!;

  it('INSTANT with a Counter JWT is 403 and calls nobody; STANDARD works and replays; ADMIN may use INSTANT', async () => {
    const a = await due(), b = await due();
    const no = await run(COUNTER, a.rid, 'INSTANT');
    expect([no.statusCode, code(no)]).toEqual([403, 'FORBIDDEN_ROLE']);
    expect(await row(a.rid)).toMatchObject({ status: 'REFUND_DUE', speed: 'STANDARD' });
    const key = randomUUID();
    const yes = await run(COUNTER, a.rid, 'STANDARD', key);
    expect([yes.statusCode, yes.json()]).toEqual([200, { refund_id: a.refundId, cf_refund_id: expect.any(String), status: 'REFUND_INITIATED' }]);
    expect((await run(COUNTER, a.rid, 'STANDARD', key)).json()).toEqual(yes.json());
    expect(await row(a.rid)).toMatchObject({ status: 'REFUND_INITIATED', cf: (yes.json() as { cf_refund_id: string }).cf_refund_id, by: ids[COUNTER] });
    expect(h.jobs.filter((j) => j.queue === 'cf-refund')).toEqual([]); // already sent: the worker must not send it again
    expect((await run(COUNTER, a.rid)).statusCode).toBe(409); // a new key after it was initiated
    expect((await run(ADMIN, b.rid, 'INSTANT')).statusCode).toBe(200);
    expect(await row(b.rid)).toMatchObject({ status: 'REFUND_INITIATED', speed: 'INSTANT', by: ids[ADMIN] });
    expect(code(await run(KOT, a.rid))).toBe('FORBIDDEN_ROLE');
    expect(code(await run(COUNTER, randomUUID()))).toBe('NOT_FOUND');
  });

  it('a definite Cashfree refusal leaves REFUND_FAILED and can be retried; 409 counts as sent', async () => {
    const a = await due();
    cf.next('createRefund', { kind: 'failed', value: { status: 400, code: 'refund_amount_invalid' } });
    const r = await run(COUNTER, a.rid);
    expect([r.statusCode, code(r), reason(r)]).toEqual([503, 'GATEWAY_TIMEOUT_RETRY', 'REFUND_FAILED']);
    expect(await row(a.rid)).toMatchObject({ status: 'REFUND_FAILED', why: 'CASHFREE_400_REFUND_AMOUNT_INVALID' });
    cf.next('createRefund', { kind: 'ok', value: { cfRefundId: null, refundId: a.refundId, status: null, duplicate: true } });
    expect((await run(COUNTER, a.rid)).json()).toEqual({ refund_id: a.refundId, cf_refund_id: null, status: 'REFUND_INITIATED' });
  });

  it('an unknown outcome stays REFUND_DUE, answers 503 with Retry-After, queues a recovery job, and the same request then finishes', async () => {
    const a = await due();
    const key = randomUUID();
    cf.next('createRefund', { kind: 'unknown' });
    const r = await run(ADMIN, a.rid, 'INSTANT', key);
    expect([r.statusCode, code(r)]).toEqual([503, 'GATEWAY_TIMEOUT_RETRY']);
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    expect(await row(a.rid)).toMatchObject({ status: 'REFUND_DUE', speed: 'INSTANT' });
    expect(h.jobs.filter((j) => j.queue === 'cf-refund')).toEqual([{ queue: 'cf-refund', data: { refundId: a.refundId }, opts: { singletonKey: `refund:${a.refundId}`, startAfter: 60 } }]);
    expect((await run(ADMIN, a.rid, 'INSTANT', key)).json()).toMatchObject({ status: 'REFUND_INITIATED' });
  });

  it('Cashfree accepted but our ledger write lost a lock race: 503 to retry, a recovery job, and the next click finishes', async () => {
    const a = await due();
    const d = h.t.app.commandDeps;
    d.execInTx = async () => { throw new GraphChanged('rows moved'); };
    try {
      const r = await run(COUNTER, a.rid);
      expect([r.statusCode, code(r)]).toEqual([503, 'GATEWAY_TIMEOUT_RETRY']);
    } finally { delete d.execInTx; }
    expect((await row(a.rid)).status).toBe('REFUND_DUE');
    expect(h.jobs.filter((j) => j.queue === 'cf-refund')).toHaveLength(1);
    expect((await run(COUNTER, a.rid)).json()).toMatchObject({ status: 'REFUND_INITIATED', cf_refund_id: null }); // Cashfree says 409: already sent
  });

  it('two clicks at once end as one initiated refund', async () => {
    const a = await due();
    const rs = await Promise.all([run(COUNTER, a.rid), run(ADMIN, a.rid)]);
    for (const r of rs) expect([200, 409]).toContain(r.statusCode);
    expect(rs.some((r) => r.statusCode === 200)).toBe(true);
    expect((await row(a.rid)).status).toBe('REFUND_INITIATED');
    expect((await h.q(`SELECT 1 FROM order_state_events WHERE aggregate_id = $1 AND to_status = 'REFUND_INITIATED'`, [a.rid])).rows).toHaveLength(1);
  });

  it('manual confirm needs the ARN and a reason, closes a due refund once, and one Cashfree id cannot close two', async () => {
    const a = await due(), b = await due();
    const manual = (rid: string, body: unknown) => call(COUNTER, 'POST', `/api/refunds/${rid}/manual-confirm`, body);
    for (const bad of [{}, { refund_arn: 'ARN12345' }, { reason: 'Paid by hand' }, { refund_arn: '  ', reason: 'x' }, { refund_arn: 'ARN12345', reason: '   ' }]) expect(code(await manual(a.rid, bad))).toBe('VALIDATION_ERROR');
    const good = { refund_arn: 'ARN12345', cf_refund_id: 'cf-77', reason: 'Dashboard refund' };
    const r = await manual(a.rid, good);
    expect([r.statusCode, r.json()]).toEqual([200, { status: 'MANUAL_DASHBOARD_CONFIRMED' }]);
    expect(code(await manual(a.rid, good))).toBe('INVALID_STATE_TRANSITION');
    expect((await run(COUNTER, a.rid)).statusCode).toBe(409);
    expect(code(await manual(b.rid, good))).toBe('VALIDATION_ERROR');
    expect((await row(b.rid)).status).toBe('REFUND_DUE');
    expect((await h.q(`SELECT reason FROM order_state_events WHERE aggregate_id = $1 AND to_status = 'MANUAL_DASHBOARD_CONFIRMED'`, [a.rid])).rows).toEqual([{ reason: 'Dashboard refund' }]);
  });
});

describe('#35 / #36 shift settlement (PRD §7.3)', () => {
  const view = async () => SettlementsResponseSchema.parse((await call(COUNTER, 'GET', `/api/counter/settlements?rider_id=${ids[RIDER2]}`)).json()).riders[0];
  const settle = (b: Record<string, unknown>, who = COUNTER, key?: string) => call(who, 'POST', '/api/counter/settlements/ack', { rider_id: ids[RIDER2], ...b }, key);

  it('shows pending cash, refuses a changed total or an unexplained gap, then settles every order once', async () => {
    await emptyBags();
    expect(code(await settle({ expected_paise: 0, actual_collected_paise: 0 }))).toBe('NOTHING_TO_SETTLE');
    const [a, b] = [await cashCollected(RIDER2), await cashCollected(RIDER2)];
    const sum = a.total + b.total;
    const v = (await view())!;
    expect(v).toMatchObject({ rider_id: ids[RIDER2], expected_paise: sum, pg_upi_settled_paise: 0 });
    expect(v.pending_orders.map((o) => [o.order_id, o.amount_paise]).sort()).toEqual([[a.order, a.total], [b.order, b.total]].sort());

    const gap = await settle({ expected_paise: sum, actual_collected_paise: sum - 5000 });
    expect([gap.statusCode, code(gap)]).toEqual([422, 'DISCREPANCY_NOTE_REQUIRED']);
    expect(code(await settle({ expected_paise: sum, actual_collected_paise: sum - 5000, discrepancy_note: ' no ' }))).toBe('DISCREPANCY_NOTE_REQUIRED');
    expect(code(await settle({ expected_paise: a.total, actual_collected_paise: a.total }))).toBe('SETTLEMENT_AMOUNT_CHANGED');
    for (const bad of [{ expected_paise: sum, actual_collected_paise: 2 ** 31, discrepancy_note: 'too much' }, { expected_paise: sum, actual_collected_paise: -1 }, { expected_paise: sum, actual_collected_paise: 1.5, discrepancy_note: 'half paisa' },
      { expected_paise: sum, actual_collected_paise: 1, discrepancy_note: 'nul \u0000 byte' }]) expect(code(await settle(bad))).toBe('VALIDATION_ERROR');
    expect((await h.q('SELECT 1 FROM rider_shift_settlements')).rows).toEqual([]);

    const key = randomUUID();
    const body = { expected_paise: sum, actual_collected_paise: sum - 5000, discrepancy_note: 'Short by fifty' };
    const r = await settle(body, COUNTER, key);
    expect([r.statusCode, r.json()]).toEqual([201, { settlement_id: expect.any(String), expected_paise: sum, actual_collected_paise: sum - 5000, discrepancy_paise: -5000, settled_count: 2 }]);
    expect((await settle(body, COUNTER, key)).json()).toEqual(r.json());
    const sid = (r.json() as { settlement_id: string }).settlement_id;
    expect((await h.q(`SELECT l.status, l.acknowledged_by AS by, l.shift_settlement_id AS sid, c.status AS cod FROM cash_handover_ledger l JOIN cod_settlements c USING (order_id) WHERE l.rider_id = $1`, [ids[RIDER2]])).rows)
      .toEqual([0, 1].map(() => ({ status: 'ACKNOWLEDGED', by: ids[COUNTER], sid, cod: 'HANDED_OVER_TO_COUNTER' })));
    expect((await h.q(`SELECT aggregate, count(*)::int AS n FROM order_state_events WHERE to_status IN ('HANDED_OVER_TO_COUNTER', 'SETTLED') GROUP BY 1 ORDER BY 1`)).rows).toEqual([{ aggregate: 'cod', n: 2 }, { aggregate: 'shift_settlement', n: 1 }]);
    expect((await view())?.expected_paise ?? 0).toBe(0);
    expect(code(await settle(body))).toBe('NOTHING_TO_SETTLE');
  });

  it('two Counters settling at once: one wins; disputed cash and doorstep UPI are never part of the sum', async () => {
    await emptyBags();
    const [a, disputed, upi] = [await cashCollected(RIDER2), await cashCollected(RIDER2), await codOut(RIDER2)];
    await h.q(`UPDATE cash_handover_ledger SET status = 'DISPUTED' WHERE order_id = $1`, [disputed.order]);
    await h.q(`UPDATE cod_settlements SET status = 'SETTLED_VIA_PG', updated_at = now() WHERE order_id = $1`, [upi.order]);
    expect(await view()).toMatchObject({ expected_paise: a.total, pg_upi_settled_paise: upi.total });
    const rs = await Promise.all([COUNTER, ADMIN].map((w) => settle({ expected_paise: a.total, actual_collected_paise: a.total }, w)));
    expect(rs.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(code(rs.find((r) => r.statusCode !== 201)!)).toBe('NOTHING_TO_SETTLE');
  });
});

describe('#37-#39 availability', () => {
  it('each level hides its rows from the public menu at once, tells the screens, and does not disturb open carts', async () => {
    const r = (await h.q<{ v: string; i: string; c: string }>(`SELECT v.id AS v, i.id AS i, i.category_id AS c FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id WHERE i.name = 'Chicken Dum Biryani' AND v.label = 'Full'`)).rows[0]!;
    const menu = async () => { const m = await h.get('/api/menu'); return { text: m.body, version: (m.json() as { menu_version: number }).menu_version }; };
    const was = (await menu()).version;
    for (const [path, entity, id, who] of [['variants', 'VARIANT', r.v, KOT], ['items', 'ITEM', r.i, COUNTER], ['categories', 'CATEGORY', r.c, ADMIN]] as const) {
      published.length = 0;
      const off = await call(who, 'PATCH', `/api/menu/${path}/${id}/availability`, { is_available: false });
      expect(off.statusCode, off.body).toBe(200);
      const now = await menu();
      // menu_version guards prices (BD-67b): moving it would refuse every open checkout, not just the sold-out ones
      expect([off.json(), now.version]).toEqual([{ id, is_available: false, menu_version: was }, was]);
      expect(now.text).not.toContain(r.v);
      expect(published).toEqual([{ type: 'MENU_UPDATED', payload: { menu_version: now.version, changed_entity: entity, entity_id: id, is_available: false } }]);
      SSE_PAYLOAD_SCHEMAS.MENU_UPDATED.parse(published[0]!.payload);
      expect((await call(who, 'PATCH', `/api/menu/${path}/${id}/availability`, { is_available: true })).statusCode).toBe(200);
      expect((await menu()).text).toContain(r.v);
    }
    // PRD §3.5: a sold-out line answers ITEM_OUT_OF_STOCK, not "prices changed"
    const sid = ((await post(h, 'POST', '/api/checkout/sessions', {})).json() as { session_id: string }).session_id;
    await call(KOT, 'PATCH', `/api/menu/variants/${r.v}/availability`, { is_available: false });
    expect(code(await post(h, 'PATCH', `/api/checkout/sessions/${sid}/cart`, { items: [{ variant_id: r.v, qty: 1 }] }))).toBe('ITEM_OUT_OF_STOCK');
    await call(KOT, 'PATCH', `/api/menu/variants/${r.v}/availability`, { is_available: true });

    await h.q('UPDATE menu_item_variants SET archived_at = now(), is_available = false WHERE id = $1', [r.v]);
    expect(code(await call(KOT, 'PATCH', `/api/menu/variants/${r.v}/availability`, { is_available: true }))).toBe('NOT_FOUND'); // archived stays gone
    for (const p of ['items', 'variants', 'categories']) expect(code(await call(KOT, 'PATCH', `/api/menu/${p}/${randomUUID()}/availability`, { is_available: true }))).toBe('NOT_FOUND');
    expect(code(await call(RIDER, 'PATCH', `/api/menu/items/${r.i}/availability`, { is_available: true }))).toBe('FORBIDDEN_ROLE');
    expect(code(await call(KOT, 'PATCH', `/api/menu/items/${r.i}/availability`, { is_available: 1 }))).toBe('VALIDATION_ERROR');
  });
});
