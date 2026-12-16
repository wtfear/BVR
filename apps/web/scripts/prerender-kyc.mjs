#!/usr/bin/env node
// Slice 3.5 (BD-90, OPS:L93, UX:L126): write the 5 KYC pages as static zero-JS HTML into dist/<page>/index.html.
// Caddy serves {path}/index.html before the SPA fallback (C2:L569), so Cashfree/Meta KYC crawlers get full text
// with JavaScript off. Also writes the first HTML of every staff page with that app's own manifest (BD-131).
// Runs after `vite build` and `vite build --ssr src/legal/prerenderEntry.tsx --outDir dist-ssr`
// (the `build` script); merchant values come from VITE_* env at that build (P1), never from git.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const ssr = join(root, 'dist-ssr');

const manifest = JSON.parse(readFileSync(join(dist, '.vite', 'manifest.json'), 'utf8'));
const css = manifest['index.html']?.css?.[0];
if (!css) throw new Error('dist/.vite/manifest.json: index.html has no CSS (run `vite build` first)');

try {
  const { KYC_PAGES, renderKycDocument, STAFF_PAGES, renderStaffDocument } = await import(pathToFileURL(join(ssr, 'prerenderEntry.js')).href);
  for (const { view } of KYC_PAGES) {
    mkdirSync(join(dist, view), { recursive: true });
    writeFileSync(join(dist, view, 'index.html'), renderKycDocument(view, `/${css}`));
    console.log(`prerender-kyc: dist/${view}/index.html`);
  }
  const shell = readFileSync(join(dist, 'index.html'), 'utf8');
  for (const { path, app } of STAFF_PAGES) {
    mkdirSync(join(dist, path), { recursive: true });
    writeFileSync(join(dist, path, 'index.html'), renderStaffDocument(shell, app));
  }
  console.log(`prerender-kyc: ${STAFF_PAGES.length} staff pages with their own manifest`);
} finally {
  rmSync(ssr, { recursive: true, force: true }); // the SSR bundle is a build tool, never deployed
}
