// Slice 4.6 / BD-102 / BD-113: tools/cloudinary-normalize.mjs renames each mapped menu photo to
// bangaruvakili/menu/<sku lower-case> and writes image_key / image_url. Everything runs against a stubbed fetch and
// an in-memory database: no test talks to Cloudinary or Postgres.
// Cloudinary docs read 2026-12-15: signing https://cloudinary.com/documentation/authentication_signatures ,
// rename https://cloudinary.com/documentation/image_upload_api_reference_rename_public_id (overwrite defaults to
// false), listing https://cloudinary.com/documentation/admin_api_resources_get_resources (Basic auth, prefix,
// max_results up to 500, next_cursor; the Admin API allows 500 requests an hour on the Free plan, so the tool lists
// once per run, not once per photo).
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  sign, publicUrl, validateMap, planNormalize, dbAction, createClient, applyNormalize, WIDTH_CAP, MENU_PREFIX,
} from '../lib/cloudinary.mjs';

const SECRET = 'test_secret_never_sent';
const CLOUD = 'bvr-cloud';
const P = (s) => `${MENU_PREFIX}${s}`;

describe('signing and URLs agree with the API adapter (BD-102)', () => {
  it('sign() matches Cloudinary\'s two worked examples', () => {
    expect(sign({ timestamp: '1315060510' }, 'abcd')).toBe('a21ad0f63beb4de2e5575204b79ab90bffb02c10');
    expect(sign({ timestamp: '1315060510', public_id: 'sample_image', eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop', api_key: 'k', file: 'f' }, 'abcd'))
      .toBe('bfd09f95f331f558cbd1320e67aa8d488770583e');
  });

  it('publicUrl() is the same rule and width cap as apps/api CloudinaryMedia', () => {
    expect(publicUrl(CLOUD, 'menu/vsp-tomato-soup.jpg')).toBe(`https://res.cloudinary.com/${CLOUD}/image/upload/f_auto,q_auto,c_limit,w_800/bangaruvakili/menu/vsp-tomato-soup`);
    const api = readFileSync(new URL('../../apps/api/src/adapters/media.ts', import.meta.url), 'utf8');
    expect(api).toContain(`export const CLOUDINARY_WIDTH_CAP = ${WIDTH_CAP};`);
    expect(api).toContain("const CLOUDINARY_MENU_PREFIX = 'bangaruvakili/menu/';");
    expect(api).toContain('/image/upload/f_auto,q_auto,c_limit,w_${CLOUDINARY_WIDTH_CAP}/');
  });
});

describe('validateMap (reviewed sku → public_id map)', () => {
  it('accepts the launch map docs/menu/photo-map.json', () => {
    const map = JSON.parse(readFileSync(new URL('../../docs/menu/photo-map.json', import.meta.url), 'utf8'));
    expect(validateMap(map)).toEqual([]);
    expect(Object.keys(map)).toHaveLength(249); // 256 dishes less the 7 photos left out (BD-120)
  });

  it('refuses a bad sku, a photo outside the menu folder, a photo used twice and skus that collide when lower-cased', () => {
    const p = validateMap({ 'BAD SKU': P('a'), 'OK-1': 'samples/food', 'OK-2': P('b'), 'OK-3': P('b'), 'Dup-4': P('c'), 'DUP-4': P('d') });
    expect(p.join('\n')).toMatch(/BAD SKU/);
    expect(p.join('\n')).toMatch(/OK-1.*samples\/food/);
    expect(p.join('\n')).toMatch(/bangaruvakili\/menu\/b.*twice|twice.*bangaruvakili\/menu\/b/);
    expect(p.join('\n')).toMatch(/DUP-4/i);
  });
});

describe('planNormalize (rename plan from a map and the current listing)', () => {
  const listing = [
    { public_id: P('soups-tomato-soup'), format: 'jpg' },
    { public_id: P('nsp-chicken-corn-soup'), format: 'jpg' },   // already normalized (a previous run)
    { public_id: P('desserts-drinks-lassi'), format: 'jpg' },   // both old and new exist: refuse
    { public_id: P('drk-lassi'), format: 'jpg' },
    { public_id: P('half-plate-biryani'), format: 'jpg' },      // not in the map
    { public_id: P('ice-kulfi-old'), format: 'gif' },           // a format BD-53 cannot name
  ];
  const map = {
    'VSP-TOMATO-SOUP': P('soups-tomato-soup'),
    'NSP-CHICKEN-CORN-SOUP': P('soups-chicken-corn-soup'),
    'DRK-LASSI': P('desserts-drinks-lassi'),
    'NST-GONE': P('soups-gone'),
    'ICE-KULFI': P('ice-kulfi-old'),
  };
  const plan = planNormalize(map, listing);
  const row = (sku) => plan.rows.find((r) => r.sku === sku);

  it('rename when only the old name exists; the key carries the stored format (BD-53)', () => {
    expect(row('VSP-TOMATO-SOUP')).toMatchObject({ action: 'rename', from: P('soups-tomato-soup'), to: P('vsp-tomato-soup'), key: 'menu/vsp-tomato-soup.jpg' });
  });
  it('done (no rename) when only the new name exists: an idempotent re-run', () => {
    expect(row('NSP-CHICKEN-CORN-SOUP')).toMatchObject({ action: 'done', to: P('nsp-chicken-corn-soup'), key: 'menu/nsp-chicken-corn-soup.jpg' });
  });
  it('conflict when the target already exists beside the source: never overwritten', () => {
    expect(row('DRK-LASSI')).toMatchObject({ action: 'conflict' });
  });
  it('missing when neither exists; a format outside webp/jpg/png is a problem', () => {
    expect(row('NST-GONE')).toMatchObject({ action: 'missing' });
    expect(row('ICE-KULFI')).toMatchObject({ action: 'problem' });
  });
  it('lists photos the map does not use and leaves them alone', () => {
    expect(plan.unmapped).toEqual([P('half-plate-biryani')]);
  });
});

describe('dbAction (image_key / image_url write)', () => {
  const key = 'menu/vsp-tomato-soup.jpg', url = publicUrl(CLOUD, key);
  it.each([
    [null, 'missing'],
    [{ image_key: null, image_url: null }, 'update'],
    [{ image_key: key, image_url: null }, 'update'],
    [{ image_key: key, image_url: url }, 'same'],
    [{ image_key: key, image_url: `${url}?v=ab12cd34` }, 'same'], // an Admin upload to the same name keeps its cache buster
    [{ image_key: key, image_url: 'https://old.example/x.jpg' }, 'update'],
    [{ image_key: 'menu/vsp-tomato-soup.webp', image_url: 'x?v=1' }, 'kept-upload'], // an Admin upload wins (BD-102)
  ])('%j → %s', (row, want) => { expect(dbAction(row, key, url)).toBe(want); });
});

// ---- a fake Cloudinary account behind a stubbed fetch, and a fake menu_items table ----
function fakeCloudinary(initial, { failRenameAfter = Infinity, sneakTarget = null } = {}) {
  const store = new Map(initial.map((a) => [a.public_id, a.format]));
  const calls = [];
  let renames = 0;
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const fields = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : {};
    calls.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {}, fields });
    if (u.pathname === `/v1_1/${CLOUD}/resources/image/upload`) {
      const ids = [...store.keys()].filter((id) => id.startsWith(u.searchParams.get('prefix'))).sort();
      const start = Number(u.searchParams.get('next_cursor') ?? 0), size = 2; // small pages exercise next_cursor
      const page = ids.slice(start, start + size).map((public_id) => ({ public_id, format: store.get(public_id) }));
      return Response.json({ resources: page, ...(start + size < ids.length ? { next_cursor: String(start + size) } : {}) });
    }
    if (u.pathname === `/v1_1/${CLOUD}/image/rename`) {
      if (renames >= failRenameAfter) throw new TypeError('fetch failed'); // the process "crashes" here
      const { from_public_id: from, to_public_id: to } = fields;
      if (sneakTarget === to) store.set(to, 'jpg'); // someone else wrote the target after our listing
      if (!store.has(from)) return Response.json({ error: { message: 'Resource not found' } }, { status: 404 });
      if (store.has(to) && fields.overwrite !== 'true') return Response.json({ error: { message: 'to_public_id already exists' } }, { status: 400 });
      store.set(to, store.get(from)); store.delete(from); renames++;
      return Response.json({ public_id: to, format: store.get(to) });
    }
    return new Response('no route', { status: 404 });
  };
  return { store, calls, fetch };
}
function fakeDb(rows) {
  const t = new Map(rows.map((r) => [r.sku, { image_key: null, image_url: null, ...r }]));
  let writes = 0;
  return {
    t, get writes() { return writes; },
    read: async (sku) => { const r = t.get(sku); return r ? { image_key: r.image_key, image_url: r.image_url } : null; },
    write: async (sku, key, url) => { writes++; Object.assign(t.get(sku), { image_key: key, image_url: url }); },
  };
}
const client = (f) => createClient({ cloudName: CLOUD, apiKey: '1234', apiSecret: SECRET }, { fetch: f, now: () => 1_765_800_000_000 });
const silent = () => {};

describe('createClient (stubbed fetch)', () => {
  it('lists the menu folder with Basic auth and follows next_cursor; the secret is never in a URL', async () => {
    const c = fakeCloudinary([{ public_id: P('a'), format: 'jpg' }, { public_id: P('b'), format: 'jpg' }, { public_id: P('c'), format: 'png' }, { public_id: 'samples/x', format: 'jpg' }]);
    expect(await client(c.fetch).listMenu()).toEqual([{ public_id: P('a'), format: 'jpg' }, { public_id: P('b'), format: 'jpg' }, { public_id: P('c'), format: 'png' }]);
    expect(c.calls).toHaveLength(2);
    for (const call of c.calls) {
      expect(call.url).toMatch(/^https:\/\/api\.cloudinary\.com\/v1_1\/bvr-cloud\/resources\/image\/upload\?prefix=bangaruvakili%2Fmenu%2F&max_results=500/);
      expect(call.url).not.toContain(SECRET);
      expect(call.headers.authorization).toBe(`Basic ${Buffer.from(`1234:${SECRET}`).toString('base64')}`);
    }
  });

  it('renames with a signed form: overwrite=false, invalidate=true, no secret in any field', async () => {
    const c = fakeCloudinary([{ public_id: P('old'), format: 'jpg' }]);
    await client(c.fetch).rename(P('old'), P('new'));
    const call = c.calls[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('https://api.cloudinary.com/v1_1/bvr-cloud/image/rename');
    expect(Object.keys(call.fields).sort()).toEqual(['api_key', 'from_public_id', 'invalidate', 'overwrite', 'signature', 'timestamp', 'to_public_id']);
    expect(call.fields).toMatchObject({ from_public_id: P('old'), to_public_id: P('new'), overwrite: 'false', invalidate: 'true', timestamp: '1765800000', api_key: '1234' });
    const signed = `from_public_id=${P('old')}&invalidate=true&overwrite=false&timestamp=1765800000&to_public_id=${P('new')}${SECRET}`;
    expect(call.fields.signature).toBe(createHash('sha1').update(signed).digest('hex'));
    for (const v of Object.values(call.fields)) expect(String(v)).not.toContain(SECRET);
  });

  it('a refused rename throws an error that names the HTTP status and carries no secret', async () => {
    const c = fakeCloudinary([{ public_id: P('old'), format: 'jpg' }, { public_id: P('new'), format: 'jpg' }]);
    const e = await client(c.fetch).rename(P('old'), P('new')).catch((x) => x);
    expect(e.message).toMatch(/400/);
    expect(e.message).not.toContain(SECRET);
  });
});

describe('applyNormalize (--apply)', () => {
  const photos = () => [
    { public_id: P('soups-tomato-soup'), format: 'jpg' },
    { public_id: P('soups-chicken-corn-soup'), format: 'jpg' },
    { public_id: P('desserts-drinks-lassi'), format: 'jpg' },
    { public_id: P('half-plate-biryani'), format: 'jpg' },
  ];
  const map = { 'VSP-TOMATO-SOUP': P('soups-tomato-soup'), 'NSP-CHICKEN-CORN-SOUP': P('soups-chicken-corn-soup'), 'DRK-LASSI': P('desserts-drinks-lassi') };
  const menu = () => [{ sku: 'VSP-TOMATO-SOUP' }, { sku: 'NSP-CHICKEN-CORN-SOUP' }, { sku: 'DRK-LASSI' }];
  const url = (slug, ext = 'jpg') => ({ image_key: `menu/${slug}.${ext}`, image_url: publicUrl(CLOUD, `menu/${slug}.${ext}`) });

  it('renames every mapped photo, writes image_key / image_url, leaves the unmapped photo; a re-run changes nothing', async () => {
    const c = fakeCloudinary(photos()), db = fakeDb(menu());
    const r1 = await applyNormalize({ map, client: client(c.fetch), db, cloudName: CLOUD, log: silent });
    expect(r1).toMatchObject({ ok: true, renamed: 3, dbUpdated: 3, failed: 0 });
    expect([...c.store.keys()].sort()).toEqual([P('drk-lassi'), P('half-plate-biryani'), P('nsp-chicken-corn-soup'), P('vsp-tomato-soup')]);
    expect(db.t.get('VSP-TOMATO-SOUP')).toMatchObject(url('vsp-tomato-soup'));

    const before = c.calls.length, writes = db.writes;
    const r2 = await applyNormalize({ map, client: client(c.fetch), db, cloudName: CLOUD, log: silent });
    expect(r2).toMatchObject({ ok: true, renamed: 0, skipped: 3, dbUpdated: 0, dbSame: 3 });
    expect(c.calls.slice(before).every((x) => x.method === 'GET')).toBe(true); // only the listing
    expect(db.writes).toBe(writes);
  });

  it('crash between a rename and its database write: the next run lists again and finishes, with no double rename', async () => {
    const c = fakeCloudinary(photos()), db = fakeDb(menu());
    const write = db.write; let crash = true;
    db.write = async (...a) => { if (crash) { crash = false; throw new Error('Connection terminated unexpectedly'); } return write(...a); };
    await expect(applyNormalize({ map, client: client(c.fetch), db, cloudName: CLOUD, log: silent })).rejects.toThrow(/Connection terminated/);
    expect(c.store.has(P('vsp-tomato-soup'))).toBe(true);
    expect(c.store.has(P('soups-chicken-corn-soup'))).toBe(true); // stopped before the next rename
    expect(db.t.get('VSP-TOMATO-SOUP').image_key).toBeNull();

    const posts = c.calls.length;
    const r = await applyNormalize({ map, client: client(c.fetch), db, cloudName: CLOUD, log: silent });
    expect(r).toMatchObject({ ok: true, renamed: 2, skipped: 1, dbUpdated: 3 });
    expect(c.calls.slice(posts).filter((x) => x.method === 'POST').map((x) => x.fields.from_public_id)).toEqual([P('soups-chicken-corn-soup'), P('desserts-drinks-lassi')]);
    expect(db.t.get('VSP-TOMATO-SOUP')).toMatchObject(url('vsp-tomato-soup'));
  });

  it('a network failure mid-run stops the run; the next run resumes from the listing', async () => {
    const c = fakeCloudinary(photos(), { failRenameAfter: 1 }), db = fakeDb(menu());
    await expect(applyNormalize({ map, client: client(c.fetch), db, cloudName: CLOUD, log: silent })).rejects.toThrow(/fetch failed/);
    expect(db.t.get('VSP-TOMATO-SOUP')).toMatchObject(url('vsp-tomato-soup'));
    const c2 = fakeCloudinary([...c.store].map(([public_id, format]) => ({ public_id, format })));
    expect(await applyNormalize({ map, client: client(c2.fetch), db, cloudName: CLOUD, log: silent })).toMatchObject({ ok: true, renamed: 2, skipped: 1, dbUpdated: 2, dbSame: 1 });
  });

  it('refuses the whole run, renaming nothing, when a target already exists beside its source', async () => {
    const c = fakeCloudinary([...photos(), { public_id: P('drk-lassi'), format: 'jpg' }]), db = fakeDb(menu());
    const r = await applyNormalize({ map, client: client(c.fetch), db, cloudName: CLOUD, log: silent });
    expect(r).toMatchObject({ ok: false, renamed: 0 });
    expect(c.calls.every((x) => x.method === 'GET')).toBe(true);
    expect(db.writes).toBe(0);
  });

  it('a target that appears after the listing is refused by Cloudinary (overwrite=false): that row fails, the rest finish', async () => {
    const c = fakeCloudinary(photos(), { sneakTarget: P('nsp-chicken-corn-soup') }), db = fakeDb(menu());
    const r = await applyNormalize({ map, client: client(c.fetch), db, cloudName: CLOUD, log: silent });
    expect(r).toMatchObject({ ok: false, renamed: 2, failed: 1, dbUpdated: 2 });
    expect(c.store.has(P('soups-chicken-corn-soup'))).toBe(true); // the source is untouched
    expect(db.t.get('NSP-CHICKEN-CORN-SOUP').image_key).toBeNull();
  });

  it('re-run after an Admin replaced a normalized photo keeps its key and ?v= address; a sku missing from menu_items is reported', async () => {
    const c = fakeCloudinary(photos().map((p) => (p.public_id === P('soups-tomato-soup') ? { public_id: P('vsp-tomato-soup'), format: 'webp' } : p)));
    const uploaded = { image_key: 'menu/vsp-tomato-soup.webp', image_url: `${publicUrl(CLOUD, 'menu/vsp-tomato-soup.webp')}?v=ab12cd34` };
    const db = fakeDb([{ sku: 'VSP-TOMATO-SOUP', ...uploaded }, { sku: 'NSP-CHICKEN-CORN-SOUP' }]);
    const r = await applyNormalize({ map, client: client(c.fetch), db, cloudName: CLOUD, log: silent });
    expect(r).toMatchObject({ ok: false, renamed: 2, skipped: 1, dbSame: 1, keptUpload: 0, dbMissing: 1, dbUpdated: 1 });
    expect(db.t.get('VSP-TOMATO-SOUP')).toMatchObject(uploaded);
  });

  it('photos only (no database): renames every mapped photo, touches no row, and a later run with the database only links', async () => {
    const c = fakeCloudinary(photos()), db = fakeDb(menu());
    expect(await applyNormalize({ map, client: client(c.fetch), db: null, cloudName: CLOUD, log: silent })).toMatchObject({ ok: true, renamed: 3, dbUpdated: 0, dbMissing: 0 });
    expect(c.store.has(P('vsp-tomato-soup'))).toBe(true);
    expect(await applyNormalize({ map, client: client(c.fetch), db, cloudName: CLOUD, log: silent })).toMatchObject({ ok: true, renamed: 0, skipped: 3, dbUpdated: 3 });
  });

  it('refuses an invalid map before any network call', async () => {
    const c = fakeCloudinary(photos()), db = fakeDb(menu());
    const r = await applyNormalize({ map: { 'bad sku': P('x') }, client: client(c.fetch), db, cloudName: CLOUD, log: silent });
    expect(r.ok).toBe(false);
    expect(c.calls).toHaveLength(0);
  });
});
