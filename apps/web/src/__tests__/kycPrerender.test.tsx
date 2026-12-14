// Slice 3.5 (BD-90, UX:L126, OPS:L93): the 5 KYC pages are static zero-JS HTML built from the same LegalPages
// component the SPA shows, filled from VITE_* env at build time (P1: no merchant value in git).
import { afterEach, describe, expect, it, vi } from 'vitest';

const PAGES = [
  ['about', 'About Us'],
  ['contact', 'Contact'],
  ['privacy-policy', 'Privacy Policy'],
  ['terms', 'Terms'],
  ['refund-policy', 'Refund Policy'],
] as const;

async function load() {
  vi.resetModules();
  return import('../legal/prerenderEntry');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('KYC static pre-render (UX:L126, OPS:L93)', () => {
  it('lists exactly the five UX:L126 routes', async () => {
    const { KYC_PAGES } = await load();
    expect(KYC_PAGES.map((p) => p.view)).toEqual(PAGES.map(([v]) => v));
  });

  it.each(PAGES)('/%s is a complete zero-JS document: no script, no button, plain links, styled, en', async (view, label) => {
    const { renderKycDocument } = await load();
    const html = renderKycDocument(view, '/assets/index-abc.css');
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<button/i); // the language toggle needs JS: KYC pages are en-only
    expect(html).toContain('<link rel="stylesheet" href="/assets/index-abc.css">');
    expect(html).toContain('<meta name="referrer" content="strict-origin-when-cross-origin">');
    expect(html).toMatch(new RegExp(`<title>[^<]*${label}`));
    for (const [other] of PAGES) expect(html).toContain(`href="/${other}"`);
    expect(html).toContain('href="/"');
    expect(html).not.toContain('{{');
  });

  it('fills merchant details from VITE_* env at build time (OPS:L93 placeholders; NFR:L124 FSSAI on /about)', async () => {
    vi.stubEnv('VITE_MERCHANT_LEGAL_NAME', 'Demo Foods LLP');
    vi.stubEnv('VITE_MERCHANT_FSSAI', '12345678901234');
    vi.stubEnv('VITE_SUPPORT_EMAIL', 'support@example.test');
    vi.stubEnv('VITE_GRIEVANCE_OFFICER_NAME', 'Demo Officer');
    const { renderKycDocument } = await load();
    const about = renderKycDocument('about', '/a.css');
    expect(about).toContain('Demo Foods LLP');
    expect(about).toContain('12345678901234');
    const contact = renderKycDocument('contact', '/a.css');
    expect(contact).toContain('support@example.test');
    expect(contact).toContain('Demo Officer');
  });

  it('escapes env values: a value with markup cannot inject a script into the static page', async () => {
    vi.stubEnv('VITE_MERCHANT_ADDRESS', '<script>alert(1)</script> Nalgonda');
    const { renderKycDocument } = await load();
    const html = renderKycDocument('about', '/a.css');
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('&lt;script&gt;');
  });

  it('rejects an unsafe stylesheet href instead of writing it into the page', async () => {
    const { renderKycDocument } = await load();
    expect(() => renderKycDocument('about', '"><script>x</script>')).toThrow(/stylesheet/);
  });
});
