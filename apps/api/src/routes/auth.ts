// Group C staff auth & profile, #21-#25 (API §4.3 L161-L169) and staff auth v2 A-13…A-15 (BD-64, BD-08.4). The work is in plugins/auth.ts; these handlers
// only parse bodies and shape responses. Roles, CSRF and rate limits come from the manifest via the registry.
import { ChallengeRefBodySchema, DevicePairBodySchema, EmptyBodySchema, LoginVerifyBodySchema, StaffLoginBodySchema } from '@bvr/contracts';
import { clientIp } from '../plugins/clientIp.js';
import type { Registry } from '../registry.js';
import type { StaffAuth } from '../plugins/auth.js';

export function registerAuthRoutes(routes: Registry, auth: StaffAuth): void {
  // BD-64: a rider gets {user}; the Admin gets {next: 'OTP', challenge_id} and finishes on A-13.
  routes.register(21, { handler: async (req, reply) => {
    const r = await auth.login(StaffLoginBodySchema.parse(req.body), reply);
    return r.kind === 'session' ? { user: r.user } : r.challenge;
  } });

  routes.register('A-13', { handler: async (req, reply) => ({ user: await auth.verify(LoginVerifyBodySchema.parse(req.body), reply) }) });

  routes.register('A-14', { handler: async (req) => {
    await auth.resend(ChallengeRefBodySchema.parse(req.body).challenge_id);
    return { resent: true };
  } });

  routes.register('A-15', { handler: async (req, reply) => ({ user: await auth.pair(DevicePairBodySchema.parse(req.body), clientIp(req), reply) }) });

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
