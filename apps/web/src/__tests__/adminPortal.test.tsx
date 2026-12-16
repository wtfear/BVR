import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import type { AdminMenuResponse, AdminZonesResponse, PrintSlipConfig, RefundsList } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import { AdminCustomersPage } from '../portals/admin/AdminCustomersPage';
import { AdminHealthSecurityPage } from '../portals/admin/AdminHealthSecurityPage';
import { AdminMenuPage } from '../portals/admin/AdminMenuPage';
import { AdminRefundsPage } from '../portals/admin/AdminRefundsPage';
import { AdminReportsPage } from '../portals/admin/AdminReportsPage';
import { AdminStaffDevicesPage } from '../portals/admin/AdminStaffDevicesPage';
import { AdminZonesPage } from '../portals/admin/AdminZonesPage';
import { AdminProvider } from '../portals/admin/AdminContext';
import { validatePrintSlipConfig } from '../portals/admin/adminUtils';
import * as sseModule from '../api/sse';

function makeValidSlip(): PrintSlipConfig {
  return {
    bill: {
      header_name: 'BANGARU VAKILI - NAGARAJU RESTAURANT',
      address_line: 'Demo Address, Nalgonda',
      phone_line: 'Support: 90000 00000',
      support_url: 'https://order.example.test',
      footer_lines: ['Thank you for ordering direct!'],
      show_note: true,
      show_landmark: true,
    },
    kot: {
      title: 'KITCHEN ORDER TICKET',
      footer_line: 'CHECK ITEMS BEFORE PACKING',
      buzzer: { beeps: 2, length: 3 },
      copies: 1,
    },
  };
}

function mockAdminSse() {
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

const ADMIN_STAFF = {
  id: 'adm-1',
  name: 'Nagaraju Owner',
  role: 'ADMIN' as const,
  is_on_duty: true,
  phone_e164: '+919848000001',
  pin_change_required: false,
};

function makeAdminMenu(): AdminMenuResponse {
  return {
    menu_version: 18,
    categories: [
      {
        id: 'cat-1',
        slug: 'biryanis',
        name: 'Biryanis',
        name_te: 'బిర్యానీలు',
        sort_order: 1,
        is_available: true,
        archived_at: null,
        items: [
          {
            id: 'item-1',
            category_id: 'cat-1',
            sku: 'CDB',
            name: 'Chicken Dum Biryani',
            name_te: 'చికెన్ దమ్ బిర్యానీ',
            description: 'Classic Nalgonda dum biryani',
            description_te: null,
            diet_type: 'NON_VEG',
            prep_time_min: 20,
            packaging_fee_paise: 1000,
            allergens: [],
            image_url: null,
            sort_order: 1,
            is_available: true,
            archived_at: null,
            price_paise: 29000,
            variants: [
              {
                id: 'var-1',
                sku_suffix: 'FULL',
                label: 'Full',
                label_te: 'ఫుల్',
                price_paise: 29000,
                is_default: true,
                sort_order: 1,
                is_available: true,
                archived_at: null,
              },
            ],
          },
        ],
      },
    ],
  };
}

// The full gate runs every suite in parallel: a 1 s default wait for a React update was seen to run out on 2026-12-15
// (pre-push, #58 patch spy). This file only (vitest isolates files): wait up to 5 s; a passing test is no slower.
configure({ asyncUtilTimeout: 5_000 });

describe('Sector 8 — Admin Validation, Menu, Zones, Refunds & DPDP Erasure', () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    {
      name: 'valid English ASCII config passes',
      mutate: (c: PrintSlipConfig) => c,
      expectError: false,
    },
    {
      name: 'rejects Telugu / non-ASCII on bill header',
      mutate: (c: PrintSlipConfig) => {
        c.bill!.header_name = 'బంగారు వాకిలి';
      },
      expectError: true,
    },
    {
      name: 'rejects leading/trailing whitespace in bill field',
      mutate: (c: PrintSlipConfig) => {
        c.bill!.address_line = '  Shivaji Nagar Nalgonda  ';
      },
      expectError: true,
    },
    {
      name: 'rejects statutory bill keyword FSSAI/GSTIN/TAX INVOICE/PREPAID/COLLECT',
      mutate: (c: PrintSlipConfig) => {
        c.bill!.footer_lines = ['TAX INVOICE PREPAID COLLECT'];
      },
      expectError: true,
    },
    {
      name: 'rejects rupee prices on KOT line',
      mutate: (c: PrintSlipConfig) => {
        c.kot!.title = 'Rs 290 Biryani';
      },
      expectError: true,
    },
    {
      name: 'rejects 10-digit phone leak on KOT footer',
      mutate: (c: PrintSlipConfig) => {
        c.kot!.footer_line = 'Call 9848012345';
      },
      expectError: true,
    },
  ])('validatePrintSlipConfig: $name', ({ mutate, expectError }) => {
    const cfg = makeValidSlip();
    mutate(cfg);
    const errors = validatePrintSlipConfig(cfg);
    if (expectError) {
      expect(errors.length).toBeGreaterThan(0);
    } else {
      expect(errors).toEqual([]);
    }
  });

  it('Menu enforces 1 default variant on #57 create, omits variants on #58 patch, uploads FormData via #63, and runs idempotent #64 bulk import', async () => {
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/admin/menu') return Promise.resolve(makeAdminMenu());
      throw new Error(`Unexpected GET ${path}`);
    });

    const postSpy = vi.spyOn(apiClient, 'post').mockImplementation((path) => {
      if (path === '/admin/menu/items') return Promise.resolve({ id: 'item-new' });
      if (path === '/admin/menu/bulk-import') {
        return Promise.resolve({
          categories_upserted: 1,
          items_upserted: 2,
          variants_upserted: 4,
          menu_version: 19,
        });
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    const patchSpy = vi.spyOn(apiClient, 'patch').mockResolvedValue({ ok: true });
    const uploadSpy = vi
      .spyOn(apiClient, 'upload')
      .mockResolvedValue({ image_url: 'https://r2.example/item-1.webp' });

    // Mock Image & URL.createObjectURL so prepareMenuWebpUpload processes WebP cleanly in jsdom
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: () => 'blob:mock-webp',
      revokeObjectURL: vi.fn(),
    });
    class MockImage {
      width = 800;
      height = 600;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', MockImage);

    const user = userEvent.setup();
    render(
      <I18nProvider>
        <AdminMenuPage />
      </I18nProvider>,
    );

    await screen.findByText(/menu_version: v18/i);

    // #58 PATCH item omits variants key strictly
    const nameInput = screen.getByLabelText('Name (EN)');
    await waitFor(() => expect(nameInput).toHaveValue('Chicken Dum Biryani'));
    fireEvent.change(nameInput, { target: { value: 'Royal Chicken Biryani' } });
    await user.click(screen.getByRole('button', { name: /Save Dish Changes \(#58\)/i }));
    await waitFor(() => expect(patchSpy).toHaveBeenCalled());
    const patchBody = patchSpy.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(patchBody).toEqual({ name: 'Royal Chicken Biryani' });
    expect('variants' in patchBody).toBe(false);

    // #63 FormData image upload
    const fileInput = screen.getByLabelText(/Upload Dish Photo/i);
    const webpFile = new File(['RIFF....WEBP'], 'biryani.webp', { type: 'image/webp' });
    await user.upload(fileInput, webpFile);
    await waitFor(() =>
      expect(uploadSpy).toHaveBeenCalledWith(
        '/admin/menu/item-1/image',
        expect.any(FormData),
        { staffAuth: true },
      ),
    );

    // #57 Create Dish always passes strictly 1 is_default: true variant
    await user.click(screen.getByRole('button', { name: '+ Add Dish' }));
    await user.type(screen.getByLabelText('Dish Name (EN)'), 'Paneer Dum Biryani');
    await user.click(screen.getByRole('button', { name: '+ Variant' }));
    const labelInputs = screen.getAllByPlaceholderText('Label');
    await user.type(labelInputs[1]!, 'Half');
    await user.click(screen.getByRole('button', { name: 'Create Dish' }));

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/admin/menu/items',
        expect.objectContaining({ name: 'Paneer Dum Biryani' }),
        { staffAuth: true },
      ),
    );
    const createdPayload = postSpy.mock.calls.find(([p]) => p === '/admin/menu/items')?.[1] as {
      variants: Array<{ is_default: boolean }>;
    };
    expect(createdPayload.variants.filter((v) => v.is_default)).toHaveLength(1);

    // #64 Bulk Import JSON sends idempotent: true
    await user.click(screen.getByRole('button', { name: /Bulk Import JSON \(#64\)/i }));
    fireEvent.change(screen.getByPlaceholderText(/\{ "categories": \[\.\.\.\], "items": \[\.\.\.\] \}/i), {
      target: { value: '{"categories":[],"items":[]}' },
    });
    await user.click(screen.getByRole('button', { name: 'Run Idempotent Import' }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/admin/menu/bulk-import',
        { categories: [], items: [] },
        expect.objectContaining({ idempotent: true, staffAuth: true }),
      ),
    );
  });

  it('Zones (#65/#66) enforces RADIUS type and 100-25000m bounds; Refunds (#33/#34) sends idempotent PG & manual ARN', async () => {
    mockAdminSse();

    const emptyZones: AdminZonesResponse = { zones: [] };
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/store/availability') return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
      if (path === '/admin/zones') return Promise.resolve(emptyZones);
      if (path === '/refunds') {
        // A-7 contract shape (Slice 3.2): `{ data, pagination }`; #33/#34 take the uuid `id` (here 'ref-1'/'ref-2').
        const row = (id: string, code: string, amount: number, status: RefundsList['data'][number]['status'], reason: string) => ({
          id, refund_id: `rf_${id}`, order_id: `ord-${id}`, display_code: code, gateway_order_id: `cf_${id}`, amount_paise: amount,
          status, refund_speed: 'STANDARD', reason, failure_reason: null, cf_refund_id: null, refund_arn: null,
          created_at: '2026-12-12T12:00:00Z', initiated_at: null, confirmed_at: null,
        });
        const list: RefundsList = {
          data: [row('ref-1', 'NLG-REF-1', 54000, 'REFUND_DUE', 'STOCK_CONFLICT'), row('ref-2', 'NLG-REF-2', 43000, 'REFUND_FAILED', 'Counter Cancel')],
          pagination: { limit: 50, next_cursor: null, has_more: false },
        };
        return Promise.resolve(list);
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({
      id: 'zone-1',
      refund_id: 'ref-1',
      cf_refund_id: 'cf-1',
      status: 'CONFIRMED',
    });

    const user = userEvent.setup();
    const { unmount } = render(
      <I18nProvider>
        <AdminZonesPage />
      </I18nProvider>,
    );

    await screen.findByText(/Create Radius Zone \(#65\)/i);
    const radiusInput = screen.getByLabelText(/Radius \(100–25,000 m\)/i);
    fireEvent.change(radiusInput, { target: { value: '50' } });
    fireEvent.submit(radiusInput.closest('form')!);
    expect(screen.getByText(/Radius must be an integer between 100m and 25,000m\./i)).toBeInTheDocument();

    fireEvent.change(radiusInput, { target: { value: '5000' } });
    fireEvent.submit(radiusInput.closest('form')!);
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/admin/zones',
        expect.objectContaining({
          zone_type: 'RADIUS',
          geojson: expect.objectContaining({
            geometry: expect.objectContaining({ type: 'Point' }),
            properties: { radius_m: 5000 },
          }),
        }),
        { staffAuth: true },
      ),
    );
    unmount();

    // Refunds #33 INSTANT + #34 Manual ARN
    render(
      <I18nProvider>
        <AdminProvider staff={ADMIN_STAFF} logout={vi.fn()}>
          <AdminRefundsPage />
        </AdminProvider>
      </I18nProvider>,
    );

    await screen.findByText('NLG-REF-1');
    const execBtns = screen.getAllByRole('button', { name: /Execute PG \(#33\)/i });
    await user.click(execBtns[0]!);
    await user.click(screen.getByRole('radio', { name: /INSTANT/i }));
    await user.click(screen.getByRole('button', { name: /Execute INSTANT Refund/i }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/refunds/ref-1/execute',
        { refund_speed: 'INSTANT' },
        expect.objectContaining({ idempotent: true, staffAuth: true }),
      ),
    );

    const manualBtns = screen.getAllByRole('button', { name: /Manual ARN \(#34\)/i });
    await user.click(manualBtns[1]!);
    await user.type(await screen.findByPlaceholderText(/ARN6344019/), 'ARN8899001');
    await user.click(screen.getByRole('button', { name: /Mark MANUAL_DASHBOARD_CONFIRMED/i }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/refunds/ref-2/manual-confirm',
        expect.objectContaining({ refund_arn: 'ARN8899001' }),
        expect.objectContaining({ idempotent: true, staffAuth: true }),
      ),
    );
  });

  it('Customers uses A-8 lookup (phone & NLG display_code), A-26 PATCH block/unblock, open_orders #76 hint & ANONYMIZE gate; Health handles 404/501 and OTP recovery codes', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path === '/admin/health') {
        return Promise.reject(new ApiClientError(501, 'NOT_IMPLEMENTED', 'Health route pending'));
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    const postSpy = vi.spyOn(apiClient, 'post').mockImplementation((path, body) => {
      if (path === '/admin/customers/lookup') {
        const req = body as { phone?: string; display_code?: string };
        if (req.display_code === 'NLG-261213-101') {
          return Promise.resolve({ customer: null });
        }
        return Promise.resolve({
          customer: {
            id: 'cust-42',
            name: 'Venkat Rao',
            phone_masked: '+91******2345',
            delivered_orders_count: 5,
            open_orders: req.phone === '9848012345' ? 1 : 0,
            is_blocked: false,
            created_at: '2026-10-01T10:00:00Z',
            last_order_at: '2026-12-12T12:00:00Z',
          },
        });
      }
      if (path === '/admin/customers/cust-42/anonymize') {
        return Promise.resolve({
          customer_id: 'cust-42',
          anonymized_at: '2026-12-12T12:30:00Z',
          orders_scrubbed: 5,
        });
      }
      if (path === '/admin/security/recovery-codes') {
        return Promise.resolve({ challenge_id: 'sec-chal-1' });
      }
      if (path === '/admin/security/recovery-codes/confirm') {
        return Promise.resolve({
          codes: ['BV8K-492M', 'BV3P-718Q'],
        });
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    const patchSpy = vi.spyOn(apiClient, 'patch').mockImplementation((path, body) => {
      if (path === '/admin/customers/cust-42') {
        const b = body as { is_blocked: boolean; reason: string };
        return Promise.resolve({ id: 'cust-42', is_blocked: b.is_blocked });
      }
      throw new Error(`Unexpected PATCH ${path}`);
    });

    const user = userEvent.setup();
    const { unmount } = render(
      <I18nProvider>
        <AdminCustomersPage />
      </I18nProvider>,
    );

    const searchInput = screen.getByPlaceholderText(/Exact mobile \(\+91XXXXXXXXXX\) or order code/i);
    await user.type(searchInput, '9848012345');
    await user.click(screen.getByRole('button', { name: 'Lookup Customer' }));

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/admin/customers/lookup',
        { phone: '9848012345' },
        { staffAuth: true },
      ),
    );
    expect(getSpy).not.toHaveBeenCalled();

    expect(await screen.findByText(/Mobile: \+91\*{6}2345/i)).toBeInTheDocument();
    expect(screen.getByText(/Open orders detected \(1\):/i)).toBeInTheDocument();
    expect(screen.getByText(/Created:/i)).toBeInTheDocument();
    expect(screen.getByText(/Last Order:/i)).toBeInTheDocument();

    // A-26 Block Customer -> Unblock Customer via PATCH /admin/customers/:id
    const reasonInput = screen.getByLabelText(/Block \/ Unblock Customer Audit Reason/i);
    await user.type(reasonInput, 'Repeated COD rejections');
    await user.click(screen.getByRole('button', { name: /Block Customer \(A-26\)/i }));

    await waitFor(() =>
      expect(patchSpy).toHaveBeenCalledWith(
        '/admin/customers/cust-42',
        { is_blocked: true, reason: 'Repeated COD rejections' },
        { staffAuth: true },
      ),
    );
    expect(await screen.findByRole('button', { name: /Unblock Customer \(A-26\)/i })).toBeInTheDocument();

    await user.type(reasonInput, 'Manager review cleared');
    await user.click(screen.getByRole('button', { name: /Unblock Customer \(A-26\)/i }));
    await waitFor(() =>
      expect(patchSpy).toHaveBeenCalledWith(
        '/admin/customers/cust-42',
        { is_blocked: false, reason: 'Manager review cleared' },
        { staffAuth: true },
      ),
    );
    expect(await screen.findByRole('button', { name: /Block Customer \(A-26\)/i })).toBeInTheDocument();

    // A-8 Display code lookup (normalized uppercase) returning customer: null shows clean empty state without ErrorBanner
    fireEvent.change(searchInput, { target: { value: 'nlg-261213-101' } });
    await user.click(screen.getByRole('button', { name: 'Lookup Customer' }));

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/admin/customers/lookup',
        { display_code: 'NLG-261213-101' },
        { staffAuth: true },
      ),
    );
    expect(await screen.findByText(/No matching customer found/i)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Re-lookup customer without open orders -> #76 DPDP Anonymize requires ANONYMIZE
    fireEvent.change(searchInput, { target: { value: '+919848012345' } });
    await user.click(screen.getByRole('button', { name: 'Lookup Customer' }));
    await screen.findByText(/Mobile: \+91\*{6}2345/i);

    await user.click(screen.getByRole('button', { name: /Anonymize Customer PII \(#76\)/i }));

    const confirmAnon = screen.getByRole('button', { name: 'Confirm Irreversible Erasure' });
    expect(confirmAnon).toBeDisabled();
    await user.type(screen.getByPlaceholderText('ANONYMIZE'), 'anonymize');
    expect(confirmAnon).toBeDisabled();
    await user.clear(screen.getByPlaceholderText('ANONYMIZE'));
    await user.type(screen.getByPlaceholderText('ANONYMIZE'), 'ANONYMIZE');
    expect(confirmAnon).toBeEnabled();
    await user.click(confirmAnon);

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/admin/customers/cust-42/anonymize',
        expect.objectContaining({ reason: expect.any(String) }),
        expect.objectContaining({ idempotent: true, staffAuth: true }),
      ),
    );
    unmount();

    // 501 Health renders PendingEndpointNotice & Recovery Codes require 6-digit OTP step-up
    render(
      <I18nProvider>
        <AdminHealthSecurityPage />
      </I18nProvider>,
    );

    await screen.findByText(/Backend endpoint pending sync \(GET \/api\/admin\/health \(#77\)\)/i);
    await user.click(screen.getByRole('button', { name: /Generate New 10 Codes \(Requires WA OTP\)/i }));

    const otpInput = await screen.findByPlaceholderText('6-digit OTP');
    await user.type(otpInput, '123456');
    await user.click(screen.getByRole('button', { name: /Reveal 10 Recovery Codes \(A-22\)/i }));

    expect(postSpy).toHaveBeenCalledWith(
      '/admin/security/recovery-codes/confirm',
      { challenge_id: 'sec-chal-1', otp: '123456' },
      { staffAuth: true },
    );
    expect(await screen.findByText('BV8K-492M')).toBeInTheDocument();
  });

  it('AdminReportsPage GST CSV export (#74) retries after 401 by calling POST /api/auth/staff/refresh with JSON empty body', async () => {
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path.startsWith('/admin/reports/daily-ledger')) {
        return Promise.resolve({ days: [], shift_discrepancies: [] });
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:mock-gst-csv'),
      revokeObjectURL: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    let exportCalls = 0;
    const fetchSpy = vi.fn<typeof fetch>((input) => {
      const url = String(input);
      if (url.startsWith('/api/admin/reports/gst-export')) {
        exportCalls += 1;
        if (exportCalls === 1) {
          return Promise.resolve(new Response('Unauthorized', { status: 401 }));
        }
        return Promise.resolve(
          new Response('date_ist,total_paise\n2026-12-13,59800\n', {
            status: 200,
            headers: { 'Content-Type': 'text/csv' },
          }),
        );
      }
      if (url === '/api/auth/staff/refresh') {
        return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
      }
      throw new Error(`Unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchSpy);

    const user = userEvent.setup();
    render(
      <I18nProvider>
        <AdminReportsPage />
      </I18nProvider>,
    );

    const exportBtn = await screen.findByRole('button', { name: /Export GST CSV for CA \(#74\)/i });
    await user.click(exportBtn);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    const [firstUrl] = fetchSpy.mock.calls[0] ?? [];
    const [refreshUrl, refreshInit] = fetchSpy.mock.calls[1] ?? [];
    const [retryUrl] = fetchSpy.mock.calls[2] ?? [];

    expect(String(firstUrl)).toMatch(/^\/api\/admin\/reports\/gst-export\?/);
    expect(refreshUrl).toBe('/api/auth/staff/refresh');
    expect(refreshInit).toMatchObject({
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(String(retryUrl)).toMatch(/^\/api\/admin\/reports\/gst-export\?/);
  });
});

// SLICE_4_PLAN 4.10 (race found 2026-12-15): loadMenu depended on the selection it sets, so opening the page fetched
// #56 twice, every dish click refetched the whole menu, and an older reply could overwrite a newer one.
describe("AdminMenuPage loads the menu once and never lets an older reply win (4.10)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function twoItemMenu(version: number): AdminMenuResponse {
    const m = makeAdminMenu();
    m.menu_version = version;
    const first = m.categories[0]!.items[0]!;
    m.categories[0]!.items.push({ ...first, id: "item-2", sku: "MB", name: "Mutton Biryani", sort_order: 2,
      variants: first.variants.map((v) => ({ ...v, id: "var-2" })) });
    return m;
  }

  it("fetches #56 once on open and not again when another dish is selected", async () => {
    const getSpy = vi.spyOn(apiClient, "get").mockImplementation((path) => {
      if (path === "/admin/menu") return Promise.resolve(twoItemMenu(18));
      throw new Error(`Unexpected GET ${path}`);
    });
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <AdminMenuPage />
      </I18nProvider>,
    );
    await screen.findByText(/menu_version: v18/i);
    await waitFor(() => expect(screen.getByLabelText("Name (EN)")).toHaveValue("Chicken Dum Biryani"));
    await new Promise((r) => setTimeout(r, 50));
    expect(getSpy.mock.calls.filter(([p]) => p === "/admin/menu")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: /Mutton Biryani/ }));
    await waitFor(() => expect(screen.getByLabelText("Name (EN)")).toHaveValue("Mutton Biryani"));
    await new Promise((r) => setTimeout(r, 50));
    expect(getSpy.mock.calls.filter(([p]) => p === "/admin/menu")).toHaveLength(1);
  });

  it("ignores a slow older #56 reply that arrives after a newer one", async () => {
    // Every action button is disabled while one runs, so overlapping loads come from a remount: StrictMode runs the
    // mount effect twice (two GETs in flight). The newer reply (v20) lands first; the older (v19) must not overwrite it.
    const replies: Array<(m: AdminMenuResponse) => void> = [];
    vi.spyOn(apiClient, "get").mockImplementation((path) => {
      if (path !== "/admin/menu") throw new Error(`Unexpected GET ${path}`);
      return new Promise<AdminMenuResponse>((resolve) => replies.push(resolve));
    });
    render(
      <StrictMode>
        <I18nProvider>
          <AdminMenuPage />
        </I18nProvider>
      </StrictMode>,
    );
    await waitFor(() => expect(replies).toHaveLength(2));
    await act(async () => { replies[1]!(twoItemMenu(20)); });
    await screen.findByText(/menu_version: v20/i);
    await act(async () => { replies[0]!(twoItemMenu(19)); });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText(/menu_version: v20/i)).toBeInTheDocument();
    expect(screen.queryByText(/menu_version: v19/i)).not.toBeInTheDocument();
  });
});

describe('AdminStaffDevicesPage says in the form why an account is refused (#68)', () => {
  afterEach(() => vi.restoreAllMocks());
  it('shows each server reason inside the open dialog, clears it on reopen, and sends role ADMIN', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue({ staff: [], devices: [], tokens: [] });
    const refused = (reason: string) => new ApiClientError(400, 'VALIDATION_ERROR', 'Please check the highlighted fields.', { fields: ['pin'], reason });
    const post = vi.spyOn(apiClient, 'post').mockRejectedValueOnce(refused('WEAK_PIN')).mockRejectedValueOnce(refused('PHONE_IN_USE')).mockResolvedValue({});
    const user = userEvent.setup();
    render(<I18nProvider><AdminStaffDevicesPage /></I18nProvider>);
    await user.click(await screen.findByRole('button', { name: /Add Staff/ }));
    const dialog = () => screen.getByRole('dialog');
    await user.type(within(dialog()).getByLabelText('Full Name'), 'Second Admin');
    await user.type(within(dialog()).getByLabelText(/^Mobile/), '9812300010');
    await user.selectOptions(within(dialog()).getByLabelText('Role'), 'ADMIN');
    await user.type(within(dialog()).getByLabelText(/PIN/), '123456');
    await user.click(within(dialog()).getByRole('button', { name: 'Create Staff' }));
    expect(await within(dialog()).findByText(/too easy to guess/)).toBeTruthy();
    expect(screen.getAllByText(/too easy to guess/)).toHaveLength(1); // not a second copy behind the dialog
    await user.click(within(dialog()).getByRole('button', { name: 'Create Staff' }));
    expect(await within(dialog()).findByText(/already has an account/)).toBeTruthy();
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: /Add Staff/ }));
    expect(within(dialog()).queryByText(/already has an account/)).toBeNull();
    await user.click(within(dialog()).getByRole('button', { name: 'Create Staff' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(post).toHaveBeenLastCalledWith('/admin/staff', { name: 'Second Admin', phone: '9812300010', role: 'ADMIN', pin: '123456' }, { staffAuth: true });
  });
});
