// Developer routes A-24 and A-25 (DX:L237-L239; BD-08.10). app.ts registers them only outside production and only with
// the mock adapter; production config refuses the mock too. The list shows real PINs of test orders by design.
import type { Registry } from '../registry.js';
import type { MockWhatsApp } from '../adapters/whatsapp.js';

export function registerDevRoutes(routes: Registry, wa: MockWhatsApp): void {
  routes.register('A-24', { handler: async (_req, reply) => {
    void reply.header('cache-control', 'no-store');
    return { messages: wa.list().toReversed().map((m) => ({ at: m.at, to: m.to, template: m.template, params: m.params, message_id: m.messageId })) };
  } });
  routes.register('A-25', { handler: async () => { wa.simulate131042(); return { armed: true }; } });
}
