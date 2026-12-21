// BD-156 (owner, 20 Dec 2026: "Bangaru Vakili Family Restaurant and process and fix"): every name a customer sees -
// tab title, installed-app name, footer (English and Telugu), legal page titles and the consent box - is
// Bangaru Vakili Family Restaurant. The old working name "Nagaraju Restaurant" must not reach a customer.
import { describe, expect, it } from 'vitest';
import indexHtml from '../../index.html?raw';
import manifest from '../../public/manifest.webmanifest?raw';
import i18n from '../i18n/I18nProvider.tsx?raw';
import copy from '../portals/customer/copy.ts?raw';
import checkoutCopy from '../portals/customer/checkoutCopy.ts?raw'; // the consent box moved here (BD-158 budget)
import prerender from '../legal/prerenderEntry.tsx?raw';

const FILES: [string, string][] = [['index.html', indexHtml], ['manifest', manifest], ['I18nProvider', i18n], ['copy', copy], ['checkoutCopy', checkoutCopy], ['prerenderEntry', prerender]];

describe('restaurant name (BD-156)', () => {
  it.each(FILES)('%s never shows the old name', (_name, text) => {
    expect(text).not.toMatch(/Nagaraju|నాగరాజు/i);
  });

  it('the tab title, app name, footer and consent box all say Bangaru Vakili Family Restaurant', () => {
    expect(indexHtml).toMatch(/<title>Bangaru Vakili Family Restaurant<\/title>/);
    expect((JSON.parse(manifest) as { name: string }).name).toBe('Bangaru Vakili Family Restaurant');
    expect(i18n).toContain("restaurantName: 'Bangaru Vakili Family Restaurant'");
    expect(i18n).toContain("restaurantName: 'బంగారు వాకిలి ఫ్యామిలీ రెస్టారెంట్'");
    expect(checkoutCopy).toContain('I consent to Bangaru Vakili Family Restaurant collecting');
  });
});
