// BD-136 (owner 2026-12-17: "he need to enter every time"): the second order starts with the first order's details.
// Until now a successful order deleted the very copy that BD-28 keeps for the next one.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import { I18nProvider } from '../i18n/I18nProvider';
import CustomerPortal from '../portals/customer';
import { writeStoredPaymentAttempt } from '../portals/customer/CustomerCartContext';
import { chooseCookies, cookieChoice } from '../portals/customer/cookieChoice';

const SID = '11111111-1111-4111-8111-111111111111';
const AID = '22222222-2222-4222-8222-222222222222';
const OID = '33333333-3333-4333-8333-333333333333';
const PRICING = { subtotal_paise: 30000, packaging_fee_paise: 0, delivery_fee_paise: 0, taxable_value_paise: 30000, cgst_paise: 0, sgst_paise: 0, round_off_paise: 0, total_paise: 30000, gst_mode: 'INCLUSIVE' };
const SUMMARY = { session_id: SID, status: 'CART_ACTIVE', menu_version: 3, lines: [], pricing: PRICING, below_minimum: false, special_instructions: null };
let details: Array<{ address: Record<string, unknown> }>;

const fillCart = () => window.localStorage.setItem('bvr_cart_v1', JSON.stringify({ special_instructions: '', items: { v: {
  variant_id: 'v', item_id: 'i', name: 'Veg Biryani', name_te: null, variant_label: 'Standard', variant_label_te: null, diet_type: 'VEG', unit_price_paise: 30000, qty: 1 } } }));
const open = (view: 'checkout' | 'order-return') => render(<I18nProvider><CustomerPortal view={view} /></I18nProvider>);
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const IDS = ['addr-house', 'addr-street', 'addr-landmark'] as const;

/** One whole prepaid order: the details form, then the payment return page that reports it paid. */
async function order(fill: boolean, remember = false) {
  fillCart();
  window.history.replaceState({}, '', '/checkout');
  const user = userEvent.setup();
  const page = open('checkout');
  await waitFor(() => expect(field('addr-house')).toBeTruthy());
  if (fill) {
    const set = (el: HTMLElement | null, value: string) => fireEvent.change(el!, { target: { value } });
    set(field('cust-name'), 'Srinivas');
    set(field('cust-phone'), '9848000021');
    set(field('addr-house'), '4-2-118');
    set(field('addr-street'), 'Main Road');
    set(field('addr-landmark'), 'Opposite Bank');
  }
  if (remember) await user.click(screen.getByRole('checkbox', { name: /Remember these details on this phone/i }));
  await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/i }));
  await user.click(screen.getByRole('button', { name: /Continue to Payment/i }));
  await screen.findByText(/Step 2 of 2/i);
  page.unmount();
  writeStoredPaymentAttempt({ sid: SID, attempt_id: AID, gateway_order_id: 'cf', menu_version: 3 });
  window.history.replaceState({}, '', `/order/return?sid=${SID}&aid=${AID}`);
  const back = open('order-return');
  await waitFor(() => expect(window.location.pathname).toBe(`/order/${OID}`));
  back.unmount();
}
async function nextVisit() {
  window.sessionStorage.clear(); // a new day, a new tab
  fillCart();
  window.history.replaceState({}, '', '/checkout');
  open('checkout');
  await waitFor(() => expect(field('addr-house')).toBeTruthy());
  return IDS.map((id) => field(id).value);
}

describe('the delivery details of the last order (BD-136)', () => {
  beforeEach(() => {
    details = [];
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.spyOn(apiClient, 'get').mockImplementation(((path: string) => {
      if (path === '/menu') return Promise.resolve({ menu_version: 3, eta_base_min: 35, categories: [] });
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/zones') return Promise.resolve({ zones: [] });
      return Promise.reject(new ApiClientError(401, 'UNAUTHENTICATED', 'x'));
    }) as typeof apiClient.get);
    vi.spyOn(apiClient, 'patch').mockResolvedValue(SUMMARY);
    vi.spyOn(apiClient, 'post').mockImplementation(((path: string, body: never) => {
      if (path === '/checkout/sessions') return Promise.resolve({ session_id: SID, expires_at: '2027-01-01T00:00:00Z', menu_version: 3 });
      if (path.endsWith('/details')) { details.push(body); return Promise.resolve({ ...SUMMARY, status: 'PAYMENT_SELECT', pricing: PRICING, cod_unlocked_via_cookie: false, zone: null }); }
      if (path.endsWith('/poll-cashfree')) return Promise.resolve({ attempt_status: 'PAID', order_id: OID, status_token: 't' });
      return Promise.reject(new ApiClientError(404, 'NOT_FOUND', path));
    }) as typeof apiClient.post);
  });
  afterEach(() => vi.restoreAllMocks());

  it('"Accept recommended": after a paid order the form is filled in, still editable, and the consent box is still empty', async () => {
    chooseCookies('all');
    await order(true);
    expect(await nextVisit()).toEqual(['4-2-118', 'Main Road', 'Opposite Bank']);
    expect(screen.getByText(/address from your last order/i)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Privacy Policy/i })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: /Remember these details/i })).toBeNull();
  });

  it('"Only needed": nothing is kept, unless the customer ticks "Remember these details on this phone"', async () => {
    chooseCookies('needed');
    await order(true);
    expect(await nextVisit()).toEqual(['', '', '']);
    expect(window.localStorage.getItem('bvr_checkout_draft')).toBeNull();
    document.body.innerHTML = '';
    await order(true, true);
    expect(cookieChoice()).toBe('all');
    document.body.innerHTML = '';
    expect(await nextVisit()).toEqual(['4-2-118', 'Main Road', 'Opposite Bank']);
  });

  it('a changed street drops the old map pin: the rider is never sent to the last address', async () => {
    chooseCookies('all');
    window.localStorage.setItem('bvr_checkout_draft', JSON.stringify({ customer_name: 'Srinivas', phone: '9848000021', label: 'Home', house_no: '4-2-118', colony_or_street: 'Main Road', landmark: 'Opposite Bank', area_tag: 'Ramagiri', lat: 17.05, lng: 79.27 }));
    await nextVisit();
    const user = userEvent.setup();
    expect(screen.getByText(/17\.05, 79\.27/)).toBeInTheDocument();
    fireEvent.change(field('addr-street'), { target: { value: 'Station Road' } });
    expect(screen.queryByText(/17\.05, 79\.27/)).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/i }));
    await user.click(screen.getByRole('button', { name: /Continue to Payment/i }));
    await waitFor(() => expect(details).toHaveLength(1));
    expect(details[0]!.address).toEqual({ label: 'Home', house_no: '4-2-118', colony_or_street: 'Station Road', landmark: 'Opposite Bank', area_tag: 'Ramagiri' });
  });

  // BD-138 f (owner, 19 Dec 2026): "if given the map link make remaining fields as not mandatory"
  it('a pasted Google Maps link is the pin, and then house, street and landmark may stay empty; a short link asks for the long one', async () => {
    fillCart();
    window.history.replaceState({}, '', '/checkout');
    const user = userEvent.setup();
    open('checkout');
    await waitFor(() => expect(field('addr-house')).toBeTruthy());
    fireEvent.change(field('cust-name'), { target: { value: 'Srinivas' } });
    fireEvent.change(field('cust-phone'), { target: { value: '9848000021' } });
    await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/i }));
    await user.click(screen.getByRole('button', { name: /Continue to Payment/i }));
    expect(details).toHaveLength(0); // no pin: the words are still needed
    expect(field('addr-house').required).toBe(true);

    const link = screen.getByLabelText(/Google Maps link/i);
    fireEvent.change(link, { target: { value: 'https://maps.app.goo.gl/AbCd' } });
    expect(await screen.findByText(/open the link and copy the long link/i)).toBeInTheDocument();
    // Stryker 2026-12-20 (BD-146): a link with no pin says so, an emptied box says nothing, and neither gives a pin
    fireEvent.change(link, { target: { value: 'https://example.com/somewhere' } });
    expect(await screen.findByText(/This link has no map pin/)).toBeInTheDocument();
    expect(screen.queryByText(/open the link and copy the long link/i)).toBeNull();
    fireEvent.change(link, { target: { value: '   ' } });
    expect(screen.queryByText(/This link has no map pin/)).toBeNull();
    expect(link).not.toHaveValue('https://example.com/somewhere'); // the box shows what was typed (a url box trims spaces)
    expect(field('addr-house').required).toBe(true);
    fireEvent.change(link, { target: { value: 'https://www.google.com/maps/@17.0575,79.2684,17z' } });
    expect(screen.getByText(/17\.0575, 79\.2684/)).toBeInTheDocument();
    expect(field('addr-house').required).toBe(false);
    expect(field('addr-landmark').required).toBe(false);
    expect(document.querySelector('label[for="addr-house"]')!.textContent).toBe('House / Flat No (optional)');
    expect(document.querySelector('label[for="addr-landmark"]')!.textContent).toBe('Nearby Landmark (optional)');
    expect(screen.getByText(/Your map pin is attached/)).toBeInTheDocument();
    // Stryker 2026-12-20 (BD-152): a pin from a pasted link is the customer's own, so typing a street keeps it
    fireEvent.change(field('addr-street'), { target: { value: 'Main Road' } });
    expect(screen.getByText(/Your map pin is attached/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Continue to Payment/i }));
    await waitFor(() => expect(details).toHaveLength(1));
    expect(details[0]!.address).toMatchObject({ house_no: '', colony_or_street: 'Main Road', landmark: '', lat: 17.0575, lng: 79.2684 });
  });

  // Stryker 2026-12-20 (BD-146): the same map-link messages in Telugu, and the Telugu "required" marks dropped with a pin
  it('speaks Telugu for the map link: short link, no pin, pin attached, optional labels', async () => {
    window.localStorage.setItem('bvr_lang', 'te');
    fillCart();
    window.history.replaceState({}, '', '/checkout');
    open('checkout');
    await waitFor(() => expect(field('addr-house')).toBeTruthy());
    const link = screen.getByLabelText('లేదా Google Maps లింక్ పేస్ట్ చేయండి (ఐచ్ఛికం)');
    expect(document.querySelector('label[for="addr-landmark"]')!.textContent).toBe('దగ్గరలోని ల్యాండ్‌మార్క్ (తప్పనిసరి) *');
    fireEvent.change(link, { target: { value: 'https://maps.app.goo.gl/AbCd' } });
    expect(await screen.findByText(/^ఈ చిన్న లింక్ ఇక్కడ చదవలేము/)).toBeInTheDocument();
    fireEvent.change(link, { target: { value: 'https://example.com/somewhere' } });
    expect(await screen.findByText(/^ఈ లింక్‌లో మ్యాప్ పిన్ లేదు/)).toBeInTheDocument();
    fireEvent.change(link, { target: { value: 'https://www.google.com/maps/@17.0575,79.2684,17z' } });
    expect(await screen.findByText(/^మీ మ్యాప్ పిన్ జత అయింది/)).toBeInTheDocument();
    expect(document.querySelector('label[for="addr-landmark"]')!.textContent).toBe('దగ్గరలోని ల్యాండ్‌మార్క్ (optional)');
    expect(document.querySelector('label[for="addr-house"]')!.textContent).toBe('ఇల్లు / ఫ్లాట్ నం (optional)');
    window.localStorage.removeItem('bvr_lang');
  });
});
