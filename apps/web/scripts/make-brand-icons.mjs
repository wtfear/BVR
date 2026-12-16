#!/usr/bin/env node
// Makes the website's logo and icons from docs/brand/logo-from-menu.png (BD-132 h). Run by hand when the logo changes:
//   node apps/web/scripts/make-brand-icons.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const logo = `data:image/png;base64,${readFileSync(new URL('../../../docs/brand/logo-from-menu.png', import.meta.url)).toString('base64')}`;
const out = (f) => fileURLToPath(new URL(`../public/${f}`, import.meta.url));

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  /** One picture: `tile` draws the dark rounded square behind it, `full` lets the phone cut the shape, `letter` keeps only the B with the hat. */
  const draw = (job) => page.evaluate(async ({ logo, w, h, type, tile, full, letter }) => {
    const img = new Image();
    img.src = logo;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    if (tile) {
      g.fillStyle = '#302314';
      g.beginPath(); g.roundRect(0, 0, w, h, full ? 0 : w * 0.19); g.fill();
    }
    const sw = letter ? img.width * 0.362 : img.width;
    const k = Math.min(w / sw, h / img.height) * (tile ? 0.74 : 1);
    g.drawImage(img, 0, 0, sw, img.height, (w - sw * k) / 2, (h - img.height * k) / 2, sw * k, img.height * k);
    return c.toDataURL(type, 0.9).split(',')[1];
  }, { logo, type: 'image/png', ...job });

  writeFileSync(out('logo.webp'), Buffer.from(await draw({ w: 161, h: 96, type: 'image/webp' }), 'base64'));
  for (const [file, size, full] of [['icons/icon-192.png', 192, false], ['icons/icon-512.png', 512, false], ['icons/apple-touch-icon.png', 180, true]]) {
    writeFileSync(out(file), Buffer.from(await draw({ w: size, h: size, tile: true, full }), 'base64'));
  }
  const small = await draw({ w: 52, h: 52, letter: true });
  writeFileSync(out('favicon.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#302314"/><image x="6" y="6" width="52" height="52" href="data:image/png;base64,${small}"/></svg>\n`);
} finally {
  await browser.close();
}
