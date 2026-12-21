// BD-159: the checkout "Have a coupon?" box. It asks A-31 for the discounted online price, shows the saving, and says
// in the customer's language why a code cannot be used. A code is for online payment only.
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import type { CouponCheckResponse } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import CouponBox from '../portals/customer/CouponBox';

const SID = '0190f5c0-0000-7000-8000-000000000001';
const OK: CouponCheckResponse = { code: 'FEAST100', discount_paise: 10000, pricing: {
  subtotal_paise: 60000, discount_paise: 10000, packaging_fee_paise: 0, delivery_fee_paise: 0, taxable_value_paise: 47619, cgst_paise: 1190, sgst_paise: 1191,
  round_off_paise: 0, total_paise: 50000, gst_mode: 'INCLUSIVE' } };
const show = (onApplied = vi.fn(), applied: CouponCheckResponse | null = null, te = false) => {
  if (te) localStorage.setItem('bvr_lang', 'te');
  render(<I18nProvider><CouponBox sid={SID} applied={applied} onApplied={onApplied} /></I18nProvider>);
  return onApplied;
};
const refuse = (reason: string, details: Record<string, unknown> = {}) =>
  vi.spyOn(apiClient, 'post').mockRejectedValue(new ApiClientError(422, 'COUPON_NOT_VALID', 'no', { reason, ...details }, false));

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe('CouponBox (BD-159)', () => {
  it('applies a code: calls A-31 for this session and hands back the discounted price', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(OK);
    const onApplied = show();
    fireEvent.change(screen.getByLabelText(/coupon code/i), { target: { value: ' feast100 ' } });
    fireEvent.click(screen.getByRole('button', { name: /apply/i }));
    await vi.waitFor(() => expect(onApplied).toHaveBeenCalledWith(OK));
    expect(post).toHaveBeenCalledWith(`/checkout/sessions/${SID}/coupon`, { code: 'FEAST100' }, { staffAuth: false });
  });

  it('an applied code shows the saving and can be removed', () => {
    const onApplied = show(vi.fn(), OK);
    expect(screen.getByText(/FEAST100/)).toBeInTheDocument();
    expect(screen.getByText(/You save ₹100/)).toBeInTheDocument();
    expect(screen.getByText(/online payment only/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /remove/i }));
    expect(onApplied).toHaveBeenCalledWith(null);
  });

  it('says why a code cannot be used, with the shortfall for a minimum', async () => {
    refuse('BELOW_MINIMUM', { minimum_paise: 60000, shortfall_paise: 5000 });
    const onApplied = show();
    fireEvent.change(screen.getByLabelText(/coupon code/i), { target: { value: 'FEAST100' } });
    fireEvent.click(screen.getByRole('button', { name: /apply/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Add ₹50 more food to use this code (minimum ₹600).');
    expect(onApplied).not.toHaveBeenCalled();
  });

  it.each([
    ['NOT_FOUND', 'This code is not valid.'], ['ENDED', 'This offer has ended.'], ['NOT_STARTED', 'This offer has not started yet.'],
    ['USED_UP', 'This offer is fully used.'], ['ALREADY_USED', 'You have already used this code.'], ['FIRST_ORDER_ONLY', 'This code is for your first order only.'],
  ])('%s has its own words', async (reason, text) => {
    refuse(reason);
    show();
    fireEvent.change(screen.getByLabelText(/coupon code/i), { target: { value: 'FEAST100' } });
    fireEvent.click(screen.getByRole('button', { name: /apply/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });

  it('a code that is not letters and digits is refused without asking the server; Telugu words in Telugu', () => {
    const post = vi.spyOn(apiClient, 'post');
    show(vi.fn(), null, true);
    fireEvent.change(screen.getByLabelText(/కూపన్ కోడ్/), { target: { value: 'NEW YEAR' } });
    fireEvent.click(screen.getByRole('button', { name: /వర్తింపజేయండి/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('ఈ కోడ్ చెల్లదు.');
    expect(post).not.toHaveBeenCalled();
  });
});
