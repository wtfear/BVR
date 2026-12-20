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
async function payCash(order: string, aid: string, rider: string) {
  await runCmd(h, { machine: 'assignment', id: aid, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: ids[rider]! });
  await runCmd(h, { machine: 'cod', id: order, event: 'CONFIRM_FIXED_CASH', actor: 'DELIVERY_BOY', actorId: ids[rider]! });
}
async function cashCollected(rider = RIDER) {
  const p = await codOut(rider);
  await payCash(p.order, p.aid, rider);
  return p;
}
const reprint = (id: string, body: unknown, key?: string) => call(COUNTER, 'POST', `/api/orders/${id}/reprint`, body, key);
const ack = (id: string, who = KOT) => call(who, 'POST', `/api/orders/${id}/ack-cancel`, {});
/** Deliveries from other tests must not fill the riders' five bags. */
const emptyBags = () => h.q(`UPDATE delivery_assignments SET status = 'REVOKED' WHERE status IN ('ASSIGNED','AWAITING_COD_SETTLEMENT','AWAITING_OTP','OTP_LOCKED','FAILURE_REQUESTED')`);

describe('#26 / #27 order reads (BD-R23)', () => {
  it('COUNTER and ADMIN get the full order; KOT gets no customer, rider, price or token, and a note naming the customer is withheld', async () => {
    const p = await placedOrder(h);
    const note = (s: string) => h.q(`UPDATE orders SET special_instructions = $2 WHERE id = $1`, [p.order, s]);
    const kitchen = async () => KitchenOrderSchema.parse((await call(KOT, 'GET', `/api/orders/${p.order}`)).json());
    await note('less spicy');
    await dispatch(h, p.order, RIDER, COUNTER);
    const full = await get(p.order);
    expect(full).toMatchObject({ customer: { name: 'Lakshmi Devi', phone_e164: p.phone, address: { house_no: '4-2' } }, status: 'DISPATCHED', assignment: { rider_id: ids[RIDER], status: 'ASSIGNED', version: 1 } });
    expect((await get(p.order, ADMIN)).customer.phone_e164).toBe(p.phone);
    expect(JSON.stringify(full)).not.toContain(p.token);
    expect(JSON.stringify(full)).not.toMatch(/otp_(hash|salt|ciphertext|expires)|delivery_pin|status_token/);
    for (const r of [await call(KOT, 'GET', `/api/orders/${p.order}`), await call(KOT, 'GET', '/api/orders?limit=100')]) {
      expect(r.statusCode).toBe(200);
      // The house number is checked as a JSON value ("4-2" with quotes): bare 4-2 also occurs inside random UUIDv7 ids
      // (e.g. ...afd4-2008...), which made this test fail by chance (pre-push 2026-12-16).
      for (const secret of ['Lakshmi', p.phone, p.phone.slice(3), 'Prakasham', 'SBI Main', '"4-2"', RIDER, 'paise', p.token]) expect(r.body, secret).not.toContain(secret);
    }
    // BD-144 (owner): the kitchen sees food only; the order note stays with the Counter, so there is nothing to withhold
    expect(await kitchen()).toMatchObject({ special_instructions: null, note_withheld: false });
    await note(`call ${p.phone.slice(3, 8)} ${p.phone.slice(8)} lakshmi devi`);
    expect(await kitchen()).toMatchObject({ special_instructions: null, note_withheld: false });
    expect((await get(p.order)).special_instructions).toContain('lakshmi devi');
    // BD-143: a dish note is screened the same way; staff with the full view see it
    await note('less spicy');
    await h.q(`UPDATE orders SET items_snapshot_json = jsonb_set(items_snapshot_json, '{0,note}', '"extra masala"') WHERE id = $1`, [p.order]);
    expect(await kitchen()).toMatchObject({ special_instructions: null, note_withheld: false });
    expect((await kitchen()).items[0]!.note).toBe('extra masala');
    await h.q(`UPDATE orders SET items_snapshot_json = jsonb_set(items_snapshot_json, '{0,note}', '"give to lakshmi devi"') WHERE id = $1`, [p.order]);
    expect(await kitchen()).toMatchObject({ special_instructions: null, note_withheld: true });
    expect((await kitchen()).items[0]!.note ?? null).toBeNull();
    expect((await get(p.order)).items[0]!.note).toBe('give to lakshmi devi');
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
    for (const q of ['status=PAID', 'date_ist=2026-13-01', 'limit=101', "cursor=' OR 1=1", 'foo=1']) expect(code(await call(COUNTER, 'GET', `/api/orders?${encodeURI(q)}`)), q).toBe('VALIDATION_ERROR');
    expect(code(await call(COUNTER, 'GET', `/api/orders/${randomUUID()}`))).toBe('NOT_FOUND');
    expect(code(await call(RIDER, 'GET', '/api/orders'))).toBe('FORBIDDEN_ROLE');
  });
});

// Mutation run 2026-12-20 (Stryker): with two dishes, ONE note naming the customer is enough to withhold every note
// from the kitchen screen (BD-59, BD-143); before, every test order had a single dish.
describe('kitchen screen with two dish notes (BD-143, BD-R23)', () => {
  it('one naming note withholds both; two plain notes both show', async () => {
    const p = await placedOrder(h);
    const kitchen = async () => KitchenOrderSchema.parse((await call(KOT, 'GET', `/api/orders/${p.order}`)).json());
    const notes = (first: string, second: string) => h.q(`UPDATE orders SET items_snapshot_json = jsonb_set(items_snapshot_json, '{0,note}', to_jsonb($2::text))
      || jsonb_build_array((items_snapshot_json->0) || jsonb_build_object('name', 'Butter Naan', 'variant_label', 'Standard', 'note', $3::text)) WHERE id = $1`, [p.order, first, second]);
    await notes('extra masala', 'no onion');
    const plain = await kitchen();
    expect(plain.note_withheld).toBe(false);
    expect([plain.items[0]!.note, plain.items.at(-1)!.note]).toEqual(['extra masala', 'no onion']);
    await notes('extra masala', 'for lakshmi devi');
    const k = await kitchen();
    expect(k.note_withheld).toBe(true);
    expect(k.items.every((i) => (i.note ?? null) === null)).toBe(true);
  });
});
describe('#28-#30 transitions, cancel ack, reprints', () => {
  it('accept: a stale version is refused with the latest state, two taps race to one win, and a replay acts once and stores no customer data', async () => {
    const p = await placedOrder(h);
    const url = `/api/orders/${p.order}/transition`;
    const accept = (expected_version: number, key: string) => call(COUNTER, 'POST', url, { event: 'COUNTER_ACCEPT', expected_version }, key);
    const stale = await accept(9, randomUUID());
    expect([stale.statusCode, code(stale)]).toEqual([409, 'VERSION_CONFLICT']);
    expect(stale.json()).toMatchObject({ error: { details: { latest: { status: 'ORDER_PLACED', version: 1 } } } });
    const keys = [randomUUID(), randomUUID()];
    const two = await Promise.all(keys.map((k) => accept(1, k)));
    expect(two.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const key = keys[two.findIndex((r) => r.statusCode === 200)]!;
    expect(ok(await accept(1, key))).toMatchObject({ id: p.order, status: 'KOT_PREPARING', version: 2, kitchen_mode_snapshot: 'PRINTER_KOT' });
    expect((await jobs(p.order)).map((j) => j.job_type)).toEqual(['KOT_SLIP']);
    const stored = (await h.q<{ j: unknown }>('SELECT response_json AS j FROM idempotency_keys WHERE key = $1', [key])).rows[0]!.j;
    expect(JSON.stringify(stored)).not.toMatch(/Lakshmi|\+91|Prakasham/);
  });

  // BD-154 (owner, 20 Dec 2026): "give admin to acess and perform the counter action"
  it('the Admin accepts, dispatches and changes the rider like the Counter; the history names the Admin', async () => {
    await mode('PRINTER_KOT');
    await onDuty(RIDER);
    await onDuty(RIDER2);
    const p = await placedOrder(h);
    expect(ok(await event(p.order, 'COUNTER_ACCEPT', {}, ADMIN)).status).toBe('KOT_PREPARING');
    expect(ok(await event(p.order, 'ASSIGN_RIDER_DISPATCH', { rider_id: ids[RIDER] }, ADMIN)).status).toBe('DISPATCHED');
    const a = (await get(p.order, ADMIN)).assignment!;
    const moved = ok(await call(ADMIN, 'POST', `/api/orders/${p.order}/transition`,
      { event: 'COUNTER_REASSIGN_RIDER', expected_version: a.version, rider_id: ids[RIDER2], custody_confirmed: true, reason: 'Rider not started' }));
    expect(moved.assignment!.rider_id).toBe(ids[RIDER2]);
    const who = (await h.q<{ role: string; id: string | null }>(
      `SELECT DISTINCT actor_role AS role, actor_id AS id FROM order_state_events WHERE order_id = $1 AND actor_role IN ('ADMIN', 'COUNTER')`, [p.order])).rows;
    expect(who).toEqual([{ role: 'ADMIN', id: ids[ADMIN] }]);
    // the Counter's guards still apply: no bag tick, no rider change
    const b = (await get(p.order, ADMIN)).assignment!;
    expect(code(await call(ADMIN, 'POST', `/api/orders/${p.order}/transition`,
      { event: 'COUNTER_REASSIGN_RIDER', expected_version: b.version, rider_id: ids[RIDER], reason: 'x' }))).toBe('VALIDATION_ERROR');
  });

  it('each event only from the roles of its C1 rows (G4); system events, unknown fields and unknown orders are refused', async () => {
    const p = await placedOrder(h);
    const roles: Array<[string, string[]]> = [
      // BD-154: the Admin may take every Counter step, so only the kitchen is refused those
      ['COUNTER_ACCEPT', [KOT]], ['COUNTER_REJECT', [KOT]], ['COUNTER_CANCEL_OVERRIDE', [KOT]], ['COUNTER_APPROVE_EXCEPTION', [KOT]],
      ['ASSIGN_RIDER_DISPATCH', [KOT]], ['KOT_ACCEPT', [COUNTER, ADMIN]], ['MARK_PACKED', [COUNTER, ADMIN]], ['COUNTER_REASSIGN_RIDER', [KOT]],
      ['ADMIN_DISPUTE_REASSIGN', [KOT, COUNTER]], ['ADMIN_DISCRETIONARY_REFUND', [KOT, COUNTER]],
    ];
    for (const [name, no] of roles) for (const who of no) expect([name, code(await event(p.order, name, {}, who))]).toEqual([name, 'FORBIDDEN_ROLE']);
    for (const name of ['ASSIGNMENT_COMPLETED', 'COD_QUEUE_TIMEOUT', 'PAYMENT_SUCCESS', 'CREATE_REFUND_OBLIGATION', 'constructor']) expect([name, code(await event(p.order, name, {}, ADMIN))]).toEqual([name, 'VALIDATION_ERROR']);
    for (const b of [{ reason: 'ok', total_paise: 1 }, { reason: 'x\u0000y' }]) expect(code(await event(p.order, 'COUNTER_REJECT', b))).toBe('VALIDATION_ERROR');
    expect(await get(p.order)).toMatchObject({ status: 'ORDER_PLACED', version: 1 });
    for (const e of ['COUNTER_ACCEPT', 'COUNTER_RESEND_OTP']) expect(code(await event(randomUUID(), e))).toBe('NOT_FOUND');
    const none = await event(p.order, 'COUNTER_RESEND_OTP');
    expect([code(none), reason(none)]).toEqual(['INVALID_STATE_TRANSITION', 'NO_ASSIGNMENT']);
  });

  it('cancel on a printer order: verbal stop, KOT skipped or cancel slip sent and repeated (E25, AT-14 part 2), reason audited without customer details', async () => {
    const [before, after] = [await placedOrder(h), await placedOrder(h)];
    const cancel = (p: Placed, b: Record<string, unknown>) => event(p.order, 'COUNTER_CANCEL_OVERRIDE', b);
    for (const p of [before, after]) ok(await event(p.order, 'COUNTER_ACCEPT'));
    await h.q(`UPDATE print_jobs SET status = 'PRINTED' WHERE order_id = $1`, [after.order]);
    const no = await cancel(before, { reason: 'Customer called' });
    expect([no.statusCode, code(no)]).toEqual([422, 'VERBAL_KITCHEN_STOP_REQUIRED']);
    expect(code(await reprint(after.order, { job_type: 'KOT_CANCEL_SLIP' }))).toBe('INVALID_STATE_TRANSITION'); // not cancelled yet
    for (const [p, why] of [[before, `Lakshmi Devi ${before.phone} refused`], [after, 'Gas finished']] as const) {
      expect(ok(await cancel(p, { reason: why, verbal_kitchen_stop_confirmed: true }))).toMatchObject({ status: 'CANCELLED_BY_COUNTER', refund: { status: 'REFUND_DUE' } });
    }
    expect((await jobs(before.order)).map((j) => [j.job_type, j.status])).toEqual([['KOT_SLIP', 'STALE_SKIPPED']]);
    expect((await jobs(after.order)).map((j) => [j.job_type, j.printer_role, j.status])).toEqual([['KOT_SLIP', 'KITCHEN_KOT', 'PRINTED'], ['KOT_CANCEL_SLIP', 'KITCHEN_KOT', 'PENDING']]);

    // append-only rows outlive an erasure request; only the row staff acted on carries their words
    const audit = async (p: Placed) => (await h.q(`SELECT aggregate, reason FROM order_state_events WHERE order_id = $1 AND to_status IN ('CANCELLED_BY_COUNTER', 'REFUND_DUE') ORDER BY aggregate`, [p.order])).rows;
    expect(await audit(after)).toEqual([{ aggregate: 'order', reason: 'Gas finished' }, { aggregate: 'refund', reason: null }]);
    expect((await audit(before))[0]).toEqual({ aggregate: 'order', reason: 'WITHHELD - CUSTOMER DETAILS' });

    expect((await reprint(after.order, { job_type: 'KOT_CANCEL_SLIP', target_printer_role: 'COUNTER_BILL' })).statusCode).toBe(201);
    const s = (await jobs(after.order)).at(-1)!;
    expect([s.job_type, s.printer_role]).toEqual(['KOT_CANCEL_SLIP', 'COUNTER_BILL']);
    expect(slip(s.bytes)).toContain('Gas finished');
    expect(code(await reprint(before.order, { job_type: 'KOT_CANCEL_SLIP' }))).toBe('INVALID_STATE_TRANSITION'); // the kitchen was never told
    expect(code(await reprint(after.order, { job_type: 'KOT_REPRINT' }))).toBe('INVALID_STATE_TRANSITION'); // never cook a cancelled order
    expect(code(await ack(after.order))).toBe('INVALID_STATE_TRANSITION'); // a printer order has no tablet card
  });

  it('a kitchen_mode flip leaves running orders on their own mode (AT-14 part 5); the tablet cooks a KDS order and acknowledges its cancel once', async () => {
    await emptyBags(); await onDuty(RIDER);
    const printer = await placedOrder(h), kds = await placedOrder(h);
    ok(await event(printer.order, 'COUNTER_ACCEPT'));
    await mode('KDS');
    try {
      expect(ok(await event(kds.order, 'COUNTER_ACCEPT'))).toMatchObject({ status: 'KOT_SENT', kitchen_mode_snapshot: 'KDS' });
      expect(code(await event(printer.order, 'KOT_ACCEPT', {}, KOT))).toBe('INVALID_STATE_TRANSITION');
      expect(ok(await event(printer.order, 'ASSIGN_RIDER_DISPATCH', { rider_id: ids[RIDER] }))).toMatchObject({ status: 'DISPATCHED', kitchen_mode_snapshot: 'PRINTER_KOT' });
    } finally { await mode('PRINTER_KOT'); }
    for (const [e, s] of [['KOT_ACCEPT', 'KOT_ACCEPTED'], ['START_COOKING', 'KOT_PREPARING'], ['MARK_PACKED', 'KOT_PACKED']]) {
      const r = await event(kds.order, e!, {}, KOT);
      expect(r.statusCode, r.body).toBe(200);
      expect(KitchenOrderSchema.parse((r.json() as { order: unknown }).order).status).toBe(s); // strict: no customer fields in the answer
    }
    expect(code(await ack(kds.order))).toBe('INVALID_STATE_TRANSITION');
    ok(await event(kds.order, 'COUNTER_CANCEL_OVERRIDE', { reason: 'Customer called' })); // KDS: no verbal stop needed
    const when = async (who: string) => ((await ack(kds.order, who)).json() as { kds_cancel_acked_at: string }).kds_cancel_acked_at;
    const first = await when(KOT);
    expect(Date.parse(first)).toBeGreaterThan(0);
    expect(await when(ADMIN)).toBe(first);
    expect((await h.q(`SELECT 1 FROM order_state_events WHERE aggregate_id = $1 AND metadata_json->>'event' = 'KDS_CANCEL_ACK'`, [kds.order])).rows).toHaveLength(1);
    expect(code(await ack(kds.order, COUNTER))).toBe('FORBIDDEN_ROLE');
    expect(code(await ack(randomUUID()))).toBe('NOT_FOUND');
  });

  it('reprints follow the order: KOT while cooking on either printer (E26, AT-14 part 4), the bill after dispatch, and a paid COD bill never says collect', async () => {
    await emptyBags(); await onDuty(RIDER);
    const p = await placedOrder(h);
    await h.q(`UPDATE orders SET payment_mode = 'COD' WHERE id = $1`, [p.order]);
    ok(await event(p.order, 'COUNTER_ACCEPT'));
    const key = randomUUID();
    const a = await reprint(p.order, { job_type: 'KOT_REPRINT' }, key);
    expect([a.statusCode, a.json()]).toEqual([201, { print_job_id: expect.any(String), printer_role: 'KITCHEN_KOT', job_type: 'KOT_REPRINT', status: 'PENDING' }]);
    expect((await reprint(p.order, { job_type: 'KOT_REPRINT' }, key)).json()).toEqual(a.json());
    expect((await reprint(p.order, { job_type: 'KOT_REPRINT', target_printer_role: 'COUNTER_BILL' })).statusCode).toBe(201);
    const all = await jobs(p.order);
    expect(all.map((j) => [j.job_type, j.printer_role])).toEqual([['KOT_SLIP', 'KITCHEN_KOT'], ['KOT_REPRINT', 'KITCHEN_KOT'], ['KOT_REPRINT', 'COUNTER_BILL']]);
    expect(slip(all[2]!.bytes)).toContain('FALLBACK');
    for (const j of all) expect(slip(j.bytes)).not.toMatch(/Lakshmi|Prakasham/i);
    for (const [b, want] of [[{}, 'VALIDATION_ERROR'], [{ job_type: 'KOT_SLIP' }, 'VALIDATION_ERROR'], [{ job_type: 'KOT_REPRINT', target_printer_role: 'PETPOOJA' }, 'INVALID_PRINTER_ROLE'],
      [{ job_type: 'REPRINT', target_printer_role: 'KITCHEN_KOT' }, 'INVALID_PRINTER_ROLE'], [{ job_type: 'REPRINT' }, 'INVALID_STATE_TRANSITION']] as const) expect(code(await reprint(p.order, b))).toBe(want);

    const aid = ok(await event(p.order, 'ASSIGN_RIDER_DISPATCH', { rider_id: ids[RIDER] })).assignment!.id;
    expect(code(await reprint(p.order, { job_type: 'KOT_REPRINT' }))).toBe('INVALID_STATE_TRANSITION'); // already left: do not cook again
    const bill = async () => { expect((await reprint(p.order, { job_type: 'REPRINT' })).statusCode).toBe(201); return slip((await jobs(p.order)).at(-1)!.bytes); };
    expect(await bill()).toContain('COLLECT RS.');
    // BD-142 + Stryker 2026-12-20: with 2 bill copies set, the dispatch bill prints twice but a reprint is always one
    const had = (await h.q<{ v: unknown }>(`SELECT value_json AS v FROM store_settings WHERE key = 'print_slip_config'`)).rows[0];
    await h.q(`INSERT INTO store_settings (key, value_json) VALUES ('print_slip_config', '{"bill":{"copies":2}}') ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json`);
    try {
      const cuts = (raw: string) => raw.split('\x1DVB\x00').length - 1;
      expect(cuts(await bill())).toBe(1);
      // the same setting does print two of a new bill: the check above is not passing for want of the setting
      const q = await placedOrder(h);
      ok(await event(q.order, 'COUNTER_ACCEPT'));
      ok(await event(q.order, 'ASSIGN_RIDER_DISPATCH', { rider_id: ids[RIDER] }));
      expect((await jobs(q.order)).filter((j) => j.job_type === 'ORDER_BILL').map((j) => cuts(slip(j.bytes)))).toEqual([2]);
    } finally {
      if (had) await h.q(`UPDATE store_settings SET value_json = $1::jsonb WHERE key = 'print_slip_config'`, [JSON.stringify(had.v)]);
      else await h.q(`DELETE FROM store_settings WHERE key = 'print_slip_config'`);
    }
    await payCash(p.order, aid, RIDER);
    const paid = await bill();
    expect(paid).toContain('COD - PAID - DO NOT COLLECT');
    expect(paid).not.toContain('COLLECT RS.');
  });

  it('dispatch and reassign share one rule: on duty (or forced, which tells the screens once) and below five bags; reassign records who took the bag back', async () => {
    await emptyBags(); await onDuty(RIDER2, false);
    const p = await placedOrder(h);
    ok(await event(p.order, 'COUNTER_ACCEPT'));
    expect(code(await event(p.order, 'ASSIGN_RIDER_DISPATCH', { rider_id: ids[COUNTER] }))).toBe('VALIDATION_ERROR');
    expect(code(await event(p.order, 'ASSIGN_RIDER_DISPATCH', { rider_id: ids[RIDER2] }))).toBe('RIDER_OFF_DUTY');
    expect(published).toEqual([]);
    const key = randomUUID(), expected_version = (await get(p.order)).version;
    const go = () => call(COUNTER, 'POST', `/api/orders/${p.order}/transition`, { event: 'ASSIGN_RIDER_DISPATCH', expected_version, rider_id: ids[RIDER2], force_mark_on_duty: true }, key);
    expect(ok(await go()).assignment?.rider_id).toBe(ids[RIDER2]);
    ok(await go()); // a replay answers again but tells the screens nothing new
    expect(published).toEqual([{ type: 'RIDER_DUTY_UPDATED', payload: { rider_id: ids[RIDER2], is_on_duty: true, active_bags: 1, duty_updated_at: expect.any(String) } }]);
    SSE_PAYLOAD_SCHEMAS.RIDER_DUTY_UPDATED.parse(published[0]!.payload);

    await onDuty(RIDER2, false);
    const q = await placedOrder(h);
    const aid = await dispatch(h, q.order, RIDER, COUNTER);
    const move = (b: Record<string, unknown>) => event(q.order, 'COUNTER_REASSIGN_RIDER', { expected_version: 1, rider_id: ids[RIDER2], ...b });
    expect(code(await move({}))).toBe('VALIDATION_ERROR');
    expect(code(await move({ custody_confirmed: true, expected_version: 7 }))).toBe('VERSION_CONFLICT');
    expect(code(await move({ custody_confirmed: true }))).toBe('RIDER_OFF_DUTY');
    await onDuty(RIDER2);
    for (let i = 0; i < 4; i++) await dispatch(h, (await placedOrder(h)).order, RIDER2, COUNTER);
    expect(code(await move({ custody_confirmed: true }))).toBe('RIDER_BAG_CAP_REACHED');
    expect((await get(q.order)).assignment).toMatchObject({ id: aid, status: 'ASSIGNED' }); // refused as a whole
    await h.q(`UPDATE delivery_assignments SET status = 'REVOKED' WHERE order_id = $1`, [p.order]);
    expect(ok(await move({ custody_confirmed: true })).assignment).toMatchObject({ rider_id: ids[RIDER2], status: 'ASSIGNED' });
    expect((await h.q('SELECT status, custody_confirmed_by AS by FROM delivery_assignments WHERE id = $1', [aid])).rows).toEqual([{ status: 'REVOKED', by: ids[COUNTER] }]);
  });

  it('a failed delivery needs the call, the food and (COD) the cash answer; after a customer fault only the Admin can refund, once', async () => {
    await emptyBags();
    const p = await placedOrder(h);
    await dispatch(h, p.order, RIDER, COUNTER);
    const body = { failure_fault_class: 'CUSTOMER_FAULT', voice_verified: true, custody_confirmed: true };
    const failed = (id: string, b: Record<string, unknown> = {}) => event(id, 'COUNTER_CONFIRM_DELIVERY_FAILED', { ...body, ...b });
    ok(await event(p.order, 'RIDER_REQUEST_FAILURE', { expected_version: 1, reason: 'Door locked', voice_verified: true }));
    for (const miss of ['voice_verified', 'custody_confirmed']) expect(code(await failed(p.order, { [miss]: undefined }))).toBe('VALIDATION_ERROR');
    expect(ok(await failed(p.order))).toMatchObject({ status: 'DELIVERY_FAILED', refund_eligibility: 'ADMIN_DISCRETION', refund: null, assignment: { status: 'FAILED' } });
    const refund = (b: Record<string, unknown> = {}, who = ADMIN) => event(p.order, 'ADMIN_DISCRETIONARY_REFUND', { reason: 'Goodwill', ...b }, who);
    expect(code(await refund({}, COUNTER))).toBe('FORBIDDEN_ROLE');
    expect(code(await refund({ expected_version: 1 }))).toBe('VERSION_CONFLICT');
    expect(ok(await refund()).refund).toMatchObject({ status: 'REFUND_DUE', amount_paise: p.total, reason: 'ADMIN_DISCRETION' });
    expect((await refund()).statusCode).toBe(409);
    expect((await h.q('SELECT 1 FROM refund_ledger WHERE order_id = $1', [p.order])).rows).toHaveLength(1);

    const c = await cashCollected(); // BD-43c
    ok(await event(c.order, 'RIDER_REQUEST_FAILURE', { expected_version: (await get(c.order)).assignment!.version, reason: 'Wrong address', voice_verified: true }));
    expect(reason(await failed(c.order))).toBe('CASH_RETURNED_ANSWER_REQUIRED');
    expect(ok(await failed(c.order, { cash_returned: true }))).toMatchObject({ status: 'DELIVERY_FAILED', cod: { status: 'VOIDED_ON_FAILURE' } });
  });
});

describe('#31 / #32 riders', () => {
  it('active riders are listed by duty with their bags; a rider toggles only themself, the Counter anyone, and bags stay', async () => {
    await emptyBags(); await onDuty(RIDER); await onDuty(RIDER2, false);
    const gone = await h.addRider('+919000000077', false);
    await dispatch(h, (await placedOrder(h)).order, RIDER, COUNTER);
    const list = DispatchableResponseSchema.parse((await call(COUNTER, 'GET', '/api/riders/dispatchable')).json());
    expect(list).toEqual({ on_duty: [{ rider_id: ids[RIDER], name: expect.any(String), active_bags: 1 }], off_duty: [{ rider_id: ids[RIDER2], name: expect.any(String), active_bags: 0 }] });

    const duty = (who: string, id: string, v: unknown) => call(who, 'PATCH', `/api/riders/${id}/duty`, { is_on_duty: v });
    const r = await duty(RIDER, ids[RIDER]!, false);
    expect([r.statusCode, r.json()]).toEqual([200, { rider_id: ids[RIDER], is_on_duty: false, active_bags: 1, duty_updated_at: expect.any(String) }]);
    expect(published).toEqual([{ type: 'RIDER_DUTY_UPDATED', payload: r.json() }]);
    expect(code(await duty(RIDER, ids[RIDER2]!, true))).toBe('FORBIDDEN_ROLE');
    expect((await h.q('SELECT is_on_duty AS d FROM staff_users WHERE id = $1', [ids[RIDER2]])).rows).toEqual([{ d: false }]);
    expect((await duty(COUNTER, ids[RIDER2]!, true)).statusCode).toBe(200);
    for (const id of [gone, ids[KOT]!, randomUUID()]) expect(code(await duty(COUNTER, id, true))).toBe('NOT_FOUND');
    expect(code(await duty(COUNTER, ids[RIDER]!, 'yes'))).toBe('VALIDATION_ERROR');
  });
});

describe('#33 / #34 refunds (BD-R11, BD-R24, AT-11)', () => {
  /** A paid order the Counter rejects: one REFUND_DUE. */
  async function due(): Promise<{ rid: string; refundId: string }> {
    const p = await placedOrder(h);
    const o = ok(await event(p.order, 'COUNTER_REJECT', { reason: 'Closing early' }));
    h.jobs.length = 0;
    return { rid: o.refund!.id, refundId: o.refund!.refund_id };
  }
  const run = (who: string, rid: string, speed = 'STANDARD', key?: string) => call(who, 'POST', `/api/refunds/${rid}/execute`, { refund_speed: speed }, key);
  const row = async (rid: string) => (await h.q<{ status: string; speed: string; cf: string | null; by: string | null; why: string | null }>(
    'SELECT status, refund_speed AS speed, cf_refund_id AS cf, initiated_by AS by, failure_reason AS why FROM refund_ledger WHERE id = $1', [rid])).rows[0]!;
  const queued = () => h.jobs.filter((j) => j.queue === 'cf-refund' && !j.data['look']); // a later look at Cashfree sends nothing (BD-81)

  it('INSTANT is Admin-only; a refund is sent once, replayed by key, never queued again, and two clicks at once initiate it once', async () => {
    const a = await due();
    const no = await run(COUNTER, a.rid, 'INSTANT');
    expect([no.statusCode, code(no)]).toEqual([403, 'FORBIDDEN_ROLE']);
    expect(await row(a.rid)).toMatchObject({ status: 'REFUND_DUE', speed: 'STANDARD' });
    const key = randomUUID();
    const yes = await run(COUNTER, a.rid, 'STANDARD', key);
    expect([yes.statusCode, yes.json()]).toEqual([200, { refund_id: a.refundId, cf_refund_id: expect.any(String), status: 'REFUND_INITIATED' }]);
    expect((await run(COUNTER, a.rid, 'STANDARD', key)).json()).toEqual(yes.json());
    expect(await row(a.rid)).toMatchObject({ status: 'REFUND_INITIATED', cf: (yes.json() as { cf_refund_id: string }).cf_refund_id, by: ids[COUNTER] });
    expect(queued()).toEqual([]); // already sent: the worker must not send it again
    expect((await run(COUNTER, a.rid)).statusCode).toBe(409); // a new key after it was initiated
    expect(code(await run(COUNTER, randomUUID()))).toBe('NOT_FOUND');

    const b = await due();
    const rs = await Promise.all([run(COUNTER, b.rid), run(ADMIN, b.rid)]);
    for (const r of rs) expect([200, 409]).toContain(r.statusCode);
    expect(rs.some((r) => r.statusCode === 200)).toBe(true);
    expect((await row(b.rid)).status).toBe('REFUND_INITIATED');
    expect((await h.q(`SELECT 1 FROM order_state_events WHERE aggregate_id = $1 AND to_status = 'REFUND_INITIATED'`, [b.rid])).rows).toHaveLength(1);

    const c = await due(); // Cashfree pays it back, and we hear of it, while this click is still waiting for the answer
    const real = cf.createRefund.bind(cf);
    cf.createRefund = async (i) => {
      cf.createRefund = real;
      const r = await real(i);
      cf.setRefundStatus(c.refundId, 'SUCCESS');
      expect(await h.t.app.runRefundJob({ refundId: c.refundId })).toBe('REFUND_CONFIRMED');
      return r;
    };
    expect((await run(COUNTER, c.rid)).statusCode).toBe(200);
  });

  it.each([
    { name: 'refused by Cashfree', first: () => cf.next('createRefund', { kind: 'failed', value: { status: 400, code: 'refund_amount_invalid' } }), status: 'REFUND_FAILED', why: 'CASHFREE_400_REFUND_AMOUNT_INVALID', jobs: 0, sameKey: true },
    { name: 'unknown outcome', first: () => cf.next('createRefund', { kind: 'unknown' }), status: 'REFUND_DUE', why: null, jobs: 1, sameKey: true },
    { name: 'accepted, but our rows moved while locking', first: () => { h.t.app.commandDeps.execInTx = async () => { throw new GraphChanged('rows moved'); }; }, status: 'REFUND_DUE', why: null, jobs: 1, sameKey: false },
  ])('$name: 503 to retry, the ledger says so, and the next click finishes', async (c) => {
    const a = await due(), key = randomUUID();
    c.first();
    try {
      const r = await run(ADMIN, a.rid, 'INSTANT', key);
      expect([r.statusCode, code(r)]).toEqual([503, 'GATEWAY_TIMEOUT_RETRY']);
      if (c.jobs) expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    } finally { delete h.t.app.commandDeps.execInTx; }
    expect(await row(a.rid)).toMatchObject({ status: c.status, why: c.why, speed: 'INSTANT', by: ids[ADMIN] });
    expect(queued()).toEqual(Array.from({ length: c.jobs }, () => ({ queue: 'cf-refund', data: { refundId: a.refundId }, opts: { singletonKey: `refund:${a.refundId}`, startAfter: 60 } })));
    // Cashfree's 409 (it already has this refund_id) counts as sent
    cf.next('createRefund', { kind: 'ok', value: { cfRefundId: null, refundId: a.refundId, status: null, duplicate: true } });
    expect((await run(ADMIN, a.rid, 'INSTANT', c.sameKey ? key : randomUUID())).json()).toEqual({ refund_id: a.refundId, cf_refund_id: null, status: 'REFUND_INITIATED' });
  });

  it('manual confirm needs the ARN and a reason, closes a due refund once, and one Cashfree id cannot close two', async () => {
    const a = await due(), b = await due();
    const manual = (rid: string, body: unknown) => call(COUNTER, 'POST', `/api/refunds/${rid}/manual-confirm`, body);
    for (const bad of [{ refund_arn: 'ARN12345' }, { reason: 'Paid by hand' }, { refund_arn: 'ARN12345', reason: '   ' }]) expect(code(await manual(a.rid, bad))).toBe('VALIDATION_ERROR');
    const good = { refund_arn: 'ARN12345', cf_refund_id: 'cf-77', reason: 'Dashboard refund' };
    const r = await manual(a.rid, good);
    expect([r.statusCode, r.json()]).toEqual([200, { status: 'MANUAL_DASHBOARD_CONFIRMED' }]);
    expect(code(await manual(a.rid, good))).toBe('INVALID_STATE_TRANSITION');
    expect((await run(COUNTER, a.rid)).statusCode).toBe(409);
    expect(code(await manual(b.rid, good))).toBe('VALIDATION_ERROR');
    expect((await row(b.rid)).status).toBe('REFUND_DUE');
  });
});

describe('#35 / #36 shift settlement (PRD §7.3)', () => {
  it('counts only pending cash, refuses a changed total or an unexplained gap, and two staff settling at once close it exactly once', async () => {
    const view = async () => SettlementsResponseSchema.parse((await call(COUNTER, 'GET', `/api/counter/settlements?rider_id=${ids[RIDER2]}`)).json()).riders[0];
    const settle = (b: Record<string, unknown>, who = COUNTER, key?: string) => call(who, 'POST', '/api/counter/settlements/ack', { rider_id: ids[RIDER2], ...b }, key);
    await emptyBags();
    expect(code(await settle({ expected_paise: 0, actual_collected_paise: 0 }))).toBe('NOTHING_TO_SETTLE');
    const [a, b, disputed, upi] = [await cashCollected(RIDER2), await cashCollected(RIDER2), await cashCollected(RIDER2), await codOut(RIDER2)];
    await h.q(`UPDATE cash_handover_ledger SET status = 'DISPUTED' WHERE order_id = $1`, [disputed.order]);
    await h.q(`UPDATE cod_settlements SET status = 'SETTLED_VIA_PG', updated_at = now() WHERE order_id = $1`, [upi.order]);
    const sum = a.total + b.total;
    const v = (await view())!;
    expect(v).toMatchObject({ rider_id: ids[RIDER2], expected_paise: sum, pg_upi_settled_paise: upi.total });
    expect(v.pending_orders.map((o) => [o.order_id, o.amount_paise]).sort()).toEqual([[a.order, a.total], [b.order, b.total]].sort());

    const short = { expected_paise: sum, actual_collected_paise: sum - 5000 };
    const gap = await settle(short);
    expect([gap.statusCode, code(gap)]).toEqual([422, 'DISCREPANCY_NOTE_REQUIRED']);
    for (const [bad, want] of [[{ ...short, discrepancy_note: ' no ' }, 'DISCREPANCY_NOTE_REQUIRED'], [{ expected_paise: a.total, actual_collected_paise: a.total }, 'SETTLEMENT_AMOUNT_CHANGED'],
      [{ ...short, actual_collected_paise: 2 ** 31, discrepancy_note: 'too much' }, 'VALIDATION_ERROR'], [{ ...short, actual_collected_paise: -1, discrepancy_note: 'negative' }, 'VALIDATION_ERROR'],
      [{ ...short, actual_collected_paise: 1.5, discrepancy_note: 'half paisa' }, 'VALIDATION_ERROR'], [{ ...short, discrepancy_note: 'nul \u0000 byte' }, 'VALIDATION_ERROR']] as const) expect(code(await settle(bad))).toBe(want);
    expect((await h.q('SELECT 1 FROM rider_shift_settlements')).rows).toEqual([]);

    const body = { ...short, discrepancy_note: 'Short by fifty' };
    const taps = [COUNTER, ADMIN].map((who) => ({ who, key: randomUUID() }));
    const rs = await Promise.all(taps.map((t) => settle(body, t.who, t.key)));
    const w = rs.findIndex((r) => r.statusCode === 201);
    expect(rs[w]!.json()).toEqual({ settlement_id: expect.any(String), ...short, discrepancy_paise: -5000, settled_count: 2 });
    expect(code(rs[1 - w]!)).toBe('NOTHING_TO_SETTLE');
    expect((await settle(body, taps[w]!.who, taps[w]!.key)).json()).toEqual(rs[w]!.json());
    expect((await h.q(`SELECT l.order_id AS o, l.status, l.acknowledged_by AS by, c.status AS cod FROM cash_handover_ledger l JOIN cod_settlements c USING (order_id) WHERE l.shift_settlement_id IS NOT NULL ORDER BY 1`)).rows)
      .toEqual([a.order, b.order].sort().map((o) => ({ o, status: 'ACKNOWLEDGED', by: ids[taps[w]!.who], cod: 'HANDED_OVER_TO_COUNTER' })));
    expect((await h.q(`SELECT aggregate, count(*)::int AS n FROM order_state_events WHERE to_status IN ('HANDED_OVER_TO_COUNTER', 'SETTLED') GROUP BY 1 ORDER BY 1`)).rows).toEqual([{ aggregate: 'cod', n: 2 }, { aggregate: 'shift_settlement', n: 1 }]);
    expect((await view())?.expected_paise).toBe(0);
  });
});

describe('#37-#39 availability', () => {
  it('each level hides its rows at once, tells the screens, leaves open carts priced, and archived rows stay gone', async () => {
    const r = (await h.q<{ v: string; i: string; c: string }>(`SELECT v.id AS v, i.id AS i, i.category_id AS c FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id WHERE i.name = 'Chicken Dum Biryani' AND v.label = 'Full'`)).rows[0]!;
    const menu = async () => { const m = await h.get('/api/menu'); return { text: m.body, version: (m.json() as { menu_version: number }).menu_version }; };
    const set = (who: string, path: string, id: string, is_available: unknown) => call(who, 'PATCH', `/api/menu/${path}/${id}/availability`, { is_available });
    const was = (await menu()).version;
    for (const [path, entity, id, who] of [['variants', 'VARIANT', r.v, KOT], ['items', 'ITEM', r.i, COUNTER], ['categories', 'CATEGORY', r.c, ADMIN]] as const) {
      published.length = 0;
      const off = await set(who, path, id, false);
      const now = await menu();
      // menu_version guards prices (BD-67b): moving it would refuse every open checkout, not just the sold-out ones
      expect([off.statusCode, off.json(), now.version]).toEqual([200, { id, is_available: false, menu_version: was }, was]);
      expect(now.text).not.toContain(r.v);
      expect(published).toEqual([{ type: 'MENU_UPDATED', payload: { menu_version: was, changed_entity: entity, entity_id: id, is_available: false } }]);
      SSE_PAYLOAD_SCHEMAS.MENU_UPDATED.parse(published[0]!.payload);
      expect((await set(who, path, id, true)).statusCode).toBe(200);
      expect((await menu()).text).toContain(r.v);
      expect(code(await set(KOT, path, randomUUID(), true))).toBe('NOT_FOUND');
    }
    expect(code(await set(RIDER, 'items', r.i, true))).toBe('FORBIDDEN_ROLE');
    expect(code(await set(KOT, 'items', r.i, 1))).toBe('VALIDATION_ERROR');
    // PRD §3.5: a sold-out line answers ITEM_OUT_OF_STOCK, not "prices changed"
    const sid = ((await post(h, 'POST', '/api/checkout/sessions', {})).json() as { session_id: string }).session_id;
    await set(KOT, 'variants', r.v, false);
    expect(code(await post(h, 'PATCH', `/api/checkout/sessions/${sid}/cart`, { items: [{ variant_id: r.v, qty: 1 }] }))).toBe('ITEM_OUT_OF_STOCK');
    await h.q('UPDATE menu_item_variants SET archived_at = now() WHERE id = $1', [r.v]);
    expect(code(await set(KOT, 'variants', r.v, true))).toBe('NOT_FOUND');
  });
});
