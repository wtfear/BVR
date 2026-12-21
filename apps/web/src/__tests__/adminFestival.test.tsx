// Admin → Menu → Festival look (BD-158; owner 2026-12-19: Christmas, New Year, Sankranti + any other festival, each
// with an on/off switch and dates). Saved as store_settings['festivals'] through #72; times are typed in IST.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import type { AdminMenuResponse, Festival } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import { FestivalDialog } from '../portals/admin/FestivalEditor';

const ID = (n: number) => `0190f5c0-0000-7000-8000-${String(n).padStart(12, '0')}`;
const item = (n: number, name: string, archived = false) => ({
  id: ID(n), category_id: ID(900), sku: null, name, name_te: null, description: null, description_te: null, diet_type: 'NON_VEG', prep_time_min: 20,
  packaging_fee_paise: 0, allergens: [], image_url: null, sort_order: n, is_available: true, archived_at: archived ? '2026-12-01T00:00:00Z' : null,
  variants: [],
});
const MENU = {
  menu_version: 7,
  categories: [{ id: ID(900), slug: null, name: 'Biryani', name_te: null, sort_order: 1, is_available: true, archived_at: null,
    items: [item(1, 'Chicken Dum Biryani'), item(2, 'Plum Cake'), item(3, 'Old Dish', true)] }],
} as unknown as AdminMenuResponse;
const XMAS: Festival = {
  id: ID(50), preset: 'CHRISTMAS', title: 'Christmas Special', title_te: 'క్రిస్మస్ స్పెషల్', text: '', text_te: '', theme: 'CHRISTMAS_RED',
  badge: 'FESTIVAL_SPECIAL', starts_at: '2026-12-24T00:00:00+05:30', ends_at: '2026-12-26T00:00:00+05:30', enabled: true, item_ids: [ID(1)],
};
const NOW = Date.parse('2026-12-21T10:00:00+05:30');

function serve(festivals: Festival[] | null, put: (body: unknown) => Promise<unknown> = async (b) => ({ settings: { festivals: (b as { festivals: unknown }).festivals } })) {
  vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
    if (path !== '/admin/settings') throw new Error(`Unexpected GET ${path}`);
    return { settings: { festivals: festivals === null ? {} : { festivals } } };
  });
  return vi.spyOn(apiClient, 'put').mockImplementation(async (path, body) => {
    if (path !== '/admin/settings') throw new Error(`Unexpected PUT ${path}`);
    return put(body);
  });
}
const sent = (spy: ReturnType<typeof serve>, call = 0) => (spy.mock.calls[call]![1] as { festivals: { festivals: Festival[] } }).festivals.festivals;

afterEach(() => { vi.restoreAllMocks(); });

describe('FestivalDialog (BD-158)', () => {
  it('adds Christmas from the ready-made list: names, colours and the next 24–26 Dec filled in, dishes ticked, saved in IST', async () => {
    const put = serve(null);
    render(<I18nProvider><FestivalDialog menu={MENU} onClose={() => {}} now={() => NOW} /></I18nProvider>);
    expect(await screen.findByText(/No festival yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Christmas' }));
    expect(screen.getByLabelText('Title (English)')).toHaveValue('Christmas Special');
    expect(screen.getByLabelText('Title (Telugu)')).toHaveValue('క్రిస్మస్ స్పెషల్');
    expect(screen.getByLabelText('Starts (IST)')).toHaveValue('2026-12-24T00:00');
    expect(screen.getByLabelText('Ends (IST)')).toHaveValue('2026-12-26T00:00');
    expect(screen.queryByRole('checkbox', { name: 'Old Dish' })).not.toBeInTheDocument(); // archived dishes are not offered
    fireEvent.click(screen.getByRole('checkbox', { name: 'Plum Cake' }));
    fireEvent.change(screen.getByLabelText('One line for customers (English)'), { target: { value: 'Plum cake with every biryani' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save festival' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const [f] = sent(put);
    expect(f).toMatchObject({
      preset: 'CHRISTMAS', title: 'Christmas Special', theme: 'CHRISTMAS_RED', badge: 'FESTIVAL_SPECIAL', enabled: true, text: 'Plum cake with every biryani',
      starts_at: '2026-12-24T00:00:00+05:30', ends_at: '2026-12-26T00:00:00+05:30', item_ids: [ID(2)],
    });
    expect(f!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByText('Christmas Special')).toBeInTheDocument();
  });

  it('after 26 Dec, Christmas and Sankranti fill in next year’s dates', async () => {
    serve(null);
    render(<I18nProvider><FestivalDialog menu={MENU} onClose={() => {}} now={() => Date.parse('2026-12-27T09:00:00+05:30')} /></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Christmas' }));
    expect(screen.getByLabelText('Starts (IST)')).toHaveValue('2027-12-24T00:00');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Sankranti' }));
    expect(screen.getByLabelText('Starts (IST)')).toHaveValue('2027-01-13T00:00');
  });

  it('the switch turns a festival off and on, saving the whole list each time', async () => {
    const put = serve([XMAS]);
    render(<I18nProvider><FestivalDialog menu={MENU} onClose={() => {}} now={() => NOW} /></I18nProvider>);
    const row = (await screen.findByText('Christmas Special')).closest('li')!;
    fireEvent.click(within(row).getByRole('switch', { name: /Christmas Special/ }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(sent(put)).toEqual([{ ...XMAS, enabled: false }]);
  });

  it('shows the server’s refusal (two festivals on at once) and keeps the list as it was', async () => {
    const put = serve([XMAS], async () => { throw new ApiClientError(400, 'VALIDATION_ERROR', 'invalid', { fields: ['festivals'] }); });
    render(<I18nProvider><FestivalDialog menu={MENU} onClose={() => {}} now={() => NOW} /></I18nProvider>);
    await screen.findByText('Christmas Special');
    fireEvent.click(screen.getByRole('button', { name: 'Add New Year' }));
    fireEvent.change(screen.getByLabelText('Starts (IST)'), { target: { value: '2026-12-25T00:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save festival' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/overlap|could not|check/i);
    expect(put).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Starts (IST)')).toHaveValue('2026-12-25T00:00'); // the form stays, so the Admin can fix the dates
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('Christmas Special')]);
  });

  it('refuses an end before the start before asking the server', async () => {
    const put = serve(null);
    render(<I18nProvider><FestivalDialog menu={MENU} onClose={() => {}} now={() => NOW} /></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Add another festival' }));
    fireEvent.change(screen.getByLabelText('Title (English)'), { target: { value: 'Ugadi Special' } });
    fireEvent.change(screen.getByLabelText('Ends (IST)'), { target: { value: '2026-12-20T00:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save festival' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The end must be after the start.');
    expect(put).not.toHaveBeenCalled();
  });
});
