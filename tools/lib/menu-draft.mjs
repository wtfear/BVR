// The real menu, drafted from the Cloudinary photo names (BD-102). `draftRows` makes one sheet row per dish for the
// owner to fill (prices, diet, prep time, Telugu); `buildImport` turns the filled sheet into a PRD §3.6 import file
// and the sku -> public_id map for the rename. Claude never invents a price: a blank price is an error unless
// --draft, which puts a ₹1 placeholder on an item that stays unavailable. Integer paise only (CLAUDE.md §6).
// Proof: tools/test/menu-draft.test.mjs.

export const RESTAURANT_CODE = 'NLG-BANGARU-VAKILI';
export const SHEET_COLUMNS = ['category_sort', 'category_slug', 'category_name', 'sku', 'item_name', 'diet_type', 'variant_code',
  'variant_label', 'price_rupees', 'is_default', 'prep_time_min', 'packaging_fee_rupees', 'allergens', 'name_te', 'description',
  'photo_public_id', 'review_notes'];
const DIETS = ['VEG', 'NON_VEG', 'EGG']; // packages/contracts/src/enums.ts DIET_TYPES
const DRAFT_PRICE_PAISE = 100;
const DRAFT_PREP_MIN = 15;

/** The source-group prefixes inside the photo names (after the `NN_category-` prefix). */
const GROUPS = ['veg-egg-starters-', 'non-veg-starters-', 'tandoori-starters-', 'veg-egg-curries-', 'non-veg-curries-',
  'fried-rice-pulao-', 'desserts-drinks-', 'breads-rice-', 'biryanis-', 'noodles-', 'soups-'];
const CODES = {
  VEG_SOUPS: 'VSP', NON_VEG_SOUPS: 'NSP', VEG_SNACKS: 'VSN', EGG_STARTERS: 'EST', NON_VEG_STARTERS: 'NST',
  TANDOORI_VEG_STARTER: 'TVS', TANDOORI_NON_VEG_STARTER: 'TNS', VEG_CURRY: 'VCU', EGG_CURRY: 'ECU', NON_VEG_CURRY: 'NCU',
  BREADS: 'BRD', RICE: 'RIC', NOODLES: 'NDL', FRIED_RICE: 'FRR', PULAO: 'PUL', BIRYANI: 'BRY', FAMILY_PACKS: 'FAM',
  SALAD: 'SAL', DESSERT: 'DES', DRINKS: 'DRK', ICE_CREAMS: 'ICE', MILK_SHAKES: 'SHK',
};
const WORD = { bvr: 'BVR', bbq: 'BBQ', and: 'and', '250ml': '250 ml', litre: 'Litre' };
const title = (slug) => slug.split('-').map((w) => WORD[w] ?? (w.charAt(0).toUpperCase() + w.slice(1))).join(' ');

export function parsePhoto(publicId, assetFolder) {
  const folder = assetFolder.split('/').pop();
  const m = folder.match(/^(\d\d)_([A-Z_]+)$/);
  if (!m) throw new Error(`unexpected category folder ${assetFolder}`);
  let name = publicId.split('/').pop().replace(/^\d\d_[a-z_]+-/, '');
  const group = GROUPS.find((g) => name.startsWith(g));
  if (group) name = name.slice(group.length);
  const pm = name.match(/-((?:half|full)-(?:plate|bowl))$/);
  return {
    catSort: Number(m[1]), catKey: m[2], catSlug: m[2].toLowerCase().replace(/_/g, '-'), catName: title(m[2].toLowerCase().replace(/_/g, '-')),
    dishSlug: pm ? name.slice(0, -pm[0].length) : name, portion: pm ? pm[1] : null,
  };
}

/** Diet from the category when it says so (sure), else from the dish words (a guess the owner must confirm). */
export function inferDiet(folder, dishSlug) {
  const key = folder.replace(/^\d\d_/, '');
  if (key.includes('NON_VEG')) return { diet: 'NON_VEG', sure: true };
  if (key.includes('EGG')) return { diet: 'EGG', sure: true };
  if (key.includes('VEG')) return { diet: 'VEG', sure: true };
  const w = `-${dishSlug}-`;
  if (w.includes('-non-veg-') || /-(chicken|mutton|fish|prawns?|kheema|lollipop)-/.test(w)) return { diet: 'NON_VEG', sure: false };
  if (/-(egg|anda|omelette)-/.test(w)) return { diet: 'EGG', sure: false };
  return { diet: 'VEG', sure: false };
}

function makeSku(code, dishSlug, used) {
  const words = dishSlug.replace(/-family-pack-handi$/, '').split('-').filter((w) => w !== 'and').map((w) => w.toUpperCase());
  let parts = [...words];
  while (parts.length > 1 && `${code}-${parts.join('-')}`.length > 32) parts = parts.slice(0, -1);
  let sku = `${code}-${parts.join('-')}`.slice(0, 32).replace(/-+$/, '');
  for (let n = 2; used.has(sku); n++) sku = `${sku.slice(0, 32 - String(n).length - 1).replace(/-+$/, '')}-${n}`;
  used.add(sku);
  return sku;
}

const FAMILY_FOLDER = 'FAMILY_PACKS';
const FAMILY_SUFFIX = '-family-pack-handi';

/**
 * How each photo is used (owner 2026-12-15): one photo per dish, the plain shot when a dish also has a half-plate or
 * half-bowl shot; a family-pack photo becomes a "Family Pack" portion of the biryani of the same name and is itself
 * unused. Throws if a family pack has no biryani, so a renamed photo cannot silently create a dish.
 */
function plan(inventory) {
  const photos = inventory.map((r) => ({ id: r.public_id, ...parsePhoto(r.public_id, r.asset_folder) }))
    .sort((x, y) => x.catSort - y.catSort || x.dishSlug.localeCompare(y.dishSlug) || (x.portion ?? '').localeCompare(y.portion ?? '') || x.id.localeCompare(y.id));
  const dishes = new Map();
  const unused = [];
  const family = [];
  for (const p of photos) {
    if (p.catKey === FAMILY_FOLDER) { family.push(p); unused.push(p.id); continue; }
    const k = `${p.catSort}:${p.dishSlug}`;
    if (!dishes.has(k)) dishes.set(k, { main: null, extra: [], family: false });
    const d = dishes.get(k);
    if (p.portion === null && d.main === null) d.main = p; else d.extra.push(p);
  }
  for (const d of dishes.values()) {
    if (d.main === null) d.main = d.extra.shift();
    unused.push(...d.extra.map((x) => x.id));
  }
  for (const f of family) {
    const base = [...dishes.values()].find((d) => d.main.catKey === 'BIRYANI' && d.main.dishSlug === f.dishSlug.replace(FAMILY_SUFFIX, ''));
    if (!base) throw new Error(`family pack ${f.id} has no biryani of the same name`);
    base.family = true;
  }
  return { dishes: [...dishes.values()], unused };
}

/** Photos that no dish uses (left in Cloudinary untouched; BD-102). */
export function unusedPhotos(inventory) { return plan(inventory).unused; }

/** Sheet rows: one per dish (portion "Standard", default), plus a "Family Pack" portion row under each biryani that has one.
 * BD-120: `descriptions` is { SKU: text }; `skipPhotos` is { SKU: why } for dishes whose photo shows something else.
 * BD-126: `printed` is docs/menu/printed-menu.json; it then decides the sections' and dishes' order, portions and prices. */
export function draftRows(inventory, { descriptions = {}, skipPhotos = {}, printed } = {}) {
  const used = new Set();
  const rows = [];
  for (const { main, family } of plan(inventory).dishes) {
    const { diet, sure } = inferDiet(`${String(main.catSort).padStart(2, '0')}_${main.catKey}`, main.dishSlug);
    const sku = makeSku(CODES[main.catKey] ?? main.catKey.slice(0, 3), main.dishSlug, used);
    rows.push({
      category_sort: String(main.catSort), category_slug: main.catSlug, category_name: main.catName, sku, item_name: title(main.dishSlug),
      diet_type: diet, variant_code: 'STD', variant_label: 'Standard', price_rupees: '', is_default: 'yes', prep_time_min: '',
      packaging_fee_rupees: '0', allergens: '', name_te: '', description: descriptions[sku] ?? '', photo_public_id: sku in skipPhotos ? '' : main.id,
      review_notes: sure ? '' : `diet ${diet} guessed from the name: confirm`,
    });
    if (family) rows.push({ ...Object.fromEntries(SHEET_COLUMNS.map((c) => [c, ''])), sku, variant_code: 'FAM', variant_label: 'Family Pack' });
  }
  for (const sku of [...Object.keys(descriptions), ...Object.keys(skipPhotos)]) if (!used.has(sku)) throw new Error(`${sku} is not a dish on the menu`);
  return printed ? pricedRows(rows, printed) : rows;
}

/** The printed menu laid over the drafted dishes. Every dish must be on it exactly once, so none keeps a stale price. */
function pricedRows(rows, printed) {
  const heads = new Map(rows.filter((r) => r.item_name).map((r) => [r.sku, r]));
  const out = [];
  printed.forEach(({ slug, dishes }, c) => {
    for (const { sku, portions } of dishes) {
      const head = heads.get(sku);
      if (!head) throw new Error(`${sku} is not a dish on the menu, or is printed twice`);
      if (head.category_slug !== slug) throw new Error(`${sku} is printed under ${slug}, not ${head.category_slug}`);
      heads.delete(sku);
      portions.forEach((p, i) => out.push({
        ...(i === 0 ? head : { ...Object.fromEntries(SHEET_COLUMNS.map((k) => [k, ''])), sku }),
        ...(i === 0 ? { category_sort: String(c + 1) } : {}),
        variant_code: p.code, variant_label: p.label, price_rupees: String(p.rupees), is_default: p.default ? 'yes' : '',
      }));
    }
  });
  if (heads.size > 0) throw new Error(`${[...heads.keys()].join(', ')}: not on the printed menu`);
  return out;
}

/** "220" / "220.5" / "220.50" rupees -> integer paise; anything else -> null. No floating point. */
export function rupeesToPaise(s) {
  const m = String(s ?? '').trim().match(/^(\d{1,7})(?:\.(\d{1,2}))?$/);
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}

const yes = (v) => /^(yes|y|true|1)$/i.test(String(v ?? '').trim());
const blank = (v) => String(v ?? '').trim() === '';

/** Filled sheet -> { template, photoMap, problems }. Rows of one sku: the first carries the item, each is a variant. */
export function buildImport(sheet, { draft = false } = {}) {
  const problems = [];
  const items = new Map();
  for (const r of sheet) {
    const sku = String(r.sku ?? '').trim();
    if (!sku) { problems.push('a row has no sku'); continue; }
    if (!items.has(sku)) {
      if (blank(r.item_name) || blank(r.category_slug)) { problems.push(`${sku}: its first row needs category and item name`); continue; }
      items.set(sku, { head: r, variants: [] });
    }
    items.get(sku).variants.push(r);
  }
  const cats = new Map();
  const photoMap = {};
  for (const [sku, { head, variants }] of items) {
    let placeholder = false;
    const vs = variants.map((v, i) => {
      let price = rupeesToPaise(v.price_rupees);
      if (price === null || price === 0) {
        if (draft && blank(v.price_rupees)) { price = DRAFT_PRICE_PAISE; placeholder = true; } else problems.push(`${sku}: price ${JSON.stringify(v.price_rupees ?? '')} is not a rupee amount like 220 or 220.50`);
      }
      const code = String(v.variant_code ?? '').trim().toUpperCase() || 'STD';
      if (!/^[A-Z0-9]{1,8}$/.test(code)) problems.push(`${sku}: variant code ${code} must be 1-8 letters or digits`);
      return { sku_suffix: code, label: String(v.variant_label ?? '').trim() || 'Standard', price_paise: price ?? 0,
        is_default: variants.length === 1 ? true : yes(v.is_default), sort_order: i + 1, is_available: true };
    });
    if (vs.filter((v) => v.is_default).length !== 1) problems.push(`${sku}: exactly one variant must be the default (is_default = yes)`);
    if (new Set(vs.map((v) => v.sku_suffix)).size !== vs.length) problems.push(`${sku}: duplicate variant code`);
    const diet = String(head.diet_type ?? '').trim().toUpperCase();
    if (!DIETS.includes(diet)) problems.push(`${sku}: diet ${diet} must be VEG, NON_VEG or EGG`);
    let prep = Number(String(head.prep_time_min ?? '').trim());
    if (blank(head.prep_time_min) && draft) prep = DRAFT_PREP_MIN;
    else if (!Number.isInteger(prep) || prep < 1 || prep > 180) problems.push(`${sku}: prep time must be 1-180 minutes`);
    const pack = blank(head.packaging_fee_rupees) ? 0 : rupeesToPaise(head.packaging_fee_rupees);
    if (pack === null) problems.push(`${sku}: packaging fee is not a rupee amount`);
    const allergens = String(head.allergens ?? '').split(/[;,\s]+/).filter(Boolean).map((a) => a.toUpperCase());
    for (const a of allergens) if (!/^[A-Z_]{2,24}$/.test(a)) problems.push(`${sku}: allergen ${a} must be like DAIRY or TREE_NUTS`);
    if (placeholder) for (const v of vs) v.is_available = false;
    const photo = String(head.photo_public_id ?? '').trim();
    if (photo) photoMap[sku] = photo;
    const item = {
      sku, name: String(head.item_name).trim(), diet_type: diet, prep_time_min: prep, packaging_fee_paise: pack ?? 0,
      allergens, sort_order: 0, is_available: !placeholder, variants: vs,
      ...(blank(head.name_te) ? {} : { name_te: String(head.name_te).trim() }),
      ...(blank(head.description) ? {} : { description: String(head.description).trim() }),
      ...(photo ? { image_key: `menu/${sku.toLowerCase()}.jpg` } : {}),
    };
    const slug = String(head.category_slug).trim();
    if (!cats.has(slug)) cats.set(slug, { slug, name: String(head.category_name ?? '').trim() || slug, sort_order: Number(head.category_sort) || 0, is_available: true, items: [] });
    const cat = cats.get(slug);
    item.sort_order = cat.items.length + 1;
    cat.items.push(item);
  }
  const categories = [...cats.values()].sort((a, b) => a.sort_order - b.sort_order);
  return { template: { schema_version: '1.0', restaurant_code: RESTAURANT_CODE, categories }, photoMap, problems };
}

// ---- CSV (RFC 4180 subset: quotes, doubled quotes, commas and new lines inside quotes) -------------------------
const cell = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function toCsv(rows, columns = Object.keys(rows[0] ?? {})) {
  return `${[columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\n')}\n`;
}
export function parseCsv(text) {
  const s = text.replace(/^\uFEFF/, '');
  const recs = [];
  let row = [], f = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); recs.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); recs.push(row); }
  const [head, ...body] = recs.filter((r) => r.some((x) => x !== ''));
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
