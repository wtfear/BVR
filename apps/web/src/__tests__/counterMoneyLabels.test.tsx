// Mutation run 2026-12-20 (Stryker): every payment state the Counter card can show, the 5-minute boundary of the
// rider warning (BD-139) and the dish line with notes (BD-143/BD-144). Owner, 19 Dec 2026: a paid order never asks
// for cash; an unpaid cash order says how much to collect.
import { describe, expect, it } from 'vitest';
import type { OrderDetail } from '../api/types';
import { itemsLine, payment, RIDER_START_LIMIT_MS, riderLateMinutes } from '../portals/counter/CounterBoardPage';

const base = { pricing: { total_paise: 31_500 }, payment_mode: 'COD', cod: null, assignment: null, items: [] } as unknown as OrderDetail;
const withCod = (status: string | null): OrderDetail => ({ ...base, cod: status === null ? null : { status, expected_paise: 31_500 } }) as OrderDetail;

describe('payment(): what the Counter card says about money', () => {
  it.each([
    ['CASH_COLLECTED', 'Cash collected by rider ₹315', true, false],
    ['HANDED_OVER_TO_COUNTER', 'Cash collected by rider ₹315', true, false],
    ['UPI_CONFIRMED', 'Paid by UPI ₹315', true, false],
    ['SETTLED_VIA_PG', 'Paid by UPI ₹315', true, false],
    ['UPI_QR_PENDING', 'Customer paying by UPI ₹315', false, false],
    ['VOIDED_ON_FAILURE', 'Not paid ₹315', false, false],
    ['UNCOLLECTED', 'Collect ₹315 cash', false, true],
    [null, 'Collect ₹315 cash', false, true],
  ])('cash order, %s', (status, label, paid, cashDue) => {
    expect(payment(withCod(status))).toEqual({ label, paid, cashDue });
  });
  it('a prepaid order is paid online and never asks for cash, whatever the cash row says', () => {
    expect(payment({ ...withCod('UNCOLLECTED'), payment_mode: 'PREPAID' } as OrderDetail)).toEqual({ label: 'Paid online ₹315', paid: true, cashDue: false });
  });
});

describe('riderLateMinutes(): the 5-minute "rider hasn’t started" warning', () => {
  const t0 = Date.parse('2026-12-12T12:00:00Z');
  const bag = (a: Partial<NonNullable<OrderDetail['assignment']>>) => ({ ...base, assignment: { status: 'ASSIGNED', assigned_at: '2026-12-12T12:00:00Z', started_at: null, ...a } }) as OrderDetail;
  it('is exactly five minutes', () => {
    expect(RIDER_START_LIMIT_MS).toBe(300_000);
    expect(riderLateMinutes(bag({}), t0 + 300_000 - 1)).toBeNull();
    expect(riderLateMinutes(bag({}), t0 + 300_000)).toBe(5);
    expect(riderLateMinutes(bag({}), t0 + 659_999)).toBe(10);
  });
  it('never warns once the rider started, after the doorstep steps began, without a rider or with a broken time', () => {
    const late = t0 + 600_000;
    expect(riderLateMinutes(bag({ started_at: '2026-12-12T12:01:00Z' }), late)).toBeNull();
    expect(riderLateMinutes(bag({ status: 'AWAITING_OTP' }), late)).toBeNull();
    expect(riderLateMinutes(base, late)).toBeNull();
    expect(riderLateMinutes(bag({ assigned_at: 'not a time' }), late)).toBeNull();
  });
});

describe('itemsLine(): dishes on the Counter card', () => {
  it('shows the portion unless it is Standard, then the dish note in brackets, comma separated', () => {
    const o = { ...base, items: [
      { qty: 2, name: 'Chicken Dum Biryani', variant_label: 'Full', note: 'extra masala' },
      { qty: 1, name: 'Butter Naan', variant_label: 'Standard', note: null },
      { qty: 1, name: 'Lassi', variant_label: 'Standard' },
    ] } as unknown as OrderDetail;
    expect(itemsLine(o)).toBe('2 × Chicken Dum Biryani (Full) (extra masala), 1 × Butter Naan, 1 × Lassi');
  });
});
