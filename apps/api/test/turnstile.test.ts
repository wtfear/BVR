// Cloudflare Turnstile siteverify (Slice 2.5, BD-65). RT-07 (C2:L525, L577); route maps false → 403 TURNSTILE_FAILED.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MockAgent } from 'undici';
import { createTurnstile, TURNSTILE_MAX_TOKEN } from '../src/adapters/turnstile.js';

const CF = 'https://challenges.cloudflare.com';
const PATH = '/turnstile/v0/siteverify';
let agent: MockAgent;
const ts = () => createTurnstile({ secretKey: 'sekret' }, { dispatcher: agent, timeoutMs: 200 });

beforeEach(() => { agent = new MockAgent(); agent.disableNetConnect(); });
afterEach(async () => { await agent.close(); });

describe('Turnstile', () => {
  it('pass: posts secret, response and remoteip as JSON', async () => {
    let body = '';
    agent.get(CF).intercept({ path: PATH, method: 'POST' }).reply((o) => { body = String(o.body); return { statusCode: 200, data: { success: true, 'error-codes': [] } }; });
    expect(await ts().verify('tok.en', '203.0.113.7')).toBe(true);
    expect(JSON.parse(body)).toEqual({ secret: 'sekret', response: 'tok.en', remoteip: '203.0.113.7' });
  });
  it('no remote ip: the field is left out', async () => {
    let body = '';
    agent.get(CF).intercept({ path: PATH, method: 'POST' }).reply((o) => { body = String(o.body); return { statusCode: 200, data: { success: true } }; });
    await ts().verify('tok', null);
    expect(JSON.parse(body)).toEqual({ secret: 'sekret', response: 'tok' });
  });
  it('fail, duplicate, a non-boolean success, a 5xx, a timeout or a network error → false (fail closed)', async () => {
    const p = agent.get(CF);
    p.intercept({ path: PATH, method: 'POST' }).reply(200, { success: false, 'error-codes': ['invalid-input-response'] });
    expect(await ts().verify('t', null)).toBe(false);
    p.intercept({ path: PATH, method: 'POST' }).reply(200, { success: false, 'error-codes': ['timeout-or-duplicate'] });
    expect(await ts().verify('t', null)).toBe(false);
    p.intercept({ path: PATH, method: 'POST' }).reply(200, { success: 'true' });
    expect(await ts().verify('t', null)).toBe(false);
    p.intercept({ path: PATH, method: 'POST' }).reply(500, {});
    expect(await ts().verify('t', null)).toBe(false);
    p.intercept({ path: PATH, method: 'POST' }).reply(200, { success: true }).delay(1000);
    expect(await ts().verify('t', null)).toBe(false);
    p.intercept({ path: PATH, method: 'POST' }).replyWithError(new Error('ECONNREFUSED'));
    expect(await ts().verify('t', null)).toBe(false);
  });
  it('an empty or over-long token is refused without calling Cloudflare (2048 max)', async () => {
    // An interceptor that would say yes: it must still be unused afterwards.
    agent.get(CF).intercept({ path: PATH, method: 'POST' }).reply(200, { success: true }).times(2);
    expect(await ts().verify('', null)).toBe(false);
    expect(await ts().verify('x'.repeat(TURNSTILE_MAX_TOKEN + 1), null)).toBe(false);
    expect(agent.pendingInterceptors()).toHaveLength(1);
    expect(await ts().verify('x'.repeat(TURNSTILE_MAX_TOKEN), null)).toBe(true); // the limit itself is allowed
  });
});
