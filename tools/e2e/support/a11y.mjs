/* global document, window, getComputedStyle, NodeFilter -- the page.evaluate callbacks run in Chromium */
// What Chromium itself reports about a page (Slice 4.10): names from its accessibility tree, colours and focus rings as
// computed. No extra package. Returns readable findings; an empty list is a pass.
const ROLES = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'spinbutton', 'slider', 'switch', 'tab', 'menuitem', 'dialog', 'image', 'img']);

/** Every control, dialog and image has a name a screen reader can say (WCAG 1.1.1, 4.1.2). */
export async function unnamed(page) {
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  const out = [];
  for (const n of nodes) {
    if (n.ignored || !ROLES.has(n.role?.value) || n.name?.value?.trim()) continue;
    const { node } = await cdp.send('DOM.describeNode', { backendNodeId: n.backendDOMNodeId });
    out.push(`no name: ${n.role.value} <${node.nodeName.toLowerCase()} ${(node.attributes ?? []).join(' ').slice(0, 120)}>`);
  }
  await cdp.detach();
  return out;
}

/**
 * Visible text against what is painted behind it, worst case over gradients (WCAG 1.4.3 / 1.4.6). Large text (24 px,
 * or 18.66 px bold) may be 3:1 at AA and 4.5:1 at AAA. Disabled controls are exempt.
 */
export const lowContrast = (page, min) => page.evaluate((minRatio) => {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (c) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (f, b) => [0, 1, 2].map((i) => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
  const lum = (c) => { const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const backgrounds = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      const stops = s.backgroundImage.includes('gradient') ? (s.backgroundImage.match(/(?:rgba?|oklab|oklch|color)\([^()]*\)/g) ?? []).map(rgba) : [];
      const base = rgba(s.backgroundColor);
      if (stops.length) layers.push(stops);
      if (base[3] > 0) layers.push([base]);
      if (base[3] === 1) break;
    }
    return layers.reduceRight((under, tops) => under.flatMap((u) => tops.map((t) => over(t, u))), [[255, 255, 255, 1]]);
  };
  const found = new Set();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement;
    if (!n.data.trim() || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest(':disabled, [aria-disabled="true"], option, script, style')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const s = getComputedStyle(el);
    const size = parseFloat(s.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
    const need = large ? (minRatio >= 7 ? 4.5 : 3) : minRatio;
    const worst = Math.min(...backgrounds(el).map((b) => ratio(over(rgba(s.color), b), b)));
    if (worst < need - 0.005) found.add(`contrast ${worst.toFixed(2)} < ${need}: "${n.data.trim().slice(0, 40)}" [${el.className.toString().match(/(?:text|bg)-[a-z-]+(?:\/\d+)?/g)?.join(' ') ?? ''}]`);
  }
  return [...found];
}, min);

/** Tabs through the page: every stop shows a focus mark at least 2 px thick (NFR §4). */
export async function weakFocus(page, limit = 60) {
  const out = new Set();
  await page.evaluate(() => { document.activeElement?.blur(); window.__seen = new Set(); });
  let stops = 0;
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab');
    const r = await page.evaluate(() => {
      const e = document.activeElement;
      if (!e || e === document.body || window.__seen.has(e)) return null;
      window.__seen.add(e);
      const s = getComputedStyle(e);
      const outline = s.outlineStyle === 'none' ? 0 : parseFloat(s.outlineWidth); // 'auto' = the browser's own ring
      const ring = Math.max(0, ...[...s.boxShadow.matchAll(/0px 0px 0px (\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1])));
      return Math.max(outline, ring) >= 2 ? '' : `focus ${Math.max(outline, ring)} px: <${e.tagName.toLowerCase()}> ${(e.getAttribute('aria-label') ?? e.id ?? '') || e.textContent.trim().slice(0, 30)}`;
    });
    if (r === null) break;
    stops++;
    if (r) out.add(r);
  }
  return stops === 0 ? ['nothing on the page takes keyboard focus'] : [...out];
}

/** Controls smaller than `px` on either side (Delivery NFR §4: 56 px). Hidden inputs and inline links are skipped. */
export const smallTargets = (page, px) => page.evaluate((min) => [...document.querySelectorAll('button, a[href], select, input:not([type="hidden"])')]
  .filter((e) => e.checkVisibility() && getComputedStyle(e).display !== 'inline')
  .map((e) => ({ e, r: (e.type === 'checkbox' && e.closest('label') ? e.closest('label') : e).getBoundingClientRect() }))
  .filter(({ r }) => Math.min(r.width, r.height) < min - 0.5)
  .map(({ e, r }) => `target ${Math.round(r.width)}×${Math.round(r.height)}: ${(e.getAttribute('aria-label') ?? e.textContent.trim().slice(0, 30)) || e.id}`), px);

/** A dialog takes focus, keeps Tab inside, and Esc closes it (NFR §4: Tab / Enter / Esc on modals). */
export async function dialogKeyboard(page) {
  const out = [];
  const inside = () => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
  await page.getByRole('dialog').waitFor();
  if (!(await inside())) out.push('dialog does not take focus');
  for (let i = 0; i < 25; i++) { await page.keyboard.press('Tab'); if (!(await inside())) { out.push('Tab leaves the dialog'); break; } }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  if (await page.getByRole('dialog').count()) out.push('Esc does not close the dialog');
  return out;
}

/** Whatever sticks out of the page sideways, unless it sits in a box that scrolls inside the page. */
export const outsidePage = (page) => page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => {
  const r = e.getBoundingClientRect();
  if (!r.width || !r.height || r.right <= window.innerWidth + 1) return false;
  for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
    if (getComputedStyle(p).overflowX !== 'visible' && p.getBoundingClientRect().right <= window.innerWidth + 1) return false;
  }
  return true;
}).slice(0, 5).map((e) => `sticks out: <${e.tagName.toLowerCase()}> ${(e.textContent ?? '').trim().slice(0, 40)}`));

/** Server words and rule numbers in the text a person reads. */
export const projectWords = async (page) => (await page.locator('body').innerText()).match(/\b[A-Z]{2,}_[A-Z_]+\b|#\d{2}\b|\bA-\d{1,2}\b|\bST-A?\d+|\bmenu_version\b/g) ?? [];
