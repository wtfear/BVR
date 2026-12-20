// The owner's customer list of 2026-12-16 (BD-132): filters, cart icon, order history, checkout photos, pop-ups,
// cookie notice, small photos, and no ₹399 promise the restaurant did not make.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import type { MenuItem } from '../api/types';
import { forgetNoticesInMemory } from '../components/ui/notify';
import { I18nProvider } from '../i18n/I18nProvider';
import CustomerPortal from '../portals/customer';
import { readDeviceOrders, rememberDeviceOrder } from '../portals/customer/deviceOrders';
import { imageSized } from '../portals/customer/format';

const PHOTO = 'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,c_limit,w_800/bangaruvakili/menu/bry';
const OID = '33333333-3333-4333-8333-333333333333';
const dish = (name: string, diet: MenuItem['diet_type'], rupees: number, image: string | null = null): MenuItem => ({
  id: `i-${name}`, name, name_te: null, description: null, description_te: null, diet_type: diet, prep_time_min: 15, image_url: image,
  packaging_fee_paise: 0, variants: [{ id: `v-${name}`, label: 'Standard', label_te: null, price_paise: rupees * 100, is_default: true }],
});
const menu = { menu_version: 3, eta_base_min: 35, categories: [
  { id: 'c1', name: 'Biryani', name_te: null, items: [dish('Chicken Biryani', 'NON_VEG', 300, PHOTO), dish('Egg Biryani', 'EGG', 150), dish('Veg Biryani', 'VEG', 149)] },
  { id: 'c2', name: 'Breads', name_te: null, items: [dish('Butter Naan', 'VEG', 45)] },
] };
const signedOut = () => Promise.reject(new ApiClientError(401, 'UNAUTHENTICATED', 'x'));
let answers: Record<string, () => Promise<unknown>>;
const open = (view: 'menu' | 'checkout' | 'order-tracker') =>
  render(<I18nProvider><CustomerPortal view={view} orderId={OID} /></I18nProvider>);
const dishes = () => screen.queryAllByRole('article').map((a) => within(a).getByRole('heading').textContent);

beforeEach(() => {
  forgetNoticesInMemory();
  window.history.replaceState({}, '', '/');
  answers = {
    '/menu': () => Promise.resolve(menu),
    '/store/availability': () => Promise.resolve({ state: 'OPEN', checkout_allowed: true }),
    '/zones': () => Promise.reject(new TypeError('Failed to fetch')),
    '/customer/me': signedOut,
  };
  vi.spyOn(apiClient, 'get').mockImplementation(((path: string) => answers[path.split('?')[0]!]?.() ?? signedOut()) as typeof apiClient.get);
});
afterEach(() => vi.restoreAllMocks());

describe('menu', () => {
  it('filters by type and price together with search, and a filter that hides everything offers a way back', async () => {
    open('menu');
    await screen.findByText('Chicken Biryani');
    const chip = (name: string) => screen.getByRole('button', { name });
    fireEvent.click(chip('Filters')); // the filters sit behind one button beside the search box (owner 2026-12-20)
    fireEvent.click(chip('Veg'));
    expect(dishes()).toEqual(['Veg Biryani', 'Butter Naan']);
    fireEvent.click(chip('Under ₹150'));
    expect(dishes()).toEqual(['Veg Biryani', 'Butter Naan']); // ₹149 is under, ₹150 is not
    fireEvent.click(chip('Egg'));
    expect(dishes()).toEqual(['Veg Biryani', 'Butter Naan']); // Veg or Egg, under ₹150: the ₹150 egg dish is out
    fireEvent.click(chip('₹150–₹300'));
    expect(dishes()).toEqual(['Egg Biryani']);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'naan' } });
    expect(dishes()).toEqual([]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear Filters' })[0]!);
    expect(dishes()).toHaveLength(4);
    expect(chip('Veg').getAttribute('aria-pressed')).toBe('false');
  });

  // Owner 2026-12-20: the language switch, My Orders and the cart sit in one line, and a Filter button sits beside the
  // search box; the filters open under it and the button counts how many are on.
  it('header: language, My Orders and cart in one row; Filter button beside search opens the filters and counts them', async () => {
    open('menu');
    await screen.findByText('Chicken Biryani');
    const row = screen.getByRole('group', { name: 'Language, orders and cart' });
    expect(within(row).getByRole('group', { name: 'Language switcher' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'My Orders' })).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Checkout and Cart' })).toBeInTheDocument();

    const search = screen.getByRole('group', { name: 'Search and filter' });
    expect(within(search).getByRole('searchbox')).toBeInTheDocument();
    const filters = within(search).getByRole('button', { name: 'Filters' });
    expect(filters).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Veg' })).toBeNull();

    fireEvent.click(filters);
    expect(filters).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Veg' }));
    fireEvent.click(screen.getByRole('button', { name: 'Under ₹150' }));
    expect(within(filters).getByText('2')).toBeInTheDocument();
    fireEvent.click(filters); // closing keeps them on
    expect(screen.queryByRole('button', { name: 'Veg' })).toBeNull();
    expect(dishes()).toEqual(['Veg Biryani', 'Butter Naan']);
    expect(within(filters).getByText('2')).toBeInTheDocument();
  });

  it('the Filter button speaks Telugu', async () => {
    window.localStorage.setItem('bvr_lang', 'te');
    try {
      open('menu');
      await screen.findByText('Chicken Biryani');
      const filters = within(screen.getByRole('group', { name: 'Search and filter' })).getByRole('button', { name: 'Filters' });
      expect(filters.textContent).toContain('ఫిల్టర్లు');
      fireEvent.click(filters);
      expect(screen.getByRole('button', { name: 'శాకాహారం' })).toBeInTheDocument();
    } finally {
      window.localStorage.removeItem('bvr_lang');
    }
  });

  it('promises no free delivery when the delivery area did not load, and loads tile-sized photos', async () => {
    const { container } = open('menu');
    await screen.findByText('Chicken Biryani');
    fireEvent.click(screen.getAllByRole('button', { name: 'ADD +' })[0]!);
    expect(container.textContent).not.toMatch(/399|free/i);
    expect(container.querySelector('article img')!.getAttribute('src')).toBe(PHOTO.replace('c_limit,w_800', 'c_fill,w_200,h_200'));
    expect(imageSized('https://example.com/a.jpg', 88, 88)).toBe('https://example.com/a.jpg');
    expect(imageSized(PHOTO.replace('res.cloudinary.com', 'evil.example'), 88, 88)).toContain('w_800');
  });

  it('shows My Orders to everyone: this phone’s orders when signed out, the full history when signed in', async () => {
    rememberDeviceOrder({ order_id: OID, display_code: 'NLG-261216-007', total_paise: 30000, stage: 'PREPARING' });
    const first = open('menu');
    fireEvent.click(await screen.findByRole('button', { name: 'My Orders' }));
    const drawer = await screen.findByRole('dialog', { name: 'My Orders' });
    expect(within(drawer).getByText('NLG-261216-007')).toBeTruthy();
    expect(drawer.textContent).toContain('Being cooked');
    expect(vi.mocked(apiClient.get).mock.calls.some(([p]) => p.startsWith('/customer/orders'))).toBe(false); // no pointless 401
    first.unmount();

    answers['/customer/me'] = () => Promise.resolve({ name: 'A', phone_masked: '+91******1234', saved_addresses: [] });
    answers['/customer/orders'] = () => Promise.resolve({ items: [{ order_id: OID, display_code: 'NLG-261201-001', created_at: '2026-12-01T10:00:00Z', public_stage: 'DELIVERED', total_paise: 5000, payment_mode: 'COD' }], next_cursor: null });
    open('menu');
    await waitFor(() => expect(vi.mocked(apiClient.get).mock.calls.filter(([p]) => p === '/customer/me').length).toBe(2));
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'My Orders' }));
    expect(await screen.findByText('NLG-261201-001')).toBeTruthy();
  });

  it('keeps no private link or personal detail with the orders it remembers, at most 20, newest first', () => {
    for (let i = 0; i < 25; i++) rememberDeviceOrder({ order_id: `${OID.slice(0, -2)}${10 + i}`, display_code: `N-${i}`, total_paise: 1, stage: 'DELIVERED' });
    rememberDeviceOrder({ order_id: `${OID.slice(0, -2)}20`, display_code: 'N-10', total_paise: 1, stage: 'FAILED' });
    const kept = readDeviceOrders();
    expect(kept).toHaveLength(20);
    expect(kept.filter((o) => o.display_code === 'N-10').map((o) => o.stage)).toEqual(['FAILED']);
    expect(Object.keys(kept[0]!).sort()).toEqual(['display_code', 'order_id', 'placed_at', 'stage', 'total_paise']);
    window.localStorage.setItem('bvr_my_orders_v1', '{broken');
    expect(readDeviceOrders()).toEqual([]);
  });
});

describe('checkout and order page', () => {
  it('shows the dish photo beside each line and a letter for a dish without one', async () => {
    const menuPage = open('menu');
    await screen.findByText('Chicken Biryani');
    for (const b of screen.getAllByRole('button', { name: 'ADD +' }).slice(0, 2)) fireEvent.click(b);
    menuPage.unmount();
    open('checkout');
    const lines = await screen.findByRole('region', { name: 'Cart items' });
    expect(lines.querySelector('img')!.getAttribute('src')).toContain('c_fill,w_');
    expect(lines.querySelectorAll('[data-letter-tile]')).toHaveLength(1);
  });

  it('a problem on checkout also pops up, so it is seen from the bottom of the page', async () => {
    const menuPage = open('menu');
    await screen.findByText('Chicken Biryani');
    fireEvent.click(screen.getAllByRole('button', { name: 'ADD +' })[0]!);
    menuPage.unmount();
    vi.spyOn(apiClient, 'post').mockRejectedValue(new TypeError('Failed to fetch'));
    const scrolled = vi.spyOn(window, 'scrollY', 'get').mockReturnValue(900);
    open('checkout');
    const popups = await screen.findByRole('region', { name: 'Messages' });
    expect(await within(popups).findByText(/Check your internet/)).toBeTruthy();
    scrolled.mockRestore();
  });

  it('an order that moves on pops up once; the first look and a repeat do not', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const status = { display_code: 'NLG-1', status: 'PREPARING', public_stage: 'PREPARING', kitchen_mode_snapshot: 'PRINTER_KOT', payment_mode: 'PREPAID', estimated_delivery_min: 30, items_count: 1, total_paise: 30000, can_rate: false };
    answers[`/orders/${OID}/public-status`] = () => Promise.resolve({ ...status });
    open('order-tracker');
    await screen.findByText('NLG-1');
    const popups = screen.getByRole('region', { name: 'Messages' });
    expect(popups.textContent).toBe('');
    status.public_stage = status.status = 'OUT_FOR_DELIVERY';
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    expect(within(popups).getAllByText(/on the way/i)).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    expect(within(popups).queryAllByText(/on the way/i).length).toBeLessThanOrEqual(1);
    expect(readDeviceOrders()[0]).toMatchObject({ order_id: OID, stage: 'OUT_FOR_DELIVERY' });
    vi.useRealTimers();
  });
});
