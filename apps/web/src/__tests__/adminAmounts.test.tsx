// BD-133: the Admin's amounts are the only amounts a customer sees. No screen falls back to the day-0 ₹149, ₹25,
// ₹1,500 or ₹5,000, and the grey payment button says what is missing.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import { forgetNoticesInMemory } from '../components/ui/notify';
import { I18nProvider } from '../i18n/I18nProvider';
import CustomerPortal from '../portals/customer';
import { commitCheckoutDraft, readCheckoutDraft, writeStoredSessionId } from '../portals/customer/CustomerCartContext';
import { formatApiError } from '../portals/customer/format';
import { LegalPages } from '../portals/customer/LegalPages';

const SID = '11111111-1111-4111-8111-111111111111';
const zone = (id: string, min: number, fee: number, free: number | null = null) => ({ id, name: `Area ${id}`, zone_type: 'RADIUS', delivery_fee_paise: fee, min_order_value_paise: min, free_delivery_above_paise: free, est_delivery_min: 30 });
const naan = { id: 'i-naan', name: 'Butter Naan', name_te: null, description: null, description_te: null, diet_type: 'VEG', prep_time_min: 5, image_url: null, packaging_fee_paise: 0,
  variants: [{ id: 'v-naan', label: 'Standard', label_te: null, price_paise: 4500, is_default: true }] };
const pricing = (total: number, fee = 0) => ({ subtotal_paise: total - fee, packaging_fee_paise: 0, delivery_fee_paise: fee, taxable_value_paise: total, cgst_paise: 0, sgst_paise: 0, round_off_paise: 0, total_paise: total, gst_mode: 'INCLUSIVE' });
const refused = (code: string, details?: Record<string, unknown>) => new ApiClientError(422, code as never, 'Minimum order value is ₹149 before delivery fee.', details);
let zones: () => Promise<unknown>;

const open = (view: 'menu' | 'checkout') => render(<I18nProvider><CustomerPortal view={view} /></I18nProvider>);
const cart = (qty: number) => window.localStorage.setItem('bvr_cart_v1', JSON.stringify({ special_instructions: '', items: { 'v-naan': {
  variant_id: 'v-naan', item_id: 'i-naan', name: 'Butter Naan', name_te: null, variant_label: 'Standard', variant_label_te: null, diet_type: 'VEG', unit_price_paise: 4500, qty } } }));

beforeEach(() => {
  forgetNoticesInMemory();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  vi.spyOn(apiClient, 'get').mockImplementation(((path: string) => {
    if (path === '/menu') return Promise.resolve({ menu_version: 3, eta_base_min: 35, categories: [{ id: 'c', name: 'Breads', name_te: null, items: [naan] }] });
    if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
    if (path === '/zones') return zones();
    return Promise.reject(new ApiClientError(401, 'UNAUTHENTICATED', 'x'));
  }) as typeof apiClient.get);
});
afterEach(() => vi.restoreAllMocks());

describe('the messages', () => {
  it('say the amount in force, in English and Telugu, and no amount at all when the server sends none', () => {
    const below = refused('BELOW_MINIMUM_ORDER_VALUE', { minimum_paise: 20_000, shortfall_paise: 5_500 });
    expect(formatApiError(below, 'en').message).toBe('The smallest order is ₹200. Please add ₹55 more.');
    expect(formatApiError(below, 'te').message).toMatch(/₹200.*₹55/);
    expect(formatApiError(refused('ORDER_VALUE_EXCEEDS_MAX', { maximum_paise: 300_000 }), 'en').message).toContain('₹3,000');
    expect(formatApiError(refused('COD_VALUE_CAP_EXCEEDED', { maximum_paise: 80_000 }), 'te').message).toContain('₹800');
    expect(formatApiError(refused('COD_VALUE_CAP_EXCEEDED', { maximum_paise: 0 }), 'en').message).toBe('Cash on delivery is not available right now. Please pay online.');
    for (const code of ['BELOW_MINIMUM_ORDER_VALUE', 'ORDER_VALUE_EXCEEDS_MAX', 'COD_VALUE_CAP_EXCEEDED']) {
      for (const locale of ['en', 'te'] as const) expect(formatApiError(refused(code), locale).message, code).not.toMatch(/₹/);
    }
  });

  it('the Terms page names no amount the Admin can change (it is a fixed page, so it would go out of date)', () => {
    const { container } = render(<I18nProvider><LegalPages view="terms" prerendered /></I18nProvider>);
    expect(container.textContent).toMatch(/shown in your cart before you pay/);
    expect(container.textContent).not.toMatch(/₹\s?\d|\d\s?%/);
  });
});

describe('the menu', () => {
  it('counts towards the lowest minimum of all areas, says nothing about a ₹0 minimum, and invents nothing when the areas are unknown', async () => {
    cart(1);
    zones = () => Promise.resolve({ zones: [zone('a', 20_000, 3_000), zone('b', 10_000, 9_000)] });
    const first = open('menu');
    await screen.findByText('Add ₹55 more to order (Min ₹100)');
    first.unmount();
    zones = () => Promise.resolve({ zones: [zone('a', 0, 0)] });
    const second = open('menu');
    await screen.findByText('Delivery ₹0');
    expect(document.body.textContent).not.toMatch(/Min ₹/);
    second.unmount();
    zones = () => Promise.reject(new TypeError('Failed to fetch'));
    open('menu');
    await screen.findByRole('button', { name: /View Cart/ });
    expect(document.body.textContent).not.toMatch(/₹149|₹25\b/);
  });
});

describe('the cookie question', () => {
  beforeEach(() => { zones = () => Promise.resolve({ zones: [] }); });
  const kept = () => window.localStorage.getItem('bvr_checkout_draft') ?? '';

  it('is a real choice, asked once: only "Accept recommended" lets typed delivery details stay on the phone', () => {
    const draft = { ...readCheckoutDraft(), customer_name: 'Srinivas' };
    commitCheckoutDraft(draft); // not answered yet: nothing is kept
    expect(kept()).toBe('');
    const first = open('menu');
    const box = screen.getByRole('region', { name: 'Cookies' });
    fireEvent.click(within(box).getByRole('button', { name: 'Only needed' }));
    expect(screen.queryByRole('region', { name: 'Cookies' })).toBeNull();
    commitCheckoutDraft(draft);
    expect(kept()).toBe('');
    first.unmount();
    const second = open('menu');
    expect(screen.queryByRole('region', { name: 'Cookies' })).toBeNull();
    second.unmount();
    window.localStorage.clear();
    open('menu');
    fireEvent.click(screen.getByRole('button', { name: 'Accept recommended' }));
    commitCheckoutDraft(draft);
    expect(kept()).not.toBe('');
  });
});

describe('the cart', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/checkout');
    writeStoredSessionId(SID);
  });

  it('shows the server’s minimum and shortfall, and the payment button stays off', async () => {
    cart(1);
    zones = () => Promise.resolve({ zones: [zone('a', 20_000, 3_000)] });
    vi.spyOn(apiClient, 'patch').mockRejectedValue(refused('BELOW_MINIMUM_ORDER_VALUE', { minimum_paise: 20_000, shortfall_paise: 15_500 }));
    open('checkout');
    const bill = await screen.findByRole('region', { name: 'Pricing breakdown' });
    await waitFor(() => expect(bill).toHaveTextContent('Add ₹155 more to meet ₹200 minimum order.'));
    expect(bill).not.toHaveTextContent('₹149');
    fireEvent.click(screen.getByRole('checkbox', { name: /I consent/ }));
    expect(screen.getByRole('button', { name: /Continue to Payment/ })).toBeDisabled();
  });

  it('the grey button says to tick the consent box; the words go when it is ticked', async () => {
    cart(5);
    zones = () => Promise.resolve({ zones: [zone('a', 100, 100)] });
    vi.spyOn(apiClient, 'patch').mockResolvedValue({ session_id: SID, menu_version: 3, lines: [], pricing: pricing(22_600, 100) });
    open('checkout');
    const button = await screen.findByRole('button', { name: /Continue to Payment/ });
    await waitFor(() => expect(screen.getByText(/^Total ₹226$/)).toBeInTheDocument());
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('Tick the “I consent” box above to continue.');
    fireEvent.click(screen.getByRole('checkbox', { name: /I consent/ }));
    expect(button).toBeEnabled();
    expect(screen.queryByText(/Tick the “I consent” box/)).toBeNull();
  });

  it('cash on delivery follows the Admin’s cash limit: the website has none of its own', async () => {
    cart(40);
    zones = () => Promise.resolve({ zones: [zone('a', 100, 0)] });
    vi.spyOn(apiClient, 'patch').mockResolvedValue({ session_id: SID, menu_version: 3, lines: [], pricing: pricing(180_000) });
    const post = vi.spyOn(apiClient, 'post').mockImplementation(((path: string) => {
      if (path.endsWith('/details')) return Promise.resolve({ status: 'PAYMENT_METHOD', zone_id: 'a', area_tag: 'Ramagiri', pricing: pricing(180_000), cod_unlocked_via_cookie: true });
      if (path.endsWith('/cod')) return Promise.reject(refused('COD_VALUE_CAP_EXCEEDED', { maximum_paise: 170_000 }));
      return Promise.reject(new Error(path));
    }) as typeof apiClient.post);
    open('checkout');
    await screen.findByText(/^Total ₹1,800$/);
    const type = (label: string, value: string) => fireEvent.change(screen.getByPlaceholderText(label), { target: { value } });
    type('Ramesh Kumar', 'Srinivas'); type('98480 12345', '9848012345'); type('H.No 4-2-118', '5-1-22'); type('Ramagiri Main Road', 'Ramagiri Rd'); type('Opposite SBI Main Branch', 'Clock Tower');
    fireEvent.click(screen.getByRole('checkbox', { name: /I consent/ }));
    fireEvent.click(screen.getByRole('button', { name: /Continue to Payment/ }));
    const cod = await screen.findByRole('region', { name: /Cash on Delivery/ });
    expect(cod).not.toHaveTextContent('₹1,500');
    fireEvent.click(within(cod).getByRole('button', { name: /Place COD Order/ })); // ₹1,800: more than day-0's ₹1,500, so the server decides
    await waitFor(() => expect(cod).toHaveTextContent('Cash on delivery is for orders up to ₹1,700. Please pay online.'));
    expect(within(cod).queryByRole('button')).toBeNull();
    expect(post.mock.calls.filter(([p]) => String(p).endsWith('/cod'))).toHaveLength(1);
  });
});
