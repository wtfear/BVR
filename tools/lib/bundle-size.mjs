// Customer bundle measurement (Slice 0.10 / N-28; gate since Slice 3.3, BD-90 a).
// BD-19 closed by BD-90 (a): customer `/` = entry JS + initial CSS + the `/` menu chunk (the customer portal
// chunk the router loads at once, with its static imports) <= 105 KiB gzip and <= 90 KiB Brotli. The limits may
// only go down (ratchet); tools/test/bundle-size.test.mjs fails if either is raised.
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';

export const BUDGET = Object.freeze({ gzip: 105 * 1024, brotli: 90 * 1024 });
/** UX:L126 KYC pages, pre-rendered to dist/<view>/index.html by apps/web/scripts/prerender-kyc.mjs (Slice 3.5). */
export const KYC_VIEWS = Object.freeze(['about', 'contact', 'privacy-policy', 'terms', 'refund-policy']);
/** BD-131: each staff app's start and sign-in page, pre-built with that app's own manifest by the same script. */
export const STAFF_ENTRIES = Object.freeze({ admin: ['admin', 'admin/login'], delivery: ['delivery', 'delivery/login'], counter: ['counter', 'counter/pair'], kot: ['kot', 'kot/pair'] });
/** The `/` route's lazy portal, as Vite names it in dist/.vite/manifest.json. */
export const CUSTOMER_PORTAL_KEY = 'src/portals/customer/index.tsx';

export function parseInitialAssets(html) {
  const out = new Set();
  for (const m of html.matchAll(/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']/g)) out.add(m[1]);
  for (const m of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*\btype=["']module["']/g)) out.add(m[1]);
  for (const m of html.matchAll(/<link\b[^>]*\brel=["'](?:modulepreload|stylesheet)["'][^>]*\bhref=["']([^"']+)["']/g)) out.add(m[1]);
  for (const m of html.matchAll(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["'](?:modulepreload|stylesheet)["']/g)) out.add(m[1]);
  return [...out].filter((p) => /\.(m?js|css)(\?.*)?$/.test(p));
}

export function sizes(buf) {
  return {
    raw: buf.length,
    gzip: gzipSync(buf, { level: 9 }).length,
    brotli: brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
  };
}

/**
 * The files a first visit to `/` downloads before the menu renders: the HTML entry and the customer portal
 * chunk, each with its static `imports` (recursively) and their CSS. Dynamic imports (checkout, tracker,
 * other portals) are excluded. Throws when either root is missing, so a renamed portal cannot pass silently.
 */
export function customerRootFiles(manifest) {
  const roots = ['index.html', CUSTOMER_PORTAL_KEY];
  for (const r of roots) if (!manifest[r]) throw new Error(`manifest has no "${r}" (was the customer portal moved?)`);
  const files = new Set();
  const seen = new Set();
  const walk = (key) => {
    if (seen.has(key)) return;
    seen.add(key);
    const chunk = manifest[key];
    if (!chunk) throw new Error(`manifest has no "${key}"`);
    files.add(chunk.file);
    for (const css of chunk.css ?? []) files.add(css);
    for (const dep of chunk.imports ?? []) walk(dep);
  };
  roots.forEach(walk);
  return [...files];
}

/** Totals of `sizes` over several buffers. */
export function total(buffers) {
  return buffers.map(sizes).reduce((a, s) => ({ raw: a.raw + s.raw, gzip: a.gzip + s.gzip, brotli: a.brotli + s.brotli }), { raw: 0, gzip: 0, brotli: 0 });
}

export function overBudget(t, budget = BUDGET) {
  const out = [];
  if (t.gzip > budget.gzip) out.push(`gzip ${(t.gzip / 1024).toFixed(2)} KiB > ${(budget.gzip / 1024).toFixed(2)} KiB`);
  if (t.brotli > budget.brotli) out.push(`brotli ${(t.brotli / 1024).toFixed(2)} KiB > ${(budget.brotli / 1024).toFixed(2)} KiB`);
  return out;
}

/**
 * Build-output rules the frontend kept (BD-90 b): no runtime zod anywhere; Dexie and the QR encoder only in the
 * delivery chunk (and present there); no hard-coded dev hosts; no font/CSS CDNs; the referrer meta that keeps
 * `?t=` status tokens out of Referer headers; the service worker's `/api` and non-GET bypasses; and the 5 KYC
 * pages as static zero-JS HTML (UX:L126); each staff page with only its own app's manifest (BD-131).
 * @param {{ html: string, js: Map<string,string>, css: Map<string,string>, sw: string | null, kyc: Map<string,string|null>, staff: Map<string,string|null>, manifests: Set<string> }} out
 */
export function buildProblems({ html, js, css, sw, kyc, staff, manifests }) {
  const p = [];
  const linksOnly = (name, body, file) => {
    const found = [...body.matchAll(/<link rel="manifest" href="([^"]+)"/g)].map((m) => m[1]);
    if (found.length !== 1 || found[0] !== `/${file}`) p.push(`${name} must link only /${file} (found ${found.join(', ') || 'none'})`);
    if (!manifests.has(file)) p.push(`${file} missing from the build`);
  };
  linksOnly('index.html', html, 'manifest.webmanifest');
  for (const [app, pages] of Object.entries(STAFF_ENTRIES)) {
    for (const path of pages) {
      const page = staff.get(path) ?? null;
      if (page === null) { p.push(`${path}/index.html missing (staff app page, BD-131)`); continue; }
      linksOnly(`${path}/index.html`, page, `manifest-${app}.webmanifest`);
      if (parseInitialAssets(page).join() !== parseInitialAssets(html).join()) p.push(`${path}/index.html loads other files than index.html`);
    }
  }
  for (const view of KYC_VIEWS) {
    const page = kyc.get(view) ?? null;
    if (page === null) p.push(`${view}/index.html missing (KYC pre-render, UX:L126)`);
    else {
      if (/<script/i.test(page)) p.push(`${view}/index.html has a <script> (must be zero-JS)`);
      if (!/<h1[\s>]/i.test(page)) p.push(`${view}/index.html has no <h1>`);
    }
  }
  const CDN = /fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.tailwindcss\.com/i;
  if (CDN.test(html)) p.push('index.html links a font/CSS CDN');
  for (const [name, body] of css) if (CDN.test(body)) p.push(`${name} links a font/CSS CDN`);
  if (!/<meta\s+name="referrer"\s+content="strict-origin-when-cross-origin"/i.test(html)) p.push('index.html lacks <meta name="referrer" content="strict-origin-when-cross-origin">');
  const delivery = [...js.keys()].filter((f) => /(^|\/)delivery-[^/]*\.js$/.test(f));
  if (delivery.length === 0) p.push('no delivery-*.js chunk was built');
  let dexieInDelivery = false;
  let qrInDelivery = false;
  for (const [name, body] of js) {
    if (/\bZodError\b/.test(body)) p.push(`${name} contains runtime zod (BD-33)`);
    if (/https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i.test(body)) p.push(`${name} hard-codes a localhost URL`);
    const dexie = /bvr_delivery_pwa|offlineHandovers/.test(body);
    const qr = /Doorstep UPI QR Code/.test(body);
    if (delivery.includes(name)) {
      dexieInDelivery ||= dexie;
      qrInDelivery ||= qr;
    } else {
      if (dexie) p.push(`${name}: Dexie outside the delivery chunk`);
      if (qr) p.push(`${name}: QR encoder outside the delivery chunk`);
    }
  }
  if (delivery.length > 0 && !dexieInDelivery) p.push('Dexie not found in the delivery chunk (check the detector)');
  if (delivery.length > 0 && !qrInDelivery) p.push('QR encoder not found in the delivery chunk (check the detector)');
  if (sw === null) p.push('sw.js missing from the build');
  else {
    if (!sw.includes("startsWith('/api/')")) p.push("sw.js lacks the '/api/' bypass");
    if (!sw.includes("method !== 'GET'")) p.push('sw.js lacks the non-GET bypass');
  }
  return p;
}
