// #85 GET /api/healthz and #86 GET /api/readyz (ROUTE_MANIFEST; API:L231: `200 { status: "ok" }`, error
// SERVICE_UNAVAILABLE). healthz is liveness: the process answers, no dependency checked. readyz is readiness: 503
// from the first instant of the SIGTERM drain (C2:L474), else the database must answer within 1 s.
// Registered through the manifest registry (120/m/IP each).
import { sql, type DB, type Kysely } from '@bvr/db';
import { ApiError } from '../plugins/errorHandler.js';
import type { Registry } from '../registry.js';

export const READY_DB_TIMEOUT_MS = 1000;

export function registerHealthRoutes(routes: Registry, deps: { db: Kysely<DB>; isShuttingDown: () => boolean }): void {
  routes.register(85, { handler: async () => ({ status: 'ok' }) });

  routes.register(86, { handler: async (req) => {
    if (deps.isShuttingDown()) throw new ApiError('SERVICE_UNAVAILABLE');
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        sql`SELECT 1`.execute(deps.db),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('readyz database timeout')), READY_DB_TIMEOUT_MS); }),
      ]);
    } catch (err) {
      req.log.warn({ reason: err instanceof Error ? err.name : typeof err }, 'readyz: database not ready');
      throw new ApiError('SERVICE_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
    }
    return { status: 'ok' };
  } });
}
