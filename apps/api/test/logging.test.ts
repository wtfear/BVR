// Pino redaction (C2:L579) and the G2 rule that a `?t=` status token is a bearer secret: no cookie, authorization
// header, PIN, OTP, token or phone/address value reaches a log line.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { testApp, type TestApp } from './support/app.js';
import { REDACT_PATHS } from '../src/app.js';

let t: TestApp;
const S = {
  cookie: 'ngr_staff_at=COOKIESECRET1; ngr_cust_sess=COOKIESECRET2',
  auth: 'Bearer AUTHSECRET3',
  token: 'STATUSTOKEN4',
  pin: '482913',
  otp: '771204',
  phone: '+919848022338',
};

beforeAll(async () => {
  t = await testApp();
  t.app.post('/t/log', async (req) => {
    req.log.info({ ctx: { pin: S.pin, delivery_pin: S.pin, otp: S.otp, otp_ciphertext: 'CIPHER5', token_hash: 'HASH6', password: 'PW7', utr: 'UTR8',
      customer_phone_e164: S.phone, phone_e164: S.phone, recipient_phone: S.phone, delivery_address_json: { line1: 'ADDR9' } } }, 'probe');
    return { ok: true };
  });
  await t.app.ready();
});
afterAll(async () => { await t.app.close(); });

describe('logging (C2:L579, G2)', () => {
  it('redacts exactly the C2:L579 paths', () => {
    expect(REDACT_PATHS).toEqual(['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', '*.pin', '*.delivery_pin', '*.otp',
      '*.otp_ciphertext', '*.token_hash', '*.password', '*.utr', '*.customer_phone_e164', '*.phone_e164', '*.recipient_phone', '*.delivery_address_json']);
  });

  it('a request with secrets in headers, query and a logged object leaks none of them', async () => {
    t.logs.length = 0;
    const r = await t.app.inject({
      method: 'POST', url: `/t/log?t=${S.token}&lang=te`, payload: { pin: S.pin },
      headers: { cookie: S.cookie, authorization: S.auth, 'content-type': 'application/json' },
    });
    expect(r.statusCode).toBe(200);
    const text = t.logs.join('\n');
    expect(t.logs.length).toBeGreaterThanOrEqual(3); // incoming, probe, completed
    for (const v of ['COOKIESECRET1', 'COOKIESECRET2', 'AUTHSECRET3', S.token, S.pin, S.otp, 'CIPHER5', 'HASH6', 'PW7', 'UTR8', '9848022338', 'ADDR9']) {
      expect(text, v).not.toContain(v);
    }
    expect(text).toContain('[REDACTED]');
    // The path stays useful: query names are kept, values are not.
    expect(text).toContain('/t/log?t=[REDACTED]&lang=[REDACTED]');
  });

  it('every request log line carries the request id', async () => {
    t.logs.length = 0;
    const r = await t.app.inject({ method: 'GET', url: '/api/healthz' });
    const id = r.headers['x-request-id'];
    expect(t.json().filter((l) => l.reqId === id).length).toBeGreaterThanOrEqual(2);
  });
});
