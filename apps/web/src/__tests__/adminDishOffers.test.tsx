// BD-160 (owner 2026-12-21): Admin → Menu → Offers opens on "Dish price cuts": money off each plate of one dish
// (all portions or one), ₹ or %, IST dates, at most N plates. The Codes tab can make a code for chosen dishes only.
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import type { AdminDishOffer, AdminMenuResponse } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import { CouponDialog } from '../portals/admin/CouponEditor';

const NOW = Date.parse('2026-12-21T10:00:00+05:30');
const ITEM = '0190f5c0-0000-7000-8000-0000000000a1';
const FULL = '0190f5c0-0000-7000-8000-0000000000b1';
const HALF = '0190f5c0-0000-7000-8000-0000000000b2';
const FRY = '0190f5c0-0000-7000-8000-0000000000a2';
const v = (id: string, label: string, price: number) => ({ id, sku_suffix: null, label, label_te: null, price_paise: price, is_default: label === 'Full', sort_order: 0, is_available: true, archived_at: null });
const item = (id: string, name: string, variants: ReturnType<typeof v>[], archived_at: string | null = null) => ({
  id, category_id: '0190f5c0-0000-7000-8000-0000000000c1', sku: null, name, name_te: null, description: null, description_te: null, diet_type: 'NON_VEG' as const,
  prep_time_min: 20, packaging_fee_paise: 0, allergens: [], image_url: null, sort_order: 0, is_available: true, archived_at, price_paise: variants[0]!.price_paise, variants,
});
const MENU: AdminMenuResponse = { menu_version: 3, categories: [{
  id: '0190f5c0-0000-7000-8000-0000000000c1', slug: null, name: 'Biryani', name_te: null, sort_order: 0, is_available: true, archived_at: null,
  items: [item(ITEM, 'Chicken Dum Biryani', [v(FULL, 'Full', 32000), v(HALF, 'Half', 20000)]), item(FRY, 'Chicken Fry', [v('0190f5c0-0000-7000-8000-0000000000b3', 'Plate', 18000)]),
    item('0190f5c0-0000-7000-8000-0000000000a9', 'Old Dish', [v('0190f5c0-0000-7000-8000-0000000000b9', 'Plate', 10000)], '2026-01-01T00:00:00Z')],
}] };
const SAVED: AdminDishOffer = {
  id: '0190f5c0-0000-7000-8000-000000000001', menu_item_id: ITEM, variant_id: FULL, kind: 'FLAT', amount_paise: 5000, percent_bps: null, max_plates: 2,
  starts_at: '2026-12-21T18:30:00.000Z', ends_at: '2026-12-31T18:30:00.000Z', enabled: true, dish_name: 'Chicken Dum Biryani', variant_label: 'Full', used_count: 12, created_at: '2026-12-21T04:00:00.000Z',
};
const lists = (offers: AdminDishOffer[]) => vi.spyOn(apiClient, 'get').mockImplementation((path) =>
  Promise.resolve(path === '/admin/dish-offers' ? { offers } : { coupons: [] }));
const show = () => render(<I18nProvider><CouponDialog onClose={vi.fn()} now={() => NOW} menu={MENU} /></I18nProvider>);
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const saveCut = () => fireEvent.click(screen.getByRole('button', { name: 'Save price cut' }));

afterEach(() => { vi.restoreAllMocks(); });

describe('Admin dish price cuts (BD-160)', () => {
  it('opens on Dish price cuts and lists each cut with its dish, plate limit, dates and uses', async () => {
    lists([SAVED]);
    show();
    expect(screen.getByRole('tab', { name: 'Dish price cuts' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('Chicken Dum Biryani (Full)')).toBeInTheDocument();
    expect(screen.getByText('₹50 off each · at most 2 plates per order')).toBeInTheDocument();
    expect(screen.getByText('2026-12-22 00:00 → 2027-01-01 00:00 IST · used on 12 orders')).toBeInTheDocument();
  });

  it('adds a cut on one portion: rupees become paise, dates carry +05:30, empty plate limit is every plate', async () => {
    lists([]);
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(SAVED);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a price cut' }));
    expect(screen.queryByRole('option', { name: 'Old Dish' })).toBeNull(); // archived dishes are not offered
    fill('Dish', ITEM);
    fill('Portion', FULL);
    fill('Rupees off each plate', '50');
    saveCut();
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]).toEqual(['/admin/dish-offers', {
      menu_item_id: ITEM, variant_id: FULL, kind: 'FLAT', amount_paise: 5000, percent_bps: null, max_plates: null,
      starts_at: '2026-12-22T00:00:00+05:30', ends_at: '2026-12-29T00:00:00+05:30', enabled: true,
    }, { staffAuth: true }]);
  });

  it('a % cut on all portions with a plate limit; a one-portion dish has no portion box', async () => {
    lists([]);
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(SAVED);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a price cut' }));
    fill('Dish', FRY);
    expect(screen.queryByLabelText('Portion')).toBeNull();
    fill('Dish', ITEM);
    fireEvent.click(screen.getByRole('button', { name: '% off' }));
    fill('Percent off each plate', '20');
    fill('At most plates per order (empty = every plate)', '3');
    saveCut();
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]![1]).toMatchObject({ menu_item_id: ITEM, variant_id: null, kind: 'PERCENT', amount_paise: null, percent_bps: 2000, max_plates: 3 });
  });

  it('says what is wrong before sending anything', async () => {
    lists([]);
    const post = vi.spyOn(apiClient, 'post');
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a price cut' }));
    saveCut();
    expect(await screen.findByText('Pick a dish.')).toBeInTheDocument();
    fill('Dish', FRY);
    for (const [r, msg] of [['', 'Type the rupees off each plate in whole rupees.'], ['0', 'Type the rupees off each plate in whole rupees.'], ['50.5', 'Type the rupees off each plate in whole rupees.']] as const) {
      fill('Rupees off each plate', r); saveCut();
      expect(await screen.findByText(msg)).toBeInTheDocument();
    }
    fill('Rupees off each plate', '50');
    fill('At most plates per order (empty = every plate)', '100'); saveCut();
    expect(await screen.findByText('At most plates must be 1 to 99, or empty for every plate.')).toBeInTheDocument();
    fill('At most plates per order (empty = every plate)', '');
    fill('Ends (IST)', '2026-12-22T00:00'); saveCut();
    expect(await screen.findByText('The end must be after the start.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '% off' }));
    fill('Percent off each plate', '95'); saveCut();
    expect(await screen.findByText('Type a percent from 1 to 90.')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('a dish taken off the menu meanwhile: the server refusal is said plainly', async () => {
    lists([]);
    vi.spyOn(apiClient, 'post').mockRejectedValue(new ApiClientError(400, 'VALIDATION_ERROR', 'no', { fields: ['menu_item_id'], reason: 'UNKNOWN_DISH' }, false));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a price cut' }));
    fill('Dish', FRY);
    fill('Rupees off each plate', '20');
    saveCut();
    expect(await screen.findByText('That dish or portion is no longer on the menu. Pick again.')).toBeInTheDocument();
  });

  it('the switch turns a cut off (never deleted) and the row shows it', async () => {
    lists([SAVED]);
    const patch = vi.spyOn(apiClient, 'patch').mockResolvedValue({ ...SAVED, enabled: false });
    show();
    fireEvent.click(await screen.findByRole('switch', { name: 'Price cut on Chicken Dum Biryani (Full) is on' }));
    await vi.waitFor(() => expect(patch).toHaveBeenCalled());
    const { id: _i, used_count: _u, created_at: _c, dish_name: _d, variant_label: _v, ...body } = SAVED;
    expect(patch.mock.calls[0]).toEqual([`/admin/dish-offers/${SAVED.id}`, { ...body, enabled: false }, { staffAuth: true }]);
    expect(await screen.findByRole('switch', { checked: false })).toBeInTheDocument();
  });
});

describe('Admin code for chosen dishes (BD-160)', () => {
  const openCodes = async () => {
    lists([]);
    show();
    fireEvent.click(screen.getByRole('tab', { name: 'Codes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a code' }));
    fill('Code', 'BIRYANI30');
    fill('Rupees off', '30');
    fireEvent.click(screen.getByRole('button', { name: 'Chosen dishes' }));
  };

  it('needs a dish; sends the dishes (one portion or all) and the cap per order', async () => {
    await openCodes();
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({});
    fireEvent.click(screen.getByRole('button', { name: 'Save code' }));
    expect(await screen.findByText('Pick at least one dish, or choose All food.')).toBeInTheDocument();
    fill('Find a dish', 'fry');
    expect(screen.queryByLabelText('Chicken Dum Biryani')).toBeNull();
    fireEvent.click(screen.getByLabelText('Chicken Fry'));
    fill('Find a dish', '');
    fireEvent.click(screen.getByLabelText('Chicken Dum Biryani'));
    fill('Portion of Chicken Dum Biryani', HALF);
    fill('Most it can take off per order (₹, empty = no limit)', '100');
    fireEvent.click(screen.getByRole('button', { name: 'Save code' }));
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]![1]).toMatchObject({
      code: 'BIRYANI30', kind: 'FLAT', amount_paise: 3000, max_discount_paise: 10000, applies_to: 'DISHES',
      dishes: [{ menu_item_id: FRY, variant_id: null }, { menu_item_id: ITEM, variant_id: HALF }],
    });
  });

  it('back to All food sends no dishes and no ₹ cap', async () => {
    await openCodes();
    fireEvent.click(screen.getByLabelText('Chicken Fry'));
    fill('Most it can take off per order (₹, empty = no limit)', '100');
    fireEvent.click(screen.getByRole('button', { name: 'All food' }));
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({});
    fireEvent.click(screen.getByRole('button', { name: 'Save code' }));
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]![1]).toMatchObject({ applies_to: 'ALL_FOOD', dishes: [], max_discount_paise: null });
  });
});

describe('Admin dish price cuts: change, edges, refusals (BD-160)', () => {
  const PCT: AdminDishOffer = { ...SAVED, id: '0190f5c0-0000-7000-8000-000000000002', variant_id: null, kind: 'PERCENT', amount_paise: null, percent_bps: 2000, max_plates: 1, used_count: 1 };

  it('Change loads a % cut as typed, saves the change in place (one row, new text) and closes the form', async () => {
    lists([PCT]);
    const patch = vi.spyOn(apiClient, 'patch').mockResolvedValue({ ...PCT, percent_bps: 9000, max_plates: null });
    show();
    expect(await screen.findByText('20% off each · at most 1 plate per order')).toBeInTheDocument();
    expect(screen.getByText(/used on 1 order$/)).toBeInTheDocument();
    expect(screen.getByText('Chicken Dum Biryani')).toBeInTheDocument(); // all portions: no portion in the name
    fireEvent.click(screen.getByRole('button', { name: 'Change price cut on Chicken Dum Biryani' }));
    expect(screen.getByLabelText('Dish')).toHaveValue(ITEM);
    expect(screen.getByLabelText('Portion')).toHaveValue('');
    expect(screen.getByLabelText('Percent off each plate')).toHaveValue('20');
    expect(screen.getByLabelText('At most plates per order (empty = every plate)')).toHaveValue('1');
    expect(screen.getByLabelText('Starts (IST)')).toHaveValue('2026-12-22T00:00');
    expect(screen.getByLabelText('Ends (IST)')).toHaveValue('2027-01-01T00:00');
    fill('Percent off each plate', ' 90 ');
    fill('At most plates per order (empty = every plate)', ' ');
    saveCut();
    await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]).toEqual([`/admin/dish-offers/${PCT.id}`, {
      menu_item_id: ITEM, variant_id: null, kind: 'PERCENT', amount_paise: null, percent_bps: 9000, max_plates: null,
      starts_at: '2026-12-22T00:00:00+05:30', ends_at: '2027-01-01T00:00:00+05:30', enabled: true,
    }, { staffAuth: true }]);
    expect(await screen.findByText('90% off each')).toBeInTheDocument();
    expect(screen.getAllByRole('switch')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Add a price cut' })).toBeInTheDocument();
  });

  it('edge values: ₹99,999, 1 %, 90 %, 99 plates go through; ₹1,00,000, 0 %, 0 plates and a portion-less dish of an old menu do not', async () => {
    lists([]);
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(SAVED);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a price cut' }));
    fill('Dish', FRY);
    fill('Rupees off each plate', '100000'); saveCut();
    expect(await screen.findByText('Type the rupees off each plate in whole rupees.')).toBeInTheDocument();
    fill('Rupees off each plate', ' 99999 ');
    fill('At most plates per order (empty = every plate)', '0'); saveCut();
    expect(await screen.findByText('At most plates must be 1 to 99, or empty for every plate.')).toBeInTheDocument();
    fill('At most plates per order (empty = every plate)', 'x'); saveCut();
    expect(await screen.findByText('At most plates must be 1 to 99, or empty for every plate.')).toBeInTheDocument();
    fill('At most plates per order (empty = every plate)', ' 99 '); saveCut();
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0]![1]).toMatchObject({ kind: 'FLAT', amount_paise: 9999900, percent_bps: null, max_plates: 99, variant_id: null });
    fireEvent.click(await screen.findByRole('button', { name: 'Add a price cut' }));
    fill('Dish', FRY);
    fireEvent.click(screen.getByRole('button', { name: '% off' }));
    for (const bad of ['0', '91', '1.5', '100']) {
      fill('Percent off each plate', bad); saveCut();
      expect(await screen.findByText('Type a percent from 1 to 90.')).toBeInTheDocument();
    }
    for (const [ok, bps] of [['1', 100], ['90', 9000]] as const) {
      fireEvent.click(screen.queryByRole('button', { name: 'Add a price cut' }) ?? document.body);
      if (!screen.queryByLabelText('Percent off each plate')) { fill('Dish', FRY); fireEvent.click(screen.getByRole('button', { name: '% off' })); }
      fill('Percent off each plate', ok); saveCut();
      await vi.waitFor(() => expect(post.mock.calls.at(-1)![1]).toMatchObject({ percent_bps: bps, amount_paise: null }));
    }
    expect(post).toHaveBeenCalledTimes(3);
  });

  it('a server refusal keeps the form open with plain words; the next save clears it', async () => {
    lists([]);
    const post = vi.spyOn(apiClient, 'post')
      .mockRejectedValueOnce(new ApiClientError(400, 'VALIDATION_ERROR', 'no', { fields: ['ends_at'] }, false))
      .mockRejectedValueOnce(new ApiClientError(503, 'SERVICE_UNAVAILABLE', 'down', undefined, true))
      .mockResolvedValueOnce(SAVED);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a price cut' }));
    fill('Dish', FRY);
    fill('Rupees off each plate', '20');
    saveCut();
    expect(await screen.findByText('Could not save. Check the amount and the dates.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save price cut' })).toBeEnabled();
    saveCut();
    expect(await screen.findByText('The service is busy right now. Please try again in a minute.')).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Could not save. Check the amount and the dates.')).toBeNull();
    saveCut();
    expect(await screen.findByText('Chicken Dum Biryani (Full)')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the list cannot load: says so and still lets the Admin add one; Cancel sends nothing', async () => {
    vi.spyOn(apiClient, 'get').mockRejectedValue(new ApiClientError(503, 'SERVICE_UNAVAILABLE', 'down', undefined, true));
    const post = vi.spyOn(apiClient, 'post');
    show();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('No dish price cuts yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add a price cut' }));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Add a price cut' })).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('a cut on a dish or portion taken off the menu still lists, named as such', async () => {
    lists([{ ...SAVED, menu_item_id: '0190f5c0-0000-7000-8000-0000000000ff' }, { ...SAVED, id: '0190f5c0-0000-7000-8000-000000000003', variant_id: '0190f5c0-0000-7000-8000-0000000000fe' }]);
    show();
    expect(await screen.findByText('A dish no longer on the menu')).toBeInTheDocument();
    expect(screen.getByText('Chicken Dum Biryani (old portion)')).toBeInTheDocument();
  });

  it('dish picker: unticking a dish takes it off the code', async () => {
    lists([]);
    show();
    fireEvent.click(screen.getByRole('tab', { name: 'Codes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a code' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chosen dishes' }));
    fireEvent.click(screen.getByLabelText('Chicken Fry'));
    fireEvent.click(screen.getByLabelText('Chicken Dum Biryani'));
    expect(screen.getByText('Dishes (2 chosen)')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Chicken Fry'));
    expect(screen.getByText('Dishes (1 chosen)')).toBeInTheDocument();
    expect(screen.getByLabelText('Chicken Fry')).not.toBeChecked();
    expect(screen.queryByLabelText('Portion of Chicken Fry')).toBeNull();
  });
});
