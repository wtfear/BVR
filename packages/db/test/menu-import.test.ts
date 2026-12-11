// PRD §3.6 menu_import_template.json (PRD:L177–261) and the Universal Variant Rule (PRD:L121–124), BD-51.
// Lives in db's tests because the DAG forbids node:fs anywhere in contracts. The same strict schema guards `seed:menu --file` (Slice 1.12) and the Admin Bulk Import (Slice 2).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { MenuImportTemplateSchema } from '@bvr/contracts';

const fixture = (): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL('../seed/menu_import_template.json', import.meta.url), 'utf8')) as Record<string, unknown>;
type T = { categories: Array<{ slug: string; name: string; items: Array<Record<string, unknown> & { variants: Array<Record<string, unknown>> }> }> };
const mutate = (f: (t: T) => void): unknown => {
  const t = fixture() as unknown as T;
  f(t);
  return t;
};
const ok = (v: unknown) => MenuImportTemplateSchema.safeParse(v).success;

describe('menu import template (PRD §3.6)', () => {
  it('accepts the PRD template', () => {
    expect(ok(fixture())).toBe(true);
  });

  it.each<[string, (t: T) => void]>([
    ['two default variants (PRD:L121 exactly one)', (t) => { t.categories[0]!.items[0]!.variants[1]!['is_default'] = true; }],
    ['no default variant', (t) => { t.categories[0]!.items[1]!.variants[0]!['is_default'] = false; }],
    ['an item with no variants (Universal Variant Rule)', (t) => { t.categories[0]!.items[0]!.variants = []; }],
    ['a duplicate sku', (t) => { t.categories[0]!.items[1]!['sku'] = 'BRY-CHK-DUM'; }],
    ['a duplicate sku_suffix within an item', (t) => { t.categories[0]!.items[0]!.variants[1]!['sku_suffix'] = 'SGL'; }],
    ['a duplicate category slug', (t) => { t.categories.push({ ...t.categories[0]!, name: 'Other' }); }],
    ['a duplicate category name (menu_categories.name is UNIQUE)', (t) => { t.categories.push({ ...t.categories[0]!, slug: 'other', items: [] }); }],
    ['a fractional price (integer paise only)', (t) => { t.categories[0]!.items[0]!.variants[0]!['price_paise'] = 220.5; }],
    ['a zero price', (t) => { t.categories[0]!.items[0]!.variants[0]!['price_paise'] = 0; }],
    ['a price as text', (t) => { t.categories[0]!.items[0]!.variants[0]!['price_paise'] = '22000'; }],
    ['a negative packaging fee', (t) => { t.categories[0]!.items[0]!['packaging_fee_paise'] = -1; }],
    ['an unknown diet type', (t) => { t.categories[0]!.items[0]!['diet_type'] = 'VEGAN'; }],
    ['an unknown field (strict)', (t) => { t.categories[0]!.items[0]!['price_override'] = 1; }],
    ['a lowercase / spaced sku', (t) => { t.categories[0]!.items[0]!['sku'] = 'bry chk'; }],
    ['an image key outside menu/', (t) => { t.categories[0]!.items[0]!['image_key'] = '../../etc/passwd'; }],
    ['an over-long name', (t) => { t.categories[0]!.items[0]!['name'] = 'x'.repeat(81); }],
    ['a wrong schema_version', (t) => { (t as unknown as Record<string, unknown>)['schema_version'] = '2.0'; }],
    ['no categories', (t) => { t.categories = []; }],
  ])('refuses %s', (_name, f) => {
    expect(ok(mutate(f))).toBe(false);
  });
});

describe('Slice 2 handoff (BD-51, audit P1-1)', () => {
  it('@bvr/db exports the menu import for route #64 and never the dev seed', async () => {
    const db: Record<string, unknown> = await import('../src/index.js');
    for (const k of ['importMenu', 'importMenuTx', 'parseMenuTemplate', 'readMenuTemplate', 'MenuImportError']) expect(typeof db[k], k).toBe('function');
    for (const k of ['seedDev', 'hashPin', 'DEV_PIN', 'assertSeedTarget']) expect(db[k], k).toBeUndefined();
  });
  it('readMenuTemplate reads only the path it is given and refuses a bad file with MenuImportError', async () => {
    const { readMenuTemplate, MenuImportError } = await import('../src/index.js');
    expect(readMenuTemplate(new URL('../seed/menu_import_template.json', import.meta.url)).categories[0]?.slug).toBe('biryanis');
    expect(() => readMenuTemplate(new URL('./does-not-exist.json', import.meta.url))).toThrow(MenuImportError);
  });
});
