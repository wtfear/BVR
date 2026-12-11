// Public read routes #1–#3 (API §4.1 L135–L137; Slice 2.6a, BD-67). No customer data, no secrets: the zone list
// leaves out the geometry and the manual-verify flag (admin data).
import type { DB, Kysely } from '@bvr/db';
import type { StoreAvailabilityResponse } from '@bvr/contracts';
import type { Registry } from '../registry.js';
import { activeZones, publicMenu, storeNow } from '../checkout/catalog.js';

export function registerStoreRoutes(routes: Registry, deps: { db: Kysely<DB>; now: () => number }): void {
  const { db } = deps;

  routes.register(1, { handler: async (): Promise<StoreAvailabilityResponse> => {
    const s = await storeNow(db, deps.now());
    return {
      state: s.state, checkout_allowed: s.checkoutAllowed,
      ...(!s.checkoutAllowed && s.nextOpenIst ? { next_open_ist: s.nextOpenIst } : {}),
      ...(s.override ? { active_override: { mode: s.override.mode, expires_at: s.override.expiresAt.toISOString() } } : {}),
    };
  } });

  routes.register(2, { handler: async () => publicMenu(db) });

  routes.register(3, { handler: async () => ({
    zones: (await activeZones(db)).map((z) => ({
      id: z.id, name: z.name, zone_type: z.zone_type, delivery_fee_paise: z.delivery_fee_paise, min_order_value_paise: z.min_order_value_paise,
      free_delivery_above_paise: z.free_delivery_above_paise, est_delivery_min: z.est_delivery_min,
    })),
  }) });
}
