// Adapter selection (DX:L104-L105, BD-65): mocks in dev, real adapters when configured; the app exposes them.
import { describe, it, expect, afterEach } from 'vitest';
import { MockAgent } from 'undici';
import { buildAdapters } from '../src/adapters/index.js';
import { MockCashfree } from '../src/adapters/cashfree.js';
import { MockWhatsApp, META_GRAPH_VERSION } from '../src/adapters/whatsapp.js';
import { devConfig, testApp } from './support/app.js';

let agent: MockAgent | undefined;
afterEach(async () => { await agent?.close(); agent = undefined; });

describe('buildAdapters', () => {
  it('dev config → the mocks', () => {
    const a = buildAdapters(devConfig());
    expect(a.cashfree).toBeInstanceOf(MockCashfree);
    expect(a.whatsapp).toBeInstanceOf(MockWhatsApp);
  });

  it('real adapters use the configured sandbox, API version, credentials and phone number id', async () => {
    agent = new MockAgent(); agent.disableNetConnect();
    const c = devConfig({ CASHFREE_ADAPTER: 'cashfree', WA_ADAPTER: 'meta', CASHFREE_API_VERSION: '2026-01-01', META_WA_PHONE_NUMBER_ID: '555' });
    const a = buildAdapters(c, { dispatcher: agent, timeoutMs: 200 });
    expect(a.cashfree).not.toBeInstanceOf(MockCashfree);
    let cfHeaders: Record<string, string> = {};
    agent.get('https://sandbox.cashfree.com').intercept({ path: '/pg/orders/X-1', method: 'GET' })
      .reply((o) => { cfHeaders = o.headers as Record<string, string>; return { statusCode: 200, data: { order_id: 'X-1', order_status: 'ACTIVE' } }; });
    expect(await a.cashfree.getOrder('X-1')).toMatchObject({ kind: 'ok' });
    expect(cfHeaders['x-api-version']).toBe('2026-01-01');
    expect(cfHeaders['x-client-id']).toBe(c.CASHFREE_CLIENT_ID);
    agent.get('https://graph.facebook.com').intercept({ path: `/${META_GRAPH_VERSION}/555/messages`, method: 'POST' })
      .reply(200, { messages: [{ id: 'wamid.1' }] });
    expect(await a.whatsapp.send({ to: '+919876543210', template: 'order_placed_cod', params: ['x'] })).toEqual({ kind: 'ok', value: { messageId: 'wamid.1' } });
  });

  it('the app decorates `adapters`, and a test can inject its own', async () => {
    const cashfree = new MockCashfree();
    const t = await testApp({ adapters: { ...buildAdapters(devConfig()), cashfree } });
    try {
      expect(t.app.adapters.cashfree).toBe(cashfree);
    } finally { await t.app.close(); }
    const d = await testApp();
    try { expect(d.app.adapters.whatsapp).toBeInstanceOf(MockWhatsApp); } finally { await d.app.close(); }
  });
});
