// HTTP checkout helpers for the payment-side suites (Slice 2.7): #4 → #5 → #6 → #7 as a customer would call them.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { executeCommand, issueStatusToken, type Command, type ExecResult } from '@bvr/fsm';
import type { AuthHarness, Res } from './authHarness.js';
import { jsonHeaders } from './app.js';

export const LUNCH = Date.UTC(2026, 11, 11, 7, 30); // 13:00 IST, seeded lunch shift
export const NEAR = { lat: 17.0665, lng: 79.2684 };
let phoneSeq = 0;
let ipSeq = 0;
export const newPhone = () => `+919${String(730_000_000 + ++phoneSeq * 7919).padStart(9, '0')}`;
export const nextIp = () => `198.51.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;

export function post(h: AuthHarness, method: 'POST' | 'PATCH', url: string, payload: unknown, o: { key?: boolean; cookies?: Record<string, string> } = {}): Promise<Res> {
  return h.t.app.inject({ method, url, payload: payload as object, ...(o.cookies ? { cookies: o.cookies } : {}),
    headers: { ...jsonHeaders, 'x-real-ip': nextIp(), ...(o.key ? { 'idempotency-key': randomUUID() } : {}) } });
}

export interface Prepaid { sid: string; aid: string; gid: string; total: number; orderSess: string }

/** A checkout session in AWAITING_PAYMENT with one PENDING attempt (the #7 happy path). */
export async function prepaidAttempt(h: AuthHarness, phone = newPhone()): Promise<Prepaid> {
  const sid = ((await post(h, 'POST', '/api/checkout/sessions', {})).json() as { session_id: string }).session_id;
  const c = await post(h, 'PATCH', `/api/checkout/sessions/${sid}/cart`, { items: [{ variant_id: await fullVariant(h), qty: 1 }] });
  expect(c.statusCode).toBe(200);
  const d = await post(h, 'POST', `/api/checkout/sessions/${sid}/details`, {
    customer_name: 'Lakshmi Devi', phone, dpdp_consent: true, dpdp_consent_version: 'v1.0',
    address: { label: 'Home', house_no: '4-2', colony_or_street: 'Prakasham Bazar', landmark: 'SBI Main Branch', area_tag: 'Ramagiri', ...NEAR },
  });
  expect(d.statusCode).toBe(200);
  const r = await post(h, 'POST', `/api/checkout/sessions/${sid}/prepaid`, { menu_version: (c.json() as { menu_version: number }).menu_version }, { key: true });
  expect(r.statusCode).toBe(201);
  const b = r.json() as { attempt_id: string; gateway_order_id: string; amount_paise: number };
  return { sid, aid: b.attempt_id, gid: b.gateway_order_id, total: b.amount_paise, orderSess: r.cookies.find((x) => x.name === 'ngr_order_sess')!.value };
}

let fullId = '';
async function fullVariant(h: AuthHarness): Promise<string> {
  if (!fullId) fullId = (await h.q<{ id: string }>(`SELECT v.id FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id WHERE i.name = 'Chicken Dum Biryani' AND v.label = 'Full'`)).rows[0]!.id;
  return fullId;
}

/** Runs one FSM command through the app's own ports and keys (fixtures for states no route reaches yet). */
export const runCmd = (h: AuthHarness, cmd: Command): Promise<ExecResult> => executeCommand(h.db, h.t.app.commandDeps.ports, h.t.app.commandDeps.exec, cmd);

export interface Placed extends Prepaid { order: string; token: string; phone: string }

/** A prepaid order in ORDER_PLACED (capture via the webhook command), with its plaintext status token. */
export async function placedOrder(h: AuthHarness, phone = newPhone()): Promise<Placed> {
  const p = await prepaidAttempt(h, phone);
  const cap = await runCmd(h, { machine: 'payment', id: p.aid, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', facts: { store: 'OPEN', stockValid: true, gstMode: 'INCLUSIVE' },
    data: { webhook: { amountPaise: p.total, cfPaymentId: `cfp_${p.aid.slice(-12)}`, utr: '512398765432', rail: 'UPI' } } });
  const order = cap.transitions.find((t) => t.machine === 'order' && t.from === null)!.id;
  return { ...p, order, phone, token: issueStatusToken(h.t.app.commandDeps.exec.keys, order).token };
}

/** COUNTER_ACCEPT then ASSIGN_RIDER_DISPATCH: returns the new assignment id. */
export async function dispatch(h: AuthHarness, order: string, riderPhone: string, counterPhone: string): Promise<string> {
  const id = async (ph: string) => (await h.q<{ id: string }>('SELECT id FROM staff_users WHERE phone_e164 = $1', [ph])).rows[0]!.id;
  const [rider, counter] = [await id(riderPhone), await id(counterPhone)];
  await h.q('UPDATE staff_users SET is_on_duty = true WHERE id = $1', [rider]);
  await runCmd(h, { machine: 'order', id: order, event: 'COUNTER_ACCEPT', actor: 'COUNTER', actorId: counter });
  const r = await runCmd(h, { machine: 'order', id: order, event: 'ASSIGN_RIDER_DISPATCH', actor: 'COUNTER', actorId: counter, data: { riderId: rider } });
  expect(r.status).toBe('DISPATCHED');
  return r.transitions.find((t) => t.machine === 'assignment' && t.from === null)!.id;
}

/** A live ngr_cust_sess for a phone that already has a customers row (the 2.6b minter's row shape). */
export async function custSess(h: AuthHarness, phone: string, o: { revoked?: boolean } = {}): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await h.q(`INSERT INTO customer_sessions (id, customer_id, phone_e164, token_hash, expires_at, revoked_at)
             SELECT $1, id, phone_e164, $2, now() + interval '90 days', ${o.revoked ? 'now()' : 'NULL'} FROM customers WHERE phone_e164 = $3`,
  [randomUUID(), createHash('sha256').update(token).digest('hex'), phone]);
  return token;
}
