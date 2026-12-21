import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import type { MenuResponse, PricingBreakdown, StoreAvailabilityResponse } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import { CheckoutPage } from '../portals/customer/CheckoutPage';
import {
  CustomerCartProvider,
  readCheckoutDraft,
  readStoredPaymentAttempt,
  readStoredSessionId,
  writeStoredPaymentAttempt,
  writeStoredSessionId,
} from '../portals/customer/CustomerCartContext';
import { CustomerMenuPage } from '../portals/customer/CustomerMenuPage';
import * as sdkModule from '../portals/customer/sdk';

const SID_1 = '11111111-1111-4111-8111-111111111111';
const SID_2 = '11111111-1111-4111-8111-222222222222';
const AID_1 = '22222222-2222-4222-8222-222222222222';
const OID_1 = '33333333-3333-4333-8333-333333333333';
const ZONE_ID = '44444444-4444-4444-8444-444444444444';
const VAR_FULL = '55555555-5555-4555-8555-555555555551';

function makeMenuResponse(): MenuResponse {
  return {
    menu_version: 9,
    eta_base_min: 30,
    categories: [
      {
        id: 'cat-1',
        name: 'Signature Biryanis',
        name_te: 'స్పెషల్ బిర్యానీలు',
        items: [
          {
            id: 'item-1',
            name: 'Chicken Dum Biryani',
            name_te: 'చికెన్ దమ్ బిర్యానీ',
            description: 'Slow-cooked saffron dum',
            description_te: null,
            diet_type: 'NON_VEG',
            prep_time_min: 20,
            image_url: null,
            packaging_fee_paise: 0,
            variants: [
              { id: VAR_FULL, label: 'Mini', label_te: 'మినీ', price_paise: 10000, is_default: true },
              { id: 'v-2', label: 'Half', label_te: 'హాఫ్', price_paise: 18000, is_default: false },
              { id: 'v-3', label: 'Family', label_te: 'ఫ్యామిలీ', price_paise: 42000, is_default: false },
            ],
          },
          {
            id: 'item-4plus',
            name: 'Party Thali Platter',
            name_te: 'పార్టీ థాలీ',
            description: 'Feeds small to large groups',
            description_te: null,
            diet_type: 'VEG',
            prep_time_min: 25,
            image_url: null,
            packaging_fee_paise: 0,
            variants: [
              { id: 'p-1', label: 'Single', label_te: null, price_paise: 25000, is_default: true },
              { id: 'p-2', label: 'Couple', label_te: null, price_paise: 48000, is_default: false },
              { id: 'p-3', label: 'Family 4', label_te: null, price_paise: 85000, is_default: false },
              { id: 'p-4', label: 'Mega 8', label_te: null, price_paise: 165000, is_default: false },
            ],
          },
        ],
      },
    ],
  };
}

function makePricing(totalPaise: number, subtotalPaise = totalPaise, deliveryFeePaise = 0): PricingBreakdown {
  return {
    subtotal_paise: subtotalPaise,
    packaging_fee_paise: 0,
    delivery_fee_paise: deliveryFeePaise,
    taxable_value_paise: Math.round(totalPaise / 1.05),
    cgst_paise: Math.round((totalPaise - totalPaise / 1.05) / 2),
    sgst_paise: Math.round((totalPaise - totalPaise / 1.05) / 2),
    round_off_paise: 0,
    total_paise: totalPaise,
    gst_mode: 'INCLUSIVE',
  };
}

function seedCart(unitPricePaise = 32000, qty = 1) {
  window.localStorage.setItem(
    'bvr_cart_v1',
    JSON.stringify({
      items: {
        [VAR_FULL]: {
          variant_id: VAR_FULL,
          item_id: 'item-1',
          name: 'Chicken Dum Biryani',
          name_te: 'చికెన్ దమ్ బిర్యానీ',
          variant_label: 'Full',
          variant_label_te: 'ఫుల్',
          diet_type: 'NON_VEG',
          unit_price_paise: unitPricePaise,
          qty,
        },
      },
      special_instructions: '',
    }),
  );
}

function mockTurnstile(tokenSequence: string[]) {
  let idx = 0;
  return vi.spyOn(sdkModule, 'loadTurnstileSdk').mockResolvedValue({
    render: (_container, opts) => {
      const tok = tokenSequence[Math.min(idx, tokenSequence.length - 1)] ?? 'ts-tok';
      idx += 1;
      queueMicrotask(() => opts.callback(tok));
      return `widget-${idx}`;
    },
    reset: vi.fn(),
    remove: vi.fn(),
  });
}

describe('Sector 3 — Menu, Cart, Checkout, Cashfree & DPDP', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Menu enforces store closed banner with browsable menu and disabled ordering, 3-chip inline vs 4+ PortionSheet, Telugu toggle, and MOV/Free delivery progress', async () => {
    const availabilityClosed: StoreAvailabilityResponse = {
      state: 'CLOSED_SCHEDULED',
      checkout_allowed: false,
      next_open_ist: '2099-01-01T18:30:00+05:30', // the real BD-42 shape (ISO, +05:30), not a bare time
    };
    const zonesPayload = {
      zones: [
        {
          id: ZONE_ID,
          name: 'Ramagiri',
          area_tag: 'Ramagiri',
          delivery_fee_paise: 2500,
          min_order_value_paise: 14900,
          free_delivery_above_paise: 39900,
          est_delivery_min: 30,
          center_lat: 17.0575,
          center_lng: 79.2684,
          radius_m: 5000,
        },
      ],
    };

    const getSpy = vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve(availabilityClosed);
      if (path === '/menu') return Promise.resolve(makeMenuResponse());
      if (path === '/zones') return Promise.resolve(zonesPayload);
      if (path === '/customer/me') return Promise.reject(new ApiClientError(401, 'UNAUTHENTICATED', 'No session'));
      throw new Error(`Unexpected GET ${path}`);
    });

    const user = userEvent.setup();
    const { unmount } = render(
      <I18nProvider>
        <CustomerCartProvider>
          <CustomerMenuPage />
        </CustomerCartProvider>
      </I18nProvider>,
    );

    // Closed store keeps menu visible, shows un-dismissible closed banner, and omits ADD CTAs
    await screen.findByText(/Store Closed — Opens .*6:30 PM IST/i);
    expect(document.body.textContent).not.toMatch(/T18:30|\+05:30/); // never the raw timestamp (walkthrough 2026-12-15)
    expect(screen.getByText('Chicken Dum Biryani')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ADD \+/i })).toBeNull();
    unmount();

    // Open store: test 3 inline chips, 4+ PortionSheet, EN/తెలుగు toggle, MOV ₹149 lock & Free delivery ₹399 threshold
    getSpy.mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/menu') return Promise.resolve(makeMenuResponse());
      if (path === '/zones') return Promise.resolve(zonesPayload);
      if (path === '/customer/me') return Promise.reject(new ApiClientError(401, 'UNAUTHENTICATED', 'No session'));
      throw new Error(`Unexpected GET ${path}`);
    });

    render(
      <I18nProvider>
        <CustomerCartProvider>
          <CustomerMenuPage />
        </CustomerCartProvider>
      </I18nProvider>,
    );

    await screen.findByText('Chicken Dum Biryani');

    // 3-variant dish renders inline portion chips
    const portionsGroup = screen.getByRole('group', { name: 'Chicken Dum Biryani portions' });
    expect(portionsGroup).toHaveTextContent(/Mini/i);
    expect(portionsGroup).toHaveTextContent(/Half/i);
    expect(portionsGroup).toHaveTextContent(/Family/i);

    // 4-variant dish opens PortionSheet modal
    await user.click(screen.getByRole('button', { name: /Choose portion \(4 options\)/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/Choose portion size \(Required\)/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Close portion selector/i }));

    // Add ₹100 Mini -> MOV ₹149 message shown
    const addButtons = screen.getAllByRole('button', { name: /ADD \+/i });
    await user.click(addButtons[0]!);
    expect(screen.getByText(/Add ₹49 more to order \(Min ₹149\)/i)).toBeInTheDocument();

    // Increment Mini to ₹200 -> meets MOV ₹149, prompts ₹199 more for Free Delivery (₹399+)
    await user.click(screen.getByRole('button', { name: 'Increase Chicken Dum Biryani' }));
    expect(screen.getByText(/Add ₹199 more for FREE delivery \(₹399\+\)/i)).toBeInTheDocument();

    // Switch Family (₹420) chip and add -> unlocks Free Delivery >= ₹399
    await user.click(screen.getByRole('button', { name: /Family ₹420/i }));
    await user.click(screen.getAllByRole('button', { name: /ADD \+/i })[0]!);
    expect(screen.getByText(/FREE Delivery Unlocked ✓ \(≥ ₹399\)/i)).toBeInTheDocument();

    // Toggle EN | తెలుగు switches headings and <html lang="te">
    await user.click(screen.getByRole('button', { name: 'తెలుగు' }));
    expect(document.documentElement.lang).toBe('te');
    expect(screen.getByText('చికెన్ దమ్ బిర్యానీ')).toBeInTheDocument();
  });

  it('Checkout enforces server PricingBreakdown, COD ₹1,500 cap, DPDP consent, unverified COD Turnstile+OTP (#10), double-click mutex + 503 key reuse, and A-12 clear', async () => {
    window.history.replaceState({}, '', '/checkout');
    // Seed client cart ₹280; server overrides PricingBreakdown to ₹1,620 (above COD ₹1,500 cap!) on first session, then ₹350 after update
    seedCart(28000, 1);
    writeStoredSessionId(SID_1);
    writeStoredPaymentAttempt({ sid: SID_1, attempt_id: AID_1, gateway_order_id: 'cf-old', menu_version: 9 });

    mockTurnstile(['ts-cod-1']);
    const cashfreeSpy = vi.spyOn(sdkModule, 'launchCashfreeCheckout').mockResolvedValue(undefined);

    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/zones') {
        return Promise.resolve({
          zones: [
            {
              id: ZONE_ID,
              name: 'Ramagiri',
              area_tag: 'Ramagiri',
              delivery_fee_paise: 2500,
              min_order_value_paise: 14900,
              free_delivery_above_paise: 39900,
              est_delivery_min: 30,
              center_lat: 17.0575,
              center_lng: 79.2684,
              radius_m: 5000,
            },
          ],
        });
      }
      if (path === '/customer/me') return Promise.reject(new ApiClientError(401, 'UNAUTHENTICATED', 'Guest'));
      if (path === '/menu') return Promise.resolve(makeMenuResponse());
      throw new Error(`Unexpected GET ${path}`);
    });

    vi.spyOn(apiClient, 'patch').mockResolvedValue({
      session_id: SID_1,
      status: 'CART',
      menu_version: 9,
      lines: [],
      special_instructions: null,
      zone_id: ZONE_ID,
      // Client cart says ₹280, server authoritative pricing says ₹1,620 (> ₹1,500 COD cap!)
      pricing: makePricing(162000, 162000, 0),
      eta_min: 30,
      eta_label: '30 min',
      expires_at: '2026-12-12T23:59:00Z',
    });

    let resolveSlowPrepaid!: (v: unknown) => void;
    let detailsCallCount = 0;

    const postSpy = vi.spyOn(apiClient, 'post').mockImplementation((path) => {
      if (path.endsWith('/details')) {
        detailsCallCount += 1;
        return Promise.resolve({
          status: 'PAYMENT_METHOD',
          zone_id: ZONE_ID,
          area_tag: 'Ramagiri',
          // First entry above COD cap (₹1,620), second entry below COD cap (₹350) + unverified Turnstile path
          pricing: detailsCallCount === 1 ? makePricing(162000) : makePricing(35000),
          cod_unlocked_via_cookie: false,
        });
      }
      if (path.endsWith('/prepaid')) {
        if (postSpy.mock.calls.filter(([p]) => String(p).endsWith('/prepaid')).length === 1) {
          return new Promise((resolve) => {
            resolveSlowPrepaid = resolve;
          });
        }
        return Promise.resolve({
          attempt_id: AID_1,
          gateway_order_id: 'cf-new',
          payment_session_id: 'sess-123',
        });
      }
      if (path.endsWith('/cod')) {
        return Promise.resolve({ status: 'COD_OTP_PENDING' });
      }
      if (path.endsWith('/cod/verify-otp')) {
        return Promise.resolve({ order_id: OID_1, display_code: 'NLG-100', status_token: 'tok-9' });
      }
      if (path === '/customer/logout') {
        return Promise.resolve(undefined);
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    const user = userEvent.setup();
    render(
      <I18nProvider>
        <CustomerCartProvider>
          <CheckoutPage />
        </CustomerCartProvider>
      </I18nProvider>,
    );

    await screen.findByText(/Continue to Payment/i);
    // Server PricingBreakdown overrides ₹280 client subtotal -> ₹1,620 rendered
    expect(screen.getByText(/Total ₹1,620/i)).toBeInTheDocument();
    // Owner 2026-12-15 (BD-08.13): prices include GST, so the customer's bill shows no GST line (the rider's printed bill does)
    expect(screen.queryByText(/^GST\b/)).toBeNull();

    // DPDP unchecked by default & blocks submit
    const dpdpBox = screen.getByRole('checkbox', { name: /I consent to Bangaru Vakili Family Restaurant/i }) as HTMLInputElement;
    expect(dpdpBox.checked).toBe(false);
    const continueBtn = screen.getByRole('button', { name: /Continue to Payment/i });
    expect(continueBtn).toBeDisabled();

    // Fill address & check DPDP -> verifies exact payload
    await user.type(screen.getByPlaceholderText('Ramesh Kumar'), 'Srinivas');
    await user.type(screen.getByPlaceholderText('98480 12345'), '9848012345');
    await user.type(screen.getByPlaceholderText('H.No 4-2-118'), '5-1-22');
    await user.type(screen.getByPlaceholderText('Ramagiri Main Road'), 'Ramagiri Rd');
    await user.type(screen.getByLabelText(/Nearby Landmark/i), 'Opp Clock Tower');
    await user.click(dpdpBox);
    await user.click(continueBtn);

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        `/checkout/sessions/${SID_1}/details`,
        expect.objectContaining({
          dpdp_consent: true,
          dpdp_consent_version: 'v1.0',
        }),
        { staffAuth: false },
      ),
    );

    // Step 2: the cash limit is the Admin's, so the server decides it (adminAmounts.test.tsx, BD-133)
    await screen.findByText(/Step 2 of 2/i);

    // Test double-click mutex + 503 idempotency key reuse on Pay via UPI
    const payBtn = screen.getByRole('button', { name: /Pay via UPI/i });
    fireEvent.click(payBtn);
    fireEvent.click(payBtn);

    await waitFor(() =>
      expect(postSpy.mock.calls.filter(([p]) => String(p).endsWith('/prepaid'))).toHaveLength(1),
    );
    const firstKey = postSpy.mock.calls.find(([p]) => String(p).endsWith('/prepaid'))?.[2]?.idempotencyKey;
    expect(firstKey).toBeTruthy();

    // Resolve first call with retryable 503 GATEWAY_TIMEOUT_RETRY -> next retry MUST reuse identical key
    resolveSlowPrepaid(Promise.reject(new ApiClientError(503, 'GATEWAY_TIMEOUT_RETRY', 'Gateway slow', undefined, true)));
    await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: /Pay via UPI/i }));
    await waitFor(() =>
      expect(postSpy.mock.calls.filter(([p]) => String(p).endsWith('/prepaid'))).toHaveLength(2),
    );
    const secondKey = postSpy.mock.calls.filter(([p]) => String(p).endsWith('/prepaid'))[1]?.[2]?.idempotencyKey;
    expect(secondKey).toBe(firstKey);
    expect(cashfreeSpy).toHaveBeenCalledWith('sess-123');

    // Navigate back to Step 1, enter details again for ₹350 (<= ₹1,500, unverified -> Turnstile + 6-digit OTP)
    await user.click(screen.getByRole('button', { name: 'Back to checkout details' }));
    await user.click(screen.getByRole('button', { name: /Continue to Payment/i }));
    await screen.findByText(/Step 2 of 2/i);

    const codOtpTrigger = await screen.findByRole('button', { name: /Verify & Continue COD/i });
    await waitFor(() => expect(codOtpTrigger).toBeEnabled());
    await user.click(codOtpTrigger);

    await screen.findByText(/Enter the 6-digit code sent on WhatsApp to/i);
    expect(postSpy).toHaveBeenCalledWith(
      `/checkout/sessions/${SID_1}/cod`,
      expect.objectContaining({ menu_version: 9, turnstile_token: 'ts-cod-1' }),
      expect.objectContaining({ idempotent: true, staffAuth: false }),
    );

    // Go back and click A-12 "Not you? Clear saved details" -> scrubs draft, cart, sid & attempt
    await user.click(screen.getByRole('button', { name: 'Back to checkout details' }));
    await user.click(screen.getByRole('button', { name: /Not you\? Clear saved details/i }));

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith('/customer/logout', {}, { staffAuth: false }),
    );
    const clearedCart = JSON.parse(window.localStorage.getItem('bvr_cart_v1') || '{}') as {
      items?: Record<string, unknown>;
    };
    expect(clearedCart.items).toEqual({});
    expect(readCheckoutDraft().phone).toBe('');
    expect(readStoredSessionId()).toBeNull();
    expect(readStoredPaymentAttempt()).toBeNull();
  });

  it('recovers cleanly from ITEM_OUT_OF_STOCK, PRICE_OR_ZONE_CHANGED, and SESSION_EXPIRED on BOTH Prepaid (#7) and COD (#9)', async () => {
    window.history.replaceState({}, '', '/checkout');
    window.localStorage.setItem(
      'bvr_cart_v1',
      JSON.stringify({
        items: {
          [VAR_FULL]: {
            variant_id: VAR_FULL,
            item_id: 'item-1',
            name: 'Chicken Dum Biryani',
            name_te: 'చికెన్ దమ్ బిర్యానీ',
            variant_label: 'Mini',
            variant_label_te: 'మినీ',
            diet_type: 'NON_VEG',
            unit_price_paise: 10000,
            qty: 1,
          },
          'v-2': {
            variant_id: 'v-2',
            item_id: 'item-1',
            name: 'Chicken Dum Biryani',
            name_te: 'చికెన్ దమ్ బిర్యానీ',
            variant_label: 'Half',
            variant_label_te: 'హాఫ్',
            diet_type: 'NON_VEG',
            unit_price_paise: 18000,
            qty: 1,
          },
        },
        special_instructions: '',
      }),
    );
    writeStoredSessionId(SID_1);

    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/zones') {
        return Promise.resolve({
          zones: [
            {
              id: ZONE_ID,
              name: 'Ramagiri',
              area_tag: 'Ramagiri',
              delivery_fee_paise: 0,
              min_order_value_paise: 14900,
              free_delivery_above_paise: 39900,
              est_delivery_min: 30,
              center_lat: 17.0575,
              center_lng: 79.2684,
              radius_m: 5000,
            },
          ],
        });
      }
      if (path === '/customer/me') {
        return Promise.resolve({
          customer_id: 'c-1',
          name: 'Ravi',
          phone_masked: '+91******1111',
          saved_addresses: [
            {
              id: 'a-1',
              label: 'Home',
              house_no: '1-2-3',
              colony_or_street: 'Ramagiri',
              landmark: 'Near Bus Stand',
              area_tag: 'Ramagiri',
              zone_id: ZONE_ID,
            },
          ],
          cod_eligible: true,
        });
      }
      if (path === '/customer/addresses') {
        return Promise.resolve({
          addresses: [
            {
              id: 'a-1',
              label: 'Home',
              house_no: '1-2-3',
              colony_or_street: 'Ramagiri',
              landmark: 'Near Bus Stand',
              area_tag: 'Ramagiri',
              zone_id: ZONE_ID,
            },
          ],
        });
      }
      if (path === '/menu') return Promise.resolve(makeMenuResponse());
      throw new Error(`Unexpected GET ${path}`);
    });

    vi.spyOn(apiClient, 'patch').mockResolvedValue({
      session_id: SID_2,
      status: 'CART',
      menu_version: 10,
      lines: [],
      special_instructions: null,
      zone_id: ZONE_ID,
      pricing: makePricing(32000),
      eta_min: 30,
      eta_label: '30 min',
      expires_at: '2026-12-12T23:59:00Z',
    });

    let prepaidPhase = 0;
    let codPhase = 0;
    const postSpy = vi.spyOn(apiClient, 'post').mockImplementation((path) => {
      if (path === '/checkout/sessions') {
        return Promise.resolve({ session_id: SID_2, menu_version: 10 });
      }
      if (path.endsWith('/details')) {
        return Promise.resolve({
          status: 'PAYMENT_METHOD',
          zone_id: ZONE_ID,
          area_tag: 'Ramagiri',
          pricing: makePricing(32000),
          cod_unlocked_via_cookie: true,
        });
      }
      if (path.endsWith('/prepaid')) {
        prepaidPhase += 1;
        if (prepaidPhase === 1) {
          return Promise.reject(
            new ApiClientError(409, 'ITEM_OUT_OF_STOCK', 'Sold out', { unavailable_variant_ids: [VAR_FULL] }),
          );
        }
        return Promise.reject(new ApiClientError(410, 'SESSION_EXPIRED', 'Session expired'));
      }
      if (path.endsWith('/cod')) {
        codPhase += 1;
        if (codPhase === 1) {
          return Promise.reject(new ApiClientError(409, 'PRICE_OR_ZONE_CHANGED', 'Menu price changed'));
        }
        return Promise.reject(new ApiClientError(410, 'SESSION_EXPIRED', 'Session expired'));
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    const user = userEvent.setup();
    render(
      <I18nProvider>
        <CustomerCartProvider>
          <CheckoutPage />
        </CustomerCartProvider>
      </I18nProvider>,
    );

    await screen.findByText(/Signed in as Ravi/i);
    await user.type(screen.getByPlaceholderText('98480 12345'), '9848012345');
    await user.click(screen.getByRole('checkbox', { name: /I consent to Bangaru Vakili Family Restaurant/i }));

    // 1) Prepaid ITEM_OUT_OF_STOCK returns to Step 1 and surfaces Remove Unavailable Items button
    await user.click(screen.getByRole('button', { name: /Continue to Payment/i }));
    await user.click(await screen.findByRole('button', { name: /Pay via UPI/i }));
    const removeBtn = await screen.findByRole('button', { name: /Remove Unavailable Items/i });
    expect(removeBtn).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Continue to Payment/i })).toBeDisabled();
    await user.click(removeBtn);
    expect(screen.queryByRole('button', { name: /Remove Unavailable Items/i })).not.toBeInTheDocument();

    // 2) Prepaid SESSION_EXPIRED recreates session cleanly via POST /checkout/sessions
    await user.click(screen.getByRole('button', { name: /Continue to Payment/i }));
    await user.click(await screen.findByRole('button', { name: /Pay via UPI/i }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith('/checkout/sessions', {}, { staffAuth: false }));

    // 3) COD PRICE_OR_ZONE_CHANGED refreshes menu prices & returns to Step 1
    await user.click(screen.getByRole('button', { name: /Continue to Payment/i }));
    await user.click(await screen.findByRole('button', { name: /Place COD Order/i }));
    await screen.findByText(/Menu price changed/i);
    expect(screen.getByText(/Step 1 of 2/i)).toBeInTheDocument();

    // 4) COD SESSION_EXPIRED recreates session cleanly
    await user.click(screen.getByRole('button', { name: /Continue to Payment/i }));
    await user.click(await screen.findByRole('button', { name: /Place COD Order/i }));
    await waitFor(() =>
      expect(postSpy.mock.calls.filter(([p]) => p === '/checkout/sessions').length).toBeGreaterThanOrEqual(2),
    );
  });
// Owner sandbox test 2026-12-15: after a failed UPI payment the saved session stays AWAITING_PAYMENT (C1:L176-L177),
  // which the cart route refuses (409 INVALID_STATE_TRANSITION, reason = status). Coming back to /checkout must not
  // strand the customer: a session that can never take cart edits again is dropped for a fresh one.
  it.each(['AWAITING_PAYMENT', 'LOCKED'])(
    'a saved session stuck in %s is replaced by a fresh one on return to /checkout',
    async (stuck) => {
      window.history.replaceState({}, '', '/checkout');
      seedCart(32000, 1);
      writeStoredSessionId(SID_1);
      writeStoredPaymentAttempt({ sid: SID_1, attempt_id: AID_1, gateway_order_id: 'cf-1', menu_version: 9 });

      vi.spyOn(apiClient, 'get').mockImplementation((path) => {
        if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
        if (path === '/zones') return Promise.resolve({ zones: [] });
        if (path === '/customer/me') return Promise.reject(new ApiClientError(401, 'UNAUTHORIZED', 'no session'));
        throw new Error(`Unexpected GET ${path}`);
      });
      const patchSpy = vi.spyOn(apiClient, 'patch').mockImplementation((path) => {
        if (path.includes(SID_1)) {
          return Promise.reject(
            new ApiClientError(409, 'INVALID_STATE_TRANSITION', "This action isn't allowed", { reason: stuck }),
          );
        }
        return Promise.resolve({
          session_id: SID_2, status: 'CART', menu_version: 9, lines: [], special_instructions: null, zone_id: null,
          pricing: makePricing(32000), eta_min: 30, eta_label: '30 min', expires_at: '2099-01-01T00:00:00Z',
        });
      });
      const postSpy = vi.spyOn(apiClient, 'post').mockImplementation((path) => {
        if (path === '/checkout/sessions') return Promise.resolve({ session_id: SID_2, menu_version: 9 });
        throw new Error(`Unexpected POST ${path}`);
      });

      render(
        <I18nProvider>
          <CustomerCartProvider>
            <CheckoutPage />
          </CustomerCartProvider>
        </I18nProvider>,
      );

      await waitFor(() => expect(readStoredSessionId()).toBe(SID_2));
      expect(postSpy).toHaveBeenCalledWith('/checkout/sessions', {}, { staffAuth: false });
      expect(patchSpy).toHaveBeenLastCalledWith(
        `/checkout/sessions/${SID_2}/cart`,
        expect.objectContaining({ items: [{ variant_id: VAR_FULL, qty: 1 }] }),
        { staffAuth: false },
      );
      expect(readStoredPaymentAttempt()).toBeNull(); // the old attempt belongs to the dropped session
      expect(screen.queryByText(/isn't allowed/i)).not.toBeInTheDocument();
    },
  );

  it('a session refused for another reason keeps its id and shows the error (no silent new session)', async () => {
    window.history.replaceState({}, '', '/checkout');
    seedCart(32000, 1);
    writeStoredSessionId(SID_1);
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/zones') return Promise.resolve({ zones: [] });
      if (path === '/customer/me') return Promise.reject(new ApiClientError(401, 'UNAUTHORIZED', 'no session'));
      throw new Error(`Unexpected GET ${path}`);
    });
    vi.spyOn(apiClient, 'patch').mockRejectedValue(
      new ApiClientError(409, 'INVALID_STATE_TRANSITION', "This action isn't allowed", { reason: 'ADDRESS_CHECK' }),
    );
    const postSpy = vi.spyOn(apiClient, 'post');

    render(
      <I18nProvider>
        <CustomerCartProvider>
          <CheckoutPage />
        </CustomerCartProvider>
      </I18nProvider>,
    );

    await screen.findByText(/can no longer be done/i);
    expect(postSpy).not.toHaveBeenCalledWith('/checkout/sessions', {}, { staffAuth: false });
    expect(readStoredSessionId()).toBe(SID_1);
  });

  // Found in production on 2026-12-16: the bill kept the total of the cart before the change.
  it('a cart the server refuses (under the minimum) does not keep the bill of the previous cart', async () => {
    window.history.replaceState({}, '', '/checkout');
    seedCart(10000, 2);
    writeStoredSessionId(SID_1);
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/zones') return Promise.resolve({ zones: [] });
      return Promise.reject(new ApiClientError(401, 'UNAUTHORIZED', 'no session'));
    });
    vi.spyOn(apiClient, 'patch')
      .mockResolvedValueOnce({ session_id: SID_1, menu_version: 9, lines: [], pricing: makePricing(22500, 20000, 2500) })
      .mockRejectedValue(new ApiClientError(422, 'BELOW_MINIMUM_ORDER_VALUE', 'Minimum order value is ₹149.', { minimum_paise: 14900, shortfall_paise: 4900 }));
    render(
      <I18nProvider>
        <CustomerCartProvider>
          <CheckoutPage />
        </CustomerCartProvider>
      </I18nProvider>,
    );
    const bill = await screen.findByRole('region', { name: 'Pricing breakdown' });
    await waitFor(() => expect(bill).toHaveTextContent('Grand Total₹225'));

    fireEvent.click(screen.getByRole('button', { name: 'Decrease Chicken Dum Biryani' }));

    await waitFor(() => expect(bill).toHaveTextContent(/₹49 more/));
    expect(bill).toHaveTextContent('Item Subtotal₹100');
    expect(bill).toHaveTextContent('Grand Total—');
  });
});

// BD-143 (owner 2026-12-19): "extra masala" belongs to one dish; the kitchen slip prints it under that dish
describe('a note for one dish', () => {
  afterEach(() => { vi.restoreAllMocks(); window.localStorage.clear(); });
  it('the customer adds a short note to a dish; it is kept in the cart and sent with that dish only', async () => {
    window.history.replaceState({}, '', '/checkout');
    seedCart(32000, 1);
    writeStoredSessionId(SID_1);
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/zones') return Promise.resolve({ zones: [] });
      return Promise.reject(new ApiClientError(401, 'UNAUTHORIZED', 'no session'));
    });
    const patchSpy = vi.spyOn(apiClient, 'patch').mockResolvedValue({
      session_id: SID_1, status: 'CART', menu_version: 9, lines: [], special_instructions: null, zone_id: null,
      pricing: makePricing(32000), eta_min: 30, eta_label: '30 min', expires_at: '2099-01-01T00:00:00Z',
    });
    const user = userEvent.setup();
    render(<I18nProvider><CustomerCartProvider><CheckoutPage /></CustomerCartProvider></I18nProvider>);

    await user.click(await screen.findByRole('button', { name: 'Add a note for Chicken Dum Biryani' }));
    const box = screen.getByLabelText('Note for Chicken Dum Biryani');
    expect(box).toHaveAttribute('maxLength', '60');
    await user.type(box, 'extra masala');
    await waitFor(() => expect(patchSpy).toHaveBeenLastCalledWith(
      `/checkout/sessions/${SID_1}/cart`, expect.objectContaining({ items: [{ variant_id: VAR_FULL, qty: 1, note: 'extra masala' }] }), { staffAuth: false }));
    const saved = JSON.parse(window.localStorage.getItem('bvr_cart_v1') || '{}') as { items: Record<string, { note?: string }> };
    expect(saved.items[VAR_FULL]!.note).toBe('extra masala');

    // one more of the same dish keeps its note
    await user.click(screen.getByRole('button', { name: /increase|add one|\+/i }));
    await waitFor(() => expect(patchSpy).toHaveBeenLastCalledWith(
      `/checkout/sessions/${SID_1}/cart`, expect.objectContaining({ items: [{ variant_id: VAR_FULL, qty: 2, note: 'extra masala' }] }), { staffAuth: false }));

    // Stryker 2026-12-20 (BD-152): spaces around a note are dropped, and a note of only spaces is no note
    fireEvent.change(box, { target: { value: '  less oil  ' } });
    await waitFor(() => expect(patchSpy).toHaveBeenLastCalledWith(
      `/checkout/sessions/${SID_1}/cart`, expect.objectContaining({ items: [{ variant_id: VAR_FULL, qty: 2, note: 'less oil' }] }), { staffAuth: false }));
    fireEvent.change(box, { target: { value: '   ' } });
    await waitFor(() => expect(patchSpy).toHaveBeenLastCalledWith(
      `/checkout/sessions/${SID_1}/cart`, expect.objectContaining({ items: [{ variant_id: VAR_FULL, qty: 2 }] }), { staffAuth: false }));
  });

  it('a note saved in the cart is shown open when the customer comes back', async () => {
    window.history.replaceState({}, '', '/checkout');
    seedCart(32000, 1);
    const cart = JSON.parse(window.localStorage.getItem('bvr_cart_v1') || '{}') as { items: Record<string, { note?: string }> };
    cart.items[VAR_FULL]!.note = 'no onion';
    window.localStorage.setItem('bvr_cart_v1', JSON.stringify(cart));
    writeStoredSessionId(SID_1);
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/zones') return Promise.resolve({ zones: [] });
      return Promise.reject(new ApiClientError(401, 'UNAUTHORIZED', 'no session'));
    });
    vi.spyOn(apiClient, 'patch').mockResolvedValue({
      session_id: SID_1, status: 'CART', menu_version: 9, lines: [], special_instructions: null, zone_id: null,
      pricing: makePricing(32000), eta_min: 30, eta_label: '30 min', expires_at: '2099-01-01T00:00:00Z',
    });
    render(<I18nProvider><CustomerCartProvider><CheckoutPage /></CustomerCartProvider></I18nProvider>);
    expect(await screen.findByLabelText('Note for Chicken Dum Biryani')).toHaveValue('no onion');
  });
});

// BD-160 (owner 2026-12-21): a dish price cut is for online payment only. The cart shows one "Dish offers (pay
// online)" line and the online total beside the cash Grand Total; without an offer neither line appears.
describe('dish offers in the cart', () => {
  afterEach(() => { vi.restoreAllMocks(); window.localStorage.clear(); });
  const showCart = (summary: Record<string, unknown>) => {
    window.history.replaceState({}, '', '/checkout');
    seedCart(25000, 2);
    writeStoredSessionId(SID_1);
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/zones') return Promise.resolve({ zones: [] });
      return Promise.reject(new ApiClientError(401, 'UNAUTHORIZED', 'no session'));
    });
    vi.spyOn(apiClient, 'patch').mockResolvedValue({ session_id: SID_1, menu_version: 9, lines: [], ...summary });
    render(<I18nProvider><CustomerCartProvider><CheckoutPage /></CustomerCartProvider></I18nProvider>);
    return screen.findByRole('region', { name: 'Pricing breakdown' });
  };

  it('shows the cut and the online total next to the cash total', async () => {
    const bill = await showCart({ pricing: makePricing(50000), online_pricing: { ...makePricing(40000, 50000), offer_discount_paise: 10000 } });
    await waitFor(() => expect(bill).toHaveTextContent('Grand Total₹500'));
    const offers = screen.getByTestId('dish-offers');
    expect(offers).toHaveTextContent('Dish offers (pay online)−₹100');
    expect(offers).toHaveTextContent('Pay online₹400');
  });

  it('no offer, no line', async () => {
    const bill = await showCart({ pricing: makePricing(50000) });
    await waitFor(() => expect(bill).toHaveTextContent('Grand Total₹500'));
    expect(screen.queryByTestId('dish-offers')).toBeNull();
  });
});

// BD-160 (owner answers 1 and 5, 2026-12-21): on the payment step the cut shows as "Dish offers" and the online button
// charges the online total; Cash on Delivery keeps the menu price. Without an offer the payment step has no such line.
describe('dish offers on the payment step', () => {
  afterEach(() => { vi.restoreAllMocks(); window.localStorage.clear(); });
  const zone = { id: ZONE_ID, name: 'Ramagiri', area_tag: 'Ramagiri', delivery_fee_paise: 0, min_order_value_paise: 14900, free_delivery_above_paise: 39900, est_delivery_min: 30, center_lat: 17.0575, center_lng: 79.2684, radius_m: 5000 };
  const address = { id: 'a-1', label: 'Home', house_no: '1-2-3', colony_or_street: 'Ramagiri', landmark: 'Near Bus Stand', area_tag: 'Ramagiri', zone_id: ZONE_ID };
  const toPayment = async (details: Record<string, unknown>) => {
    window.history.replaceState({}, '', '/checkout');
    seedCart(25000, 2);
    writeStoredSessionId(SID_1);
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/zones') return Promise.resolve({ zones: [zone] });
      if (path === '/customer/me') return Promise.resolve({ customer_id: 'c-1', name: 'Ravi', phone_masked: '+91******1111', saved_addresses: [address], cod_eligible: true });
      if (path === '/customer/addresses') return Promise.resolve({ addresses: [address] });
      if (path === '/menu') return Promise.resolve(makeMenuResponse());
      return Promise.reject(new Error(`Unexpected GET ${path}`));
    });
    vi.spyOn(apiClient, 'patch').mockResolvedValue({ session_id: SID_1, status: 'CART', menu_version: 10, lines: [], special_instructions: null, zone_id: ZONE_ID, pricing: makePricing(50000), eta_min: 30, eta_label: '30 min', expires_at: '2026-12-12T23:59:00Z' });
    vi.spyOn(apiClient, 'post').mockImplementation((path) => (String(path).endsWith('/details')
      ? Promise.resolve({ status: 'PAYMENT_METHOD', zone_id: ZONE_ID, area_tag: 'Ramagiri', pricing: makePricing(50000), cod_unlocked_via_cookie: true, ...details })
      : Promise.reject(new Error(`Unexpected POST ${path}`))));
    const user = userEvent.setup();
    render(<I18nProvider><CustomerCartProvider><CheckoutPage /></CustomerCartProvider></I18nProvider>);
    await screen.findByText(/Signed in as Ravi/i);
    await user.type(screen.getByPlaceholderText('98480 12345'), '9848012345');
    await user.click(screen.getByRole('checkbox', { name: /I consent to Bangaru Vakili Family Restaurant/i }));
    await user.click(screen.getByRole('button', { name: /Continue to Payment/i }));
    return screen.findByRole('button', { name: /Pay via UPI/i });
  };

  it('shows "Dish offers −₹100" and the online button charges ₹400; cash stays ₹500', async () => {
    const pay = await toPayment({ online_pricing: { ...makePricing(40000, 50000), offer_discount_paise: 10000 } });
    expect(screen.getByTestId('online-dish-offers')).toHaveTextContent('Dish offers−₹100');
    expect(pay).toHaveTextContent('₹400');
    expect(screen.getByRole('button', { name: /Place COD Order/i })).toBeInTheDocument();
  });

  it('no offer: no line, and the online button charges the cash total', async () => {
    const pay = await toPayment({});
    expect(screen.queryByTestId('online-dish-offers')).toBeNull();
    expect(pay).toHaveTextContent('₹500');
  });
});
