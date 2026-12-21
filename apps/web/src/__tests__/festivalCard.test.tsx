// Festival highlight on the customer menu (BD-158, route A-30 BD-08.16; owner 2026-12-19/21). Look only: a card, a
// countdown in the last 3 days, a row of festival dishes joined with #2 (a sold-out dish simply drops out), and a badge.
// Any failure hides it: it is decoration, never a reason to break the menu. Customer tier is AA (CLAUDE.md §8).
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../api/client';
import type { FestivalResponse, MenuItem, MenuResponse } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import FestivalCard, { FESTIVAL_THEME_COLORS } from '../portals/customer/FestivalCard';

const ID = (n: number) => `0190f5c0-0000-7000-8000-${String(n).padStart(12, '0')}`;
const dish = (n: number, name: string, price: number): MenuItem => ({
  id: ID(n), name, name_te: `${name} TE`, description: null, description_te: null, diet_type: 'NON_VEG', image_url: null,
  prep_time_min: 20, packaging_fee_paise: 0,
  variants: [{ id: ID(n + 500), label: 'Full', label_te: null, price_paise: price, is_default: true }],
});
const ITEMS = [dish(1, 'Chicken Dum Biryani', 29_000), dish(2, 'Plum Cake', 12_000)];
const MENU = { menu_version: 1, eta_base_min: 30, categories: [{ id: ID(400), name: 'Specials', name_te: null, sort_order: 1, items: ITEMS }] } as unknown as MenuResponse;
const NOW = Date.parse('2026-12-24T12:00:00+05:30');
const festival = (over: Partial<NonNullable<FestivalResponse['festival']>> = {}): FestivalResponse => ({
  festival: {
    id: ID(9), preset: 'CHRISTMAS', title: 'Christmas Special', title_te: 'క్రిస్మస్ స్పెషల్', text: 'Plum cake with every biryani', text_te: 'ప్రతి బిర్యానీతో కేక్',
    theme: 'CHRISTMAS_RED', badge: 'FESTIVAL_SPECIAL', ends_at: '2026-12-26T00:00:00+05:30', item_ids: [ID(2), ID(77), ID(1)], ...over,
  },
});
const answer = (r: FestivalResponse | Error) => vi.spyOn(apiClient, 'get').mockImplementation(async (path) => {
  if (path !== '/menu/festival') throw new Error(`Unexpected GET ${path}`);
  if (r instanceof Error) throw r;
  return r;
});
const show = (onPick?: (p: { item: MenuItem }) => void, te = false) => {
  if (te) localStorage.setItem('bvr_lang', 'te');
  return render(<I18nProvider><FestivalCard menu={MENU} now={() => NOW} onPick={onPick} /></I18nProvider>);
};

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe('FestivalCard (BD-158)', () => {
  it('shows the title, text, badge and the festival dishes in the Admin order, leaving out one no longer on the menu', async () => {
    answer(festival());
    show();
    expect(await screen.findByRole('heading', { name: 'Christmas Special' })).toBeInTheDocument();
    expect(screen.getByText('Plum cake with every biryani')).toBeInTheDocument();
    const names = screen.getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(names).toHaveLength(2);
    expect(names[0]).toContain('Plum Cake');
    expect(names[1]).toContain('Chicken Dum Biryani');
    expect(screen.getAllByText('Festival special')).toHaveLength(2);
    expect(screen.getByText(/Ends in 1 day 12 h/)).toBeInTheDocument();
  });

  it('shows no countdown more than 3 days before the end', async () => {
    answer(festival({ ends_at: '2026-12-28T12:00:01+05:30' }));
    show();
    await screen.findByRole('heading', { name: 'Christmas Special' });
    expect(screen.queryByText(/Ends in/)).not.toBeInTheDocument();
  });

  it('speaks Telugu when the customer chose it, falling back to English where the Admin left Telugu empty', async () => {
    answer(festival({ text_te: '' }));
    show(undefined, true);
    expect(await screen.findByRole('heading', { name: 'క్రిస్మస్ స్పెషల్' })).toBeInTheDocument();
    expect(screen.getByText('Plum cake with every biryani')).toBeInTheDocument();
    expect(screen.getByText('Plum Cake TE')).toBeInTheDocument();
  });

  it('Add opens the dish for the cart; without a handler (shop closed) there is no button', async () => {
    const onPick = vi.fn();
    answer(festival());
    const { unmount } = show(onPick);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Plum Cake' }));
    expect(onPick).toHaveBeenCalledWith({ item: ITEMS[1] });
    unmount();
    answer(festival());
    show();
    await screen.findByRole('heading', { name: 'Christmas Special' });
    expect(screen.queryByRole('button', { name: /^Add / })).not.toBeInTheDocument();
  });

  it('shows the card with no dish row when none of its dishes are on the menu', async () => {
    answer(festival({ item_ids: [ID(77)] }));
    show();
    await screen.findByRole('heading', { name: 'Christmas Special' });
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('shows nothing when no festival is on, when the request fails, or when the end has already passed on this phone', async () => {
    for (const r of [{ festival: null }, new Error('offline'), festival({ ends_at: '2026-12-24T11:59:59+05:30' }), 'throws at once'] as const) {
      if (r === 'throws at once') vi.spyOn(apiClient, 'get').mockImplementation(() => { throw new Error('Unexpected GET'); });
      else answer(r);
      const { container, unmount } = show();
      await new Promise((res) => setTimeout(res, 20));
      expect(container).toBeEmptyDOMElement();
      unmount();
      vi.restoreAllMocks();
    }
  });

  it('every colour set keeps text and badge at AA (4.5:1) or better', () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    for (const [name, c] of Object.entries(FESTIVAL_THEME_COLORS)) {
      expect(ratio(c.fg, c.bg), `${name} text`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(c.badgeFg, c.badgeBg), `${name} badge`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
