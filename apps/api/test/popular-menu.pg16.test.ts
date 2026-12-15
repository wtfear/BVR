// A-27 GET /api/menu/popular (BD-08.13, owner 2026-12-15: "Most ordered, last 30 days"). Replaces the customer GST
// invoice on the order page with popular dishes. Public and cached by nothing user-specific, so it must carry zero
// PII (G2): item ids only, which the page joins with #2 /api/menu. Rules tested: the last 30 days only, a cancelled or
// rejected order is no demand, a dish that cannot be ordered now is never offered, a broken snapshot line is
// ignored rather than failing the page, and a short history is topped up in menu order so the list is never empty.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PopularMenuResponseSchema } from '@bvr/contracts';
import { AuthHarness } from './support/authHarness.js';
import { LUNCH, placedOrder } from './support/checkoutFlow.js';

const h = new AuthHarness();
const ordered: string[] = []; // order ids created once, reshaped per test
let menuOrder: string[] = []; // orderable item ids in #2 order

beforeAll(async () => {
  h.clock = LUNCH;
  await h.setup();
  for (let i = 0; i < 4; i++) ordered.push((await placedOrder(h)).order);
  // The seed has two dishes; add ten more (one variant each) so ranking and the six-dish top-up are visible.
  const cat = (await h.q<{ id: string }>('SELECT id FROM menu_categories ORDER BY sort_order, name, id LIMIT 1')).rows[0]!.id;
  for (let n = 0; n < 10; n++) {
    const item = (await h.q<{ id: string }>(`INSERT INTO menu_items (id, category_id, name, price_paise, diet_type, sort_order)
      VALUES (gen_random_uuid(), $1, $2, 10000, 'VEG', $3) RETURNING id`, [cat, `Popular Test Dish ${n}`, 100 + n])).rows[0]!.id;
    await h.q(`INSERT INTO menu_item_variants (id, menu_item_id, label, price_paise, is_default) VALUES (gen_random_uuid(), $1, 'Standard', 10000, true)`, [item]);
  }
  menuOrder = (await h.q<{ id: string }>(`
    SELECT i.id FROM menu_items i JOIN menu_categories c ON c.id = i.category_id
     WHERE c.is_available AND c.archived_at IS NULL AND i.is_available AND i.archived_at IS NULL
       AND EXISTS (SELECT 1 FROM menu_item_variants v WHERE v.menu_item_id = i.id AND v.is_available AND v.archived_at IS NULL)
     ORDER BY c.sort_order, c.name, c.id, i.sort_order, i.name, i.id`)).rows.map((r) => r.id);
}, 90_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => {
  await h.restart();
  await h.q(`UPDATE menu_items SET is_available = true`);
  await h.q(`UPDATE orders SET items_snapshot_json = '[]'::jsonb, created_at = now(), status = 'ORDER_PLACED', cancel_verbal_confirmed_at = NULL WHERE id = ANY($1::uuid[])`, [ordered]);
});

const line = (itemId: string, qty: number) => ({ item_id: itemId, qty, name: 'x', variant_id: itemId, unit_price_paise: 100, line_total_paise: 100 * qty });
const shape = (orderId: string, lines: unknown[], o: { daysAgo?: number; status?: string } = {}) => h.q(
  `UPDATE orders SET items_snapshot_json = $2::jsonb, created_at = now() - make_interval(days => $3::int)${o.status ? `, status = '${o.status}', cancel_verbal_confirmed_at = now()` : ''} WHERE id = $1`,
  [orderId, JSON.stringify(lines), o.daysAgo ?? 0]);
const popular = async () => {
  const r = await h.t.app.inject({ method: 'GET', url: '/api/menu/popular', headers: { 'x-real-ip': h.ip() } });
  expect(r.statusCode, r.body).toBe(200);
  return PopularMenuResponseSchema.parse(r.json()).item_ids;
};

describe('A-27 popular dishes (BD-08.13)', () => {
  it('with no recent orders it still shows six dishes: the top of the menu, in menu order', async () => {
    expect(menuOrder.length).toBeGreaterThanOrEqual(6);
    expect(await popular()).toEqual(menuOrder.slice(0, 6));
  });

  it('ranks by quantity ordered in the last 30 days, then tops up from the menu without repeating a dish', async () => {
    const [a, b, c] = [menuOrder[5]!, menuOrder[4]!, menuOrder[3]!];
    await shape(ordered[0]!, [line(a, 2), line(b, 1)]);
    await shape(ordered[1]!, [line(a, 1), line(b, 1)]);
    await shape(ordered[2]!, [line(c, 1)]);
    await shape(ordered[3]!, [line(c, 50)], { daysAgo: 31 }); // outside the window: no weight
    const got = await popular();
    expect(got.slice(0, 3)).toEqual([a, b, c]); // 3, 2, 1
    expect(got).toEqual([a, b, c, ...menuOrder.filter((x) => ![a, b, c].includes(x)).slice(0, 3)]);
    expect(new Set(got).size).toBe(got.length);
  });

  it('a counter-rejected or counter-cancelled order is not demand', async () => {
    const [a, b] = [menuOrder[7]!, menuOrder[8]!];
    await shape(ordered[0]!, [line(a, 9)], { status: 'COUNTER_REJECTED' });
    await shape(ordered[1]!, [line(a, 9)], { status: 'CANCELLED_BY_COUNTER' });
    await shape(ordered[2]!, [line(b, 1)]);
    const got = await popular();
    expect(got[0]).toBe(b);
    expect(got).not.toContain(a); // index 7: below the six-dish top-up too
  });

  it('never offers a dish that cannot be ordered right now (sold out)', async () => {
    const a = menuOrder[6]!;
    await shape(ordered[0]!, [line(a, 20)]);
    expect((await popular())[0]).toBe(a);
    await h.q('UPDATE menu_items SET is_available = false WHERE id = $1', [a]);
    expect(await popular()).not.toContain(a);
  });

  it('a broken snapshot line (no item id, a non-number qty, an id that is not a uuid) is skipped, not a 500', async () => {
    const a = menuOrder[9]!;
    await shape(ordered[0]!, [{ qty: 5 }, { item_id: menuOrder[1], qty: 'lots' }, { item_id: 'not-a-uuid', qty: 3 }, 'junk', line(a, 1)]);
    expect((await popular())[0]).toBe(a);
  });

  it('answers ids only: no names, prices, phones or order data (G2)', async () => {
    await shape(ordered[0]!, [line(menuOrder[2]!, 1)]);
    const r = await h.t.app.inject({ method: 'GET', url: '/api/menu/popular', headers: { 'x-real-ip': h.ip() } });
    expect(Object.keys(r.json() as object)).toEqual(['item_ids']);
    expect(r.body).not.toMatch(/\+91|phone|name|paise/i);
  });
});
