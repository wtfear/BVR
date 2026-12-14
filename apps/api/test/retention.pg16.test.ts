// The maintenance-sweep work on live PG16 (Slice 2.15, BD-86 d-h): the 03:00 IST purge and scrubs (C2:L580, NFR §5.2,
// BD-25, BD-45, BD-64), the three-year erasure, the daily_order_stats rollup with the dated PG fee (C1:L586-L588) and the
// 02:00 IST digest shown in #77. Each boundary is tested on both sides; a second run the same night changes nothing.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AdminHealthSchema } from '@bvr/contracts';
import { AuthHarness, COUNTER, RIDER, sha256 } from './support/authHarness.js';
import { custSess, dispatch, LUNCH, placedOrder, type Placed } from './support/checkoutFlow.js';
import { startMaintenance } from '../src/workers/maintenance.js';

const h = new AuthHarness();
const DAY = 86_400_000;
/** 03:00 IST on 3 April 2027 (21:30 UTC the day before). */
const NIGHT = Date.parse('2027-04-02T21:30:00Z');

beforeAll(async () => {
  h.clock = NIGHT;
  h.extra = { maintenanceBatch: 2 }; // several batches with a handful of rows
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()');
}, 60_000);
afterAll(async () => { await h.teardown(); });

/** The store is shut at night: orders are placed at lunch, then the clock goes back. */
async function order(phone?: string): Promise<Placed> {
  const keep = h.clock;
  h.clock = LUNCH;
  try { return await (phone === undefined ? placedOrder(h) : placedOrder(h, phone)); } finally { h.clock = keep; }
}
const at = (msBeforeNow: number) => new Date(h.clock - msBeforeNow);
const exists = async (table: string, where: string, args: unknown[]) => (await h.q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, args)).rows[0]!.n;

describe('03:00 IST purge (BD-86 d)', () => {
  it('deletes exactly what is past its window, keeps what is not, scrubs old finished rows, and a second run changes nothing', async () => {
    const staff = (await h.staffRow(RIDER)).id;
    const p = await order(); // gives a checkout session, outbox rows and print jobs to age
    const sid = (await h.q<{ s: string }>('SELECT checkout_session_id::text AS s FROM orders WHERE id = $1', [p.order])).rows[0]!.s;
    const pairs: Array<[string, string, (id: string, when: Date) => Promise<unknown>, number]> = [];
    const pair = (table: string, key: string, make: (id: string, when: Date) => Promise<unknown>, windowMs: number) => pairs.push([table, key, make, windowMs]);
    pair('idempotency_keys', 'key', (id, w) => h.q(`INSERT INTO idempotency_keys (key, actor_id, request_hash, status, expires_at) VALUES ($1, 'a', 'h', 'COMPLETED', $2)`, [id, w]), 0);
    pair('cod_verification_otps', 'id', (id, w) => h.q(`INSERT INTO cod_verification_otps (id, phone_e164, otp_hash, otp_salt, expires_at, created_at) VALUES ($1, '+919800000001', 'h', 's', $2, $2::timestamptz - interval '5 min')`, [id, w]), DAY);
    pair('order_view_sessions', 'id', (id, w) => h.q(`INSERT INTO order_view_sessions (id, token_hash, checkout_session_id, expires_at, created_at) VALUES ($1, $2, $3, $4, $4::timestamptz - interval '1 h')`, [id, sha256(id), sid, w]), DAY);
    pair('webhook_events', 'event_id', (id, w) => h.q(`INSERT INTO webhook_events (provider, event_id, event_type, received_at) VALUES ('CASHFREE', $1, 'PAYMENT_SUCCESS', $2)`, [id, w]), 30 * DAY);
    pair('staff_auth_challenges', 'id', (id, w) => h.q(`INSERT INTO staff_auth_challenges (id, staff_user_id, kind, code_hmac, expires_at, created_at) VALUES ($1, $2, 'ADMIN_OTP', $3, $4, $4::timestamptz - interval '5 min')`,
      [id, staff, sha256(id), w]), DAY);
    pair('customer_sessions', 'id', async (id, w) => {
      await custSess(h, p.phone);
      await h.q(`UPDATE customer_sessions SET id = $1, expires_at = $2, created_at = $2::timestamptz - interval '90 days' WHERE id = (SELECT id FROM customer_sessions ORDER BY created_at DESC LIMIT 1)`, [id, w]);
    }, DAY);
    const gone: Array<[string, string, string]> = [], kept: Array<[string, string, string]> = [];
    for (const [table, key, make, windowMs] of pairs) {
      const old = randomUUID(), fresh = randomUUID();
      await make(old, at(windowMs + 1_000)); await make(fresh, at(windowMs - 1_000));
      gone.push([table, key, old]); kept.push([table, key, fresh]);
    }
    // a consumed challenge is judged by consumed_at, an unexpired one too
    const consumed = randomUUID();
    await h.q(`INSERT INTO staff_auth_challenges (id, staff_user_id, kind, code_hmac, expires_at, consumed_at, created_at) VALUES ($1, $2, 'DEVICE_PAIRING', $3, $4, $5, $5::timestamptz - interval '1 min')`,
      [consumed, staff, sha256(consumed), at(-DAY), at(DAY + 1_000)]);
    gone.push(['staff_auth_challenges', 'id', consumed]);
    const liveKey = randomUUID(); // in progress, not yet expired
    await h.q(`INSERT INTO idempotency_keys (key, actor_id, request_hash, status, expires_at) VALUES ($1, 'a', 'h', 'IN_PROGRESS', $2)`, [liveKey, at(-60_000)]);
    kept.push(['idempotency_keys', 'key', liveKey]);

    // refresh tokens: a rotated chain A → B → C (C still in use, created 8 days ago), and D revoked 6 days ago
    const tok = async (id: string, created: Date, o: { revoked?: Date; next?: string; expires?: Date } = {}) =>
      h.q(`INSERT INTO staff_refresh_tokens (id, staff_user_id, token_hash, token_version, expires_at, revoked_at, replaced_by_id, created_at) VALUES ($1, $2, $3, 1, $4, $5, $6, $7)`,
        [id, staff, sha256(id), o.expires ?? new Date(created.getTime() + 30 * DAY), o.revoked ?? null, o.next ?? null, created]);
    const [A, B, C, D] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()].sort();
    await tok(C!, at(8 * DAY), { expires: at(-22 * DAY) });
    await tok(B!, at(9 * DAY), { revoked: at(8 * DAY), next: C });
    await tok(A!, at(10 * DAY), { revoked: at(9 * DAY), next: B });
    await tok(D!, at(6 * DAY), { revoked: at(6 * DAY) });
    gone.push(['staff_refresh_tokens', 'id', A!], ['staff_refresh_tokens', 'id', B!]);
    kept.push(['staff_refresh_tokens', 'id', C!], ['staff_refresh_tokens', 'id', D!]);

    // 30-day scrubs (BD-25): old finished rows lose their personal data; recent or unfinished ones keep it
    const scrubbable = await order();
    const s2 = (await h.q<{ s: string }>('SELECT checkout_session_id::text AS s FROM orders WHERE id = $1', [scrubbable.order])).rows[0]!.s;
    const abandoned = [randomUUID(), randomUUID()];
    for (const [i, id] of abandoned.entries()) {
      await h.q(`INSERT INTO checkout_sessions (id, customer_phone_e164, status, menu_version, delivery_addr_json, special_instructions, expires_at, created_at, updated_at)
        VALUES ($1, $2, 'ABANDONED', 1, '{"house_no":"4-2"}', 'call Lakshmi at the gate', $3, $3, $3)`, [id, scrubbable.phone, at(30 * DAY + (i === 0 ? 1_000 : -1_000))]);
    }
    await h.q(`UPDATE checkout_sessions SET updated_at = $2 WHERE id = $1`, [s2, at(40 * DAY)]); // LOCKED: an order's session is never scrubbed here
    await h.q(`UPDATE notification_outbox SET created_at = $2, status = 'SENT_ACCEPTED' WHERE order_id = $1`, [scrubbable.order, at(30 * DAY + 1_000)]);
    for (const o of [scrubbable, p]) await h.q(`INSERT INTO print_jobs (id, order_id, job_type, payload_escpos, status) VALUES ($1, $2, 'ORDER_BILL', $3, 'PENDING')`, [randomUUID(), o.order, `Ph: ${o.phone.slice(3)}`]);
    await h.q(`UPDATE print_jobs SET created_at = $2, status = 'PRINTED' WHERE order_id = $1`, [scrubbable.order, at(30 * DAY + 1_000)]);
    await h.q(`UPDATE notification_outbox SET created_at = $2, status = 'PENDING' WHERE order_id = $1`, [p.order, at(30 * DAY + 1_000)]); // not finished
    await h.q(`UPDATE print_jobs SET created_at = $2, status = 'PRINTED' WHERE order_id = $1`, [p.order, at(30 * DAY - 1_000)]); // too recent
    const waiting = randomUUID(); // old but never printed: not finished, so kept whole
    await h.q(`INSERT INTO print_jobs (id, order_id, job_type, payload_escpos, status, created_at) VALUES ($1, $2, 'REPRINT', 'Ph: x', 'PENDING', $3)`, [waiting, p.order, at(40 * DAY)]);

    const first = await h.t.app.maintenance.nightly();
    for (const [t, k, id] of gone) expect(await exists(t, `${k}::text = $1`, [id]), `${t} ${id} should be gone`).toBe(0);
    for (const [t, k, id] of kept) expect(await exists(t, `${k}::text = $1`, [id]), `${t} ${id} should stay`).toBe(1);
    expect((await h.q('SELECT id::text AS id, (customer_phone_e164 IS NULL AND special_instructions IS NULL) AS scrubbed FROM checkout_sessions WHERE id = ANY($1) ORDER BY array_position($1::uuid[], id)', [[...abandoned, s2]])).rows)
      .toEqual([{ id: abandoned[0], scrubbed: true }, { id: abandoned[1], scrubbed: false }, { id: s2, scrubbed: false }]);
    expect(await exists('notification_outbox', `order_id = $1 AND recipient_phone <> 'REDACTED'`, [scrubbable.order])).toBe(0);
    expect(await exists('notification_outbox', `order_id = $1 AND recipient_phone = 'REDACTED'`, [p.order])).toBe(0);
    expect(await exists('print_jobs', `order_id = $1 AND payload_escpos <> ''`, [scrubbable.order])).toBe(0);
    expect(await exists('print_jobs', `order_id = $1`, [scrubbable.order])).toBeGreaterThan(0);
    expect(await exists('print_jobs', `id = $1 AND payload_escpos = 'Ph: x'`, [waiting])).toBe(1);
    expect(await exists('print_jobs', `order_id = $1 AND payload_escpos <> ''`, [p.order])).toBeGreaterThan(0);
    expect(await exists('print_jobs', `order_id = $1 AND payload_escpos = ''`, [p.order])).toBe(0);
    // placing the orders above also left real keys and view sessions, long expired by this 2027 night
    expect([first.deleted.idempotency_keys >= 1, first.deleted.order_view_sessions >= 1]).toEqual([true, true]);
    expect(first.deleted).toMatchObject({ cod_verification_otps: 1, webhook_events: 1, staff_auth_challenges: 2, customer_sessions: 1, staff_refresh_tokens: 2 });
    expect(first.scrubbed.checkout_sessions).toBe(1);

    const again = await h.t.app.maintenance.nightly();
    expect([Object.values(again.deleted).every((n) => n === 0), Object.values(again.scrubbed).every((n) => n === 0), again.erased]).toEqual([true, true, 0]);
  });
});

describe('three-year erasure (BD-86 e, owner)', () => {
  it('erases a customer whose last order is over three years old and nothing is open; keeps the others', async () => {
    const old = await order(), recent = await order(), busy = await order();
    const age = (p: Placed, ms: number) => h.q(`UPDATE orders SET created_at = $2, status = 'DELIVERED', delivered_at = $2 WHERE id = $1`, [p.order, at(ms)]);
    const Y3 = Date.parse('2027-04-03T00:00:00Z') - Date.parse('2024-04-03T00:00:00Z');
    await age(old, Y3 + DAY); await age(recent, Y3 - DAY); await age(busy, Y3 + DAY);
    await h.q(`UPDATE customers SET updated_at = $1 WHERE phone_e164 = ANY($2)`, [at(Y3 + DAY), [old.phone, recent.phone, busy.phone]]);
    await order(busy.phone); // a fresh order: busy is open now, and recent too
    await h.q(`UPDATE orders SET created_at = $2 WHERE customer_phone_e164 = $1 AND id <> $3`, [busy.phone, at(Y3 + 2 * DAY), busy.order]);
    const nobody = randomUUID(); // details given, never ordered, long ago
    await h.q(`INSERT INTO customers (id, phone_e164, name, dpdp_consent_at, dpdp_consent_version, created_at, updated_at) VALUES ($1, '+919811112222', 'Old Visitor', $2, 'v1.0', $2, $2)`, [nobody, at(Y3 + DAY)]);

    const r = await h.t.app.maintenance.nightly();
    const state = async (phone: string) => (await h.q<{ n: number }>(`SELECT count(*)::int AS n FROM customers WHERE phone_e164 = $1`, [phone])).rows[0]!.n;
    expect([await state(old.phone), await state(recent.phone), await state(busy.phone), await state('+919811112222')]).toEqual([0, 1, 1, 0]);
    expect(r.erased).toBe(2);
    expect((await h.q(`SELECT actor_role, actor_id FROM order_state_events WHERE aggregate = 'customer' AND aggregate_id = $1`, [nobody])).rows).toEqual([{ actor_role: 'SYSTEM', actor_id: null }]);
  });
});

describe('daily_order_stats rollup (BD-86 f)', () => {
  it('yesterday in IST, equal to #73, with the Cashfree fee of that date, and the same row when run again', async () => {
    const ledger = async (d: string) => (await h.t.app.inject({ method: 'GET', url: `/api/admin/reports/daily-ledger?from_ist=${d}&to_ist=${d}`,
      cookies: { ngr_staff_at: (await h.adminSession()).at }, headers: { 'x-real-ip': h.ip() } })).json() as { days: Array<Record<string, number | string>> };
    const row = (d: string) => h.q<Record<string, string | number>>(`SELECT * FROM daily_order_stats WHERE stat_date_ist = $1`, [d]).then((r) => r.rows[0]);
    for (const [night, day, rate] of [[Date.parse('2027-03-31T21:30:00Z'), '2027-03-31', 351n], [Date.parse('2027-04-01T21:30:00Z'), '2027-04-01', 2_301n]] as const) {
      h.clock = night;
      const pre = await order();
      await h.q(`UPDATE orders SET status = 'DELIVERED', delivered_at = $2 WHERE id = $1`, [pre.order, new Date(night - 3 * 3_600_000)]); // 00:00:00 IST: already today, not in yesterday's row
      const y = await order();
      await h.q(`UPDATE orders SET status = 'DELIVERED', delivered_at = $2 WHERE id = $1`, [y.order, new Date(night - 3 * 3_600_000 - 1_000)]); // 23:59:59 IST yesterday
      const upi = await order();
      await dispatch(h, upi.order, RIDER, COUNTER).then((asg) => h.q(`UPDATE delivery_assignments SET status = 'COMPLETED', verified_at = now() WHERE id = $1`, [asg]));
      await h.q(`UPDATE orders SET status = 'DELIVERED', delivered_at = $2, payment_mode = 'COD' WHERE id = $1`, [upi.order, new Date(night - 6 * 3_600_000)]);
      await h.q(`INSERT INTO cod_settlements (order_id, expected_paise, status) VALUES ($1, $2, 'UPI_CONFIRMED')`, [upi.order, upi.total]);
      await h.t.app.maintenance.nightly();
      const want = (await ledger(day)).days[0]!;
      const got = (await row(day))!;
      expect({ ...got, stat_date_ist: day }).toMatchObject({
        delivered_count: want['delivered_count'], gross_prepaid_paise: String(want['gross_prepaid_paise']), gross_cod_upi_paise: String(want['gross_cod_upi_paise']),
        gross_cod_cash_paise: String(want['gross_cod_cash_paise']), refund_confirmed_paise: String(want['refund_confirmed_paise']), cash_handover_pending: String(want['cash_handover_pending_paise']),
      });
      expect(Number(want['delivered_count'])).toBeGreaterThanOrEqual(2);
      const base = BigInt(want['gross_prepaid_paise']!) + BigInt(want['gross_cod_upi_paise']!);
      expect(BigInt(got['est_pg_fee_paise']!)).toBe((base * rate + 50_000n) / 100_000n); // half up
      await h.t.app.maintenance.nightly();
      expect(await row(day)).toEqual(got);
    }
  });
});

describe('02:00 IST digest in #77 (BD-86 g)', () => {
  it('lists what is still stuck, newest first, stores it for the morning and replaces it the next night', async () => {
    h.clock = Date.parse('2027-04-03T20:30:00Z'); // 02:00 IST on 4 April
    let admin = (await h.adminSession()).at;
    const health = async () => AdminHealthSchema.parse((await h.t.app.inject({ method: 'GET', url: '/api/admin/health', cookies: { ngr_staff_at: admin }, headers: { 'x-real-ip': h.ip() } })).json());
    await h.q(`DELETE FROM store_settings WHERE key = 'admin_digest'`);
    expect((await health()).digest).toBeNull();
    const stuck: Array<{ p: Placed; asg: string }> = [];
    for (const status of ['OTP_LOCKED', 'FAILURE_REQUESTED', 'OTP_LOCKED']) {
      const p = await order();
      const asg = await dispatch(h, p.order, RIDER, COUNTER);
      await h.q(`UPDATE delivery_assignments SET status = $2, updated_at = $3 WHERE id = $1`, [asg, status, new Date(h.clock - (3 - stuck.length) * 3_600_000)]);
      stuck.push({ p, asg });
    }
    await h.q(`UPDATE delivery_assignments SET status = 'COMPLETED', verified_at = now() WHERE status NOT IN ('OTP_LOCKED', 'FAILURE_REQUESTED') OR id <> ALL($1)`, [stuck.map((s) => s.asg)]);
    const failed = await order();
    const rid = randomUUID();
    await h.q(`INSERT INTO refund_ledger (id, payment_attempt_id, order_id, refund_id, amount_paise, reason, status, failure_reason, updated_at) VALUES ($1, $2, $3, $4, 900, 'COUNTER_REJECTED', 'REFUND_FAILED', 'bank', $5)`,
      [rid, failed.aid, failed.order, `rf_${rid.slice(0, 8)}`, new Date(h.clock - 7_200_000)]);

    const d = await h.t.app.maintenance.digest();
    expect(d.date_ist).toBe('2027-04-04');
    expect(d.otp_locked.map((x) => x.assignment_id)).toEqual([stuck[2]!.asg, stuck[0]!.asg]);
    expect(d.failure_requested.map((x) => x.assignment_id)).toEqual([stuck[1]!.asg]);
    expect(d.refund_failed).toEqual([{ id: rid, refund_id: `rf_${rid.slice(0, 8)}`, order_id: failed.order, display_code: expect.stringMatching(/^NLG-/), amount_paise: 900, since: new Date(h.clock - 7_200_000).toISOString() }]);
    expect((await health()).digest).toEqual(d);
    expect(JSON.stringify(d)).not.toContain(failed.phone.slice(3));

    await h.q(`UPDATE delivery_assignments SET status = 'COMPLETED', verified_at = now() WHERE id = ANY($1)`, [stuck.map((s) => s.asg)]);
    await h.q(`UPDATE refund_ledger SET status = 'REFUND_DUE' WHERE id = $1`, [rid]);
    h.clock += DAY;
    admin = (await h.adminSession()).at; // the access token of yesterday has expired
    const next = await h.t.app.maintenance.digest();
    expect([next.date_ist, next.otp_locked, next.failure_requested, next.refund_failed]).toEqual(['2027-04-05', [], [], []]);
    expect((await health()).digest).toEqual(next);
  });
});

describe('scheduling (BD-86 h)', () => {
  it('two IST cron schedules on maintenance-sweep; a job runs the work its kind names', async () => {
    const calls: string[] = [];
    const schedules: unknown[] = [];
    let handler: ((jobs: Array<{ data: unknown }>) => Promise<unknown>) | undefined;
    await startMaintenance({
      work: async (name, _o, fn) => { expect(name).toBe('maintenance-sweep'); handler = fn; return 'w'; },
      schedule: async (...a: unknown[]) => { schedules.push(a); },
    }, { digest: async () => { calls.push('digest'); return {} as never; }, nightly: async () => { calls.push('nightly'); return {} as never; } });
    expect(schedules).toEqual([
      ['maintenance-sweep', '0 2 * * *', { kind: 'DIGEST' }, { tz: 'Asia/Kolkata', key: 'digest', missed: 'once' }],
      ['maintenance-sweep', '0 3 * * *', { kind: 'NIGHTLY' }, { tz: 'Asia/Kolkata', key: 'nightly', missed: 'once' }],
    ]);
    await handler!([{ data: { kind: 'NIGHTLY' } }, { data: { kind: 'DIGEST' } }, { data: { kind: 'OTHER' } }]);
    expect(calls).toEqual(['nightly', 'digest']);
  });
});

