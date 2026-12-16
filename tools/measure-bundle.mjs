#!/usr/bin/env node
// Customer `/` bundle report and gate (Slice 3.3, BD-90 a; NFR:L28 superseded by BD-90).
//   node tools/measure-bundle.mjs [dist]           report only (pnpm measure:web)
//   node tools/measure-bundle.mjs [dist] --check   exit 1 over 105 KiB gzip / 90 KiB Brotli or on any
//                                                  build-isolation problem (pnpm check:bundle-budget)
// Measured set: entry JS + initial CSS + the customer portal chunk and its static imports (customerRootFiles).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUDGET, KYC_VIEWS, STAFF_ENTRIES, buildProblems, customerRootFiles, overBudget, sizes } from './lib/bundle-size.mjs';

const args = process.argv.slice(2);
const check = args.includes('--check');
const dist = args.find((a) => !a.startsWith('--')) ?? 'apps/web/dist';
const manifestPath = join(dist, '.vite', 'manifest.json');
if (!existsSync(manifestPath)) {
  console.error(`${manifestPath} not found: run \`pnpm build:web\` first (vite build.manifest must stay on).`);
  process.exit(1);
}

const files = customerRootFiles(JSON.parse(readFileSync(manifestPath, 'utf8')));
let t = { raw: 0, gzip: 0, brotli: 0 };
for (const f of files) {
  const s = sizes(readFileSync(join(dist, f)));
  t = { raw: t.raw + s.raw, gzip: t.gzip + s.gzip, brotli: t.brotli + s.brotli };
  console.log(`${f.padEnd(40)} raw ${String(s.raw).padStart(7)} B  gzip ${String(s.gzip).padStart(6)} B  br ${String(s.brotli).padStart(6)} B`);
}
const kb = (n) => (n / 1024).toFixed(2);
console.log(`TOTAL customer / (${files.length} files): raw ${kb(t.raw)} KiB | gzip ${kb(t.gzip)} KiB | brotli ${kb(t.brotli)} KiB`);
console.log(`Budget (BD-90 a): gzip ${kb(t.gzip)}/${kb(BUDGET.gzip)} KiB, headroom ${kb(BUDGET.gzip - t.gzip)} | brotli ${kb(t.brotli)}/${kb(BUDGET.brotli)} KiB, headroom ${kb(BUDGET.brotli - t.brotli)}`);

if (check) {
  const assets = join(dist, 'assets');
  const read = (ext) => new Map(readdirSync(assets).filter((f) => f.endsWith(ext)).map((f) => [`assets/${f}`, readFileSync(join(assets, f), 'utf8')]));
  const sw = join(dist, 'sw.js');
  const pages = (names) => new Map(names.map((v) => [v, join(dist, v, 'index.html')]).map(([v, f]) => [v, existsSync(f) ? readFileSync(f, 'utf8') : null]));
  const problems = [
    ...overBudget(t).map((p) => `over budget: ${p}`),
    ...buildProblems({
      html: readFileSync(join(dist, 'index.html'), 'utf8'),
      js: read('.js'),
      css: read('.css'),
      sw: existsSync(sw) ? readFileSync(sw, 'utf8') : null,
      kyc: pages(KYC_VIEWS),
      staff: pages(Object.values(STAFF_ENTRIES).flat()),
      manifests: new Set(readdirSync(dist).filter((f) => f.endsWith('.webmanifest'))),
    }),
  ];
  if (problems.length > 0) {
    for (const p of problems) console.error(`FAIL ${p}`);
    process.exit(1);
  }
  console.log('check:bundle-budget PASS (budget + build isolation)');
}
