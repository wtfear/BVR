// BD-159: Admin → Menu → Offers. The Admin makes coupon codes (₹ off or % off with a cap, minimum food, IST dates,
// limits, first order only), switches them on and off, and sees how many uses count. Amounts are typed in rupees.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import type { AdminCoupon } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import { OffersTabs } from '../portals/admin/CouponEditor';

const NOW = Date.parse('2026-12-21T10:00:00+05:30');
const SAVED: AdminCoupon = {
  id: '0190f5c0-0000-7000-8000-000000000001', code: 'FEAST100', kind: 'FLAT', amount_paise: 10000, percent_bps: null, max_discount_paise: null,
  min_subtotal_paise: 60000, starts_at: '2026-12-24T00:00:00.000Z', ends_at: '2026-12-26T00:00:00.000Z', total_limit: 200, per_phone_limit: 1,
  first_order_only: false, enabled: true, used_count: 3, created_at: '2026-12-21T04:00:00.000Z', applies_to: 'ALL_FOOD', dishes: [],
};
const list = (coupons: AdminCoupon[]) => vi.spyOn(apiClient, 'get').mockResolvedValue({ coupons });
const show = () => {
  const r = render(<I18nProvider><OffersTabs menu={{ menu_version: 1, categories: [] }} now={() => NOW} /></I18nProvider>);
  fireEvent.click(screen.getByRole('tab', { name: 'Codes' })); // BD-160/161: the Offers page opens on Dish price cuts
  return r;
};

afterEach(() => vi.restoreAllMocks());

describe('Admin coupon codes (BD-159)', () => {
  it('lists each code with what it gives, its dates in IST and its uses', async () => {
    list([SAVED]);
    show();
    const row = (await screen.findByText('FEAST100')).closest('li')!;
    expect(within(row).getByText(/₹100 off food from ₹600/)).toBeInTheDocument();
    expect(within(row).getByText(/2026-12-24 05:30 → 2026-12-26 05:30 IST/)).toBeInTheDocument();
    expect(within(row).getByText(/3 of 200 used/)).toBeInTheDocument();
  });

  it('makes a % off code: rupees become paise, the percent becomes basis points, dates carry +05:30', async () => {
    list([]);
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ ...SAVED, code: 'DIWALI10' });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a code' }));
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'diwali10' } });
    fireEvent.click(screen.getByRole('button', { name: '% off' }));
    fireEvent.change(screen.getByLabelText('Percent off'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Most it can take off (₹)'), { target: { value: '150' } });
    fireEvent.change(screen.getByLabelText('Minimum food (₹)'), { target: { value: '500' } });
    fireEvent.change(screen.getByLabelText('Starts (IST)'), { target: { value: '2026-12-24T00:00' } });
    fireEvent.change(screen.getByLabelText('Ends (IST)'), { target: { value: '2026-12-26T00:00' } });
    fireEvent.change(screen.getByLabelText('Uses in total (empty = no limit)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save code' }));
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]![0]).toBe('/admin/coupons');
    expect(post.mock.calls[0]![1]).toEqual({
      code: 'DIWALI10', kind: 'PERCENT', amount_paise: null, percent_bps: 1000, max_discount_paise: 15000, min_subtotal_paise: 50000,
      starts_at: '2026-12-24T00:00:00+05:30', ends_at: '2026-12-26T00:00:00+05:30', total_limit: null, per_phone_limit: 1, first_order_only: false, enabled: true, applies_to: 'ALL_FOOD', dishes: [],
    });
  });

  it('refuses paise and a missing amount before asking the server', async () => {
    list([]);
    const post = vi.spyOn(apiClient, 'post');
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a code' }));
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'FEAST100' } });
    fireEvent.change(screen.getByLabelText('Rupees off'), { target: { value: '99.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save code' }));
    expect(await screen.findByText('Type the rupees off in whole rupees.')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('switching a code off sends the same code with enabled false', async () => {
    list([SAVED]);
    const patch = vi.spyOn(apiClient, 'patch').mockResolvedValue({ ...SAVED, enabled: false });
    show();
    fireEvent.click(await screen.findByRole('switch', { name: 'Customers may use FEAST100' }));
    await vi.waitFor(() => expect(patch).toHaveBeenCalled());
    expect(patch.mock.calls[0]![0]).toBe(`/admin/coupons/${SAVED.id}`);
    expect(patch.mock.calls[0]![1]).toMatchObject({ code: 'FEAST100', enabled: false, amount_paise: 10000 });
  });

  it('a code already taken says so', async () => {
    list([]);
    vi.spyOn(apiClient, 'post').mockRejectedValue(new ApiClientError(400, 'VALIDATION_ERROR', 'x', { reason: 'CODE_TAKEN', fields: ['code'] }, false));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a code' }));
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'FEAST100' } });
    fireEvent.change(screen.getByLabelText('Rupees off'), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save code' }));
    expect(await screen.findByText('That code already exists. Pick another one.')).toBeInTheDocument();
  });
});

// Mutation pass 2026-12-21 (Stryker web): every form refusal by its words, the new-code defaults, changing a code,
// the list wording for % off and first-order codes, load and save errors, Cancel and the busy button.
describe('Admin coupon codes: the form in detail (BD-159, mutation pass)', () => {
  const PCT: AdminCoupon = { ...SAVED, id: '0190f5c0-0000-7000-8000-000000000002', code: 'DIWALI10', kind: 'PERCENT', amount_paise: null, percent_bps: 1000,
    max_discount_paise: 15000, min_subtotal_paise: 0, total_limit: null, first_order_only: true, enabled: false, used_count: 7 };
  const open = async () => { fireEvent.click(await screen.findByRole('button', { name: 'Add a code' })); };
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save code' }));

  it('a new code starts tomorrow at midnight IST for a week, no minimum, one use per phone, on', async () => {
    list([]);
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(SAVED);
    show();
    await open();
    fill('Code', 'feast100');
    expect(screen.getByLabelText('Code')).toHaveValue('FEAST100');
    fill('Rupees off', '100');
    save();
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]![1]).toEqual({
      code: 'FEAST100', kind: 'FLAT', amount_paise: 10000, percent_bps: null, max_discount_paise: null, min_subtotal_paise: 0,
      starts_at: '2026-12-22T00:00:00+05:30', ends_at: '2026-12-29T00:00:00+05:30', total_limit: null, per_phone_limit: 1, first_order_only: false, enabled: true, applies_to: 'ALL_FOOD', dishes: [],
    });
    expect(post.mock.calls[0]![2]).toEqual({ staffAuth: true });
    expect(await screen.findByText('FEAST100')).toBeInTheDocument(); // back on the list with the saved code
  });

  it.each([
    ['code too short', { Code: 'NY1' }, 'The code needs 4 to 16 letters or digits, no spaces.'],
    ['code with a space', { Code: 'NEW YEAR' }, 'The code needs 4 to 16 letters or digits, no spaces.'],
    ['no rupees', { 'Rupees off': '' }, 'Type the rupees off in whole rupees.'],
    ['zero rupees', { 'Rupees off': '0' }, 'Type the rupees off in whole rupees.'],
    ['minimum with paise', { 'Minimum food (₹)': '99.5' }, 'Type the minimum food in whole rupees.'],
    ['end before start', { 'Starts (IST)': '2026-12-24T00:00', 'Ends (IST)': '2026-12-24T00:00' }, 'The end must be after the start.'],
    ['total zero', { 'Uses in total (empty = no limit)': '0' }, 'Uses in total must be a whole number, or empty for no limit.'],
    ['total too big', { 'Uses in total (empty = no limit)': '100000' }, 'Uses in total must be a whole number, or empty for no limit.'],
    ['total words', { 'Uses in total (empty = no limit)': 'many' }, 'Uses in total must be a whole number, or empty for no limit.'],
    ['per phone zero', { 'Uses per phone': '0' }, 'Uses per phone must be 1 or more.'],
    ['per phone empty', { 'Uses per phone': '' }, 'Uses per phone must be 1 or more.'],
    ['per phone too big', { 'Uses per phone': '100' }, 'Uses per phone must be 1 or more.'],
  ])('₹ off, %s: says so and asks nothing', async (_n, fields, text) => {
    list([]);
    const post = vi.spyOn(apiClient, 'post');
    show();
    await open();
    fill('Code', 'FEAST100');
    fill('Rupees off', '100');
    for (const [k, v] of Object.entries(fields)) fill(k, v);
    save();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    ['percent 0', '0', '', 'Type a percent from 1 to 90.'], ['percent 91', '91', '', 'Type a percent from 1 to 90.'],
    ['percent with a point', '9.5', '', 'Type a percent from 1 to 90.'], ['percent empty', '', '', 'Type a percent from 1 to 90.'],
    ['cap 0', '10', '0', 'Type the most it can take off in whole rupees, or leave it empty.'],
    ['cap with paise', '10', '1.5', 'Type the most it can take off in whole rupees, or leave it empty.'],
  ])('% off, %s: says so and asks nothing', async (_n, percent, cap, text) => {
    list([]);
    const post = vi.spyOn(apiClient, 'post');
    show();
    await open();
    fill('Code', 'DIWALI10');
    fireEvent.click(screen.getByRole('button', { name: '% off' }));
    fill('Percent off', percent);
    fill('Most it can take off (₹)', cap);
    save();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('% off at the edges (1 % and 90 %), with no cap, first order only, 99 per phone, a total of 99999', async () => {
    list([]);
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(PCT);
    show();
    for (const percent of ['1', '90']) {
      await open();
      fill('Code', 'DIWALI10');
      fireEvent.click(screen.getByRole('button', { name: '% off' }));
      fill('Percent off', percent);
      fill('Uses per phone', '99');
      fill('Uses in total (empty = no limit)', '99999');
      fireEvent.click(screen.getByLabelText('First order only (phones with no delivered order)'));
      save();
      await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Save code' })).toBeNull());
    }
    expect(post.mock.calls.map((c) => c[1])).toEqual([1, 90].map((p) => expect.objectContaining({
      kind: 'PERCENT', amount_paise: null, percent_bps: p * 100, max_discount_paise: null, total_limit: 99999, per_phone_limit: 99, first_order_only: true })));
  });

  it('the list says what a % code gives, its cap, first order only, uses with no limit; an empty list says so', async () => {
    list([PCT]);
    show();
    const row = (await screen.findByText('DIWALI10')).closest('li')!;
    expect(within(row).getByText('10% off (up to ₹150) food · first order only')).toBeInTheDocument();
    expect(within(row).getByText(/IST · 7 used$/)).toBeInTheDocument();
    expect(within(row).getByRole('switch', { name: 'Customers may use DIWALI10' })).toHaveAttribute('aria-checked', 'false');
    expect(within(row).getByText('Off')).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it('no codes yet; a failed load shows the error', async () => {
    list([]);
    show();
    expect(await screen.findByText('No codes yet.')).toBeInTheDocument();
  });
  it('a failed load shows why and still lets the Admin add a code', async () => {
    vi.spyOn(apiClient, 'get').mockRejectedValue(new ApiClientError(503, 'SERVICE_UNAVAILABLE', 'down', undefined, true));
    show();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a code' })).toBeInTheDocument();
  });

  it('changing a code keeps it, locks the code box, and sends every field back unchanged when nothing is edited', async () => {
    list([SAVED]);
    const patch = vi.spyOn(apiClient, 'patch').mockResolvedValue({ ...SAVED, used_count: 4 });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Change FEAST100' }));
    expect(screen.getByLabelText('Code')).toBeDisabled();
    expect(screen.getByLabelText('Rupees off')).toHaveValue('100');
    expect(screen.getByLabelText('Minimum food (₹)')).toHaveValue('600');
    expect(screen.getByLabelText('Starts (IST)')).toHaveValue('2026-12-24T05:30');
    save();
    await vi.waitFor(() => expect(patch).toHaveBeenCalled());
    const { id: _i, used_count: _u, created_at: _c, ...body } = SAVED;
    expect(patch.mock.calls[0]).toEqual([`/admin/coupons/${SAVED.id}`, { ...body, starts_at: '2026-12-24T05:30:00+05:30', ends_at: '2026-12-26T05:30:00+05:30' }, { staffAuth: true }]);
    expect(await screen.findByText(/4 of 200 used/)).toBeInTheDocument(); // the row is replaced, not added
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('BD-160: changing a chosen-dishes code keeps its dishes and its cap per order', async () => {
    const DISH: AdminCoupon = { ...SAVED, applies_to: 'DISHES', max_discount_paise: 15000,
      dishes: [{ menu_item_id: '0190f5c0-0000-7000-8000-0000000000a1', variant_id: null }, { menu_item_id: '0190f5c0-0000-7000-8000-0000000000a2', variant_id: '0190f5c0-0000-7000-8000-0000000000b2' }] };
    list([DISH]);
    const patch = vi.spyOn(apiClient, 'patch').mockResolvedValue(DISH);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Change FEAST100' }));
    save();
    await vi.waitFor(() => expect(patch).toHaveBeenCalled());
    expect(patch.mock.calls[0]![1]).toMatchObject({ applies_to: 'DISHES', dishes: DISH.dishes, max_discount_paise: 15000 });
  });

  it('a % code opens with its percent and cap in rupees', async () => {
    list([PCT]);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Change DIWALI10' }));
    expect(screen.getByLabelText('Percent off')).toHaveValue('10');
    expect(screen.getByLabelText('Most it can take off (₹)')).toHaveValue('150');
    expect(screen.getByLabelText('Uses in total (empty = no limit)')).toHaveValue('');
  });

  it('switching an off code on sends enabled true and shows On', async () => {
    list([PCT]);
    const patch = vi.spyOn(apiClient, 'patch').mockResolvedValue({ ...PCT, enabled: true });
    show();
    fireEvent.click(await screen.findByRole('switch', { name: 'Customers may use DIWALI10' }));
    await vi.waitFor(() => expect(patch).toHaveBeenCalled());
    expect(patch.mock.calls[0]![1]).toMatchObject({ code: 'DIWALI10', enabled: true });
    expect(await screen.findByText('On')).toBeInTheDocument();
  });

  it('other save errors: a refused field, then a server failure; Cancel goes back to the list and clears the error', async () => {
    list([]);
    const post = vi.spyOn(apiClient, 'post').mockRejectedValueOnce(new ApiClientError(400, 'VALIDATION_ERROR', 'x', { fields: ['ends_at'] }, false));
    show();
    await open();
    fill('Code', 'FEAST100');
    fill('Rupees off', '100');
    save();
    expect(await screen.findByText('Could not save. Check the amounts and the dates.')).toBeInTheDocument();
    post.mockRejectedValueOnce(new ApiClientError(503, 'SERVICE_UNAVAILABLE', 'down', undefined, true));
    save();
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    const banner = await screen.findByRole('alert');
    expect(banner).not.toHaveTextContent('Could not save. Check the amounts and the dates.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('No codes yet.')).toBeInTheDocument();
  });

  it('while saving the button says Please wait… and cannot be pressed again', async () => {
    list([]);
    vi.spyOn(apiClient, 'post').mockImplementation(() => new Promise(() => {}));
    show();
    await open();
    fill('Code', 'FEAST100');
    fill('Rupees off', '100');
    save();
    expect(await screen.findByRole('button', { name: 'Please wait…' })).toBeDisabled();
  });
});
