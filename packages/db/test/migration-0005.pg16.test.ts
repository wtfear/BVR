// Slice 1.5 — additive migration 0005 import keys + settings seeds (BD-06, N-22, API:L33, PRD:L35-65, PRD:L177-260).
// Asserts the EXACT catalog delta 0004 -> 0005 and the seed values, which are parsed here straight from the
// PRD JSON block, independently of the migration text.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createTestDb, adminQuery, type TestDb } from './support/pg16.js';

const V4 = '0004_dual_printer_kot_mode';
const V5 = '0005_bvr_import_keys_and_settings';

let db: TestDb;
beforeEach(async () => {
  db = await createTestDb();
});
afterEach(async () => {
  await db.drop();
});

const q = async <R extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<R[]> =>
  (await adminQuery<R>(db, text, values)).rows;

/** PRD:L35-65 is the ```json fenced store_settings block; content is L36-64. */
function prdSettings(): Record<string, unknown> {
  const lines = readFileSync(new URL('../../../docs/01_PRD.md', import.meta.url), 'utf8').split('\n');
  expect(lines[34]).toBe('```json');
  expect(lines[64]).toBe('```');
  return JSON.parse(lines.slice(35, 64).join('\n')) as Record<string, unknown>;
}

interface Snapshot { cols: string[]; idx: string[]; chk: string[]; fk: number; tables: number; settings: string[] }
async function snapshot(): Promise<Snapshot> {
  const cols = await q<{ c: string }>(`SELECT table_name || '.' || column_name || ':' || data_type || ':' || is_nullable AS c
    FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1`);
  const idx = await q<{ d: string }>("SELECT indexdef AS d FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1");
  const chk = await q<{ d: string }>(`SELECT conname || ' ' || pg_get_constraintdef(k.oid) AS d FROM pg_constraint k
    JOIN pg_namespace n ON n.oid = k.connamespace WHERE n.nspname = 'public' AND contype = 'c' ORDER BY 1`);
  const fk = await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_constraint k JOIN pg_namespace n ON n.oid = k.connamespace
    WHERE n.nspname = 'public' AND contype = 'f'`);
  const tables = await q<{ n: number }>("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'");
  const settings = await q<{ k: string }>('SELECT key AS k FROM store_settings ORDER BY 1');
  return { cols: cols.map((r) => r.c), idx: idx.map((r) => r.d), chk: chk.map((r) => r.d), fk: fk[0]?.n ?? -1, tables: tables[0]?.n ?? -1, settings: settings.map((r) => r.k) };
}
const added = (after: string[], before: string[]): string[] => after.filter((x) => !before.includes(x));

describe('0005 catalog delta (exact)', () => {
  it('adds only the 4 nullable key columns, 3 partial unique indexes, 4 named CHECKs; no tables, no FKs, nothing removed', async () => {
    await migrate({ connectionString: db.url('app_migrator'), target: V4 });
    const before = await snapshot();
    const r = await migrate({ connectionString: db.url('app_migrator'), target: V5 });
    expect(r.applied).toEqual([V5]);
    const after = await snapshot();

    expect(added(after.cols, before.cols)).toEqual([
      'menu_categories.slug:text:YES',
      'menu_item_variants.sku_suffix:text:YES',
      'menu_items.image_key:text:YES',
      'menu_items.sku:text:YES',
    ]);
    expect(added(after.idx, before.idx)).toEqual([
      'CREATE UNIQUE INDEX uq_menu_categories_slug ON public.menu_categories USING btree (slug) WHERE (slug IS NOT NULL)',
      'CREATE UNIQUE INDEX uq_menu_item_variants_sku_suffix ON public.menu_item_variants USING btree (menu_item_id, sku_suffix) WHERE (sku_suffix IS NOT NULL)',
      'CREATE UNIQUE INDEX uq_menu_items_sku ON public.menu_items USING btree (sku) WHERE (sku IS NOT NULL)',
    ]);
    expect(added(after.chk, before.chk).map((d) => d.split(' ')[0])).toEqual([
      'chk_menu_categories_slug_key',
      'chk_menu_item_variants_sku_suffix_key',
      'chk_menu_items_image_key_safe',
      'chk_menu_items_sku_key',
    ]);
    // Purely additive: nothing removed or changed.
    expect(added(before.cols, after.cols)).toEqual([]);
    expect(added(before.idx, after.idx)).toEqual([]);
    expect(added(before.chk, after.chk)).toEqual([]);
    expect([after.tables, after.fk]).toEqual([before.tables, before.fk]);
    expect(added(after.settings, before.settings)).toEqual(['merchant_legal', 'pricing_defaults', 'tax_config']);
  });
});

describe('0005 seeds (PRD:L35-65, ON CONFLICT DO NOTHING)', () => {
  it('seeds tax_config, pricing_defaults and merchant_legal exactly as the PRD block', async () => {
    await migrate({ connectionString: db.url('app_migrator'), target: V5 });
    const prd = prdSettings();
    const rows = await q<{ key: string; value_json: unknown; updated_by: string | null }>(
      "SELECT key, value_json, updated_by FROM store_settings WHERE key IN ('tax_config','pricing_defaults','merchant_legal') ORDER BY key");
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.value_json).toEqual(prd[row.key]);
      expect(row.updated_by).toBeNull();
    }
  });

  it('never overwrites a value an admin already set (ON CONFLICT DO NOTHING)', async () => {
    await migrate({ connectionString: db.url('app_migrator'), target: V4 });
    await q(`INSERT INTO store_settings (key, value_json) VALUES ('tax_config', '{"gst_mode":"COMPOSITION"}')`);
    await migrate({ connectionString: db.url('app_migrator'), target: V5 });
    const r = await q<{ v: unknown }>("SELECT value_json AS v FROM store_settings WHERE key = 'tax_config'");
    expect(r[0]?.v).toEqual({ gst_mode: 'COMPOSITION' });
  });
});

describe('0005 constraints behave (app_runtime, live)', () => {
  let c: pg.Client;
  const cat = 'a0000000-0000-4000-8000-000000000001';
  const item = (n: number): string => `b0000000-0000-4000-8000-00000000000${n}`;
  beforeEach(async () => {
    await migrate({ connectionString: db.url('app_migrator'), target: V5 });
    c = new pg.Client({ connectionString: db.url('app_runtime') });
    await c.connect();
    await c.query("INSERT INTO menu_categories (id, name, slug) VALUES ($1, 'Biryanis', 'biryanis')", [cat]);
  });
  afterEach(async () => {
    await c.end();
  });
  const insItem = (id: string, sku: string | null, image: string | null = null): Promise<pg.QueryResult> =>
    c.query(`INSERT INTO menu_items (id, category_id, name, price_paise, diet_type, sku, image_key)
             VALUES ($1, $2, 'X', 100, 'VEG', $3, $4)`, [id, cat, sku, image]);

  it('accepts the PRD template keys (biryanis, BRY-CHK-DUM, SGL, menu/bry-chk-dum.webp)', async () => {
    await insItem(item(1), 'BRY-CHK-DUM', 'menu/bry-chk-dum.webp');
    await c.query("INSERT INTO menu_item_variants (id, menu_item_id, label, price_paise, is_default, sku_suffix) VALUES ($1, $2, 'Single', 22000, true, 'SGL')",
      ['c0000000-0000-4000-8000-000000000001', item(1)]);
  });

  it('allows NULL keys for admin-created rows (API create bodies carry no sku/slug)', async () => {
    await insItem(item(1), null);
    await insItem(item(2), null);
  });

  it('rejects duplicate slug, duplicate sku, and duplicate sku_suffix within one item (23505)', async () => {
    await expect(c.query("INSERT INTO menu_categories (id, name, slug) VALUES ('a0000000-0000-4000-8000-000000000002', 'Other', 'biryanis')"))
      .rejects.toMatchObject({ code: '23505' });
    await insItem(item(1), 'BRY-CHK-DUM');
    await expect(insItem(item(2), 'BRY-CHK-DUM')).rejects.toMatchObject({ code: '23505' });
    const v = "INSERT INTO menu_item_variants (id, menu_item_id, label, price_paise, sku_suffix) VALUES ($1, $2, 'L', 100, 'SGL')";
    await c.query(v, ['c0000000-0000-4000-8000-000000000001', item(1)]);
    await expect(c.query(v, ['c0000000-0000-4000-8000-000000000002', item(1)])).rejects.toMatchObject({ code: '23505' });
  });

  it.each([
    ['colon in sku (would make the UUIDv5 key `${sku}:${sku_suffix}` ambiguous, API:L33)', 'BRY:CHK'],
    ['whitespace in sku', 'BRY CHK'],
    ['empty sku', ''],
    ['over-long sku', 'X'.repeat(65)],
  ])('rejects %s (23514)', async (_n, sku) => {
    await expect(insItem(item(1), sku)).rejects.toMatchObject({ code: '23514' });
  });

  it.each([
    ['parent traversal', 'menu/../../etc/passwd'],
    ['absolute path', '/etc/passwd'],
    ['URL with scheme', 'https://evil.example/x.webp'],
    ['protocol-relative', '//evil.example/x.webp'],
    ['backslash', 'menu\\x.webp'],
    ['whitespace', 'menu/a b.webp'],
  ])('rejects an unsafe image_key: %s (23514)', async (_n, key) => {
    await expect(insItem(item(1), 'SKU-1', key)).rejects.toMatchObject({ code: '23514' });
  });
});
