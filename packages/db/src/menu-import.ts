// Menu import (PRD §3.6 L173–261, Universal Variant Rule L121–124, BD-51). Runtime code: used by `seed:menu`, the
// dev seed and the Slice 2 Admin Bulk Import (route #64) alike, so there is one upsert. Moved out of seed.ts so
// apps/api can import it without touching the dev-only seed module (tools/test/seed-isolation.test.mjs).
// Validation is the strict contracts schema; the file path is always explicit (no default fixture at runtime).
import { readFileSync } from 'node:fs';
import { sql, type Kysely, type Transaction } from 'kysely';
import { MenuImportTemplateSchema, type MenuImportTemplate } from '@bvr/contracts';
import { uuidv5 } from './uuidv5.js';

export class MenuImportError extends Error {
  constructor(readonly issues: string[]) {
    super(`menu import refused: ${issues.slice(0, 5).join('; ')}`);
    this.name = 'MenuImportError';
  }
}

export function parseMenuTemplate(input: unknown): MenuImportTemplate {
  const r = MenuImportTemplateSchema.safeParse(input);
  if (!r.success) throw new MenuImportError(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  return r.data;
}

export function readMenuTemplate(file: URL | string): MenuImportTemplate {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new MenuImportError([`file: ${(e as Error).message}`]);
  }
  return parseMenuTemplate(raw);
}

/**
 * Upserts a menu file in ONE transaction, matching existing rows by their natural keys (category slug, item sku,
 * variant sku_suffix within the item) so rows an admin created keep their ids. New rows get UUIDv5 ids. A changed
 * item bumps its `menu_version` and re-syncs `price_paise` to its cheapest available variant (PRD:L124). Rows not
 * in the file are left alone; an archived row the file names is live again (BD-82). Another default portion gives way
 * to the file's first, so `uq_one_default_variant_per_item` never trips. An uploaded photo is kept.
 * Rows are written in key order, whatever the file's order, so two imports queue instead of locking each other out.
 */
export async function importMenu<DB>(db: Kysely<DB>, input: unknown): Promise<{ categories: number; items: number; variants: number }> {
  const t = parseMenuTemplate(input);
  return db.transaction().execute((trx) => importMenuTx(trx, t));
}

/** The "starts at" price: the cheapest portion on sale, else the cheapest one kept (PRD:L124). The caller holds the items' row locks. */
export async function syncItemPrice<DB>(trx: Transaction<DB>, ...itemIds: string[]): Promise<void> {
  await sql`UPDATE menu_items i SET price_paise = p.price
              FROM (SELECT menu_item_id, COALESCE(min(price_paise) FILTER (WHERE is_available), min(price_paise)) AS price
                      FROM menu_item_variants WHERE menu_item_id = ANY(${itemIds}::uuid[]) AND archived_at IS NULL GROUP BY menu_item_id) p
             WHERE i.id = p.menu_item_id AND i.price_paise <> p.price`.execute(trx);
}

/**
 * Category names are unique, archived ones included. A name only an archived category holds is free to use again: the
 * old row keeps it with a mark. `keep` = slugs the caller is about to bring back under their own name.
 */
export async function releaseCategoryNames<DB>(trx: Transaction<DB>, names: string[], keep: string[] = []): Promise<void> {
  await sql`UPDATE menu_categories SET name = name || ' (archived ' || id::text || ')'
             WHERE name = ANY(${names}::text[]) AND archived_at IS NOT NULL AND (slug IS NULL OR slug <> ALL(${keep}::text[]))`.execute(trx);
}

/**
 * importMenu inside a caller's transaction (the dev seed runs it in its own). The input must already be parsed.
 * One statement per level, not per row: the menu rows stay locked only for a moment, however long the menu is.
 */
export async function importMenuTx<DB>(trx: Transaction<DB>, t: MenuImportTemplate): Promise<{ categories: number; items: number; variants: number }> {
  const categories = t.categories.map(({ items: _items, ...c }) => ({ ...c, id: uuidv5(`category:${c.slug}`) }));
  const items = t.categories.flatMap((c) => c.items.map(({ variants: v, ...i }) => {
    const live = v.filter((x) => x.is_available);
    return { ...i, id: uuidv5(`item:${i.sku}`), slug: c.slug, price_paise: Math.min(...(live.length > 0 ? live : v).map((x) => x.price_paise)) };
  }));
  const variants = t.categories.flatMap((c) => c.items.flatMap((i) => i.variants.map((v) => ({ ...v, id: uuidv5(`variant:${i.sku}:${v.sku_suffix}`), sku: i.sku }))));
  const file = {
    items: sql`jsonb_to_recordset(${JSON.stringify(items)}::jsonb) AS f(id uuid, slug text, sku text, name text, name_te text, description text, description_te text, price_paise int,
      diet_type text, prep_time_min int, packaging_fee_paise int, allergens text[], sort_order int, is_available boolean, image_key text)`,
    variants: sql`jsonb_to_recordset(${JSON.stringify(variants)}::jsonb) AS f(id uuid, sku text, sku_suffix text, label text, label_te text, price_paise int, is_default boolean,
      sort_order int, is_available boolean)`,
  };

  await releaseCategoryNames(trx, t.categories.map((c) => c.name), t.categories.map((c) => c.slug));
  await sql`
    INSERT INTO menu_categories AS x (id, slug, name, name_te, sort_order, is_available)
    SELECT f.id, f.slug, f.name, f.name_te, f.sort_order, f.is_available
      FROM jsonb_to_recordset(${JSON.stringify(categories)}::jsonb) AS f(id uuid, slug text, name text, name_te text, sort_order int, is_available boolean) ORDER BY f.slug
    ON CONFLICT (slug) WHERE slug IS NOT NULL DO UPDATE
      SET name = EXCLUDED.name, name_te = EXCLUDED.name_te, sort_order = EXCLUDED.sort_order, is_available = EXCLUDED.is_available, archived_at = NULL
      WHERE (x.name, x.name_te, x.sort_order, x.is_available, x.archived_at) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.name_te, EXCLUDED.sort_order, EXCLUDED.is_available, NULL)`.execute(trx);

  const photo = sql`CASE WHEN x.image_url IS NULL THEN COALESCE(EXCLUDED.image_key, x.image_key) ELSE x.image_key END`;
  await sql`
    INSERT INTO menu_items AS x (id, category_id, sku, name, name_te, description, description_te, price_paise, diet_type,
                                 prep_time_min, packaging_fee_paise, allergens, sort_order, is_available, image_key)
    SELECT f.id, c.id, f.sku, f.name, f.name_te, f.description, f.description_te, f.price_paise, f.diet_type,
           f.prep_time_min, f.packaging_fee_paise, f.allergens, f.sort_order, f.is_available, f.image_key
      FROM ${file.items} JOIN menu_categories c ON c.slug = f.slug ORDER BY f.sku
    ON CONFLICT (sku) WHERE sku IS NOT NULL DO UPDATE
      SET category_id = EXCLUDED.category_id, name = EXCLUDED.name, name_te = EXCLUDED.name_te, description = EXCLUDED.description,
          description_te = EXCLUDED.description_te, diet_type = EXCLUDED.diet_type, prep_time_min = EXCLUDED.prep_time_min,
          packaging_fee_paise = EXCLUDED.packaging_fee_paise, allergens = EXCLUDED.allergens, sort_order = EXCLUDED.sort_order,
          is_available = EXCLUDED.is_available, image_key = ${photo}, archived_at = NULL, menu_version = x.menu_version + 1, updated_at = now()
      WHERE (x.category_id, x.name, x.name_te, x.description, x.description_te, x.diet_type, x.prep_time_min,
             x.packaging_fee_paise, x.allergens, x.sort_order, x.is_available, x.image_key, x.archived_at)
            IS DISTINCT FROM
            (EXCLUDED.category_id, EXCLUDED.name, EXCLUDED.name_te, EXCLUDED.description, EXCLUDED.description_te, EXCLUDED.diet_type, EXCLUDED.prep_time_min,
             EXCLUDED.packaging_fee_paise, EXCLUDED.allergens, EXCLUDED.sort_order, EXCLUDED.is_available, ${photo}, NULL)`.execute(trx);

  // every item row of the file is locked by now, so its portions cannot move underneath
  const unset = await sql<{ item: string }>`
    UPDATE menu_item_variants x SET is_default = false, updated_at = now()
      FROM ${file.variants} JOIN menu_items i ON i.sku = f.sku
     WHERE x.menu_item_id = i.id AND f.is_default AND x.is_default AND x.archived_at IS NULL AND x.sku_suffix IS DISTINCT FROM f.sku_suffix
    RETURNING x.menu_item_id::text AS item`.execute(trx);
  const written = await sql<{ item: string }>`
    INSERT INTO menu_item_variants AS x (id, menu_item_id, sku_suffix, label, label_te, price_paise, is_default, sort_order, is_available)
    SELECT f.id, i.id, f.sku_suffix, f.label, f.label_te, f.price_paise, f.is_default, f.sort_order, f.is_available
      FROM ${file.variants} JOIN menu_items i ON i.sku = f.sku ORDER BY f.sku, f.sku_suffix
    ON CONFLICT (menu_item_id, sku_suffix) WHERE sku_suffix IS NOT NULL DO UPDATE
      SET label = EXCLUDED.label, label_te = EXCLUDED.label_te, price_paise = EXCLUDED.price_paise, is_default = EXCLUDED.is_default,
          sort_order = EXCLUDED.sort_order, is_available = EXCLUDED.is_available, archived_at = NULL, updated_at = now()
      WHERE (x.label, x.label_te, x.price_paise, x.is_default, x.sort_order, x.is_available, x.archived_at)
            IS DISTINCT FROM (EXCLUDED.label, EXCLUDED.label_te, EXCLUDED.price_paise, EXCLUDED.is_default, EXCLUDED.sort_order, EXCLUDED.is_available, NULL)
    RETURNING x.menu_item_id::text AS item`.execute(trx);

  const ids = (await sql<{ id: string }>`SELECT id::text AS id FROM menu_items WHERE sku = ANY(${items.map((i) => i.sku)}::text[])`.execute(trx)).rows.map((r) => r.id);
  await syncItemPrice(trx, ...ids); // portions the file does not name count too
  // A variant-only change (e.g. the default moved) still invalidates carts priced against the old menu. now() is the
  // transaction start, so an item already bumped by its own upsert above (updated_at = now()) is not bumped twice.
  const touched = [...new Set([...unset.rows, ...written.rows].map((r) => r.item))];
  await sql`UPDATE menu_items SET menu_version = menu_version + 1, updated_at = now() WHERE id = ANY(${touched}::uuid[]) AND updated_at <> now()`.execute(trx);
  return { categories: categories.length, items: items.length, variants: variants.length };
}
