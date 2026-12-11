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
 * in the file are left alone (archiving is an admin action). Variants are written non-defaults first, so moving
 * the default never trips `uq_one_default_variant_per_item`.
 */
export async function importMenu<DB>(db: Kysely<DB>, input: unknown): Promise<{ categories: number; items: number; variants: number }> {
  const t = parseMenuTemplate(input);
  return db.transaction().execute((trx) => importMenuTx(trx, t));
}

/** importMenu inside a caller's transaction (the dev seed runs it in its own). The input must already be parsed. */
export async function importMenuTx<DB>(trx: Transaction<DB>, t: MenuImportTemplate): Promise<{ categories: number; items: number; variants: number }> {
  let items = 0;
  let variants = 0;
  for (const c of t.categories) {
    const cat = (await sql<{ id: string }>`
      INSERT INTO menu_categories AS x (id, slug, name, name_te, sort_order, is_available)
      VALUES (${uuidv5(`category:${c.slug}`)}::uuid, ${c.slug}, ${c.name}, ${c.name_te ?? null}, ${c.sort_order}, ${c.is_available})
      ON CONFLICT (slug) WHERE slug IS NOT NULL DO UPDATE
        SET name = EXCLUDED.name, name_te = EXCLUDED.name_te, sort_order = EXCLUDED.sort_order, is_available = EXCLUDED.is_available
        WHERE (x.name, x.name_te, x.sort_order, x.is_available) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.name_te, EXCLUDED.sort_order, EXCLUDED.is_available)
      RETURNING id::text`.execute(trx)).rows[0]?.id
      ?? (await sql<{ id: string }>`SELECT id::text FROM menu_categories WHERE slug = ${c.slug}`.execute(trx)).rows[0]!.id;

    for (const i of c.items) {
      const live = i.variants.filter((v) => v.is_available);
      const fromPrice = Math.min(...(live.length > 0 ? live : i.variants).map((v) => v.price_paise));
      const item = (await sql<{ id: string }>`
        INSERT INTO menu_items AS x (id, category_id, sku, name, name_te, description, description_te, price_paise, diet_type,
                                     prep_time_min, packaging_fee_paise, allergens, sort_order, is_available, image_key)
        VALUES (${uuidv5(`item:${i.sku}`)}::uuid, ${cat}::uuid, ${i.sku}, ${i.name}, ${i.name_te ?? null}, ${i.description ?? null},
                ${i.description_te ?? null}, ${fromPrice}, ${i.diet_type}, ${i.prep_time_min}, ${i.packaging_fee_paise},
                ${i.allergens}::text[], ${i.sort_order}, ${i.is_available}, ${i.image_key ?? null})
        ON CONFLICT (sku) WHERE sku IS NOT NULL DO UPDATE
          SET category_id = EXCLUDED.category_id, name = EXCLUDED.name, name_te = EXCLUDED.name_te, description = EXCLUDED.description,
              description_te = EXCLUDED.description_te, price_paise = EXCLUDED.price_paise, diet_type = EXCLUDED.diet_type,
              prep_time_min = EXCLUDED.prep_time_min, packaging_fee_paise = EXCLUDED.packaging_fee_paise, allergens = EXCLUDED.allergens,
              sort_order = EXCLUDED.sort_order, is_available = EXCLUDED.is_available, image_key = EXCLUDED.image_key,
              menu_version = x.menu_version + 1, updated_at = now()
          WHERE (x.category_id, x.name, x.name_te, x.description, x.description_te, x.price_paise, x.diet_type, x.prep_time_min,
                 x.packaging_fee_paise, x.allergens, x.sort_order, x.is_available, x.image_key)
                IS DISTINCT FROM
                (EXCLUDED.category_id, EXCLUDED.name, EXCLUDED.name_te, EXCLUDED.description, EXCLUDED.description_te, EXCLUDED.price_paise,
                 EXCLUDED.diet_type, EXCLUDED.prep_time_min, EXCLUDED.packaging_fee_paise, EXCLUDED.allergens, EXCLUDED.sort_order,
                 EXCLUDED.is_available, EXCLUDED.image_key)
        RETURNING id::text`.execute(trx)).rows[0]?.id
        ?? (await sql<{ id: string }>`SELECT id::text FROM menu_items WHERE sku = ${i.sku}`.execute(trx)).rows[0]!.id;
      items++;

      let variantChanged = false;
      for (const v of [...i.variants].sort((a, b) => Number(a.is_default) - Number(b.is_default))) {
        const r = await sql`
          INSERT INTO menu_item_variants AS x (id, menu_item_id, sku_suffix, label, label_te, price_paise, is_default, sort_order, is_available)
          VALUES (${uuidv5(`variant:${i.sku}:${v.sku_suffix}`)}::uuid, ${item}::uuid, ${v.sku_suffix}, ${v.label}, ${v.label_te ?? null},
                  ${v.price_paise}, ${v.is_default}, ${v.sort_order}, ${v.is_available})
          ON CONFLICT (menu_item_id, sku_suffix) WHERE sku_suffix IS NOT NULL DO UPDATE
            SET label = EXCLUDED.label, label_te = EXCLUDED.label_te, price_paise = EXCLUDED.price_paise, is_default = EXCLUDED.is_default,
                sort_order = EXCLUDED.sort_order, is_available = EXCLUDED.is_available, updated_at = now()
            WHERE (x.label, x.label_te, x.price_paise, x.is_default, x.sort_order, x.is_available)
                  IS DISTINCT FROM (EXCLUDED.label, EXCLUDED.label_te, EXCLUDED.price_paise, EXCLUDED.is_default, EXCLUDED.sort_order, EXCLUDED.is_available)
          RETURNING 1`.execute(trx);
        if (r.rows.length > 0) variantChanged = true;
        variants++;
      }
      // A variant-only change (e.g. the default moved) still invalidates carts priced against the old menu. now() is the
      // transaction start, so an item already bumped by its own upsert above (updated_at = now()) is not bumped twice.
      if (variantChanged) {
        await sql`UPDATE menu_items SET menu_version = menu_version + 1, updated_at = now()
                   WHERE id = ${item}::uuid AND updated_at <> now()`.execute(trx);
      }
    }
  }
  return { categories: t.categories.length, items, variants };
}
