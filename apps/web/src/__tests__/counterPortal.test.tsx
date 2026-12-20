import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import * as sseModule from '../api/sse';
import * as staffSessionModule from '../api/staffSession';
import type { OrderDetail, SseEventType, SsePayload } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import { RefundsPage } from '../components/staff/RefundsPage';
import CounterPortal from '../portals/counter';
import * as notifyModule from '../components/ui/notify';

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
  const reconnect = vi.fn();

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
    reconnect,
    close: vi.fn(),
  } as unknown as sseModule.BvrSseClient);

  return {
    reconnect,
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
    window.localStorage.clear();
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
        otp_resend_count: 0, assigned_at: '2026-12-12T12:00:00Z', started_at: '2026-12-12T12:03:00Z', // started: the Counter ticks the bag itself (BD-152)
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

    expect(screen.getByText(/WhatsApp has stopped sending messages/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print again in the kitchen' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Print on the bill printer' }));

    expect(postSpy).toHaveBeenCalledWith(
      '/orders/ord-prep/reprint',
      { job_type: 'KOT_REPRINT', target_printer_role: 'COUNTER_BILL' },
      { idempotent: true, staffAuth: true },
    );

    // COUNTER_CANCEL_OVERRIDE modal locks Confirm until verbal_kitchen_stop_confirmed checked
    await user.click(screen.getByRole('button', { name: 'Cancel order' }));
    const confirmCancel = screen.getByRole('button', { name: 'Yes, cancel it' });
    await user.click(screen.getByRole('button', { name: 'Customer asked to cancel' }));
    expect(confirmCancel).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /I told the kitchen to stop cooking NLG-PREP-1/ }));
    expect(confirmCancel).toBeEnabled();
    await user.click(confirmCancel);
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/orders/ord-prep/transition',
        expect.objectContaining({
          event: 'COUNTER_CANCEL_OVERRIDE',
          expected_version: 3,
          reason: 'Customer asked to cancel',
          verbal_kitchen_stop_confirmed: true,
        }),
        { idempotent: true, staffAuth: true },
      ),
    );

    // 1-Tap dispatch hits 409 RIDER_OFF_DUTY -> opens RiderDispatchModal with Mark On-Duty & Assign Anyway
    await user.click(screen.getByRole('button', { name: /Kiran \(0\)/i }));
    const forceBtn = await screen.findByRole('button', { name: 'Yes, give it to Kiran' });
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
    await user.click(screen.getByRole('button', { name: 'Change rider' }));
    const reassignDialog = screen.getByRole('dialog');
    const reassignTargetBtn = within(reassignDialog).getByRole('button', { name: /Kiran \(0\)/i });
    expect(reassignTargetBtn).toBeDisabled();
    await user.click(
      within(reassignDialog).getByRole('checkbox', {
        name: /The food bag for NLG-DISP-2 is back at the counter/,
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

    await screen.findByText('Cash from Ravi');
    const actualInput = screen.getByLabelText('Cash you counted (₹)');
    await waitFor(() => expect(actualInput).toHaveValue(540));
    fireEvent.change(actualInput, { target: { value: '500' } });

    // Variance (-₹40) requires discrepancy_note >= 5 chars before Submit unlocks
    const submitAckBtn = screen.getByRole('button', { name: 'I got ₹500 from Ravi' });
    expect(submitAckBtn).toBeDisabled();

    expect(screen.getByText('₹40 is missing.')).toBeInTheDocument();
    const noteArea = screen.getByLabelText('Why is it different?');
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
        { idempotent: true, staffAuth: true, idempotencyKey: expect.any(String) },
      ),
    );

    // Quick OOS drawer toggles Category (#39), Item (#37), and Variant (#38)
    await user.click(screen.getByRole('button', { name: 'Mark sold out' }));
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
        expect(screen.getByText(`Bill printer: ${bill}`)).toBeInTheDocument();
        expect(screen.getByText(`Kitchen printer: ${kot}`)).toBeInTheDocument();
      };
      const report = () => act(() => sse.emit('PRINTER_HEALTH', {
        device_name: 'ST-13', printers: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'PAPER_OUT' }, audio_muted: false, last_seen_at: new Date().toISOString(),
      }));
      pills('Not connected', 'Not connected');
      report();
      pills('Ready', 'Out of paper');
      act(() => vi.advanceTimersByTime(40_000));
      report(); // each report starts the 45 s again
      act(() => vi.advanceTimersByTime(40_000));
      pills('Ready', 'Out of paper');
      act(() => vi.advanceTimersByTime(5_000));
      pills('Not connected', 'Not connected');
    } finally {
      vi.useRealTimers();
    }
  });

  const ready = (path: string, rest: Record<string, unknown>) => {
    if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
    const hit = Object.keys(rest).find((k) => path.startsWith(k));
    return hit ? Promise.resolve(rest[hit]) : Promise.reject(new Error(`Unexpected GET ${path}`));
  };

  // BD-138 b/c (owner, 19 Dec 2026): refunds are the Admin's job only; the Counter gets a Refresh button.
  it('the Counter has no Refunds page, and Refresh reconnects live updates and reloads the orders', async () => {
    mockCounterSession();
    const sse = createControllableSse();
    let orderLoads = 0;
    vi.spyOn(apiClient, 'get').mockImplementation(((path: string) => {
      if (path.startsWith('/orders?')) orderLoads += 1;
      return ready(path, { '/orders?': { data: [], pagination: { has_more: false, next_cursor: null } }, '/riders/dispatchable': { on_duty: [], off_duty: [] } });
    }) as never);
    const user = userEvent.setup();
    render(<I18nProvider><CounterPortal view="board" /></I18nProvider>);

    const nav = await screen.findByRole('navigation', { name: 'Counter menu' });
    expect(within(nav).queryByRole('link', { name: /Refunds/ })).toBeNull();
    await waitFor(() => expect(orderLoads).toBeGreaterThan(0));
    const before = orderLoads;
    await user.click(screen.getByRole('button', { name: 'Refresh the Counter' }));
    expect(sse.reconnect).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(orderLoads).toBeGreaterThan(before));
  });

  // Owner asked 19 Dec 2026: does the Counter update after the rider's handover? Every live event (order, assignment, cash)
  // reaches the Counter channel (sseHub maySee) and reloads the board and the rider-cash page; no button press needed.
  it('a rider cash or delivery event reloads the board by itself', async () => {
    mockCounterSession();
    const sse = createControllableSse();
    let loads = 0;
    vi.spyOn(apiClient, 'get').mockImplementation(((path: string) => {
      if (path.startsWith('/orders?')) loads += 1;
      return ready(path, { '/orders?': { data: [], pagination: { has_more: false, next_cursor: null } }, '/riders/dispatchable': { on_duty: [], off_duty: [] } });
    }) as never);
    render(<I18nProvider><CounterPortal view="board" /></I18nProvider>);
    await waitFor(() => expect(loads).toBeGreaterThan(0));
    const before = loads;
    act(() => sse.emit('ORDER_EVENT', {
      event_seq: '901', order_id: '019b0000-0000-7000-8000-000000000009', display_code: 'NLG-9', area_tag: 'Ramagiri', aggregate: 'cod',
      from_status: 'UNCOLLECTED', to_status: 'CASH_COLLECTED', version: 2, updated_at: '2026-12-19T10:00:00Z',
    }));
    await waitFor(() => expect(loads).toBeGreaterThan(before));
  });

  // BD-138 h (owner, 19 Dec 2026): the card says "paid already" or "collect cash", and Mark delivered sends the event the
  // server takes in that state (C1:L352 manual override once cash is collected; C1:L353 record cash only while UNCOLLECTED).
  it('out for delivery: paid orders say so and never ask for cash; unpaid cash orders say collect; Mark delivered sends the right event', async () => {
    mockCounterSession();
    createControllableSse();
    const rider = { rider_id: 'r-1', rider_name: 'Ravi', rider_phone_e164: '+919848011111', otp_attempts: 0, otp_resend_count: 0, assigned_at: '2026-12-12T12:00:00Z', started_at: null };
    const prepaid = makeOrder({ id: 'o-pre', display_code: 'NLG-P', status: 'DISPATCHED', version: 5, payment_mode: 'PREPAID', cod: null,
      assignment: { id: 'a-pre', status: 'ASSIGNED', version: 1, ...rider } });
    const cashDue = makeOrder({ id: 'o-due', display_code: 'NLG-D', status: 'DISPATCHED', version: 5, payment_mode: 'COD', cod: { status: 'UNCOLLECTED', expected_paise: 29000 },
      assignment: { id: 'a-due', status: 'AWAITING_COD_SETTLEMENT', version: 2, ...rider } });
    const cashTaken = makeOrder({ id: 'o-got', display_code: 'NLG-G', status: 'DISPATCHED', version: 5, payment_mode: 'COD', cod: { status: 'CASH_COLLECTED', expected_paise: 29000 },
      assignment: { id: 'a-got', status: 'AWAITING_OTP', version: 3, ...rider } });
    const upiPaid = makeOrder({ id: 'o-upi', display_code: 'NLG-U', status: 'DISPATCHED', version: 5, payment_mode: 'COD', cod: { status: 'UPI_CONFIRMED', expected_paise: 29000 },
      assignment: { id: 'a-upi', status: 'AWAITING_OTP', version: 3, ...rider } });
    vi.spyOn(apiClient, 'get').mockImplementation((path) => ready(path, {
      '/orders?': { data: [prepaid, cashDue, cashTaken, upiPaid], pagination: { has_more: false, next_cursor: null } }, '/riders/dispatchable': { on_duty: [], off_duty: [] },
    }) as never);
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({} as never);
    const user = userEvent.setup();
    render(<I18nProvider><CounterPortal view="board" /></I18nProvider>);

    const card = async (code: string) => within((await screen.findByRole('button', { name: new RegExp(code) })).closest('article')!);
    expect((await card('NLG-P')).getByText(/Paid online/)).toBeInTheDocument();
    expect((await card('NLG-P')).queryByText(/Collect/)).toBeNull();
    expect((await card('NLG-D')).getByText('Collect ₹315 cash')).toBeInTheDocument();
    expect((await card('NLG-G')).getByText(/Cash collected by rider/)).toBeInTheDocument();
    expect((await card('NLG-G')).queryByText(/Collect ₹/)).toBeNull();
    expect((await card('NLG-U')).getByText(/Paid by UPI/)).toBeInTheDocument();

    const deliver = async (code: string) => {
      await user.click((await card(code)).getByRole('button', { name: 'Mark delivered' }));
      const d = within(screen.getByRole('dialog'));
      await user.click(d.getByRole('checkbox'));
      await user.type(d.getByLabelText('Why are you doing it from here?'), 'Phone dead');
      const text = d.getByRole('checkbox').closest('label')!.textContent ?? '';
      await user.click(d.getByRole('button', { name: 'Yes, delivered' }));
      return text;
    };
    expect(await deliver('NLG-G')).toMatch(/already paid/i); // cash already with the rider: nothing to collect
    expect(post).toHaveBeenLastCalledWith('/orders/o-got/transition', expect.objectContaining({ event: 'COUNTER_MANUAL_OVERRIDE', expected_version: 3 }), expect.anything());
    expect(post.mock.lastCall![1]).not.toHaveProperty('reason');
    expect(await deliver('NLG-D')).toMatch(/paid ₹315 in cash/);
    expect(post).toHaveBeenLastCalledWith('/orders/o-due/transition', expect.objectContaining({ event: 'COUNTER_RECORD_CASH_AND_OVERRIDE', reason: 'RIDER_DEVICE_DEAD' }), expect.anything());
  });

  // BD-154 (owner, 20 Dec 2026): "give admin to acess and perform the counter action by asking are you sure second time".
  // The Counter is never asked twice; an Admin on the Counter screen is, before anything is sent.
  it('an Admin on the Counter screen is asked "Are you sure?" a second time; No sends nothing, Yes sends it', async () => {
    mockCounterSession();
    vi.mocked(staffSessionModule.useStaffSession).mockReturnValue({
      ...vi.mocked(staffSessionModule.useStaffSession)(),
      user: { id: 'ad-1', name: 'Owner', role: 'ADMIN', is_on_duty: false, phone_e164: '+910000000001', pin_change_required: false },
    } as never);
    createControllableSse();
    const placed = makeOrder({ id: 'o-new', display_code: 'NLG-NEW1', status: 'ORDER_PLACED', version: 1, assignment: null });
    const rider = { rider_id: 'r-1', rider_name: 'Ravi', rider_phone_e164: '+919848011111', otp_attempts: 0, otp_resend_count: 0, assigned_at: '2026-12-12T12:00:00Z', started_at: null };
    const out = makeOrder({ id: 'o-out', display_code: 'NLG-OUT1', status: 'DISPATCHED', version: 5, assignment: { id: 'a-out', status: 'ASSIGNED', version: 2, ...rider } });
    vi.spyOn(apiClient, 'get').mockImplementation((path) => ready(path, {
      '/orders?': { data: [placed, out], pagination: { has_more: false, next_cursor: null } },
      '/riders/dispatchable': { on_duty: [{ rider_id: 'r-1', name: 'Ravi', active_bags: 1 }, { rider_id: 'r-2', name: 'Kiran', active_bags: 0 }], off_duty: [] },
    }) as never);
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({} as never);
    const user = userEvent.setup();
    render(<I18nProvider><CounterPortal view="board" /></I18nProvider>);
    const card = async (code: string) => within((await screen.findByRole('button', { name: new RegExp(code) })).closest('article')!);

    await user.click((await card('NLG-NEW1')).getByRole('button', { name: 'Accept and print' }));
    let sure = within(await screen.findByRole('dialog', { name: 'Are you sure?' }));
    expect(sure.getByText(/NLG-NEW1/)).toBeInTheDocument();
    expect(sure.getByText(/signed in as the Admin/)).toBeInTheDocument();
    await user.click(sure.getByRole('button', { name: 'No, go back' }));
    expect(screen.queryByRole('dialog', { name: 'Are you sure?' })).toBeNull();
    expect(post).not.toHaveBeenCalled();
    await user.click((await card('NLG-NEW1')).getByRole('button', { name: 'Accept and print' }));
    sure = within(await screen.findByRole('dialog', { name: 'Are you sure?' }));
    await user.click(sure.getByRole('button', { name: 'Yes, do it' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/orders/o-new/transition', expect.objectContaining({ event: 'COUNTER_ACCEPT' }), expect.anything()));

    // a window that already asks (Change rider) asks once more before sending
    post.mockClear();
    await user.click((await card('NLG-OUT1')).getByRole('button', { name: 'Change rider' }));
    const d = within(screen.getByRole('dialog', { name: 'Change rider for NLG-OUT1' }));
    await user.click(d.getByRole('button', { name: /Kiran \(0\)/ }));
    sure = within(await screen.findByRole('dialog', { name: 'Are you sure?' }));
    expect(post).not.toHaveBeenCalled();
    await user.click(sure.getByRole('button', { name: 'Yes, do it' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/orders/o-out/transition', expect.objectContaining({ event: 'COUNTER_REASSIGN_RIDER', rider_id: 'r-2' }), expect.anything()));
  });

  // BD-152 (owner, 20 Dec 2026): "no option for delivary boy change before delivary boy accepting", "give option to change
  // order if the delivary boy did not start delivary". Change rider is also in the order's Details window; while the rider
  // has not tapped Start delivery the button is a main one and the bag tick (C1:L355 custody) comes ticked with the reason.
  it('Change rider: from the card or Details; before Start delivery the bag tick comes ticked, after it the Counter ticks it', async () => {
    mockCounterSession();
    createControllableSse();
    const rider = { rider_id: 'r-1', rider_name: 'Ravi', rider_phone_e164: '+919848011111', otp_attempts: 0, otp_resend_count: 0, assigned_at: '2026-12-12T12:00:00Z' };
    const waiting = makeOrder({ id: 'o-wait', display_code: 'NLG-WAIT', status: 'DISPATCHED', version: 5,
      assignment: { id: 'a-wait', status: 'ASSIGNED', version: 2, started_at: null, ...rider } });
    const gone = makeOrder({ id: 'o-gone', display_code: 'NLG-GONE', status: 'DISPATCHED', version: 5,
      assignment: { id: 'a-gone', status: 'ASSIGNED', version: 3, started_at: '2026-12-12T12:05:00Z', ...rider } });
    vi.spyOn(apiClient, 'get').mockImplementation((path) => ready(path, {
      '/orders?': { data: [waiting, gone], pagination: { has_more: false, next_cursor: null } },
      '/orders/o-wait': waiting,
      '/riders/dispatchable': { on_duty: [{ rider_id: 'r-1', name: 'Ravi', active_bags: 2 }, { rider_id: 'r-2', name: 'Kiran', active_bags: 0 }], off_duty: [] },
    }) as never);
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({} as never);
    const user = userEvent.setup();
    render(<I18nProvider><CounterPortal view="board" /></I18nProvider>);
    const card = async (code: string) => within((await screen.findByRole('button', { name: new RegExp(code) })).closest('article')!);

    // not started: a main button, and the dialog comes ready to pick a rider
    const waitBtn = (await card('NLG-WAIT')).getByRole('button', { name: 'Change rider' });
    expect(waitBtn.className).toMatch(/bg-burnt-brown/);
    await user.click(waitBtn);
    let d = within(screen.getByRole('dialog'));
    const tick = d.getByRole('checkbox', { name: /Rider hasn’t started yet — the bag is still at the counter/ });
    expect(tick).toBeChecked();
    await user.click(d.getByRole('button', { name: /Kiran \(0\)/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/orders/o-wait/transition',
      expect.objectContaining({ event: 'COUNTER_REASSIGN_RIDER', expected_version: 2, rider_id: 'r-2', custody_confirmed: true }), expect.anything()));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // started: a quiet button, and the Counter must tick that the bag is back
    const goneBtn = (await card('NLG-GONE')).getByRole('button', { name: 'Change rider' });
    expect(goneBtn.className).not.toMatch(/bg-burnt-brown/);
    await user.click(goneBtn);
    d = within(screen.getByRole('dialog'));
    expect(d.getByRole('checkbox', { name: /The food bag for NLG-GONE is back at the counter/ })).not.toBeChecked();
    expect(d.getByRole('button', { name: /Kiran \(0\)/ })).toBeDisabled();
    await user.click(d.getByRole('button', { name: 'Close' }));

    // Details window: Change rider is there too, and opens the same dialog
    await user.click(await screen.findByRole('button', { name: /NLG-WAIT/ }));
    const details = within(await screen.findByRole('dialog', { name: /Order NLG-WAIT/ }));
    await user.click(await details.findByRole('button', { name: 'Change rider' }));
    expect(await screen.findByRole('dialog', { name: 'Change rider for NLG-WAIT' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: /Order NLG-WAIT/ })).toBeNull(); // Details closes first
  });

  // Stryker 2026-12-20 (BD-152): Details offers Change rider only on the Board, only for an order on the way, and only an
  // ASSIGNED bag with no start counts as "not started" (a rider at the door is past that)
  it('Change rider in Details: not for an order still in the kitchen, quiet for a rider at the door, never on History', async () => {
    mockCounterSession();
    createControllableSse();
    const rider = { rider_id: 'r-1', rider_name: 'Ravi', rider_phone_e164: '+919848011111', otp_attempts: 0, otp_resend_count: 0, assigned_at: '2026-12-12T12:00:00Z', started_at: null };
    const door = makeOrder({ id: 'o-door', display_code: 'NLG-DOOR', status: 'DISPATCHED', version: 5,
      assignment: { id: 'a-door', status: 'AWAITING_OTP', version: 4, ...rider } });
    const kitchen = makeOrder({ id: 'o-kit', display_code: 'NLG-KIT', status: 'KOT_PREPARING', version: 3, assignment: null });
    const done = makeOrder({ id: 'o-done', display_code: 'NLG-DONE', status: 'DELIVERED', version: 9,
      assignment: { id: 'a-done', status: 'COMPLETED', version: 6, ...rider } });
    vi.spyOn(apiClient, 'get').mockImplementation((path) => ready(path, {
      '/orders?': { data: [door, kitchen, done], pagination: { has_more: false, next_cursor: null } },
      '/orders/o-door': door, '/orders/o-kit': kitchen, '/orders/o-done': done,
      '/riders/dispatchable': { on_duty: [{ rider_id: 'r-2', name: 'Kiran', active_bags: 0 }], off_duty: [] },
    }) as never);
    const user = userEvent.setup();
    const view = render(<I18nProvider><CounterPortal view="board" /></I18nProvider>);
    const openDetails = async (code: string) => {
      await user.click(await screen.findByRole('button', { name: new RegExp(code) }));
      return within(await screen.findByRole('dialog', { name: new RegExp(`Order ${code}`) }));
    };

    const atDoor = await openDetails('NLG-DOOR');
    const btn = await atDoor.findByRole('button', { name: 'Change rider' });
    expect(btn.className).not.toMatch(/bg-burnt-brown/);
    await user.click(btn);
    const d = within(await screen.findByRole('dialog', { name: 'Change rider for NLG-DOOR' }));
    expect(d.getByRole('checkbox', { name: /The food bag for NLG-DOOR is back at the counter/ })).not.toBeChecked();
    await user.click(d.getByRole('button', { name: 'Close' }));

    const inKitchen = await openDetails('NLG-KIT');
    await inKitchen.findByText(/Total/);
    expect(inKitchen.queryByRole('button', { name: 'Change rider' })).toBeNull();
    await user.click(inKitchen.getByRole('button', { name: 'Close' }));
    view.unmount();

    // History: the same window, with no rider change
    render(<I18nProvider><CounterPortal view="history" /></I18nProvider>);
    const row = (await screen.findByText(/NLG-DOOR/)).closest('li')!;
    await user.click(within(row).getByRole('button', { name: 'Details' }));
    const hist = within(await screen.findByRole('dialog', { name: /Order NLG-DOOR/ }));
    await hist.findByText(/Total/);
    expect(hist.queryByRole('button', { name: 'Change rider' })).toBeNull();
  });

  // BD-139 (owner, 19 Dec 2026): "if delivary boy did not click start delivary 5 min after assign it should tell the counter
  // then counter re-assign". Started shows the time; 5 minutes without a start turns the card red, once per bag a notice.
  it('out for delivery: shows when the rider started, and warns once when a rider has not started 5 minutes after being given the order', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T12:10:00Z'));
    try {
      mockCounterSession();
      createControllableSse();
      const note = vi.spyOn(notifyModule, 'notify');
      const rider = { rider_id: 'r-1', rider_name: 'Ravi', rider_phone_e164: '+919848011111', otp_attempts: 0, otp_resend_count: 0 };
      const order = (code: string, a: Partial<NonNullable<OrderDetail['assignment']>>) => makeOrder({ id: `o-${code}`, display_code: code, status: 'DISPATCHED', version: 5,
        assignment: { id: `a-${code}`, status: 'ASSIGNED', version: 1, assigned_at: '2026-12-12T12:00:00Z', started_at: null, ...rider, ...a } });
      const orders = [
        order('NLG-LATE', { assigned_at: '2026-12-12T12:04:00Z' }), // 6 min, not started
        order('NLG-NEW', { assigned_at: '2026-12-12T12:07:30Z' }), // 2½ min, not started yet
        order('NLG-GONE', { assigned_at: '2026-12-12T12:00:00Z', started_at: '2026-12-12T12:05:00Z', version: 2 }),
        order('NLG-DOOR', { assigned_at: '2026-12-12T12:00:00Z', started_at: '2026-12-12T12:02:00Z', status: 'AWAITING_OTP', version: 2 }), // at the door: no start line any more
        // Stryker 2026-12-20 (BD-146): a locked PIN is a problem on its own; a cash order paying by UPI at the door waits
        order('NLG-LOCK', { assigned_at: '2026-12-12T12:00:00Z', started_at: '2026-12-12T12:02:00Z', status: 'OTP_LOCKED', version: 3 }),
        { ...order('NLG-UPI', { assigned_at: '2026-12-12T12:00:00Z', started_at: '2026-12-12T12:02:00Z', status: 'AWAITING_COD_SETTLEMENT', version: 3 }),
          payment_mode: 'COD', cod: { status: 'UPI_QR_PENDING', expected_paise: 29000 } } as OrderDetail,
        { ...order('NLG-PRE-UPI', { assigned_at: '2026-12-12T12:00:00Z', started_at: '2026-12-12T12:02:00Z', status: 'AWAITING_OTP', version: 3 }),
          payment_mode: 'PREPAID', cod: { status: 'UPI_QR_PENDING', expected_paise: 29000 } } as OrderDetail,
      ];
      vi.spyOn(apiClient, 'get').mockImplementation((path) => ready(path, {
        '/orders?': { data: orders, pagination: { has_more: false, next_cursor: null } }, '/riders/dispatchable': { on_duty: [], off_duty: [] },
      }) as never);
      render(<I18nProvider><CounterPortal view="board" /></I18nProvider>);

      const card = async (code: string) => (await screen.findByRole('button', { name: new RegExp(code) })).closest('article')!;
      const late = await card('NLG-LATE');
      expect(within(late).getByText('Rider hasn’t started (6 min)')).toBeInTheDocument();
      expect(within(late).getByRole('button', { name: 'Change rider' })).toBeInTheDocument();
      expect(late.className).toMatch(/border-t-non-veg-red/);
      expect(within(await card('NLG-GONE')).getByText('Rider started 5:35 pm')).toBeInTheDocument();
      expect(within(await card('NLG-NEW')).queryByText(/hasn’t started/)).toBeNull();
      expect((await card('NLG-NEW')).className).not.toMatch(/border-t-non-veg-red/);
      expect(within(await card('NLG-DOOR')).queryByText(/hasn’t started|Rider started/)).toBeNull();
      expect((await card('NLG-DOOR')).className).not.toMatch(/border-t-non-veg-red/);
      expect((await card('NLG-LOCK')).className).toMatch(/border-t-non-veg-red/);
      const upi = within(await card('NLG-UPI'));
      expect(upi.getByText('Waiting for the customer’s UPI payment')).toBeInTheDocument();
      expect(upi.queryByRole('button', { name: 'Mark delivered' })).toBeNull();
      expect(within(await card('NLG-PRE-UPI')).getByRole('button', { name: 'Mark delivered' })).toBeInTheDocument(); // only a cash order waits
      const lateNotes = () => note.mock.calls.filter(([, n]) => n.id.startsWith('rider-late-'));
      await waitFor(() => expect(lateNotes().map(([, n]) => n.id)).toEqual(['rider-late-a-NLG-LATE']));
      expect(lateNotes()[0]).toEqual(['counter', { id: 'rider-late-a-NLG-LATE', tone: 'warn', title: 'Rider hasn’t started: NLG-LATE',
        body: 'Ravi got this order 6 min ago. Call them, or change the rider.', href: '/counter' }]);

      vi.setSystemTime(new Date('2026-12-12T12:13:00Z')); // NLG-NEW passes 5 minutes; the 1-second tick redraws the board
      await waitFor(() => expect(within(screen.getByRole('button', { name: /NLG-NEW/ }).closest('article')!).getByText('Rider hasn’t started (5 min)')).toBeInTheDocument(), { timeout: 3000 });
      await waitFor(() => expect(lateNotes().map(([, n]) => n.id)).toEqual(['rider-late-a-NLG-LATE', 'rider-late-a-NLG-NEW']));
      await new Promise((r) => setTimeout(r, 1500)); // more ticks: no repeat notices
      expect(lateNotes()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  // C1:L295. Until 2026-12-16 the dialog left out voice_verified and custody_confirmed, so the server refused every one.
  // Stryker 2026-12-20 (BD-146): the order detail names a size only when it is not the usual one, and shows each dish's
  // note beside it in brackets, as the KOT does (BD-143, BD-144)
  it('order detail: "Standard" is not written, other sizes are, and a dish note sits beside its dish', async () => {
    mockCounterSession();
    createControllableSse();
    const dish = makeOrder().items[0]!;
    const o = makeOrder({ id: 'o-detail', display_code: 'NLG-DETAIL', items: [
      { ...dish, name: 'Veg Biryani', variant_label: 'Standard', qty: 1 },
      { ...dish, name: 'Chicken Dum Biryani', variant_label: 'Full', qty: 2, note: 'extra masala' },
    ] });
    vi.spyOn(apiClient, 'get').mockImplementation((path) => ready(path, {
      '/orders?': { data: [o], pagination: { has_more: false, next_cursor: null } }, '/orders/o-detail': o, '/riders/dispatchable': { on_duty: [], off_duty: [] },
    }) as never);
    const user = userEvent.setup();
    render(<I18nProvider><CounterPortal view="board" /></I18nProvider>);
    await user.click(await screen.findByRole('button', { name: /NLG-DETAIL/ }));
    const drawer = within(await screen.findByRole('dialog'));
    expect(await drawer.findByText((_, el) => el?.tagName === 'SPAN' && el.textContent === '1 × Veg Biryani')).toBeInTheDocument();
    expect(drawer.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === '2 × Chicken Dum Biryani (Full) (extra masala)')).toBeInTheDocument();
  });

  it('“Not delivered” asks for the call, the bag and the cash, and sends all three answers', async () => {
    mockCounterSession();
    createControllableSse();
    const failing = makeOrder({
      id: 'ord-f', display_code: 'NLG-F', status: 'DISPATCHED', version: 5, payment_mode: 'COD',
      assignment: { id: 'a', status: 'FAILURE_REQUESTED', version: 2, rider_id: 'r-1', rider_name: 'Ravi', rider_phone_e164: '+919848011111', otp_attempts: 0, otp_resend_count: 0, assigned_at: '2026-12-12T12:00:00Z', started_at: null },
    });
    vi.spyOn(apiClient, 'get').mockImplementation((path) => ready(path, {
      '/orders?': { data: [failing], pagination: { has_more: false, next_cursor: null } }, '/riders/dispatchable': { on_duty: [], off_duty: [] },
    }) as never);
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({} as never);
    const user = userEvent.setup();
    render(<I18nProvider><CounterPortal view="board" /></I18nProvider>);

    await user.click(await screen.findByRole('button', { name: 'Not delivered' }));
    const send = screen.getByRole('button', { name: 'Yes, not delivered' });
    await user.type(screen.getByLabelText('What happened?'), 'No one at home');
    await user.click(screen.getByRole('checkbox', { name: 'I called the customer.' }));
    await user.click(screen.getByRole('checkbox', { name: 'The food bag is back at the counter.' }));
    expect(send).toBeDisabled(); // the cash question has no default answer
    await user.click(screen.getByRole('radio', { name: 'Yes, the rider has it' }));
    await user.click(send);
    expect(post).toHaveBeenCalledWith('/orders/ord-f/transition', {
      event: 'COUNTER_CONFIRM_DELIVERY_FAILED', expected_version: 5, failure_fault_class: 'CUSTOMER_FAULT', reason: 'No one at home',
      voice_verified: true, custody_confirmed: true, cash_returned: false,
    }, { idempotent: true, staffAuth: true });
  });

  it('a dish marked sold out can be switched back on after a reload, although the menu no longer lists it', async () => {
    mockCounterSession();
    createControllableSse();
    const dish = (id: string, name: string) => ({ id, name, diet_type: 'VEG', variants: [{ id: `${id}-v`, label: 'Standard', price_paise: 10000 }] });
    let items = [dish('i1', 'Dal Fry'), dish('i2', 'Curd Rice')];
    vi.spyOn(apiClient, 'get').mockImplementation((path) => ready(path, { '/menu': { menu_version: 1, categories: items.length ? [{ id: 'c1', name: 'Rice', items }] : [] } }) as never);
    const patch = vi.spyOn(apiClient, 'patch').mockImplementation((_p, b) => Promise.resolve({ id: 'x', menu_version: 2, ...(b as object) }) as never);
    const user = userEvent.setup();
    const first = render(<I18nProvider><CounterPortal view="menu" /></I18nProvider>);
    await user.click(await screen.findByRole('switch', { name: 'Dal Fry in stock' }));
    await user.click(screen.getByRole('switch', { name: 'Curd Rice in stock' }));
    first.unmount();

    items = []; // everything in the group is sold out: the server drops the group too
    render(<I18nProvider><CounterPortal view="menu" /></I18nProvider>);
    await user.click(await screen.findByRole('button', { name: 'Sold out (2)' }));
    const dal = screen.getByRole('switch', { name: 'Dal Fry in stock' });
    expect(dal).not.toBeChecked();
    await user.click(dal);
    expect(patch).toHaveBeenLastCalledWith('/menu/items/i1/availability', { is_available: true }, { staffAuth: true });
    expect(await screen.findByRole('button', { name: 'Sold out (1)' })).toBeInTheDocument();
  });

  it.each([['ADMIN', true]] as const)('Refunds for %s: plain words, one safe key per try, Instant only for the Admin (BD-R24)', async (role, admin) => {
    mockCounterSession();
    vi.mocked(staffSessionModule.useStaffSession).mockReturnValue({
      ...staffSessionModule.useStaffSession(['COUNTER']), user: { id: 's', name: 'Asha', role, is_on_duty: true, phone_e164: '+910000000013', pin_change_required: false },
    });
    createControllableSse();
    const refund = {
      id: 'rid-1', refund_id: 'rf_1', order_id: 'o1', display_code: 'NLG-9', gateway_order_id: 'g', amount_paise: 31500, status: 'REFUND_DUE', refund_speed: 'STANDARD',
      reason: 'CANCELLED_BY_COUNTER', failure_reason: null, cf_refund_id: null, refund_arn: null, created_at: '2026-12-16T10:00:00Z', initiated_at: null, confirmed_at: null,
    };
    vi.spyOn(apiClient, 'get').mockImplementation((path) => ready(path, {
      '/refunds': { data: [refund], pagination: { limit: 50, next_cursor: null, has_more: false } },
      '/orders?status=DELIVERY_FAILED': { data: [makeOrder({ id: 'o2', display_code: 'NLG-8', refund_eligibility: 'ADMIN_DISCRETION' })], pagination: { has_more: false, next_cursor: null } },
    }) as never);
    const post = vi.spyOn(apiClient, 'post').mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ refund_id: 'rf_1', cf_refund_id: 'c', status: 'REFUND_INITIATED' } as never);
    const user = userEvent.setup();
    render(<I18nProvider><RefundsPage isAdmin refreshKey={0} /></I18nProvider>);

    await user.click(await screen.findByRole('button', { name: 'Send refund' }));
    expect(document.body.textContent).not.toMatch(/[A-Z]{2,}_[A-Z]|#\d{2}|A-\d/);
    expect(screen.queryByRole('button', { name: 'Give a refund' }) !== null).toBe(admin);
    expect(screen.queryByRole('radio', { name: /Instant/ }) !== null).toBe(admin);
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Send refund' }));
    await within(dialog).findByText(/could not connect/); // no answer: the second press must not pay twice
    await user.click(within(dialog).getByRole('button', { name: 'Send refund' }));
    expect(await screen.findByText(/The refund of ₹315 for NLG-9 was sent/)).toBeInTheDocument();
    const keys = post.mock.calls.map((c) => (c[2] as { idempotencyKey: string }).idempotencyKey);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(post.mock.calls[1]!.slice(0, 2)).toEqual(['/refunds/rid-1/execute', { refund_speed: 'STANDARD' }]);
  });
});
