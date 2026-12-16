import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import * as sseModule from '../api/sse';
import * as staffSessionModule from '../api/staffSession';
import type { OrderDetail, SseEventType, SsePayload } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import CounterPortal from '../portals/counter';

function makeOrder(overrides: Partial<OrderDetail> = {}): OrderDetail {
  return {
    id: 'ord-ct-1',
    display_code: 'NLG-261212-101',
    area_tag: 'Ramagiri',
    status: 'KOT_PREPARING',
    version: 3,
    kitchen_mode_snapshot: 'PRINTER_KOT',
    kot_emergency_flagged: false,
    created_at: '2026-12-12T12:00:00Z',
    updated_at: '2026-12-12T12:01:00Z',
    kot_printed_at: '2026-12-12T12:00:10Z',
    kds_cancel_acked_at: null,
    special_instructions: null,
    items: [
      {
        name: 'Chicken Dum Biryani',
        name_te: 'చికెన్ దమ్ బిర్యానీ',
        variant_label: 'Full',
        variant_label_te: 'ఫుల్',
        diet_type: 'NON_VEG',
        qty: 1,
        unit_price_paise: 29000,
        line_total_paise: 29000,
      },
    ],
    exception_reasons: [],
    payment_mode: 'PREPAID',
    delivered_at: null,
    failure_fault_class: null,
    refund_eligibility: null,
    customer: {
      name: 'Ramesh',
      phone_e164: '+919848012345',
      address: { house_no: '4-2-10', landmark: 'Shivaji Statue' },
    },
    pricing: {
      subtotal_paise: 29000,
      packaging_fee_paise: 0,
      delivery_fee_paise: 2500,
      taxable_value_paise: 30000,
      cgst_paise: 750,
      sgst_paise: 750,
      round_off_paise: 0,
      total_paise: 31500,
      gst_mode: 'INCLUSIVE',
    },
    assignment: null,
    cod: null,
    refund: null,
    print_jobs: [],
    ...overrides,
  };
}

function createControllableSse() {
  const listeners = new Map<SseEventType, Set<(p: unknown, meta: { eventId: string | null; receivedAt: number }) => void>>();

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
    subscribe: <T extends SseEventType>(eventType: T, fn: sseModule.SseEventListener<T>) => {
      let set = listeners.get(eventType);
      if (!set) {
        set = new Set();
        listeners.set(eventType, set);
      }
      set.add(fn as (p: unknown, meta: { eventId: string | null; receivedAt: number }) => void);
      return () => {
        set?.delete(fn as (p: unknown, meta: { eventId: string | null; receivedAt: number }) => void);
      };
    },
    reconnect: vi.fn(),
    close: vi.fn(),
  } as unknown as sseModule.BvrSseClient);

  return {
    emit<T extends SseEventType>(eventType: T, payload: SsePayload<T>) {
      const fns = listeners.get(eventType);
      if (!fns) return;
      for (const fn of fns) {
        fn(payload, { eventId: '10', receivedAt: Date.now() });
      }
    },
  };
}

function mockCounterSession() {
  vi.spyOn(staffSessionModule, 'useStaffSession').mockReturnValue({
    status: 'authenticated',
    user: {
      id: 'ct-1',
      name: 'ST-13 Counter',
      role: 'COUNTER',
      is_on_duty: true,
      phone_e164: '+910000000013',
      pin_change_required: false,
    },
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
    logout: vi.fn().mockResolvedValue(undefined),
  });
}

describe('Sector 5 — Counter ST-13 Operations, Printers, Custody & Settlements', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/counter');
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('surfaces KOT_PRINT_ALERT (>90s) E26 Counter fallback, WA_BILLING_BLOCKED (131042), COUNTER_CANCEL_OVERRIDE gate, RIDER_OFF_DUTY force, E5 custody, and 409 VERSION_CONFLICT reload', async () => {
    mockCounterSession();
    const sse = createControllableSse();

    const prepOrder = makeOrder({ id: 'ord-prep', display_code: 'NLG-PREP-1', version: 3 });
    const dispatchedOrder = makeOrder({
      id: 'ord-disp',
      display_code: 'NLG-DISP-2',
      status: 'DISPATCHED',
      version: 9,
      assignment: {
        id: 'asgn-2',
        status: 'ASSIGNED',
        version: 7,
        rider_id: 'r-1',
        rider_name: 'Ravi',
        rider_phone_e164: '+919848011111',
        otp_attempts: 0,
        otp_resend_count: 0,
      },
    });

    let ordersFetchCount = 0;
    const getSpy = vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path.startsWith('/orders?status=')) {
        ordersFetchCount += 1;
        return Promise.resolve({
          data: [prepOrder, dispatchedOrder],
          pagination: { has_more: false, next_cursor: null },
        });
      }
      if (path === '/riders/dispatchable') {
        return Promise.resolve({
          on_duty: [
            { rider_id: 'r-1', name: 'Ravi', active_bags: 1 },
            { rider_id: 'r-2', name: 'Kiran', active_bags: 0 },
          ],
          off_duty: [],
        });
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    let assignCall = 0;
    const postSpy = vi.spyOn(apiClient, 'post').mockImplementation((path, body) => {
      if (path.endsWith('/reprint')) {
        return Promise.resolve({ print_job_id: 'pj-1', printer_role: 'COUNTER_BILL', job_type: 'KOT_REPRINT', status: 'QUEUED' });
      }
      if (path.endsWith('/transition')) {
        const b = body as { event: string };
        if (b.event === 'ASSIGN_RIDER_DISPATCH') {
          assignCall += 1;
          if (assignCall === 1) {
            return Promise.reject(new ApiClientError(409, 'RIDER_OFF_DUTY', 'Rider went off duty'));
          }
          if (assignCall === 2) {
            return Promise.resolve({ ok: true });
          }
          return Promise.reject(new ApiClientError(409, 'VERSION_CONFLICT', 'Order changed'));
        }
        return Promise.resolve({ ok: true });
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    const user = userEvent.setup();
    render(
      <I18nProvider>
        <CounterPortal view="board" />
      </I18nProvider>,
    );

    await screen.findByText(/NLG-PREP-1 · Ramagiri/i);

    // Emit SSE alerts: KOT_PRINT_ALERT (>90s) + WA_BILLING_BLOCKED (131042)
    await act(async () => {
      sse.emit('KOT_PRINT_ALERT', {
        order_id: 'ord-prep',
        display_code: 'NLG-PREP-1',
        job_id: 'pj-alert',
        job_type: 'KOT_SLIP',
        printer_role: 'KITCHEN_KOT',
        elapsed_sec: 98,
        severity: 'RED',
      });
      sse.emit('WA_BILLING_BLOCKED', {
        blocked: true,
        error_code: '131042',
        detected_at: '2026-12-12T12:02:00Z',
      });
    });

    expect(screen.getByText(/WA_BILLING_BLOCKED \(Error 131042\)/i)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Reprint KOT' }).length).toBeGreaterThanOrEqual(2);
    await user.click(screen.getByRole('button', { name: /Fallback Print KOT on Counter Printer \(E26\)/i }));

    expect(postSpy).toHaveBeenCalledWith(
      '/orders/ord-prep/reprint',
      { job_type: 'KOT_REPRINT', target_printer_role: 'COUNTER_BILL' },
      { idempotent: true, staffAuth: true },
    );

    // COUNTER_CANCEL_OVERRIDE modal locks Confirm until verbal_kitchen_stop_confirmed checked
    await user.click(screen.getByRole('button', { name: 'Cancel Override' }));
    const confirmCancel = screen.getByRole('button', { name: /Confirm Cancel & Print Stop Slip/i });
    expect(confirmCancel).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /I have verbally confirmed with Kitchen to STOP COOKING/i }));
    expect(confirmCancel).toBeEnabled();
    await user.click(confirmCancel);
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/orders/ord-prep/transition',
        expect.objectContaining({
          event: 'COUNTER_CANCEL_OVERRIDE',
          expected_version: 3,
          verbal_kitchen_stop_confirmed: true,
        }),
        { idempotent: true, staffAuth: true },
      ),
    );

    // 1-Tap dispatch hits 409 RIDER_OFF_DUTY -> opens RiderDispatchModal with Mark On-Duty & Assign Anyway
    await user.click(screen.getByRole('button', { name: /Kiran \(0\)/i }));
    const forceBtn = await screen.findByRole('button', { name: /Mark On-Duty & Assign Anyway/i });
    await user.click(forceBtn);
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/orders/ord-prep/transition',
        expect.objectContaining({
          event: 'ASSIGN_RIDER_DISPATCH',
          expected_version: 3,
          rider_id: 'r-2',
          force_mark_on_duty: true,
        }),
        { idempotent: true, staffAuth: true },
      ),
    );

    // 409 VERSION_CONFLICT refreshes board
    const loadsBeforeConflict = ordersFetchCount;
    await user.click(screen.getByRole('button', { name: /Kiran \(0\)/i }));
    await waitFor(() => expect(ordersFetchCount).toBeGreaterThan(loadsBeforeConflict));
    expect(getSpy).toHaveBeenCalled();

    // E5 Custody Gate on Dispatched order: Reassign requires custody_confirmed and uses order.assignment.version (7)
    await user.click(screen.getByRole('button', { name: /Reassign \(E5\)/i }));
    const reassignDialog = screen.getByRole('dialog');
    const reassignTargetBtn = within(reassignDialog).getByRole('button', { name: /Kiran \(0\)/i });
    expect(reassignTargetBtn).toBeDisabled();
    await user.click(
      within(reassignDialog).getByRole('checkbox', {
        name: /I confirm the food bag for NLG-DISP-2 is physically back at the Counter/i,
      }),
    );
    expect(reassignTargetBtn).toBeEnabled();
    await user.click(reassignTargetBtn);
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/orders/ord-disp/transition',
        expect.objectContaining({
          event: 'COUNTER_REASSIGN_RIDER',
          expected_version: 7,
          custody_confirmed: true,
          rider_id: 'r-2',
        }),
        { idempotent: true, staffAuth: true },
      ),
    );
  });

  it('Settlements (#35/#36) locks Submit on cash variance until discrepancy_note >= 5 chars, and Quick OOS drawer toggles #37/#38/#39 availability', async () => {
    mockCounterSession();
    createControllableSse();

    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/counter/settlements') {
        return Promise.resolve({
          riders: [
            {
              rider_id: 'r-1',
              name: 'Ravi',
              expected_paise: 54000,
              pg_upi_settled_paise: 32000,
              pending_orders: [
                { order_id: 'o-1', display_code: 'NLG-1', amount_paise: 54000, collected_at: '2026-12-12T11:30:00Z' },
              ],
            },
          ],
        });
      }
      if (path === '/menu') {
        return Promise.resolve({
          menu_version: 12,
          eta_base_min: 30,
          categories: [
            {
              id: 'cat-1',
              name: 'Biryanis',
              name_te: null,
              items: [
                {
                  id: 'item-1',
                  name: 'Mutton Biryani',
                  name_te: null,
                  description: null,
                  description_te: null,
                  diet_type: 'NON_VEG',
                  prep_time_min: 20,
                  image_url: null,
                  packaging_fee_paise: 0,
                  variants: [
                    { id: 'v-half', label: 'Half', label_te: null, price_paise: 24000, is_default: true },
                    { id: 'v-full', label: 'Full', label_te: null, price_paise: 39000, is_default: false },
                  ],
                },
              ],
            },
          ],
        });
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({
      settlement_id: 'set-1',
      settled_count: 1,
      expected_paise: 54000,
      actual_collected_paise: 50000,
      discrepancy_paise: -4000,
      settled_at: '2026-12-12T12:15:00Z',
    });

    const patchSpy = vi.spyOn(apiClient, 'patch').mockResolvedValue({
      id: 'any',
      is_available: false,
      menu_version: 13,
    });

    const user = userEvent.setup();
    render(
      <I18nProvider>
        <CounterPortal view="settlements" />
      </I18nProvider>,
    );

    await screen.findByText(/Settle Shift Cash — Ravi/i);
    const actualInput = screen.getByLabelText(/Actual Cash Counted/i);
    await waitFor(() => expect(actualInput).toHaveValue(540));
    fireEvent.change(actualInput, { target: { value: '500' } });

    // Variance (-₹40) requires discrepancy_note >= 5 chars before Submit unlocks
    const submitAckBtn = screen.getByRole('button', { name: /Acknowledge ₹500 \(-₹40 variance\)/i });
    expect(submitAckBtn).toBeDisabled();

    const noteArea = screen.getByPlaceholderText(/Enter exact reason for shortage or excess/i);
    await user.type(noteArea, 'Coin');
    expect(submitAckBtn).toBeDisabled();

    await user.clear(noteArea);
    await user.type(noteArea, 'Short ₹40 change lost');
    expect(submitAckBtn).toBeEnabled();

    await user.click(submitAckBtn);
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/counter/settlements/ack',
        {
          rider_id: 'r-1',
          expected_paise: 54000,
          actual_collected_paise: 50000,
          discrepancy_note: 'Short ₹40 change lost',
        },
        { idempotent: true, staffAuth: true },
      ),
    );

    // Quick OOS drawer toggles Category (#39), Item (#37), and Variant (#38)
    await user.click(screen.getByRole('button', { name: 'Quick OOS' }));
    await screen.findByText('Mutton Biryani');

    const switches = screen.getAllByRole('switch');
    expect(switches).toHaveLength(4); // Category (Biryanis), Item (Mutton Biryani), Variant (Half), Variant (Full)
    await user.click(switches[0]!);
    await user.click(switches[1]!);
    await user.click(switches[2]!);

    expect(patchSpy).toHaveBeenCalledWith('/menu/categories/cat-1/availability', { is_available: false }, { staffAuth: true });
    expect(patchSpy).toHaveBeenCalledWith('/menu/items/item-1/availability', { is_available: false }, { staffAuth: true });
    expect(patchSpy).toHaveBeenCalledWith('/menu/variants/v-half/availability', { is_available: false }, { staffAuth: true });
  });

  // Found in production on 2026-12-16: both pills said ONLINE with no printer connected.
  it('printers are OFFLINE until the print agent reports, and again after 45 s without a report', async () => {
    mockCounterSession();
    const sse = createControllableSse();
    vi.spyOn(apiClient, 'get').mockImplementation((path) => Promise.resolve(
      path === '/store/availability' ? { state: 'OPEN', checkout_allowed: true } : { data: [], pagination: { has_more: false, next_cursor: null } },
    ));
    vi.useFakeTimers();
    try {
      render(<I18nProvider><CounterPortal view="board" /></I18nProvider>);
      const pills = (bill: string, kot: string) => {
        expect(screen.getByText(`BILL: ${bill}`)).toBeInTheDocument();
        expect(screen.getByText(`KOT: ${kot}`)).toBeInTheDocument();
      };
      const report = () => act(() => sse.emit('PRINTER_HEALTH', {
        device_name: 'ST-13', printers: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'PAPER_OUT' }, audio_muted: false, last_seen_at: new Date().toISOString(),
      }));
      pills('OFFLINE', 'OFFLINE');
      report();
      pills('ONLINE', 'PAPER_OUT');
      act(() => vi.advanceTimersByTime(40_000));
      report(); // each report starts the 45 s again
      act(() => vi.advanceTimersByTime(40_000));
      pills('ONLINE', 'PAPER_OUT');
      act(() => vi.advanceTimersByTime(5_000));
      pills('OFFLINE', 'OFFLINE');
    } finally {
      vi.useRealTimers();
    }
  });
});
