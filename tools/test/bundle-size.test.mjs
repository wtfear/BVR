import { describe, expect, it } from 'vitest';
import { BUDGET, KYC_VIEWS, STAFF_ENTRIES, buildProblems, customerRootFiles, overBudget, parseInitialAssets, sizes, total } from '../lib/bundle-size.mjs';

describe('parseInitialAssets', () => {
  it('collects module entry, modulepreloads and stylesheets, ignoring icons and non-module scripts', () => {
    const html = `
      <link rel="icon" href="/favicon.svg">
      <script type="module" crossorigin src="/assets/index-abc.js"></script>
      <link rel="modulepreload" crossorigin href="/assets/vendor-def.js">
      <link rel="stylesheet" crossorigin href="/assets/index-123.css">
      <script src="/legacy.js"></script>`;
    expect(parseInitialAssets(html).sort()).toEqual(['/assets/index-123.css', '/assets/index-abc.js', '/assets/vendor-def.js']);
  });
});

describe('sizes', () => {
  it('gzip of highly repetitive input is far below raw size', () => {
    const s = sizes(Buffer.from('a'.repeat(10_000)));
    expect(s.raw).toBe(10_000);
    expect(s.gzip).toBeLessThan(200);
  });
});

describe('BD-90 (a) customer `/` budget', () => {
  it('is ratchet-only: never above 105 KiB gzip / 90 KiB Brotli (lowering is fine, raising fails here)', () => {
    expect(BUDGET.gzip).toBeLessThanOrEqual(105 * 1024);
    expect(BUDGET.brotli).toBeLessThanOrEqual(90 * 1024);
    expect(Object.isFrozen(BUDGET)).toBe(true);
  });

  it('counts the entry, its CSS, and the customer portal chunk with static imports, but no lazy chunk', () => {
    const manifest = {
      'index.html': { file: 'assets/index.js', css: ['assets/index.css'], dynamicImports: ['src/portals/customer/index.tsx', 'src/portals/admin/index.tsx'] },
      'src/portals/customer/index.tsx': { file: 'assets/customer.js', imports: ['index.html', '_Fssai.js'], dynamicImports: ['src/portals/customer/CheckoutPage.tsx'] },
      '_Fssai.js': { file: 'assets/Fssai.js', imports: ['_shared.js'] },
      '_shared.js': { file: 'assets/shared.js', css: ['assets/shared.css'] },
      'src/portals/customer/CheckoutPage.tsx': { file: 'assets/checkout.js' },
      'src/portals/admin/index.tsx': { file: 'assets/admin.js' },
    };
    expect(customerRootFiles(manifest).sort()).toEqual(
      ['assets/Fssai.js', 'assets/customer.js', 'assets/index.css', 'assets/index.js', 'assets/shared.css', 'assets/shared.js'],
    );
  });

  it('fails loudly when the customer portal is not in the manifest (a rename cannot shrink the measurement to zero)', () => {
    expect(() => customerRootFiles({ 'index.html': { file: 'assets/index.js' } })).toThrow(/customer/);
  });

  it('reports each limit crossed, at the boundary: equal passes, one byte over fails', () => {
    expect(overBudget({ raw: 0, gzip: BUDGET.gzip, brotli: BUDGET.brotli })).toEqual([]);
    expect(overBudget({ raw: 0, gzip: BUDGET.gzip + 1, brotli: BUDGET.brotli })).toHaveLength(1);
    expect(overBudget({ raw: 0, gzip: BUDGET.gzip, brotli: BUDGET.brotli + 1 })[0]).toMatch(/^brotli/);
    expect(total([Buffer.from('ab'), Buffer.from('cd')]).raw).toBe(4);
  });
});

describe('BD-90 (b) build isolation rules kept from the frontend', () => {
  const staffPage = (k) => `<link rel="manifest" href="/manifest-${k}.webmanifest" /><script type="module" src="/assets/index.js"></script>`;
  const good = () => ({
    html: '<meta name="referrer" content="strict-origin-when-cross-origin"><link rel="manifest" href="/manifest.webmanifest" /><script type="module" src="/assets/index.js"></script>',
    js: new Map([
      ['assets/index.js', 'console.log(1)'],
      ['assets/delivery-x.js', 'new Dexie("bvr_delivery_pwa"); "Doorstep UPI QR Code"'],
    ]),
    css: new Map([['assets/index.css', 'body{}']]),
    sw: "if (url.pathname.startsWith('/api/')) return; if (req.method !== 'GET') return;",
    kyc: new Map(KYC_VIEWS.map((v) => [v, `<!doctype html><html lang="en"><body><main><h1>${v}</h1></main></body></html>`])),
    staff: new Map(Object.entries(STAFF_ENTRIES).flatMap(([k, pages]) => pages.map((p) => [p, staffPage(k)]))),
    manifests: new Set(['manifest.webmanifest', ...Object.keys(STAFF_ENTRIES).map((k) => `manifest-${k}.webmanifest`)]),
  });

  it('a clean build has no problems', () => {
    expect(buildProblems(good())).toEqual([]);
  });

  it('flags runtime zod, Dexie outside delivery, localhost URLs, CDNs, a missing referrer meta and sw.js bypasses', () => {
    const b = good();
    b.js.set('assets/index.js', 'class ZodError{}; fetch("http://localhost:3000"); "bvr_delivery_pwa"');
    b.css.set('assets/index.css', '@import url(https://fonts.googleapis.com/css)');
    b.html = '';
    b.sw = 'self.addEventListener("fetch",()=>{})';
    const p = buildProblems(b).join('\n');
    for (const want of ['runtime zod', 'localhost', 'Dexie outside', 'CDN', 'referrer', "'/api/' bypass", 'non-GET']) expect(p).toContain(want);
  });

  it('UX:L126: the 5 KYC pages must exist as static HTML with a heading and no script (Slice 3.5)', () => {
    expect(KYC_VIEWS).toEqual(['about', 'contact', 'privacy-policy', 'terms', 'refund-policy']);
    const b = good();
    b.kyc.set('about', null);
    b.kyc.set('terms', '<!doctype html><html lang="en"><body><h1>Terms</h1><script src="/a.js"></script></body></html>');
    b.kyc.set('contact', '<!doctype html><html lang="en"><body>empty</body></html>');
    const p = buildProblems(b).join('\n');
    expect(p).toContain('about/index.html missing');
    expect(p).toContain('terms/index.html has a <script>');
    expect(p).toContain('contact/index.html has no <h1>');
    expect(p).not.toContain('privacy-policy');
  });

  it('BD-131: every staff app has its start and sign-in page built with its own manifest and the current script; `/` keeps the customer one', () => {
    expect(STAFF_ENTRIES).toEqual({ admin: ['admin', 'admin/login'], delivery: ['delivery', 'delivery/login'], counter: ['counter', 'counter/pair'], kot: ['kot', 'kot/pair'] });
    const b = good();
    b.staff.set('admin', null);
    b.staff.set('delivery/login', staffPage('admin'));
    b.staff.set('counter', staffPage('counter').replace('index.js', 'index-old.js'));
    b.manifests.delete('manifest-kot.webmanifest');
    b.html = b.html.replace('/manifest.webmanifest', '/manifest-admin.webmanifest');
    const p = buildProblems(b).join('\n');
    for (const want of ['admin/index.html missing', 'delivery/login/index.html must link only /manifest-delivery.webmanifest', 'counter/index.html loads other files than index.html',
      'manifest-kot.webmanifest missing', 'index.html must link only /manifest.webmanifest']) expect(p).toContain(want);
  });

  it('flags a missing delivery chunk and a missing sw.js', () => {
    const b = good();
    b.js.delete('assets/delivery-x.js');
    b.sw = null;
    expect(buildProblems(b).join('\n')).toMatch(/no delivery-\*\.js chunk[\s\S]*sw\.js missing/);
  });
});
