// BD-162 (owner 2026-12-22: "on order page direct button for review best option"): a delivered order's page (opened from
// the WhatsApp "View Order" button, BD-151) shows "Review us on Google". The link is the build-time VITE_GOOGLE_REVIEW_URL;
// only an https Google link is used, anything else hides the button. Every delivered order sees it (no review gating).
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../api/client';
import { I18nProvider } from '../i18n/I18nProvider';
import { googleReviewUrlFrom } from '../portals/customer/googleReview';
import { OrderTrackerPage } from '../portals/customer/OrderTrackerPage';

const OID = '33333333-3333-4333-8333-333333333333';
const REVIEW = 'https://g.page/r/CbvrTest123/review';

const status = (public_stage: string, extra: Record<string, unknown> = {}) => ({
  order_id: OID, display_code: 'NLG-261222-007', public_stage, kitchen_mode_snapshot: 'PRINTER_KOT', estimated_delivery_min: null,
  rider_first_name: 'Suresh', payment_mode: 'PREPAID', total_paise: 29000, items_count: 1, refund_status: null, can_rate: public_stage === 'DELIVERED', rated_score: null, ...extra,
});
const serve = (s: ReturnType<typeof status>) => vi.spyOn(apiClient, 'get').mockImplementation((path) => {
  if (path.includes('/public-status')) return Promise.resolve(s);
  if (path === '/menu/popular') return Promise.resolve({ item_ids: [] });
  if (path === '/menu') return Promise.resolve({ menu_version: 1, eta_base_min: 35, categories: [] });
  return Promise.reject(new Error(`Unexpected GET ${path}`));
});
const show = () => render(<I18nProvider><OrderTrackerPage orderId={OID} /></I18nProvider>);

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Google review link (BD-162)', () => {
  it('uses only an https Google review link', () => {
    for (const ok of [REVIEW, 'https://search.google.com/local/writereview?placeid=ChIJabc123', 'https://maps.app.goo.gl/AbC123xyz', ' https://g.page/r/X1/review ']) {
      expect(googleReviewUrlFrom(ok), ok).toBe(ok.trim());
    }
    for (const bad of [undefined, '', '   ', 'http://g.page/r/X1/review', 'https://g.page.evil.example/r/X1/review', 'https://evil.example/?u=https://g.page/r/X',
      'javascript:alert(1)', 'https://search.google.com/search?q=x', 'https://www.google.com/', 'not a link']) {
      expect(googleReviewUrlFrom(bad), String(bad)).toBeNull();
    }
  });

  it('a delivered order shows "Review us on Google", opening Google in a new tab, next to our own star rating', async () => {
    vi.stubEnv('VITE_GOOGLE_REVIEW_URL', REVIEW);
    serve(status('DELIVERED'));
    show();
    const link = await screen.findByRole('link', { name: /Review us on Google/ });
    expect(link).toHaveAttribute('href', REVIEW);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(screen.getByRole('region', { name: 'Rate your delivery' })).toBeInTheDocument();
  });

  it('also after the customer already rated us here (the button is for everyone, not only happy ratings)', async () => {
    vi.stubEnv('VITE_GOOGLE_REVIEW_URL', REVIEW);
    serve(status('DELIVERED', { can_rate: false, rated_score: 2 }));
    show();
    expect(await screen.findByRole('link', { name: /Review us on Google/ })).toHaveAttribute('href', REVIEW);
  });

  it('no button before delivery, on a cancelled order, or when no link is set', async () => {
    vi.stubEnv('VITE_GOOGLE_REVIEW_URL', REVIEW);
    for (const stage of ['ORDER_RECEIVED', 'CANCELLED']) {
      serve(status(stage));
      const r = show();
      expect(await screen.findByText('NLG-261222-007')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /Review us on Google/ })).toBeNull();
      r.unmount();
      vi.restoreAllMocks();
    }
    vi.stubEnv('VITE_GOOGLE_REVIEW_URL', '');
    serve(status('DELIVERED'));
    show();
    expect(await screen.findByRole('region', { name: 'Rate your delivery' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Review us on Google/ })).toBeNull();
  });
});
