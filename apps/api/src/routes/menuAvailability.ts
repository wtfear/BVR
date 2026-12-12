// Sold-out switches #37-#39 for the Counter, kitchen and Admin (Slice 2.10, BD-76): API:L186-L188; PRD §3.2, §3.5.
// menu_version is not moved: it guards prices (BD-67b), and an unrelated checkout must not be refused because one dish
// ran out. A cart holding the dish is refused by its own stock check. The menu is read live, so there is no cache to clear.
import { sql, type DB, type Kysely } from '@bvr/db';
import { AvailabilityBodySchema, MenuEntityParamsSchema } from '@bvr/contracts';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';
import type { StaffEventSink } from '../realtime/staffEvents.js';
import { currentMenuVersion } from '../checkout/catalog.js';

const SWITCHES = [
  [37, 'ITEM', 'menu_items'],
  [38, 'VARIANT', 'menu_item_variants'],
  [39, 'CATEGORY', 'menu_categories'],
] as const;

export function registerMenuAvailabilityRoutes(routes: Registry, deps: { db: Kysely<DB>; events: StaffEventSink }): void {
  const { db, events } = deps;
  for (const [n, entity, table] of SWITCHES) {
    routes.register(n, { handler: async (req) => {
      const { id } = MenuEntityParamsSchema.parse(req.params);
      const { is_available } = AvailabilityBodySchema.parse(req.body);
      const hit = await sql`UPDATE ${sql.table(table)} SET is_available = ${is_available} WHERE id = ${id}::uuid AND archived_at IS NULL RETURNING 1`.execute(db);
      if (hit.rows.length === 0) throw new ApiError('NOT_FOUND');
      const menu_version = await currentMenuVersion(db);
      events.publish('MENU_UPDATED', { menu_version, changed_entity: entity, entity_id: id, is_available });
      return { id, is_available, menu_version };
    } });
  }
}
