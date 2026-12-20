// Admin menu, photo, import and zone routes #54-#66, A-5, A-6 on live PG16 (Slice 2.14a, BD-82): API:L213-L218;
// PRD §3.1, §3.6; BD-53; AT-11 (part), RT-18b. Requests go through the real login and guards.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  AdminCategorySchema, AdminItemSchema, AdminMenuResponseSchema, MenuRepriceResponseSchema, AdminVariantSchema, AdminZoneSchema, AdminZonesResponseSchema, BulkImportResponseSchema,
  MenuImportTemplateSchema, SSE_PAYLOAD_SCHEMAS, type AdminItem, type AdminMenuResponse, type MenuImportTemplate, type MenuResponse,
} from '@bvr/contracts';
import { sql } from '@bvr/db';
import { LocalMedia } from '../src/adapters/media.js';
import { ADMIN, AuthHarness, code, COUNTER, reason, type Res } from './support/authHarness.js';
import { jsonHeaders, ORIGIN } from './support/app.js';
import { LUNCH } from './support/checkoutFlow.js';

const h = new AuthHarness();
const published: Array<{ type: string; payload: Record<string, unknown> }> = [];
let dir = '', admin = '', counter = '';
const BASE = 'http://127.0.0.1:3000/dev-media';

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bvr-media-'));
  h.clock = LUNCH;
  h.adapters = { media: new LocalMedia(dir, BASE) };
  h.extra = { staffEvents: { publish: (type, payload) => { published.push({ type, payload: payload as Record<string, unknown> }); } } };
  await h.setup();
  await h.q('UPDATE staff_users SET pin_changed_at = now()');
  counter = (await h.deviceSession(COUNTER)).at;
  admin = (await h.adminSession()).at;
}, 60_000);
afterAll(async () => { await h.teardown(); await rm(dir, { recursive: true, force: true }); });
beforeEach(async () => { await h.restart(); published.length = 0; }); // fresh rate-limit windows

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
const call = (method: Method, url: string, body?: unknown, at = admin, key: string = randomUUID()): Promise<Res> => h.t.app.inject({
  method, url, cookies: at === '' ? {} : { ngr_staff_at: at }, headers: { 'x-real-ip': h.ip(), ...(method === 'GET' ? {} : { ...jsonHeaders, 'idempotency-key': key }) },
  ...(body === undefined ? {} : { payload: body as object }) });
const good = <T>(r: Res, status: number, schema: { parse(v: unknown): T }): T => { expect(r.statusCode, r.body).toBe(status); return schema.parse(r.json()); };
const photoUrl = { parse: (v: unknown) => (v as { image_url: string }).image_url };
const menu = async (): Promise<AdminMenuResponse> => good(await call('GET', '/api/admin/menu'), 200, AdminMenuResponseSchema);
const onMenu = async (name: string) => ((await h.get('/api/menu')).json() as MenuResponse).categories.flatMap((c) => c.items).find((i) => i.name === name);
const item = async (id: string): Promise<AdminItem> => (await menu()).categories.flatMap((c) => c.items).find((i) => i.id === id)!;
const portion = (label: string, price_paise: number, is_default = false) => ({ label, price_paise, is_default, sort_order: 0, is_available: true });
const dish = (category_id: string, name: string, variants: unknown[] = [portion('Standard', 10_000, true)]) =>
  ({ category_id, name, diet_type: 'VEG', prep_time_min: 10, packaging_fee_paise: 0, allergens: [], sort_order: 1, variants });
const category = async (name: string) => good(await call('POST', '/api/admin/menu/categories', { name, sort_order: 50, is_available: true }), 201, AdminCategorySchema);
const newDish = async (body: unknown) => good(await call('POST', '/api/admin/menu/items', body), 201, AdminItemSchema);

/** The smallest well-formed lossless WebP, padded with an EXIF chunk to a wanted size. */
function webp(total = 0): Buffer {
  const chunk = (id: string, data: Buffer) => {
    const head = Buffer.alloc(8); head.write(id, 0, 'latin1'); head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
  };
  const image = chunk('VP8L', Buffer.from([0x2f, 0, 0, 0, 0, 0x07, 0x10, 0x11]));
  const body = total === 0 ? image : Buffer.concat([image, chunk('EXIF', Buffer.alloc(total - 12 - image.length - 8))]);
  const head = Buffer.alloc(12); head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(body.length + 4, 4); head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}
const upload = (id: string, files: Array<{ field?: string; bytes: Buffer; name?: string }>, at = admin): Promise<Res> => {
  const b = '----bvr';
  const payload = Buffer.concat([...files.flatMap((f) => [
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${f.field ?? 'file'}"; filename="${f.name ?? 'a.webp'}"\r\nContent-Type: image/webp\r\n\r\n`), f.bytes, Buffer.from('\r\n')]), Buffer.from(`--${b}--\r\n`)]);
  return h.t.app.inject({ method: 'POST', url: `/api/admin/menu/${id}/image`, cookies: { ngr_staff_at: at },
    headers: { origin: ORIGIN, 'x-real-ip': h.ip(), 'content-type': `multipart/form-data; boundary=${b}` }, payload });
};

describe('who may use them', () => {
  it('every route is ADMIN-only and refuses unknown ids and fields', async () => {
    const id = randomUUID();
    const all: Array<[Method, string]> = [['GET', '/api/admin/menu'], ['GET', '/api/admin/zones'], ['POST', '/api/admin/menu/categories'], ['PATCH', `/api/admin/menu/categories/${id}`],
      ['DELETE', `/api/admin/menu/categories/${id}`], ['POST', '/api/admin/menu/items'], ['PATCH', `/api/admin/menu/items/${id}`], ['DELETE', `/api/admin/menu/items/${id}`],
      ['POST', `/api/admin/menu/items/${id}/variants`], ['PATCH', `/api/admin/menu/variants/${id}`], ['DELETE', `/api/admin/menu/variants/${id}`],
      ['POST', '/api/admin/menu/bulk-import'], ['POST', '/api/admin/menu/reprice'], ['POST', '/api/admin/zones'], ['PATCH', `/api/admin/zones/${id}`]];
    for (const [m, url] of all) {
      const body = m === 'GET' || m === 'DELETE' ? undefined : {};
      expect(code(await call(m, url, body, counter)), url).toBe('FORBIDDEN_ROLE');
      expect(code(await call(m, url, body, '')), url).toBe('UNAUTHENTICATED');
      if (m === 'DELETE') expect(code(await call(m, url)), url).toBe('NOT_FOUND');
      if (m === 'POST' || m === 'PATCH') expect(code(await call(m, url, { nope: 1 })), url).toBe('VALIDATION_ERROR');
      if (m === 'PATCH') expect(code(await call(m, url, {})), url).toBe('VALIDATION_ERROR'); // nothing to change
    }
    expect(code(await upload(id, [{ bytes: webp() }], counter))).toBe('FORBIDDEN_ROLE');
    expect(code(await upload(id, [{ bytes: webp() }]))).toBe('NOT_FOUND');
    for (const [url, body] of [[`/api/admin/menu/categories/${id}`, { name: 'X' }], [`/api/admin/menu/items/${id}`, { name: 'X' }], [`/api/admin/menu/variants/${id}`, { label: 'X' }], [`/api/admin/zones/${id}`, { name: 'X' }]] as const) {
      expect(code(await call('PATCH', url, body)), url).toBe('NOT_FOUND');
    }
    expect(code(await call('POST', `/api/admin/menu/items/${id}/variants`, portion('X', 100)))).toBe('NOT_FOUND');
  });
});

describe('menu editing (PRD §3.1)', () => {
  it('a dish from creation to archive: live at once, priced by its cheapest portion, every price edit moves menu_version, and archived things stay out of sight', async () => {
    const cat = await category('Chef Specials');
    expect(published).toMatchObject([{ type: 'MENU_UPDATED', payload: { changed_entity: 'CATEGORY', entity_id: cat.id, is_available: true } }]);
    const v0 = (await menu()).menu_version;
    const made = await newDish({ ...dish(cat.id, '  Paneer \n Tikka ', [portion('Full', 24_000, true), portion('Half', 13_000)]), name_te: 'పనీర్ టిక్కా', description: 'Smoky' });
    expect(made).toMatchObject({ name: 'Paneer Tikka', name_te: 'పనీర్ టిక్కా', price_paise: 13_000, sku: null, image_url: null, variants: [{ label: 'Half', is_default: false }, { label: 'Full', is_default: true }] });
    expect((await menu()).menu_version).toBeGreaterThan(v0);
    expect(await onMenu('Paneer Tikka')).toMatchObject({ id: made.id, description: 'Smoky' });
    for (const p of published) SSE_PAYLOAD_SCHEMAS.MENU_UPDATED.parse(p.payload);

    const [half, full] = made.variants;
    const v1 = (await menu()).menu_version;
    expect(good(await call('PATCH', `/api/admin/menu/variants/${half!.id}`, { price_paise: 12_000, label_te: 'హాఫ్' }), 200, AdminVariantSchema)).toMatchObject({ price_paise: 12_000, label: 'Half', label_te: 'హాఫ్' });
    expect([(await item(made.id)).price_paise, (await menu()).menu_version]).toEqual([12_000, v1 + 1]);
    expect(good(await call('PATCH', `/api/admin/menu/items/${made.id}`, { packaging_fee_paise: 500, description: null }), 200, AdminItemSchema)).toMatchObject({ packaging_fee_paise: 500, description: null, name: 'Paneer Tikka' });
    expect((await menu()).menu_version).toBe(v1 + 2);

    // exactly one default, always; the default portion (so also the last one) cannot be archived
    const defaults = async () => (await item(made.id)).variants.filter((v) => v.is_default && v.archived_at === null).map((v) => v.id);
    expect(reason(await call('PATCH', `/api/admin/menu/variants/${full!.id}`, { is_default: false }))).toBe('DEFAULT_PORTION');
    expect(reason(await call('DELETE', `/api/admin/menu/variants/${full!.id}`))).toBe('DEFAULT_PORTION');
    const family = good(await call('POST', `/api/admin/menu/items/${made.id}/variants`, portion('Family', 40_000, true)), 201, AdminVariantSchema);
    expect(await defaults()).toEqual([family.id]);
    good(await call('PATCH', `/api/admin/menu/variants/${full!.id}`, { is_default: true }), 200, AdminVariantSchema);
    expect(await defaults()).toEqual([full!.id]);
    for (const v of [family, half!]) expect((await call('DELETE', `/api/admin/menu/variants/${v.id}`)).statusCode).toBe(204);
    expect((await item(made.id)).price_paise).toBe(24_000);
    expect(code(await call('DELETE', `/api/admin/menu/variants/${half!.id}`))).toBe('NOT_FOUND');
    expect(code(await call('PATCH', `/api/admin/menu/variants/${half!.id}`, { price_paise: 1 }))).toBe('NOT_FOUND');
    // #38 keeps the "starts at" price right too
    const mini = good(await call('POST', `/api/admin/menu/items/${made.id}/variants`, portion('Mini', 5_000)), 201, AdminVariantSchema);
    expect((await item(made.id)).price_paise).toBe(5_000);
    expect((await call('PATCH', `/api/menu/variants/${mini.id}/availability`, { is_available: false })).statusCode).toBe(200);
    expect((await item(made.id)).price_paise).toBe(24_000);

    published.length = 0;
    expect((await call('DELETE', `/api/admin/menu/items/${made.id}`)).statusCode).toBe(204);
    expect(published).toMatchObject([{ payload: { changed_entity: 'ITEM', entity_id: made.id, is_available: false } }]);
    expect(await onMenu('Paneer Tikka')).toBeUndefined();
    expect((await item(made.id)).archived_at).not.toBeNull(); // still there for old orders
    for (const [m, url, body] of [['DELETE', `/api/admin/menu/items/${made.id}`, undefined], ['PATCH', `/api/admin/menu/items/${made.id}`, { name: 'Back' }],
      ['POST', `/api/admin/menu/items/${made.id}/variants`, portion('New', 100)], ['PATCH', `/api/admin/menu/variants/${full!.id}`, { price_paise: 1 }]] as const) {
      expect(code(await call(m, url, body)), `${m} ${url}`).toBe('NOT_FOUND');
    }
  });

  it('a category hides its dishes when archived, its name can be used again, and a live name cannot be taken twice', async () => {
    const a = await category('Ramzan'), b = await category('Sweets');
    await newDish(dish(a.id, 'Haleem'));
    const moved = await newDish(dish(a.id, 'Kheer'));
    expect(good(await call('PATCH', `/api/admin/menu/items/${moved.id}`, { category_id: b.id }), 200, AdminItemSchema).category_id).toBe(b.id);
    expect(reason(await call('POST', '/api/admin/menu/categories', { name: 'Ramzan', sort_order: 1, is_available: true }))).toBe('NAME_TAKEN');
    expect(reason(await call('PATCH', `/api/admin/menu/categories/${b.id}`, { name: 'Ramzan' }))).toBe('NAME_TAKEN');
    expect((await call('DELETE', `/api/admin/menu/categories/${a.id}`)).statusCode).toBe(204);
    expect([await onMenu('Haleem'), (await onMenu('Kheer'))?.id]).toEqual([undefined, moved.id]);
    for (const body of [dish(a.id, 'Late'), dish(randomUUID(), 'Nowhere')]) expect(reason(await call('POST', '/api/admin/menu/items', body))).toBe('CATEGORY_NOT_FOUND');
    expect(reason(await call('PATCH', `/api/admin/menu/items/${moved.id}`, { category_id: a.id }))).toBe('CATEGORY_NOT_FOUND');
    const again = await category('Ramzan');
    expect(again.id).not.toBe(a.id);
    expect((await menu()).categories.filter((c) => c.name.startsWith('Ramzan')).map((c) => [c.id, c.archived_at === null]).sort()).toEqual([[a.id, false], [again.id, true]].sort());
    expect(good(await call('PATCH', `/api/admin/menu/categories/${again.id}`, { name_te: 'రంజాన్', sort_order: 2 }), 200, AdminCategorySchema)).toMatchObject({ name: 'Ramzan', name_te: 'రంజాన్', sort_order: 2, items: [] });
  });

  it.each([
    ['two defaults', { variants: [portion('A', 100, true), portion('B', 100, true)] }], ['no default', { variants: [portion('A', 100)] }], ['no portions', { variants: [] }],
    ['free portion', { variants: [portion('A', 0, true)] }], ['fractional price', { variants: [portion('A', 100.5, true)] }], ['price above the order cap', { variants: [portion('A', 500_001, true)] }],
    ['NUL in the name', { name: 'a\u0000b' }], ['printer escape in the name', { name: 'a\u001B@b' }], ['blank name', { name: ' \n ' }], ['bad diet mark', { diet_type: 'VEGAN' }], ['negative fee', { packaging_fee_paise: -1 }],
  ])('refuses %s and writes nothing', async (_n, bad) => {
    const cat = (await menu()).categories.find((c) => c.archived_at === null)!;
    const count = async () => (await h.q<{ n: number }>('SELECT count(*)::int AS n FROM menu_items')).rows[0]!.n;
    const before = await count();
    expect(code(await call('POST', '/api/admin/menu/items', { ...dish(cat.id, 'Bad'), ...bad }))).toBe('VALIDATION_ERROR');
    expect(await count()).toBe(before);
  });

  it('edits at the same moment never leave zero portions or two defaults', async () => {
    const [a, b] = [await category('Race A'), await category('Race B')];
    // both edits are in flight while the old default is held: the second must see the first one's result
    const held = await newDish(dish(a.id, 'Held', [portion('D', 300, true), portion('X', 200), portion('Y', 100)]));
    const of = (label: string) => held.variants.find((v) => v.label === label)!.id;
    const both = await h.db.transaction().execute(async (trx) => {
      await sql`SELECT 1 FROM menu_item_variants WHERE id = ${of('D')}::uuid FOR UPDATE`.execute(trx);
      const calls = ['X', 'Y'].map((l) => call('PATCH', `/api/admin/menu/variants/${of(l)}`, { is_default: true }));
      await new Promise((r) => setTimeout(r, 400));
      return { calls };
    });
    expect((await Promise.all(both.calls)).map((r) => r.statusCode)).toEqual([200, 200]);
    expect((await item(held.id)).variants.filter((v) => v.is_default)).toHaveLength(1);

    for (let round = 0; round < 8; round++) {
      const made = await newDish(dish(a.id, `Race ${round}`, [portion('D', 300, true), portion('X', 200), portion('Y', 100)]));
      const id = (label: string) => made.variants.find((v) => v.label === label)!.id;
      const res = await Promise.all([
        call('PATCH', `/api/admin/menu/variants/${id('X')}`, { is_default: true }), call('PATCH', `/api/admin/menu/variants/${id('Y')}`, { is_default: true }),
        call('DELETE', `/api/admin/menu/variants/${id('D')}`), call('DELETE', `/api/admin/menu/variants/${id('X')}`),
        call('PATCH', `/api/admin/menu/items/${made.id}`, { category_id: b.id }), call('PATCH', `/api/admin/menu/items/${made.id}`, { category_id: a.id }),
      ]);
      for (const r of res) expect(r.statusCode, r.body).toBeLessThan(500);
      const after = await item(made.id);
      const live = after.variants.filter((v) => v.archived_at === null);
      expect(live.filter((v) => v.is_default)).toHaveLength(1);
      expect(after.price_paise).toBe(Math.min(...live.map((v) => v.price_paise)));
    }
  }, 30_000);
});

// BD-141 (owner 2026-12-19): "for admin add option to increase by some percentage, decrease to some percentage".
describe('A-29 change prices by a percentage (Class A)', () => {
  const send = (body: unknown, key?: string, at = admin) => call('POST', '/api/admin/menu/reprice', body, at, key);
  const prices = async (cat: string) => (await menu()).categories.find((c) => c.id === cat)!.items
    .map((i) => [i.name, i.price_paise, i.variants.map((v) => [v.label, v.price_paise, v.archived_at === null])]);

  it('raises one category by 3% to whole rupees, once, keeps archived portions and other categories, and tells the screens', async () => {
    const cat = await category('Raise Me');
    const other = await category('Leave Me');
    const biryani = await newDish(dish(cat.id, 'Raise Biryani', [portion('Full', 34_000, true), portion('Half', 15_000), portion('Family', 4_550)]));
    await newDish(dish(other.id, 'Leave Curry', [portion('Standard', 29_900, true)]));
    const gone = biryani.variants.find((v) => v.label === 'Half')!;
    expect((await call('DELETE', `/api/admin/menu/variants/${gone.id}`)).statusCode).toBe(204);
    const before = await menu();
    const otherBefore = await prices(other.id);
    published.length = 0;

    const key = randomUUID();
    const r = good(await send({ percent_bps: 300, expected_menu_version: before.menu_version, category_id: cat.id }, key), 200, MenuRepriceResponseSchema);
    expect(r.changed).toBe(2);
    expect(r.menu_version).toBeGreaterThan(before.menu_version); // open carts are priced again (BD-67 b)
    expect(await prices(cat.id)).toEqual([['Raise Biryani', 4_700, [['Family', 4_700, true], ['Half', 15_000, false], ['Full', 35_000, true]]]]);
    expect(await prices(other.id)).toEqual(otherBefore);
    expect(published.filter((e) => e.type === 'MENU_UPDATED')).toHaveLength(1);
    // Stryker 2026-12-20 (BD-146): the one notice names the group that changed, with the new menu version
    expect(published.find((e) => e.type === 'MENU_UPDATED')!.payload).toEqual({ menu_version: r.menu_version, changed_entity: 'CATEGORY', entity_id: cat.id, is_available: true });

    // a double tap or a retry with the same key answers the same and raises nothing twice
    expect(good(await send({ percent_bps: 300, expected_menu_version: before.menu_version, category_id: cat.id }, key), 200, MenuRepriceResponseSchema)).toEqual(r);
    expect((await prices(cat.id))[0]![1]).toBe(4_700);
    // a new tap against the old preview: prices moved since, so it is refused and changes nothing
    const stale = await send({ percent_bps: 300, expected_menu_version: before.menu_version, category_id: cat.id });
    expect([code(stale), reason(stale)]).toEqual(['VERSION_CONFLICT', 'MENU_CHANGED']);
    expect((await prices(cat.id))[0]![2]).toEqual([['Family', 4_700, true], ['Half', 15_000, false], ['Full', 35_000, true]]);

    // a cut of 10% on the whole menu, from the version just read
    const now = await menu();
    const all = good(await send({ percent_bps: -1_000, expected_menu_version: now.menu_version }), 200, MenuRepriceResponseSchema);
    expect(all.changed).toBe(now.categories.flatMap((c) => c.items).filter((i) => i.archived_at === null).flatMap((i) => i.variants).filter((v) => v.archived_at === null && i0(v.price_paise)).length);
    expect((await prices(cat.id))[0]![2]).toEqual([['Family', 4_200, true], ['Half', 15_000, false], ['Full', 31_500, true]]);
    expect((await prices(other.id))[0]![2]).toEqual([['Standard', 26_900, true]]); // ₹269.10 → ₹269
  });

  it('refuses a price above the largest order, an unknown category, a bad body and the Counter, and changes nothing', async () => {
    const cat = await category('Too Dear');
    await newDish(dish(cat.id, 'Gold Biryani', [portion('Standard', 490_000, true)]));
    const v = (await menu()).menu_version;
    expect(reason(await send({ percent_bps: 300, expected_menu_version: v, category_id: cat.id }))).toBe('PRICE_TOO_HIGH');
    expect((await prices(cat.id))[0]![1]).toBe(490_000);
    expect(reason(await send({ percent_bps: 300, expected_menu_version: v, category_id: randomUUID() }))).toBe('CATEGORY_NOT_FOUND');
    for (const bad of [{ percent_bps: 0, expected_menu_version: v }, { percent_bps: 300 }, { percent_bps: 9_000, expected_menu_version: v }]) expect(code(await send(bad)), JSON.stringify(bad)).toBe('VALIDATION_ERROR');
    expect(code(await send({ percent_bps: 300, expected_menu_version: v }, undefined, counter))).toBe('FORBIDDEN_ROLE');
    expect((await menu()).menu_version).toBe(v);
  });
  // Mutation run 2026-12-20 (Stryker): one portion over the cap refuses the whole change; a rise that rounds back to the
  // same rupees changes nothing, keeps the menu version and tells no screen (BD-141)
  it('one dear portion among cheap ones refuses the whole change; a rise that rounds to the same prices is a no-op', async () => {
    const cat = await category('Mixed Dear');
    await newDish(dish(cat.id, 'Mixed Biryani', [portion('Standard', 10_000, true), portion('Royal', 490_000)]));
    const v = (await menu()).menu_version;
    expect(reason(await send({ percent_bps: 300, expected_menu_version: v, category_id: cat.id }))).toBe('PRICE_TOO_HIGH');
    expect((await prices(cat.id))[0]![2]).toEqual([['Standard', 10_000, true], ['Royal', 490_000, true]]);
    // exactly the cap is allowed: ₹4,854 + 3% = ₹4,999.62 → ₹5,000
    const edge = await category('At The Cap');
    await newDish(dish(edge.id, 'Cap Biryani', [portion('Standard', 485_400, true)]));
    expect(good(await send({ percent_bps: 300, expected_menu_version: (await menu()).menu_version, category_id: edge.id }), 200, MenuRepriceResponseSchema).changed).toBe(1);
    expect((await prices(edge.id))[0]![1]).toBe(500_000);
    const tiny = await category('Tiny Rise');
    await newDish(dish(tiny.id, 'Ten Rupee Tea', [portion('Standard', 1_000, true)]));
    const v2 = (await menu()).menu_version;
    published.length = 0;
    const r = good(await send({ percent_bps: 100, expected_menu_version: v2, category_id: tiny.id }), 200, MenuRepriceResponseSchema); // ₹10.10 → ₹10
    expect(r).toEqual({ menu_version: v2, changed: 0 });
    expect(published.filter((e) => e.type === 'MENU_UPDATED')).toHaveLength(0);
  });

});
const i0 = (paise: number) => Math.floor((paise * 9_000 + 500_000) / 1_000_000) * 100 !== paise;

describe('#63 photo (RT-18b, AT-11, BD-53, BD-56)', () => {
  it('a real WebP up to 2 MB is stored under the item code, or its id when it has none, and shown; a new photo gets a new address', async () => {
    const coded = (await menu()).categories.flatMap((c) => c.items).find((i) => i.sku === 'BRY-CHK-DUM')!;
    const url = good(await upload(coded.id, [{ bytes: webp(), name: '../../evil.php' }]), 200, photoUrl);
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:3000\/dev-media\/menu\/bry-chk-dum\.webp\?v=[0-9a-f]{8}$/);
    expect((await onMenu(coded.name))?.image_url).toBe(url);
    expect(published).toMatchObject([{ payload: { changed_entity: 'ITEM', entity_id: coded.id } }]);
    expect(await readFile(path.join(dir, 'menu', 'bry-chk-dum.webp'))).toEqual(webp());
    expect((await h.q<{ k: string }>('SELECT image_key AS k FROM menu_items WHERE id = $1', [coded.id])).rows[0]!.k).toBe('menu/bry-chk-dum.webp');
    const limit = webp(2 * 1024 * 1024);
    expect(limit).toHaveLength(2 * 1024 * 1024);
    expect(good(await upload(coded.id, [{ bytes: limit }]), 200, photoUrl)).not.toBe(url);

    const plain = await newDish(dish((await category('Photos')).id, 'No code'));
    expect((await upload(plain.id, [{ bytes: webp() }])).json()).toEqual({ image_url: expect.stringContaining(`/menu/${plain.id}.webp?v=`) });

    const seen = await h.t.app.inject({ method: 'GET', url: new URL(url).pathname });
    expect([seen.statusCode, seen.headers['content-type'], seen.headers['x-content-type-options'], seen.rawPayload.length]).toEqual([200, 'image/webp', 'nosniff', limit.length]);
    for (const bad of ['/dev-media/menu/..%2F..%2Fpackage.json', '/dev-media/menu/none.webp', '/dev-media/menu/a.txt']) expect((await h.t.app.inject({ method: 'GET', url: bad })).statusCode, bad).toBe(404);
  });

  it('refuses what is too large, not WebP, carries something after the image, or is not exactly one file; nothing is stored', async () => {
    const id = (await menu()).categories.flatMap((c) => c.items).find((i) => i.sku !== null && i.sku !== 'BRY-CHK-DUM')!.id;
    const before = await readdir(path.join(dir, 'menu'));
    const ok = webp();
    const wrongSize = webp(); wrongSize.writeUInt32LE(999, 4);
    const noImage = Buffer.concat([ok.subarray(0, 12), Buffer.from('EXIF\x02\x00\x00\x00ab', 'latin1')]); noImage.writeUInt32LE(noImage.length - 8, 4);
    const unknown = Buffer.from(ok); unknown.write('HTML', 12, 'latin1');
    const hidden = Buffer.concat([ok, Buffer.from('HTML\x02\x00\x00\x00ab', 'latin1')]); hidden.writeUInt32LE(hidden.length - 8, 4);
    const crumbs = Buffer.concat([ok, Buffer.from('<a>!')]); crumbs.writeUInt32LE(crumbs.length - 8, 4);
    const overrun = Buffer.from(ok); overrun.writeUInt32LE(5000, 16);
    const cases: Array<[string, Array<{ field?: string; bytes: Buffer }>, string]> = [
      ['one byte too many', [{ bytes: Buffer.concat([webp(2 * 1024 * 1024), Buffer.alloc(1)]) }], 'PAYLOAD_TOO_LARGE'],
      // AT-11: a 5 MB polyglot (RIFF/WEBP header, then a script and padding) stops at the 2 MB limit, before any sniffing
      ['a 5 MB polyglot', [{ bytes: Buffer.concat([ok, Buffer.from('<script>alert(1)</script>'), Buffer.alloc(5 * 1024 * 1024)]) }], 'PAYLOAD_TOO_LARGE'],
      ['a PNG', [{ bytes: Buffer.from('\x89PNG\r\n\x1a\n0000IHDR', 'latin1') }], 'UNSUPPORTED_MEDIA_TYPE'],
      ['a script behind the image', [{ bytes: Buffer.concat([ok, Buffer.from('<script>')]) }], 'UNSUPPORTED_MEDIA_TYPE'],
      ['a wrong RIFF size', [{ bytes: wrongSize }], 'UNSUPPORTED_MEDIA_TYPE'], ['no image inside', [{ bytes: noImage }], 'UNSUPPORTED_MEDIA_TYPE'],
      ['an unknown chunk', [{ bytes: unknown }], 'UNSUPPORTED_MEDIA_TYPE'], ['an unknown chunk after the image', [{ bytes: hidden }], 'UNSUPPORTED_MEDIA_TYPE'],
      ['a chunk longer than the file', [{ bytes: overrun }], 'UNSUPPORTED_MEDIA_TYPE'], ['bytes too few for a chunk', [{ bytes: crumbs }], 'UNSUPPORTED_MEDIA_TYPE'],
      ['cut short', [{ bytes: ok.subarray(0, 18) }], 'UNSUPPORTED_MEDIA_TYPE'], ['empty', [{ bytes: Buffer.alloc(0) }], 'UNSUPPORTED_MEDIA_TYPE'],
      ['two files', [{ bytes: ok }, { bytes: ok }], 'VALIDATION_ERROR'], ['another field', [{ field: 'photo', bytes: ok }], 'VALIDATION_ERROR'], ['no file', [], 'VALIDATION_ERROR'],
    ];
    for (const [name, files, want] of cases) expect(code(await upload(id, files)), name).toBe(want);
    const broken = await h.t.app.inject({ method: 'POST', url: `/api/admin/menu/${id}/image`, cookies: { ngr_staff_at: admin },
      headers: { origin: ORIGIN, 'x-real-ip': h.ip(), 'content-type': 'multipart/form-data; boundary=x' }, payload: '--x\r\nContent-Disposition: form-data; name="file"; filename="a"\r\n\r\nabc' });
    expect(code(broken)).toBe('VALIDATION_ERROR');
    expect(code(await call('POST', `/api/admin/menu/${id}/image`, {}))).toBe('UNSUPPORTED_CONTENT_TYPE');
    expect(await readdir(path.join(dir, 'menu'))).toEqual(before);
    expect((await item(id)).image_url).toBeNull();
  });
});

describe('#64 bulk import (PRD §3.6, Class A)', () => {
  const file = async (): Promise<MenuImportTemplate> => MenuImportTemplateSchema.parse(JSON.parse(await readFile(new URL('../../../packages/db/seed/menu_import_template.json', import.meta.url), 'utf8')));
  const send = (body: unknown, key?: string) => call('POST', '/api/admin/menu/bulk-import', body, admin, key);

  it('applies a file once per key, works beside portions made by hand, keeps photos and brings back archived rows it names', async () => {
    const t = await file();
    const c0 = t.categories[0]!, i0 = c0.items[0]!;
    const find = async () => (await menu()).categories.flatMap((c) => c.items).find((i) => i.sku === i0.sku)!;
    const before = await find();
    const photo = good(await upload(before.id, [{ bytes: webp() }]), 200, photoUrl);
    good(await call('POST', `/api/admin/menu/items/${before.id}/variants`, portion('By hand', 100, true)), 201, AdminVariantSchema);

    const key = randomUUID();
    const next = { ...t, categories: [{ ...c0, items: [{ ...i0, image_key: undefined, name: 'Renamed Dish' }, ...c0.items.slice(1)] }, ...t.categories.slice(1)] };
    published.length = 0;
    const first = good(await send(next, key), 200, BulkImportResponseSchema);
    expect(first).toMatchObject({ categories_upserted: t.categories.length, items_upserted: t.categories.flatMap((c) => c.items).length, menu_version: (await menu()).menu_version });
    expect(published).toMatchObject([{ type: 'MENU_UPDATED', payload: { changed_entity: 'CATEGORY' } }]);
    const now = await find();
    expect(now).toMatchObject({ id: before.id, name: 'Renamed Dish', image_url: photo, price_paise: 100 }); // the portion made by hand is still the cheapest
    expect(now.variants.filter((v) => v.is_default && v.archived_at === null).map((v) => v.sku_suffix)).toEqual([i0.variants.find((v) => v.is_default)!.sku_suffix]);
    expect((await h.q<{ k: string | null }>('SELECT image_key AS k FROM menu_items WHERE id = $1', [before.id])).rows[0]!.k).toBe(`menu/${i0.sku.toLowerCase()}.webp`);

    published.length = 0;
    expect((await send(next, key)).json()).toEqual(first); // the same click twice
    expect(published).toEqual([]);
    expect(code(await send(t, key))).toBe('IDEMPOTENCY_HASH_MISMATCH');
    expect(good(await send(next), 200, BulkImportResponseSchema).menu_version).toBe(first.menu_version); // an unchanged file changes nothing

    expect((await call('DELETE', `/api/admin/menu/items/${before.id}`)).statusCode).toBe(204);
    good(await send(next), 200, BulkImportResponseSchema);
    expect((await onMenu('Renamed Dish'))?.id).toBe(before.id);
  });

  it('links each named photo and the description on the customer menu; a dish without a photo stays without one; an upload is never replaced (BD-120)', async () => {
    const t = await file();
    const c0 = t.categories[0]!, i0 = c0.items[0]!;
    const one = (sku: string, extra: object) => ({ ...i0, image_key: undefined, name: sku, sku, description: `About ${sku}.`, ...extra });
    const body = { ...t, categories: [{ ...c0, slug: 'linked', name: 'Linked', items: [one('LNK-A', { image_key: 'menu/lnk-a.jpg' }), one('LNK-B', {}), one('LNK-C', { image_key: 'menu/lnk-c.jpg' })] }] };
    const first = good(await send(body), 200, BulkImportResponseSchema);
    const get = async () => Object.fromEntries((await menu()).categories.find((c) => c.slug === 'linked')!.items.map((i) => [i.sku!, i]));
    expect(await onMenu('LNK-A')).toMatchObject({ description: 'About LNK-A.', image_url: `${BASE}/menu/lnk-a.jpg` });
    expect((await onMenu('LNK-B'))!.image_url).toBeNull();
    const photo = good(await upload((await get())['LNK-C']!.id, [{ bytes: webp() }]), 200, photoUrl);
    expect(good(await send(body), 200, BulkImportResponseSchema).menu_version).toBe(first.menu_version);
    expect((await get())['LNK-C']!.image_url).toBe(photo);
    expect((await get())['LNK-A']!.image_url).toBe(`${BASE}/menu/lnk-a.jpg`);

    // the real launch file (printed prices, BD-126) over the same dishes at a ₹1 placeholder: every dish described, 249 of
    // 256 with a photo, all on sale, and each portion at its own price, plates that used to be one "Standard" included
    const launch = JSON.parse(await readFile(new URL('../../../packages/db/seed/menu_bangaruvakili.json', import.meta.url), 'utf8')) as MenuImportTemplate;
    const old = structuredClone(launch);
    for (const i of old.categories.flatMap((c) => c.items)) i.variants = [{ ...i.variants[0]!, sku_suffix: 'STD', label: 'Standard', price_paise: 100, is_default: true }];
    good(await send(old), 200, BulkImportResponseSchema);
    expect(good(await send(launch), 200, BulkImportResponseSchema)).toMatchObject({ categories_upserted: 21, items_upserted: 256, variants_upserted: 267 });
    const skus = new Set(launch.categories.flatMap((c) => c.items.map((i) => i.sku)));
    const live = (await menu()).categories.flatMap((c) => c.items).filter((i) => skus.has(i.sku ?? ''));
    expect([live.length, live.filter((i) => i.description).length, live.filter((i) => i.image_url).length, live.filter((i) => i.is_available).length]).toEqual([256, 256, 249, 256]);
    const portions = (x: { label: string; price_paise: number; is_default: boolean }[]) => x.map((v) => [v.label, v.price_paise, v.is_default]);
    expect(Object.fromEntries(live.map((i) => [i.sku, portions(i.variants)]))).toEqual(Object.fromEntries(launch.categories.flatMap((c) => c.items.map((i) => [i.sku, portions(i.variants)]))));
  });

  it('a bad file writes nothing and says where; a large one fits; three at once end as one whole file', async () => {
    const t = await file();
    const state = async () => JSON.stringify((await menu()).categories.filter((c) => c.name !== 'Made by hand'));
    const before = await state();
    const c0 = t.categories[0]!;
    for (const bad of [{ ...t, extra: 1 }, { ...t, categories: [...t.categories, c0] }, { ...t, categories: [{ ...c0, name: 'a\u0000b' }] }]) {
      const r = await send(bad);
      expect(code(r)).toBe('VALIDATION_ERROR');
      expect((r.json() as { error: { details: { fields: string[] } } }).error.details.fields.length).toBeGreaterThan(0);
    }
    await category('Made by hand');
    expect(reason(await send({ ...t, categories: [{ ...c0, sort_order: 77 }, { ...c0, slug: 'brand-new', name: 'Made by hand', items: [] }] }))).toBe('NAME_TAKEN');
    expect(await state()).toBe(before);

    await h.restart();
    const big = (order: 1 | -1, price: number) => ({ ...t, categories: [1, 2].map((c) => ({ slug: `bulk-${c}`, name: `Bulk ${c}`, sort_order: 90, is_available: true,
      items: Array.from({ length: 100 }, (_, i) => ({ ...c0.items[0]!, sku: `BULK-${c}-${i}`, image_key: undefined, variants: [{ ...portion('Standard', price, true), sku_suffix: 'STD' }] })) }))
      .sort((a, b) => order * a.slug.localeCompare(b.slug)) });
    expect(JSON.stringify(big(1, 100)).length).toBeGreaterThan(64 * 1024);
    expect((await send(big(1, 50))).statusCode).toBe(200);
    const res = await Promise.all([send(big(1, 100)), send(big(-1, 200)), send(big(1, 300))]);
    expect(res.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(new Set((await menu()).categories.filter((c) => c.slug?.startsWith('bulk-')).flatMap((c) => c.items.map((i) => i.price_paise))).size).toBe(1);

    // an edit that waits too long for a row is told to try again, not that the server broke
    const id = (await menu()).categories.flatMap((c) => c.items).find((i) => i.sku === 'BULK-1-0')!.id;
    await h.db.transaction().execute(async (trx) => {
      await sql`SELECT 1 FROM menu_items WHERE id = ${id}::uuid FOR UPDATE`.execute(trx);
      const r = await call('PATCH', `/api/admin/menu/items/${id}`, { name: 'Later' });
      expect([code(r), r.headers['retry-after']]).toEqual(['SERVICE_UNAVAILABLE', '2']);
    });
  }, 30_000);
});

describe('#65, #66, A-6 zones (BD-53 b)', () => {
  const geojson = (radius_m = 3000) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [79.2674, 17.0575] }, properties: { radius_m } });
  const zone = { name: 'Highway', zone_type: 'RADIUS', geojson: geojson(), delivery_fee_paise: 4000, min_order_value_paise: 20_000, free_delivery_above_paise: null, est_delivery_min: 30, allow_manual_verify: false, is_active: true };

  it('a zone is checked before it is saved, is live at once, and an edit marks it changed so open checkouts are priced again', async () => {
    const z = good(await call('POST', '/api/admin/zones', zone), 201, AdminZoneSchema);
    expect(z).toMatchObject(zone);
    const names = async () => ((await h.get('/api/zones')).json() as { zones: Array<{ name: string }> }).zones.map((x) => x.name);
    expect(await names()).toContain('Highway');
    const listed = async () => good(await call('GET', '/api/admin/zones'), 200, AdminZonesResponseSchema).zones.find((x) => x.id === z.id);
    await h.q('UPDATE delivery_zones SET updated_by = NULL WHERE id = $1', [z.id]);
    const edited = good(await call('PATCH', `/api/admin/zones/${z.id}`, { delivery_fee_paise: 0, geojson: geojson(5000), is_active: false }), 200, AdminZoneSchema);
    expect(edited).toMatchObject({ ...zone, delivery_fee_paise: 0, geojson: geojson(5000), is_active: false });
    expect(Date.parse(edited.updated_at)).toBeGreaterThan(Date.parse(z.updated_at)); // #9 compares this with the zone check
    expect((await h.q<{ by: string }>('SELECT updated_by::text AS by FROM delivery_zones WHERE id = $1', [z.id])).rows[0]!.by).toBe((await h.staffRow(ADMIN)).id);
    expect(await names()).not.toContain('Highway');
    expect(await listed()).toEqual(edited);

    const swapped = { ...geojson(), geometry: { type: 'Point', coordinates: [17.0575, 79.2674] } };
    for (const bad of [{ geojson: geojson(99) }, { geojson: geojson(25_001) }, { geojson: swapped }, { geojson: { type: 'Polygon' } }, { zone_type: 'POLYGON' }, { delivery_fee_paise: -1 }, { est_delivery_min: 0 }]) {
      expect(code(await call('POST', '/api/admin/zones', { ...zone, ...bad })), JSON.stringify(bad)).toBe('VALIDATION_ERROR');
      expect(code(await call('PATCH', `/api/admin/zones/${z.id}`, bad)), JSON.stringify(bad)).toBe('VALIDATION_ERROR');
    }
    expect(await listed()).toEqual(edited);
  });
});
