// The route registry derives method, path, access mode, CSRF mode and rate limits from contracts ROUTES
// (= docs/ROUTE_MANIFEST.md §A), so a route can never disagree with the manifest (G3, DX:L17-L20).
import { describe, it, expect } from 'vitest';
import { ROUTES } from '@bvr/contracts';
import { parseRateLimit, routePolicy } from '../src/registry.js';
import { testApp, stubStaffAuth } from './support/app.js';

const ns = (pred: (n: number) => boolean) => ROUTES.map((r) => r.n).filter(pred);

describe('rate-limit cells (ROUTE_MANIFEST §A)', () => {
  it('every manifest cell parses (an unknown cell would throw at boot)', () => {
    for (const r of ROUTES) expect(() => parseRateLimit(r.rateLimit), `#${r.n} ${r.rateLimit}`).not.toThrow();
    expect(() => parseRateLimit('`7/d/IP`')).toThrow();
    expect(() => parseRateLimit('lots')).toThrow();
  });

  it('reads each cell kind exactly', () => {
    const m = 60_000, h = 3_600_000;
    expect(parseRateLimit('`120/m/IP`')).toEqual({ tiers: [{ scope: 'ip', max: 120, windowMs: m }] });
    expect(parseRateLimit('`3/h/ph, 5/h/IP, 80/h glob`')).toEqual({ tiers: [
      { scope: 'phone', max: 3, windowMs: h }, { scope: 'ip', max: 5, windowMs: h }, { scope: 'global', max: 80, windowMs: h }] });
    expect(parseRateLimit('`3/h/ph`')).toEqual({ tiers: [{ scope: 'phone', max: 3, windowMs: h }] });
    expect(parseRateLimit('`10/m/IP` + `5` fails→`5m` lock (`RT-09`)')).toEqual({ tiers: [{ scope: 'ip', max: 10, windowMs: m }], loginLockout: true });
    expect(parseRateLimit('`5/h/user`')).toEqual({ tiers: [{ scope: 'user', max: 5, windowMs: h }] });
    expect(parseRateLimit('Bypass WAF')).toEqual({ tiers: [] });
    expect(parseRateLimit('`20` conns')).toEqual({ tiers: [], maxConnections: 20 });
    expect(parseRateLimit('`2` conns')).toEqual({ tiers: [], maxConnections: 2 });
  });
});

describe('route policy from the manifest', () => {
  it('staff-optional is exactly #12 and #16 ("<customer credential> | Staff JWT")', () => {
    expect(ns((n) => routePolicy(n).access === 'STAFF_OPTIONAL')).toEqual([12, 16]);
  });
  it('every other route that lists roles requires staff; the rest are public at the guard', () => {
    for (const r of ROUTES) {
      const a = routePolicy(r.n).access;
      if (r.n === 12 || r.n === 16) continue;
      expect(a, `#${r.n}`).toBe(r.roles.length > 0 ? 'STAFF' : 'PUBLIC');
    }
    expect(routePolicy(52).def.roles).toEqual(['COUNTER', 'ADMIN']);
    expect(routePolicy(53).def.roles).toEqual(['COUNTER', 'ADMIN']);
  });
  it('CSRF: every non-webhook state-changing route is JSON, #63 is multipart, GETs and webhooks are exempt (C2:L577)', () => {
    for (const r of ROUTES) {
      const c = routePolicy(r.n).csrf;
      if (r.method === 'GET' || [80, 81, 82].includes(r.n)) expect(c, `#${r.n}`).toBe('NONE');
      else if (r.n === 63) expect(c).toBe('MULTIPART');
      else expect(c, `#${r.n}`).toBe('JSON');
    }
  });
});

describe('registry', () => {
  it('serves a route at the manifest method and path', async () => {
    const t = await testApp({ authenticateStaff: stubStaffAuth });
    t.app.bvrRoutes.register(3, { handler: async () => ({ hit: 3 }) });
    const r = await t.app.inject({ method: 'GET', url: '/api/zones' });
    expect(r.json()).toEqual({ hit: 3 });
    expect((await t.app.inject({ method: 'POST', url: '/api/zones' })).statusCode).toBe(404);
    await t.app.close();
  });

  it('refuses an unknown number, a second registration and a phone-tier route without its phone field', async () => {
    const t = await testApp();
    const h = { handler: async () => ({}) };
    expect(() => t.app.bvrRoutes.register(999, h)).toThrow(/unknown route/);
    expect(() => t.app.bvrRoutes.register(0, h)).toThrow(/unknown route/);
    t.app.bvrRoutes.register(3, h);
    expect(() => t.app.bvrRoutes.register(3, h)).toThrow(/already registered/);
    expect(() => t.app.bvrRoutes.register(9, h)).toThrow(/phoneField/);
    expect(() => t.app.bvrRoutes.register(15, h)).toThrow(/phoneField/);
    expect(t.app.bvrRoutes.registered()).toEqual([3, 21, 22, 23, 24, 25, 85, 86]);
    await t.app.close();
  });

  it('staff auth (#21-#25) and health (#85, #86) are registered through the manifest', async () => {
    const t = await testApp();
    expect(t.app.bvrRoutes.registered()).toEqual([21, 22, 23, 24, 25, 85, 86]);
    await t.app.close();
  });
});
