// CSRF (C2:L577, API:L47): every non-webhook POST/PUT/PATCH/DELETE needs Origin === APP_ORIGIN and
// Content-Type application/json; #63 needs Origin + multipart/form-data. Checked before the body is parsed.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { testApp, stubStaffAuth, ORIGIN, type TestApp } from './support/app.js';

let t: TestApp;
beforeAll(async () => {
  t = await testApp({ authenticateStaff: stubStaffAuth });
  for (const n of [1, 4, 53, 63, 80, 81, 82]) t.app.bvrRoutes.register(n, { handler: async () => ({ ok: n }) });
  await t.app.ready();
});
afterAll(async () => { await t.app.close(); });

const post4 = (headers: Record<string, string>, payload: string = '{}') => t.app.inject({ method: 'POST', url: '/api/checkout/sessions', headers, payload });
const code = (r: { json(): { error: { code: string } } }) => r.json().error.code;

describe('Origin + Content-Type (C2:L577)', () => {
  it('the same-origin JSON request passes', async () => {
    const r = await post4({ origin: ORIGIN, 'content-type': 'application/json' });
    expect(r.statusCode).toBe(200);
    expect((await post4({ origin: ORIGIN, 'content-type': 'Application/JSON; charset=utf-8' })).statusCode).toBe(200);
  });

  it.each([
    ['missing', undefined], ['another site', 'https://evil.example'], ['a look-alike host', 'http://localhost:5173.evil.example'],
    ['another port', 'http://localhost:5174'], ['https vs http', 'https://localhost:5173'], ['opaque "null"', 'null'], ['trailing slash', `${ORIGIN}/`],
  ])('Origin %s → 403 CSRF_ORIGIN_MISMATCH', async (_, origin) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (origin !== undefined) headers.origin = origin;
    const r = await post4(headers);
    expect(r.statusCode).toBe(403);
    expect(code(r)).toBe('CSRF_ORIGIN_MISMATCH');
  });

  it.each(['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonx'])(
    'right Origin but Content-Type %s → 415 UNSUPPORTED_CONTENT_TYPE', async (ct) => {
      const r = await post4({ origin: ORIGIN, 'content-type': ct }, 'a=1');
      expect(r.statusCode).toBe(415);
      expect(code(r)).toBe('UNSUPPORTED_CONTENT_TYPE');
    });

  it('a bodiless state-changing request still needs the JSON Content-Type (DELETE #53 sends {})', async () => {
    const del = (headers: Record<string, string>, payload?: string) =>
      t.app.inject({ method: 'DELETE', url: '/api/admin/store/overrides/019b0000-0000-7000-8000-000000000001', headers: { 'x-test-staff': 'COUNTER:c1', ...headers }, ...(payload ? { payload } : {}) });
    expect((await del({ origin: ORIGIN })).statusCode).toBe(415);
    expect((await del({ origin: ORIGIN, 'content-type': 'application/json' }, '{}')).statusCode).toBe(200);
  });

  it('the origin check runs before the body is parsed: a cross-site oversize or malformed body is 403', async () => {
    expect((await post4({ origin: 'https://evil.example', 'content-type': 'application/json' }, '{"a":')).statusCode).toBe(403);
    expect((await post4({ origin: 'https://evil.example', 'content-type': 'application/json' }, JSON.stringify({ a: 'x'.repeat(70_000) }))).statusCode).toBe(403);
  });

  it('#63 (multipart) needs the Origin and multipart/form-data', async () => {
    const up = (headers: Record<string, string>) => t.app.inject({ method: 'POST', url: '/api/admin/menu/019b0000-0000-7000-8000-000000000001/image', headers: { 'x-test-staff': 'ADMIN:a1', ...headers } });
    expect(code(await up({ 'content-type': 'multipart/form-data; boundary=x' }))).toBe('CSRF_ORIGIN_MISMATCH');
    expect(code(await up({ origin: ORIGIN, 'content-type': 'application/json' }))).toBe('UNSUPPORTED_CONTENT_TYPE');
  });

  it('GET routes and the webhooks (#80-#82) need no Origin', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/store/availability' })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/webhooks/whatsapp' })).statusCode).not.toBe(403);
  });
});
