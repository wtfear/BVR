// HTTP checkout helpers for the payment-side suites (Slice 2.7): #4 → #5 → #6 → #7 as a customer would call them.
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { AuthHarness, Res } from './authHarness.js';
import { jsonHeaders } from './app.js';

export const LUNCH = Date.UTC(2026, 11, 11, 7, 30); // 13:00 IST, seeded lunch shift
const NEAR = { lat: 17.0665, lng: 79.2684 };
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
    customer_name: 'Ravi', phone, dpdp_consent: true, dpdp_consent_version: 'v1.0',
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
