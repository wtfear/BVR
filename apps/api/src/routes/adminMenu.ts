// Admin menu #54-#64 and A-5 (Slice 2.14a, BD-82): API:L213-L217; PRD §3.1, §3.6; BD-53, BD-56.
// Every write takes its locks in one order, category → item → portions, so two edits of a dish queue behind its item
// row and an import cannot lock an edit out. Rows are archived, never deleted: old orders and the menu version need them.
import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { uuidv7 } from 'uuidv7';
import { importMenuTx, inTx, releaseCategoryNames, sql, syncItemPrice, type DB, type Kysely, type Transaction } from '@bvr/db';
import {
  AdminIdParamsSchema, CategoryCreateBodySchema, CategoryPatchBodySchema, ItemCreateBodySchema, ItemPatchBodySchema, MenuImageKeySchema, MenuImportTemplateSchema, MenuRepriceBodySchema, repricePaise,
  VariantCreateBodySchema, VariantPatchBodySchema, type AdminCategory, type AdminItem, type AdminMenuResponse,
} from '@bvr/contracts';
import { runClassA } from '@bvr/fsm';
import type { Registry } from '../registry.js';
import { claimFor, type BridgeDeps } from '../bridge.js';
import { ApiError } from '../plugins/errorHandler.js';
import { isWebp, type ImageStoragePort } from '../adapters/media.js';
import type { StaffEventSink } from '../realtime/staffEvents.js';
import { currentMenuVersion } from '../checkout/catalog.js';
import { assign } from './adminSql.js';

type Trx = Transaction<DB>;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // RT-18b
/** contracts menu.ts MAX_PRICE_PAISE: no single portion above the order cap (PRD:L33–65). */
const MAX_PRICE_PAISE = 500_000;
/** #64: far above a real menu (the PRD template is 10 KB), far below what would stall the server. */
const IMPORT_BODY_LIMIT = 1024 * 1024;

const refuse = (reason: string) => new ApiError('VALIDATION_ERROR', { details: { reason } });
const isUnique = (e: unknown) => (e as { code?: string } | null)?.code === '23505';
const iso = (d: Date | null) => d?.toISOString() ?? null;

export async function adminMenu(db: Kysely<DB> | Trx): Promise<AdminMenuResponse> {
  const cats = (await sql<Omit<AdminCategory, 'archived_at' | 'items'> & { archived_at: Date | null }>`
    SELECT id::text AS id, slug, name, name_te, sort_order, is_available, archived_at FROM menu_categories ORDER BY sort_order, name, id`.execute(db)).rows;
  const items = (await sql<Omit<AdminItem, 'archived_at' | 'variants'> & { archived_at: Date | null }>`
    SELECT id::text AS id, category_id::text AS category_id, sku, name, name_te, description, description_te, diet_type, prep_time_min, packaging_fee_paise,
           allergens, image_url, sort_order, is_available, archived_at, price_paise FROM menu_items ORDER BY sort_order, name, id`.execute(db)).rows;
  const portions = (await sql<Omit<AdminItem['variants'][number], 'archived_at'> & { item: string; archived_at: Date | null }>`
    SELECT menu_item_id::text AS item, id::text AS id, sku_suffix, label, label_te, price_paise, is_default, sort_order, is_available, archived_at
      FROM menu_item_variants ORDER BY sort_order, price_paise, id`.execute(db)).rows;
  const byItem = new Map<string, AdminItem['variants']>(), byCat = new Map<string, AdminItem[]>();
  const push = <T>(m: Map<string, T[]>, k: string, v: T) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
  for (const { item, ...v } of portions) push(byItem, item, { ...v, archived_at: iso(v.archived_at) });
  for (const i of items) push(byCat, i.category_id, { ...i, archived_at: iso(i.archived_at), variants: byItem.get(i.id) ?? [] });
  return { menu_version: await currentMenuVersion(db), categories: cats.map((c) => ({ ...c, archived_at: iso(c.archived_at), items: byCat.get(c.id) ?? [] })) };
}

export function registerAdminMenuRoutes(routes: Registry, d: { db: Kysely<DB>; bridge: BridgeDeps; events: StaffEventSink; media: ImageStoragePort }): void {
  const { db } = d;
  const changed = async (changed_entity: 'CATEGORY' | 'ITEM' | 'VARIANT', entity_id: string, is_available = true) =>
    d.events.publish('MENU_UPDATED', { menu_version: await currentMenuVersion(db), changed_entity, entity_id, is_available });
  const idOf = (req: FastifyRequest) => AdminIdParamsSchema.parse(req.params).id;
  const categoryView = async (id: string) => (await adminMenu(db)).categories.find((c) => c.id === id)!;
  const itemView = async (id: string) => (await adminMenu(db)).categories.flatMap((c) => c.items).find((i) => i.id === id)!;
  const portionView = async (item: string, id: string) => (await itemView(item)).variants.find((v) => v.id === id)!;

  const liveCategory = async (trx: Trx, id: string) => {
    if ((await sql`SELECT 1 FROM menu_categories WHERE id = ${id}::uuid AND archived_at IS NULL FOR SHARE`.execute(trx)).rows.length === 0) throw refuse('CATEGORY_NOT_FOUND');
  };
  const lockItem = async (trx: Trx, id: string) => {
    if ((await sql`SELECT 1 FROM menu_items WHERE id = ${id}::uuid AND archived_at IS NULL FOR UPDATE`.execute(trx)).rows.length === 0) throw new ApiError('NOT_FOUND');
  };
  /** The portion's item is locked first; only then is the portion read. */
  const lockPortion = async (trx: Trx, id: string): Promise<{ item: string; is_default: boolean }> => {
    const of = (await sql<{ item: string }>`SELECT menu_item_id::text AS item FROM menu_item_variants WHERE id = ${id}::uuid`.execute(trx)).rows[0];
    if (!of) throw new ApiError('NOT_FOUND');
    await lockItem(trx, of.item);
    const v = (await sql<{ is_default: boolean }>`SELECT is_default FROM menu_item_variants WHERE id = ${id}::uuid AND archived_at IS NULL`.execute(trx)).rows[0];
    if (!v) throw new ApiError('NOT_FOUND');
    return { item: of.item, is_default: v.is_default };
  };
  /** Prices moved: open carts are priced again (BD-67 b). */
  const bump = async (trx: Trx, item: string) => {
    await syncItemPrice(trx, item);
    await sql`UPDATE menu_items SET menu_version = menu_version + 1, updated_at = now() WHERE id = ${item}::uuid`.execute(trx);
  };
  const clearDefault = (trx: Trx, item: string) => sql`UPDATE menu_item_variants SET is_default = false, updated_at = now() WHERE menu_item_id = ${item}::uuid AND is_default AND archived_at IS NULL`.execute(trx);
  const addPortion = async (trx: Trx, item: string, v: ReturnType<typeof VariantCreateBodySchema.parse>): Promise<string> => {
    const id = uuidv7();
    await sql`INSERT INTO menu_item_variants (id, menu_item_id, label, label_te, price_paise, is_default, sort_order, is_available)
      VALUES (${id}::uuid, ${item}::uuid, ${v.label}, ${v.label_te ?? null}, ${v.price_paise}, ${v.is_default}, ${v.sort_order}, ${v.is_available})`.execute(trx);
    return id;
  };
  const named = async <T>(name: string | undefined, fn: (trx: Trx) => Promise<T>): Promise<T> => {
    try {
      return await inTx(db, async (trx) => {
        if (name !== undefined) await releaseCategoryNames(trx, [name]);
        return fn(trx);
      });
    } catch (e) { if (isUnique(e)) throw refuse('NAME_TAKEN'); throw e; }
  };

  routes.register('A-5', { handler: async (_req, reply) => { void reply.header('cache-control', 'no-store'); return adminMenu(db); } });

  // ---- categories
  routes.register(54, { handler: async (req, reply) => {
    const b = CategoryCreateBodySchema.parse(req.body);
    const id = uuidv7();
    await named(b.name, (trx) => sql`INSERT INTO menu_categories (id, name, name_te, sort_order, is_available) VALUES (${id}::uuid, ${b.name}, ${b.name_te ?? null}, ${b.sort_order}, ${b.is_available})`.execute(trx));
    await changed('CATEGORY', id, b.is_available);
    return reply.code(201).send(await categoryView(id));
  } });
  routes.register(55, { handler: async (req) => {
    const id = idOf(req);
    const b = CategoryPatchBodySchema.parse(req.body);
    const hit = await named(b.name, (trx) => sql`UPDATE menu_categories SET ${assign(b)} WHERE id = ${id}::uuid AND archived_at IS NULL RETURNING 1`.execute(trx));
    if (hit.rows.length === 0) throw new ApiError('NOT_FOUND');
    const c = await categoryView(id);
    await changed('CATEGORY', id, c.is_available);
    return c;
  } });

  // ---- dishes
  routes.register(57, { handler: async (req, reply) => {
    const b = ItemCreateBodySchema.parse(req.body);
    const id = uuidv7();
    await inTx(db, async (trx) => {
      await liveCategory(trx, b.category_id);
      await sql`INSERT INTO menu_items (id, category_id, name, name_te, description, description_te, price_paise, diet_type, prep_time_min, packaging_fee_paise, allergens, sort_order)
        VALUES (${id}::uuid, ${b.category_id}::uuid, ${b.name}, ${b.name_te ?? null}, ${b.description ?? null}, ${b.description_te ?? null}, ${b.variants[0]!.price_paise},
                ${b.diet_type}, ${b.prep_time_min}, ${b.packaging_fee_paise}, ${b.allergens}::text[], ${b.sort_order})`.execute(trx);
      for (const v of b.variants) await addPortion(trx, id, v);
      await syncItemPrice(trx, id);
    });
    await changed('ITEM', id);
    return reply.code(201).send(await itemView(id));
  } });
  routes.register(58, { handler: async (req) => {
    const id = idOf(req);
    const b = ItemPatchBodySchema.parse(req.body);
    await inTx(db, async (trx) => {
      if ((await sql`SELECT 1 FROM menu_items WHERE id = ${id}::uuid AND archived_at IS NULL`.execute(trx)).rows.length === 0) throw new ApiError('NOT_FOUND');
      if (b.category_id !== undefined) await liveCategory(trx, b.category_id);
      await lockItem(trx, id);
      await sql`UPDATE menu_items SET ${assign(b)} WHERE id = ${id}::uuid`.execute(trx);
      await bump(trx, id);
    });
    const i = await itemView(id);
    await changed('ITEM', id, i.is_available);
    return i;
  } });

  // ---- portions
  routes.register(60, { handler: async (req, reply) => {
    const item = idOf(req);
    const b = VariantCreateBodySchema.parse(req.body);
    const id = await inTx(db, async (trx) => {
      await lockItem(trx, item);
      if (b.is_default) await clearDefault(trx, item);
      const v = await addPortion(trx, item, b);
      await bump(trx, item);
      return v;
    });
    await changed('VARIANT', id, b.is_available);
    return reply.code(201).send(await portionView(item, id));
  } });
  routes.register(61, { handler: async (req) => {
    const id = idOf(req);
    const b = VariantPatchBodySchema.parse(req.body);
    const item = await inTx(db, async (trx) => {
      const v = await lockPortion(trx, id);
      if (b.is_default === false && v.is_default) throw refuse('DEFAULT_PORTION'); // make another one the default instead
      if (b.is_default === true) await clearDefault(trx, v.item);
      await sql`UPDATE menu_item_variants SET ${assign(b)}, updated_at = now() WHERE id = ${id}::uuid`.execute(trx);
      await bump(trx, v.item);
      return v.item;
    });
    const v = await portionView(item, id);
    await changed('VARIANT', id, v.is_available);
    return v;
  } });

  // ---- archive. Like "sold out" (BD-76), it does not move menu_version: a cart holding the dish is refused by name.
  for (const [n, entity, table] of [[56, 'CATEGORY', 'menu_categories'], [59, 'ITEM', 'menu_items']] as const) {
    routes.register(n, { handler: async (req, reply) => {
      const id = idOf(req);
      const hit = await sql`UPDATE ${sql.table(table)} SET archived_at = now() WHERE id = ${id}::uuid AND archived_at IS NULL RETURNING 1`.execute(db);
      if (hit.rows.length === 0) throw new ApiError('NOT_FOUND');
      await changed(entity, id, false);
      return reply.code(204).send();
    } });
  }
  routes.register(62, { handler: async (req, reply) => {
    const id = idOf(req);
    await inTx(db, async (trx) => {
      const v = await lockPortion(trx, id);
      if (v.is_default) throw refuse('DEFAULT_PORTION'); // also covers the last portion: it is always the default
      await sql`UPDATE menu_item_variants SET archived_at = now(), updated_at = now() WHERE id = ${id}::uuid`.execute(trx);
      await syncItemPrice(trx, v.item);
    });
    await changed('VARIANT', id, false);
    return reply.code(204).send();
  } });

  // ---- #63
  async function oneFile(req: FastifyRequest): Promise<Buffer> {
    let file: Buffer | null = null;
    try {
      for await (const p of req.parts({ limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0, parts: 1 } })) {
        if (p.type !== 'file' || p.fieldname !== 'file') throw refuse('FILE_FIELD');
        file = await p.toBuffer();
      }
    } catch (e) {
      if ((e as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw new ApiError('PAYLOAD_TOO_LARGE');
      if (e instanceof ApiError) throw e;
      throw refuse('ONE_FILE'); // a second part or a broken body
    }
    if (file === null) throw refuse('ONE_FILE');
    return file;
  }
  routes.register(63, { handler: async (req) => {
    const id = idOf(req);
    const item = (await sql<{ sku: string | null }>`SELECT sku FROM menu_items WHERE id = ${id}::uuid AND archived_at IS NULL`.execute(db)).rows[0];
    if (!item) throw new ApiError('NOT_FOUND');
    const bytes = await oneFile(req);
    if (!isWebp(bytes)) throw new ApiError('UNSUPPORTED_MEDIA_TYPE');
    // BD-53 (a): the item's code; an item made by hand has none and uses its id. The file name sent is never used.
    const byCode = MenuImageKeySchema.safeParse(`menu/${(item.sku ?? '').toLowerCase()}.webp`);
    const key = byCode.success ? byCode.data : `menu/${id}.webp`;
    await d.media.put(key, bytes, 'image/webp');
    // the key stays the same, so the address carries the content's hash: phones and the CDN drop the old photo
    const image_url = `${d.media.publicUrl(key)}?v=${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}`;
    await sql`UPDATE menu_items SET image_key = ${key}, image_url = ${image_url}, updated_at = now() WHERE id = ${id}::uuid`.execute(db);
    await changed('ITEM', id, (await itemView(id)).is_available);
    return { image_url };
  } });

  // ---- #64
  routes.register(64, { bodyLimit: IMPORT_BODY_LIMIT, handler: async (req) => {
    const t = MenuImportTemplateSchema.parse(req.body);
    const res = await runClassA(db, d.bridge.ports, claimFor(req), async (tx) => {
      const n = await importMenuTx(tx.trx, t);
      // BD-120: a photo the file names is shown by the same address rule as an upload; a dish that has a photo keeps it.
      // The import above already holds every item row of the file.
      const photos = t.categories.flatMap((c) => c.items).flatMap((i) => (i.image_key === undefined ? [] : [{ sku: i.sku, key: i.image_key, url: d.media.publicUrl(i.image_key) }]));
      await sql`UPDATE menu_items x SET image_url = f.url, updated_at = now()
                  FROM jsonb_to_recordset(${JSON.stringify(photos)}::jsonb) AS f(sku text, key text, url text)
                 WHERE x.sku = f.sku AND x.image_key = f.key AND x.image_url IS NULL`.execute(tx.trx);
      return { code: 200, body: { categories_upserted: n.categories, items_upserted: n.items, variants_upserted: n.variants, menu_version: await currentMenuVersion(tx.trx) } };
    }).catch((e: unknown) => { throw isUnique(e) ? refuse('NAME_TAKEN') : e; });
    if (!res.replayed) {
      const first = (await sql<{ id: string; is_available: boolean }>`SELECT id::text AS id, is_available FROM menu_categories WHERE slug = ${t.categories[0]!.slug}`.execute(db)).rows[0]!;
      await changed('CATEGORY', first.id, first.is_available); // one event: screens read the whole menu again
    }
    return res.body;
  } });

  // ---- A-29 (BD-141): every live portion of one category, or of the whole menu, by a percentage in one transaction.
  // Class A: a double tap or a retry never raises twice. The Admin previewed against a menu version; if any price
  // moved since (another edit, an import), the change is refused so nothing is raised on a number nobody saw.
  routes.register('A-29', { handler: async (req) => {
    const b = MenuRepriceBodySchema.parse(req.body);
    const res = await runClassA(db, d.bridge.ports, claimFor(req), async (tx) => {
      const trx = tx.trx;
      if (b.category_id !== undefined) await liveCategory(trx, b.category_id);
      // the same order as every other menu write: item rows first (ascending id), then their portions
      const items = (await sql<{ id: string }>`SELECT id::text AS id FROM menu_items
          WHERE archived_at IS NULL AND (${b.category_id ?? null}::uuid IS NULL OR category_id = ${b.category_id ?? null}::uuid)
          ORDER BY id FOR UPDATE`.execute(trx)).rows.map((r) => r.id);
      if ((await currentMenuVersion(trx)) !== b.expected_menu_version) throw new ApiError('VERSION_CONFLICT', { details: { reason: 'MENU_CHANGED' } });
      const portions = (await sql<{ id: string; price_paise: number }>`SELECT id::text AS id, price_paise FROM menu_item_variants
          WHERE menu_item_id = ANY(${items}::uuid[]) AND archived_at IS NULL ORDER BY id`.execute(trx)).rows;
      const next = portions.map((p) => ({ id: p.id, price: repricePaise(p.price_paise, b.percent_bps) })).filter((p, n) => p.price !== portions[n]!.price_paise);
      if (next.some((p) => p.price > MAX_PRICE_PAISE)) throw refuse('PRICE_TOO_HIGH');
      if (next.length > 0) {
        await sql`UPDATE menu_item_variants x SET price_paise = f.price, updated_at = now()
                    FROM jsonb_to_recordset(${JSON.stringify(next)}::jsonb) AS f(id uuid, price int) WHERE x.id = f.id`.execute(trx);
        await syncItemPrice(trx, ...items);
        await sql`UPDATE menu_items SET menu_version = menu_version + 1, updated_at = now() WHERE id = ANY(${items}::uuid[])`.execute(trx);
      }
      return { code: 200, body: { menu_version: await currentMenuVersion(trx), changed: next.length } };
    });
    const body = res.body as { changed: number };
    if (!res.replayed && body.changed > 0) {
      const first = (await sql<{ id: string; is_available: boolean }>`SELECT id::text AS id, is_available FROM menu_categories
          WHERE (${b.category_id ?? null}::uuid IS NULL OR id = ${b.category_id ?? null}::uuid) AND archived_at IS NULL ORDER BY sort_order, id LIMIT 1`.execute(db)).rows[0];
      if (first) await changed('CATEGORY', first.id, first.is_available); // one event: screens read the whole menu again
    }
    return res.body;
  } });
}
