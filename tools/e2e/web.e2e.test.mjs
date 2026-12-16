// Slice 3.6 (BD-90 d, D6): Chromium end-to-end against the built API (mock adapters, seeded dev DB) and `vite preview`
// of the production build. Started by tools/verify-slice3.mjs, which sets E2E_BASE_URL; not part of `pnpm test:unit`.
/* global document, innerWidth */ // inside page.evaluate
// Fewer, stronger scenarios: each crosses build output, proxy, API and browser.
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { BASE, chromium } from './support/browser.mjs';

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
      terms: /shown in your cart before you pay/,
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

describe('Portions and ADD share one row (owner 2026-12-16, BD-127)', () => {
  it('two, three or four portions fit beside ADD and beside the quantity stepper: small phones, English and Telugu', async () => {
    const portion = (n) => ([label, label_te, rupees], i) => ({ id: `v${n}-${i}`, label, label_te, price_paise: rupees * 100, is_available: true, is_default: i === 0 });
    const all = [['Half', 'హాఫ్', 1200], ['Standard', 'స్టాండర్డ్', 1300], ['Family Pack', 'ఫ్యామిలీ ప్యాక్', 1600], ['Full', 'ఫుల్', 1610]];
    const items = [2, 3, 4].map((n) => ({ id: `i${n}`, name: `Dish ${n}`, name_te: null, description: null, description_te: null, diet_type: 'NON_VEG', image_url: null,
      prep_time_min: 15, packaging_fee_paise: 0, allergens: [], is_available: true, variants: all.slice(0, n).map(portion(n)) }));
    const answers = { '/api/menu': { menu_version: 1, categories: [{ id: 'c', name: 'Biryani', name_te: null, is_available: true, items }] },
      '/api/store/availability': { state: 'OPEN', checkout_allowed: true } };
    const wrong = [];
    for (const width of [320, 360, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 800 } });
      const page = await context.newPage();
      await page.route((u) => u.pathname in answers, (r) => r.fulfill({ json: answers[new URL(r.request().url()).pathname] }));
      await page.goto(`${BASE}/`);
      await page.getByText('Dish 4').waitFor();
      await page.getByRole('button', { name: 'Only needed' }).click(); // the cookie pop-up covers the end of the page
      const measure = async (state) => {
        await page.getByText('Dish 4').waitFor(); // the menu loads again after a language switch; an empty page would pass
        wrong.push(...(await page.evaluate(() => [...document.querySelectorAll('article')].flatMap((dish) => {
        const name = dish.querySelector('h3').textContent;
        const choices = [...dish.querySelectorAll('button[aria-pressed], button[aria-haspopup="dialog"]')];
        const order = dish.querySelector('[role=group][aria-label$=quantity]') ?? [...dish.querySelectorAll('button')].find((b) => /^ADD|జోడించు/.test(b.textContent));
        if (!choices.length || !order) return [`${name}: portions ${choices.length}, order button ${!!order}`];
        return choices.flatMap((c) => {
          c.scrollIntoView({ block: 'center' });
          const row = order.getBoundingClientRect();
          const r = c.getBoundingClientRect();
          const bad = [];
          if (Math.abs(r.top - row.top) > 1 || Math.abs(r.bottom - row.bottom) > 1) bad.push('not in the row');
          if (r.right > row.left) bad.push('overlaps ADD');
          // 36 px to see, 44 px to press (customer/controls.tsx TAP)
          const x = r.left + r.width / 2;
          if (r.height < 36 || ![r.top - 3.5, r.bottom + 3.5].every((y) => c.contains(document.elementFromPoint(x, y)))) bad.push('too small to tap');
          const words = document.createRange(); // the text itself: the unseen press area is larger than the button
          words.selectNodeContents(c);
          const w = words.getBoundingClientRect();
          if (w.left < r.left || w.right > r.right || w.top < r.top || w.bottom > r.bottom) bad.push('text cut off');
          return bad.map((b) => `${name} "${c.textContent}": ${b}`);
        });
      }).concat(document.documentElement.scrollWidth > innerWidth ? ['page scrolls sideways'] : []))).map((w) => `${width}px ${state}: ${w}`));
      };
      await measure('en');
      await page.getByRole('button', { name: 'Half ₹1,200' }).first().click();
      await page.getByRole('button', { name: 'ADD +' }).nth(1).click(); // the 3-portion dish now shows − 1 + and "(1)"
      await measure('en, in cart');
      await page.getByRole('button', { name: 'తెలుగు' }).click();
      await measure('te, in cart');
      await page.getByRole('button', { name: 'EN', exact: true }).click();
      await page.getByText('Dish 4').waitFor();
      // A phone whose own font is wider still than CI's, on every machine: Verdana and DejaVu Sans have the same widths.
      await page.addStyleTag({ content: 'article button { font-family: Verdana, "DejaVu Sans" !important; letter-spacing: 0.1em }' });
      await measure('en, in cart, wide font');
      await context.close();
    }
    expect(wrong).toEqual([]);
  });
});

describe('Kitchen route and staff auth (BD-90 d, G3)', () => {
  it('an old /kds bookmark lands on /kot, and with no staff session the kiosk is sent to its pairing page', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const me = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/staff/me');
    await page.goto(`${BASE}/kds`);
    expect((await me).status()).toBe(401);
    await page.waitForURL((u) => u.pathname === '/kot/pair', { timeout: 15_000 });
    await context.close();
  });
});

describe('Four staff apps on one origin (BD-131)', () => {
  it('Chromium itself calls each one installable, as its own app, from any of its pages; offline it opens its own page', async () => {
    const apps = { admin: ['/admin/login', '/admin/menu'], delivery: ['/delivery/login', '/delivery/history'], counter: ['/counter/pair', '/counter/menu'], kot: ['/kot/pair', '/kot'] };
    const ids = new Set();
    // The full browser: Playwright's default headless shell answers "no errors" for any page at all.
    const full = await chromium.launch({ channel: 'chromium' });
    onTestFinished(() => full.close());
    // A test context is a private window, the one thing Chromium may object to.
    const objections = async (cdp) => (await cdp.send('Page.getInstallabilityErrors')).installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito');

    const shared = await full.newPage();
    await shared.goto(`${BASE}/staff/login`); // offers no app; also proves that the check can say no
    expect(await objections(await shared.context().newCDPSession(shared))).toEqual(['no-manifest']);

    for (const [key, paths] of Object.entries(apps)) {
      const context = await full.newContext();
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      for (const path of paths) {
        const html = await (await context.request.get(`${BASE}${path}`)).text(); // before any script runs
        expect([...html.matchAll(/rel="manifest" href="([^"]+)"/g)].map((m) => m[1]), path).toEqual([`/manifest-${key}.webmanifest`]);
        await page.goto(`${BASE}${path}`);
        await page.locator('button[type=submit]').waitFor({ timeout: 15_000 }); // signed out: every path ends at its sign-in page
        expect(new URL(page.url()).pathname).toBe(paths[0]);
        const manifest = await cdp.send('Page.getAppManifest');
        expect(manifest.url, path).toBe(`${BASE}/manifest-${key}.webmanifest`);
        expect(manifest.errors, path).toEqual([]);
        expect(await objections(cdp), path).toEqual([]);
        ids.add((await cdp.send('Page.getAppId')).appId);
      }
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload(); // the first visit is not yet under the service worker
      await page.locator('button[type=submit]').waitFor();
      await context.setOffline(true);
      await page.goto(`${BASE}/${key}`);
      expect(await page.locator('link[rel=manifest]').getAttribute('href')).toBe(`/manifest-${key}.webmanifest`);
      await context.close();
    }
    expect([...ids].map((id) => new URL(id).pathname).sort()).toEqual(['/admin', '/counter', '/delivery', '/kot']);
  });
});
