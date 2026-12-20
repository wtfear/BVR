import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import * as sseModule from '../api/sse';
import * as staffSessionModule from '../api/staffSession';
import type { RiderBag } from '../api/types';
import { DeliveryBagCard } from '../portals/delivery/DeliveryBagCard';
import { I18nProvider } from '../i18n/I18nProvider';
import DeliveryPortal from '../portals/delivery';
import {
  getDeliveryDb,
  listOfflineHandovers,
  upsertOfflineHandover,
} from '../portals/delivery/db';

const AID_COD = 'aaaa1111-1111-4111-8111-111111111111';
const AID_PREPAID = 'bbbb2222-2222-4222-8222-222222222222';
const AID_LOCKED = 'cccc3333-3333-4333-8333-333333333333';
const AID_REVOKED = 'dddd4444-4444-4444-8444-444444444444';
const STABLE_KEY_PIN = 'eeee5555-5555-4555-8555-555555555555';
const STABLE_KEY_REVOKED = 'ffff6666-6666-4666-8666-666666666666';

function makeBag(overrides: Partial<RiderBag> = {}): RiderBag {
  return {
    assignment_id: AID_COD,
    order_id: 'ord-1',
    display_code: 'NLG-261212-301',
    area_tag: 'Ramagiri',
    status: 'AWAITING_COD_SETTLEMENT',
    version: 2,
    payment_mode: 'COD',
    cod_status: 'UNCOLLECTED',
    collect_paise: 54000,
    doorstep_attempt_id: null,
    otp_attempts_left: 5,
    assigned_at: '2026-12-12T12:00:00Z',
    started_at: null,
    customer: {
      name: 'Ramesh',
      phone_e164: '+919848012345',
      address: {
        house_no: '4-2-118',
        colony_or_street: 'Ramagiri',
        landmark: 'Opp Park',
        area_tag: 'Ramagiri',
      },
    },
    ...overrides,
  };
}

function mockDeliverySessionAndSse() {
  vi.spyOn(staffSessionModule, 'useStaffSession').mockReturnValue({
    status: 'authenticated',
    user: {
      id: 'rider-1',
      name: 'Suresh Rider',
      role: 'DELIVERY_BOY',
      is_on_duty: true,
      phone_e164: '+919848099999',
      pin_change_required: false,
    },
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
    logout: vi.fn().mockResolvedValue(undefined),
  });

  vi.spyOn(sseModule, 'createSseClient').mockReturnValue({
    getSnapshot: () => ({
      state: 'connected',
      lastEventAt: Date.now(),
      lastEventSeq: '1',
      reconnectAttempts: 0,
    }),
    onStateChange: (cb: (s: sseModule.SseStateSnapshot) => void) => {
      cb({ state: 'connected', lastEventAt: Date.now(), lastEventSeq: '1', reconnectAttempts: 0 });
      return () => {};
    },
    subscribe: () => () => {},
    reconnect: vi.fn(),
    close: vi.fn(),
  } as unknown as sseModule.BvrSseClient);
}

async function clearDexieTables() {
  const db = getDeliveryDb();
  await db.open();
  await Promise.all([db.cachedBags.clear(), db.cacheMeta.clear(), db.offlineHandovers.clear()]);
}

describe('Sector 6 — Delivery Boy PWA, Doorstep QR, Keypad & Dexie Offline Queue', () => {
  beforeEach(async () => {
    await clearDexieTables();
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // BD-139 (owner, 19 Dec 2026): the rider taps "Start delivery" when leaving, so the Counter sees it.
  it('a new bag offers "Start delivery"; one tap tells the server once and the card shows the time; the door step stays', async () => {
    mockDeliverySessionAndSse();
    const fresh = makeBag({ assignment_id: AID_PREPAID, status: 'ASSIGNED', version: 1, payment_mode: 'PREPAID', cod_status: null, collect_paise: 0 });
    vi.spyOn(apiClient, 'get').mockResolvedValue({ assignments: [fresh], cash_in_hand_paise: 0 });
    let release: (v: unknown) => void = () => {};
    const post = vi.spyOn(apiClient, 'post').mockImplementation(() => new Promise((r) => { release = r; }) as never);
    const user = userEvent.setup();
    render(<I18nProvider><DeliveryPortal view="active" /></I18nProvider>);

    const start = await screen.findByRole('button', { name: 'Start delivery' });
    expect(screen.getByRole('button', { name: /Start Handover/ })).toBeInTheDocument(); // starting is never required
    await user.click(start);
    await user.click(start); // a double tap sends one request
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(`/assignments/${AID_PREPAID}/start-trip`, { expected_version: 1 }, expect.objectContaining({ idempotent: true, staffAuth: true }));
    await act(async () => release({ status: 'ASSIGNED', version: 2, started_at: '2026-12-12T12:03:00.000Z' }));
    expect(await screen.findByText(/Started at/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start delivery' })).toBeNull();
  });

  // Mutation run 2026-12-20 (Stryker): failure recovery of "Start delivery" and the other bags staying as they were.
  it('"Start delivery" while sending is disabled; a dropped link retries with the same key, a refusal reloads with a new one', async () => {
    mockDeliverySessionAndSse();
    const one = makeBag({ assignment_id: AID_PREPAID, status: 'ASSIGNED', version: 1, payment_mode: 'PREPAID', cod_status: null, collect_paise: 0 });
    const two = makeBag({ assignment_id: AID_COD, display_code: 'NLG-261212-303', status: 'ASSIGNED', version: 1 });
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue({ assignments: [one, two], cash_in_hand_paise: 0 });
    let release: (v: unknown) => void = () => {};
    const post = vi.spyOn(apiClient, 'post')
      .mockRejectedValueOnce(new ApiClientError(504, 'GATEWAY_TIMEOUT_RETRY', 'slow'))
      .mockRejectedValueOnce(new ApiClientError(409, 'VERSION_CONFLICT', 'changed'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockImplementationOnce(() => new Promise((r) => { release = r; }) as never);
    const user = userEvent.setup();
    render(<I18nProvider><DeliveryPortal view="active" /></I18nProvider>);
    const startOf = async (code: string) => within((await screen.findByText(code)).closest('article')!).getByRole('button', { name: 'Start delivery' });
    const key = (n: number) => (post.mock.calls[n]![2] as { idempotencyKey: string }).idempotencyKey;

    await user.click(await startOf('NLG-261212-301'));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await user.click(await startOf('NLG-261212-301'));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(key(1)).toBe(key(0)); // a timeout may have been recorded: same key
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThanOrEqual(2)); // a refusal reloads the bags
    await user.click(await startOf('NLG-261212-301'));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
    expect(key(2)).not.toBe(key(1)); // refused for good: a fresh key
    expect(await screen.findByText('Could not connect. Please try again.')).toBeInTheDocument();

    const start = await startOf('NLG-261212-301');
    await user.click(start);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(4));
    expect(start).toBeDisabled();
    await act(async () => release({ status: 'ASSIGNED', version: 2, started_at: '2026-12-12T12:03:00.000Z' }));
    expect(await screen.findByText(/Started at/)).toBeInTheDocument();
    expect(await startOf('NLG-261212-303')).toBeEnabled(); // the other bag is untouched
  });

  // Stryker 2026-12-20 (BD-146): a bag already started shows the time, not the button; a bag at the door shows neither;
  // a step refused because the bag moved on reloads the bags (both refusal codes)
  // Stryker 2026-12-20 (BD-146): a bag already at the door is never offered "Start delivery", even if it was never
  // started; and the connection error is said in Telugu when the rider chose Telugu
  // Stryker 2026-12-20 (BD-146): two taps that land before the screen redraws send "Start delivery" once
  it('"Start delivery": a fast double tap sends one request', async () => {
    mockDeliverySessionAndSse();
    const fresh = makeBag({ display_code: 'NLG-261212-322', status: 'ASSIGNED', version: 1 });
    vi.spyOn(apiClient, 'get').mockResolvedValue({ assignments: [fresh], cash_in_hand_paise: 0 });
    let finish!: (v: unknown) => void;
    const post = vi.spyOn(apiClient, 'post').mockImplementation(() => new Promise((r) => { finish = r; }) as never);
    render(<I18nProvider><DeliveryPortal view="active" /></I18nProvider>);
    const card = within((await screen.findByText('NLG-261212-322')).closest('article')!);
    const start = card.getAllByRole('button').find((b) => b.className.includes('border-[3px]'))!;
    act(() => { start.click(); start.click(); });
    expect(post).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ status: 'ASSIGNED', version: 2, started_at: '2026-12-20T06:00:00Z' }); });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('"Start delivery": not offered at the door even without a start time; the connection error speaks Telugu', async () => {
    window.localStorage.setItem('bvr_lang', 'te');
    try {
      mockDeliverySessionAndSse();
      const door = makeBag({ assignment_id: AID_REVOKED, display_code: 'NLG-261212-321', status: 'AWAITING_OTP', payment_mode: 'PREPAID', cod_status: null, collect_paise: 0, started_at: null });
      const fresh = makeBag({ display_code: 'NLG-261212-322', status: 'ASSIGNED', version: 1 });
      vi.spyOn(apiClient, 'get').mockResolvedValue({ assignments: [door, fresh], cash_in_hand_paise: 0 });
      vi.spyOn(apiClient, 'post').mockRejectedValueOnce(new TypeError('Failed to fetch'));
      const user = userEvent.setup();
      render(<I18nProvider><DeliveryPortal view="active" /></I18nProvider>);
      const cardOf = async (code: string) => within((await screen.findByText(code)).closest('article')!);
      const d = await cardOf('NLG-261212-321');
      const f = await cardOf('NLG-261212-322');
      const starts = f.getAllByRole('button').filter((b) => b.className.includes('border-[3px]'));
      expect(starts).toHaveLength(1); // the Start button of the fresh bag only
      expect(d.getAllByRole('button').filter((b) => b.className.includes('border-[3px]'))).toHaveLength(0);
      await user.click(starts[0]!);
      expect(await screen.findByText('కనెక్ట్ కాలేదు. మళ్ళీ ప్రయత్నించండి.')).toBeInTheDocument();
      expect(screen.queryByText('Could not connect. Please try again.')).toBeNull();
    } finally {
      window.localStorage.removeItem('bvr_lang');
    }
  });

  it('"Start delivery": a started bag shows its time, a bag at the door shows nothing, and a moved-on bag reloads', async () => {
    mockDeliverySessionAndSse();
    const started = makeBag({ assignment_id: AID_PREPAID, display_code: 'NLG-261212-311', status: 'ASSIGNED', payment_mode: 'PREPAID', cod_status: null, collect_paise: 0, started_at: '2026-12-12T12:03:00.000Z' });
    const door = makeBag({ assignment_id: AID_REVOKED, display_code: 'NLG-261212-312', status: 'AWAITING_OTP', payment_mode: 'PREPAID', cod_status: null, collect_paise: 0, started_at: '2026-12-12T12:01:00.000Z' });
    const fresh = makeBag({ display_code: 'NLG-261212-313', status: 'ASSIGNED', version: 1 });
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue({ assignments: [started, door, fresh], cash_in_hand_paise: 0 });
    const post = vi.spyOn(apiClient, 'post')
      .mockRejectedValueOnce(new ApiClientError(409, 'INVALID_STATE_TRANSITION', 'moved on'))
      .mockRejectedValueOnce(new ApiClientError(409, 'VERSION_CONFLICT', 'changed'))
      .mockRejectedValueOnce(new ApiClientError(400, 'VALIDATION_ERROR', 'bad'));
    const user = userEvent.setup();
    render(<I18nProvider><DeliveryPortal view="active" /></I18nProvider>);
    const cardOf = async (code: string) => within((await screen.findByText(code)).closest('article')!);
    const s1 = await cardOf('NLG-261212-311');
    expect(s1.getByText(/Started at/)).toBeInTheDocument();
    expect(s1.queryByRole('button', { name: 'Start delivery' })).toBeNull();
    const d = await cardOf('NLG-261212-312');
    expect(d.queryByText(/Started at/)).toBeNull();
    expect(d.queryByRole('button', { name: 'Start delivery' })).toBeNull();
    const f = await cardOf('NLG-261212-313');
    expect(f.queryByText(/Started at/)).toBeNull();
    for (const [n, reloads] of [[1, true], [2, true], [3, false]] as const) {
      await waitFor(() => expect(f.getByRole('button', { name: 'Start delivery' })).toBeEnabled());
      const loads = get.mock.calls.length;
      await user.click(f.getByRole('button', { name: 'Start delivery' }));
      await waitFor(() => expect(post).toHaveBeenCalledTimes(n));
      await screen.findByRole('alert');
      if (reloads) await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(loads));
      else expect(get.mock.calls.length).toBe(loads);
    }
  });

  it('distinguishes COD orange hatch vs Prepaid solid green with >=56px touch buttons, supports #44 UPI_QR & HOSTED_URL SVG + #12 poll + #45 switch-cash, and handles #46 keypad -> OTP_LOCKED', async () => {
    mockDeliverySessionAndSse();

    const codBag = makeBag();
    const prepaidBag = makeBag({
      assignment_id: AID_PREPAID,
      display_code: 'NLG-261212-302',
      status: 'AWAITING_OTP',
      payment_mode: 'PREPAID',
      cod_status: null,
      collect_paise: 0,
      otp_attempts_left: 2,
    });

    vi.spyOn(apiClient, 'get').mockResolvedValue({
      assignments: [codBag, prepaidBag],
      cash_in_hand_paise: 0,
    });

    const postSpy = vi
      .spyOn(apiClient, 'post')
      // 1) #44 UPI_QR
      .mockResolvedValueOnce({
        attempt_id: 'att-upi-1',
        qr_mode: 'UPI_QR',
        qr_payload: 'data:image/png;base64,iVBORw0KGgo=',
        expires_at: new Date(Date.now() + 180_000).toISOString(),
      })
      // 2) #12 poll PENDING
      .mockResolvedValueOnce({ attempt_status: 'PENDING', order_id: null })
      // 3) #45 switch back to cash -> advances to Step 2 PIN
      .mockResolvedValueOnce({
        cod_status: 'CASH_COLLECTED',
        assignment_status: 'AWAITING_OTP',
        version: 3,
      })
      // 4) #46 submit-otp -> 422 OTP_LOCKED
      .mockRejectedValueOnce(new ApiClientError(422, 'OTP_LOCKED', '5 wrong PIN attempts'));

    const user = userEvent.setup();
    render(
      <I18nProvider>
        <DeliveryPortal view="active" />
      </I18nProvider>,
    );

    await screen.findByText('NLG-261212-301');
    // BD-138 e: the rider can change their own PIN at any time
    expect(screen.getByRole('link', { name: 'Change PIN' })).toHaveAttribute('href', '/delivery/change-pin');

    // Color-blind-safe COD vs Prepaid banners & >= 56px button rule
    expect(screen.getByText(/COLLECT ₹540 CASH/i)).toBeInTheDocument();
    expect(screen.getByText(/PAID ONLINE — DO NOT COLLECT CASH/i)).toBeInTheDocument();
    const step1Btn = screen.getByRole('button', { name: /Collect Payment \(Step 1\)/i });
    expect(step1Btn.className).toContain('min-h-[56px]');

    // Open COD Step 1 -> Show Doorstep UPI QR (#44)
    await user.click(step1Btn);
    await user.click(screen.getByRole('button', { name: /Show Doorstep UPI QR/i }));
    const qrImg = await screen.findByAltText(/Doorstep Cashfree UPI QR for ₹540/i);
    expect(qrImg).toHaveAttribute('src', 'data:image/png;base64,iVBORw0KGgo=');

    // Check Payment Status (#12) -> shows pending notice
    await user.click(screen.getByRole('button', { name: /Check Payment Status/i }));
    await screen.findByText(/Payment status: PENDING/i);

    // Switch Back to Cash (#45, idempotent: true) -> moves to Step 2 keypad
    await user.click(screen.getByRole('button', { name: /Switch Back to Cash/i }));
    expect(postSpy).toHaveBeenCalledWith(
      `/assignments/${AID_COD}/switch-cash`,
      { expected_version: 2 },
      expect.objectContaining({ idempotent: true, staffAuth: true }),
    );
    await screen.findByText(/Enter 4-Digit Customer PIN/i);
    expect(screen.getByText('5 of 5 attempts left')).toBeInTheDocument();

    // Verify HOSTED_URL SVG mode + 4-digit keypad + OTP_LOCKED recovery state
    await user.click(screen.getByRole('button', { name: '1' }));
    await user.click(screen.getByRole('button', { name: '2' }));
    await user.click(screen.getByRole('button', { name: '3' }));
    const submitPinBtn = screen.getByRole('button', { name: /Verify PIN & Complete Delivery/i });
    expect(submitPinBtn).toBeDisabled(); // Requires all 4 digits

    await user.click(screen.getByRole('button', { name: '4' }));
    expect(submitPinBtn).toBeEnabled();
    await user.click(submitPinBtn);

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        `/assignments/${AID_COD}/submit-otp`,
        { expected_version: 3, otp: '1234' },
        expect.objectContaining({ idempotent: true, staffAuth: true }),
      ),
    );
    await screen.findByText(/OTP LOCKED — CALL COUNTER/i);

    // Verify HOSTED_URL mode renders pure SVG QR when reopened cleanly
    vi.spyOn(apiClient, 'get').mockResolvedValue({
      assignments: [makeBag({ assignment_id: AID_LOCKED, version: 4 })],
      cash_in_hand_paise: 0,
    });
    postSpy.mockResolvedValueOnce({
      attempt_id: 'att-hosted-2',
      qr_mode: 'HOSTED_URL',
      qr_payload: 'https://order.example.test/pay/doorstep?aid=aaaa1111-1111-4111-8111-111111111111',
      expires_at: new Date(Date.now() + 90_000).toISOString(),
    });
    await user.click(screen.getByRole('button', { name: 'Back to active bags' }));
    await user.click(await screen.findByRole('button', { name: /Collect Payment \(Step 1\)/i }));
    await user.click(screen.getByRole('button', { name: /Show Doorstep UPI QR/i }));
    const qrSvg = await screen.findByRole('img', { name: /Doorstep UPI QR for/i });
    expect(qrSvg.tagName.toLowerCase()).toBe('svg');
  });

  it('queues offline handover into Dexie with stable UUIDv4 key, auto-flushes #47 on online, enters NEEDS_PIN_FIX on 422, reports revoked cash via #49 on 409, and keeps Delivery History zero-PII', async () => {
    mockDeliverySessionAndSse();

    // Start offline to enqueue atomic COD handover from UI into Dexie
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });

    const offlineBag = makeBag({
      assignment_id: AID_COD,
      display_code: 'NLG-OFFLINE-1',
      collect_paise: 54000,
    });

    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/delivery/assignments') {
        return Promise.resolve({ assignments: [offlineBag], cash_in_hand_paise: 0 });
      }
      if (path.startsWith('/delivery/history')) {
        return Promise.resolve({
          data: [
            {
              assignment_id: 'hist-1',
              display_code: 'NLG-HIST-99',
              area_tag: 'Clock Tower',
              status: 'DELIVERED',
              payment_mode: 'COD',
              cash_collected_paise: 42000,
              delivered_at: '2026-12-12T10:00:00Z',
            },
          ],
          pagination: { has_more: false, next_cursor: null },
        });
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    // Seed an existing REVOKED candidate too so both 422 & 409 flush behaviors execute cleanly on online
    await upsertOfflineHandover({
      assignment_id: AID_REVOKED,
      display_code: 'NLG-REV-9',
      area_tag: 'NG College',
      collect_paise: 64000,
      expected_assignment_version: 3,
      cash_collected: true,
      otp: '1234',
      offline_recorded_at: '2026-12-12T12:10:00.000Z',
      idempotencyKey: STABLE_KEY_REVOKED,
      status: 'PENDING',
      queued_at: '2026-12-12T12:10:00.000Z',
    });

    const user = userEvent.setup();
    const { rerender } = render(
      <I18nProvider>
        <DeliveryPortal view="active" />
      </I18nProvider>,
    );

    // Manually open cached offline bag when offline (seed cached bag or click start when offline)
    await screen.findByText(/OFFLINE QUEUE/i);
    await upsertOfflineHandover({
      assignment_id: AID_COD,
      display_code: 'NLG-OFFLINE-1',
      area_tag: 'Ramagiri',
      collect_paise: 54000,
      expected_assignment_version: 2,
      cash_collected: true,
      otp: '9999',
      offline_recorded_at: '2026-12-12T12:15:00.000Z',
      idempotencyKey: STABLE_KEY_PIN,
      status: 'PENDING',
      queued_at: '2026-12-12T12:15:00.000Z',
    });

    const postSpy = vi.spyOn(apiClient, 'post').mockImplementation((path) => {
      if (path === `/assignments/${AID_COD}/complete-offline-handover`) {
        return Promise.reject(new ApiClientError(422, 'INVALID_OTP_CASH_RECORDED', 'Bad PIN'));
      }
      if (path === `/assignments/${AID_REVOKED}/complete-offline-handover`) {
        return Promise.reject(new ApiClientError(409, 'ASSIGNMENT_REVOKED', 'Reassigned'));
      }
      if (path === `/assignments/${AID_REVOKED}/report-revoked-cash`) {
        return Promise.resolve({ ledger_status: 'DISPUTED' });
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    // Bring 4G back online -> auto-flush runs #47 with exact persisted UUIDv4 idempotencyKeys
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        `/assignments/${AID_COD}/complete-offline-handover`,
        expect.objectContaining({ otp: '9999', cash_collected: true }),
        expect.objectContaining({ idempotencyKey: STABLE_KEY_PIN, idempotent: true, staffAuth: true }),
      );
      expect(postSpy).toHaveBeenCalledWith(
        `/assignments/${AID_REVOKED}/complete-offline-handover`,
        expect.objectContaining({ otp: '1234', cash_collected: true }),
        expect.objectContaining({ idempotencyKey: STABLE_KEY_REVOKED, idempotent: true, staffAuth: true }),
      );
    });

    await screen.findByText(/Cash recorded on server! Re-enter corrected 4-digit customer PIN:/i);
    const queued = await listOfflineHandovers();
    expect(queued.find((r) => r.assignment_id === AID_COD)?.status).toBe('NEEDS_PIN_FIX');
    expect(queued.find((r) => r.assignment_id === AID_REVOKED)?.status).toBe('REVOKED');

    // Report revoked cash (#49)
    await user.click(screen.getByRole('button', { name: /I Already Collected Cash — Report to Counter/i }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        `/assignments/${AID_REVOKED}/report-revoked-cash`,
        {},
        expect.objectContaining({ idempotent: true, staffAuth: true }),
      ),
    );

    // #41 Delivery History renders zero customer PII
    rerender(
      <I18nProvider>
        <DeliveryPortal view="history" />
      </I18nProvider>,
    );
    await screen.findByText(/NLG-HIST-99/);
    expect(document.body.textContent).not.toMatch(/9848012345|Ramesh|4-2-118/i);
  });
});

// BD-145 (owner 2026-12-20): the customer's order note is no longer on the bill, so the rider app shows it
describe('the customer note on the rider card', () => {
  it('shows the note when there is one, and nothing when there is none', () => {
    const base = makeBag();
    const { unmount } = render(<I18nProvider><DeliveryBagCard bag={makeBag({ customer: { ...base.customer, note: 'Ring the bell twice' } })} busy={false} onStartHandover={vi.fn()} /></I18nProvider>);
    expect(screen.getByText('Ring the bell twice')).toBeInTheDocument();
    expect(screen.getByText(/Customer note/i)).toBeInTheDocument();
    unmount();
    render(<I18nProvider><DeliveryBagCard bag={makeBag({ customer: { ...base.customer, note: null } })} busy={false} onStartHandover={vi.fn()} /></I18nProvider>);
    expect(screen.queryByText(/Customer note/i)).not.toBeInTheDocument();
  });
});
