// #85 /api/healthz and #86 /api/readyz (ROUTE_MANIFEST; API:L231): healthz is liveness (no DB), readyz needs the
// database and flips to 503 as the SIGTERM drain starts (C2:L474). Database down: no host/driver text leaks.
import { describe, it, expect, afterEach } from 'vitest';
import { ErrorEnvelopeSchema } from '@bvr/contracts';
import { testApp, type TestApp } from './support/app.js';

let t: TestApp | undefined;
afterEach(async () => { await t?.app.close(); t = undefined; });

describe('health (#85, #86)', () => {
  it('healthz is 200 { status: "ok" } even when the database is unreachable', async () => {
    t = await testApp();
    const r = await t.app.inject({ method: 'GET', url: '/api/healthz' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: 'ok' });
  });

  it('readyz is 503 SERVICE_UNAVAILABLE when the database is unreachable, with no driver or host text', async () => {
    t = await testApp();
    const r = await t.app.inject({ method: 'GET', url: '/api/readyz' });
    expect(r.statusCode).toBe(503);
    const e = ErrorEnvelopeSchema.parse(r.json()).error;
    expect(e.code).toBe('SERVICE_UNAVAILABLE');
    for (const leak of ['ECONNREFUSED', '127.0.0.1', 'connect']) expect(r.body).not.toContain(leak);
  });

  it('readyz is 503 while shutting down, before touching the database (C2:L474)', async () => {
    let calls = 0;
    t = await testApp({ isShuttingDown: () => { calls += 1; return true; } });
    const r = await t.app.inject({ method: 'GET', url: '/api/readyz' });
    expect(r.statusCode).toBe(503);
    expect(calls).toBe(1);
  });
});
