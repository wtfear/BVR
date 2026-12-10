#!/usr/bin/env node
// Slice 0.10 - report the customer initial JS+CSS size against the 65 KB gz budget (NFR:L28).
// Usage: node tools/measure-bundle.mjs apps/web/dist   (informational; the hard gate is Slice 3.3)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUDGET_GZ_BYTES, parseInitialAssets, sizes } from './lib/bundle-size.mjs';

const dist = process.argv[2] ?? 'apps/web/dist';
const assets = parseInitialAssets(readFileSync(join(dist, 'index.html'), 'utf8'));
let total = { raw: 0, gzip: 0, brotli: 0 };
for (const a of assets) {
  const s = sizes(readFileSync(join(dist, a.replace(/^\//, '').split('?')[0])));
  total = { raw: total.raw + s.raw, gzip: total.gzip + s.gzip, brotli: total.brotli + s.brotli };
  console.log(`${a.padEnd(40)} raw ${String(s.raw).padStart(7)} B  gzip ${String(s.gzip).padStart(6)} B  br ${String(s.brotli).padStart(6)} B`);
}
const kb = (n) => (n / 1024).toFixed(2);
const pct = ((total.gzip / BUDGET_GZ_BYTES) * 100).toFixed(1);
console.log(`TOTAL initial (${assets.length} files): raw ${kb(total.raw)} KiB | gzip ${kb(total.gzip)} KiB | brotli ${kb(total.brotli)} KiB`);
console.log(`Budget 65 KiB gz: used ${pct}% | headroom ${kb(BUDGET_GZ_BYTES - total.gzip)} KiB`);
