// Group C staff auth & profile, #21-#25 (API §4.3 L161-L169). The work is in plugins/auth.ts; these handlers
// only parse bodies and shape responses. Roles, CSRF and rate limits come from the manifest via the registry.
import { EmptyBodySchema, StaffLoginBodySchema } from '@bvr/contracts';
import type { Registry } from '../registry.js';
import type { StaffAuth } from '../plugins/auth.js';

export function registerAuthRoutes(routes: Registry, auth: StaffAuth): void {
  routes.register(21, { handler: async (req, reply) => ({ user: await auth.login(StaffLoginBodySchema.parse(req.body), reply) }) });

  routes.register(22, { handler: async (req, reply) => {
    EmptyBodySchema.parse(req.body);
    await auth.refresh(req, reply);
    return { refreshed: true };
  } });

  routes.register(23, { handler: async (req, reply) => {
    EmptyBodySchema.parse(req.body);
    await auth.logout(req.staff!, reply);
    return reply.code(204).send();
  } });

  routes.register(24, { handler: async (req, reply) => auth.changePin(req.staff!, req.body, reply) });

  routes.register(25, { handler: async (req) => auth.me(req.staff!) });
}
