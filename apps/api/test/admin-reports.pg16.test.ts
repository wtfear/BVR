// Reports, ratings, health, refunds list and customers #73-#75, #77, A-7, A-8, A-26 on live PG16 (Slice 2.14c, BD-08.11,
// BD-08.12, BD-85): API:L221-L225; PRD:L300-L322; C2:L580. Requests go through the real login and guards.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import {
  AdminHealthSchema, CustomerBlockedSchema, CustomerFoundSchema, DailyLedgerResponseSchema, GST_EXPORT_COLUMNS, RATING_TAGS, RatingsResponseSchema, RefundsListSchema,
} from '@bvr/contracts';
import { ADMIN, AuthHarness, code, COUNTER, RIDER, sha256, type Res } from './support/authHarness.js';
import { jsonHeaders } from './support/app.js';
import { dispatch, LUNCH, NEAR, newPhone, nextIp, placedOrder, type Placed } from './support/checkoutFlow.js';

const h = new AuthHarness();
let admin = '', counter = '', rider = '';

beforeAll(async () => {
  h.clock = LUNCH; // Friday 11 December 2026, 13:00 IST
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()');
  counter = (await h.deviceSession(COUNTER)).at;
  rider = (await h.session(RIDER)).at;
  admin = (await h.adminSession()).at;
}, 60_000);
afterAll(async () => { await h.teardown(); });
beforeEach(() => { h.clock = LUNCH; });

type Method = 'GET' | 'POST' | 'PATCH';
const call = (method: Method, url: string, body?: unknown, at = admin): Promise<Res> => h.t.app.inject({
  method, url, cookies: at === '' ? {} : { ngr_staff_at: at }, headers: { 'x-real-ip': h.ip(), ...(method === 'GET' ? {} : jsonHeaders) }, ...(body === undefined ? {} : { payload: body as object }) });
const good = <T>(r: Res, status: number, schema: { parse(v: unknown): T }): T => { expect(r.statusCode, r.body).toBe(status); return schema.parse(r.json()); };
const bad = async (p: Promise<Res>, what: string) => { const r = await p; expect([r.statusCode, code(r)], `${what}: ${r.body}`).toEqual([400, 'VALIDATION_ERROR']); };
const staffId = async (phone: string) => (await h.staffRow(phone)).id;
const staffName = async (phone: string) => (await h.q<{ name: string }>("SELECT name FROM staff_users WHERE phone_e164 = $1", [phone])).rows[0]!.name;
/** IST wall time → instant. */
const ist = (s: string) => new Date(`${s}+05:30`);

const LEDGER = '/api/admin/reports/daily-ledger', GST = '/api/admin/reports/gst-export', RATINGS = '/api/admin/ratings', HEALTH = '/api/admin/health';
const REFUNDS = '/api/refunds', LOOKUP = '/api/admin/customers/lookup';

/** A real order marked delivered at a chosen moment (the delivery flow itself is tested in delivery.pg16). */
async function deliveredAt(at: Date, o: { cod?: 'CASH_COLLECTED' | 'UPI_CONFIRMED' | 'HANDED_OVER_TO_COUNTER' | 'SETTLED_VIA_PG'; rider?: boolean } = {}): Promise<Placed & { asg?: string }> {
  const p = await placedOrder(h);
  const asg = o.rider || o.cod ? await dispatch(h, p.order, RIDER, COUNTER) : undefined;
  await h.q(`UPDATE orders SET status = 'DELIVERED', delivered_at = $2, payment_mode = $3 WHERE id = $1`, [p.order, at, o.cod ? 'COD' : 'PREPAID']);
  if (asg) await h.q(`UPDATE delivery_assignments SET status = 'COMPLETED', verified_at = $2 WHERE id = $1`, [asg, at]); // the bag is closed: the rider can take more
  if (o.cod) await h.q(`INSERT INTO cod_settlements (order_id, expected_paise, status) VALUES ($1, $2, $3) ON CONFLICT (order_id) DO UPDATE SET status = EXCLUDED.status`, [p.order, p.total, o.cod]);
  return { ...p, ...(asg ? { asg } : {}) };
}

describe('who may use them', () => {
  it('ADMIN only, except the Counter on the refunds list; bad queries are refused; answers are no-store', async () => {
    const id = randomUUID();
    const all: Array<[Method, string, unknown, boolean?]> = [['GET', LEDGER, undefined], ['GET', `${GST}?from_ist=2026-12-11&to_ist=2026-12-11`, undefined], ['GET', RATINGS, undefined],
      ['GET', HEALTH, undefined], ['GET', REFUNDS, undefined, true], ['POST', LOOKUP, { phone: '9876543210' }], ['PATCH', `/api/admin/customers/${id}`, { is_blocked: true, reason: 'Abusive calls' }]];
    for (const [m, url, body, counterToo] of all) {
      expect(code(await call(m, url, body, '')), url).toBe('UNAUTHENTICATED');
      expect(code(await call(m, url, body, rider)), url).toBe('FORBIDDEN_ROLE');
      const c = await call(m, url, body, counter);
      if (!counterToo) expect(code(c), url).toBe('FORBIDDEN_ROLE');
      for (const r of counterToo ? [c, await call(m, url, body)] : [await call(m, url, body)]) {
        if (m === 'PATCH') expect(code(r), url).toBe('NOT_FOUND');
        else expect([r.statusCode, r.headers['cache-control']], url).toEqual([200, 'no-store']);
      }
    }
    for (const q of ['?from_ist=2026-12-12&to_ist=2026-12-11', '?from_ist=2025-12-10&to_ist=2026-12-11', '?from_ist=2026-02-30', '?day=1']) await bad(call('GET', LEDGER + q), `ledger ${q}`);
    for (const q of ['', '?from_ist=2026-12-11', '?from_ist=2026-12-11&to_ist=2026-12-11&format=xlsx', '?from_ist=2024-12-11&to_ist=2026-12-11']) await bad(call('GET', GST + q), `gst ${q}`);
    for (const q of ['?days=0', '?days=366', '?max_score=6', '?days=x']) await bad(call('GET', RATINGS + q), `ratings ${q}`);
    for (const q of ['?status=PAID', '?limit=0', '?limit=101', '?cursor=nonsense']) await bad(call('GET', REFUNDS + q), `refunds ${q}`);
    for (const b of [{}, { phone: '12345' }, { display_code: 'ABC' }, { phone: '9876543210', display_code: 'NLG-261211-001' }]) await bad(call('POST', LOOKUP, b), JSON.stringify(b));
    for (const b of [{ is_blocked: true }, { is_blocked: 'yes', reason: 'Abusive calls' }, { is_blocked: true, reason: ' ' }]) await bad(call('PATCH', `/api/admin/customers/${id}`, b), JSON.stringify(b));
    expect((await call('GET', `${LEDGER}?from_ist=2025-12-11&to_ist=2026-12-11`)).statusCode).toBe(200); // 366 days, both ends included
  });
});

describe('daily ledger #73 (BD-85 a, b)', () => {
  it('counts each order on its IST delivery day, splits COD cash and UPI, refunds on their day, cash not handed over, and the tallies that did not match', async () => {
    const lateThu = await deliveredAt(ist('2026-12-10T23:59:59'));
    const earlyFri = await deliveredAt(ist('2026-12-11T00:00:00'));
    const cash = await deliveredAt(ist('2026-12-11T12:00:00'), { cod: 'CASH_COLLECTED' });
    const handed = await deliveredAt(ist('2026-12-11T12:10:00'), { cod: 'HANDED_OVER_TO_COUNTER' });
    const upi = await deliveredAt(ist('2026-12-11T12:20:00'), { cod: 'UPI_CONFIRMED' });
    const viaPg = await deliveredAt(ist('2026-12-11T12:30:00'), { cod: 'SETTLED_VIA_PG' });
    const notYet = await placedOrder(h); // still in the kitchen: not on any day
    const failedCod = await deliveredAt(ist('2026-12-11T12:40:00'), { cod: 'CASH_COLLECTED' });
    await h.q(`UPDATE orders SET status = 'DISPATCHED' WHERE id = $1`, [failedCod.order]); // has a delivered_at but is not delivered

    const riderId = await staffId(RIDER), counterId = await staffId(COUNTER);
    const pend = (p: Placed & { asg?: string }, status: string, at: Date) => h.q(`INSERT INTO cash_handover_ledger (id, order_id, rider_id, assignment_id, amount_paise, status, created_at, acknowledged_by, acknowledged_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [randomUUID(), p.order, riderId, p.asg, p.total, status, at, status === 'ACKNOWLEDGED' ? counterId : null, status === 'ACKNOWLEDGED' ? at : null]);
    await pend(cash, 'PENDING_HANDOVER', ist('2026-12-11T12:05:00'));
    await pend(handed, 'ACKNOWLEDGED', ist('2026-12-11T12:15:00'));
    const refund = (p: Placed, status: string, amount: number, confirmed: Date | null) => h.q(`INSERT INTO refund_ledger (id, payment_attempt_id, order_id, refund_id, amount_paise, reason, status, initiated_at, confirmed_at, refund_arn)
      VALUES ($1, $2, $3, $4, $5, 'COUNTER_REJECTED', $6, $7, $7, 'ARN1')`, [randomUUID(), p.aid, p.order, `rf_${randomUUID()}`, amount, status, confirmed]);
    await refund(lateThu, 'REFUND_CONFIRMED', 1_000, ist('2026-12-11T10:00:00'));
    await refund(earlyFri, 'MANUAL_DASHBOARD_CONFIRMED', 2_000, ist('2026-12-11T23:59:00'));
    await refund(notYet, 'REFUND_DUE', 4_000, null);
    await refund(upi, 'REFUND_CONFIRMED', 8_000, ist('2026-12-12T00:00:00')); // Saturday: outside the range
    const shift = (expected: number, actual: number, note: string | null, at: Date) => h.q(`INSERT INTO rider_shift_settlements (id, rider_id, counter_staff_id, expected_paise, actual_collected_paise, discrepancy_note, settled_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [randomUUID(), riderId, counterId, expected, actual, note, at]);
    const short = (await shift(50_000, 49_000, 'Short by 10 rupees', ist('2026-12-11T22:00:00'))).rows[0] as { id: string };
    await shift(30_000, 30_000, null, ist('2026-12-11T22:05:00'));
    await shift(20_000, 21_000, 'One note extra', ist('2026-12-09T22:00:00'));

    const r = good(await call('GET', `${LEDGER}?from_ist=2026-12-10&to_ist=2026-12-11`), 200, DailyLedgerResponseSchema);
    const zero = { delivered_count: 0, gross_prepaid_paise: 0, gross_cod_cash_paise: 0, gross_cod_upi_paise: 0, refund_confirmed_paise: 0, cash_handover_pending_paise: 0 };
    const thu = { ...zero, delivered_count: 1, gross_prepaid_paise: lateThu.total };
    const fri = { delivered_count: 5, gross_prepaid_paise: earlyFri.total, gross_cod_cash_paise: cash.total + handed.total, gross_cod_upi_paise: upi.total + viaPg.total,
      refund_confirmed_paise: 3_000, cash_handover_pending_paise: cash.total };
    expect(r).toMatchObject({ from_ist: '2026-12-10', to_ist: '2026-12-11', days: [{ date_ist: '2026-12-10', ...thu }, { date_ist: '2026-12-11', ...fri }] });
    expect(r.totals).toEqual(Object.fromEntries(Object.keys(zero).map((k) => [k, thu[k as keyof typeof thu] + fri[k as keyof typeof fri]])));
    expect(r.shift_discrepancies).toEqual([{ settlement_id: short.id, rider_id: riderId, rider_name: await staffName(RIDER), counter_name: await staffName(COUNTER),
      settled_at: ist('2026-12-11T22:00:00').toISOString(), expected_paise: 50_000, actual_collected_paise: 49_000, discrepancy_paise: -1_000, discrepancy_note: 'Short by 10 rupees' }]);

    // today by default; an empty day is still a row
    expect(good(await call('GET', LEDGER), 200, DailyLedgerResponseSchema).days.map((d) => d.date_ist)).toEqual(['2026-12-11']);
    const week = good(await call('GET', `${LEDGER}?from_ist=2026-12-05&to_ist=2026-12-11`), 200, DailyLedgerResponseSchema);
    expect([week.days.length, week.days[0]]).toEqual([7, { date_ist: '2026-12-05', ...zero }]);
  });
});

describe('GST export #74 (API:L222, L267; N-25; BD-85 c)', () => {
  it('one CSV line per order delivered in the range, frozen columns first, rupees with two decimals, nothing a spreadsheet would run', async () => {
    const a = await deliveredAt(ist('2026-11-30T23:59:59'));
    const b = await deliveredAt(ist('2026-12-01T09:00:00'), { cod: 'CASH_COLLECTED' });
    await h.q(`UPDATE orders SET round_off_paise = -20, taxable_value_paise = taxable_value_paise + 20 WHERE id = $1`, [b.order]); // a negative round-off
    await deliveredAt(ist('2026-12-02T00:00:00'));
    const comp = await deliveredAt(ist('2026-12-01T21:00:00'));
    await h.q(`UPDATE orders SET gst_mode = 'COMPOSITION' WHERE id = $1`, [comp.order]); // a Bill of Supply (NFR §6.2)
    const r = await call('GET', `${GST}?from_ist=2026-12-01&to_ist=2026-12-01&format=csv`);
    expect([r.statusCode, r.headers['content-type'], r.headers['cache-control'], r.headers['content-disposition']])
      .toEqual([200, 'text/csv; charset=utf-8', 'no-store', 'attachment; filename="gst-2026-12-01-to-2026-12-01.csv"']);
    expect(r.body.endsWith('\r\n')).toBe(true);
    const [head, ...rows] = r.body.trimEnd().split('\r\n');
    expect(head).toBe(GST_EXPORT_COLUMNS.join(','));
    const o = (await h.q<Record<string, number | string>>('SELECT * FROM orders WHERE id = $1', [b.order])).rows[0]!;
    const inr = (p: number) => `${p < 0 ? '-' : ''}${Math.floor(Math.abs(p) / 100)}.${String(Math.abs(p) % 100).padStart(2, '0')}`;
    expect(rows).toEqual([[
      '2026-12-01', o['display_code'], 'TAX_INVOICE', '996331', 'COD', inr(Number(o['subtotal_paise'])), inr(Number(o['delivery_fee_paise'])), inr(Number(o['taxable_value_paise'])),
      inr(Number(o['cgst_paise'])), inr(Number(o['sgst_paise'])), '-0.20', inr(b.total), inr(Number(o['packaging_fee_paise'])), 'INCLUSIVE',
    ].join(','), expect.stringMatching(/^2026-12-01,NLG-\d{6}-\d+,BILL_OF_SUPPLY,996331,PREPAID,.*,COMPOSITION$/)]);
    expect(r.body).not.toContain(String((await h.q<{ c: string }>('SELECT display_code AS c FROM orders WHERE id = $1', [a.order])).rows[0]!.c));
    const empty = await call('GET', `${GST}?from_ist=2020-01-01&to_ist=2020-01-02`);
    expect(empty.body).toBe(`${GST_EXPORT_COLUMNS.join(',')}\r\n`);
  });
});

describe('ratings #75 (PRD:L300-L322; BD-85 d)', () => {
  it('average, rated share and every tag over the window; the low ones with items, rider and the phone to call back; an erased customer shows none', async () => {
    h.clock = Date.parse('2027-01-20T07:30:00Z'); // a quiet month of its own, with an Admin session of that day
    admin = (await h.adminSession()).at;
    try { await ratings(); } finally { h.clock = LUNCH; admin = (await h.adminSession()).at; } // a new Admin sign-in may end the earlier one
  });
});

async function ratings(): Promise<void> {
  {
    const day = (d: number) => new Date(h.clock - d * 86_400_000);
    const rate = async (p: Placed, score: number, tags: string[], note: string | null, at: Date) =>
      h.q(`UPDATE orders SET rating_score = $2, rating_tags = $3, rating_note = $4, rated_at = $5 WHERE id = $1`, [p.order, score, tags, note, at]);
    const five = await deliveredAt(day(1)); await rate(five, 5, ['TASTY', 'HOT_AND_FRESH'], null, day(1));
    const one = await deliveredAt(day(2), { rider: true }); await rate(one, 1, ['COLD_FOOD', 'LATE_DELIVERY'], 'Food was cold', day(2));
    const two = await deliveredAt(day(3)); await rate(two, 2, ['COLD_FOOD'], null, day(3));
    await deliveredAt(day(4)); // not rated
    const old = await deliveredAt(day(40)); await rate(old, 1, ['WRONG_OR_MISSING_ITEM'], null, day(40)); // outside 30 days
    await h.q(`UPDATE customers SET name = NULL, phone_e164 = 'anon_' || id::text, anonymized_at = now() WHERE phone_e164 = $1`, [two.phone]);

    const r = good(await call('GET', RATINGS), 200, RatingsResponseSchema);
    expect(r).toMatchObject({ days: 30, max_score: 2, delivered_count: 4, rated_count: 3, avg_score: 2.67, rated_pct: 75 });
    expect(r.tag_counts).toEqual({ ...Object.fromEntries(RATING_TAGS.map((t) => [t, 0])), TASTY: 1, HOT_AND_FRESH: 1, COLD_FOOD: 2, LATE_DELIVERY: 1 });
    const code1 = (await h.q<{ c: string }>('SELECT display_code AS c FROM orders WHERE id = $1', [one.order])).rows[0]!.c;
    expect(r.low_ratings.map((l) => l.order_id)).toEqual([one.order, two.order]); // newest first
    expect(r.low_ratings[0]).toEqual({ order_id: one.order, display_code: code1, rating_score: 1, rating_tags: ['COLD_FOOD', 'LATE_DELIVERY'], rating_note: 'Food was cold',
      rated_at: day(2).toISOString(), delivered_at: day(2).toISOString(), items: [{ name: 'Chicken Dum Biryani', variant_label: 'Full', qty: 1 }],
      rider_name: await staffName(RIDER), customer_name: 'Lakshmi Devi', customer_phone: one.phone });
    expect(r.low_ratings[1]).toMatchObject({ rider_name: null, customer_name: null, customer_phone: null });

    const week = good(await call('GET', `${RATINGS}?days=7&max_score=1`), 200, RatingsResponseSchema);
    expect([week.delivered_count, week.low_ratings.map((l) => l.order_id)]).toEqual([4, [one.order]]);
    const none = good(await call('GET', `${RATINGS}?days=1`), 200, RatingsResponseSchema); // the last day has no deliveries
    expect([none.delivered_count, none.avg_score, none.rated_pct, none.low_ratings]).toEqual([0, null, null, []]);
  }
}

describe('health #77 (API:L225; OPS:L171; BD-85 e)', () => {
  it('reports the database, the job queue, both printers of the connected agent, kitchen mode and the WhatsApp billing block', async () => {
    const read = async () => good(await call('GET', HEALTH), 200, AdminHealthSchema);
    await h.q(`UPDATE device_api_tokens SET is_active = false`);
    expect((await read()).boss_ok).toBe(true); // the harness attaches a job queue, as 2.16's server will
    const keep = h.extra;
    h.extra = { ...keep, jobs: undefined };
    await h.restart();
    expect(await read()).toMatchObject({ db_ok: true, boss_ok: false, st13_printers_health: { COUNTER_BILL: 'OFFLINE', KITCHEN_KOT: 'OFFLINE' }, st13_last_seen_at: null, wa_billing_blocked: false });

    h.extra = keep;
    await h.restart();
    const token = 'health-token-' + randomUUID();
    const seen = new Date(Date.now() - 60_000);
    await h.q(`INSERT INTO device_api_tokens (id, device_name, token_hash, last_seen_at, printers_health_json) VALUES ($1, 'Counter ST-13', $2, $3, '{"COUNTER_BILL": "PAPER_OUT", "KITCHEN_KOT": "ONLINE"}')`,
      [randomUUID(), sha256(token), seen]);
    await h.q(`INSERT INTO store_settings (key, value_json) VALUES ('WA_BILLING_BLOCKED', 'true') ON CONFLICT (key) DO UPDATE SET value_json = 'true'`);
    await h.q(`UPDATE store_settings SET value_json = jsonb_set(value_json, '{mode}', '"KDS"') WHERE key = 'kitchen_mode'`);
    // last seen a minute ago but not connected now: both are reported OFFLINE
    expect(await read()).toMatchObject({ st13_printers_health: { COUNTER_BILL: 'OFFLINE', KITCHEN_KOT: 'OFFLINE' }, st13_last_seen_at: seen.toISOString(), kitchen_mode: 'KDS', wa_billing_blocked: true });

    await h.t.app.listen({ port: 0, host: '127.0.0.1' });
    const ws = new WebSocket(`ws://127.0.0.1:${(h.t.app.server.address() as AddressInfo).port}/api/wss/print-agent`, { headers: { 'x-real-ip': h.ip(), authorization: `Bearer ${token}` } });
    await new Promise((res, rej) => { ws.on('open', res).on('error', rej); });
    await expect.poll(async () => (await read()).st13_printers_health).toEqual({ COUNTER_BILL: 'PAPER_OUT', KITCHEN_KOT: 'ONLINE' });
    const all = await read();
    expect(all.rss_mb).toBeGreaterThan(10);
    expect(all.lru_keys).toBeGreaterThanOrEqual(0);
    ws.close();
    await h.q(`UPDATE store_settings SET value_json = 'false' WHERE key = 'WA_BILLING_BLOCKED'`);
    await h.q(`UPDATE store_settings SET value_json = jsonb_set(value_json, '{mode}', '"PRINTER_KOT"') WHERE key = 'kitchen_mode'`);
  });
});

describe('refunds list A-7 (BD-08.11; BD-85 f)', () => {
  it('the unfinished ones by default, any one status on request, newest first in pages that never repeat or skip, and no customer data', async () => {
    await h.q('DELETE FROM refund_ledger');
    const same = new Date(Date.parse('2026-12-11T07:00:00Z'));
    const made: Array<{ id: string; status: string; p: Placed }> = [];
    for (const status of ['REFUND_DUE', 'REFUND_FAILED', 'REFUND_INITIATED', 'REFUND_CONFIRMED', 'REFUND_DUE', 'REFUND_DUE']) {
      const p = await placedOrder(h);
      const id = randomUUID();
      await h.q(`INSERT INTO refund_ledger (id, payment_attempt_id, order_id, refund_id, amount_paise, reason, status, initiated_at, confirmed_at, failure_reason, created_at)
        VALUES ($1, $2, $3, $4, 500, 'COUNTER_REJECTED', $5, $6, $7, $8, $9)`,
      [id, p.aid, p.order, `rf_${id.slice(0, 8)}`, status, status === 'REFUND_DUE' || status === 'REFUND_FAILED' ? null : same, status === 'REFUND_CONFIRMED' ? same : null,
        status === 'REFUND_FAILED' ? 'bank rejected' : null, same]); // all at the same moment: the id breaks the tie
      made.push({ id, status, p });
    }
    const orphan = made[5]!;
    await h.q('UPDATE refund_ledger SET order_id = NULL WHERE id = $1', [orphan.id]); // a late payment without an order (BD-58)

    const unfinished = made.filter((m) => m.status !== 'REFUND_CONFIRMED').map((m) => m.id).sort().reverse();
    const pages: string[][] = [];
    let cursor: string | null = null;
    do {
      const r = good(await call('GET', `${REFUNDS}?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, undefined, counter), 200, RefundsListSchema);
      pages.push(r.data.map((d) => d.id));
      expect(r.pagination).toMatchObject({ limit: 2, has_more: r.pagination.next_cursor !== null });
      cursor = r.pagination.next_cursor;
    } while (cursor);
    expect(pages.flat()).toEqual(unfinished);
    expect(pages.map((p) => p.length)).toEqual([2, 2, 1]);

    const all = good(await call('GET', `${REFUNDS}?limit=100`), 200, RefundsListSchema);
    const first = made[0]!;
    const dc = (await h.q<{ c: string }>('SELECT display_code AS c FROM orders WHERE id = $1', [first.p.order])).rows[0]!.c;
    expect(all.data.find((d) => d.id === first.id)).toEqual({ id: first.id, refund_id: `rf_${first.id.slice(0, 8)}`, order_id: first.p.order, display_code: dc, gateway_order_id: first.p.gid,
      amount_paise: 500, status: 'REFUND_DUE', refund_speed: 'STANDARD', reason: 'COUNTER_REJECTED', failure_reason: null, cf_refund_id: null, refund_arn: null,
      created_at: same.toISOString(), initiated_at: null, confirmed_at: null });
    expect(all.data.find((d) => d.id === orphan.id)).toMatchObject({ order_id: null, display_code: null });
    const confirmed = good(await call('GET', `${REFUNDS}?status=REFUND_CONFIRMED`), 200, RefundsListSchema);
    expect(confirmed.data.map((d) => d.id)).toEqual([made[3]!.id]);
    const raw = JSON.stringify(all);
    for (const m of made) expect(raw).not.toContain(m.p.phone.slice(3));
    expect(raw).not.toContain('Lakshmi');
  });
});

describe('customers A-8, A-26 (BD-08.11; BD-85 g, h)', () => {
  const variant = async () => (await h.q<{ id: string }>(`SELECT v.id FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id WHERE i.name = 'Chicken Dum Biryani' AND v.label = 'Full'`)).rows[0]!.id;
  /** The details step of a new checkout: where a blocked number is refused. */
  async function details(phone: string): Promise<Res> {
    const send = (method: 'POST' | 'PATCH', url: string, payload: unknown) => h.t.app.inject({ method, url, payload: payload as object, headers: { ...jsonHeaders, 'x-real-ip': nextIp() } });
    const sid = ((await send('POST', '/api/checkout/sessions', {})).json() as { session_id: string }).session_id;
    expect((await send('PATCH', `/api/checkout/sessions/${sid}/cart`, { items: [{ variant_id: await variant(), qty: 1 }] })).statusCode).toBe(200);
    return send('POST', `/api/checkout/sessions/${sid}/details`, { customer_name: 'Lakshmi Devi', phone, dpdp_consent: true, dpdp_consent_version: 'v1.0',
      address: { label: 'Home', house_no: '4-2', colony_or_street: 'Prakasham Bazar', landmark: 'SBI Main Branch', area_tag: 'Ramagiri', ...NEAR } });
  }

  it('finds one customer by exact phone or order code, blocks with a screened reason, and the next order is refused until unblocked', async () => {
    const delivered = await deliveredAt(ist('2026-12-10T20:00:00'));
    const open = await placedOrder(h, delivered.phone); // a second order still in the kitchen
    const cid = (await h.q<{ id: string; created_at: Date }>('SELECT id, created_at FROM customers WHERE phone_e164 = $1', [delivered.phone])).rows[0]!;
    await h.q('UPDATE customers SET delivered_orders_count = 1 WHERE id = $1', [cid.id]);
    const dc = (await h.q<{ c: string; at: Date }>('SELECT display_code AS c, created_at AS at FROM orders WHERE id = $1', [open.order])).rows[0]!;
    const want = { id: cid.id, name: 'Lakshmi Devi', phone_masked: `+91******${delivered.phone.slice(-4)}`, delivered_orders_count: 1, open_orders: 1, is_blocked: false,
      created_at: cid.created_at.toISOString(), last_order_at: dc.at.toISOString() };
    for (const b of [{ phone: delivered.phone }, { phone: delivered.phone.slice(3) }, { phone: `0${delivered.phone.slice(3)}` }, { display_code: dc.c.toLowerCase() }, { display_code: ` ${dc.c} ` }]) {
      expect(good(await call('POST', LOOKUP, b), 200, CustomerFoundSchema).customer, JSON.stringify(b)).toEqual(want);
    }
    for (const b of [{ phone: newPhone() }, { display_code: 'NLG-201231-999' }]) expect(good(await call('POST', LOOKUP, b), 200, CustomerFoundSchema).customer).toBeNull();
    expect(h.t.logs.join('')).not.toContain(delivered.phone.slice(3));

    const events = async () => (await h.q<{ from_status: string; to_status: string; reason: string; actor_id: string; order_id: string | null }>(
      `SELECT from_status, to_status, reason, actor_id::text AS actor_id, order_id FROM order_state_events WHERE aggregate = 'customer' AND aggregate_id = $1 ORDER BY event_seq`, [cid.id])).rows;
    const block = (is_blocked: boolean, reason: string) => call('PATCH', `/api/admin/customers/${cid.id}`, { is_blocked, reason });
    expect(good(await block(true, `Called ${delivered.phone.slice(3)} abusive`), 200, CustomerBlockedSchema)).toEqual({ id: cid.id, is_blocked: true });
    expect(good(await block(true, 'Again'), 200, CustomerBlockedSchema)).toEqual({ id: cid.id, is_blocked: true }); // no change, no event
    const me = await staffId(ADMIN);
    expect(await events()).toEqual([{ from_status: 'ACTIVE', to_status: 'BLOCKED', reason: 'WITHHELD - CUSTOMER DETAILS', actor_id: me, order_id: null }]);
    expect(good(await call('POST', LOOKUP, { phone: delivered.phone }), 200, CustomerFoundSchema).customer?.is_blocked).toBe(true);
    const refused = await details(delivered.phone);
    expect([refused.statusCode, code(refused)]).toEqual([403, 'CUSTOMER_BLOCKED']);

    expect(good(await block(false, 'Owner spoke to them'), 200, CustomerBlockedSchema).is_blocked).toBe(false);
    expect((await events()).at(-1)).toMatchObject({ from_status: 'BLOCKED', to_status: 'ACTIVE', reason: 'Owner spoke to them' });
    expect((await details(delivered.phone)).statusCode).toBe(200);
    expect((await h.q(`SELECT 1 FROM order_state_events WHERE aggregate = 'customer' AND metadata_json::text LIKE '%' || $1 || '%'`, [delivered.phone.slice(3)])).rows).toHaveLength(0);

    // an erased customer is found by order code only, without name or phone
    await h.q(`UPDATE customers SET name = NULL, phone_e164 = 'anon_' || id::text, anonymized_at = now() WHERE id = $1`, [cid.id]);
    expect(good(await call('POST', LOOKUP, { phone: delivered.phone }), 200, CustomerFoundSchema).customer).toBeNull();
    expect(good(await call('POST', LOOKUP, { display_code: dc.c }), 200, CustomerFoundSchema).customer).toMatchObject({ id: cid.id, name: null, phone_masked: null });
  });
});
