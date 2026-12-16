#!/usr/bin/env node
// The real menu from the Cloudinary photos (BD-102). Logic and tests: tools/lib/menu-draft.mjs,
// tools/test/menu-draft.test.mjs.
//   pnpm menu:draft draft            docs/ops/cloudinary-menu-inventory.csv -> docs/menu/menu-sheet.csv (refuses to
//                                    overwrite a sheet the owner may have filled; --force to replace it)
//   pnpm menu:draft build            filled sheet -> packages/db/seed/menu_bangaruvakili.json + docs/menu/photo-map.json
//   pnpm menu:draft build --draft    blank prep times become 15 minutes; a blank price becomes a ₹1 placeholder on an
//                                    unavailable dish. This builds the launch import: prices come from the printed
//                                    menu (docs/menu/printed-menu.json, BD-126), so every dish is on sale.
// The output is checked with the compiled MenuImportTemplateSchema (packages/contracts/dist), the same check
// `seed:menu --file` and the Admin bulk import (#64) apply.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { buildImport, draftRows, parseCsv, SHEET_COLUMNS, toCsv, unusedPhotos } from './lib/menu-draft.mjs';

const ROOT = new URL('../', import.meta.url);
const rel = (p) => new URL(p, ROOT);
const INVENTORY = 'docs/ops/cloudinary-menu-inventory.csv';
const SHEET = 'docs/menu/menu-sheet.csv';
const PHOTO_MAP = 'docs/menu/photo-map.json';
const DESCRIPTIONS = 'docs/menu/descriptions.json'; // BD-120: edit these two, then draft --force and build --draft
const SKIP_PHOTOS = 'docs/menu/photos-left-out.json';
const PRINTED = 'docs/menu/printed-menu.json'; // BD-126: order, portions and prices from the owner's printed menu
const [cmd] = process.argv.slice(2);
const flag = (f) => process.argv.includes(f);

if (cmd === 'draft') {
  if (existsSync(rel(SHEET)) && !flag('--force')) {
    console.error(`${SHEET} already exists (it may hold the owner's prices); not overwritten. Use --force to replace it.`);
    process.exit(1);
  }
  const inventory = parseCsv(readFileSync(rel(INVENTORY), 'utf8'));
  const json = (p) => JSON.parse(readFileSync(rel(p), 'utf8'));
  const rows = draftRows(inventory, { descriptions: json(DESCRIPTIONS), skipPhotos: json(SKIP_PHOTOS), printed: json(PRINTED) });
  mkdirSync(rel('docs/menu/'), { recursive: true });
  writeFileSync(rel(SHEET), `\uFEFF${toCsv(rows, SHEET_COLUMNS)}`); // the BOM makes Excel read Telugu as UTF-8
  const cats = new Set(rows.filter((r) => r.item_name).map((r) => r.category_slug)).size;
  console.log(`wrote ${SHEET}: ${rows.filter((r) => r.item_name).length} dishes, ${rows.length} portions, ${cats} categories; ${rows.filter((r) => r.review_notes).length} diets guessed`);
  const unused = unusedPhotos(inventory);
  console.log(`${unused.length} photos not used (left in Cloudinary):\n  ${unused.join('\n  ')}`);
} else if (cmd === 'build') {
  const draft = flag('--draft');
  const { template, photoMap, problems } = buildImport(parseCsv(readFileSync(rel(SHEET), 'utf8')), { draft });
  if (problems.length) {
    console.error(`FAIL ${problems.length} problem(s) in ${SHEET}:\n  ${problems.slice(0, 40).join('\n  ')}${problems.length > 40 ? `\n  ... and ${problems.length - 40} more` : ''}`);
    process.exit(1);
  }
  const dist = rel('packages/contracts/dist/index.js');
  if (!existsSync(dist)) { console.error('build @bvr/contracts first: pnpm -s exec tsc -b packages/contracts'); process.exit(1); }
  const { MenuImportTemplateSchema } = await import(dist.href);
  const parsed = MenuImportTemplateSchema.safeParse(template);
  if (!parsed.success) {
    console.error(`FAIL import schema:\n  ${parsed.error.issues.slice(0, 20).map((i) => `${i.path.join('.')}: ${i.message}`).join('\n  ')}`);
    process.exit(1);
  }
  const out = 'packages/db/seed/menu_bangaruvakili.json';
  writeFileSync(rel(out), `${JSON.stringify(template, null, 2)}\n`);
  writeFileSync(rel(PHOTO_MAP), `${JSON.stringify(photoMap, null, 2)}\n`);
  const items = template.categories.flatMap((c) => c.items);
  console.log(`wrote ${out}: ${template.categories.length} categories, ${items.length} items, ${items.reduce((n, i) => n + i.variants.length, 0)} variants, ${items.filter((i) => !i.is_available).length} unavailable (placeholder price)`);
  console.log(`wrote ${PHOTO_MAP}: ${Object.keys(photoMap).length} sku -> photo entries for the BD-102 rename`);
} else {
  console.error('usage: pnpm menu:draft draft [--force] | build [--draft]');
  process.exit(1);
}
