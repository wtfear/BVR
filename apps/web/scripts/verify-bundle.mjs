import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DIST_DIR = path.resolve(process.cwd(), 'dist');
const INDEX_HTML_PATH = path.join(DIST_DIR, 'index.html');
const ASSETS_DIR = path.join(DIST_DIR, 'assets');

const MAX_CUSTOMER_GZIP_BYTES = 115 * 1024;
const MAX_CUSTOMER_BROTLI_BYTES = 95 * 1024;

function fail(message) {
  console.error(`\n[verify:bundle] FAIL: ${message}`);
  process.exitCode = 1;
}

if (!fs.existsSync(INDEX_HTML_PATH) || !fs.existsSync(ASSETS_DIR)) {
  console.error('[verify:bundle] FAIL: dist/ build output not found. Run `npm run build` first.');
  process.exit(1);
}

const indexHtml = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
const assetFiles = fs.readdirSync(ASSETS_DIR);

// 1. Disallow external Google Fonts or Tailwind Play CDN URLs in dist/index.html & CSS,
//    and require strict referrer policy on dist/index.html
const EXTERNAL_CDN_RE = /fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.tailwindcss\.com/i;
if (EXTERNAL_CDN_RE.test(indexHtml)) {
  fail('External Google Fonts or Tailwind Play CDN URL found in dist/index.html');
}
if (!/<meta\s+name="referrer"\s+content="strict-origin-when-cross-origin"/i.test(indexHtml)) {
  fail('<meta name="referrer" content="strict-origin-when-cross-origin" missing from dist/index.html');
}

for (const file of assetFiles.filter((f) => f.endsWith('.css'))) {
  const cssContent = fs.readFileSync(path.join(ASSETS_DIR, file), 'utf8');
  if (EXTERNAL_CDN_RE.test(cssContent)) {
    fail(`External Google Fonts or Tailwind Play CDN URL found in CSS asset ${file}`);
  }
}

// 2. Identify root JS + CSS from dist/index.html
const htmlJsMatches = [...indexHtml.matchAll(/src="\/assets\/([^"]+\.js)"/g)].map((m) => m[1]);
const htmlCssMatches = [...indexHtml.matchAll(/href="\/assets\/([^"]+\.css)"/g)].map((m) => m[1]);
const htmlModulePreloads = [
  ...indexHtml.matchAll(/rel="modulepreload"[^>]+href="\/assets\/([^"]+\.js)"/g),
].map((m) => m[1]);

if (htmlJsMatches.length === 0) {
  fail('Could not locate root JS entry in dist/index.html');
}

const rootEntryJs = htmlJsMatches[0];
const rootEntrySrc = fs.readFileSync(path.join(ASSETS_DIR, rootEntryJs), 'utf8');

// Locate Customer `/` lazy entry chunk (first Vite preload mapDeps entry or customer menu chunk)
function findCustomerEntryChunk() {
  const mapDepsMatch = rootEntrySrc.match(/m\.f=\[([^\]]+)\]/);
  if (mapDepsMatch) {
    const firstDepMatch = mapDepsMatch[1].match(/"assets\/([^"]+\.js)"/);
    if (firstDepMatch && assetFiles.includes(firstDepMatch[1])) {
      return firstDepMatch[1];
    }
  }
  return assetFiles.find((f) => {
    if (!f.endsWith('.js') || f === rootEntryJs) return false;
    const body = fs.readFileSync(path.join(ASSETS_DIR, f), 'utf8');
    return body.includes('/store/availability') && body.includes('"/menu"') && !body.includes('DPDP');
  });
}

const customerEntryJs = findCustomerEntryChunk();
if (!customerEntryJs) {
  fail('Could not resolve Customer `/` portal entry chunk in dist/assets/');
}

// Recursively collect static ES import closure for a JS chunk
function collectStaticJsClosure(startFiles) {
  const visited = new Set();
  const queue = [...startFiles.filter(Boolean)];
  const staticImportRe = /\bfrom\s*["']\.\/([^"']+\.js)["']|\bimport\s*["']\.\/([^"']+\.js)["']/g;

  while (queue.length > 0) {
    const file = queue.shift();
    if (!file || visited.has(file)) continue;
    visited.add(file);
    const fullPath = path.join(ASSETS_DIR, file);
    if (!fs.existsSync(fullPath)) continue;
    const content = fs.readFileSync(fullPath, 'utf8');
    for (const match of content.matchAll(staticImportRe)) {
      const dep = match[1] || match[2];
      if (dep && !visited.has(dep)) {
        queue.push(dep);
      }
    }
  }
  return [...visited];
}

const customerInitialAssets = [
  ...collectStaticJsClosure([rootEntryJs, ...htmlModulePreloads, customerEntryJs]),
  ...htmlCssMatches,
];

let totalRawBytes = 0;
let totalGzipBytes = 0;
let totalBrotliBytes = 0;

console.log('[verify:bundle] Customer `/` initial assets:');
for (const assetName of customerInitialAssets) {
  const buf = fs.readFileSync(path.join(ASSETS_DIR, assetName));
  const gz = zlib.gzipSync(buf, { level: 9 }).length;
  const br = zlib.brotliCompressSync(buf).length;
  totalRawBytes += buf.length;
  totalGzipBytes += gz;
  totalBrotliBytes += br;
  console.log(
    `  - ${assetName.padEnd(32)} raw ${(buf.length / 1024).toFixed(2)} KiB | gzip ${(gz / 1024).toFixed(2)} KiB | br ${(br / 1024).toFixed(2)} KiB`,
  );
}

console.log(
  `[verify:bundle] Customer \`/\` total: raw ${(totalRawBytes / 1024).toFixed(2)} KiB | gzip ${(totalGzipBytes / 1024).toFixed(2)} KiB (limit 115.00) | br ${(totalBrotliBytes / 1024).toFixed(2)} KiB (limit 95.00)`,
);

if (totalGzipBytes > MAX_CUSTOMER_GZIP_BYTES) {
  fail(
    `Customer \`/\` gzip size ${(totalGzipBytes / 1024).toFixed(2)} KiB exceeds 115 KiB budget`,
  );
}
if (totalBrotliBytes > MAX_CUSTOMER_BROTLI_BYTES) {
  fail(
    `Customer \`/\` Brotli size ${(totalBrotliBytes / 1024).toFixed(2)} KiB exceeds 95 KiB budget`,
  );
}

// 3. Chunk Isolation Assertions:
//    - ZodError absent from ALL chunks
//    - Dexie & QR encoder confined strictly to the lazy delivery-* chunk
const deliveryChunks = assetFiles.filter((f) => /^delivery-.*\.js$/i.test(f));
if (deliveryChunks.length === 0) {
  fail('Expected lazy delivery-*.js chunk in dist/assets/ was not produced');
}

let sawDeliveryDexie = false;
let sawDeliveryQr = false;

for (const jsFile of assetFiles.filter((f) => f.endsWith('.js'))) {
  const body = fs.readFileSync(path.join(ASSETS_DIR, jsFile), 'utf8');
  const isDeliveryChunk = deliveryChunks.includes(jsFile);

  if (/\bZodError\b/.test(body)) {
    fail(`Runtime Zod (ZodError) leaked into built chunk: ${jsFile}`);
  }

  if (/http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i.test(body)) {
    fail(`Hardcoded localhost/127.0.0.1 URL found inside built JS chunk: ${jsFile}`);
  }

  const hasDexie = /\bDexie\b|bvr_delivery_pwa|offlineHandovers/.test(body);
  const hasQr = /Doorstep UPI QR Code|crispEdges|\b21522\b/.test(body);

  if (isDeliveryChunk) {
    if (hasDexie) sawDeliveryDexie = true;
    if (hasQr) sawDeliveryQr = true;
  } else {
    if (hasDexie) {
      fail(`Dexie offline DB leaked outside delivery chunk into: ${jsFile}`);
    }
    if (hasQr) {
      fail(`QR SVG encoder leaked outside delivery chunk into: ${jsFile}`);
    }
  }
}

if (!sawDeliveryDexie) {
  fail('Sanity check failed: Dexie signature missing from delivery chunk');
}
if (!sawDeliveryQr) {
  fail('Sanity check failed: QR encoder signature missing from delivery chunk');
}

// 4. PWA Service Worker & Brand Icons Integrity
const requiredPwaFiles = [
  'sw.js',
  'manifest.webmanifest',
  'favicon.svg',
  path.join('icons', 'icon-192.png'),
  path.join('icons', 'icon-512.png'),
  path.join('icons', 'apple-touch-icon.png'),
];

for (const relFile of requiredPwaFiles) {
  const absFile = path.join(DIST_DIR, relFile);
  if (!fs.existsSync(absFile)) {
    fail(`Missing required PWA output file in dist/: ${relFile}`);
    continue;
  }
  const stat = fs.statSync(absFile);
  if (stat.size <= 0) {
    fail(`PWA output file in dist/ is empty: ${relFile}`);
  }
}

const distSwPath = path.join(DIST_DIR, 'sw.js');
if (fs.existsSync(distSwPath)) {
  const swBody = fs.readFileSync(distSwPath, 'utf8');
  if (!swBody.includes("startsWith('/api/')")) {
    fail("dist/sw.js is missing the '/api/' bypass guard");
  }
  if (!swBody.includes("method !== 'GET'")) {
    fail("dist/sw.js is missing the non-GET bypass guard");
  }
}

if (!process.exitCode) {
  console.log('[verify:bundle] PASS: Customer `/` bundle within budget, PWA assets present, and isolation checks clean.');
}
