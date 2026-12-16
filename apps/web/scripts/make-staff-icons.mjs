#!/usr/bin/env node
// Draws the four staff app icons into public/icons (BD-131). Run by hand when a drawing changes:
//   node apps/web/scripts/make-staff-icons.mjs
// <key>-192/-512 = rounded tile, <key>-maskable = full bleed (the phone cuts the shape), <key>-180 = iPhone.
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const out = (f) => fileURLToPath(new URL(`../public/icons/${f}.png`, import.meta.url));
const GOLD = '#F4D484';
// Drawn in a 240-wide box centred on 0,0: inside the maskable safe circle.
const APPS = {
  admin: { bg: '#302314', art: '<path d="M0-110 92-74V-4C92 56 50 96 0 116-50 96-92 56-92-4V-74Z" fill="none" stroke-width="18"/><path d="M-40 2-10 32 44-30" fill="none" stroke-width="20"/>' },
  delivery: { bg: '#1F5B34', art: '<circle cx="-74" cy="66" r="32" fill="none" stroke-width="16"/><circle cx="78" cy="66" r="32" fill="none" stroke-width="16"/><path d="M-42 66H44C44 20 62 4 78 4L52-74H22M-106 22H-18L4 66" fill="none" stroke-width="16"/><rect x="-108" y="-62" width="82" height="66" rx="8" stroke="none"/>' },
  counter: { bg: '#7A3B12', art: '<path d="M-74-108H74V108L44 86 15 108-15 86-44 108-74 86Z" fill="none" stroke-width="16"/><path d="M-38-58H38M-38-16H38M-38 26H8" fill="none" stroke-width="16"/>' },
  kot: { bg: '#8A1F1F', art: '<path d="M-62 34C-112 28-118-44-66-56-58-112 58-112 66-56 118-44 112 28 62 34V62H-62Z" fill="none" stroke-width="16"/><path d="M-62 100H62" stroke-width="20"/><path d="M-22 34V2M22 34V2" stroke-width="12"/>' },
};
const svg = ({ bg, art }, size, bleed) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
${bleed ? `<rect width="512" height="512" fill="${bg}"/>` : `<rect x="16" y="16" width="480" height="480" rx="96" fill="${bg}"/><rect x="38" y="38" width="436" height="436" rx="76" fill="none" stroke="#C49C57" stroke-width="10"/>`}
<g transform="translate(256 256) scale(${bleed ? 1.2 : 1.35})" fill="${GOLD}" stroke="${GOLD}" stroke-linecap="round" stroke-linejoin="round">${art}</g></svg>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const [key, app] of Object.entries(APPS)) {
    for (const [name, size, bleed] of [['192', 192, false], ['512', 512, false], ['maskable', 512, true], ['180', 180, true]]) {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg(app, size, bleed)}`);
      await page.screenshot({ path: out(`${key}-${name}`), omitBackground: true });
    }
  }
} finally {
  await browser.close();
}
