// Mutation run 2026-12-20 (Stryker): with the WhatsApp channel link set (owner will paste it after deploy), the cash
// order button first shows the invite; "Place my order" still places it, closing places nothing, and a phone that
// already tapped Join is never asked again (BD-138 g: the invite never blocks an order).
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ZONE_ID = '44444444-4444-4444-8444-444444444444';
const VAR = '55555555-5555-4555-8555-555555555551';
const SID = '11111111-1111-4111-8111-222222222222';
const pricing = { subtotal_paise: 32000, packaging_fee_paise: 0, delivery_fee_paise: 0, taxable_value_paise: 30476, cgst_paise: 762, sgst_paise: 762,
  round_off_paise: 0, total_paise: 32000, gst_mode: 'INCLUSIVE' };
const address = { id: 'a-1', label: 'Home', house_no: '1-2-3', colony_or_street: 'Ramagiri', landmark: 'Near Bus Stand', area_tag: 'Ramagiri', zone_id: ZONE_ID };

async function setUp() {
  vi.stubEnv('VITE_WHATSAPP_CHANNEL_URL', 'https://whatsapp.com/channel/0029VaTest');
  vi.resetModules(); // CheckoutPage reads the link once, when it loads
  const { apiClient } = await import('../api/client');
  const { I18nProvider } = await import('../i18n/I18nProvider');
  const { CheckoutPage } = await import('../portals/customer/CheckoutPage');
  const { CustomerCartProvider } = await import('../portals/customer/CustomerCartContext');
  window.localStorage.setItem('bvr_cart_v1', JSON.stringify({ items: { [VAR]: { variant_id: VAR, item_id: 'item-1', name: 'Chicken Dum Biryani',
    name_te: 'చికెన్ దమ్ బిర్యానీ', variant_label: 'Full', variant_label_te: 'ఫుల్', diet_type: 'NON_VEG', unit_price_paise: 32000, qty: 1 } }, special_instructions: '' }));
  vi.spyOn(apiClient, 'get').mockImplementation((path: string) => {
    if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true }) as never;
    if (path === '/zones') return Promise.resolve({ zones: [{ id: ZONE_ID, name: 'Ramagiri', area_tag: 'Ramagiri', delivery_fee_paise: 0, min_order_value_paise: 14900,
      free_delivery_above_paise: 39900, est_delivery_min: 30, center_lat: 17.0575, center_lng: 79.2684, radius_m: 5000 }] }) as never;
    if (path === '/customer/me') return Promise.resolve({ customer_id: 'c-1', name: 'Ravi', phone_masked: '+91******1111', saved_addresses: [address], cod_eligible: true }) as never;
    if (path === '/customer/addresses') return Promise.resolve({ addresses: [address] }) as never;
    if (path === '/menu') return Promise.resolve({ menu_version: 10, eta_base_min: 30, categories: [] }) as never;
    throw new Error(`Unexpected GET ${path}`);
  });
  vi.spyOn(apiClient, 'patch').mockResolvedValue({ session_id: SID, status: 'CART', menu_version: 10, lines: [], special_instructions: null, zone_id: ZONE_ID,
    pricing, eta_min: 30, eta_label: '30 min', expires_at: '2026-12-12T23:59:00Z' } as never);
  const post = vi.spyOn(apiClient, 'post').mockImplementation((path: string) => {
    if (path === '/checkout/sessions') return Promise.resolve({ session_id: SID, menu_version: 10 }) as never;
    if (path.endsWith('/details')) return Promise.resolve({ status: 'PAYMENT_METHOD', zone_id: ZONE_ID, area_tag: 'Ramagiri', pricing, cod_unlocked_via_cookie: true }) as never;
    if (path.endsWith('/cod')) return new Promise(() => {}) as never; // placing: the request is what this test checks
    throw new Error(`Unexpected POST ${path}`);
  });
  const user = userEvent.setup();
  render(<I18nProvider><CustomerCartProvider><CheckoutPage /></CustomerCartProvider></I18nProvider>);
  await screen.findByText(/Signed in as Ravi/i);
  await user.type(screen.getByPlaceholderText('98480 12345'), '9848012345');
  await user.click(screen.getByRole('checkbox', { name: /I consent to/i }));
  await user.click(screen.getByRole('button', { name: /Continue to Payment/i }));
  const placeCod = await screen.findByRole('button', { name: /Place COD Order/i });
  const codCalls = () => post.mock.calls.filter(([p]) => String(p).endsWith('/cod')).length;
  return { user, placeCod, codCalls };
}

describe('the WhatsApp invite before a cash order, with the channel link set', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/checkout');
    window.localStorage.clear();
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it('asks first; closing places nothing; "Place my order" places it once', async () => {
    const { user, placeCod, codCalls } = await setUp();
    await user.click(placeCod);
    expect(screen.getByRole('dialog', { name: /WhatsApp channel/i })).toBeInTheDocument();
    expect(codCalls()).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: /WhatsApp channel/i })).toBeNull();
    expect(codCalls()).toBe(0);
    await user.click(placeCod);
    await user.click(screen.getByRole('button', { name: 'Place my order' }));
    expect(screen.queryByRole('dialog', { name: /WhatsApp channel/i })).toBeNull();
    await waitFor(() => expect(codCalls()).toBe(1));
  });

  it('a phone that already tapped Join goes straight to placing the order', async () => {
    window.localStorage.setItem('bvr_wa_channel_joined', '1');
    const { user, placeCod, codCalls } = await setUp();
    await user.click(placeCod);
    expect(screen.queryByRole('dialog', { name: /WhatsApp channel/i })).toBeNull();
    await waitFor(() => expect(codCalls()).toBe(1));
  });
});
