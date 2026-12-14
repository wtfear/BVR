// Slice 3.6 (BD-90 d, D6): Chromium end-to-end against the built API (mock adapters, seeded dev DB) and `vite preview`
// of the production build. Started by tools/verify-slice3.mjs, which sets E2E_BASE_URL; not part of `pnpm test:unit`.
// Fewer, stronger scenarios: each crosses build output, proxy, API and browser.
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// playwright is an apps/web devDependency (BD-90 c); resolve it from there (pnpm keeps packages strict).
const { chromium } = createRequire(new URL('../../apps/web/package.json', import.meta.url))('playwright');

const BASE = process.env.E2E_BASE_URL;
if (!BASE) throw new Error('E2E_BASE_URL is not set: run `pnpm verify:slice3` (it starts the API and the web preview)');

let browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

describe('KYC pages with JavaScript off (UX:L126, Slice 3.5)', () => {
  it('each of the 5 pages is complete static HTML: heading, legal text, links, and not one script request', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    const scripts = [];
    page.on('request', (r) => {
      if (r.resourceType() === 'script') scripts.push(r.url());
    });
    const expectText = {
      about: /FSSAI License No\./,
      contact: /Grievance Officer/,
      'privacy-policy': /Data Fiduciary/,
      terms: /₹149/,
      'refund-policy': /5–7 business days/,
    };
    for (const [view, text] of Object.entries(expectText)) {
      const res = await page.goto(`${BASE}/${view}`);
      expect(res?.status(), view).toBe(200);
      await expect(page.locator('h1').first().textContent()).resolves.toBeTruthy();
      expect(await page.locator('body').innerText(), view).toMatch(text);
      expect(await page.locator('nav a[href="/privacy-policy"]').count(), view).toBe(1);
    }
    expect(scripts).toEqual([]);
    await context.close();
  });
});

describe('Customer / against the live API', () => {
  it('renders the seeded menu through the proxy; the only refused API call is the optional session probe', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = [];
    const badApi = [];
    page.on('console', (m) => {
      // Chrome logs every non-2xx resource as a console error; API statuses are asserted exactly below instead.
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text());
    });
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('response', (r) => {
      const path = new URL(r.url()).pathname;
      if (!path.startsWith('/api/') || r.status() < 400) return;
      // A-10 GET /api/customer/me probes the optional ngr_cust_sess (UX:L122 "ngr_cust_sess opt"): 401 = signed out.
      if (path === '/api/customer/me' && r.status() === 401) return;
      badApi.push(`${r.status()} ${path}`);
    });
    const menu = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/menu');
    await page.goto(`${BASE}/`);
    expect((await menu).status()).toBe(200);
    await expect(page.getByText('Chicken Dum Biryani').first().waitFor({ timeout: 15_000 })).resolves.toBeUndefined();
    expect(badApi).toEqual([]);
    expect(errors).toEqual([]);
    await context.close();
  });
});

describe('Kitchen route and staff auth (BD-90 d, G3)', () => {
  it('an old /kds bookmark lands on /kot, and with no staff session the kiosk is sent to /pair', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const me = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/staff/me');
    await page.goto(`${BASE}/kds`);
    expect((await me).status()).toBe(401);
    await page.waitForURL((u) => u.pathname === '/pair', { timeout: 15_000 });
    expect(new URL(page.url()).pathname).toBe('/pair');
    await context.close();
  });
});
