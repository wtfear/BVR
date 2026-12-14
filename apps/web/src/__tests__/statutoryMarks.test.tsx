import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import type { DietType } from '../api/types';
import { FssaiIcon } from '../components/ui/FssaiIcon';
import { I18nProvider } from '../i18n/I18nProvider';
import { CustomerCartProvider } from '../portals/customer/CustomerCartContext';
import { CustomerMenuPage } from '../portals/customer/CustomerMenuPage';

// Slice 3.6a audit fixes (P1). The FSSAI marks are statutory: their colours come from the frozen UX spec
// (UX:L64-65, L91-93; BD-R37), never from the visual theme (CLAUDE.md §1.5).
const SPEC: Record<DietType, string> = { VEG: '#15803D', NON_VEG: '#92400E', EGG: '#B45309' };

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const contrastOnWhite = (hex: string) => (1.05 / (luminance(hex) + 0.05));

describe('FSSAI veg / non-veg / egg marks (UX:L64-65, L91-93, BD-R37, NFR:L74)', () => {
  it.each(Object.entries(SPEC) as Array<[DietType, string]>)(
    '%s uses the statutory colour %s for border and symbol, AA (>= 4.5:1) on white',
    (diet, colour) => {
      const { container } = render(<FssaiIcon dietType={diet} />);
      const svg = container.querySelector('svg')!;
      expect(svg.getAttribute('role')).toBe('img');
      expect(svg.querySelector('rect')!.getAttribute('stroke')?.toUpperCase()).toBe(colour);
      const symbol = svg.querySelector(diet === 'NON_VEG' ? 'polygon' : 'circle')!;
      expect(symbol.getAttribute('fill')?.toUpperCase()).toBe(colour);
      expect(contrastOnWhite(colour)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('the urgent-UI red #BF3E0A is never a diet mark (BD-R37)', () => {
    for (const diet of Object.keys(SPEC) as DietType[]) {
      const { container, unmount } = render(<FssaiIcon dietType={diet} />);
      expect(container.innerHTML.toUpperCase()).not.toContain('#BF3E0A');
      unmount();
    }
  });
});

describe('customer footer carries the FSSAI licence number (NFR:L124)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function renderMenu() {
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/menu') return Promise.resolve({ menu_version: 1, eta_base_min: 30, categories: [] });
      if (path === '/zones') return Promise.resolve({ zones: [] });
      if (path === '/customer/me') return Promise.reject(new ApiClientError(401, 'UNAUTHENTICATED', 'No session'));
      throw new Error(`Unexpected GET ${path}`);
    });
    return render(
      <I18nProvider>
        <CustomerCartProvider>
          <CustomerMenuPage />
        </CustomerCartProvider>
      </I18nProvider>,
    );
  }

  it('shows the 14-digit number from the build env, next to the legal links', async () => {
    vi.stubEnv('VITE_MERCHANT_FSSAI', '12345678901234');
    renderMenu();
    const footer = (await screen.findByRole('navigation', { name: 'Legal policies' })).closest('footer')!;
    expect(within(footer).getByText(/FSSAI Lic\. No\./)).toHaveTextContent('FSSAI Lic. No. 12345678901234');
  });

  it('with no env still labels the licence line, with the same safe fallback as /about (BD-90 e)', async () => {
    vi.stubEnv('VITE_MERCHANT_FSSAI', '');
    renderMenu();
    const footer = (await screen.findByRole('navigation', { name: 'Legal policies' })).closest('footer')!;
    expect(within(footer).getByText(/FSSAI Lic\. No\./)).toHaveTextContent(
      'FSSAI Lic. No. Configured in merchant environment',
    );
  });
});
