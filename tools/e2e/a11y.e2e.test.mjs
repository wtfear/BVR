// Slice 4.10: the NFR §4 accessibility contract, measured in Chromium on the real portals with a real order in them.
// Counter and Admin: AA, 2 px focus ring, dialogs by keyboard. Delivery: AAA and 56 px targets. Customer: AA.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE, chromium, counterPage, placePrepaidOrder, query, staffPage } from './support/browser.mjs';
import { dialogKeyboard, lowContrast, outsidePage, projectWords, smallTargets, unnamed, weakFocus } from './support/a11y.mjs';

const PHONE = { width: 390, height: 844 };
const DESK = { width: 1366, height: 768 };
let browser, admin;
beforeAll(async () => {
  browser = await chromium.launch();
  admin = await staffPage(browser, '9000000001', '/admin', DESK); // one Admin device at a time (BD-64)
});
afterAll(async () => { await browser?.close(); });

const settle = async (page) => { await page.waitForLoadState('networkidle').catch(() => {}); await page.waitForTimeout(300); };

describe('accessibility contract (NFR §4)', () => {
  it('Customer: AA contrast and a name on every control, in English and Telugu', async () => {
    const found = {};
    for (const path of ['/', '/checkout', '/about', '/privacy-policy']) {
      const context = await browser.newContext({ viewport: PHONE });
      const page = await context.newPage();
      await page.goto(`${BASE}/`);
      await page.getByRole('button', { name: 'ADD +' }).first().click();
      await page.goto(`${BASE}${path}`);
      await settle(page);
      found[path] = [...await unnamed(page), ...await lowContrast(page, 4.5)];
      const telugu = page.getByRole('button', { name: 'తెలుగు' });
      if (await telugu.count()) { await telugu.first().click(); await settle(page); found[`${path} te`] = [...await unnamed(page), ...await lowContrast(page, 4.5)]; }
      await context.close();
    }
    expect(Object.fromEntries(Object.entries(found).filter(([, f]) => f.length))).toEqual({});
  });

  it('Counter, then the rider it dispatches: names, contrast, focus, dialogs by keyboard, 56 px rider buttons', async () => {
    const found = {};
    const waiting = await placePrepaidOrder('9848000011');
    const bag = await placePrepaidOrder('9848000012');
    const counter = await counterPage(browser, admin.page, DESK);
    const page = counter.page;
    await page.getByRole('button', { name: /Accept/ }).first().waitFor();
    await settle(page);
    found.board = [...await unnamed(page), ...await lowContrast(page, 4.5), ...await weakFocus(page)];
    await page.getByRole('button', { name: 'Reject', exact: true }).first().click();
    await page.getByRole('dialog').waitFor();
    found['reject dialog'] = [...await unnamed(page), ...await lowContrast(page, 4.5), ...await dialogKeyboard(page)];
    for (const path of ['/counter/settlements', '/counter/menu', '/counter/refunds', '/counter/history']) {
      await page.goto(`${BASE}${path}`);
      await settle(page);
      found[path] = [...await unnamed(page), ...await lowContrast(page, 4.5), ...await weakFocus(page)];
    }

    const [{ id: rider }] = await query("SELECT id FROM staff_users WHERE phone_e164 = '+919000000004'");
    for (const body of [{ event: 'COUNTER_ACCEPT' }, { event: 'ASSIGN_RIDER_DISPATCH', rider_id: rider }]) {
      const [{ version }] = await query('SELECT version FROM orders WHERE id = $1', [bag.id]);
      const res = await page.evaluate(async ([id, b]) => {
        const r = await fetch(`/api/orders/${id}/transition`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify(b) });
        return `${r.status} ${r.ok ? '' : await r.text()}`;
      }, [bag.id, { ...body, expected_version: version }]);
      expect(res).toMatch(/^200/);
    }
    expect((await query('SELECT status FROM orders WHERE id = $1', [waiting.id]))[0].status, 'Esc on the reject dialog rejected nothing').toBe('ORDER_PLACED');
    await counter.context.close();

    const riderSide = await staffPage(browser, '9000000004', '/delivery', PHONE);
    await riderSide.page.getByText('RAMAGIRI', { exact: false }).first().waitFor();
    await settle(riderSide.page);
    const rp = riderSide.page;
    found.delivery = [...await unnamed(rp), ...await lowContrast(rp, 7), ...await smallTargets(rp, 56)];
    // BD-139 put "Start delivery" (no dialog) above the handover button, so this names the handover button itself
    await rp.getByRole('button', { name: /handover/i }).first().click();
    await rp.getByRole('dialog').waitFor();
    await settle(rp);
    found['handover dialog'] = [...await unnamed(rp), ...await lowContrast(rp, 7), ...await smallTargets(rp, 56)];
    await rp.goto(`${BASE}/delivery/history`);
    await settle(rp);
    found['/delivery/history'] = [...await unnamed(rp), ...await lowContrast(rp, 7), ...await smallTargets(rp, 56)];
    await riderSide.context.close();
    expect(Object.fromEntries(Object.entries(found).filter(([, f]) => f.length))).toEqual({});
  });

  // The owner, 2026-12-16 (BD-132): nothing cut off on a phone or tablet, and no codes a person cannot read.
  it('every Admin and Counter page fits from 320 to 1366 px and shows no project codes', async () => {
    const found = {};
    await placePrepaidOrder('9848000013');
    const { page } = admin; // an Admin may open the Counter too
    for (const path of ['/admin', '/admin/menu', '/admin/zones', '/admin/staff', '/admin/refunds', '/admin/customers', '/admin/reports', '/admin/ratings', '/admin/health',
      '/counter', '/counter/settlements', '/counter/menu', '/counter/refunds', '/counter/history']) {
      await page.goto(`${BASE}${path}`);
      await settle(page);
      for (const width of [320, 360, 768, 1024, 1366]) {
        await page.setViewportSize({ width, height: 780 });
        found[`${path} ${width}`] = await outsidePage(page);
      }
      found[`${path} words`] = await projectWords(page);
    }
    await page.setViewportSize(DESK);
    expect(Object.fromEntries(Object.entries(found).filter(([, f]) => f.length))).toEqual({});
  });

  it('Admin: names, contrast and focus on all 9 pages; dialogs by keyboard', async () => {
    const found = {};
    const { page } = admin;
    for (const path of ['/admin', '/admin/menu', '/admin/zones', '/admin/staff', '/admin/refunds', '/admin/customers', '/admin/reports', '/admin/ratings', '/admin/health']) {
      await page.goto(`${BASE}${path}`);
      await settle(page);
      found[path] = [...await unnamed(page), ...await lowContrast(page, 4.5), ...await weakFocus(page)];
    }
    for (const [path, button] of [['/admin/staff', 'Add staff'], ['/admin/menu', 'Import menu file']]) {
      await page.goto(`${BASE}${path}`);
      await page.getByRole('button', { name: button }).first().click();
      await page.getByRole('dialog').waitFor();
      found[`${path} dialog`] = [...await unnamed(page), ...await lowContrast(page, 4.5), ...await dialogKeyboard(page)];
    }
    expect(Object.fromEntries(Object.entries(found).filter(([, f]) => f.length))).toEqual({});
  });
});
