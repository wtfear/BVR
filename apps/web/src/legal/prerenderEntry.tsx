// Slice 3.5 (BD-90): SSR entry for the static KYC pages (UX:L126, OPS:L93). Built with `vite build --ssr`, so the
// VITE_* merchant values are read from env at build time exactly as in the SPA (P1: nothing merchant-specific in git).
// Run by scripts/prerender-kyc.mjs; never part of the browser bundle.
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../i18n/I18nProvider';
export { STAFF_PAGES, renderStaffDocument } from '../pwa/staffDocument';
import { LEGAL_NAV, LegalPages, type LegalPageView } from '../portals/customer/LegalPages';

export const KYC_PAGES: ReadonlyArray<{ view: LegalPageView; title: string }> = LEGAL_NAV.map((n) => ({
  view: n.view,
  title: n.label,
}));

/** Only a built asset path may become the stylesheet link (it is written into the page unescaped). */
const SAFE_CSS_HREF = /^\/[\w./-]+\.css$/;

export function renderKycDocument(view: LegalPageView, cssHref: string): string {
  if (!SAFE_CSS_HREF.test(cssHref)) throw new Error(`unsafe stylesheet href: ${cssHref}`);
  const page = KYC_PAGES.find((p) => p.view === view);
  if (!page) throw new Error(`unknown KYC page: ${view}`);
  // React escapes every env value it renders, so a merchant value cannot add markup.
  const body = renderToStaticMarkup(
    <I18nProvider>
      <LegalPages view={view} prerendered />
    </I18nProvider>,
  );
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="strict-origin-when-cross-origin">',
    `<title>${page.title} · Bangaru Vakili Family Restaurant</title>`,
    '<link rel="icon" href="/favicon.svg" type="image/svg+xml">',
    `<link rel="stylesheet" href="${cssHref}">`,
    '</head>',
    `<body>${body}</body>`,
    '</html>',
    '',
  ].join('\n');
}
