// Slice 3.2 (BD-90): the screens written against provisional 2.14 shapes, now held to the real contracts.
// Every fixture is typed with the @bvr/contracts-inferred type, so a server change breaks this file at compile time.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import * as sseModule from '../api/sse';
import type {
  DailyLedgerResponse,
  DateOverridesResponse,
  ManualOverrideResponse,
  PrintSlipConfig,
  RefundExecuteBody,
  RefundsList,
  StaffPatchBody,
  StoreSchedules,
  StoreSettings,
} from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import { AdminProvider } from '../portals/admin/AdminContext';
import { AdminDashboardPage } from '../portals/admin/AdminDashboardPage';
import { AdminRefundsPage } from '../portals/admin/AdminRefundsPage';
import { AdminReportsPage } from '../portals/admin/AdminReportsPage';
import { AdminStaffDevicesPage } from '../portals/admin/AdminStaffDevicesPage';
import { validatePrintSlipConfig } from '../portals/admin/adminUtils';
import { CheckoutPage } from '../portals/customer/CheckoutPage';
import { CustomerCartProvider, writeStoredSessionId } from '../portals/customer/CustomerCartContext';

const ADMIN = { id: 'adm-1', name: 'Owner', role: 'ADMIN' as const, is_on_duty: true, phone_e164: '+919848000001', pin_change_required: false };
const REFUND_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORDER_UUID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOW = '2026-12-14T10:00:00+05:30';

function mockSse() {
  vi.spyOn(sseModule, 'createSseClient').mockReturnValue({
    getSnapshot: () => ({ state: 'connected', lastEventAt: Date.now(), lastEventSeq: '1', reconnectAttempts: 0 }),
    onStateChange: (cb: (s: sseModule.SseStateSnapshot) => void) => {
      cb({ state: 'connected', lastEventAt: Date.now(), lastEventSeq: '1', reconnectAttempts: 0 });
      return () => {};
    },
    subscribe: () => () => {},
    reconnect: vi.fn(),
    close: vi.fn(),
  } as unknown as sseModule.BvrSseClient);
}

const admin = (ui: React.ReactElement) =>
  render(
    <I18nProvider>
      <AdminProvider staff={ADMIN} logout={vi.fn()}>
        {ui}
      </AdminProvider>
    </I18nProvider>,
  );

const notFound = (path: string) => Promise.reject(new ApiClientError(404, 'NOT_FOUND', `no ${path}`));

describe('Slice 3.2 contract alignment (BD-90)', () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('A-7 lists refunds from `data`, and #33 / #34 address a refund by its uuid `id`, never the rf_ refund_id (ROUTE_MANIFEST:L62-L63, staff.ts RefundIdParams)', async () => {
    mockSse();
    const list: RefundsList = {
      data: [
        {
          id: REFUND_UUID, refund_id: 'rf_0193abcd', order_id: ORDER_UUID, display_code: 'NLG-261214-007', gateway_order_id: 'cf_1',
          amount_paise: 54000, status: 'REFUND_DUE', refund_speed: 'STANDARD', reason: 'STOCK_CONFLICT', failure_reason: null,
          cf_refund_id: null, refund_arn: null, created_at: NOW, initiated_at: null, confirmed_at: null,
        },
      ],
      pagination: { limit: 50, next_cursor: null, has_more: false },
    };
    vi.spyOn(apiClient, 'get').mockImplementation((path) => (path === '/refunds' ? Promise.resolve(list) : notFound(path)));
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ refund_id: 'rf_0193abcd', status: 'INITIATED', cf_refund_id: 'cf-r-1' });
    const user = userEvent.setup();
    admin(<AdminRefundsPage />);

    await screen.findByText('NLG-261214-007');
    await user.click(screen.getByRole('button', { name: 'Send refund' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send refund' }));
    const body: RefundExecuteBody = { refund_speed: 'STANDARD' };
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(`/refunds/${REFUND_UUID}/execute`, body, expect.objectContaining({ idempotent: true })),
    );
  });

  it('#73 daily ledger shows the gross COD cash, doorstep UPI and confirmed refund columns the API sends (adminReports.ts ledgerFields)', async () => {
    mockSse();
    const day = {
      date_ist: '2026-12-13', delivered_count: 3, gross_prepaid_paise: 100000, gross_cod_cash_paise: 45000, gross_cod_upi_paise: 32000,
      refund_confirmed_paise: 12000, cash_handover_pending_paise: 0,
    };
    const ledger: DailyLedgerResponse = {
      from_ist: '2026-12-13', to_ist: '2026-12-13', days: [day],
      totals: { delivered_count: 3, gross_prepaid_paise: 100000, gross_cod_cash_paise: 45000, gross_cod_upi_paise: 32000, refund_confirmed_paise: 12000, cash_handover_pending_paise: 0 },
      shift_discrepancies: [],
    };
    vi.spyOn(apiClient, 'get').mockImplementation((path) => (path.startsWith('/admin/reports/daily-ledger') ? Promise.resolve(ledger) : notFound(path)));
    admin(<AdminReportsPage />);

    const row = (await screen.findByText('Delivered')).closest<HTMLElement>('[data-day="2026-12-13"]')!;
    expect(within(row).getByText('₹450.00')).toBeInTheDocument();
    expect(within(row).getByText('₹320.00')).toBeInTheDocument();
    expect(within(row).getByText('-₹120.00')).toBeInTheDocument();
    expect(row.textContent).not.toMatch(/NaN|undefined/);
  });

  it('A-1 / #50 store hours load and save the strict StoreShift shape: last_order_cutoff_min and is_active, nothing else (adminStore.ts:L18-L19)', async () => {
    mockSse();
    const schedules: StoreSchedules = {
      shifts: [
        { day_of_week: 1, open_time_ist: '11:30', close_time_ist: '15:30', last_order_cutoff_min: 20, is_active: true },
        { day_of_week: 1, open_time_ist: '18:30', close_time_ist: '00:30', last_order_cutoff_min: 30, is_active: false },
      ],
    };
    const none: ManualOverrideResponse = { override: null };
    const dates: DateOverridesResponse = { overrides: [] };
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/admin/store/schedules') return Promise.resolve(schedules);
      if (path === '/admin/store/overrides') return Promise.resolve(none);
      if (path === '/admin/store/date-overrides') return Promise.resolve(dates);
      if (path === '/admin/settings') return Promise.resolve({ settings: {} });
      return notFound(path);
    });
    const put = vi.spyOn(apiClient, 'put').mockResolvedValue(schedules);
    const user = userEvent.setup();
    admin(<AdminDashboardPage />);

    await user.click(screen.getByRole('button', { name: 'Weekly hours' }));
    expect(await screen.findByDisplayValue('20')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Off: 6:30 pm to 12:30 am (next day)' })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save hours' }));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/admin/store/schedules', schedules, { staffAuth: true }));
  });

  it('A-1 / #50 a store with no hours yet starts from 11:30-23:00 every day, one shift, and Save sends exactly that (BD-121)', async () => {
    mockSse();
    vi.spyOn(apiClient, 'get').mockImplementation((path) => (path === '/admin/store/schedules' ? Promise.resolve({ shifts: [] }) : notFound(path)));
    const put = vi.spyOn(apiClient, 'put').mockResolvedValue({ shifts: [] });
    const user = userEvent.setup();
    admin(<AdminDashboardPage />);
    await user.click(screen.getByRole('button', { name: 'Weekly hours' }));
    await user.click(await screen.findByRole('button', { name: 'Save hours' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const active = (put.mock.calls[0]![1] as StoreSchedules).shifts.filter((s) => s.is_active);
    expect(active.map((s) => s.day_of_week).sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    for (const s of active) expect(s).toMatchObject({ open_time_ist: '11:30', close_time_ist: '23:00', last_order_cutoff_min: 15 });
  });

  it('A-3 shows the one override in force from `{ override }` (adminStore.ts:L36-L38)', async () => {
    mockSse();
    const active: ManualOverrideResponse = {
      override: { id: REFUND_UUID, mode: 'FORCE_CLOSED', reason: 'Gas cylinder change', expires_at: '2026-12-14T12:00:00+05:30', created_at: NOW, created_by_name: 'Owner' },
    };
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/admin/store/overrides') return Promise.resolve(active);
      if (path === '/store/availability') return Promise.resolve({ state: 'FORCE_CLOSED', checkout_allowed: false });
      if (path === '/admin/store/schedules') return Promise.resolve({ shifts: [] });
      if (path === '/admin/store/date-overrides') return Promise.resolve({ overrides: [] });
      if (path === '/admin/settings') return Promise.resolve({ settings: {} });
      return notFound(path);
    });
    admin(<AdminDashboardPage />);

    expect(await screen.findByText('Gas cylinder change')).toBeInTheDocument();
    expect(screen.getByText('Closed by you')).toBeInTheDocument();
  });

  it('closes the shop for the chosen time, never past the 12 hours the server allows, and needs a reason (#52, C1:L469)', async () => {
    mockSse();
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/admin/store/overrides') return Promise.resolve({ override: null });
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      return notFound(path);
    });
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ id: REFUND_UUID });
    const user = userEvent.setup();
    admin(<AdminDashboardPage />);
    const close = await screen.findByRole('button', { name: 'Close shop now' });
    await user.click(screen.getByRole('button', { name: '12 hours' }));
    expect(close).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'No power' }));
    const before = Date.now();
    await user.click(close);
    const sent = post.mock.calls[0]![1] as { mode: string; reason: string; expires_at: string };
    expect(sent).toMatchObject({ mode: 'FORCE_CLOSED', reason: 'No power' });
    const hours = (Date.parse(sent.expires_at) - before) / 3_600_000;
    expect(hours).toBeGreaterThan(11.9);
    expect(hours).toBeLessThan(12); // this PC's clock may run a little ahead of the server's
  });

  it('a shop opened by hand can be closed at once, without going back to normal hours first (BD-132)', async () => {
    mockSse();
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/admin/store/overrides') return Promise.resolve({ override: { id: REFUND_UUID, mode: 'FORCE_OPEN', reason: 'Opening early', expires_at: '2026-12-14T12:00:00+05:30', created_at: NOW, created_by_name: 'Owner' } });
      if (path === '/store/availability') return Promise.resolve({ state: 'FORCE_OPEN', checkout_allowed: true });
      return notFound(path);
    });
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ id: REFUND_UUID });
    const user = userEvent.setup();
    admin(<AdminDashboardPage />);
    await user.click(await screen.findByRole('button', { name: '30 minutes' }));
    await user.click(screen.getByRole('button', { name: 'Gas finished' }));
    await user.click(screen.getByRole('button', { name: 'Close shop now' }));
    expect(post.mock.calls[0]![1]).toMatchObject({ mode: 'FORCE_CLOSED', reason: 'Gas finished' });
  });

  it('a festival day is closed all day or has its own times; a closed day carries none (#51, adminStore.ts DateOverrideBodySchema)', async () => {
    mockSse();
    vi.spyOn(apiClient, 'get').mockImplementation((path) => (path === '/admin/store/date-overrides' ? Promise.resolve({ overrides: [] }) : notFound(path)));
    const put = vi.spyOn(apiClient, 'put').mockResolvedValue({});
    const user = userEvent.setup();
    admin(<AdminDashboardPage />);
    await user.click(screen.getByRole('button', { name: 'Festival days' }));
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2099-01-14' } });
    await user.type(screen.getByLabelText('Name or reason'), 'Sankranti');
    await user.click(screen.getByRole('button', { name: 'Special hours' }));
    fireEvent.change(screen.getByLabelText('Festival day opens'), { target: { value: '17:00' } });
    await user.click(screen.getByRole('button', { name: 'Save this day' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put.mock.calls[0]!.slice(0, 2)).toEqual(['/admin/store/date-overrides/2099-01-14', { is_closed: false, reason: 'Sankranti', custom_shifts_json: [{ open_time_ist: '17:00', close_time_ist: '23:00', last_order_cutoff_min: 15 }] }]);
    await user.type(await screen.findByLabelText('Name or reason'), 'Holi');
    await user.click(screen.getByRole('button', { name: 'Closed all day' }));
    await user.click(screen.getByRole('button', { name: 'Save this day' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(put.mock.calls[1]![1]).toEqual({ is_closed: true, reason: 'Holi', custom_shifts_json: null });
  });

  it('#71 / #72 settings show what the server holds and save only the part that changed, whole, in a shape the server accepts (settings.ts, BD-128)', async () => {
    mockSse();
    const settings: StoreSettings = {
      kitchen_mode: { mode: 'PRINTER_KOT', kot_print_sla_sec: 90, kot_reprint_max_age_min: 15 },
      tax_config: { gst_mode: 'INCLUSIVE', gst_rate_bps: 500, sac_code: '996331' },
      pricing_defaults: { default_packaging_fee_paise: 700, default_delivery_fee_paise: 3150, default_free_delivery_above_paise: 45000, default_min_order_value_paise: 16000,
        max_order_value_paise: 500000, max_cod_order_value_paise: 120000, max_open_cod_orders_per_customer: 1 },
      merchant_legal: { legal_name: 'Demo Foods', trade_name: 'Demo Kitchen', address_line: 'Clock Tower, Nalgonda', gstin: '', fssai_number: '', support_phone_e164: '+919000000000',
        grievance_officer: { name: 'The Owner', email: 'old@example.test', phone_e164: '+919000000000' } },
      print_slip_config: {},
      festivals: {}, // BD-158: unset shows as {}
    };
    vi.spyOn(apiClient, 'get').mockImplementation((path) => (path === '/admin/settings' ? Promise.resolve({ settings }) : notFound(path)));
    const put = vi.spyOn(apiClient, 'put').mockResolvedValue({ settings });
    const user = userEvent.setup();
    admin(<AdminDashboardPage />);
    await user.click(await screen.findByRole('button', { name: 'Shop details' }));
    expect(await screen.findByLabelText(/^Largest cash order/)).toHaveValue(1200); // the server's, not a built-in guess
    expect(screen.getByLabelText(/^Largest online order/)).toHaveValue(5000);
    expect(screen.queryByLabelText(/^(Smallest order|Delivery charge|Free delivery)/)).toBeNull(); // one place for these: Delivery area (BD-133)
    const save = screen.getByRole('button', { name: 'Save details' });
    const fill = async (label: RegExp, value: string) => { await user.clear(screen.getByLabelText(label)); await user.type(screen.getByLabelText(label), value); };

    await user.click(save);
    expect(put).not.toHaveBeenCalled(); // nothing changed: the sample bill text is never saved by accident

    await fill(/^GST number/, '36abcde1234f1z5');
    await fill(/^Food licence/, '13624012000123');
    await fill(/^Phone for customers/, '98480 12345');
    await fill(/^Phone for complaints/, '+91 98480 12345');
    await fill(/^Email/, 'new@example.test');
    await user.click(save);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put.mock.calls[0]!.slice(0, 2)).toEqual(['/admin/settings', { merchant_legal: { ...settings.merchant_legal, gstin: '36ABCDE1234F1Z5', fssai_number: '13624012000123', support_phone_e164: '+919848012345',
      grievance_officer: { name: 'The Owner', email: 'new@example.test', phone_e164: '+919848012345' } } }]);

    await fill(/^Largest online order/, '1000'); // below the largest cash order: said in words, nothing sent
    await user.click(save);
    expect(await screen.findByText('The largest cash order cannot be more than the largest online order.')).toBeInTheDocument();
    expect(put).toHaveBeenCalledTimes(1);
    await fill(/^Largest online order/, '150'); // below the hidden shop default of ₹160, which the server would refuse
    await fill(/^Largest cash order/, '0');
    await fill(/^Cash orders at one time/, '2');
    await fill(/^GST rate/, '5.5');
    await user.click(save);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    const second = put.mock.calls[1]![1] as Partial<StoreSettings>;
    expect(second.pricing_defaults).toEqual({ ...settings.pricing_defaults, max_order_value_paise: 15000, max_cod_order_value_paise: 0, max_open_cod_orders_per_customer: 2, default_min_order_value_paise: 15000 });
    expect(second.tax_config).toEqual({ ...settings.tax_config, gst_rate_bps: 550 });
    expect(second).not.toHaveProperty('print_slip_config');

    // BD-140 (owner 2026-12-19): GST inside the menu price, or added on top
    const gst = within(screen.getByRole('group', { name: 'GST on menu prices' }));
    expect(gst.getByRole('button', { name: 'Inside the menu price' })).toHaveAttribute('aria-pressed', 'true');
    // Stryker 2026-12-20 (BD-146): the words for each GST choice, and the slip boxes' hints and limits
    expect(screen.getByText('The menu price already includes GST. The bill shows the GST inside it.')).toBeInTheDocument();
    expect(screen.getByText('Already inside your prices.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^GST rate/)).toBeRequired();
    expect(screen.getByLabelText(/^GST rate/)).toHaveAttribute('max', '28');
    expect(screen.getByText('1 to 3. A reprint is always one.')).toBeInTheDocument();
    expect(screen.getByText('Printed as a QR code at the bottom of the bill. Leave empty for none.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Bill copies/)).toBeRequired();
    expect(screen.getByLabelText(/^Bill copies/)).toHaveAttribute('type', 'number');
    expect(screen.getByLabelText(/^WhatsApp channel link/)).toHaveAttribute('type', 'url');
    expect(screen.getByLabelText(/^WhatsApp channel link/)).toHaveAttribute('maxLength', '120');
    await user.click(gst.getByRole('button', { name: 'Added on top' }));
    expect(screen.getByText(/Customers pay 5\.5% more than the menu price/)).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/^GST rate/));
    expect(screen.getByText(/Customers pay 0% more than the menu price/)).toBeInTheDocument(); // an empty box reads as 0, never "%"
    await user.type(screen.getByLabelText(/^GST rate/), '5.5');
    await user.click(save);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(3));
    expect((put.mock.calls[2]![1] as Partial<StoreSettings>).tax_config).toEqual({ ...settings.tax_config, gst_rate_bps: 550, gst_mode: 'EXCLUSIVE' });

    // BD-142 (owner 2026-12-19): two copies of each bill, and the WhatsApp channel as a QR code on it
    await fill(/^Bill copies/, '2');
    await fill(/^WhatsApp channel link/, 'https://example.com/join');
    await user.click(save);
    expect((await screen.findAllByText('WhatsApp channel link: paste the link of your channel, starting https://whatsapp.com/channel/')).length).toBeGreaterThan(0);
    expect(put).toHaveBeenCalledTimes(3);
    await fill(/^WhatsApp channel link/, 'https://whatsapp.com/channel/0029VaTestChannel123');
    await user.click(save);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(4));
    expect((put.mock.calls[3]![1] as Partial<StoreSettings>).print_slip_config!.bill).toMatchObject({ copies: 2, qr_url: 'https://whatsapp.com/channel/0029VaTestChannel123' });
    // Stryker 2026-12-20 (BD-146): the whole bill part, empty boxes left out, the hidden note/landmark switches kept on
    expect((put.mock.calls[3]![1] as Partial<StoreSettings>).print_slip_config!.bill).toEqual({ show_note: true, show_landmark: true, copies: 2, qr_url: 'https://whatsapp.com/channel/0029VaTestChannel123' });
    expect(screen.getByText('Added on top of your prices.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^GST rate/)).toHaveAttribute('type', 'number');
    expect(screen.getByLabelText(/^Bill copies/)).toHaveAttribute('max', '3');
    await fill(/^Name at the top/, 'BANGARU VAKILI');
    await fill(/^Address line/, 'CLOCK TOWER');
    await fill(/^Phone line/, 'PH 9000000000');
    await fill(/^Website/, 'ORDER.EXAMPLE.TEST');
    await user.type(screen.getByLabelText(/^Lines at the bottom/), '  THANK YOU  {Enter}{Enter}VISIT AGAIN');
    await user.click(save);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(5));
    expect((put.mock.calls[4]![1] as Partial<StoreSettings>).print_slip_config!.bill).toEqual({ header_name: 'BANGARU VAKILI', address_line: 'CLOCK TOWER', phone_line: 'PH 9000000000',
      support_url: 'ORDER.EXAMPLE.TEST', footer_lines: ['THANK YOU', 'VISIT AGAIN'], show_note: true, show_landmark: true, copies: 2, qr_url: 'https://whatsapp.com/channel/0029VaTestChannel123' });
  }, 30_000); // long walk through many screens: the full suite on one machine can pass 10 s (BD-146)

  it('#69 a staff edit sends only what the server takes; switching off is the Remove button, and a removed account has no edit (adminStore.ts, BD-128)', async () => {
    mockSse();
    const person = (id: string, name: string, is_active: boolean) => ({ id, name, phone_e164: '+919848000009', role: 'DELIVERY_BOY', is_active, is_on_duty: false, active_bags: 0, pin_change_required: false, created_at: NOW });
    vi.spyOn(apiClient, 'get').mockImplementation((path) => (path === '/admin/staff' ? Promise.resolve({ staff: [person(REFUND_UUID, 'Ravi', true), person(ORDER_UUID, 'Old Rider', false)] }) : notFound(path)));
    const patch = vi.spyOn(apiClient, 'patch').mockResolvedValue(undefined);
    const user = userEvent.setup();
    admin(<AdminStaffDevicesPage />);
    await screen.findByText('Old Rider');
    expect(screen.queryByRole('button', { name: 'Change Old Rider' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Change Ravi' }));
    expect(screen.queryByRole('checkbox', { name: /Account Active/i })).toBeNull();
    const name = screen.getByDisplayValue('Ravi');
    await user.clear(name);
    await user.type(name, 'Ravi Kumar');
    await user.click(screen.getByRole('button', { name: /^Save/i }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    const sent: StaffPatchBody = { name: 'Ravi Kumar' };
    expect(patch.mock.calls[0]![1]).toEqual(sent);
  });

  it('print-slip validation accepts a config the API returns without its optional bill or kot part (settings.ts PrintSlipConfig)', () => {
    const partial: PrintSlipConfig = {};
    expect(() => validatePrintSlipConfig(partial)).not.toThrow();
  });

  it('BD-28: the details form lives in sessionStorage while typing; localStorage gets it only after #6 succeeds with DPDP consent', async () => {
    const SID = '11111111-1111-4111-8111-111111111111';
    window.history.replaceState({}, '', '/checkout');
    window.localStorage.setItem('bvr_cookie_choice', 'all'); // and only with "Accept recommended" (BD-133)
    window.localStorage.setItem('bvr_cart_v1', JSON.stringify({
      items: { v1: { variant_id: 'v1', item_id: 'i1', name: 'Biryani', name_te: 'బిర్యానీ', variant_label: 'Full', variant_label_te: 'ఫుల్', diet_type: 'NON_VEG', unit_price_paise: 32000, qty: 1 } },
      special_instructions: '',
    }));
    writeStoredSessionId(SID);
    const pricing = { subtotal_paise: 32000, delivery_fee_paise: 0, packaging_fee_paise: 0, taxable_value_paise: 30476, cgst_paise: 762, sgst_paise: 762, round_off_paise: 0, total_paise: 32000, gst_mode: 'INCLUSIVE' };
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/zones') return Promise.resolve({ zones: [] });
      if (path === '/menu') return Promise.resolve({ menu_version: 9, categories: [] });
      return Promise.reject(new ApiClientError(401, 'UNAUTHENTICATED', 'guest'));
    });
    vi.spyOn(apiClient, 'patch').mockResolvedValue({ session_id: SID, status: 'CART', menu_version: 9, lines: [], special_instructions: null, zone_id: null, pricing, eta_min: 30, eta_label: '30 min', expires_at: '2026-12-14T23:59:00+05:30' });
    let detailsOk!: (v: unknown) => void;
    vi.spyOn(apiClient, 'post').mockImplementation((path) =>
      path.endsWith('/details') ? new Promise((ok) => (detailsOk = ok)) : Promise.resolve(undefined),
    );
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <CustomerCartProvider>
          <CheckoutPage />
        </CustomerCartProvider>
      </I18nProvider>,
    );

    await user.type(await screen.findByPlaceholderText('Ramesh Kumar'), 'Srinivas');
    await user.type(screen.getByPlaceholderText('98480 12345'), '9848012345');
    await user.type(screen.getByPlaceholderText('H.No 4-2-118'), '5-1-22');
    await user.type(screen.getByPlaceholderText('Ramagiri Main Road'), 'Ramagiri Rd');
    await user.type(screen.getByLabelText(/Nearby Landmark/i), 'Opp Clock Tower');
    const stored = () => JSON.stringify({ ...window.localStorage });
    expect(stored()).not.toContain('9848012345');
    expect(stored()).not.toContain('Srinivas');
    expect(JSON.stringify({ ...window.sessionStorage })).toContain('9848012345');

    await user.click(screen.getByRole('checkbox', { name: /I consent to Bangaru Vakili Family Restaurant/i }));
    await user.click(screen.getByRole('button', { name: /Continue to Payment/i }));
    await waitFor(() => expect(detailsOk).toBeTypeOf('function')); // #6 sent
    expect(stored()).not.toContain('9848012345'); // submitted, not yet accepted
    detailsOk({ status: 'PAYMENT_METHOD', zone_id: null, area_tag: 'Ramagiri', pricing, cod_unlocked_via_cookie: false });
    await waitFor(() => expect(stored()).toContain('9848012345'));
  });
});
