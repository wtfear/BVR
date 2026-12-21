// BD-160 (owner 2026-12-21): dish offers on the customer screens. The menu shows both prices with "pay online" and
// the last day; a code for chosen dishes names them when the cart has none (English and Telugu).
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiClientError } from '../api/client';
import type { MenuItem } from '../api/types';
import { couponRefusalText } from '../portals/customer/CouponBox';
import { OfferNote, PlatePrice, offerLastDay } from '../portals/customer/dishOffer';

const V = (over: Partial<MenuItem['variants'][number]> = {}): MenuItem['variants'][number] => ({
  id: '0190f5c0-0000-7000-8000-0000000000b1', label: 'Full', label_te: null, price_paise: 25000, is_default: true, ...over,
});
const ITEM = (variants: MenuItem['variants']): MenuItem => ({
  id: '0190f5c0-0000-7000-8000-0000000000a1', name: 'Chicken Dum Biryani', name_te: 'చికెన్ దమ్ బిర్యానీ', description: null, description_te: null,
  diet_type: 'NON_VEG', image_url: null, prep_time_min: 20, packaging_fee_paise: 0, variants,
});
const ENDS = '2026-12-31T18:30:00.000Z'; // 1 Jan 2027 00:00 IST, exclusive

afterEach(() => { localStorage.clear(); });

describe('menu dish offers (BD-160)', () => {
  it('the last day is the IST day before an exclusive midnight end', () => {
    expect(offerLastDay(ENDS)).toBe('31 Dec');
    expect(offerLastDay('2026-12-25T12:30:00.000Z')).toBe('25 Dec'); // 18:00 IST on the 25th
  });

  it('a plate on offer shows the menu price struck and the online price; a plate without one shows just its price', () => {
    const { container } = render(<span><PlatePrice variant={V({ offer: { price_after_paise: 19900, ends_at: ENDS } })} /></span>);
    expect(container.querySelector('s')?.textContent).toBe('₹250');
    expect(container.textContent).toContain('₹199');
    const plain = render(<span data-testid="p"><PlatePrice variant={V()} /></span>);
    expect(plain.getByTestId('p').textContent).toBe('₹250');
    expect(plain.getByTestId('p').querySelector('s')).toBeNull();
  });

  it('the note names the biggest saving over the plates and the last day, in English and Telugu; none without an offer', () => {
    const item = ITEM([V({ offer: { price_after_paise: 22000, ends_at: ENDS } }), V({ id: '0190f5c0-0000-7000-8000-0000000000b2', label: 'Half', price_paise: 15000, offer: { price_after_paise: 14000, ends_at: ENDS } })]);
    render(<OfferNote item={item} locale="en" />);
    expect(screen.getByText('₹30 off when you pay online · till 31 Dec')).toBeInTheDocument();
    expect(screen.getByText('Pay online')).toBeInTheDocument();
    render(<OfferNote item={item} locale="te" />);
    expect(screen.getByText('ఆన్‌లైన్‌లో చెల్లిస్తే ₹30 తగ్గింపు · 31 Dec వరకు')).toBeInTheDocument();
    const none = render(<OfferNote item={ITEM([V()])} locale="en" />);
    expect(none.container.textContent).toBe('');
  });
});

describe('a code for chosen dishes (BD-160)', () => {
  const refusal = (details: Record<string, unknown>) => new ApiClientError(422, 'COUPON_NOT_VALID', 'no', { reason: 'NOT_FOR_THESE_DISHES', ...details }, false);
  it('names the dishes and portions, Telugu names when there are some', () => {
    const dishes = [{ name: 'Chicken Dum Biryani', name_te: 'చికెన్ దమ్ బిర్యానీ', portion: 'Full', portion_te: null }, { name: 'Mutton Fry', name_te: null, portion: null, portion_te: null }];
    expect(couponRefusalText(refusal({ dishes }), 'en')).toBe('This code is for Chicken Dum Biryani (Full) or Mutton Fry. Add it to use the code.');
    expect(couponRefusalText(refusal({ dishes }), 'te')).toBe('ఈ కోడ్ చికెన్ దమ్ బిర్యానీ (Full) లేదా Mutton Fry కోసం. కోడ్ వాడటానికి దాన్ని జోడించండి.');
  });
  it('without usable names it still says why', () => {
    for (const d of [{}, { dishes: [] }, { dishes: 'x' }, { dishes: [null, 3, { name: 7 }] }]) {
      expect(couponRefusalText(refusal(d), 'en'), JSON.stringify(d)).toBe('This code is not for the dishes in your cart.');
    }
  });
});
