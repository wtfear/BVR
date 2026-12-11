// Error envelope API §3 (API:L67-L77) for every catalog code, gateway/zod/Fastify error mapping and BD-60:
// unexpected → 500 INTERNAL_ERROR with no PostgreSQL text, malformed JSON → 400, wrong Content-Type → 415.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { z } from 'zod';
import { ERROR_CATALOG, ERROR_CODES, ErrorEnvelopeSchema, PhoneInSchema, type ErrorCode } from '@bvr/contracts';
import { GatewayError, InvariantViolation } from '@bvr/fsm';
import { ApiError } from '../src/plugins/errorHandler.js';
import { testApp, type TestApp } from './support/app.js';

let t: TestApp;
const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A pg DatabaseError as node-postgres builds it: the message and detail can carry the offending values. */
function pgError(code: string, message: string, detail: string): Error {
  return Object.assign(new Error(message), { name: 'error', code, detail, severity: 'ERROR', table: 'customers', constraint: 'customers_phone_e164_key', routine: '_bt_check_unique' });
}

beforeAll(async () => {
  t = await testApp();
  t.app.get('/t/api/:code', async (req) => { throw new ApiError((req.params as { code: ErrorCode }).code); });
  t.app.get('/t/conflict', async () => { throw new GatewayError('VERSION_CONFLICT', { current: { status: 'KITCHEN_OPEN', version: 4 } }); });
  t.app.get('/t/busy', async () => { throw new GatewayError('IDEMPOTENCY_IN_PROGRESS', { retryAfterS: 1, detail: 'LEASE_LOST' }); });
  t.app.get('/t/internal-detail', async () => { throw new GatewayError('NOT_FOUND', { detail: 'payment_attempts' }); });
  t.app.get('/t/invariant', async () => { throw new InvariantViolation('CREATE_NOOP', 'order.X'); });
  t.app.get('/t/zod', async () => { z.strictObject({ phone: z.string().regex(/^\d{10}$/), qty: z.number().int() }).parse({ phone: '98480 22338', qty: 1.5 }); return {}; });
  t.app.get('/t/pg-unique', async () => { throw pgError('23505', 'duplicate key value violates unique constraint "customers_phone_e164_key"', 'Key (phone_e164)=(+919848022338) already exists.'); });
  t.app.get('/t/pg-nul', async () => { throw pgError('22P05', 'unsupported Unicode escape sequence', '\\u0000 cannot be converted to text.'); });
  t.app.get('/t/pg-syntax', async () => { throw pgError('22P02', 'invalid input syntax for type uuid: "+919848022338"', ''); });
  t.app.get('/t/throw-string', async () => { throw 'boom +919848022338'; });
  t.app.post('/t/echo', async (req) => req.body);
  t.app.get('/t/phone', async () => z.strictObject({ phone: PhoneInSchema, name: z.string() }).parse({ phone: '040-2345678', name: 'x' }));
  await t.app.ready();
});
afterAll(async () => { await t.app.close(); });

const get = (url: string) => t.app.inject({ method: 'GET', url });
const env = (body: string) => ErrorEnvelopeSchema.parse(JSON.parse(body)).error;

describe('error envelope (API §3, BD-60)', () => {
  it.each(ERROR_CODES)('%s → its catalog status and the exact envelope', async (code) => {
    const r = await get(`/t/api/${code}`);
    const e = env(r.body);
    expect(r.statusCode).toBe(ERROR_CATALOG[code].http);
    expect(e).toEqual({ code, message: ERROR_CATALOG[code].message, retryable: ERROR_CATALOG[code].retryable, request_id: e.request_id });
    expect(e.request_id).toMatch(UUID7);
    expect(r.headers['x-request-id']).toBe(e.request_id);
    expect(r.headers['content-type']).toMatch(/^application\/json/);
  });

  it('a client-sent request id is ignored (no log/trace injection)', async () => {
    const r = await t.app.inject({ method: 'GET', url: '/t/api/NOT_FOUND', headers: { 'request-id': 'evil', 'x-request-id': 'evil' } });
    expect(env(r.body).request_id).toMatch(UUID7);
  });

  it('VERSION_CONFLICT carries details.latest from the gateway (API:L95)', async () => {
    const r = await get('/t/conflict');
    expect(r.statusCode).toBe(409);
    expect(env(r.body).details).toEqual({ latest: { status: 'KITCHEN_OPEN', version: 4 } });
  });

  it('retryAfterS becomes Retry-After; an UPPER_SNAKE detail becomes details.reason', async () => {
    const r = await get('/t/busy');
    expect(r.statusCode).toBe(409);
    expect(r.headers['retry-after']).toBe('1');
    expect(env(r.body).details).toEqual({ reason: 'LEASE_LOST' });
  });

  it('an internal detail (a table name) is not sent to the client', async () => {
    const r = await get('/t/internal-detail');
    expect(r.statusCode).toBe(404);
    expect(env(r.body).details).toBeUndefined();
    expect(r.body).not.toContain('payment_attempts');
  });

  it('a zod failure is VALIDATION_ERROR with field paths only, never the submitted values (API:L84)', async () => {
    const r = await get('/t/zod');
    expect(r.statusCode).toBe(400);
    expect(env(r.body)).toMatchObject({ code: 'VALIDATION_ERROR', details: { fields: ['phone', 'qty'] } });
    expect(r.body).not.toContain('98480');
  });

  it('a bad phone is 400 INVALID_PHONE_NUMBER, not VALIDATION_ERROR (PRD §4.2, API:L85)', async () => {
    const r = await get('/t/phone');
    expect(r.statusCode).toBe(400);
    expect(env(r.body)).toMatchObject({ code: 'INVALID_PHONE_NUMBER', details: { fields: ['phone'] } });
    expect(r.body).not.toContain('2345678');
  });

  it.each(['/t/pg-unique', '/t/pg-nul', '/t/pg-syntax', '/t/invariant', '/t/throw-string'])(
    '%s → 500 INTERNAL_ERROR with no PostgreSQL text, value or stack (BD-60a)', async (url) => {
      const r = await get(url);
      expect(r.statusCode).toBe(500);
      const e = env(r.body);
      expect(e).toEqual({ code: 'INTERNAL_ERROR', message: ERROR_CATALOG.INTERNAL_ERROR.message, retryable: false, request_id: e.request_id });
      for (const leak of ['9848022338', 'duplicate', 'customers', 'Unicode', 'uuid', 'CREATE_NOOP', 'boom', 'stack', 'at ']) expect(r.body).not.toContain(leak);
    });

  it('logs the unexpected error by kind, never the PostgreSQL message or detail (they carry values)', async () => {
    t.logs.length = 0;
    await get('/t/pg-unique');
    await get('/t/pg-syntax');
    const text = t.logs.join('\n');
    expect(text).toContain('23505');
    expect(text).toContain('customers_phone_e164_key');
    expect(text).not.toContain('9848022338');
    expect(t.json().some((l) => l.level === 50)).toBe(true);
  });

  it('malformed JSON → 400 VALIDATION_ERROR (BD-60b)', async () => {
    const r = await t.app.inject({ method: 'POST', url: '/t/echo', headers: { 'content-type': 'application/json' }, payload: '{"a":' });
    expect(r.statusCode).toBe(400);
    expect(env(r.body).code).toBe('VALIDATION_ERROR');
  });

  it('an empty JSON body and a prototype-poisoning body are refused with 400', async () => {
    const empty = await t.app.inject({ method: 'POST', url: '/t/echo', headers: { 'content-type': 'application/json' }, payload: '' });
    expect(empty.statusCode).toBe(400);
    for (const payload of ['{"__proto__":{"admin":true}}', '{"constructor":{"prototype":{"admin":true}}}']) {
      const r = await t.app.inject({ method: 'POST', url: '/t/echo', headers: { 'content-type': 'application/json' }, payload });
      expect(r.statusCode).toBe(400);
      expect(env(r.body).code).toBe('VALIDATION_ERROR');
    }
  });

  it.each(['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/xml'])(
    'Content-Type %s on a JSON route → 415 UNSUPPORTED_CONTENT_TYPE (BD-60c; text/plain is a CSRF simple request)', async (ct) => {
      const r = await t.app.inject({ method: 'POST', url: '/t/echo', headers: { 'content-type': ct }, payload: 'a=1' });
      expect(r.statusCode).toBe(415);
      expect(env(r.body).code).toBe('UNSUPPORTED_CONTENT_TYPE');
    });

  it('a JSON body over the 64 KiB limit → 413 PAYLOAD_TOO_LARGE', async () => {
    const r = await t.app.inject({ method: 'POST', url: '/t/echo', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ a: 'x'.repeat(65 * 1024) }) });
    expect(r.statusCode).toBe(413);
    expect(env(r.body).code).toBe('PAYLOAD_TOO_LARGE');
    const ok = await t.app.inject({ method: 'POST', url: '/t/echo', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ a: 'x'.repeat(60 * 1024) }) });
    expect(ok.statusCode).toBe(200);
  });

  it('an unknown route → 404 NOT_FOUND envelope', async () => {
    const r = await get('/api/nope');
    expect(r.statusCode).toBe(404);
    expect(env(r.body).code).toBe('NOT_FOUND');
  });
});
