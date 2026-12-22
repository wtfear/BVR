// BD-161 (owner 2026-12-22: "create separate section in admin left bar with offer and festival"): Admin → Offers is its own
// page at /admin/offers with three tabs (Dish price cuts, Codes, Festival look); the Menu page no longer carries them.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { apiClient } from '../api/client';
import type { AdminMenuResponse } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import { AdminMenuPage } from '../portals/admin/AdminMenuPage';
import { AdminOffersPage } from '../portals/admin/AdminOffersPage';
import { AdminShell } from '../portals/admin/AdminShell';
import { STAFF_PAGES } from '../pwa/staffDocument';

vi.mock('../portals/admin/AdminContext', () => ({
  useAdmin: () => ({
    staff: { id: 's1', name: 'Owner', role: 'ADMIN' }, logout: vi.fn(), sseState: 'open', reconnectSse: vi.fn(),
    storeAvailability: null, waBillingBlocked: false, printersHealth: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'ONLINE' },
  }),
}));
vi.mock('../components/staff/NotificationBell', () => ({ NotificationBell: () => null }));

const NOW = Date.parse('2026-12-22T10:00:00+05:30');
const MENU: AdminMenuResponse = { menu_version: 1, categories: [{
  id: '0190f5c0-0000-7000-8000-0000000000c1', slug: null, name: 'Biryani', name_te: null, sort_order: 0, is_available: true, archived_at: null,
  items: [{ id: '0190f5c0-0000-7000-8000-0000000000a1', category_id: '0190f5c0-0000-7000-8000-0000000000c1', sku: null, name: 'Chicken Dum Biryani', name_te: null,
    description: null, description_te: null, diet_type: 'NON_VEG', prep_time_min: 20, packaging_fee_paise: 0, allergens: [], image_url: null, sort_order: 0,
    is_available: true, archived_at: null, price_paise: 32000,
    variants: [{ id: '0190f5c0-0000-7000-8000-0000000000b1', sku_suffix: null, label: 'Full', label_te: null, price_paise: 32000, is_default: true, sort_order: 0, is_available: true, archived_at: null }] }],
}] };

const serve = (menu: () => Promise<unknown>) => vi.spyOn(apiClient, 'get').mockImplementation((path) => {
  if (path === '/admin/menu') return menu();
  if (path === '/admin/dish-offers') return Promise.resolve({ offers: [] });
  if (path === '/admin/coupons') return Promise.resolve({ coupons: [] });
  if (path === '/admin/settings') return Promise.resolve({ settings: { festivals: { festivals: [] } } });
  return Promise.reject(new Error(`not in this test: ${path}`));
});

afterEach(() => vi.restoreAllMocks());

describe('Admin → Offers page (BD-161)', () => {
  it('the left bar has Offers between Menu and Delivery area, linking to /admin/offers and marked as the open page', () => {
    const { hook } = memoryLocation({ path: '/admin/offers' });
    render(<I18nProvider><Router hook={hook}><AdminShell activeView="offers"><p>page</p></AdminShell></Router></I18nProvider>);
    const nav = screen.getAllByRole('navigation', { name: 'Admin menu' })[0]!;
    const links = within(nav).getAllByRole('link').map((a) => a.textContent);
    expect(links.slice(0, 3)).toEqual(['Shop & hours', 'Menu', 'Offers']);
    const offers = within(nav).getByRole('link', { name: 'Offers' });
    expect(offers).toHaveAttribute('href', '/admin/offers');
    expect(offers).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Menu' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('heading', { level: 1, name: 'Offers' })).toBeInTheDocument();
  });

  it('opens on Dish price cuts; Codes and Festival look are tabs on the same page (no pop-up window)', async () => {
    serve(() => Promise.resolve(MENU));
    render(<I18nProvider><AdminOffersPage now={() => NOW} /></I18nProvider>);
    const cuts = await screen.findByRole('tab', { name: 'Dish price cuts' });
    expect(cuts).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByRole('button', { name: 'Add a price cut' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Codes' }));
    expect(screen.getByRole('tab', { name: 'Codes' })).toHaveAttribute('aria-selected', 'true');
    expect(cuts).toHaveAttribute('aria-selected', 'false');
    expect(screen.queryByRole('button', { name: 'Add a price cut' })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Festival look' }));
    expect(await screen.findByRole('button', { name: 'Add Christmas' })).toBeInTheDocument();
    expect(screen.getByText(/Look only: prices do not change/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a menu that does not load shows the reason and Try again, which loads it', async () => {
    let calls = 0;
    serve(() => (++calls === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(MENU)));
    render(<I18nProvider><AdminOffersPage now={() => NOW} /></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /try again/i }));
    expect(await screen.findByRole('tab', { name: 'Dish price cuts' })).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it('the Menu page no longer has the Offers and Festival look buttons', async () => {
    serve(() => Promise.resolve(MENU));
    render(<I18nProvider><AdminMenuPage /></I18nProvider>);
    expect(await screen.findByRole('button', { name: 'Change prices' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Offers' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Festival look' })).toBeNull();
  });

  it('/admin/offers is pre-built with the Admin app manifest, like every other Admin page', () => {
    expect(STAFF_PAGES.find((p) => p.path === '/admin/offers')?.app?.key).toBe('admin');
  });
});
