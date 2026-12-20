// Stryker 2026-12-20 (BD-146): the cart's rules for a dish note (BD-143), tested on the cart itself.
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CustomerCartProvider, useCustomerCart, type CartItemEntry } from '../portals/customer/CustomerCartContext';

const dish: Omit<CartItemEntry, 'qty'> = {
  variant_id: 'var-1', item_id: 'item-1', name: 'Chicken Dum Biryani', name_te: null, variant_label: 'Full', variant_label_te: null,
  diet_type: 'NON_VEG', unit_price_paise: 29_000,
};
const wrapper = ({ children }: { children: ReactNode }) => <CustomerCartProvider>{children}</CustomerCartProvider>;

describe('cart dish note (BD-143)', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => window.localStorage.clear());

  it('keeps at most 60 letters, an empty note removes it, a dish not in the cart is ignored, and a new quantity keeps the note', () => {
    const { result } = renderHook(() => useCustomerCart(), { wrapper });
    act(() => result.current.addOrIncrement(dish));
    act(() => result.current.setDishNote('var-1', 'x'.repeat(61)));
    expect(result.current.itemsMap['var-1']!.note).toBe('x'.repeat(60));
    act(() => result.current.setDishNote('var-1', 'extra masala'));
    act(() => result.current.setVariantQty(dish, 3));
    expect(result.current.itemsMap['var-1']).toMatchObject({ qty: 3, note: 'extra masala' });
    act(() => result.current.setDishNote('var-1', ''));
    expect(result.current.itemsMap['var-1']).not.toHaveProperty('note');
    expect(result.current.itemsMap['var-1']!.qty).toBe(3);
    const before = result.current.itemsMap;
    act(() => result.current.setDishNote('not-in-cart', 'no onion'));
    expect(result.current.itemsMap).toBe(before);
    expect(result.current.itemsMap).not.toHaveProperty('not-in-cart');
  });

  it('setting a quantity on a dish not yet in the cart adds it with that quantity', () => {
    const { result } = renderHook(() => useCustomerCart(), { wrapper });
    act(() => result.current.setVariantQty(dish, 2));
    expect(result.current.itemsMap['var-1']).toMatchObject({ ...dish, qty: 2 });
  });
});
