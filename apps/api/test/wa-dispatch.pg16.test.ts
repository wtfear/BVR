// wa-dispatch, the Meta status webhook (#81, #82) and the 131042 breaker on live PG16 (Slice 2.13a; C1 SM7 L448-L451,
// C2:L495, L512-L515, API:L228, DX:L237-L239; BD-24, BD-48, BD-58, BD-80).
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { ASSIGNMENT_PIN_PURPOSE, OUTBOX_SEAL_PURPOSE, open, seal, type ExternalOutcome } from '@bvr/fsm';
import { SSE_PAYLOAD_SCHEMAS } from '@bvr/contracts';
import { AuthHarness, COUNTER, RIDER, code, type Res } from './support/authHarness.js';
import { LUNCH, dispatch, newPhone, nextIp, placedOrder, prepaidAttempt, runCmd, type Placed } from './support/checkoutFlow.js';
import { jsonHeaders } from './support/app.js';
import { MockWhatsApp, type WaMessage } from '../src/adapters/whatsapp.js';
import { startWaDispatch } from '../src/workers/waDispatch.js';

type Sent = ExternalOutcome<{ messageId: string }>;
const UNKNOWN: Sent = { kind: 'unknown' };
const refused = (status: number, metaCode: number | null): Sent => ({ kind: 'failed', value: { status, metaCode } });
class ScriptedWa extends MockWhatsApp {
  script: Array<Sent | Error> = [];
  calls: WaMessage[] = [];
  gate: Promise<void> | null = null;
  override async send(m: WaMessage): Promise<Sent> {
    this.calls.push(m);
    if (this.gate) await this.gate;
    const s = this.script.shift();
    if (s instanceof Error) throw s;
    return s ?? super.send(m);
  }
}
interface Row extends Record<string, unknown> {
  id: string; status: string; attempts: number; vars: { body: unknown[]; button?: string }; meta_message_id: string | null; error_code: string | null; wait_s: number; delivered: boolean; to: string;
}

const h = new AuthHarness();
let wa: ScriptedWa;
let published: Array<{ type: string; payload: Record<string, unknown> }> = [];
const alerts = () => published.filter((e) => e.type === 'STAFF_ALERT').map((e) => SSE_PAYLOAD_SCHEMAS.STAFF_ALERT.parse(e.payload));
const billing = () => published.filter((e) => e.type === 'WA_BILLING_BLOCKED').map((e) => SSE_PAYLOAD_SCHEMAS.WA_BILLING_BLOCKED.parse(e.payload).blocked);
const row = async (where: string, v: unknown[]): Promise<Row> => (await h.q<Row>(
  `SELECT id::text AS id, status, attempts, template_vars_json AS vars, meta_message_id, error_code, recipient_phone AS to, delivered_at IS NOT NULL AS delivered,
          round(extract(epoch FROM next_retry_at - now()))::int AS wait_s FROM notification_outbox WHERE ${where}`, v)).rows[0]!;
const byKey = (k: string) => row('dedup_key = $1', [k]);
const byId = (id: string) => row('id = $1', [id]);
const due = (id: string) => h.q(`UPDATE notification_outbox SET next_retry_at = now() - interval '1 second' WHERE id = $1`, [id]);
const blockedInDb = async () => (await h.q<{ v: unknown }>(`SELECT value_json AS v FROM store_settings WHERE key = 'WA_BILLING_BLOCKED'`)).rows[0]?.v ?? false;
const go = (id: string) => h.t.app.dispatchWa(id);
const sealed = { enc: expect.stringMatching(/^v1:/) as string };
const sealedOk = async (ciphertext: string, sent: string) => open(h.t.app.commandDeps.exec.keys, { enc: ciphertext }, ASSIGNMENT_PIN_PURPOSE) === sent;

async function dispatched(): Promise<Placed & { asg: string; wa3: Row }> {
  const p = await placedOrder(h);
  const asg = await dispatch(h, p.order, RIDER, COUNTER);
  return { ...p, asg, wa3: await byKey(`assign:${asg}:wa3:r0`) };
}
/** A returning_cod_otp row, the one message that still carries a sealed secret since WA #3 lost its PIN (BD-111). */
async function otpRow(otpCode = '619204', live = true): Promise<Row> {
  const phone = newPhone(), otp = randomUUID(), id = randomUUID();
  await h.q(`INSERT INTO cod_verification_otps (id, phone_e164, otp_hash, otp_salt, expires_at) VALUES ($1, $2, 'x', 'y', now() + make_interval(secs => $3))`, [otp, phone, live ? 300 : -1]);
  await h.q(`INSERT INTO notification_outbox (id, dedup_key, recipient_phone, template_name, template_vars_json, status) VALUES ($1, $2, $3, 'returning_cod_otp', $4, 'PENDING')`,
    [id, `cod_otp:${otp}`, phone, JSON.stringify({ body: [seal(h.t.app.commandDeps.exec.keys, otpCode, OUTBOX_SEAL_PURPOSE)] })]);
  return byId(id);
}
/** Orders are finished off so the rider stays under the 5-bag cap. */
const free = () => h.q(`UPDATE delivery_assignments SET status = 'REVOKED' WHERE status NOT IN ('REVOKED','COMPLETED')`);

const secret = () => h.config.META_WA_APP_SECRET;
function status(id: string, s: string, o: { code?: number } = {}) {
  return { id, status: s, timestamp: '1796826100', recipient_id: '919000000000', ...(o.code ? { errors: [{ code: o.code, title: 'x', message: 'x', error_data: { details: 'secret +919000000000' } }] } : {}) };
}
const hookBody = (...statuses: unknown[]) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', statuses } }] }] });
function hook(raw: string, sig: string | null = `sha256=${createHmac('sha256', secret()).update(raw).digest('hex')}`): Promise<Res> {
  return h.t.app.inject({ method: 'POST', url: '/api/webhooks/whatsapp', payload: raw,
    headers: { 'content-type': 'application/json', 'x-real-ip': nextIp(), ...(sig === null ? {} : { 'x-hub-signature-256': sig }) } });
}

beforeAll(async () => { await h.setup(); await h.q('UPDATE staff_users SET pin_changed_at = now()'); }, 120_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => {
  h.clock = LUNCH;
  published = [];
  h.extra = { staffEvents: { publish: (type, payload) => { published.push({ type, payload: payload as Record<string, unknown> }); } } };
  wa = new ScriptedWa(500);
  h.wa = wa;
  h.jobs.length = 0;
  await h.q(`DELETE FROM store_settings WHERE key = 'WA_BILLING_BLOCKED'`);
  await h.q(`UPDATE notification_outbox SET updated_at = now() - interval '1 hour'`);
  await free();
  await h.restart();
});

describe('sending (C1:L449, C2:L495, BD-24, BD-48)', () => {
  it('decrypts a sealed code and re-issues the status link only for the call; the accepted rows keep neither, and a repeat sends nothing', async () => {
    const p = await dispatched();
    // BD-111: WA #3 has no PIN (Meta INCORRECT_CATEGORY); order, rider, rider phone and the Track Order link only.
    expect(p.wa3.vars).toEqual({ body: [expect.stringMatching(/^NLG-/), expect.any(String), expect.stringMatching(/^\d{10}$/)], button: 'STATUS_LINK' });
    expect(await go(p.wa3.id)).toBe('SENT_ACCEPTED');
    const m = wa.calls[0]!;
    expect(m).toMatchObject({ to: p.phone, template: 'out_for_delivery_dispatch', params: p.wa3.vars.body, urlSuffix: `${p.order}?t=${p.token}` });
    const after = await byId(p.wa3.id);
    expect(after).toMatchObject({ status: 'SENT_ACCEPTED', attempts: 1, error_code: null, meta_message_id: wa.list()[0]!.messageId });
    expect(after.vars).toEqual(p.wa3.vars);

    const o = await otpRow();
    expect(o.vars.body[0]).toEqual(sealed);
    expect(await go(o.id)).toBe('SENT_ACCEPTED');
    expect(wa.calls[1]).toMatchObject({ template: 'returning_cod_otp', params: ['619204'] });
    expect((await byId(o.id)).vars.body).toEqual(['[REDACTED]']);

    const wa1 = await byKey(`WA1:${p.order}`);
    expect(wa1.vars.button).toBe('STATUS_LINK');
    expect(await go(wa1.id)).toBe('SENT_ACCEPTED');
    const link = wa.calls[2]!.urlSuffix!;
    expect(link).toBe(`${p.order}?t=${p.token}`);
    expect((await h.q('SELECT status_token FROM orders WHERE id = $1', [p.order])).rows[0]).toEqual({ status_token: createHash('sha256').update(p.token).digest('hex') });
    expect(JSON.stringify((await byId(wa1.id)).vars)).not.toContain(p.token);

    for (const id of [p.wa3.id, o.id, wa1.id, randomUUID(), 'not-a-uuid']) expect(await go(id)).toBe('NONE');
    expect(wa.calls).toHaveLength(3);
    expect(h.t.logs.join('\n')).not.toMatch(new RegExp(`${p.token}|${p.phone.slice(3)}|619204`));
    // the queue worker runs the same code and drops a job it cannot read
    let handler: ((jobs: Array<{ data: unknown }>) => Promise<unknown>) | null = null;
    const ran: string[] = [];
    await startWaDispatch({ work: async (name, _o, fn) => { expect(name).toBe('wa-dispatch'); handler = fn; return 'w'; } }, async (id) => { ran.push(id); return 'NONE'; });
    await handler!([{ data: { outboxId: wa1.id } }, { data: null }, { data: { outboxId: 7 } }]);
    expect(ran).toEqual([wa1.id]);
  });

  it('BD-163: the handover PIN goes to the customer by the authentication template, then is wiped from the row; never in logs', async () => {
    const p = await dispatched();
    const pinRow = await byKey(`assign:${p.asg}:pin:r0`);
    expect(pinRow).toMatchObject({ status: 'PENDING', to: p.phone });
    expect(pinRow.vars).toEqual({ body: [sealed] });
    const pin = (await h.q<{ c: string }>('SELECT otp_ciphertext AS c FROM delivery_assignments WHERE id = $1', [p.asg])).rows[0]!.c;
    expect(await go(pinRow.id)).toBe('SENT_ACCEPTED');
    const m = wa.calls.at(-1)!;
    expect(m).toMatchObject({ to: p.phone, template: 'delivery_handover_pin', params: [expect.stringMatching(/^\d{4}$/)] });
    expect(m.urlSuffix).toBeUndefined();
    expect(await sealedOk(pin, m.params[0]!)).toBe(true); // the PIN the rider will ask for, not some other code
    expect((await byId(pinRow.id)).vars.body).toEqual(['[REDACTED]']);
    expect(h.t.logs.join('\n')).not.toContain(m.params[0]!);
    expect(await go(pinRow.id)).toBe('NONE');
    await free();
  });

  it('BD-163: after a Counter resend the old PIN message is never sent; a PIN message that cannot arrive alerts the Counter', async () => {
    const p = await dispatched();
    const old = await byKey(`assign:${p.asg}:pin:r0`);
    await runCmd(h, { machine: 'assignment', id: p.asg, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: (await h.staffRow(RIDER)).id });
    await runCmd(h, { machine: 'assignment', id: p.asg, event: 'COUNTER_RESEND_OTP', actor: 'COUNTER', actorId: (await h.staffRow(COUNTER)).id });
    expect(await go(old.id)).toBe('FAILED_TERMINAL');
    expect(await byId(old.id)).toMatchObject({ error_code: 'SUPERSEDED', vars: { body: ['[REDACTED]'] } });
    expect(alerts()).toEqual([]); // replaced on purpose: nothing lost
    const fresh = await byKey(`assign:${p.asg}:pin:r1`);
    wa.script = [refused(400, 132001)]; // e.g. the template is not approved yet
    expect(await go(fresh.id)).toBe('FAILED_TERMINAL');
    expect(alerts()).toEqual([{ kind: 'OTP_DELIVERY_FAILED', order_id: p.order, display_code: expect.stringMatching(/^NLG-/) as string, refund_id: null, since: expect.any(String) as string }]);
    expect(wa.calls.filter((c) => c.template === 'delivery_handover_pin')).toHaveLength(1);
    await free();
  });

  it('timeouts retry after 5 s and 15 s; the third failure is final and alerts the Counter once (the rider message did not arrive)', async () => {
    const { wa3, order } = await dispatched();
    wa.script = [UNKNOWN, UNKNOWN, UNKNOWN];
    for (const [attempt, wait] of [[1, 5], [2, 15]] as const) {
      h.jobs.length = 0;
      expect(await go(wa3.id)).toBe('FAILED_RETRYABLE');
      const r = await byId(wa3.id);
      expect(r).toMatchObject({ status: 'FAILED_RETRYABLE', attempts: attempt });
      expect(Math.abs(r.wait_s - wait)).toBeLessThanOrEqual(1);
      expect(h.jobs).toEqual([{ queue: 'wa-dispatch', data: { outboxId: wa3.id }, opts: { singletonKey: `outbox:${wa3.id}`, startAfter: wait } }]);
      expect(await go(wa3.id)).toBe('NONE'); // before its time
      await due(wa3.id);
    }
    expect(alerts()).toEqual([]);
    expect(await go(wa3.id)).toBe('FAILED_TERMINAL');
    expect(await byId(wa3.id)).toMatchObject({ status: 'FAILED_TERMINAL', attempts: 3 });
    expect(alerts()).toEqual([{ kind: 'OTP_DELIVERY_FAILED', order_id: order, display_code: wa3.vars.body[0], refund_id: null, since: expect.any(String) as string }]);
    expect(wa.calls).toHaveLength(3);
  });

  it('a refusal by Meta, or a message that cannot be built, is final at once; only a lost rider message alerts', async () => {
    const p = await placedOrder(h);
    const wa1 = await byKey(`WA1:${p.order}`);
    wa.script = [refused(400, 131026)];
    expect(await go(wa1.id)).toBe('FAILED_TERMINAL');
    expect(await byId(wa1.id)).toMatchObject({ attempts: 1, error_code: '131026' });
    expect(alerts()).toEqual([]);
    const o = await otpRow();
    await h.q(`UPDATE notification_outbox SET template_vars_json = jsonb_set(template_vars_json, '{body,0,enc}', '"v9:AAAA"') WHERE id = $1`, [o.id]); // key rotated out
    expect(await go(o.id)).toBe('FAILED_TERMINAL');
    expect((await byId(o.id)).vars.body[0]).toBe('[REDACTED]');
    expect(alerts()).toEqual([]); // an OTP nobody received alerts no one
    const d = await dispatched();
    wa.script = [refused(400, 131026)];
    expect(await go(d.wa3.id)).toBe('FAILED_TERMINAL');
    expect(alerts().map((a) => a.order_id)).toEqual([d.order]);
    expect(wa.calls).toHaveLength(2); // the two refusals; the unreadable OTP was never sent
    const odd = await byKey(`WA1:${(await placedOrder(h)).order}`);
    wa.script = [new RangeError('not a template')]; // the adapter throws only for a message Meta could never take
    expect(await go(odd.id)).toBe('FAILED_TERMINAL');
    expect(await byId(odd.id)).toMatchObject({ attempts: 1, error_code: 'INVALID_MESSAGE' });
  });

  it('two workers on one row send once; a stalled worker leaves the row to be sent a minute later, and its own late answer is ignored', async () => {
    const { wa3 } = await dispatched();
    let release = () => {};
    wa.gate = new Promise((r) => { release = r; });
    const both = [go(wa3.id), go(wa3.id), go(wa3.id)];
    await new Promise((r) => setTimeout(r, 200));
    release();
    expect((await Promise.all(both)).sort()).toEqual(['NONE', 'NONE', 'SENT_ACCEPTED']);
    expect(wa.calls).toHaveLength(1);

    const p = await placedOrder(h);
    const { id } = await byKey(`WA1:${p.order}`);
    wa.gate = new Promise((r) => { release = r; });
    wa.script = [UNKNOWN, UNKNOWN];
    const stalled = go(id);
    // Wait for the stalled worker's claim to commit; a fixed 200 ms sleep flaked under full-gate load (2026-12-15).
    const held = await vi.waitFor(async () => {
      const row = await byId(id);
      expect(row.wait_s).toBeGreaterThan(50);
      return row;
    }, { timeout: 10_000, interval: 50 });
    expect(held).toMatchObject({ status: 'PENDING', attempts: 0 });
    wa.gate = null;
    expect(await go(id)).toBe('NONE');
    await due(id);
    expect(await go(id)).toBe('FAILED_RETRYABLE');
    release();
    expect(await stalled).toBe('NONE');
    expect(await byId(id)).toMatchObject({ status: 'FAILED_RETRYABLE', attempts: 1 }); // one failure, not two
    await due(id);
    expect(await go(id)).toBe('SENT_ACCEPTED');
  });

  it('never sends a replaced out-for-delivery message, one for a bag the rider no longer has, or an expired COD code', async () => {
    const p = await dispatched();
    const counter = (await h.staffRow(COUNTER)).id;
    await runCmd(h, { machine: 'assignment', id: p.asg, event: 'START_HANDOVER', actor: 'DELIVERY_BOY', actorId: (await h.staffRow(RIDER)).id });
    await runCmd(h, { machine: 'assignment', id: p.asg, event: 'COUNTER_RESEND_OTP', actor: 'COUNTER', actorId: counter });
    const fresh = await byKey(`assign:${p.asg}:wa3:r1`);
    expect(await go(p.wa3.id)).toBe('FAILED_TERMINAL'); // an old message arriving last would point at the wrong rider round
    expect(await byId(p.wa3.id)).toMatchObject({ error_code: 'SUPERSEDED' });
    expect(await go(fresh.id)).toBe('SENT_ACCEPTED');
    await free();
    const q = await dispatched();
    await free();
    expect(await go(q.wa3.id)).toBe('FAILED_TERMINAL');

    const { id } = await otpRow('619204', false); // its OTP already expired
    expect(await go(id)).toBe('FAILED_TERMINAL');
    expect(wa.calls).toHaveLength(1);
    expect(alerts()).toEqual([]); // nobody has to act on these
  });

  it('a late payment that never became an order still gets WA #2, with the Cashfree reference in place of the order code (BD-58)', async () => {
    const p = await prepaidAttempt(h);
    await h.q(`UPDATE payment_attempts SET status = 'EXPIRED' WHERE id = $1`, [p.aid]);
    const phone = (await h.q<{ phone: string }>('SELECT customer_phone_e164 AS phone FROM checkout_sessions WHERE id = $1', [p.sid])).rows[0]!.phone;
    const late = await runCmd(h, { machine: 'payment', id: p.aid, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', data: { webhook: { amountPaise: p.total, cfPaymentId: '5114000000123456' } } });
    expect(late.status).toBe('LATE_CAPTURED');
    const r = await byKey(`WA2:${p.aid}`);
    expect(h.jobs.some((j) => j.queue === 'wa-dispatch' && j.data.outboxId === r.id)).toBe(true);
    expect(await go(r.id)).toBe('SENT_ACCEPTED');
    expect(wa.calls[0]).toEqual({ to: phone, template: 'order_status_cancelled_refund', params: ['5114000000123456', 'Payment was received after the order could no longer be placed',
      expect.stringMatching(/^Full refund of ₹\d+ has been initiated/) as string] });
  });
});

describe('Meta webhook (API:L228, C1:L450-L451, C2:L514)', () => {
  it('GET echoes the challenge only for our verify token', async () => {
    const get = (q: string) => h.t.app.inject({ method: 'GET', url: `/api/webhooks/whatsapp?${q}`, headers: { 'x-real-ip': nextIp() } });
    const ok = await get(`hub.mode=subscribe&hub.verify_token=${h.config.META_WEBHOOK_VERIFY_TOKEN}&hub.challenge=1158201444`);
    expect([ok.statusCode, ok.body, ok.headers['content-type']]).toEqual([200, '1158201444', 'text/plain; charset=utf-8']);
    for (const q of ['', 'hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1', `hub.mode=x&hub.verify_token=${h.config.META_WEBHOOK_VERIFY_TOKEN}&hub.challenge=1`,
      `hub.mode=subscribe&hub.verify_token=${h.config.META_WEBHOOK_VERIFY_TOKEN}&hub.challenge=%3Cscript%3E`]) {
      const r = await get(q);
      expect(r.statusCode, q).toBe(401);
      expect(code(r)).toBe('INVALID_SIGNATURE');
    }
  });

  it('a bad signature writes nothing; delivered is stored once; sent after it, repeats and unknown messages change nothing', async () => {
    const { wa3 } = await dispatched();
    await go(wa3.id);
    const mid = (await byId(wa3.id)).meta_message_id!;
    const raw = hookBody(status(mid, 'delivered'));
    const good = createHmac('sha256', secret()).update(raw).digest('hex');
    for (const s of [null, good, `sha256=${good.replace(/^./, (c) => (c === '0' ? '1' : '0'))}`, `sha256=${createHmac('sha256', 'other').update(raw).digest('hex')}`, 'sha256=']) {
      const r = await hook(raw, s);
      expect([r.statusCode, code(r)]).toEqual([401, 'INVALID_SIGNATURE']);
    }
    expect((await byId(wa3.id)).status).toBe('SENT_ACCEPTED');
    const all = hookBody(status(mid, 'delivered'), status(mid, 'sent'), status(mid, 'read'), status(mid, 'failed', { code: 131026 }), status('wamid.other', 'delivered'), { id: 5 }, null);
    for (let i = 0; i < 2; i++) expect((await hook(all)).json()).toEqual({ ok: true });
    expect(await byId(wa3.id)).toMatchObject({ status: 'DELIVERED', delivered: true, error_code: null });
    expect((await h.q<{ e: string }>(`SELECT event_id AS e FROM webhook_events WHERE provider = 'META_WA' AND event_id LIKE $1 ORDER BY 1`, [`${mid}:%`])).rows.map((x) => x.e)).toEqual([`${mid}:delivered`, `${mid}:failed`]);
    expect(alerts()).toEqual([]);
    const seen = await byKey(`WA1:${(await placedOrder(h)).order}`);
    await go(seen.id);
    await hook(hookBody(status((await byId(seen.id)).meta_message_id!, 'read'))); // Meta may skip `delivered`
    expect((await byId(seen.id)).status).toBe('DELIVERED');
    for (const x of [JSON.stringify({ object: 'x' }), '[]', '{"entry":[{"changes":[{"value":{"messages":[{"id":"hi"}]}}]}]}']) expect((await hook(x)).statusCode).toBe(200);
    // Meta may put up to 1000 updates in one call: over the 64 KB JSON limit
    const big = hookBody(...Array.from({ length: 1000 }, (_, i) => status(`wamid.sent.${i}`, 'sent')));
    expect(big.length).toBeGreaterThan(64 * 1024);
    expect((await hook(big)).statusCode).toBe(200);
  });

  it('failed on a PIN message alerts the Counter once; a status that beats our own bookkeeping is not lost', async () => {
    const { wa3, order } = await dispatched();
    let release = () => {};
    const mid = `wamid.early.${randomUUID()}`;
    wa.gate = new Promise((r) => { release = r; });
    wa.script = [{ kind: 'ok', value: { messageId: mid } }];
    const sending = go(wa3.id);
    await new Promise((r) => setTimeout(r, 100));
    const raw = hookBody(status(mid, 'failed', { code: 131049 }));
    const early = hook(raw);
    await new Promise((r) => setTimeout(r, 150));
    release();
    expect(await sending).toBe('SENT_ACCEPTED');
    expect((await early).statusCode).toBe(200);
    expect(await byId(wa3.id)).toMatchObject({ status: 'FAILED_TERMINAL', error_code: '131049' });
    await hook(raw);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ kind: 'OTP_DELIVERY_FAILED', order_id: order });
    expect(h.t.logs.join('\n')).not.toContain('secret +91');
  });
});

describe('131042 billing breaker (C2:L515, BD-43 i)', () => {
  const ids = async (n: number): Promise<string[]> => { const out: string[] = []; for (let i = 0; i < n; i++) out.push((await byKey(`WA1:${(await placedOrder(h)).order}`)).id); return out; };

  it('one failure does nothing, the second within 5 min blocks once, and the next delivered message clears it', async () => {
    const [a, b, c, d] = await ids(4) as [string, string, string, string];
    await go(d);
    wa.script = [refused(400, 131042)];
    await go(a);
    await h.q(`UPDATE notification_outbox SET updated_at = now() - interval '301 seconds' WHERE id = $1`, [a]);
    await go(b);
    const bMid = (await byId(b)).meta_message_id!;
    await hook(hookBody(status(bMid, 'failed', { code: 131042 }))); // the first in the window
    expect([billing(), await blockedInDb()]).toEqual([[], false]);
    wa.script = [refused(400, 131042)];
    await go(c); // a refusal at send time counts too
    expect([billing(), await blockedInDb()]).toEqual([[true], true]);
    const [e] = await ids(1) as [string];
    wa.script = [refused(400, 131042)];
    await go(e);
    expect(billing()).toEqual([true]); // already blocked: no second banner
    const ok = hookBody(status((await byId(d)).meta_message_id!, 'delivered'));
    await hook(ok);
    await hook(ok);
    expect([billing(), await blockedInDb()]).toEqual([[true, false], false]);
  });

  it('two failures at the same moment block exactly once', async () => {
    for (let round = 0; round < 6; round++) {
      published = [];
      await h.q(`DELETE FROM store_settings WHERE key = 'WA_BILLING_BLOCKED'`);
      if (round > 0) await h.q(`INSERT INTO store_settings (key, value_json) VALUES ('WA_BILLING_BLOCKED', 'false')`); // the usual case: the row exists
      await h.q(`UPDATE notification_outbox SET updated_at = now() - interval '1 hour'`);
      const two = await ids(2);
      wa.script = [refused(400, 131042), refused(400, 131042)];
      expect(await Promise.all(two.map(go))).toEqual(['FAILED_TERMINAL', 'FAILED_TERMINAL']);
      expect([billing(), await blockedInDb()]).toEqual([[true], true]);
    }
  });
});

describe('dev routes A-24, A-25 (DX:L237-L239, BD-08.10)', () => {
  it('list the mock messages newest first and arm one 131042; production has neither', async () => {
    const { wa3 } = await dispatched();
    const arm = () => h.t.app.inject({ method: 'POST', url: '/api/dev/mock-wa/simulate-131042', headers: { ...jsonHeaders, 'x-real-ip': nextIp() }, payload: {} });
    const armed = await arm();
    expect([armed.statusCode, armed.json()]).toEqual([200, { armed: true }]);
    expect(await go(wa3.id)).toBe('FAILED_TERMINAL');
    expect((await byId(wa3.id)).error_code).toBe('131042');
    for (const t of ['a', 'b']) await wa.send({ to: newPhone(), template: 'order_placed_cod', params: [t, '1'] });
    const r = await h.get('/api/dev/mock-wa');
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect((r.json() as { messages: Array<{ params: string[] }> }).messages.slice(0, 2).map((m) => m.params[0])).toEqual(['b', 'a']);
    expect(Object.keys((r.json() as { messages: object[] }).messages[0]!).sort()).toEqual(['at', 'message_id', 'params', 'template', 'to']);
    const prod = await h.makeApp({}, { ...h.config, NODE_ENV: 'production' });
    try {
      expect((await h.get('/api/dev/mock-wa', undefined, prod)).statusCode).toBe(404);
      expect((await h.post('/api/dev/mock-wa/simulate-131042', {}, {}, prod)).statusCode).toBe(404);
    } finally { await prod.app.close(); }
  });
});
