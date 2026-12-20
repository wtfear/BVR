// Group A public routes #1–#6 over HTTP on live PG16 (Slice 2.6a; API §4.1 L133–L140, BD-67): store availability,
// menu, zones, checkout session, cart and details. Prices and zones always come from the database, never the body;
// the zone check validates the row through RadiusZoneGeojsonSchema and reads radius_m from it (BD-51 b, BD-67);
// an anonymous /details never reveals whether a phone is COD-eligible (AT-07, RT-07, C2:L577).
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { computePricing } from '@bvr/fsm';
import { CheckoutSummarySchema, DetailsResponseSchema, MenuResponseSchema, ZonesResponseSchema } from '@bvr/contracts';
import { AuthHarness, code, sha256, MIN, type Res } from './support/authHarness.js';
import { jsonHeaders } from './support/app.js';
import { placedOrder, prepaidAttempt, runCmd } from './support/checkoutFlow.js';

const h = new AuthHarness();
let zoneId = '';
let biryani: { single: string; full: string; family: string };
let naan: string;
let ipSeq = 0;
const ip = () => `198.51.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;

/** 13:00 IST on Friday 2026-12-11: inside the seeded lunch shift (11:30–15:30, DX:L222). */
const LUNCH = Date.UTC(2026, 11, 11, 7, 30);
/** 16:30 IST: between shifts. */
const AFTERNOON = Date.UTC(2026, 11, 11, 11, 0);

// Shivaji Statue (seed zone centre) and points ~1 km and ~30 km away.
const CENTRE = { lat: 17.0575, lng: 79.2684 };
const NEAR = { lat: 17.0665, lng: 79.2684 }; // ≈ 1.0 km north
const FAR = { lat: 17.3275, lng: 79.2684 }; // ≈ 30 km north

function req(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown, o: { ip?: string; cookies?: Record<string, string> } = {}): Promise<Res> {
  return h.t.app.inject({
    method, url, headers: { ...(payload === undefined ? {} : jsonHeaders), 'x-real-ip': o.ip ?? ip() },
    ...(payload === undefined ? {} : { payload: payload as object }), ...(o.cookies ? { cookies: o.cookies } : {}),
  });
}
const row = async (sid: string) => (await h.q<{ status: string; zone_id: string | null; menu_version: number; customer_phone_e164: string | null; special_instructions: string | null; cart_snapshot_json: unknown }>(
  'SELECT status, zone_id, menu_version, customer_phone_e164, special_instructions, cart_snapshot_json FROM checkout_sessions WHERE id = $1', [sid])).rows[0]!;
const menuVersion = async () => Number((await h.q<{ v: string }>('SELECT sum(menu_version)::text AS v FROM menu_items')).rows[0]!.v);

const newSession = async (): Promise<string> => {
  const r = await req('POST', '/api/checkout/sessions', {});
  expect(r.statusCode).toBe(201);
  return (r.json() as { session_id: string }).session_id;
};
const cart = (sid: string, items: Array<{ variant_id: string; qty: number }>, extra: Record<string, unknown> = {}) =>
  req('PATCH', `/api/checkout/sessions/${sid}/cart`, { items, ...extra });
const address = (geo: { lat: number; lng: number } | null = NEAR, over: Record<string, unknown> = {}) => ({
  label: 'Home', house_no: 'H.No 4-2-118', colony_or_street: 'Prakasham Bazar, Ramagiri', landmark: 'Opposite SBI Main Branch', area_tag: 'Ramagiri',
  ...(geo ?? {}), ...over,
});
let phoneSeq = 0;
const newPhone = () => `9${String(810_000_000 + ++phoneSeq * 7919).padStart(9, '0')}`;
const details = (sid: string, over: Record<string, unknown> = {}, o: { ip?: string; cookies?: Record<string, string> } = {}) =>
  req('POST', `/api/checkout/sessions/${sid}/details`, {
    customer_name: 'Ravi Kumar', phone: newPhone(), address: address(), dpdp_consent: true, dpdp_consent_version: 'v1.0', ...over,
  }, o);
/** A session in CART with one Full biryani (₹340, above the ₹149 MOV). */
const inCart = async (): Promise<string> => {
  const sid = await newSession();
  expect((await cart(sid, [{ variant_id: biryani.full, qty: 1 }])).statusCode).toBe(200);
  return sid;
};
const override = async (mode: 'FORCE_OPEN' | 'FORCE_CLOSED', minutes = 60) => {
  const admin = (await h.q<{ id: string }>("SELECT id FROM staff_users WHERE role = 'ADMIN' LIMIT 1")).rows[0]!.id;
  await h.q(`INSERT INTO store_manual_overrides (id, mode, reason, created_by, created_at, expires_at) VALUES ($1, $2, 'test', $3, $4, $5)`,
    [randomUUID(), mode, admin, new Date(h.clock), new Date(h.clock + minutes * MIN)]); // business clock, like the fixture CHECK
};
const clearOverrides = () => h.q('UPDATE store_manual_overrides SET cleared_at = now() WHERE cleared_at IS NULL');
const seedPricing = (lines: Array<{ unitPricePaise: number; qty: number }>, zone = { deliveryFeePaise: 2500, minOrderValuePaise: 14900, freeDeliveryAbovePaise: 39900 as number | null }, gstMode: 'INCLUSIVE' | 'EXCLUSIVE' = 'INCLUSIVE') => {
  const r = computePricing({ lines: lines.map((l) => ({ ...l, packagingFeePaise: 0 })), zone, limits: { maxOrderValuePaise: 500_000, maxCodOrderValuePaise: 150_000 }, tax: { gstMode, gstRateBps: 500 } });
  if (!r.ok) throw new Error(r.code);
  return r.breakdown;
};
const custSession = async (phone: string, delivered: number, o: { expired?: boolean; revoked?: boolean; blocked?: boolean } = {}): Promise<string> => {
  const cid = randomUUID();
  await h.q(`INSERT INTO customers (id, phone_e164, name, delivered_orders_count, is_blocked) VALUES ($1, $2, 'Returning', $3, $4)
             ON CONFLICT (phone_e164) DO UPDATE SET delivered_orders_count = EXCLUDED.delivered_orders_count, is_blocked = EXCLUDED.is_blocked`, [cid, phone, delivered, o.blocked ?? false]);
  const id = (await h.q<{ id: string }>('SELECT id FROM customers WHERE phone_e164 = $1', [phone])).rows[0]!.id;
  const token = randomBytes(32).toString('base64url');
  await h.q(`INSERT INTO customer_sessions (id, customer_id, phone_e164, token_hash, expires_at, revoked_at) VALUES ($1, $2, $3, $4, now() + $5::interval, $6)`,
    [randomUUID(), id, phone, sha256(token), o.expired ? '-1 minute' : '90 days', o.revoked ? new Date() : null]);
  return token;
};

beforeAll(async () => {
  await h.setup();
  h.clock = LUNCH;
  zoneId = (await h.q<{ id: string }>('SELECT id FROM delivery_zones LIMIT 1')).rows[0]!.id;
  const v = (await h.q<{ id: string; label: string; name: string }>(
    'SELECT v.id, v.label, i.name FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id')).rows;
  const find = (name: string, label: string) => v.find((x) => x.name === name && x.label === label)!.id;
  biryani = { single: find('Chicken Dum Biryani', 'Single'), full: find('Chicken Dum Biryani', 'Full'), family: find('Chicken Dum Biryani', 'Family Pack') };
  naan = find('Butter Naan', 'Standard');
}, 120_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => { h.clock = LUNCH; await clearOverrides(); await h.restart(); });

describe('#1 GET /api/store/availability (API:L135, C1 SM8 L461–529)', () => {
  it('OPEN inside the seeded lunch shift, with checkout allowed', async () => {
    const r = await req('GET', '/api/store/availability');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ state: 'OPEN', checkout_allowed: true });
  });
  it('between shifts: CLOSED_SCHEDULED with the next opening in IST', async () => {
    h.clock = AFTERNOON;
    const b = (await req('GET', '/api/store/availability')).json() as Record<string, unknown>;
    expect(b).toMatchObject({ state: 'CLOSED_SCHEDULED', checkout_allowed: false, next_open_ist: '2026-12-11T18:30:00+05:30' });
  });
  it('an active manual override wins and is named with its expiry; an expired one is ignored (RT-11)', async () => {
    await override('FORCE_CLOSED', 30);
    const b = (await req('GET', '/api/store/availability')).json() as Record<string, unknown>;
    expect(b).toMatchObject({ state: 'FORCE_CLOSED', checkout_allowed: false, active_override: { mode: 'FORCE_CLOSED', expires_at: new Date(h.clock + 30 * MIN).toISOString() } });
    h.clock += 31 * MIN;
    expect((await req('GET', '/api/store/availability')).json()).toEqual({ state: 'OPEN', checkout_allowed: true });
  });
});

describe('#2 GET /api/menu (API:L136, PRD §3.1–§3.2)', () => {
  it('lists the seeded menu in the MenuResponse shape, with menu_version = SUM(menu_items.menu_version) (BD-67)', async () => {
    const r = await req('GET', '/api/menu');
    expect(r.statusCode).toBe(200);
    const m = MenuResponseSchema.parse(r.json());
    expect(m.menu_version).toBe(await menuVersion());
    expect(m.eta_base_min).toBe(15 + 0 + 20); // default prep + no active KOTs + seed zone travel (PRD §3.4)
    const item = m.categories.flatMap((c) => c.items).find((i) => i.name === 'Chicken Dum Biryani')!;
    expect(item.variants.map((v) => [v.label, v.price_paise, v.is_default])).toEqual([['Single', 22000, expect.any(Boolean)], ['Full', 34000, expect.any(Boolean)], ['Family Pack', 62000, expect.any(Boolean)]]);
    expect(item.variants.filter((v) => v.is_default)).toHaveLength(1);
  });
  it('hides a row unavailable or archived at any of the three levels (PRD:L130–L132)', async () => {
    await h.q('UPDATE menu_item_variants SET is_available = false WHERE id = $1', [biryani.family]);
    await h.q('UPDATE menu_items SET archived_at = now() WHERE id = (SELECT menu_item_id FROM menu_item_variants WHERE id = $1)', [naan]);
    try {
      const m = MenuResponseSchema.parse((await req('GET', '/api/menu')).json());
      const variants = m.categories.flatMap((c) => c.items.flatMap((i) => i.variants.map((v) => v.id)));
      expect(variants).not.toContain(biryani.family);
      expect(variants).not.toContain(naan);
      expect(variants).toContain(biryani.full);
      const cat = (await h.q<{ id: string }>('SELECT category_id AS id FROM menu_items WHERE id = (SELECT menu_item_id FROM menu_item_variants WHERE id = $1)', [biryani.full])).rows[0]!.id;
      await h.q('UPDATE menu_categories SET is_available = false WHERE id = $1', [cat]);
      const m2 = MenuResponseSchema.parse((await req('GET', '/api/menu')).json());
      expect(m2.categories.map((c) => c.id)).not.toContain(cat);
      await h.q('UPDATE menu_categories SET is_available = true WHERE id = $1', [cat]);
    } finally {
      await h.q('UPDATE menu_item_variants SET is_available = true WHERE id = $1', [biryani.family]);
      await h.q('UPDATE menu_items SET archived_at = NULL WHERE id = (SELECT menu_item_id FROM menu_item_variants WHERE id = $1)', [naan]);
    }
  });
});

describe('#3 GET /api/zones (API:L137)', () => {
  it('lists active zones with their fees and never the geometry or the manual-verify flag', async () => {
    const r = await req('GET', '/api/zones');
    expect(r.statusCode).toBe(200);
    const z = ZonesResponseSchema.parse(r.json());
    expect(z.zones).toEqual([{ id: zoneId, name: 'Nalgonda Town Core', zone_type: 'RADIUS', delivery_fee_paise: 2500, min_order_value_paise: 14900, free_delivery_above_paise: 39900, est_delivery_min: 20 }]);
    await h.q('UPDATE delivery_zones SET is_active = false WHERE id = $1', [zoneId]);
    try { expect(ZonesResponseSchema.parse((await req('GET', '/api/zones')).json()).zones).toEqual([]); }
    finally { await h.q('UPDATE delivery_zones SET is_active = true WHERE id = $1', [zoneId]); }
  });
});

describe('#4 POST /api/checkout/sessions (API:L138, C1:L170)', () => {
  it('creates a MENU session on the current menu version, 30 minutes to live', async () => {
    const r = await req('POST', '/api/checkout/sessions', {});
    expect(r.statusCode).toBe(201);
    const b = r.json() as { session_id: string; status: string; menu_version: number; expires_at: string };
    expect(b).toMatchObject({ status: 'MENU', menu_version: await menuVersion() });
    const left = Date.parse(b.expires_at) - Date.now();
    expect(left).toBeGreaterThan(29 * MIN);
    expect(left).toBeLessThanOrEqual(30 * MIN + 5_000);
    expect(await row(b.session_id)).toMatchObject({ status: 'MENU' });
  });
  it('rejects a non-empty body (strict) and is limited to 30/m/IP', async () => {
    expect(code(await req('POST', '/api/checkout/sessions', { menu_version: 1 }))).toBe('VALIDATION_ERROR');
    const one = ip();
    for (let i = 0; i < 30; i++) expect((await req('POST', '/api/checkout/sessions', {}, { ip: one })).statusCode).toBe(201);
    expect((await req('POST', '/api/checkout/sessions', {}, { ip: one })).statusCode).toBe(429);
  });
});

describe('#5 PATCH /api/checkout/sessions/:sid/cart (API:L139, C1:L171)', () => {
  it('prices the cart from the database (never the body) and moves MENU → CART', async () => {
    const sid = await newSession();
    const r = await cart(sid, [{ variant_id: biryani.full, qty: 1 }, { variant_id: naan, qty: 2 }], { special_instructions: 'less  spicy\tplease' });
    expect(r.statusCode).toBe(200);
    const s = CheckoutSummarySchema.parse(r.json());
    expect(s).toMatchObject({ session_id: sid, status: 'CART', special_instructions: 'less spicy please', zone_id: null, eta_label: `${s.eta_min}–${s.eta_min + 10} mins` });
    expect(s.lines.map((l) => [l.variant_id, l.name, l.variant_label, l.qty, l.unit_price_paise, l.line_total_paise])).toEqual([
      [biryani.full, 'Chicken Dum Biryani', 'Full', 1, 34000, 34000], [naan, 'Butter Naan', 'Standard', 2, 4500, 9000]]);
    expect(s.pricing).toEqual(seedPricing([{ unitPricePaise: 34000, qty: 1 }, { unitPricePaise: 4500, qty: 2 }]));
    const db = await row(sid);
    expect(db).toMatchObject({ status: 'CART', special_instructions: 'less spicy please', menu_version: await menuVersion() });
    expect(db.cart_snapshot_json).toEqual(s.lines.map((l) => expect.objectContaining({ variant_id: l.variant_id, qty: l.qty, unit_price_paise: l.unit_price_paise })));
  });
  // BD-143 (owner 2026-12-19): "extra masala" belongs to one dish, so the cart keeps a short note per dish
  it('keeps a cleaned note for each dish in the session and its answer; a dish without one has none', async () => {
    const sid = await newSession();
    const r = await cart(sid, [{ variant_id: biryani.full, qty: 1, note: '  extra\tmasala ' }, { variant_id: naan, qty: 2, note: '   ' }]);
    expect(r.statusCode).toBe(200);
    const s = CheckoutSummarySchema.parse(r.json());
    expect(s.lines.map((l) => l.note ?? null)).toEqual(['extra masala', null]);
    const snap = (await row(sid)).cart_snapshot_json as Array<Record<string, unknown>>;
    expect(snap.map((l) => l['note'] ?? null)).toEqual(['extra masala', null]);
    for (const note of ['x'.repeat(61), 42]) expect((await cart(sid, [{ variant_id: naan, qty: 1, note } as never])).statusCode, String(note)).toBe(400);
  });
  it('re-stamps the session with the menu version the cart was priced against (C1:L187)', async () => {
    const sid = await newSession();
    await h.q('UPDATE menu_items SET menu_version = menu_version + 1 WHERE id = (SELECT menu_item_id FROM menu_item_variants WHERE id = $1)', [naan]);
    const r = await cart(sid, [{ variant_id: biryani.full, qty: 1 }]);
    expect(CheckoutSummarySchema.parse(r.json()).menu_version).toBe(await menuVersion());
    expect((await row(sid)).menu_version).toBe(await menuVersion());
  });
  it('a price field in the body is refused (strict schema)', async () => {
    const sid = await newSession();
    expect(code(await req('PATCH', `/api/checkout/sessions/${sid}/cart`, { items: [{ variant_id: biryani.full, qty: 1, unit_price_paise: 1 }] }))).toBe('VALIDATION_ERROR');
  });
  it('re-patching from CART, DETAILS or PAYMENT_METHOD walks EDIT_BACK and lands in CART with the new cart (C1:L184)', async () => {
    const sid = await inCart();
    expect((await cart(sid, [{ variant_id: biryani.family, qty: 1 }])).statusCode).toBe(200);
    expect((await row(sid)).status).toBe('CART');
    expect((await details(sid)).statusCode).toBe(200);
    expect((await row(sid)).status).toBe('PAYMENT_METHOD');
    const r = await cart(sid, [{ variant_id: biryani.single, qty: 2 }]);
    expect(r.statusCode).toBe(200);
    expect(CheckoutSummarySchema.parse(r.json()).zone_id).toBe(zoneId); // priced with the zone already chosen
    expect(await row(sid)).toMatchObject({ status: 'CART' });
    const events = (await h.q<{ to_status: string }>('SELECT to_status FROM order_state_events WHERE aggregate_id = $1 ORDER BY event_seq', [sid])).rows.map((e) => e.to_status);
    expect(events.slice(-4)).toEqual(['DETAILS', 'CART', 'MENU', 'CART']);
  });
  it('below the minimum order value: 422 BELOW_MINIMUM_ORDER_VALUE and nothing changes (PRD §2)', async () => {
    const sid = await newSession();
    expect(code(await cart(sid, [{ variant_id: naan, qty: 1 }]))).toBe('BELOW_MINIMUM_ORDER_VALUE');
    expect(await row(sid)).toMatchObject({ status: 'MENU', cart_snapshot_json: [] });
  });
  it('the cart uses the delivery area the Admin edits, not the shop default, and says the real amounts (PRD:L78, BD-133)', async () => {
    const detailsOf = (r: { json: () => unknown }) => (r.json() as { error: { details?: unknown } }).error.details;
    const sid = await newSession();
    const naanPaise = (await h.q<{ p: number }>('SELECT price_paise AS p FROM menu_item_variants WHERE id = $1', [naan])).rows[0]!.p;
    const area2 = randomUUID();
    const setMin = (id: string, paise: number) => h.q('UPDATE delivery_zones SET min_order_value_paise = $2 WHERE id = $1', [id, paise]);
    try {
      await setMin(zoneId, naanPaise); // exactly the minimum passes although the shop default is 14900
      expect((await cart(sid, [{ variant_id: naan, qty: 1 }])).statusCode).toBe(200);
      await setMin(zoneId, 20_000); // above the shop default: refused already in the cart
      expect(detailsOf(await cart(sid, [{ variant_id: naan, qty: 1 }]))).toEqual({ minimum_paise: 20_000, shortfall_paise: 20_000 - naanPaise });
      // two areas, address not known yet: an order the cheaper area would take is never refused in the cart
      await h.q(`INSERT INTO delivery_zones (id, name, zone_type, geojson, delivery_fee_paise, min_order_value_paise, est_delivery_min, is_active)
                 SELECT $2, 'ZZ far area', zone_type, geojson, 9900, $3, est_delivery_min, true FROM delivery_zones WHERE id = $1`, [zoneId, area2, naanPaise]);
      const r = await cart(sid, [{ variant_id: naan, qty: 1 }]);
      expect(r.statusCode).toBe(200);
      expect(CheckoutSummarySchema.parse(r.json()).pricing.delivery_fee_paise).toBe(2500); // the same area #3 lists first
    } finally {
      await h.q('DELETE FROM delivery_zones WHERE id = $1', [area2]);
      await setMin(zoneId, 14_900);
    }
  });
  it('above the maximum online order value: 422 ORDER_VALUE_EXCEEDS_MAX', async () => {
    const sid = await newSession();
    const r = await cart(sid, [{ variant_id: biryani.family, qty: 9 }]);
    expect(code(r)).toBe('ORDER_VALUE_EXCEEDS_MAX');
    expect((r.json() as { error: { details?: unknown } }).error.details).toEqual({ maximum_paise: 500_000 });
  });
  it('an unavailable variant answers 409 ITEM_OUT_OF_STOCK naming it; an unknown one is a VALIDATION_ERROR (PRD §3.3)', async () => {
    const sid = await newSession();
    await h.q('UPDATE menu_item_variants SET is_available = false WHERE id = $1', [biryani.family]);
    try {
      const r = await cart(sid, [{ variant_id: biryani.full, qty: 1 }, { variant_id: biryani.family, qty: 1 }]);
      expect(r.statusCode).toBe(409);
      expect(r.json()).toMatchObject({ error: { code: 'ITEM_OUT_OF_STOCK', details: { unavailable_variant_ids: [biryani.family] } } });
    } finally { await h.q('UPDATE menu_item_variants SET is_available = true WHERE id = $1', [biryani.family]); }
    expect(code(await cart(sid, [{ variant_id: randomUUID(), qty: 1 }]))).toBe('VALIDATION_ERROR');
    expect(code(await cart(sid, [{ variant_id: biryani.full, qty: 1 }, { variant_id: biryani.full, qty: 1 }]))).toBe('VALIDATION_ERROR');
    expect(code(await cart(sid, [{ variant_id: biryani.full, qty: 0 }]))).toBe('VALIDATION_ERROR');
  });
  it('an expired or abandoned session is 410 SESSION_EXPIRED; an unknown one 404; a bad id 400', async () => {
    const sid = await newSession();
    await h.q("UPDATE checkout_sessions SET expires_at = now() - interval '1 second' WHERE id = $1", [sid]);
    expect(code(await cart(sid, [{ variant_id: biryani.full, qty: 1 }]))).toBe('SESSION_EXPIRED');
    expect((await row(sid)).status).toBe('MENU');
    const sid2 = await newSession();
    await h.q("UPDATE checkout_sessions SET status = 'ABANDONED' WHERE id = $1", [sid2]);
    expect(code(await cart(sid2, [{ variant_id: biryani.full, qty: 1 }]))).toBe('SESSION_EXPIRED');
    expect(code(await cart(randomUUID(), [{ variant_id: biryani.full, qty: 1 }]))).toBe('NOT_FOUND');
    expect(code(await cart('not-a-uuid', [{ variant_id: biryani.full, qty: 1 }]))).toBe('VALIDATION_ERROR');
  });
  it('a session awaiting payment refuses cart edits (409 INVALID_STATE_TRANSITION)', async () => {
    const sid = await inCart();
    await h.q("UPDATE checkout_sessions SET status = 'AWAITING_PAYMENT' WHERE id = $1", [sid]);
    expect(code(await cart(sid, [{ variant_id: biryani.full, qty: 1 }]))).toBe('INVALID_STATE_TRANSITION');
  });
});

describe('#6 POST /api/checkout/sessions/:sid/details (API:L140, C1:L172–L175)', () => {
  it('inside the zone: PAYMENT_METHOD with the zone, area tag and zone pricing; the customer row records consent', async () => {
    const sid = await inCart();
    const phone = newPhone();
    const r = await details(sid, { phone: `0${phone}` });
    expect(r.statusCode).toBe(200);
    const b = DetailsResponseSchema.parse(r.json());
    expect(b).toEqual({ status: 'PAYMENT_METHOD', zone_id: zoneId, area_tag: 'Ramagiri', pricing: seedPricing([{ unitPricePaise: 34000, qty: 1 }]), cod_unlocked_via_cookie: false });
    expect(await row(sid)).toMatchObject({ status: 'PAYMENT_METHOD', zone_id: zoneId, customer_phone_e164: `+91${phone}` });
    const c = (await h.q<{ name: string; dpdp_consent_version: string; consented: boolean }>(
      'SELECT name, dpdp_consent_version, dpdp_consent_at IS NOT NULL AS consented FROM customers WHERE phone_e164 = $1', [`+91${phone}`])).rows[0];
    expect(c).toEqual({ name: 'Ravi Kumar', dpdp_consent_version: 'v1.0', consented: true });
    const addr = (await h.q<{ a: Record<string, unknown> }>('SELECT delivery_addr_json AS a FROM checkout_sessions WHERE id = $1', [sid])).rows[0]!.a;
    expect(addr).toMatchObject({ label: 'Home', area_tag: 'Ramagiri', zone_id: zoneId, lat: NEAR.lat, lng: NEAR.lng, id: expect.any(String) });
  });
  it('an optional turnstile_token is verified when sent (BD-R20, RT-07): a bad one or an unreachable check is 403 and writes nothing', async () => {
    const asked: string[] = [];
    h.adapters = { turnstile: { verify: async (t: string) => { asked.push(t); if (t === 'down') throw new Error('siteverify unreachable'); return t === 'ok-token'; } } };
    await h.restart();
    try {
      for (const bad of ['bad-token', 'down']) {
        const sid = await inCart();
        const r = await details(sid, { turnstile_token: bad });
        expect([r.statusCode, r.json().error.code], bad).toEqual([403, 'TURNSTILE_FAILED']);
        expect(await row(sid)).toMatchObject({ status: 'CART', customer_phone_e164: null }); // fail closed, before any write
      }
      const ok = await details(await inCart(), { turnstile_token: 'ok-token' });
      expect(ok.statusCode).toBe(200);
      const none = await details(await inCart()); // optional: no token, no check
      expect(none.statusCode).toBe(200);
      expect(asked).toEqual(['bad-token', 'down', 'ok-token']);
      expect((await details(await inCart(), { turnstile_token: 'x'.repeat(2049) })).statusCode).toBe(400);
    } finally { h.adapters = {}; await h.restart(); }
  });
  it('outside the radius: 422 OUT_OF_DELIVERY_ZONE and the session is back in DETAILS (C1:L174)', async () => {
    const sid = await inCart();
    expect(code(await details(sid, { address: address(FAR) }))).toBe('OUT_OF_DELIVERY_ZONE');
    expect(await row(sid)).toMatchObject({ status: 'DETAILS', zone_id: null });
    // the customer fixes the pin and resubmits from DETAILS
    expect((await details(sid, { address: address(CENTRE) })).statusCode).toBe(200);
  });
  it('radius_m is read from the zone row, never a constant (BD-51 b)', async () => {
    const geo = (r: number) => JSON.stringify({ type: 'Feature', geometry: { type: 'Point', coordinates: [79.2684, 17.0575] }, properties: { radius_m: r } });
    try {
      await h.q('UPDATE delivery_zones SET geojson = $2::jsonb WHERE id = $1', [zoneId, geo(500)]);
      expect(code(await details(await inCart(), { address: address(NEAR) }))).toBe('OUT_OF_DELIVERY_ZONE');
      await h.q('UPDATE delivery_zones SET geojson = $2::jsonb WHERE id = $1', [zoneId, geo(25_000)]);
      expect(code(await details(await inCart(), { address: address(FAR) }))).toBe('OUT_OF_DELIVERY_ZONE');
      await h.q('UPDATE delivery_zones SET geojson = $2::jsonb WHERE id = $1', [zoneId, geo(25_000)]);
      expect((await details(await inCart(), { address: address({ lat: 17.25, lng: 79.2684 }) })).statusCode).toBe(200); // ≈ 21 km
    } finally { await h.q('UPDATE delivery_zones SET geojson = $2::jsonb WHERE id = $1', [zoneId, geo(5000)]); }
  });
  it('a zone row whose geojson fails RadiusZoneGeojsonSchema never matches (swapped [lat, lng])', async () => {
    const bad = JSON.stringify({ type: 'Feature', geometry: { type: 'Point', coordinates: [17.0575, 79.2684] }, properties: { radius_m: 5000 } });
    const good = JSON.stringify({ type: 'Feature', geometry: { type: 'Point', coordinates: [79.2684, 17.0575] }, properties: { radius_m: 5000 } });
    try {
      await h.q('UPDATE delivery_zones SET geojson = $2::jsonb WHERE id = $1', [zoneId, bad]);
      expect(code(await details(await inCart(), { address: address(CENTRE) }))).toBe('OUT_OF_DELIVERY_ZONE');
    } finally { await h.q('UPDATE delivery_zones SET geojson = $2::jsonb WHERE id = $1', [zoneId, good]); }
  });
  it('no GPS: refused unless the zone allows manual verification (owner decision, BD-67)', async () => {
    expect(code(await details(await inCart(), { address: address(null) }))).toBe('OUT_OF_DELIVERY_ZONE');
    await h.q('UPDATE delivery_zones SET allow_manual_verify = true WHERE id = $1', [zoneId]);
    try {
      const r = await details(await inCart(), { address: address(null) });
      expect(r.statusCode).toBe(200);
      expect(DetailsResponseSchema.parse(r.json()).zone_id).toBe(zoneId);
      // manual verification never rescues a pin that is known to be outside
      expect(code(await details(await inCart(), { address: address(FAR) }))).toBe('OUT_OF_DELIVERY_ZONE');
    } finally { await h.q('UPDATE delivery_zones SET allow_manual_verify = false WHERE id = $1', [zoneId]); }
  });
  // BD-138 f (owner, 19 Dec 2026): a map pin makes the address words optional; the area shows as "Map pin" when none was typed.
  // Stryker 2026-12-20 (BD-146): the shortest name the rules allow (one letter, contracts checkout.ts:L98) is accepted
  it('a one-letter name is accepted', async () => {
    const sid = await inCart();
    expect((await details(sid, { customer_name: 'A' })).statusCode).toBe(200);
    expect((await row(sid)).status).toBe('PAYMENT_METHOD');
  });
  it('a map pin with no words reaches PAYMENT_METHOD as "Map pin"; blank words without a pin are refused', async () => {
    const blank = { house_no: '  ', colony_or_street: '', landmark: '', area_tag: '' };
    const sid = await inCart();
    const r = await details(sid, { address: address(NEAR, blank) });
    expect(r.statusCode).toBe(200);
    expect((r.json() as { area_tag: string }).area_tag).toBe('Map pin');
    const addr = (await h.q<{ a: Record<string, unknown> }>('SELECT delivery_addr_json AS a FROM checkout_sessions WHERE id = $1', [sid])).rows[0]!.a;
    expect(addr).toMatchObject({ house_no: '', colony_or_street: '', landmark: '', area_tag: 'Map pin', lat: NEAR.lat, lng: NEAR.lng });
    const noPin = await inCart();
    expect(code(await details(noPin, { address: address(null, blank) }))).toBe('VALIDATION_ERROR');
    expect((await row(noPin)).status).toBe('CART');
    // words that sanitize to nothing are still refused without a pin
    expect(code(await details(await inCart(), { address: address(null, { landmark: '\t\t\t' }) }))).toBe('VALIDATION_ERROR');
  });
  // Stryker 2026-12-20 (BD-152): hidden control characters are refused by the request check itself (contracts input.ts
  // FORBIDDEN_CONTROL), so the route's own BLANK_AFTER_SANITIZING check is a backup no request reaches (equivalent mutants)
  it('a name or a landmark made only of hidden control characters is refused, and the session stays in CART', async () => {
    const a = await inCart();
    const r1 = await details(a, { customer_name: '\u0001\u0002\u0003' });
    expect(code(r1)).toBe('VALIDATION_ERROR');
    expect((await row(a)).status).toBe('CART');
    const b = await inCart();
    const r2 = await details(b, { address: address(null, { landmark: '\u0001\u0002\u0003' }) });
    expect(code(r2)).toBe('VALIDATION_ERROR');
    expect((await row(b)).status).toBe('CART');
  });
  // Stryker 2026-12-20 (BD-146): a broken GST setting stops pricing instead of guessing a mode (BD-140)
  it('a GST mode that is neither INCLUSIVE nor EXCLUSIVE prices nothing', async () => {
    const sid = await newSession();
    const before = (await h.q<{ v: unknown }>(`SELECT value_json AS v FROM store_settings WHERE key = 'tax_config'`)).rows[0]!.v;
    await h.q(`UPDATE store_settings SET value_json = jsonb_set(value_json, '{gst_mode}', '"BOGUS"') WHERE key = 'tax_config'`);
    try {
      expect((await cart(sid, [{ variant_id: biryani.full, qty: 1 }])).statusCode).toBe(500);
    } finally {
      await h.q(`UPDATE store_settings SET value_json = $1::jsonb WHERE key = 'tax_config'`, [JSON.stringify(before)]);
    }
    expect((await cart(sid, [{ variant_id: biryani.full, qty: 1 }])).statusCode).toBe(200);
  });
  it('lat without lng is a VALIDATION_ERROR', async () => {
    expect(code(await details(await inCart(), { address: { ...address(null), lat: 17.06 } }))).toBe('VALIDATION_ERROR');
  });
  it('store closed: 409 STORE_CLOSED and the session stays in CART (C1:L172)', async () => {
    const sid = await inCart();
    await override('FORCE_CLOSED');
    expect(code(await details(sid))).toBe('STORE_CLOSED');
    expect((await row(sid)).status).toBe('CART');
    h.clock = AFTERNOON;
    await clearOverrides();
    expect(code(await details(sid))).toBe('STORE_CLOSED');
    await override('FORCE_OPEN');
    expect((await details(sid)).statusCode).toBe(200);
  });
  it('stock is re-checked on CART → DETAILS: 409 ITEM_OUT_OF_STOCK naming the variant, session stays in CART (PRD §3.3)', async () => {
    const sid = await inCart();
    await h.q('UPDATE menu_items SET is_available = false WHERE id = (SELECT menu_item_id FROM menu_item_variants WHERE id = $1)', [biryani.full]);
    try {
      const r = await details(sid);
      expect(r.statusCode).toBe(409);
      expect(r.json()).toMatchObject({ error: { code: 'ITEM_OUT_OF_STOCK', details: { unavailable_variant_ids: [biryani.full] } } });
      expect((await row(sid)).status).toBe('CART');
    } finally { await h.q('UPDATE menu_items SET is_available = true WHERE id = (SELECT menu_item_id FROM menu_item_variants WHERE id = $1)', [biryani.full]); }
  });
  it('no consent: 422 DPDP_CONSENT_REQUIRED, nothing about the phone is stored (C1:L173)', async () => {
    const sid = await inCart();
    const phone = newPhone();
    expect(code(await details(sid, { phone, dpdp_consent: false }))).toBe('DPDP_CONSENT_REQUIRED');
    expect(await row(sid)).toMatchObject({ status: 'DETAILS', customer_phone_e164: null });
    expect((await h.q('SELECT 1 FROM customers WHERE phone_e164 = $1', [`+91${phone}`])).rows).toHaveLength(0);
  });
  it('a blocked customer is 403 CUSTOMER_BLOCKED (API:L140)', async () => {
    const phone = `+91${newPhone()}`;
    await custSession(phone, 3, { blocked: true });
    expect(code(await details(await inCart(), { phone }))).toBe('CUSTOMER_BLOCKED');
  });
  it('invalid phone 400 INVALID_PHONE_NUMBER; a session still in MENU 409 INVALID_STATE_TRANSITION; expired 410', async () => {
    expect(code(await details(await inCart(), { phone: '12345' }))).toBe('INVALID_PHONE_NUMBER');
    expect(code(await details(await newSession()))).toBe('INVALID_STATE_TRANSITION');
    const sid = await inCart();
    await h.q("UPDATE checkout_sessions SET expires_at = now() - interval '1 second' WHERE id = $1", [sid]);
    expect(code(await details(sid))).toBe('SESSION_EXPIRED');
  });
  it('a zone MOV above the cart: 422 BELOW_MINIMUM_ORDER_VALUE (PRD §2)', async () => {
    const sid = await inCart(); // the Admin raises the minimum while the customer types the address
    await h.q('UPDATE delivery_zones SET min_order_value_paise = 50000 WHERE id = $1', [zoneId]);
    try {
      const r = await details(sid);
      expect(code(r)).toBe('BELOW_MINIMUM_ORDER_VALUE');
      expect((r.json() as { error: { details?: unknown } }).error.details).toEqual({ minimum_paise: 50_000, shortfall_paise: 16_000 }); // ₹340 in the cart
    }
    finally { await h.q('UPDATE delivery_zones SET min_order_value_paise = 14900 WHERE id = $1', [zoneId]); }
  });
  // BD-140 (owner 2026-12-19, amends BD-68): the Admin may add GST on top of menu prices. Each checkout keeps the mode
  // it was priced with, so an Admin switch between pricing and payment never mislabels an order's tax.
  it('GST added on top when the Admin picks it, and every order keeps the GST mode it was priced with', async () => {
    const setMode = (m: string) => h.q(`UPDATE store_settings SET value_json = jsonb_set(value_json, '{gst_mode}', $1::jsonb) WHERE key = 'tax_config'`, [JSON.stringify(m)]);
    const order = async (id: string) => (await h.q<{ gst_mode: string; taxable_value_paise: number; cgst_paise: number; sgst_paise: number; round_off_paise: number; total_paise: number }>(
      'SELECT gst_mode, taxable_value_paise, cgst_paise, sgst_paise, round_off_paise, total_paise FROM orders WHERE id = $1', [id])).rows[0]!;
    await setMode('EXCLUSIVE');
    try {
      const b = DetailsResponseSchema.parse((await details(await inCart())).json());
      expect(b.pricing).toEqual(seedPricing([{ unitPricePaise: 34000, qty: 1 }], undefined, 'EXCLUSIVE'));
      // ₹340 + ₹25 delivery = ₹365 taxable; 5% GST ₹18.25; total rounds to ₹383
      expect(b.pricing).toMatchObject({ gst_mode: 'EXCLUSIVE', taxable_value_paise: 36500, cgst_paise: 912, sgst_paise: 913, round_off_paise: -25, total_paise: 38300 });

      const onTop = await placedOrder(h);
      expect(onTop.total).toBe(38300);
      expect(await order(onTop.order)).toEqual({ gst_mode: 'EXCLUSIVE', taxable_value_paise: 36500, cgst_paise: 912, sgst_paise: 913, round_off_paise: -25, total_paise: 38300 });

      await setMode('INCLUSIVE');
      const inside = await prepaidAttempt(h); // priced with GST inside
      await setMode('EXCLUSIVE'); // the Admin switches before the payment lands
      const cap = await runCmd(h, { machine: 'payment', id: inside.aid, event: 'PAYMENT_SUCCESS', actor: 'CASHFREE', facts: { store: 'OPEN', stockValid: true, gstMode: 'EXCLUSIVE' },
        data: { webhook: { amountPaise: inside.total, cfPaymentId: `cfp_${inside.aid.slice(-12)}`, utr: '512398765433', rail: 'UPI' } } });
      const id = cap.transitions.find((t) => t.machine === 'order' && t.from === null)!.id;
      expect(inside.total).toBe(36500);
      expect(await order(id)).toEqual({ gst_mode: 'INCLUSIVE', taxable_value_paise: 34762, cgst_paise: 869, sgst_paise: 869, round_off_paise: 0, total_paise: 36500 });
    } finally { await setMode('INCLUSIVE'); }
  });
  it('resubmitting from PAYMENT_METHOD replaces the details (EDIT_BACK, C1:L184)', async () => {
    const sid = await inCart();
    expect((await details(sid)).statusCode).toBe(200);
    const phone = newPhone();
    expect((await details(sid, { phone, address: address(CENTRE, { area_tag: 'Clock Tower' }) })).statusCode).toBe(200);
    expect(await row(sid)).toMatchObject({ status: 'PAYMENT_METHOD', customer_phone_e164: `+91${phone}` });
  });
  it('a session left in ADDRESS_CHECK (crash between steps) is finished and then re-run with the new body', async () => {
    const sid = await inCart();
    expect((await details(sid)).statusCode).toBe(200);
    await h.q("UPDATE checkout_sessions SET status = 'ADDRESS_CHECK' WHERE id = $1", [sid]);
    const r = await details(sid, { address: address(CENTRE, { area_tag: 'Clock Tower' }) });
    expect(r.statusCode).toBe(200);
    expect(DetailsResponseSchema.parse(r.json()).area_tag).toBe('Clock Tower');
  });

  describe('AT-07 / RT-07: no COD-eligibility oracle (C2:L577)', () => {
    it('50 random phones, some returning COD customers, get answers that differ in nothing but the phone', async () => {
      const bodies: string[] = [];
      for (let i = 0; i < 50; i++) {
        const phone = `+91${newPhone()}`;
        if (i % 3 === 0) await custSession(phone, 1 + (i % 5)); // returning, eligible
        const r = await details(await inCart(), { phone });
        expect(r.statusCode).toBe(200);
        const b = r.json() as Record<string, unknown>;
        expect(b).not.toHaveProperty('cod_eligible');
        expect(b['cod_unlocked_via_cookie']).toBe(false);
        expect(r.cookies).toEqual([]);
        bodies.push(JSON.stringify(b));
      }
      expect(new Set(bodies).size).toBe(1);
    });
    it('cod_unlocked_via_cookie is true only for a live ngr_cust_sess of the same, eligible phone', async () => {
      const phone = `+91${newPhone()}`;
      const tok = await custSession(phone, 2);
      const detailsWith = async (c: string, p: string) => DetailsResponseSchema.parse((await details(await inCart(), { phone: p }, { cookies: { ngr_cust_sess: c } })).json()).cod_unlocked_via_cookie;
      expect(await detailsWith(tok, phone)).toBe(true);
      expect(await detailsWith(tok, `+91${newPhone()}`)).toBe(false); // another phone
      expect(await detailsWith('forged-token', phone)).toBe(false);
      const other = `+91${newPhone()}`;
      expect(await detailsWith(await custSession(other, 0), other)).toBe(false); // proven phone, no delivered order
      const exp = `+91${newPhone()}`;
      expect(await detailsWith(await custSession(exp, 2, { expired: true }), exp)).toBe(false);
      const rev = `+91${newPhone()}`;
      expect(await detailsWith(await custSession(rev, 2, { revoked: true }), rev)).toBe(false);
    });
  });

  it('is limited to 30/m/IP', async () => {
    const one = ip();
    const sid = await inCart();
    let last: Res | undefined;
    for (let i = 0; i < 31; i++) last = await details(sid, { dpdp_consent: false }, { ip: one });
    expect(last!.statusCode).toBe(429);
  });
});
