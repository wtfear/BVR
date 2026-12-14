// G3 (DX:L17-L20): every route's role guard comes from its manifest row. Every manifest route is registered here
// with a trivial handler and probed with no staff, each listed role and each unlisted role. #52/#53 admit COUNTER.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ADDENDUM_ROUTES, ROUTES, STAFF_ROLES, type StaffRole } from '@bvr/contracts';
import { routePolicy } from '../src/registry.js';
import { testApp, stubStaffAuth, jsonHeaders, type TestApp } from './support/app.js';

let t: TestApp;
const PHONE_ROUTES = new Set([9, 15]);

beforeAll(async () => {
  t = await testApp({ authenticateStaff: stubStaffAuth });
  for (const r of ROUTES) {
    if (t.app.bvrRoutes.registered().includes(r.n)) continue; // registered by buildApp (#21-#25, #85, #86)
    t.app.bvrRoutes.register(r.n, {
      handler: async (req) => ({ n: r.n, staff: req.staff?.role ?? null }),
      ...(PHONE_ROUTES.has(r.n) ? { phoneField: 'phone' } : {}),
    });
  }
  for (const a of ADDENDUM_ROUTES) {
    if (t.app.bvrRoutes.registeredAddendum().includes(a.id)) continue; // registered by buildApp (A-13…A-22)
    t.app.bvrRoutes.register(a.id, { handler: async (req) => ({ id: a.id, staff: req.staff?.role ?? null }) });
  }
  await t.app.ready();
});
afterAll(async () => { await t.app.close(); });

const concrete = (path: string) => path.replace(/:([A-Za-z]+)/g, (_, k: string) => (k === 'dateIst' ? '2026-12-11' : '019b0000-0000-7000-8000-000000000001'));

function call(n: number, role?: StaffRole) {
  const r = ROUTES.find((x) => x.n === n)!;
  const policy = routePolicy(n);
  const headers: Record<string, string> = role ? { 'x-test-staff': `${role}:${role.toLowerCase()}-${n}` } : {};
  if (policy.csrf === 'JSON') Object.assign(headers, jsonHeaders);
  if (policy.csrf === 'MULTIPART') Object.assign(headers, { origin: jsonHeaders.origin, 'content-type': 'multipart/form-data; boundary=x' });
  return t.app.inject({ method: r.method, url: concrete(r.path), headers, ...(policy.csrf === 'JSON' ? { payload: { phone: '9848022338' } } : {}) });
}

describe('role guards from the manifest (G3)', () => {
  it('all 86 manifest operations are registered', () => {
    expect(t.app.bvrRoutes.registered()).toEqual(ROUTES.map((r) => r.n).sort((a, b) => a - b));
  });

  const staff = ROUTES.filter((r) => routePolicy(r.n).access === 'STAFF');
  it.each(staff.map((r) => [r.n, r.method, r.path, r.roles.join('|')] as const))('#%i %s %s (%s)', async (n) => {
    const def = ROUTES.find((x) => x.n === n)!;
    const anon = await call(n);
    expect(anon.statusCode, 'no staff').toBe(401);
    expect(anon.json().error.code).toBe('UNAUTHENTICATED');
    for (const role of STAFF_ROLES) {
      const r = await call(n, role);
      if (def.roles.includes(role)) {
        expect([401, 403], `${role} is listed`).not.toContain(r.statusCode);
      } else {
        expect(r.statusCode, `${role} is not listed`).toBe(403);
        expect(r.json().error.code).toBe('FORBIDDEN_ROLE');
      }
    }
  });

  it('a principal that must change its PIN reaches only #23-#25 (BD-62); on #12/#16 it counts as no staff', async () => {
    const h = (n: number) => ({ 'x-test-staff': `COUNTER:c${n}:mustchange` });
    const r = await t.app.inject({ method: 'GET', url: '/api/orders', headers: h(26) });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatchObject({ code: 'FORBIDDEN_ROLE', details: { reason: 'PIN_CHANGE_REQUIRED' } });
    expect((await t.app.inject({ method: 'GET', url: concrete('/api/orders/:id/receipt'), headers: h(16) })).json()).toEqual({ n: 16, staff: null });
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/staff/me', headers: h(25) })).statusCode).not.toBe(403);
  });

  it('#52/#53 store overrides admit COUNTER (no blanket /api/admin hook, DX:L19)', async () => {
    for (const n of [52, 53]) {
      const r = await call(n, 'COUNTER');
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ n, staff: 'COUNTER' });
    }
  });

  it('staff-optional #12/#16: a listed role is attached, an unlisted one is ignored (customer path), no staff is fine', async () => {
    expect((await call(12, 'KOT')).json()).toEqual({ n: 12, staff: 'KOT' });
    expect((await call(16, 'COUNTER')).json()).toEqual({ n: 16, staff: 'COUNTER' });
    expect((await call(16, 'KOT')).json()).toEqual({ n: 16, staff: null });
    expect((await call(16, 'DELIVERY_BOY')).json()).toEqual({ n: 16, staff: null });
    expect((await call(12)).json()).toEqual({ n: 12, staff: null });
  });

  it('public routes never attach a staff principal, even when one is presented', async () => {
    for (const r of ROUTES.filter((x) => routePolicy(x.n).access === 'PUBLIC' && x.method === 'GET' && x.n !== 85 && x.n !== 86)) {
      const res = await call(r.n, 'ADMIN');
      expect(res.statusCode, `#${r.n}`).toBe(200);
      expect(res.json().staff, `#${r.n}`).toBeNull();
    }
  });

  it('the guard runs before the body is parsed: an unauthenticated oversize body is 401, not 413', async () => {
    const r = await t.app.inject({ method: 'POST', url: concrete('/api/orders/:id/transition'), headers: jsonHeaders, payload: JSON.stringify({ a: 'x'.repeat(70_000) }) });
    expect(r.statusCode).toBe(401);
  });
});

// The addendum (BD-08) gets the same sweep as the manifest: no staff → 401, each listed role passes the guard, each
// unlisted role → 403. A role guard dropped from an A-row would otherwise only show in that route's own suite.
describe('role guards from the addendum (BD-08, G3)', () => {
  const callA = (id: string, role?: StaffRole) => {
    const a = ADDENDUM_ROUTES.find((x) => x.id === id)!;
    const headers: Record<string, string> = role ? { 'x-test-staff': `${role}:${role.toLowerCase()}-${id}` } : {};
    if (a.method !== 'GET') Object.assign(headers, jsonHeaders);
    return t.app.inject({ method: a.method, url: concrete(a.path), headers, ...(a.method === 'GET' ? {} : { payload: {} }) });
  };
  it('every addendum row has a policy: PUBLIC with no roles, STAFF otherwise', () => {
    for (const a of ADDENDUM_ROUTES) expect(routePolicy(a.id).access, a.id).toBe(a.roles.length === 0 ? 'PUBLIC' : 'STAFF');
  });
  const staff = ADDENDUM_ROUTES.filter((a) => a.roles.length > 0);
  it.each(staff.map((a) => [a.id, a.method, a.path, a.roles.join('|')] as const))('%s %s %s (%s)', async (id) => {
    const a = ADDENDUM_ROUTES.find((x) => x.id === id)!;
    const anon = await callA(id);
    expect([anon.statusCode, anon.json().error.code], 'no staff').toEqual([401, 'UNAUTHENTICATED']);
    for (const role of STAFF_ROLES) {
      const r = await callA(id, role);
      if (a.roles.includes(role)) expect([401, 403], `${role} is listed`).not.toContain(r.statusCode);
      else expect([r.statusCode, r.json().error.code], `${role} is not listed`).toEqual([403, 'FORBIDDEN_ROLE']);
    }
  });
});
