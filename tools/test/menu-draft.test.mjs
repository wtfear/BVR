// Draft of the real menu from the 267 Cloudinary photo names (BD-102; owner 2026-12-15). The owner fills a sheet
// (prices, diet, prep time); `build` turns it into a file that MenuImportTemplateSchema (PRD §3.6, BD-51) accepts,
// plus the sku -> public_id map that BD-102's rename uses. Money is integer paise only (CLAUDE.md §6).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MenuImageKeySchema, MenuImportTemplateSchema } from '../../packages/contracts/src/index.ts';
import { buildImport, draftRows, inferDiet, parseCsv, parsePhoto, rupeesToPaise, toCsv, unusedPhotos } from '../lib/menu-draft.mjs';

const inventory = parseCsv(readFileSync(new URL('../../docs/ops/cloudinary-menu-inventory.csv', import.meta.url), 'utf8'));
const rows = draftRows(inventory);
const P = (id, folder) => parsePhoto(`bangaruvakili/menu/${id}`, `bangaruvakili/menu/${folder}`);

describe('parsePhoto', () => {
  it.each([
    ['16_biryani-biryanis-chicken-biryani', '16_BIRYANI', 'chicken-biryani', null],
    ['05_non_veg_starters-non-veg-starters-chicken-65', '05_NON_VEG_STARTERS', 'chicken-65', null],
    ['desserts-drinks-pista-milkshake', '22_MILK_SHAKES', 'pista-milkshake', null],
    ['17_family_packs-special-chicken-biryani-family-pack-handi', '17_FAMILY_PACKS', 'special-chicken-biryani-family-pack-handi', null],
    ['07_tandoori_non_veg_starter-tangdi-kebab-half-plate', '07_TANDOORI_NON_VEG_STARTER', 'tangdi-kebab', 'half-plate'],
    ['16_biryani-chicken-biryani-half-bowl', '16_BIRYANI', 'chicken-biryani', 'half-bowl'],
  ])('%s', (id, folder, dish, portion) => {
    const p = P(id, folder);
    expect(p.dishSlug).toBe(dish);
    expect(p.portion).toBe(portion);
    expect(p.catSort).toBe(Number(folder.slice(0, 2)));
  });
  it('names the category from the folder', () => {
    expect(P('x-soups-tomato-soup', '01_VEG_SOUPS')).toMatchObject({ catSlug: 'veg-soups', catName: 'Veg Soups' });
  });
});

describe('draftRows from the real inventory (owner 2026-12-15: Family Pack is a biryani portion; one photo per dish)', () => {
  const items = rows.filter((r) => r.item_name);
  it('256 dishes in 21 categories, with no Family Packs category', () => {
    expect(inventory).toHaveLength(267);
    expect(items).toHaveLength(256);
    expect(new Set(items.map((r) => r.category_slug)).size).toBe(21);
    expect(items.some((r) => r.category_slug === 'family-packs')).toBe(false);
  });
  it('each of the 7 family-pack photos becomes a FAM portion row of its biryani, not a dish, and its photo is unused', () => {
    const fam = rows.filter((r) => r.variant_code === 'FAM');
    expect(fam.map((r) => r.sku).sort()).toEqual(['BRY-CHICKEN-BIRYANI', 'BRY-FISH-BIRYANI', 'BRY-MUTTON-BIRYANI', 'BRY-PRAWNS-BIRYANI',
      'BRY-SPECIAL-CHICKEN-BIRYANI', 'BRY-SPECIAL-MUTTON-BIRYANI', 'BRY-VEG-BIRYANI']);
    for (const f of fam) {
      expect(f).toMatchObject({ variant_label: 'Family Pack', is_default: '', item_name: '', photo_public_id: '' });
      const i = rows.indexOf(f);
      expect(rows[i - 1].sku).toBe(f.sku); // directly under its dish
    }
  });
  it('the 4 dishes with a second photo keep the plain one; the half-plate/half-bowl shots are unused', () => {
    for (const n of ['Chicken Biryani', 'Chicken Noor Jahani', 'Tandoori Chicken', 'Tangdi Kebab']) {
      const r = items.find((x) => x.item_name === n);
      expect(r.photo_public_id, n).not.toMatch(/half-(plate|bowl)$/);
    }
    const unused = unusedPhotos(inventory);
    expect(unused).toHaveLength(11);
    expect(unused.filter((u) => /family-pack-handi$/.test(u))).toHaveLength(7);
    expect(unused.filter((u) => /half-(plate|bowl)$/.test(u))).toHaveLength(4);
    expect(new Set([...unused, ...items.map((r) => r.photo_public_id)]).size).toBe(267); // every photo accounted for once
  });
  it('every sku is valid, at most 32 characters, unique, and its lower-case form is a BD-53 image key', () => {
    const skus = rows.filter((r) => r.item_name).map((r) => r.sku);
    expect(new Set(skus).size).toBe(skus.length);
    for (const s of skus) {
      expect(s).toMatch(/^[A-Z0-9]+(-[A-Z0-9]+)*$/);
      expect(s.length).toBeLessThanOrEqual(32);
      expect(MenuImageKeySchema.safeParse(`menu/${s.toLowerCase()}.jpg`).success, s).toBe(true);
    }
  });
  it('is deterministic', () => {
    expect(draftRows(inventory)).toEqual(rows);
  });
  it('leaves price and prep time blank: Claude never invents a price', () => {
    for (const r of rows) expect(r.price_rupees).toBe('');
    for (const r of rows.filter((x) => x.item_name)) expect(r.prep_time_min).toBe('');
  });
});

describe('inferDiet', () => {
  it.each([
    ['08_VEG_CURRY', 'paneer-butter-masala', 'VEG', true],
    ['09_EGG_CURRY', 'omelette', 'EGG', true],
    ['10_NON_VEG_CURRY', 'butter-chicken', 'NON_VEG', true],
    ['11_BREADS', 'kolhapuri-anda-paratha', 'EGG', false],
    ['11_BREADS', 'mutton-kheema-paratha', 'NON_VEG', false],
    ['13_NOODLES', 'american-chopsuey-non-veg', 'NON_VEG', false],
    ['13_NOODLES', 'american-chopsuey-veg', 'VEG', false],
    ['14_FRIED_RICE', 'double-egg-fried-rice', 'EGG', false],
    ['16_BIRYANI', 'lollipop-biryani', 'NON_VEG', false],
    ['16_BIRYANI', 'biryani-rice', 'VEG', false],
  ])('%s %s -> %s', (folder, dish, diet, sure) => {
    expect(inferDiet(folder, dish)).toEqual({ diet, sure });
  });
});

describe('rupeesToPaise (integer only)', () => {
  it.each([['220', 22000], ['220.5', 22050], ['220.50', 22050], ['0.01', 1]])('%s', (r, p) => expect(rupeesToPaise(r)).toBe(p));
  it.each(['', '22.555', '-5', '1e3', '2,200', 'abc'])('refuses %j', (r) => expect(rupeesToPaise(r)).toBeNull());
});

describe('CSV', () => {
  it('round-trips commas, quotes, new lines and Telugu', () => {
    const data = [{ a: 'x, y', b: 'say "hi"', c: 'చికెన్ బిర్యానీ', d: 'two\nlines' }];
    expect(parseCsv(toCsv(data))).toEqual(data);
  });
});

describe('buildImport', () => {
  it('a blank sheet is refused unless --draft; with --draft it passes the import schema, all unavailable at a ₹1 placeholder', () => {
    const strict = buildImport(rows);
    expect(strict.problems.length).toBeGreaterThan(0);
    expect(strict.problems[0]).toMatch(/price/);
    const d = buildImport(rows, { draft: true });
    expect(d.problems).toEqual([]);
    const parsed = MenuImportTemplateSchema.safeParse(d.template);
    expect(parsed.success, JSON.stringify(parsed.error?.issues?.slice(0, 3))).toBe(true);
    const items = d.template.categories.flatMap((c) => c.items);
    expect(items).toHaveLength(256);
    expect(d.template.categories).toHaveLength(21);
    expect(items.reduce((n, i) => n + i.variants.length, 0)).toBe(263);
    const bry = items.find((i) => i.sku === 'BRY-MUTTON-BIRYANI');
    expect(bry.variants.map((v) => [v.sku_suffix, v.label, v.is_default])).toEqual([['STD', 'Standard', true], ['FAM', 'Family Pack', false]]);
    expect(items.every((i) => i.is_available === false && i.variants.every((v) => v.price_paise === 100 && v.is_available === false))).toBe(true);
  });

  it('builds variants from extra rows of the same sku, and the photo map for the BD-102 rename', () => {
    const base = rows.find((r) => r.sku === 'BRY-VEG-SOUP' || r.sku === 'VSP-TOMATO-SOUP');
    const sheet = rows.map((r) => ({ ...r, price_rupees: '100', prep_time_min: '15' }));
    const i = sheet.findIndex((r) => r.sku === base.sku);
    sheet[i] = { ...sheet[i], variant_code: 'HALF', variant_label: 'Half', price_rupees: '180', is_default: 'yes' };
    sheet.splice(i + 1, 0, { sku: base.sku, variant_code: 'FULL', variant_label: 'Full', price_rupees: '320.50', is_default: '' });
    const b = buildImport(sheet);
    expect(b.problems).toEqual([]);
    expect(MenuImportTemplateSchema.safeParse(b.template).success).toBe(true);
    const item = b.template.categories.flatMap((c) => c.items).find((x) => x.sku === base.sku);
    expect(item.variants.map((v) => [v.sku_suffix, v.price_paise, v.is_default])).toEqual([['HALF', 18000, true], ['FULL', 32050, false]]);
    expect(item.is_available).toBe(true);
    expect(item.image_key).toBe(`menu/${base.sku.toLowerCase()}.jpg`);
    expect(b.photoMap[base.sku]).toBe(base.photo_public_id);
    expect(Object.keys(b.photoMap)).toHaveLength(256);
  });

  it.each([
    ['two default variants', (s, k) => s.splice(1, 0, { sku: k, variant_code: 'FULL', variant_label: 'Full', price_rupees: '5', is_default: 'yes' }), /default/],
    ['a bad price', (s) => { s[0].price_rupees = '22.555'; }, /price/],
    ['an unknown diet', (s) => { s[0].diet_type = 'VEGAN'; }, /diet/],
    ['a duplicate variant code', (s, k) => s.splice(1, 0, { sku: k, variant_code: 'STD', variant_label: 'Big', price_rupees: '5', is_default: '' }), /variant code/],
    ['a variant row for an unknown sku', (s) => s.push({ sku: 'NOPE-1', variant_code: 'X', variant_label: 'X', price_rupees: '5' }), /NOPE-1/],
  ])('refuses %s', (_l, mutate, re) => {
    const sheet = rows.map((r) => ({ ...r, price_rupees: '100', prep_time_min: '15' }));
    mutate(sheet, sheet[0].sku);
    expect(buildImport(sheet).problems.join(' | ')).toMatch(re);
  });
});

describe('the committed launch menu (BD-120)', () => {
  const json = (p) => JSON.parse(readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8'));
  it('every dish has a short description, its printed price and order, wrong photos are left out, and the files match their sources (BD-120, BD-126)', () => {
    const descriptions = json('docs/menu/descriptions.json'), skipPhotos = json('docs/menu/photos-left-out.json');
    const printed = json('docs/menu/printed-menu.json');
    const built = buildImport(draftRows(inventory, { descriptions, skipPhotos, printed }), { draft: true });
    expect(built.problems).toEqual([]);
    const launch = json('packages/db/seed/menu_bangaruvakili.json');
    expect(launch).toEqual(built.template); // a hand edit of the output, or a source edit without a rebuild, fails here
    expect(json('docs/menu/photo-map.json')).toEqual(built.photoMap);
    expect(MenuImportTemplateSchema.safeParse(launch).success).toBe(true);
    const items = launch.categories.flatMap((c) => c.items);
    for (const i of items) {
      expect(i.description, i.sku).toMatch(/^[A-Z][^₹<>]{9,109}\.$/); // one short sentence, no price
      expect(i.image_key, i.sku).toBe(i.sku in skipPhotos ? undefined : `menu/${i.sku.toLowerCase()}.jpg`);
      expect([i.is_available, ...i.variants.map((v) => v.is_available)], i.sku).toEqual([true, ...i.variants.map(() => true)]);
      if (i.diet_type === 'VEG') expect(i.description, i.sku).not.toMatch(/chicken|mutton|fish|prawn|egg|meat/i);
    }
    expect(Object.keys(skipPhotos).every((s) => !(s in built.photoMap))).toBe(true);
    // the printed menu, line by line: same sections, same dish order, same rupees
    expect(launch.categories.map((c) => [c.slug, c.sort_order, c.items.map((i) => i.sku)])).toEqual(printed.map((c, n) => [c.slug, n + 1, c.dishes.map((d) => d.sku)]));
    expect(items.map((i) => i.variants.map((v) => [v.sku_suffix, v.label, v.price_paise, v.is_default]))).toEqual(
      printed.flatMap((c) => c.dishes.map((d) => d.portions.map((p) => [p.code, p.label, p.rupees * 100, p.default === true]))));
    const dish = (sku) => items.find((i) => i.sku === sku).variants.map((v) => [v.label, v.price_paise / 100]);
    expect(launch.categories[0].items[0].sku).toBe('BRY-CHICKEN-BIRYANI'); // owner 2026-12-16: the menu opens on biryani, non-veg first
    expect(dish('BRY-CHICKEN-BIRYANI')).toEqual([['Half', 200], ['Standard', 300], ['Family Pack', 600]]);
    expect(dish('TNS-TANDOORI-CHICKEN')).toEqual([['Half', 310], ['Full', 610]]);
    expect(Math.min(...items.flatMap((i) => i.variants.map((v) => v.price_paise)))).toBe(2000); // Soda; no placeholder is left
  });
  it('refuses a printed menu that names an unknown dish, repeats one, or leaves one out', () => {
    const printed = json('docs/menu/printed-menu.json');
    const change = (fn) => { const p = structuredClone(printed); fn(p[0].dishes); return () => draftRows(inventory, { printed: p }); };
    expect(change((d) => { d[0].sku = 'NOPE-3'; })).toThrow(/NOPE-3/);
    expect(change((d) => d.push(d[0]))).toThrow(/BRY-CHICKEN-BIRYANI.*twice/);
    expect(change((d) => d.shift())).toThrow(/BRY-CHICKEN-BIRYANI.*not on the printed menu/);
  });
  it('refuses a description or a left-out photo for a sku that is not on the menu', () => {
    expect(() => draftRows(inventory, { descriptions: { 'NOPE-1': 'Nothing.' } })).toThrow(/NOPE-1/);
    expect(() => draftRows(inventory, { skipPhotos: { 'NOPE-2': 'x' } })).toThrow(/NOPE-2/);
  });
});
