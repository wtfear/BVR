// Slice 1.12 — deterministic idempotent dev seed on live PG16 (DX §5.3 L218–232, BD-30, BD-51) and the
// `seed:menu` import (PRD §3.6, Universal Variant Rule PRD:L121–124). Runs as app_migrator, like the CLI.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type pg from 'pg';
import { readFileSync } from 'node:fs';
import { AddressRecordSchema, type MenuImportTemplate } from '@bvr/contracts';
import type { Kysely } from 'kysely';
import { migrate } from '../src/migrate.js';
import { createKysely } from '../src/pools.js';
import type { DB } from '../src/schema.js';
import { seedDev, uuidv5, verifyPinPhc, DEV_PIN } from '../src/seed.js';
import { importMenu, MenuImportError } from '../src/index.js';
import { createTestDb, adminQuery, type TestDb } from './support/pg16.js';

let tdb: TestDb;
let mig: Kysely<DB>;
beforeAll(async () => {
  tdb = await createTestDb();
  await migrate({ connectionString: tdb.url('app_migrator') });
  mig = createKysely<DB>('migrator', tdb.url('app_migrator'));
  await seedDev(mig);
});
afterAll(async () => { await mig?.destroy(); await tdb?.drop(); });

const q = <R extends pg.QueryResultRow>(text: string, values: unknown[] = []) => adminQuery<R>(tdb, text, values);
const rows = async <R extends pg.QueryResultRow>(text: string, values: unknown[] = []) => (await q<R>(text, values)).rows;
const template = (): MenuImportTemplate => JSON.parse(readFileSync(new URL('../seed/menu_import_template.json', import.meta.url), 'utf8')) as MenuImportTemplate;
const SEEDED = ['delivery_zones', 'store_schedules', 'store_settings', 'staff_users', 'customers', 'menu_categories', 'menu_items', 'menu_item_variants'];
/** md5 of every row of every seeded table, in key order: equal ⇔ the seed changed nothing. */
async function fingerprint(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of SEEDED) {
    const key = t === 'store_settings' ? 'key' : 'id';
    out[t] = (await rows<{ h: string }>(`SELECT md5(COALESCE(string_agg(md5(x::text), ',' ORDER BY x.${key}), '')) AS h FROM ${t} x`))[0]!.h;
    // xmin = the transaction that last wrote the row: unchanged ⇔ the row was not rewritten at all (no dead tuples)
    out[`${t}.xmin`] = (await rows<{ h: string }>(`SELECT md5(COALESCE(string_agg(x.xmin::text, ',' ORDER BY x.${key}), '')) AS h FROM ${t} x`))[0]!.h;
  }
  return out;
}

describe('dev seed contents (DX §5.3)', () => {
  it('delivery zone: Nalgonda Town Core, 5 km RADIUS around the Shivaji Statue, DX fees', async () => {
    expect(await rows(`SELECT id, name, zone_type, geojson, delivery_fee_paise, min_order_value_paise, free_delivery_above_paise, est_delivery_min, is_active FROM delivery_zones`)).toEqual([{
      id: uuidv5('zone:nalgonda-town-core'), name: 'Nalgonda Town Core', zone_type: 'RADIUS',
      geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [79.2684, 17.0575] }, properties: { radius_m: 5000 } },
      delivery_fee_paise: 2500, min_order_value_paise: 14900, free_delivery_above_paise: 39900, est_delivery_min: 20, is_active: true,
    }]);
  });

  it('store schedules: lunch 11:30–15:30 and dinner 18:30–00:30 (crosses midnight) every day, 15 min cutoff', async () => {
    const s = await rows<{ day_of_week: number; open_time_ist: string; close_time_ist: string; crosses_midnight: boolean; last_order_cutoff_min: number }>(
      `SELECT day_of_week, open_time_ist::text, close_time_ist::text, crosses_midnight, last_order_cutoff_min FROM store_schedules ORDER BY day_of_week, open_time_ist`);
    expect(s).toHaveLength(14);
    for (let d = 0; d < 7; d++) {
      expect(s[2 * d]).toEqual({ day_of_week: d, open_time_ist: '11:30:00', close_time_ist: '15:30:00', crosses_midnight: false, last_order_cutoff_min: 15 });
      expect(s[2 * d + 1]).toEqual({ day_of_week: d, open_time_ist: '18:30:00', close_time_ist: '00:30:00', crosses_midnight: true, last_order_cutoff_min: 15 });
    }
  });

  it('kitchen mode is PRINTER_KOT with the DX SLA values; migration-seeded settings are untouched', async () => {
    expect(await rows(`SELECT value_json FROM store_settings WHERE key = 'kitchen_mode'`)).toEqual([{ value_json: { mode: 'PRINTER_KOT', kot_print_sla_sec: 90, kot_reprint_max_age_min: 15 } }]);
    expect((await rows(`SELECT key FROM store_settings ORDER BY key`)).map((r) => r['key'])).toEqual(['kitchen_mode', 'merchant_legal', 'pricing_defaults', 'tax_config']);
  });

  it('staff: the five DX accounts, Argon2id PHC PIN 123456, riders on/off duty', async () => {
    const s = await rows<{ phone_e164: string; name: string; role: string; is_on_duty: boolean; is_active: boolean; pin_hash: string; id: string }>(
      `SELECT id, phone_e164, name, role, is_on_duty, is_active, pin_hash FROM staff_users ORDER BY phone_e164`);
    expect(s.map(({ phone_e164, name, role, is_on_duty }) => [phone_e164, name, role, is_on_duty])).toEqual([
      ['+919000000001', 'Owner Admin', 'ADMIN', false],
      ['+919000000002', 'Counter ST-13', 'COUNTER', false],
      ['+919000000003', 'Kitchen ST-A18', 'KOT', false],
      ['+919000000004', 'Ravi Rider', 'DELIVERY_BOY', true],
      ['+919000000005', 'Suresh Rider', 'DELIVERY_BOY', false],
    ]);
    for (const r of s) {
      expect(r.is_active).toBe(true);
      expect(r.id).toBe(uuidv5(`staff:${r.phone_e164}`));
      expect(verifyPinPhc(DEV_PIN, r.pin_hash)).toBe(true);
      expect(verifyPinPhc('000000', r.pin_hash)).toBe(false);
    }
    expect(new Set(s.map((r) => r.pin_hash)).size).toBe(5); // one salt per account
  });

  it('customers: a first-timer (0 deliveries, no address) and a COD-eligible returning customer with 1 valid Nalgonda address', async () => {
    const c = await rows<{ phone_e164: string; name: string; delivered_orders_count: number; is_blocked: boolean; saved_addresses_json: unknown[] }>(
      `SELECT phone_e164, name, delivered_orders_count, is_blocked, saved_addresses_json FROM customers ORDER BY phone_e164`);
    expect(c.map(({ phone_e164, name, delivered_orders_count, is_blocked }) => [phone_e164, name, delivered_orders_count, is_blocked])).toEqual([
      ['+919848000001', 'First-Timer', 0, false],
      ['+919848000002', 'Returning Customer', 3, false],
    ]);
    expect(c[0]!.saved_addresses_json).toEqual([]);
    expect(c[1]!.saved_addresses_json).toHaveLength(1);
    const addr = AddressRecordSchema.parse(c[1]!.saved_addresses_json[0]);
    expect(addr.zone_id).toBe(uuidv5('zone:nalgonda-town-core'));
  });

  it('menu: the PRD template, items priced at their cheapest variant, exactly one default each (PRD:L121–124)', async () => {
    expect(await rows(`SELECT slug, name, name_te, sort_order, is_available FROM menu_categories`)).toEqual([
      { slug: 'biryanis', name: 'Biryanis', name_te: 'బిర్యానీలు', sort_order: 1, is_available: true },
    ]);
    expect(await rows(`SELECT sku, price_paise, diet_type, allergens, prep_time_min, image_key, menu_version FROM menu_items ORDER BY sort_order`)).toEqual([
      { sku: 'BRY-CHK-DUM', price_paise: 22000, diet_type: 'NON_VEG', allergens: ['DAIRY'], prep_time_min: 20, image_key: 'menu/bry-chk-dum.webp', menu_version: 1 },
      { sku: 'BRD-BTR-NAAN', price_paise: 4500, diet_type: 'VEG', allergens: ['GLUTEN', 'DAIRY'], prep_time_min: 10, image_key: 'menu/brd-btr-naan.webp', menu_version: 1 },
    ]);
    expect(await rows(`SELECT i.sku, v.sku_suffix, v.label, v.price_paise, v.is_default FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id ORDER BY i.sort_order, v.sort_order`)).toEqual([
      { sku: 'BRY-CHK-DUM', sku_suffix: 'SGL', label: 'Single', price_paise: 22000, is_default: true },
      { sku: 'BRY-CHK-DUM', sku_suffix: 'FULL', label: 'Full', price_paise: 34000, is_default: false },
      { sku: 'BRY-CHK-DUM', sku_suffix: 'FAM', label: 'Family Pack', price_paise: 62000, is_default: false },
      { sku: 'BRD-BTR-NAAN', sku_suffix: 'STD', label: 'Standard', price_paise: 4500, is_default: true },
    ]);
  });
});

describe('idempotency (DX:L220, BD-30)', () => {
  it('seeding again rewrites no row in any seeded table: identical row hashes and row versions (xmin), PIN hashes kept', async () => {
    const before = await fingerprint();
    const pins = await rows(`SELECT id, pin_hash FROM staff_users ORDER BY id`);
    await seedDev(mig);
    await seedDev(mig);
    expect(await fingerprint()).toEqual(before);
    expect(await rows(`SELECT id, pin_hash FROM staff_users ORDER BY id`)).toEqual(pins);
  });

  it('re-seeding repairs drifted dev data but never resets a PIN someone changed', async () => {
    const admin = uuidv5('staff:+919000000001');
    const custom = (await rows<{ pin_hash: string }>(`SELECT pin_hash FROM staff_users WHERE id = $1`, [admin]))[0]!.pin_hash.replace(/.$/, 'A');
    await q(`UPDATE staff_users SET name = 'Renamed', pin_hash = $2 WHERE id = $1`, [admin, custom]);
    await q(`UPDATE delivery_zones SET delivery_fee_paise = 1 WHERE id = $1`, [uuidv5('zone:nalgonda-town-core')]);
    await seedDev(mig);
    expect(await rows(`SELECT name, pin_hash FROM staff_users WHERE id = $1`, [admin])).toEqual([{ name: 'Owner Admin', pin_hash: custom }]);
    expect(await rows(`SELECT delivery_fee_paise FROM delivery_zones`)).toEqual([{ delivery_fee_paise: 2500 }]);
  });
});

describe('seed:menu import (PRD §3.6)', () => {
  it('a changed price updates the item, re-syncs its "starts at" price and bumps menu_version; unchanged items stay as they were', async () => {
    const t = template();
    t.categories[0]!.items[0]!.variants[0]!.price_paise = 21000;
    const naanBefore = await rows(`SELECT md5(i::text) AS h FROM menu_items i WHERE sku = 'BRD-BTR-NAAN'`);
    await importMenu(mig, t);
    expect(await rows(`SELECT price_paise, menu_version FROM menu_items WHERE sku = 'BRY-CHK-DUM'`)).toEqual([{ price_paise: 21000, menu_version: 2 }]);
    expect(await rows(`SELECT md5(i::text) AS h FROM menu_items i WHERE sku = 'BRD-BTR-NAAN'`)).toEqual(naanBefore);
    await importMenu(mig, t); // same file again: no further bump
    expect(await rows(`SELECT menu_version FROM menu_items WHERE sku = 'BRY-CHK-DUM'`)).toEqual([{ menu_version: 2 }]);
  });

  it('moving the default to another variant works (uq_one_default_variant_per_item never trips)', async () => {
    const t = template();
    const v = t.categories[0]!.items[0]!.variants;
    v[0]!.is_default = false;
    v[1]!.is_default = true;
    await importMenu(mig, t);
    expect(await rows(`SELECT v.sku_suffix FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id WHERE i.sku = 'BRY-CHK-DUM' AND v.is_default`)).toEqual([{ sku_suffix: 'FULL' }]);
  });

  it('rows an admin created (other ids) are matched by slug / sku / suffix and updated in place, never duplicated', async () => {
    const cat = '019b0000-0000-7000-8000-0000000000c1';
    const item = '019b0000-0000-7000-8000-0000000000a1';
    await q(`INSERT INTO menu_categories (id, name, slug) VALUES ($1, 'Breads', 'breads')`, [cat]);
    await q(`INSERT INTO menu_items (id, category_id, name, price_paise, diet_type, sku) VALUES ($1, $2, 'Roti', 1000, 'VEG', 'BRD-ROTI')`, [item, cat]);
    await q(`INSERT INTO menu_item_variants (id, menu_item_id, label, price_paise, is_default, sku_suffix) VALUES (gen_random_uuid(), $1, 'Standard', 1000, true, 'STD')`, [item]);
    const t = template();
    t.categories.push({ slug: 'breads', name: 'Breads', name_te: 'రొట్టెలు', sort_order: 2, is_available: true, items: [{
      sku: 'BRD-ROTI', name: 'Tandoori Roti', diet_type: 'VEG', prep_time_min: 8, packaging_fee_paise: 0, allergens: ['GLUTEN'], sort_order: 1, is_available: true,
      variants: [{ sku_suffix: 'STD', label: 'Standard', label_te: 'స్టాండర్డ్', price_paise: 1200, is_default: true, sort_order: 1, is_available: true }],
    }] });
    await importMenu(mig, t);
    expect(await rows(`SELECT id, name_te FROM menu_categories WHERE slug = 'breads'`)).toEqual([{ id: cat, name_te: 'రొట్టెలు' }]);
    expect(await rows(`SELECT id, name, price_paise FROM menu_items WHERE sku = 'BRD-ROTI'`)).toEqual([{ id: item, name: 'Tandoori Roti', price_paise: 1200 }]);
    expect(await rows(`SELECT count(*)::int AS n FROM menu_item_variants WHERE menu_item_id = $1`, [item])).toEqual([{ n: 1 }]);
  });

  it('an invalid file writes nothing (validated before the transaction)', async () => {
    const before = await fingerprint();
    const t = template();
    t.categories[0]!.items[0]!.variants[0]!.price_paise = -5;
    await expect(importMenu(mig, t)).rejects.toBeInstanceOf(MenuImportError);
    await expect(importMenu(mig, { schema_version: '1.0' } as never)).rejects.toBeInstanceOf(MenuImportError);
    expect(await fingerprint()).toEqual(before);
  });

  it('a failure half-way rolls the whole import back (one transaction)', async () => {
    const before = await fingerprint();
    const t = template();
    // a category name already used by another slug violates menu_categories.name UNIQUE on the second category
    t.categories.push({ slug: 'biryanis-2', name: 'Breads', sort_order: 9, is_available: true, items: [] });
    t.categories[0]!.items[0]!.variants[0]!.price_paise = 19900;
    await expect(importMenu(mig, t)).rejects.toThrow();
    expect(await fingerprint()).toEqual(before);
  });
});
