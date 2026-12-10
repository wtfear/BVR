// Initial-bundle measurement helpers (Slice 0.10 / N-28). The budget (NFR:L28) counts the JS + CSS
// a first visit must download before render: entry <script type=module>, <link rel=modulepreload>
// and <link rel=stylesheet> referenced by index.html. Lazy chunks are excluded.
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';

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

export const BUDGET_GZ_BYTES = 65 * 1024; // NFR:L28 "<= 65 KB gzipped" (KiB interpretation; see BD-19)
