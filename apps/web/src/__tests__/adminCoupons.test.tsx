// BD-159: Admin → Menu → Offers. The Admin makes coupon codes (₹ off or % off with a cap, minimum food, IST dates,
// limits, first order only), switches them on and off, and sees how many uses count. Amounts are typed in rupees.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import type { AdminCoupon } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import { CouponDialog } from '../portals/admin/CouponEditor';

const NOW = Date.parse('2026-12-21T10:00:00+05:30');
const SAVED: AdminCoupon = {
  id: '0190f5c0-0000-7000-8000-000000000001', code: 'FEAST100', kind: 'FLAT', amount_paise: 10000, percent_bps: null, max_discount_paise: null,
  min_subtotal_paise: 60000, starts_at: '2026-12-24T00:00:00.000Z', ends_at: '2026-12-26T00:00:00.000Z', total_limit: 200, per_phone_limit: 1,
  first_order_only: false, enabled: true, used_count: 3, created_at: '2026-12-21T04:00:00.000Z',
};
const list = (coupons: AdminCoupon[]) => vi.spyOn(apiClient, 'get').mockResolvedValue({ coupons });
const show = () => render(<I18nProvider><CouponDialog onClose={vi.fn()} now={() => NOW} /></I18nProvider>);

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
      starts_at: '2026-12-24T00:00:00+05:30', ends_at: '2026-12-26T00:00:00+05:30', total_limit: null, per_phone_limit: 1, first_order_only: false, enabled: true,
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
