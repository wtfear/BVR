// Meta WhatsApp Cloud API adapter (Slice 2.5, BD-65). C2:L507-L515, DX:L237-L239, OPS:L46-L57 (8 templates, `en`).
// Send shapes from Meta's template and copy-code authentication-template docs (Graph v27.0, read 2026-12-11).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MockAgent } from 'undici';
import { createWhatsApp, MockWhatsApp, WA_TEMPLATES, META_GRAPH_VERSION } from '../src/adapters/whatsapp.js';

const GRAPH = 'https://graph.facebook.com';
const PATH = `/${META_GRAPH_VERSION}/1234567890/messages`;
let agent: MockAgent;
const wa = () => createWhatsApp({ accessToken: 'tok', phoneNumberId: '1234567890' }, { dispatcher: agent, timeoutMs: 200 });
const okBody = { messaging_product: 'whatsapp', contacts: [{ input: '919876543210', wa_id: '919876543210' }], messages: [{ id: 'wamid.ABC', message_status: 'accepted' }] };

beforeEach(() => { agent = new MockAgent(); agent.disableNetConnect(); });
afterEach(async () => { await agent.close(); });

describe('Meta adapter request shape', () => {
  it('the 8 templates of OPS:L50-L57 plus the handover PIN (BD-163), and nothing else', () => {
    expect([...WA_TEMPLATES]).toEqual(['order_confirmed_prepaid', 'order_placed_cod', 'order_status_cancelled_refund', 'out_for_delivery_dispatch',
      'order_delivered_feedback', 'delivery_boy_assigned', 'counter_offline_alert', 'returning_cod_otp', 'delivery_handover_pin']);
  });

  it('a utility template: bearer token, positional body parameters, the URL button suffix, language en, digits-only recipient', async () => {
    let seen: { headers: Record<string, string>; body: string } | undefined;
    agent.get(GRAPH).intercept({ path: PATH, method: 'POST' }).reply((o) => { seen = { headers: o.headers as Record<string, string>, body: String(o.body) }; return { statusCode: 200, data: okBody }; });
    const r = await wa().send({ to: '+919876543210', template: 'order_placed_cod', params: ['NLG-261210-042', '₹423.15'], urlSuffix: '019b-id?t=sample' });
    expect(r).toEqual({ kind: 'ok', value: { messageId: 'wamid.ABC' } });
    expect(seen!.headers.authorization).toBe('Bearer tok');
    expect(JSON.parse(seen!.body)).toEqual({
      messaging_product: 'whatsapp', recipient_type: 'individual', to: '919876543210', type: 'template',
      template: { name: 'order_placed_cod', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'NLG-261210-042' }, { type: 'text', text: '₹423.15' }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '019b-id?t=sample' }] }] },
    });
  });

  it('the authentication template sends the code twice: body and copy-code button (url, index "0")', async () => {
    let body = '';
    agent.get(GRAPH).intercept({ path: PATH, method: 'POST' }).reply((o) => { body = String(o.body); return { statusCode: 200, data: okBody }; });
    await wa().send({ to: '+919876543210', template: 'returning_cod_otp', params: ['619204'] });
    expect((JSON.parse(body) as { template: { components: unknown } }).template.components).toEqual([
      { type: 'body', parameters: [{ type: 'text', text: '619204' }] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '619204' }] },
    ]);
  });

  it('BD-163: the handover PIN goes like the COD OTP: the code in the body and the copy-code button, no link suffix allowed', async () => {
    let body = '';
    agent.get(GRAPH).intercept({ path: PATH, method: 'POST' }).reply((o) => { body = String(o.body); return { statusCode: 200, data: okBody }; });
    await wa().send({ to: '+919876543210', template: 'delivery_handover_pin', params: ['4821'] });
    expect((JSON.parse(body) as { template: { name: string; components: unknown } }).template).toEqual({ name: 'delivery_handover_pin', language: { code: 'en' }, components: [
      { type: 'body', parameters: [{ type: 'text', text: '4821' }] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '4821' }] },
    ] });
    await expect(wa().send({ to: '+919876543210', template: 'delivery_handover_pin', params: ['4821'], urlSuffix: 'x' })).rejects.toThrow();
    await expect(wa().send({ to: '+919876543210', template: 'delivery_handover_pin', params: ['4821', '1'] })).rejects.toThrow();
  });

  it('refuses a non-+91 recipient, an unknown template and an empty or over-long parameter before sending', async () => {
    await expect(wa().send({ to: '919876543210', template: 'order_placed_cod', params: ['a'] })).rejects.toThrow();
    await expect(wa().send({ to: '+919876543210', template: 'promo_blast' as never, params: [] })).rejects.toThrow();
    await expect(wa().send({ to: '+919876543210', template: 'order_placed_cod', params: [''] })).rejects.toThrow();
    await expect(wa().send({ to: '+919876543210', template: 'returning_cod_otp', params: ['1234567890123456'] })).rejects.toThrow();
    await expect(wa().send({ to: '+919876543210', template: 'returning_cod_otp', params: ['619204'], urlSuffix: 'x' })).rejects.toThrow();
    agent.assertNoPendingInterceptors();
  });

  it('timeout, network error, 429 and 5xx → unknown; 4xx → failed with the Meta error code when present', async () => {
    const p = agent.get(GRAPH);
    const m = { to: '+919876543210', template: 'order_placed_cod' as const, params: ['x'] };
    p.intercept({ path: PATH, method: 'POST' }).reply(200, okBody).delay(1000);
    expect(await wa().send(m)).toEqual({ kind: 'unknown' });
    p.intercept({ path: PATH, method: 'POST' }).replyWithError(new Error('ENOTFOUND'));
    expect(await wa().send(m)).toEqual({ kind: 'unknown' });
    p.intercept({ path: PATH, method: 'POST' }).reply(503, {});
    expect(await wa().send(m)).toEqual({ kind: 'unknown' });
    p.intercept({ path: PATH, method: 'POST' }).reply(400, { error: { code: 131042, message: 'Business eligibility payment issue' } });
    expect(await wa().send(m)).toEqual({ kind: 'failed', value: { status: 400, metaCode: 131042 } });
    p.intercept({ path: PATH, method: 'POST' }).reply(401, 'not json');
    expect(await wa().send(m)).toEqual({ kind: 'failed', value: { status: 401, metaCode: null } });
  });

  it('a 200 without messages[0].id is unknown (the send may or may not have happened)', async () => {
    agent.get(GRAPH).intercept({ path: PATH, method: 'POST' }).reply(200, { messaging_product: 'whatsapp' });
    expect(await wa().send({ to: '+919876543210', template: 'order_placed_cod', params: ['x'] })).toEqual({ kind: 'unknown' });
  });
});

describe('MockWhatsApp (WA_ADAPTER=mock, DX:L237-L239)', () => {
  it('records every send in a bounded ring buffer, newest last', async () => {
    const m = new MockWhatsApp(3);
    for (let i = 1; i <= 5; i++) expect(await m.send({ to: '+919876543210', template: 'order_placed_cod', params: [`#${i}`] })).toMatchObject({ kind: 'ok' });
    expect(m.list().map((e) => e.params[0])).toEqual(['#3', '#4', '#5']);
    expect(m.list()[0]).toMatchObject({ to: '+919876543210', template: 'order_placed_cod' });
  });
  it('simulate131042 fails the next send with the billing code, then recovers', async () => {
    const m = new MockWhatsApp();
    m.simulate131042();
    const msg = { to: '+919876543210', template: 'order_placed_cod' as const, params: ['x'] };
    expect(await m.send(msg)).toEqual({ kind: 'failed', value: { status: 400, metaCode: 131042 } });
    expect(await m.send(msg)).toMatchObject({ kind: 'ok' });
  });
  it('validates like the real adapter', async () => {
    await expect(new MockWhatsApp().send({ to: '12', template: 'order_placed_cod', params: ['x'] })).rejects.toThrow();
  });
});
