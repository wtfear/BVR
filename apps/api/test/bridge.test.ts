// Command bridge (Slice 2.4, BD-63): ExecResult → HTTP, the idempotency claim (C2 §5.4 L298-L308; API:L43) and the
// Idempotency-Key gate on Class A/B routes.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { ExecResult } from '@bvr/fsm';
import { canonicalJson, requestHash, resultToHttp } from '../src/bridge.js';
import { testApp, stubStaffAuth, jsonHeaders, type TestApp } from './support/app.js';

const base: ExecResult = { machine: 'order', id: '019b0000-0000-7000-8000-000000000001', status: 'ACCEPTED', version: 3, respond: null, cookies: [], alerts: [], externals: [], timers: [], transitions: [] };
const V4 = '5f0c6a2e-8b1d-4c3a-9e7f-2a1b3c4d5e6f';

describe('canonical request hash (route + actor + path params + body)', () => {
  it('ignores key order and whitespace, nothing else', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } })).toBe('{"a":{"c":null,"d":[1,{"x":1,"y":2}]},"b":1}');
    expect(requestHash(28, 'staff:u1', { id: 'A' }, { b: 1, a: 2 })).toBe(requestHash(28, 'staff:u1', { id: 'A' }, { a: 2, b: 1 }));
  });
  it('differs by route, actor, path parameter and body', () => {
    const h = requestHash(28, 'staff:u1', { id: 'A' }, { a: 1 });
    expect(requestHash(29, 'staff:u1', { id: 'A' }, { a: 1 })).not.toBe(h);
    expect(requestHash('A-28', 'staff:u1', { id: 'A' }, { a: 1 })).not.toBe(h); // an addendum route keys its own answers (BD-08.14)
    expect(requestHash(28, 'staff:u2', { id: 'A' }, { a: 1 })).not.toBe(h);
    expect(requestHash(28, 'staff:u1', { id: 'B' }, { a: 1 })).not.toBe(h);
    expect(requestHash(28, 'staff:u1', { id: 'A' }, { a: 2 })).not.toBe(h);
    expect(requestHash(28, 'staff:u1', { id: 'A' }, { a: '1' })).not.toBe(h);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('ExecResult → HTTP', () => {
  const ok = { status: 200, body: { done: true } };
  it('a clean result answers the route body', () => {
    expect(resultToHttp(base, ok)).toEqual({ status: 200, body: { done: true } });
  });
  it('a committed refusal answers its error code (bookkeeping was kept, C1:L179)', () => {
    expect(resultToHttp({ ...base, refused: { code: 'INVALID_OTP', detail: 'ATTEMPT_2' } }, ok)).toEqual({ status: 422, error: { code: 'INVALID_OTP', details: { reason: 'ATTEMPT_2' } } });
  });
  it('a RESPOND effect answers that code even though the transition committed', () => {
    expect(resultToHttp({ ...base, respond: 'INVALID_OTP_CASH_RECORDED' }, ok)).toEqual({ status: 422, error: { code: 'INVALID_OTP_CASH_RECORDED' } });
  });
  it('refused wins over respond', () => {
    expect(resultToHttp({ ...base, refused: { code: 'OTP_LOCKED' }, respond: 'INVALID_OTP' }, ok)).toMatchObject({ error: { code: 'OTP_LOCKED' } });
  });
});

describe('Idempotency-Key on Class A / B routes (API:L43: required UUIDv4)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await testApp({ authenticateStaff: stubStaffAuth });
    t.app.bvrRoutes.register(28, { handler: async (req) => ({ key: req.idempotencyKey }) }); // Class A
    t.app.bvrRoutes.register(33, { handler: async (req) => ({ key: req.idempotencyKey }) }); // Class B
    t.app.bvrRoutes.register(4, { handler: async (req) => ({ key: req.idempotencyKey }) }); // none
    await t.app.ready();
  });
  afterAll(async () => { await t.app.close(); });
  const post = (url: string, key?: string) => t.app.inject({
    method: 'POST', url, payload: {}, headers: { ...jsonHeaders, 'x-test-staff': 'ADMIN:a1', ...(key === undefined ? {} : { 'idempotency-key': key }) },
  });
  const A = '/api/orders/019b0000-0000-7000-8000-000000000001/transition';
  const B = '/api/refunds/019b0000-0000-7000-8000-000000000001/execute';

  it.each([['missing', undefined], ['empty', ''], ['not a uuid', 'abc'], ['a UUIDv7', '019b0000-0000-7000-8000-000000000001'], ['upper-case v4 with braces', `{${V4}}`], ['too long', `${V4}0`]])(
    '%s → 400 VALIDATION_ERROR on Class A and B', async (_, key) => {
      for (const url of [A, B]) {
        const r = await post(url, key);
        expect(r.statusCode, url).toBe(400);
        expect(r.json().error).toMatchObject({ code: 'VALIDATION_ERROR', details: { fields: ['Idempotency-Key'] } });
      }
    });

  it('a UUIDv4 passes (case-insensitive) and reaches the handler lower-cased', async () => {
    expect((await post(A, V4)).json()).toEqual({ key: V4 });
    expect((await post(B, V4.toUpperCase())).json()).toEqual({ key: V4 });
  });

  it('a route without idempotency ignores the header', async () => {
    const r = await t.app.inject({ method: 'POST', url: '/api/checkout/sessions', payload: {}, headers: jsonHeaders });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ key: null });
  });

  it('the key is checked before the body is parsed (an unparseable body with no key is still 400 for the key)', async () => {
    const r = await t.app.inject({ method: 'POST', url: A, payload: '{"a":', headers: { ...jsonHeaders, 'x-test-staff': 'ADMIN:a1' } });
    expect(r.json().error.details).toEqual({ fields: ['Idempotency-Key'] });
  });
});
