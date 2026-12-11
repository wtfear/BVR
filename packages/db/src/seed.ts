// Slice 1.12 — deterministic, idempotent DEV seed (DX §5.3 L218–232, BD-30, BD-51) and the `seed:menu` import
// (PRD §3.6 L173–261, Universal Variant Rule L121–124).
// Idempotent: every write is `INSERT … ON CONFLICT DO UPDATE … WHERE <row differs>`, so a second run touches no
// row (identical row hashes). Ids are UUIDv5 under the DX namespace. `pin_hash` is written on insert only:
// Argon2id uses a random salt, so re-hashing would change rows every run and reset changed PINs (BD-30).
// DEV ONLY: the CLI refuses any non-loopback target and NODE_ENV=production (assertSeedTarget), because the
// seed creates staff accounts with the public dev PIN 123456.
import { argon2Sync, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql, type Kysely, type Transaction } from 'kysely';
import { MenuImportTemplateSchema, RadiusZoneGeojsonSchema, type MenuImportTemplate } from '@bvr/contracts';

export const SEED_NAMESPACE = 'b9a7f310-7c4d-5e1a-9a11-000000000001'; // DX:L220
export const DEV_PIN = '123456'; // DX:L223
export const MENU_TEMPLATE_URL = new URL('../seed/menu_import_template.json', import.meta.url);

// ------------------------------------------------------------------------------------------------ ids & PINs

/** RFC 4122 §4.3 name-based UUID (SHA-1, version 5). */
export function uuidv5(name: string, namespace: string = SEED_NAMESPACE): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  if (ns.length !== 16) throw new Error('uuidv5: bad namespace');
  const d = createHash('sha1').update(Buffer.concat([ns, Buffer.from(name, 'utf8')])).digest().subarray(0, 16);
  d[6] = (d[6]! & 0x0f) | 0x50;
  d[8] = (d[8]! & 0x3f) | 0x80;
  const h = d.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** C2:L576 Argon2id parameters (m = 19456 KiB, t = 2, p = 1), 32-byte tag, 16-byte salt. */
const ARGON = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 } as const;
const PHC_RE = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/;
const b64 = (b: Buffer): string => b.toString('base64').replace(/=+$/, '');

/** A PIN as an Argon2id PHC string (BD-30). */
export function hashPin(pin: string): string {
  const salt = randomBytes(16);
  const tag = argon2Sync('argon2id', { message: pin, nonce: salt, ...ARGON });
  return `$argon2id$v=19$m=${ARGON.memory},t=${ARGON.passes},p=${ARGON.parallelism}$${b64(salt)}$${b64(tag)}`;
}

/**
 * Checks a PIN against a PHC string made by hashPin. Only the C2 parameters are accepted: a stored string with
 * other parameters is refused rather than recomputed (a huge `m` would otherwise be a memory-exhaustion lever).
 */
export function verifyPinPhc(pin: string, phc: string): boolean {
  const m = PHC_RE.exec(phc);
  if (!m || Number(m[1]) !== ARGON.memory || Number(m[2]) !== ARGON.passes || Number(m[3]) !== ARGON.parallelism) return false;
  const tag = argon2Sync('argon2id', { message: pin, nonce: Buffer.from(m[4]!, 'base64'), ...ARGON });
  const want = Buffer.from(m[5]!, 'base64');
  return want.length === tag.length && timingSafeEqual(tag, want);
}

// ------------------------------------------------------------------------------------------------ target guard

export class SeedTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeedTargetError';
  }
}

/** The seed runs only against a loopback database and never with NODE_ENV=production (BD-51). */
export function assertSeedTarget(url: string, env: Record<string, string | undefined>): void {
  if (env['NODE_ENV'] === 'production') throw new SeedTargetError('refusing to seed with NODE_ENV=production');
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new SeedTargetError('refusing to seed: the database URL does not parse');
  }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) throw new SeedTargetError(`refusing to seed non-loopback host ${host}`);
}

// ------------------------------------------------------------------------------------------------ menu import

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

export function readMenuTemplate(file: URL | string = MENU_TEMPLATE_URL): MenuImportTemplate {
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

async function importMenuTx<DB>(trx: Transaction<DB>, t: MenuImportTemplate): Promise<{ categories: number; items: number; variants: number }> {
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

// ------------------------------------------------------------------------------------------------ dev seed

export const ZONE_ID = uuidv5('zone:nalgonda-town-core');
const STAFF = [
  ['+919000000001', 'Owner Admin', 'ADMIN', false],
  ['+919000000002', 'Counter ST-13', 'COUNTER', false],
  ['+919000000003', 'Kitchen ST-A18', 'KOT', false],
  ['+919000000004', 'Ravi Rider', 'DELIVERY_BOY', true],
  ['+919000000005', 'Suresh Rider', 'DELIVERY_BOY', false],
] as const;
const SLOTS = [['lunch', '11:30', '15:30'], ['dinner', '18:30', '00:30']] as const; // DX:L222 (dinner crosses midnight)
const RETURNING_ADDRESS = {
  id: uuidv5('address:+919848000002:home'), label: 'Home', house_no: '4-2-118', colony_or_street: 'Prakasham Bazar',
  landmark: 'Near Clock Tower', area_tag: 'Prakasham Bazar', zone_id: ZONE_ID,
} as const;

/**
 * Seeds the DX §5.3 dev data: zone, schedules, kitchen mode, staff, customers and the PRD menu template.
 * One transaction; safe to run any number of times. Call only through the CLI (which checks the target).
 */
export async function seedDev<DB>(db: Kysely<DB>, menu: unknown = readMenuTemplate()): Promise<void> {
  const t = parseMenuTemplate(menu);
  await db.transaction().execute(async (trx) => {
    // Shivaji Statue 17.0575 N, 79.2684 E; RFC 7946 order is [lng, lat]. The shape is BD-51(b), checked by the
    // shared contracts schema so the seed can never write a zone that Slice 2 would refuse.
    const geo = RadiusZoneGeojsonSchema.parse({ type: 'Feature', geometry: { type: 'Point', coordinates: [79.2684, 17.0575] }, properties: { radius_m: 5000 } });
    await sql`
      INSERT INTO delivery_zones AS x (id, name, zone_type, geojson, delivery_fee_paise, min_order_value_paise, free_delivery_above_paise, est_delivery_min, is_active)
      VALUES (${ZONE_ID}::uuid, 'Nalgonda Town Core', 'RADIUS', ${JSON.stringify(geo)}::jsonb, 2500, 14900, 39900, 20, true)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, zone_type = EXCLUDED.zone_type, geojson = EXCLUDED.geojson,
        delivery_fee_paise = EXCLUDED.delivery_fee_paise, min_order_value_paise = EXCLUDED.min_order_value_paise,
        free_delivery_above_paise = EXCLUDED.free_delivery_above_paise, est_delivery_min = EXCLUDED.est_delivery_min,
        is_active = EXCLUDED.is_active, updated_at = now()
      WHERE (x.name, x.zone_type, x.geojson, x.delivery_fee_paise, x.min_order_value_paise, x.free_delivery_above_paise, x.est_delivery_min, x.is_active)
            IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.zone_type, EXCLUDED.geojson, EXCLUDED.delivery_fee_paise, EXCLUDED.min_order_value_paise,
                              EXCLUDED.free_delivery_above_paise, EXCLUDED.est_delivery_min, EXCLUDED.is_active)`.execute(trx);

    for (let day = 0; day < 7; day++) {
      for (const [slot, open, close] of SLOTS) {
        await sql`
          INSERT INTO store_schedules AS x (id, day_of_week, open_time_ist, close_time_ist, last_order_cutoff_min, is_active)
          VALUES (${uuidv5(`schedule:${day}:${slot}`)}::uuid, ${day}, ${open}::time, ${close}::time, 15, true)
          ON CONFLICT (id) DO UPDATE SET day_of_week = EXCLUDED.day_of_week, open_time_ist = EXCLUDED.open_time_ist,
            close_time_ist = EXCLUDED.close_time_ist, last_order_cutoff_min = EXCLUDED.last_order_cutoff_min, is_active = EXCLUDED.is_active
          WHERE (x.day_of_week, x.open_time_ist, x.close_time_ist, x.last_order_cutoff_min, x.is_active)
                IS DISTINCT FROM (EXCLUDED.day_of_week, EXCLUDED.open_time_ist, EXCLUDED.close_time_ist, EXCLUDED.last_order_cutoff_min, EXCLUDED.is_active)`.execute(trx);
      }
    }

    const kitchen = { mode: 'PRINTER_KOT', kot_print_sla_sec: 90, kot_reprint_max_age_min: 15 };
    await sql`
      INSERT INTO store_settings AS x (key, value_json) VALUES ('kitchen_mode', ${JSON.stringify(kitchen)}::jsonb)
      ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = now()
      WHERE x.value_json IS DISTINCT FROM EXCLUDED.value_json`.execute(trx);

    for (const [phone, name, role, onDuty] of STAFF) {
      // pin_hash only on INSERT (BD-30): a re-seed never re-hashes or resets a PIN.
      await sql`
        INSERT INTO staff_users AS x (id, name, phone_e164, role, pin_hash, is_active, is_on_duty)
        VALUES (${uuidv5(`staff:${phone}`)}::uuid, ${name}, ${phone}, ${role}, ${hashPin(DEV_PIN)}, true, ${onDuty})
        ON CONFLICT (phone_e164) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role, is_active = EXCLUDED.is_active, is_on_duty = EXCLUDED.is_on_duty
        WHERE (x.name, x.role, x.is_active, x.is_on_duty) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.role, EXCLUDED.is_active, EXCLUDED.is_on_duty)`.execute(trx);
    }

    const customers = [
      ['+919848000001', 'First-Timer', 0, []],
      ['+919848000002', 'Returning Customer', 3, [RETURNING_ADDRESS]],
    ] as const;
    for (const [phone, name, delivered, addresses] of customers) {
      await sql`
        INSERT INTO customers AS x (id, phone_e164, name, delivered_orders_count, is_blocked, saved_addresses_json)
        VALUES (${uuidv5(`customer:${phone}`)}::uuid, ${phone}, ${name}, ${delivered}, false, ${JSON.stringify(addresses)}::jsonb)
        ON CONFLICT (phone_e164) DO UPDATE SET name = EXCLUDED.name, delivered_orders_count = EXCLUDED.delivered_orders_count,
          is_blocked = EXCLUDED.is_blocked, saved_addresses_json = EXCLUDED.saved_addresses_json, updated_at = now()
        WHERE (x.name, x.delivered_orders_count, x.is_blocked, x.saved_addresses_json)
              IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.delivered_orders_count, EXCLUDED.is_blocked, EXCLUDED.saved_addresses_json)`.execute(trx);
    }

    await importMenuTx(trx, t);
  });
}
