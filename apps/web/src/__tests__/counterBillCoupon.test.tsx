// BD-159 (owner answer 5, 2026-12-21): the Counter "See bill" view shows the coupon as its own minus line, so
// food - coupon + delivery = total, as on the printed bill. A bill without a coupon looks exactly as before.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../api/client';
import type { Receipt } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import { CounterHistoryPage } from '../portals/counter/CounterHistoryPage';

const ORDER = { id: '0190f5c0-0000-7000-8000-000000000001', display_code: 'NLG-261221-007', area_tag: 'Ramagiri', status: 'DELIVERED', version: 5,
  kitchen_mode_snapshot: 'PRINTER_KOT', kot_emergency_flagged: false, created_at: '2026-12-21T07:00:00Z', updated_at: '2026-12-21T08:00:00Z',
  kot_printed_at: null, kds_cancel_acked_at: null, special_instructions: null, items: [], exception_reasons: [], payment_mode: 'PREPAID',
  delivered_at: '2026-12-21T08:00:00Z', failure_fault_class: null, refund_eligibility: null, customer: { name: 'Lakshmi', phone_e164: '+919848012345', address: {} },
  pricing: { subtotal_paise: 60000, packaging_fee_paise: 0, delivery_fee_paise: 0, taxable_value_paise: 47619, cgst_paise: 1190, sgst_paise: 1191, round_off_paise: 0, total_paise: 50000, gst_mode: 'INCLUSIVE', discount_paise: 10000 },
  assignment: null };
const receipt = (over: Partial<Receipt> = {}): Receipt => ({
  invoice_type: 'TAX_INVOICE', merchant: { legal_name: 'X', trade_name: 'X', address_line: '', fssai_number: '', sac_code: '996331', support_phone_e164: '' },
  display_code: 'NLG-261221-007', ordered_at: '2026-12-21T07:00:00Z', items: [{ name: 'Chicken Dum Biryani', variant_label: 'Full', qty: 2, unit_price_paise: 30000, line_total_paise: 60000 }],
  subtotal_paise: 60000, packaging_fee_paise: 0, delivery_fee_paise: 0, taxable_value_paise: 47619, cgst_paise: 1190, sgst_paise: 1191, round_off_paise: 0,
  total_paise: 50000, gst_mode: 'INCLUSIVE', payment_mode: 'PREPAID', discount_paise: 10000, coupon_code: 'FEAST100', ...over,
});
const open = async (r: Receipt) => {
  vi.spyOn(apiClient, 'get').mockImplementation(async (path) => (String(path).includes('/receipt') ? r : { data: [ORDER], pagination: { next_cursor: null } }));
  render(<I18nProvider><CounterHistoryPage /></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'See bill' }));
  return screen.findByRole('dialog');
};

afterEach(() => vi.restoreAllMocks());

describe('Counter bill view coupon line (BD-159)', () => {
  it('shows "Coupon FEAST100 −₹100.00" between food and total', async () => {
    const d = await open(receipt());
    expect(within(d).getByText('Coupon FEAST100')).toBeInTheDocument();
    expect(within(d).getByText('−₹100.00')).toBeInTheDocument();
  });
  it('no coupon line on a bill without one', async () => {
    const d = await open(receipt({ discount_paise: undefined, coupon_code: undefined, total_paise: 60000 }));
    expect(within(d).queryByText(/Coupon/)).toBeNull();
  });
});

// BD-160 k: dish offers show as their own minus line above the coupon, as on the printed bill.
describe('Counter bill view dish offers line (BD-160)', () => {
  it('shows "Dish offers −₹51.00" above the coupon line', async () => {
    const d = await open(receipt({ offer_discount_paise: 5100, total_paise: 44900 }));
    const offers = within(d).getByText('Dish offers');
    expect(within(d).getByText('−₹51.00')).toBeInTheDocument();
    expect(offers.compareDocumentPosition(within(d).getByText('Coupon FEAST100')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('no line without dish offers', async () => {
    const d = await open(receipt());
    expect(within(d).queryByText('Dish offers')).toBeNull();
  });
});
