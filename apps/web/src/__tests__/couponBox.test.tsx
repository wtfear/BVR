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

// Mutation pass 2026-12-21 (Stryker web): Telugu words, errors that are not a coupon refusal, the Enter key, the busy
// state, and codes with extra characters at either end.
describe('CouponBox edges (BD-159, mutation pass)', () => {
  const type = (v: string, label: RegExp = /coupon code/i) => fireEvent.change(screen.getByLabelText(label), { target: { value: v } });
  const apply = (name: RegExp = /apply/i) => fireEvent.click(screen.getByRole('button', { name }));

  it('Telugu: the saving, online only, and the minimum with its shortfall', async () => {
    show(vi.fn(), OK, true);
    expect(screen.getByText('మీకు ₹100 ఆదా')).toBeInTheDocument();
    expect(screen.getByText('కూపన్‌లు ఆన్‌లైన్ చెల్లింపుకు మాత్రమే.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'తీసివేయండి' })).toBeInTheDocument();
  });
  it('Telugu minimum text', async () => {
    refuse('BELOW_MINIMUM', { minimum_paise: 60000, shortfall_paise: 5000 });
    show(vi.fn(), null, true);
    type('FEAST100', /కూపన్ కోడ్/);
    apply(/వర్తింపజేయండి/);
    expect(await screen.findByRole('alert')).toHaveTextContent('ఈ కోడ్ కోసం ఇంకా ₹50 ఆహారం జోడించండి (కనీసం ₹600).');
  });
  it('a minimum refusal without its amounts says only that the code is not valid here', async () => {
    refuse('BELOW_MINIMUM', { shortfall_paise: 5000 });
    show();
    type('FEAST100');
    apply();
    expect(await screen.findByRole('alert')).toHaveTextContent('This code is not valid.');
  });
  it('the server refusing the shape of the code (400) reads as not valid, in either language', async () => {
    vi.spyOn(apiClient, 'post').mockRejectedValue(new ApiClientError(400, 'VALIDATION_ERROR', 'bad', { fields: ['code'] }, false));
    show(vi.fn(), null, true);
    type('FEAST100', /కూపన్ కోడ్/);
    apply(/వర్తింపజేయండి/);
    expect(await screen.findByRole('alert')).toHaveTextContent('ఈ కోడ్ చెల్లదు.');
  });
  it('another error (the shop closed meanwhile) shows that error, not a coupon reason', async () => {
    vi.spyOn(apiClient, 'post').mockRejectedValue(new ApiClientError(409, 'STORE_CLOSED', 'closed', undefined, false));
    show(vi.fn(), null, true);
    type('FEAST100', /కూపన్ కోడ్/);
    apply(/వర్తింపజేయండి/);
    expect(await screen.findByRole('alert')).toHaveTextContent('రెస్టారెంట్ ప్రస్తుతం మూసి ఉంది');
  });
  it('Enter applies; other keys do not', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(OK);
    const onApplied = show();
    type('FEAST100');
    fireEvent.keyDown(screen.getByLabelText(/coupon code/i), { key: 'a' });
    expect(post).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText(/coupon code/i), { key: 'Enter' });
    await vi.waitFor(() => expect(onApplied).toHaveBeenCalledWith(OK));
  });
  it('Apply is off for an empty or blank box, says Checking… while waiting, and is back after a refusal, which clears on the next try', async () => {
    let fail: (e: unknown) => void = () => {};
    vi.spyOn(apiClient, 'post').mockImplementation(() => new Promise((_r, rej) => { fail = rej; }));
    show();
    expect(screen.getByPlaceholderText('Have a coupon?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    type('   ');
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    type('FEAST100');
    apply(/^apply$/i);
    expect(await screen.findByRole('button', { name: 'Checking…' })).toBeDisabled();
    fail(new ApiClientError(422, 'COUPON_NOT_VALID', 'no', { reason: 'ENDED' }, false));
    expect(await screen.findByRole('alert')).toHaveTextContent('This offer has ended.');
    expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled();
    type('NEW YEAR');
    apply(/^apply$/i);
    expect(screen.getByRole('alert')).toHaveTextContent('This code is not valid.');
  });
  it.each(['-FEAST', 'FEAST-', 'ABC', 'A'.repeat(17)])('%s is refused without asking the server', (bad) => {
    const post = vi.spyOn(apiClient, 'post');
    show();
    type(bad);
    apply();
    expect(screen.getByRole('alert')).toHaveTextContent('This code is not valid.');
    expect(post).not.toHaveBeenCalled();
  });
});
