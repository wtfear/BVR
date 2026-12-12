// Rate limits from the manifest cells (ROUTE_MANIFEST §A; RT-07 3-tier COD limit, C2:L577). Over the limit:
// 429 RATE_LIMITED + Retry-After (API:L124). The client IP is X-Real-IP only from a trusted (private/loopback)
// peer, i.e. Caddy (C2:L552-L559); from anyone else the header is ignored.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { testApp, stubStaffAuth, jsonHeaders, type TestApp } from './support/app.js';

let t: TestApp;
beforeEach(async () => {
  t = await testApp({ authenticateStaff: stubStaffAuth });
  t.app.bvrRoutes.register(1, { handler: async () => ({ ok: 1 }) });
  t.app.bvrRoutes.register(9, { handler: async () => ({ ok: 9 }), phoneField: 'phone' });
  t.app.bvrRoutes.register(15, { handler: async () => ({ ok: 15 }), phoneField: 'phone' });
  t.app.bvrRoutes.register(64, { handler: async () => ({ ok: 64 }) });
  await t.app.ready();
});
afterEach(async () => { vi.useRealTimers(); await t.app.close(); });

const avail = (o: { ip?: string; peer?: string } = {}) => t.app.inject({
  method: 'GET', url: '/api/store/availability', ...(o.peer ? { remoteAddress: o.peer } : {}), headers: o.ip ? { 'x-real-ip': o.ip } : {},
});
const cod = (ip: string, phone: string) => t.app.inject({
  method: 'POST', url: '/api/checkout/sessions/019b0000-0000-7000-8000-000000000001/cod', headers: { ...jsonHeaders, 'x-real-ip': ip, 'idempotency-key': randomUUID() }, payload: { phone, menu_version: 1 }, // #9 is Class A
});

describe('IP tier (#1 120/m/IP)', () => {
  it('the 121st request in a minute is 429 RATE_LIMITED with Retry-After; another IP is unaffected', async () => {
    for (let i = 0; i < 120; i++) expect((await avail({ ip: '198.51.100.7' })).statusCode).toBe(200);
    const r = await avail({ ip: '198.51.100.7' });
    expect(r.statusCode).toBe(429);
    expect(r.json().error.code).toBe('RATE_LIMITED');
    const ra = Number(r.headers['retry-after']);
    expect(ra).toBeGreaterThan(0);
    expect(ra).toBeLessThanOrEqual(60);
    expect((await avail({ ip: '198.51.100.8' })).statusCode).toBe(200);
  });

  it('X-Real-IP from an untrusted peer is ignored (no rotating spoofed IPs past the limit)', async () => {
    for (let i = 0; i < 120; i++) expect((await avail({ peer: '203.0.113.9', ip: `198.51.100.${i}` })).statusCode).toBe(200);
    expect((await avail({ peer: '203.0.113.9', ip: '192.0.2.200' })).statusCode).toBe(429);
  });

  it('a malformed X-Real-IP from a trusted peer falls back to the peer address', async () => {
    for (let i = 0; i < 120; i++) await avail({ ip: `not-an-ip-${i}` });
    expect((await avail({ ip: 'still-not' })).statusCode).toBe(429);
    expect((await avail({ ip: '198.51.100.9' })).statusCode).toBe(200);
  });

  it('the window resets after a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let i = 0; i < 121; i++) await avail({ ip: '198.51.100.10' });
    expect((await avail({ ip: '198.51.100.10' })).statusCode).toBe(429);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await avail({ ip: '198.51.100.10' })).statusCode).toBe(200);
  });
});

describe('three tiers on #9 COD (3/h/phone, 5/h/IP, 80/h global; RT-07, C2:L577)', () => {
  it('phone tier: the 4th request for one phone in an hour is 429, whatever its spelling', async () => {
    const spellings = ['9848022338', '+91 98480 22338', '09848022338'];
    for (const [i, p] of spellings.entries()) expect((await cod(`198.51.100.${20 + i}`, p)).statusCode).toBe(200);
    expect((await cod('198.51.100.30', '919848022338')).statusCode).toBe(429);
    expect((await cod('198.51.100.31', '9848022339')).statusCode).toBe(200);
  });

  it('IP tier: the 6th request from one IP in an hour is 429', async () => {
    for (let i = 0; i < 5; i++) expect((await cod('198.51.100.40', `98480${String(10000 + i)}`)).statusCode).toBe(200);
    expect((await cod('198.51.100.40', '9848099999')).statusCode).toBe(429);
  });

  it('global tier: the 81st request in an hour is 429 even from a fresh IP and phone', async () => {
    for (let i = 0; i < 80; i++) expect((await cod(`10.9.${Math.floor(i / 200)}.${i % 200}`, `97000${String(10000 + i)}`)).statusCode).toBe(200);
    expect((await cod('10.9.9.9', '9600000001')).statusCode).toBe(429);
  });

  it('a request refused by the IP tier does not spend the phone quota (no burning a victim phone from one IP)', async () => {
    for (let i = 0; i < 5; i++) await cod('198.51.100.60', `98480${String(20000 + i)}`);
    for (let i = 0; i < 10; i++) expect((await cod('198.51.100.60', '9848077777')).statusCode).toBe(429);
    for (let i = 0; i < 3; i++) expect((await cod(`198.51.100.${70 + i}`, '9848077777')).statusCode).toBe(200);
  });

  it('an invalid phone is not counted against anyone (the route rejects it)', async () => {
    for (let i = 0; i < 4; i++) expect((await cod(`198.51.100.${50 + i}`, 'not-a-phone')).statusCode).toBe(200);
  });
});

describe('user tier (#64 5/h/user)', () => {
  it('the 6th bulk import in an hour for one user is 429; another user is unaffected', async () => {
    const cp = (id: string) => t.app.inject({ method: 'POST', url: '/api/admin/menu/bulk-import', headers: { ...jsonHeaders, 'x-test-staff': `ADMIN:${id}`, 'idempotency-key': randomUUID() }, payload: {} }); // #64 is Class A
    for (let i = 0; i < 5; i++) expect((await cp('u1')).statusCode).toBe(200);
    expect((await cp('u1')).statusCode).toBe(429);
    expect((await cp('u2')).statusCode).toBe(200);
  });
});

describe('phone-only tier (#15 3/h/ph)', () => {
  it('limits by phone, not by IP', async () => {
    const re = (phone: string) => t.app.inject({ method: 'POST', url: '/api/orders/019b0000-0000-7000-8000-000000000001/reauth-wa', headers: jsonHeaders, payload: { phone } });
    for (let i = 0; i < 3; i++) expect((await re('9848022338')).statusCode).toBe(200);
    expect((await re('9848022338')).statusCode).toBe(429);
    expect((await re('9848022340')).statusCode).toBe(200);
  });
});

describe('phoneSplit (BD-72): matching requests use their own per-phone bucket', () => {
  it('the two buckets do not spend each other, and phones stay separate', async () => {
    const s = await testApp({ authenticateStaff: stubStaffAuth });
    try {
      s.app.bvrRoutes.register(15, { handler: async () => ({ ok: 15 }), phoneField: 'phone', phoneSplit: { when: (b) => b['otp'] !== undefined, max: 5 } });
      await s.app.ready();
      const re = async (body: object) => (await s.app.inject({ method: 'POST', url: '/api/orders/019b0000-0000-7000-8000-000000000001/reauth-wa', headers: jsonHeaders, payload: body })).statusCode;
      for (let i = 0; i < 5; i++) expect(await re({ phone: '9848022338', otp: '1' })).toBe(200);
      expect(await re({ phone: '+919848022338', otp: '1' })).toBe(429);
      for (let i = 0; i < 3; i++) expect(await re({ phone: '9848022338' })).toBe(200);
      expect(await re({ phone: '9848022338' })).toBe(429);
      expect(await re({ phone: '9848022339', otp: '1' })).toBe(200);
    } finally { await s.app.close(); }
  });

  it('refused at boot on a route with no per-phone tier', async () => {
    const s = await testApp({ authenticateStaff: stubStaffAuth });
    try {
      expect(() => s.app.bvrRoutes.register(1, { handler: async () => ({}), phoneSplit: { when: () => true, max: 5 } })).toThrow(/phoneSplit/);
    } finally { await s.app.close(); }
  });
});
