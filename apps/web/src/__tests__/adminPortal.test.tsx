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

  it('Menu: a changed dish sends only what changed (#58), a photo goes up as a file (#63), a new dish has one main size (#57), and a menu file is sent with one safe key (#64)', async () => {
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

    await user.click(await screen.findByRole('button', { name: 'Change Chicken Dum Biryani' }));
    const dialog = () => within(screen.getByRole('dialog'));
    expect(dialog().getByLabelText('Dish name')).toHaveValue('Chicken Dum Biryani');
    fireEvent.change(dialog().getByLabelText('Dish name'), { target: { value: 'Royal Chicken Biryani' } });
    await user.click(dialog().getByRole('button', { name: 'Save dish' }));
    await waitFor(() => expect(patchSpy).toHaveBeenCalled());
    const patchBody = patchSpy.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(patchBody).toEqual({ name: 'Royal Chicken Biryani' });
    expect('variants' in patchBody).toBe(false);

    // #63 FormData image upload
    fireEvent.change(dialog().getByLabelText('About this dish'), { target: { value: 'Typed before the photo' } });
    const fileInput = dialog().getByLabelText('Add photo');
    const webpFile = new File(['RIFF....WEBP'], 'biryani.webp', { type: 'image/webp' });
    await user.upload(fileInput, webpFile);
    await waitFor(() =>
      expect(uploadSpy).toHaveBeenCalledWith(
        '/admin/menu/item-1/image',
        expect.any(FormData),
        { staffAuth: true },
      ),
    );

    expect(await dialog().findByText('The photo is saved.')).toBeInTheDocument();
    expect(dialog().getByLabelText('About this dish')).toHaveValue('Typed before the photo'); // reading the menu again keeps it
    await user.click(dialog().getByRole('button', { name: 'Close' }));

    await user.click(screen.getByRole('button', { name: 'Add dish' }));
    await user.type(dialog().getByLabelText('Dish name'), 'Paneer Dum Biryani');
    await user.type(dialog().getByLabelText('Size 1 price'), '290');
    await user.type(dialog().getByLabelText('Cooking time (minutes)'), '20');
    await user.click(dialog().getByRole('button', { name: 'Add another size' }));
    await user.type(dialog().getByLabelText('Size 2 name'), 'Half');
    await user.type(dialog().getByLabelText('Size 2 price'), '160.50');
    // BD-138 d: a new dish can take its photo at once; it goes up after the dish exists
    await user.upload(dialog().getByLabelText('Photo (optional)'), new File(['RIFF....WEBP'], 'paneer.webp', { type: 'image/webp' }));
    expect(uploadSpy).toHaveBeenCalledTimes(1); // nothing is sent before the dish is saved
    expect(dialog().getByText('Photo: paneer.webp')).toBeInTheDocument(); // Stryker 2026-12-20 (BD-146)
    await user.click(dialog().getByRole('button', { name: 'Add to menu' }));
    await waitFor(() => expect(uploadSpy).toHaveBeenLastCalledWith('/admin/menu/item-new/image', expect.any(FormData), { staffAuth: true }));

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/admin/menu/items',
        expect.objectContaining({ name: 'Paneer Dum Biryani' }),
        { staffAuth: true },
      ),
    );
    const createdPayload = postSpy.mock.calls.find(([p]) => p === '/admin/menu/items')?.[1] as {
      variants: Array<{ label: string; price_paise: number; is_default: boolean }>;
    };
    expect(createdPayload.variants).toMatchObject([{ label: 'Full', price_paise: 29000, is_default: true }, { label: 'Half', price_paise: 16050, is_default: false }]);

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Stryker 2026-12-20 (BD-146): the owner is told what happened to the photo, every way it can go (BD-138 d)
    expect(await screen.findByText('Paneer Dum Biryani is on the menu with its photo.')).toBeInTheDocument();
    const addDish = async (name: string, photo: boolean) => {
      await user.click(screen.getByRole('button', { name: 'Add dish' }));
      await user.type(dialog().getByLabelText('Dish name'), name);
      await user.type(dialog().getByLabelText('Size 1 price'), '120');
      await user.type(dialog().getByLabelText('Cooking time (minutes)'), '15');
      if (photo) await user.upload(dialog().getByLabelText('Photo (optional)'), new File(['RIFF....WEBP'], 'x.webp', { type: 'image/webp' }));
      else expect(dialog().getByText('Photo (optional)', { selector: 'label' })).toBeInTheDocument();
      await user.click(dialog().getByRole('button', { name: 'Add to menu' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    };
    const uploads = uploadSpy.mock.calls.length;
    await addDish('Plain Rice', false);
    expect(await screen.findByText('Plain Rice is on the menu. Open it to add a photo.')).toBeInTheDocument();
    expect(uploadSpy.mock.calls.length).toBe(uploads);
    uploadSpy.mockRejectedValueOnce(new ApiClientError(502, 'STORAGE_UNAVAILABLE', 'down'));
    await addDish('Curd Rice', true);
    expect(await screen.findByText('Curd Rice is on the menu, but the photo did not save. Open the dish to add it again.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Import menu file' }));
    const paste = dialog().getByLabelText('Or paste its text here');
    fireEvent.change(paste, { target: { value: 'not a menu' } });
    await user.click(dialog().getByRole('button', { name: 'Import the menu' }));
    expect(await dialog().findByText(/This is not a menu file/)).toBeInTheDocument();
    fireEvent.change(paste, { target: { value: '{"categories":[],"items":[]}' } });
    await user.click(dialog().getByRole('button', { name: 'Import the menu' }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/admin/menu/bulk-import',
        { categories: [], items: [] },
        expect.objectContaining({ idempotent: true, staffAuth: true }),
      ),
    );
  }, 30_000); // long walk through many screens: the full suite on one machine can pass 10 s (BD-146)

  // BD-141 (owner 2026-12-19): "increase by some percentage, decrease to some percentage"
  it('Menu: change prices by a percentage shows every new price first, then sends one safe request with the menu version it showed (A-29)', async () => {
    const m = makeAdminMenu();
    const dish = m.categories[0]!.items[0]!;
    dish.variants.push({ ...dish.variants[0]!, id: 'var-2', sku_suffix: 'HALF', label: 'Half', price_paise: 15_000, is_default: false },
      { ...dish.variants[0]!, id: 'var-3', sku_suffix: 'OLD', label: 'Old size', price_paise: 20_000, is_default: false, archived_at: '2026-12-01T00:00:00Z' });
    vi.spyOn(apiClient, 'get').mockResolvedValue(m as never);
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ menu_version: 19, changed: 2 });
    const user = userEvent.setup();
    render(<I18nProvider><AdminMenuPage /></I18nProvider>);

    await user.click(await screen.findByRole('button', { name: 'Change prices' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByLabelText('By how much (%)'), '3');
    const row = (name: string) => dialog.getByText(name).closest('li')!.textContent;
    expect(row('Chicken Dum Biryani · Full')).toMatch(/₹290\s*→\s*₹299/); // ₹298.70 → ₹299
    expect(row('Chicken Dum Biryani · Half')).toMatch(/₹150\s*→\s*₹155/); // ₹154.50 → ₹155, halves up
    expect(dialog.queryByText(/Old size/)).toBeNull(); // a removed size is not changed
    await user.click(dialog.getByRole('button', { name: 'Lower prices' }));
    expect(row('Chicken Dum Biryani · Full')).toMatch(/₹290\s*→\s*₹281/); // ₹281.30 → ₹281
    await user.click(dialog.getByRole('button', { name: 'Raise prices' }));
    await user.click(dialog.getByRole('button', { name: 'Change 2 prices' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/menu/reprice', { percent_bps: 300, expected_menu_version: 18 }, expect.objectContaining({ idempotent: true, staffAuth: true })));
    expect(await screen.findByText('2 prices changed. Customers see them now.')).toBeInTheDocument();
  });

  // Stryker 2026-12-20 (BD-146): the limits of the percentage box, one group only, a one-portion "Standard" dish by its
  // name alone, a change of nothing, one price in the words, and a refused change that reloads the menu (A-29, BD-141)
  it('Menu: change prices refuses 0 and over 50, works on one group, and shows a refusal then reloads', async () => {
    const m = makeAdminMenu();
    const base = m.categories[0]!.items[0]!;
    const one = (id: string, name: string, paise: number) => ({ ...base, id, category_id: 'cat-2', sku: id, name, price_paise: paise,
      variants: [{ ...base.variants[0]!, id: `${id}-v`, label: 'Standard', price_paise: paise }] });
    m.categories.push({ ...m.categories[0]!, id: 'cat-2', slug: 'drinks', name: 'Drinks', items: [one('tea', 'Tea', 1_000), one('lassi', 'Lassi', 6_000)] });
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue(m as never);
    const post = vi.spyOn(apiClient, 'post')
      .mockRejectedValueOnce(new ApiClientError(409, 'VERSION_CONFLICT', 'The menu changed.', { reason: 'MENU_CHANGED' }))
      .mockResolvedValueOnce({ menu_version: 19, changed: 1 });
    const user = userEvent.setup();
    render(<I18nProvider><AdminMenuPage /></I18nProvider>);
    await user.click(await screen.findByRole('button', { name: 'Change prices' }));
    const dialog = within(screen.getByRole('dialog'));
    const box = dialog.getByLabelText('By how much (%)');
    for (const typed of ['0', '51', '-3']) {
      await user.clear(box); await user.type(box, typed);
      expect(dialog.queryByText(/will change|No price changes/)).toBeNull();
      expect(dialog.getByRole('button', { name: 'Change 0 prices' })).toBeDisabled();
    }
    await user.clear(box); await user.type(box, '50');
    expect(dialog.getByText('3 prices will change:')).toBeInTheDocument(); // 50 is allowed: biryani, tea and lassi
    await user.clear(box); await user.type(box, '0.01');
    expect(dialog.getByText('No price changes.')).toBeInTheDocument(); // every new price rounds back to the old one
    expect(dialog.getByRole('button', { name: 'Change 0 prices' })).toBeDisabled();
    await user.clear(box); await user.type(box, '3');
    await user.selectOptions(dialog.getByLabelText('Which dishes'), 'cat-2');
    expect(dialog.getByText('1 price will change:')).toBeInTheDocument(); // tea ₹10.30 → ₹10 does not change
    expect(dialog.getByText('Lassi').closest('li')!.textContent).toMatch(/₹60\s*→\s*₹62/); // one Standard portion: its name only
    expect(dialog.queryByText(/Chicken Dum Biryani/)).toBeNull();
    const loads = get.mock.calls.length;
    await user.click(dialog.getByRole('button', { name: 'Change 1 price' }));
    expect(await dialog.findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(loads)); // the menu as it is now
    expect(post).toHaveBeenLastCalledWith('/admin/menu/reprice', { percent_bps: 300, expected_menu_version: 18, category_id: 'cat-2' }, expect.objectContaining({ idempotent: true }));
    await user.click(dialog.getByRole('button', { name: 'Change 1 price' }));
    expect(await screen.findByText('1 price changed. Customers see them now.')).toBeInTheDocument();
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
      if (path === '/admin/health') return Promise.reject(new Error('not in this test')); // the Admin bar's first look (BD-148)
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

    const distance = await screen.findByLabelText('Kilometres');
    expect(screen.getByLabelText('Delivery charge (₹)')).toHaveValue(null); // no invented price (BD-103)
    expect(screen.queryByText(/latitude|longitude|17\.05/i)).toBeNull();
    fireEvent.change(distance, { target: { value: '0.05' } });
    fireEvent.submit(distance.closest('form')!);
    expect(screen.getByText('Choose a distance from 0.1 km to 25 km.')).toBeInTheDocument();

    fireEvent.change(distance, { target: { value: '5' } });
    await user.click(screen.getByRole('button', { name: 'Clock Tower' }));
    await user.type(screen.getByLabelText('Name of this area'), 'Nalgonda town');
    await user.type(screen.getByLabelText('Delivery charge (₹)'), '30');
    await user.type(screen.getByLabelText('Smallest order (₹)'), '149');
    await user.type(screen.getByLabelText('Delivery time (minutes)'), '35');
    await user.click(screen.getByRole('button', { name: 'Add this area' }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/admin/zones',
        expect.objectContaining({
          zone_type: 'RADIUS',
          delivery_fee_paise: 3000,
          free_delivery_above_paise: null, // a new area never starts with free delivery
          geojson: expect.objectContaining({
            geometry: { type: 'Point', coordinates: [79.2667, 17.0542] },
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
    await user.click(screen.getByRole('button', { name: 'Send refund' }));
    await user.click(screen.getByRole('radio', { name: /Instant/ }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send refund' }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/refunds/ref-1/execute',
        { refund_speed: 'INSTANT' },
        expect.objectContaining({ idempotent: true, staffAuth: true }),
      ),
    );

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getAllByRole('button', { name: 'Already refunded' })[1]!);
    const paid = within(screen.getByRole('dialog'));
    await user.type(paid.getAllByRole('textbox')[0]!, 'ARN8899001');
    await user.click(paid.getAllByRole('button').at(-1)!);
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/refunds/ref-2/manual-confirm',
        expect.objectContaining({ refund_arn: 'ARN8899001' }),
        expect.objectContaining({ idempotent: true, staffAuth: true }),
      ),
    );
  });

  it('Customers: recent orders first; find, block, unblock and delete details, and the number never goes into an address (A-8, A-26, #76)', async () => {
    mockAdminSse();
    const order = { id: 'o1', display_code: 'NLG-261216-003', status: 'DELIVERED', created_at: '2026-12-16T08:00:00Z', area_tag: 'Ramagiri', pricing: { total_paise: 31500 }, customer: { name: 'Venkat Rao', phone_e164: '+919848012345' } };
    const getSpy = vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (path.startsWith('/orders?')) return Promise.resolve({ data: [order], pagination: {} });
      return Promise.resolve({ state: 'OPEN', checkout_allowed: true });
    });
    let openOrders = 1;
    const postSpy = vi.spyOn(apiClient, 'post').mockImplementation((path, body) => {
      if (path === '/admin/customers/lookup') {
        if ((body as { display_code?: string }).display_code === 'NLG-261213-101') return Promise.resolve({ customer: null });
        return Promise.resolve({ customer: { id: 'cust-42', name: 'Venkat Rao', phone_masked: '+91******2345', delivered_orders_count: 5, open_orders: openOrders, is_blocked: false, created_at: '2026-10-01T10:00:00Z', last_order_at: '2026-12-12T12:00:00Z' } });
      }
      if (path === '/admin/customers/cust-42/anonymize') return Promise.resolve({ customer_id: 'cust-42', anonymized_at: '2026-12-12T12:30:00Z', orders_scrubbed: 5 });
      throw new Error(`Unexpected POST ${path}`);
    });
    const patchSpy = vi.spyOn(apiClient, 'patch').mockImplementation((_path, body) => Promise.resolve({ id: 'cust-42', is_blocked: (body as { is_blocked: boolean }).is_blocked }));
    const user = userEvent.setup();
    render(<I18nProvider><AdminProvider staff={ADMIN_STAFF} logout={vi.fn()}><AdminCustomersPage /></AdminProvider></I18nProvider>);
    const dialog = () => within(screen.getByRole('dialog'));
    const lookup = (body: object) => expect(postSpy).toHaveBeenLastCalledWith('/admin/customers/lookup', body, { staffAuth: true });

    await user.click(await screen.findByRole('button', { name: 'Open Venkat Rao, NLG-261216-003' }));
    lookup({ display_code: 'NLG-261216-003' });

    expect(dialog().getByRole('button', { name: 'Block customer' })).toBeDisabled(); // a reason first
    await user.type(dialog().getByLabelText('Why block?'), 'Refused 3 orders');
    await user.click(dialog().getByRole('button', { name: 'Block customer' }));
    expect(patchSpy).toHaveBeenLastCalledWith('/admin/customers/cust-42', { is_blocked: true, reason: 'Refused 3 orders' }, { staffAuth: true });
    await user.type(await dialog().findByLabelText('Why unblock?'), 'Spoke to them');
    await user.click(dialog().getByRole('button', { name: 'Unblock customer' }));
    expect(patchSpy).toHaveBeenLastCalledWith('/admin/customers/cust-42', { is_blocked: false, reason: 'Spoke to them' }, { staffAuth: true });

    // An open order stops the deletion, whatever is typed.
    await user.click(dialog().getByRole('button', { name: 'Delete this customer’s details' }));
    await user.type(dialog().getByLabelText('Type DELETE to confirm'), 'DELETE');
    expect(dialog().getByRole('button', { name: 'Delete for ever' })).toBeDisabled();
    await user.click(dialog().getByRole('button', { name: 'Close' }));

    const box = screen.getByLabelText('Mobile number or order number');
    const find = async (typed: string) => {
      fireEvent.change(box, { target: { value: typed } });
      await user.click(screen.getByRole('button', { name: 'Find' }));
    };
    const calls = postSpy.mock.calls.length;
    await find('hello');
    expect(screen.getByText(/Type a 10-digit mobile number/)).toBeInTheDocument();
    expect(postSpy.mock.calls).toHaveLength(calls); // nothing sent
    await find('nlg-261213-101');
    lookup({ display_code: 'NLG-261213-101' });
    expect(await screen.findByText(/No customer found/)).toBeInTheDocument();
    openOrders = 0;
    await find('+91 98480 12345');
    lookup({ phone: '9848012345' });

    await user.click(dialog().getByRole('button', { name: 'Delete this customer’s details' }));
    const erase = dialog().getByRole('button', { name: 'Delete for ever' });
    expect(erase).toBeDisabled();
    await user.type(dialog().getByLabelText('Type DELETE to confirm'), 'DELETE');
    await user.click(erase);
    expect(await screen.findByText(/deleted from 5 order/)).toBeInTheDocument();
    expect(postSpy).toHaveBeenLastCalledWith('/admin/customers/cust-42/anonymize', { reason: expect.any(String) }, expect.objectContaining({ idempotent: true, idempotencyKey: expect.any(String) }));
    expect(getSpy.mock.calls.map(([p]) => p).join()).not.toContain('98480');
  });

  it('System check says what is wrong in plain words, and the backup codes need the WhatsApp code and show once (#77, A-21, A-22)', async () => {
    mockAdminSse();
    const health = { db_ok: true, boss_ok: false, st13_printers_health: { COUNTER_BILL: 'PAPER_OUT', KITCHEN_KOT: 'ONLINE' }, st13_last_seen_at: '2026-12-16T08:00:00Z', kitchen_mode: 'PRINTER_KOT', wa_billing_blocked: true, lru_keys: 1, rss_mb: 90, digest: null };
    vi.spyOn(apiClient, 'get').mockImplementation((path) => Promise.resolve(path === '/admin/health' ? health : { state: 'OPEN', checkout_allowed: true }));
    const postSpy = vi.spyOn(apiClient, 'post').mockImplementation((path) =>
      path === '/admin/security/recovery-codes' ? Promise.resolve({ challenge_id: 'sec-chal-1' })
        : path === '/admin/security/recovery-codes/confirm' ? Promise.resolve({ codes: ['BV8K-492M', 'BV3P-718Q'] }) : Promise.reject(new Error(path)));
    const user = userEvent.setup();
    render(<I18nProvider><AdminProvider staff={ADMIN_STAFF} logout={vi.fn()}><AdminHealthSecurityPage /></AdminProvider></I18nProvider>);

    expect(await screen.findByText('Out of paper')).toBeInTheDocument();
    expect(screen.getByText('Not working')).toBeInTheDocument();
    expect(screen.getByText(/Stopped: the bill is not paid/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/[A-Z]{2,}_[A-Z]|#\d{2}|A-\d|rss|lru/i);

    await user.click(screen.getByRole('button', { name: 'Make 10 new codes' }));
    await user.type(await screen.findByLabelText(/Code from WhatsApp/), '123456');
    await user.click(screen.getByRole('button', { name: 'Show my backup codes' }));
    expect(postSpy).toHaveBeenLastCalledWith('/admin/security/recovery-codes/confirm', { challenge_id: 'sec-chal-1', otp: '123456' }, { staffAuth: true });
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

    const exportBtn = await screen.findByRole('button', { name: 'Download GST file' });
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

  // BD-149 (owner's Admin check, 2026-12-20): the dish switch sent `is_available` to #58, whose body (API:L214) has no
  // such field, so every switch was refused with 400. Stock goes through #37 (API:L186), which ADMIN may call.
  it("the dish in-stock switch uses the availability request (#37) and shows the dish as sold out", async () => {
    let soldOut = false;
    vi.spyOn(apiClient, "get").mockImplementation((path) => {
      if (path === "/admin/menu") { const m = twoItemMenu(18); m.categories[0]!.items[1]!.is_available = !soldOut; return Promise.resolve(m); }
      throw new Error(`Unexpected GET ${path}`);
    });
    const patch = vi.spyOn(apiClient, "patch").mockImplementation((path) => {
      if (path === "/menu/items/item-2/availability") { soldOut = true; return Promise.resolve({ id: "item-2", is_available: false, menu_version: 19 }); }
      return Promise.reject(new Error(`Unexpected PATCH ${path}`));
    });
    const user = userEvent.setup();
    render(<I18nProvider><AdminMenuPage /></I18nProvider>);
    await user.click(await screen.findByRole("switch", { name: "Mutton Biryani in stock" }));
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith("/menu/items/item-2/availability", { is_available: false }, { staffAuth: true });
    await waitFor(() => expect(screen.getByRole("switch", { name: "Mutton Biryani in stock" })).toHaveAttribute("aria-checked", "false"));
    expect(screen.getByRole("switch", { name: "Chicken Dum Biryani in stock" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("fetches #56 once on open and not again when a dish is opened", async () => {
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
    await screen.findByText("Chicken Dum Biryani");
    await new Promise((r) => setTimeout(r, 50));
    expect(getSpy.mock.calls.filter(([p]) => p === "/admin/menu")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Change Mutton Biryani" }));
    expect(screen.getByLabelText("Dish name")).toHaveValue("Mutton Biryani");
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
    const named = (name: string) => { const m = twoItemMenu(20); m.categories[0]!.items[0]!.name = name; return m; };
    await act(async () => { replies[1]!(named("Newer name")); });
    await screen.findByText("Newer name");
    await act(async () => { replies[0]!(named("Older name")); });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText("Newer name")).toBeInTheDocument();
    expect(screen.queryByText("Older name")).not.toBeInTheDocument();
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
    await user.click(await screen.findByRole('button', { name: 'Add staff' }));
    const dialog = () => screen.getByRole('dialog');
    await user.type(within(dialog()).getByLabelText('Full name'), 'Second Admin');
    await user.type(within(dialog()).getByLabelText(/^Mobile/), '9812300010');
    await user.selectOptions(within(dialog()).getByLabelText('Job'), 'ADMIN');
    await user.type(within(dialog()).getByLabelText(/PIN/), '123456');
    await user.click(within(dialog()).getByRole('button', { name: 'Add this person' }));
    expect(await within(dialog()).findByText(/too easy to guess/)).toBeTruthy();
    expect(screen.getAllByText(/too easy to guess/)).toHaveLength(1); // not a second copy behind the dialog
    await user.click(within(dialog()).getByRole('button', { name: 'Add this person' }));
    expect(await within(dialog()).findByText(/already has an account/)).toBeTruthy();
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Add staff' }));
    expect(within(dialog()).queryByText(/already has an account/)).toBeNull();
    await user.click(within(dialog()).getByRole('button', { name: 'Add this person' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(post).toHaveBeenLastCalledWith('/admin/staff', { name: 'Second Admin', phone: '9812300010', role: 'ADMIN', pin: '123456' }, { staffAuth: true });
  });
});
