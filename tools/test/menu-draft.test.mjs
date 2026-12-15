// Draft of the real menu from the 267 Cloudinary photo names (BD-102; owner 2026-12-15). The owner fills a sheet
// (prices, diet, prep time); `build` turns it into a file that MenuImportTemplateSchema (PRD §3.6, BD-51) accepts,
// plus the sku -> public_id map that BD-102's rename uses. Money is integer paise only (CLAUDE.md §6).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MenuImageKeySchema, MenuImportTemplateSchema } from '../../packages/contracts/src/index.ts';
import { buildImport, draftRows, inferDiet, parseCsv, parsePhoto, rupeesToPaise, toCsv } from '../lib/menu-draft.mjs';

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

describe('draftRows from the real inventory', () => {
  it('one item per dish: 267 photos, 4 portion shots become alternates of their dish, so 263 items', () => {
    expect(inventory).toHaveLength(267);
    expect(rows).toHaveLength(263);
    const alt = rows.filter((r) => r.alternate_photos);
    expect(alt.map((r) => r.item_name).sort()).toEqual(['Chicken Biryani', 'Chicken Noor Jahani', 'Tandoori Chicken', 'Tangdi Kebab']);
  });
  it('every sku is valid, at most 32 characters, unique, and its lower-case form is a BD-53 image key', () => {
    const skus = rows.map((r) => r.sku);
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
    for (const r of rows) { expect(r.price_rupees).toBe(''); expect(r.prep_time_min).toBe(''); }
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
    expect(items).toHaveLength(263);
    expect(d.template.categories).toHaveLength(22);
    expect(items.every((i) => i.is_available === false && i.variants.every((v) => v.price_paise === 100 && v.is_available === false))).toBe(true);
  });

  it('builds variants from extra rows of the same sku, and the photo map for the BD-102 rename', () => {
    const base = rows.find((r) => r.sku.endsWith('CHICKEN-BIRYANI') && r.sku.startsWith('BRY'));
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
    expect(Object.keys(b.photoMap)).toHaveLength(263);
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
