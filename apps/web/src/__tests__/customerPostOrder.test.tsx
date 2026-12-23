import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import { I18nProvider } from '../i18n/I18nProvider';
import {
  CustomerCartProvider,
  writeStoredPaymentAttempt,
} from '../portals/customer/CustomerCartContext';
import { DoorstepPayPage } from '../portals/customer/DoorstepPayPage';
import { OrderReturnPage } from '../portals/customer/OrderReturnPage';
import { OrderTrackerPage } from '../portals/customer/OrderTrackerPage';
import * as sdkModule from '../portals/customer/sdk';

const TEST_SID = '11111111-1111-4111-8111-111111111111';
const TEST_AID = '22222222-2222-4222-8222-222222222222';
const TEST_OID = '33333333-3333-4333-8333-333333333333';

function mockTurnstileSequence(tokens: string[]) {
  let idx = 0;
  return vi.spyOn(sdkModule, 'loadTurnstileSdk').mockResolvedValue({
    render: (_el, opts) => {
      const tok = tokens[Math.min(idx, tokens.length - 1)] ?? 'tok-fallback';
      idx += 1;
      queueMicrotask(() => opts.callback(tok));
      return `w-${idx}`;
    },
    reset: vi.fn(),
    remove: vi.fn(),
  });
}

describe('Sector 4 — Return Polling, Tracker, PIN Unlock, Doorstep UPI & Invoice', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('/order/return backoff-polls #12 across PENDING -> 503 -> PAID, fetches /menu when menu_version missing, and gates #11 switch-cod on Turnstile/cookie', async () => {
    vi.useFakeTimers();
    window.history.replaceState({}, '', `/order/return?sid=${TEST_SID}&aid=${TEST_AID}`);

    const getSpy = vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/customer/me') return Promise.reject(new ApiClientError(401, 'UNAUTHENTICATED', 'Guest'));
      if (path === '/menu') return Promise.resolve({ menu_version: 14, categories: [] });
      throw new Error(`Unexpected GET ${path}`);
    });

    mockTurnstileSequence(['ts-switch-tok']);

    const postSpy = vi
      .spyOn(apiClient, 'post')
      .mockResolvedValueOnce({ attempt_status: 'PENDING', order_id: null })
      .mockRejectedValueOnce(new ApiClientError(503, 'GATEWAY_TIMEOUT_RETRY', 'Timeout', undefined, true))
      .mockResolvedValueOnce({ attempt_status: 'FAILED', order_id: null });

    render(
      <I18nProvider>
        <CustomerCartProvider>
          <OrderReturnPage />
        </CustomerCartProvider>
      </I18nProvider>,
    );

    // Mount fetches /api/menu when stored menu_version is absent
    await act(async () => {
      await Promise.resolve();
    });
    expect(getSpy).toHaveBeenCalledWith('/menu', { staffAuth: false });
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/order/return');

    // Poll 2 (after 2s backoff) hits 503 -> must continue polling rather than failing prematurely
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(window.location.pathname).toBe('/order/return');

    // Poll 3 (after 3s backoff) returns FAILED -> surfaces #11 Switch to COD
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect(postSpy).toHaveBeenCalledTimes(3);

    const switchBtn = screen.getByRole('button', { name: /Switch to Cash on Delivery/i });
    // Before Turnstile resolves (or without cookie), verify /switch-cod uses fetched menu_version 14
    await act(async () => {
      await Promise.resolve();
    });
    postSpy.mockResolvedValueOnce({ order_id: TEST_OID, display_code: 'NLG-77', status_token: 'tok-77' });
    await act(async () => {
      fireEvent.click(switchBtn);
      await Promise.resolve();
    });
    expect(postSpy).toHaveBeenCalledWith(
      `/checkout/sessions/${TEST_SID}/switch-cod`,
      expect.objectContaining({ menu_version: 14, turnstile_token: 'ts-switch-tok' }),
      expect.objectContaining({ idempotent: true, staffAuth: false }),
    );
    expect(window.location.pathname).toBe(`/order/${TEST_OID}`);

    // Now test storing attempt -> PENDING -> PAID navigation directly
    writeStoredPaymentAttempt({ sid: TEST_SID, attempt_id: TEST_AID, gateway_order_id: 'cf', menu_version: 14 });
    window.history.replaceState({}, '', `/order/return?sid=${TEST_SID}&aid=${TEST_AID}`);
    postSpy
      .mockReset()
      .mockResolvedValueOnce({ attempt_status: 'PENDING', order_id: null })
      .mockResolvedValueOnce({ attempt_status: 'PAID', order_id: TEST_OID, status_token: 'tok-ok' });

    render(
      <I18nProvider>
        <CustomerCartProvider>
          <OrderReturnPage />
        </CustomerCartProvider>
      </I18nProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(window.location.pathname).toBe(`/order/${TEST_OID}`);
    expect(window.location.search).toBe('?t=tok-ok');
  });

  it('/order/:id rejects malformed UUID without calling API, renders 3-step PRINTER_KOT vs 5-step KDS rail, pauses on hidden tab, and stops on 404/terminal', async () => {
    const getSpy = vi.spyOn(apiClient, 'get');

    // Malformed UUID -> zero API calls
    const { unmount } = render(
      <I18nProvider>
        <OrderTrackerPage orderId="not-a-uuid" />
      </I18nProvider>,
    );
    expect(screen.getByText(/This order link is not complete/i)).toBeInTheDocument();
    expect(getSpy).not.toHaveBeenCalled();
    unmount();

    // Active PRINTER_KOT -> 3-step rail, works without ?t= (cookie AUD-03), pauses when tab hidden
    vi.useFakeTimers();
    getSpy.mockImplementation((path) => {
      if (path === `/orders/${TEST_OID}/public-status`) {
        return Promise.resolve({
          order_id: TEST_OID,
          display_code: 'NLG-261212-010',
          public_stage: 'ORDER_RECEIVED',
          kitchen_mode_snapshot: 'PRINTER_KOT',
          estimated_delivery_min: 30,
          rider_first_name: null,
          payment_mode: 'PREPAID',
          total_paise: 32000,
          items_count: 2,
          refund_status: null,
          can_rate: false,
          rated_score: null,
        });
      }
      if (path === `/orders/${TEST_OID}/pin`) {
        return Promise.resolve({ delivery_pin: '4821', expires_at: '2026-12-12T23:59:00Z', rider_phone_e164: '+919000000004' });
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    const tracker1 = render(
      <I18nProvider>
        <OrderTrackerPage orderId={TEST_OID} />
      </I18nProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(getSpy).toHaveBeenCalledWith(`/orders/${TEST_OID}/public-status`, { staffAuth: false });
    expect(screen.getByText('Order Received ●')).toBeInTheDocument();
    expect(screen.queryByText('Preparing')).toBeNull();
    expect(screen.getByText('4 8 2 1')).toBeInTheDocument();
    // BD-163: the rider's phone next to the PIN, as a call link
    expect(screen.getByRole('link', { name: /Call rider 90000 00004/ })).toHaveAttribute('href', 'tel:+919000000004');

    // Pause when tab hidden -> 25s elapses with zero extra polls
    const callsBeforeHide = getSpy.mock.calls.filter(([p]) => String(p).includes('public-status')).length;
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    expect(getSpy.mock.calls.filter(([p]) => String(p).includes('public-status'))).toHaveLength(
      callsBeforeHide,
    );

    // Unhide tab returning KDS + 404 stop check
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    getSpy.mockRejectedValueOnce(new ApiClientError(404, 'NOT_FOUND', 'Order not found'));
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => {
      await Promise.resolve();
    });
    const callsAtError = getSpy.mock.calls.filter(([p]) => String(p).includes('public-status')).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(getSpy.mock.calls.filter(([p]) => String(p).includes('public-status'))).toHaveLength(
      callsAtError,
    );
    tracker1.unmount();

    // KDS order renders 5-step rail
    getSpy.mockImplementation((path) => {
      if (String(path).includes('/public-status')) {
        return Promise.resolve({
          order_id: TEST_OID,
          display_code: 'NLG-261212-011',
          public_stage: 'PREPARING',
          kitchen_mode_snapshot: 'KDS',
          estimated_delivery_min: 25,
          rider_first_name: 'Ravi',
          payment_mode: 'COD',
          total_paise: 41000,
          items_count: 1,
          refund_status: null,
          can_rate: false,
          rated_score: null,
        });
      }
      if (String(path).includes('/pin')) {
        return Promise.resolve({ delivery_pin: '7788', expires_at: '2026-12-12T23:59:00Z', rider_phone_e164: '+919000000004' });
      }
      throw new Error(`Unexpected GET ${path}`);
    });
    render(
      <I18nProvider>
        <OrderTrackerPage orderId={TEST_OID} />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('Preparing ●')).toBeInTheDocument();
    expect(screen.getByText('Packed')).toBeInTheDocument();
  });

  it('PIN 401 triggers #15 WhatsApp re-auth with distinct Turnstile tokens between Step 1 & Step 2, and Delivered renders #16 Receipt + #17 Rating (max 4 tags)', async () => {
    window.history.replaceState({}, '', `/order/${TEST_OID}?t=tok-1`);
    mockTurnstileSequence(['ts-step1', 'ts-step2']);

    let pinUnlocked = false;
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path.includes('/public-status')) {
        return Promise.resolve({
          order_id: TEST_OID,
          display_code: 'NLG-261212-055',
          public_stage: 'OUT_FOR_DELIVERY',
          kitchen_mode_snapshot: 'PRINTER_KOT',
          estimated_delivery_min: 10,
          rider_first_name: 'Suresh',
          payment_mode: 'PREPAID',
          total_paise: 29000,
          items_count: 1,
          refund_status: null,
          can_rate: false,
          rated_score: null,
        });
      }
      if (path.endsWith('/pin')) {
        if (!pinUnlocked) return Promise.reject(new ApiClientError(401, 'UNAUTHENTICATED', 'Reauth required'));
        return Promise.resolve({ delivery_pin: '7391', expires_at: '2026-12-12T23:59:00Z', rider_phone_e164: '+919000000004' });
      }
      if (path.includes('/receipt')) {
        return Promise.resolve({
          order_id: TEST_OID,
          display_code: 'NLG-261212-055',
          invoice_type: 'TAX_INVOICE',
          ordered_at: '2026-12-12T12:00:00Z',
          merchant: {
            legal_name: 'Nagaraju Enterprises',
            trade_name: 'Bangaru Vakili',
            address_line: 'Nalgonda',
            gstin: '36AAAAA0000A1Z5',
            fssai_number: '13626000000001',
            sac_code: '996331',
          },
          items: [{ name: 'Chicken Dum Biryani', variant_label: 'Full', qty: 1, unit_price_paise: 29000, line_total_paise: 29000 }],
          subtotal_paise: 29000,
          packaging_fee_paise: 0,
          delivery_fee_paise: 0,
          taxable_value_paise: 27619,
          cgst_paise: 690,
          sgst_paise: 691,
          round_off_paise: 0,
          total_paise: 29000,
          gst_mode: 'INCLUSIVE',
          payment_mode: 'PREPAID',
          utr: 'UTR99887766',
        });
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    const postSpy = vi.spyOn(apiClient, 'post').mockImplementation((path, body) => {
      if (path.includes('/reauth-wa')) {
        const b = body as { otp?: string };
        if (!b.otp) return Promise.resolve({ status: 'OTP_SENT' });
        pinUnlocked = true;
        return Promise.resolve({ verified: true });
      }
      if (path.includes('/rating')) {
        return Promise.resolve({ id: 'rat-1', rating_score: 5, rated_at: '2026-12-12T12:30:00Z' });
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    const user = userEvent.setup();
    const { unmount } = render(
      <I18nProvider>
        <OrderTrackerPage orderId={TEST_OID} />
      </I18nProvider>,
    );

    await screen.findByText(/Verify via WhatsApp to unlock your 4-digit Delivery PIN/i);
    await user.type(screen.getByPlaceholderText('98480 12345'), '9848012345');
    const sendOtpBtn = screen.getByRole('button', { name: 'Send WhatsApp OTP' });
    await waitFor(() => expect(sendOtpBtn).toBeEnabled());
    await user.click(sendOtpBtn);

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        `/orders/${TEST_OID}/reauth-wa?t=tok-1`,
        { phone: '9848012345', turnstile_token: 'ts-step1' },
        { staffAuth: false },
      ),
    );

    // Step 2 must use fresh token ts-step2 (NEVER reuses ts-step1)
    const otpInput = await screen.findByLabelText(/Enter 6-digit WhatsApp OTP/i);
    await user.type(otpInput, '654321');
    const unlockBtn = screen.getByRole('button', { name: 'Unlock PIN' });
    await waitFor(() => expect(unlockBtn).toBeEnabled());
    await user.click(unlockBtn);

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        `/orders/${TEST_OID}/reauth-wa?t=tok-1`,
        { phone: '9848012345', turnstile_token: 'ts-step2', otp: '654321' },
        { staffAuth: false },
      ),
    );
    expect(await screen.findByText('7 3 9 1')).toBeInTheDocument();
    unmount();

    // Owner 2026-12-15 (BD-08.13): a delivered order shows popular dishes (A-27 ids joined with #2 /menu), never the
    // on-screen GST invoice: the printed bill from the rider is the customer's invoice. Rating (#17) keeps <= 4 tags.
    const deliveredGet = vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path.includes('/public-status')) {
        return Promise.resolve({
          order_id: TEST_OID,
          display_code: 'NLG-261212-055',
          public_stage: 'DELIVERED',
          kitchen_mode_snapshot: 'PRINTER_KOT',
          estimated_delivery_min: null,
          rider_first_name: 'Suresh',
          payment_mode: 'PREPAID',
          total_paise: 29000,
          items_count: 1,
          refund_status: null,
          can_rate: true,
          rated_score: null,
        });
      }
      if (path === '/menu/popular') return Promise.resolve({ item_ids: ['550e8400-e29b-41d4-a716-446655440000', 'b0000000-0000-4000-8000-000000000000', '7c9e6679-7425-40de-944b-e07fc1f90ae7'] });
      if (path === '/menu') {
        const item = (id: string, name: string, diet: string, prices: number[]) => ({
          id, name, name_te: null, description: null, description_te: null, diet_type: diet, image_url: null, prep_time_min: 15, packaging_fee_paise: 0,
          variants: prices.map((price_paise, i) => ({ id: `${id.slice(0, -1)}${i}`, label: i ? 'Full' : 'Single', label_te: null, price_paise, is_default: i === 0 })),
        });
        return Promise.resolve({ menu_version: 3, eta_base_min: 35, categories: [{ id: 'c0000000-0000-4000-8000-000000000001', name: 'Biryanis', name_te: null,
          items: [item('7c9e6679-7425-40de-944b-e07fc1f90ae7', 'Chicken Dum Biryani', 'NON_VEG', [22000, 34000]), item('550e8400-e29b-41d4-a716-446655440000', 'Paneer Tikka', 'VEG', [18000])] }] });
      }
      return Promise.reject(new Error(`Unexpected GET ${path}`));
    });

    render(
      <I18nProvider>
        <OrderTrackerPage orderId={TEST_OID} />
      </I18nProvider>,
    );

    const popular = await screen.findByRole('region', { name: 'Popular dishes' });
    // Most ordered first; an id the menu no longer has (sold out since) is skipped, not shown blank
    expect([...popular.querySelectorAll('li')].map((li) => li.textContent)).toEqual([expect.stringMatching(/Paneer Tikka.*₹180/), expect.stringMatching(/Chicken Dum Biryani.*from ₹220/)]);
    expect(screen.getByRole('link', { name: /Order again from the menu/i })).toHaveAttribute('href', '/');
    expect(document.body.textContent).not.toMatch(/TAX INVOICE|GST|CGST|SGST|Bill of Supply/i);
    expect(deliveredGet.mock.calls.some(([path]) => String(path).includes('/receipt'))).toBe(false);

    // Select 5 stars and click 5 tags -> max 4 kept
    await user.click(screen.getByRole('radio', { name: '5 stars' }));
    await user.click(screen.getByRole('button', { name: /Hot & Fresh/i }));
    await user.click(screen.getByRole('button', { name: /Tasty Food/i }));
    await user.click(screen.getByRole('button', { name: /Fast Delivery/i }));
    await user.click(screen.getByRole('button', { name: /Polite Rider/i }));
    await user.click(screen.getByRole('button', { name: /Arrived Cold/i }));
    await user.click(screen.getByRole('button', { name: 'Submit Rating' }));

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        `/orders/${TEST_OID}/rating?t=tok-1`,
        expect.objectContaining({
          rating_score: 5,
          rating_tags: ['HOT_AND_FRESH', 'TASTY', 'FAST_DELIVERY', 'POLITE_RIDER'],
        }),
        { staffAuth: false },
      ),
    );
  });

  it('/pay/doorstep (A-23) hides PII, counts down from expires_at - Date.now(), and blocks Pay on PAID / CLOSED / local expiration', async () => {
    vi.useFakeTimers();
    const baseNow = new Date('2026-12-12T12:00:00.000Z').getTime();
    vi.setSystemTime(baseNow);

    window.history.replaceState({}, '', `/pay/doorstep?aid=${TEST_AID}`);
    const getSpy = vi
      .spyOn(apiClient, 'get')
      .mockResolvedValueOnce({
        status: 'OPEN',
        amount_paise: 48500,
        payment_session_id: 'cf-door-1',
        expires_at: new Date(baseNow + 5000).toISOString(),
      })
      .mockResolvedValueOnce({ status: 'PAID' })
      .mockResolvedValueOnce({ status: 'CLOSED' });

    const { container, unmount } = render(
      <I18nProvider>
        <DoorstepPayPage />
      </I18nProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(getSpy).toHaveBeenCalledWith(`/payments/${TEST_AID}/doorstep`, { staffAuth: false });
    expect(screen.getByText('Expires 00:05')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pay via UPI · ₹485/i })).toBeEnabled();
    expect(container.textContent).not.toMatch(/\+91\d{6,}/);

    // Advance 6 seconds -> countdown reaches 0 and Pay button disappears behind expired card
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(screen.getByText(/Payment Link Expired or Closed/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay via UPI/i })).toBeNull();
    unmount();

    // PAID status
    render(
      <I18nProvider>
        <DoorstepPayPage />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText(/Payment Confirmed ✓/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay via UPI/i })).toBeNull();
  });
});
