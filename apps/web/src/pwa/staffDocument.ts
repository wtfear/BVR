// BD-131, build time only (scripts/prerender-kyc.mjs): the first HTML of each staff page is the SPA shell with that
// app's own manifest, so the browser offers the right app before any script runs. Caddy serves {path}/index.html
// before the fallback (C2:L569); a page missing from this list would get the customer manifest.
import { STAFF_APPS, manifestHref, type StaffApp } from './staffApps';

const PAGES: Record<StaffApp['key'], string[]> = {
  admin: ['login', 'change-pin', 'menu', 'offers', 'zones', 'staff', 'refunds', 'customers', 'reports', 'ratings', 'health'],
  delivery: ['login', 'change-pin', 'history'],
  counter: ['pair', 'settlements', 'menu', 'refunds', 'history'], // refunds: an old bookmark, sent to the board (BD-138 b)
  kot: ['pair'],
};

/** `app: null` = the old shared sign-in pages and /kds, which must not offer the customer app to staff. */
export const STAFF_PAGES: ReadonlyArray<{ path: string; app: StaffApp | null }> = [
  ...STAFF_APPS.flatMap((app) => [app.base, ...PAGES[app.key].map((p) => `${app.base}/${p}`)].map((path) => ({ path, app }))),
  ...['/staff/login', '/staff/change-pin', '/pair', '/kds'].map((path) => ({ path, app: null })),
];

function replaceOnce(html: string, tag: RegExp, name: string, next: string): string {
  const parts = html.split(tag);
  if (parts.length !== 2) throw new Error(`index.html must have exactly one ${name} tag (found ${parts.length - 1})`);
  return parts.join(next);
}

export function renderStaffDocument(shell: string, app: StaffApp | null): string {
  const out = replaceOnce(shell, /<link rel="manifest"[^>]*>/, 'manifest', app ? `<link rel="manifest" href="${manifestHref(app)}" />` : '');
  if (!app) return out;
  return replaceOnce(
    replaceOnce(out, /<link rel="apple-touch-icon"[^>]*>/, 'apple-touch-icon', `<link rel="apple-touch-icon" href="/icons/${app.key}-180.png" />`),
    /<title>[^<]*<\/title>/, 'title', `<title>${app.name}</title>`);
}
