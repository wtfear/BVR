// #84 GET /api/wss/print-agent (API:L230): the device token is checked before the upgrade, so a refusal is a plain
// HTTP envelope. A browser cannot send the Authorization header on a WebSocket, so there is no cross-site path.
import type { FastifyRequest } from 'fastify';
import { ApiError } from '../plugins/errorHandler.js';
import type { Registry } from '../registry.js';
import type { AgentDevice, PrintHub } from '../realtime/printWssHub.js';

export function registerPrintAgentRoute(routes: Registry, hub: PrintHub): void {
  const devices = new WeakMap<FastifyRequest, AgentDevice>();
  routes.register(84, {
    authorize: async (req) => { devices.set(req, await hub.authorize(req.headers.authorization)); },
    handler: () => { throw new ApiError('VALIDATION_ERROR', { details: { reason: 'WEBSOCKET_UPGRADE_REQUIRED' } }); },
    wsHandler: (socket, req) => { hub.attach(socket, devices.get(req)!); },
  });
}
