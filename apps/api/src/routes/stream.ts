// #83 GET /api/sse/stream?channel= (API:L229). The registry has checked the staff session; the channel must be one
// of the caller's own portals. Everything is refused as a plain HTTP envelope before the stream starts.
import { SseStreamQuerySchema } from '@bvr/contracts';
import { ReplayInputError, checkEventSeq } from '@bvr/db';
import { ApiError } from '../plugins/errorHandler.js';
import type { Registry } from '../registry.js';
import { CHANNEL_ROLES, type SseHub } from '../realtime/sseHub.js';

function lastEventId(h: string | string[] | undefined): string | null {
  if (h === undefined) return null;
  try {
    return checkEventSeq(String(h));
  } catch (e) {
    if (e instanceof ReplayInputError) throw new ApiError('VALIDATION_ERROR', { details: { fields: ['Last-Event-ID'] } });
    throw e;
  }
}

export function registerStreamRoute(routes: Registry, hub: SseHub): void {
  routes.register(83, {
    handler: async (req, reply) => {
      const { channel } = SseStreamQuerySchema.parse(req.query);
      const who = req.staff!;
      if (!CHANNEL_ROLES[channel].includes(who.role)) throw new ApiError('FORBIDDEN_ROLE');
      await hub.open(who, channel, lastEventId(req.headers['last-event-id']), reply);
    },
  });
}
