// Counter "Mark delivered" for a cash order the rider could not close (C1:L353, BD-138 a).
// The server's guard (packages/fsm/src/machines/assignment.ts, COUNTER_RECORD_CASH_AND_OVERRIDE) accepts the
// event only with voice_verified and reason RIDER_DEVICE_DEAD; the typed words travel as override_reason.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../api/client';
import type { OrderDetail } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import { OverrideOrFailureModal } from '../portals/counter/CounterModals';

const order = (payment_mode: 'COD' | 'PREPAID'): OrderDetail => ({
  id: 'ord-1', display_code: 'NLG-261218-003', area_tag: 'Ramagiri', status: 'DISPATCHED', version: 5,
  kitchen_mode_snapshot: 'PRINTER_KOT', kot_emergency_flagged: false, created_at: '2026-12-18T07:40:00Z', updated_at: '2026-12-18T07:48:00Z',
  kot_printed_at: null, kds_cancel_acked_at: null, special_instructions: null, items: [], exception_reasons: [], payment_mode,
  delivered_at: null, failure_fault_class: null, refund_eligibility: null,
  customer: { name: 'Manjith', phone_e164: '+919000000001', address: { house_no: '1', landmark: 'Temple' } },
  pricing: { subtotal_paise: 30000, packaging_fee_paise: 0, delivery_fee_paise: 2500, taxable_value_paise: 32500, cgst_paise: 0, sgst_paise: 0, round_off_paise: 0, total_paise: 32500, gst_mode: 'INCLUSIVE' },
  assignment: { id: 'asgn-1', status: 'ASSIGNED', version: 2, rider_id: 'r-1', rider_name: 'Ravi', rider_phone_e164: '+919000000002', otp_attempts: 0, otp_resend_count: 0, assigned_at: '2026-12-12T12:00:00Z', started_at: null },
  cod: null, refund: null, print_jobs: [],
} as unknown as OrderDetail);

async function markDelivered(mode: 'record-cash-override' | 'manual-override', payment: 'COD' | 'PREPAID') {
  const post = vi.spyOn(apiClient, 'post').mockResolvedValue({});
  const done = vi.fn();
  render(<I18nProvider><OverrideOrFailureModal order={order(payment)} mode={mode} onClose={vi.fn()} onDone={done} /></I18nProvider>);
  await userEvent.click(screen.getByRole('checkbox'));
  await userEvent.type(screen.getByRole('textbox'), 'Phone dead');
  await userEvent.click(screen.getByRole('button', { name: 'Yes, delivered' }));
  await waitFor(() => expect(done).toHaveBeenCalled());
  return post.mock.calls[0]![1] as Record<string, unknown>;
}

describe('Counter Mark delivered (BD-138 a)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('cash order: sends RIDER_DEVICE_DEAD as the reason the server guard needs, and the typed words as override_reason', async () => {
    const body = await markDelivered('record-cash-override', 'COD');
    expect(body).toMatchObject({
      event: 'COUNTER_RECORD_CASH_AND_OVERRIDE', expected_version: 2, voice_verified: true,
      reason: 'RIDER_DEVICE_DEAD', override_reason: 'Phone dead',
    });
  });

  it('prepaid order: the manual override is unchanged (no reason code)', async () => {
    const body = await markDelivered('manual-override', 'PREPAID');
    expect(body).toMatchObject({ event: 'COUNTER_MANUAL_OVERRIDE', expected_version: 2, voice_verified: true, override_reason: 'Phone dead' });
    expect(body).not.toHaveProperty('reason');
  });
});
