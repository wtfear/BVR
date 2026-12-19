// BD-135: the rider's open PIN screen follows the server. A wrong PIN raises the assignment version (C1 SM4 L299-362),
// so the next try must carry the new version; a Counter resend and a doorstep UPI payment must move the open screen.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiClient } from '../api/client';
import * as sseModule from '../api/sse';
import * as staffSessionModule from '../api/staffSession';
import type { RiderBag } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import DeliveryPortal from '../portals/delivery';
import { getDeliveryDb, listOfflineHandovers, upsertOfflineHandover } from '../portals/delivery/db';

const AID = 'aaaa1111-1111-4111-8111-111111111111';
const bagOf = (over: Partial<RiderBag> = {}): RiderBag => ({
  assignment_id: AID, order_id: 'ord-1', display_code: 'NLG-261217-001', area_tag: 'Ramagiri', status: 'AWAITING_OTP', version: 2,
  payment_mode: 'PREPAID', cod_status: null, collect_paise: 0, doorstep_attempt_id: null, otp_attempts_left: 5, assigned_at: '2026-12-17T12:00:00Z', started_at: null,
  customer: { name: 'Test', phone_e164: '+919848000000', address: { house_no: '1', colony_or_street: 'X', landmark: 'Y', area_tag: 'Ramagiri' } },
  ...over,
});

/** A small fake server: it holds one bag and refuses a stale version exactly like the real one. */
let server: RiderBag;
let pin: string;
let orderEvent: () => void;
const refuse = (status: number, code: string) =>
  new ApiClientError(status, code, code, { attempts_left: server.otp_attempts_left, latest: { status: server.status, version: server.version } });
const tryPin = (version: number, otp: string) => {
  if (version !== server.version) throw refuse(409, 'VERSION_CONFLICT');
  if (otp === pin) { server = { ...server, status: 'COMPLETED', version: version + 1 }; return { status: 'COMPLETED', delivered_at: '2026-12-17T12:30:00Z' }; }
  const left = server.otp_attempts_left - 1;
  server = { ...server, version: version + 1, otp_attempts_left: left, status: left === 0 ? 'OTP_LOCKED' : 'AWAITING_OTP' };
  throw left === 0 ? refuse(409, 'OTP_LOCKED') : refuse(422, 'INVALID_OTP');
};

async function open(button: RegExp) {
  const user = userEvent.setup();
  render(<I18nProvider><DeliveryPortal view="active" /></I18nProvider>);
  await user.click(await screen.findByRole('button', { name: button }));
  const type = async (code: string) => {
    for (const d of code) await user.click(screen.getByRole('button', { name: d }));
    await user.click(screen.getByRole('button', { name: /Verify PIN & Complete Delivery/i }));
  };
  return { user, type };
}

describe('rider PIN screen stays in step with the server (BD-135)', () => {
  beforeEach(async () => {
    const db = getDeliveryDb();
    await db.open();
    await Promise.all([db.cachedBags.clear(), db.cacheMeta.clear(), db.offlineHandovers.clear()]);
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
    server = bagOf();
    pin = '4821';
    vi.spyOn(staffSessionModule, 'useStaffSession').mockReturnValue({
      status: 'authenticated', error: null, refresh: vi.fn().mockResolvedValue(undefined), logout: vi.fn().mockResolvedValue(undefined),
      user: { id: 'rider-1', name: 'Rider', role: 'DELIVERY_BOY', is_on_duty: true, phone_e164: '+919848099999', pin_change_required: false },
    });
    vi.spyOn(sseModule, 'createSseClient').mockReturnValue({
      onStateChange: () => () => {}, close: vi.fn(), reconnect: vi.fn(),
      subscribe: (type: string, cb: () => void) => { if (type === 'ORDER_EVENT') orderEvent = cb; return () => {}; },
    } as unknown as sseModule.BvrSseClient);
    vi.spyOn(apiClient, 'get').mockImplementation(() =>
      Promise.resolve({ assignments: server.status === 'COMPLETED' ? [] : [server], cash_in_hand_paise: 0 }));
    vi.spyOn(apiClient, 'post').mockImplementation(async (path, body) => {
      const b = body as { expected_version: number; expected_assignment_version: number; otp: string };
      if (path === `/assignments/${AID}/submit-otp`) return tryPin(b.expected_version, b.otp);
      if (path === `/assignments/${AID}/complete-offline-handover`) {
        if (server.status === 'AWAITING_OTP') throw refuse(409, 'INVALID_STATE_TRANSITION'); // C1:L354: only before the PIN step
        return tryPin(b.expected_assignment_version, b.otp);
      }
      if (path === `/assignments/${AID}/doorstep-qr`) return { attempt_id: 'att-1', qr_mode: 'UPI_QR', qr_payload: 'data:image/png;base64,iVBORw0KGgo=', expires_at: new Date(Date.now() + 180_000).toISOString() };
      throw new Error(`Unexpected POST ${path}`);
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('wrong PIN, then the right PIN in the same window: delivered on that try', async () => {
    const { type } = await open(/Enter Customer PIN/i);
    await type('0000');
    await screen.findByText('4 of 5 attempts left');
    await type('4821');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.status).toBe('COMPLETED');
  });

  it('someone else changed the order first: one refusal, then the same PIN goes through', async () => {
    const { user, type } = await open(/Enter Customer PIN/i);
    server = { ...server, version: 5 }; // changed while this phone missed the live event
    await type('4821');
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /Verify PIN & Complete Delivery/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.status).toBe('COMPLETED');
  });

  it('locked after 5 wrong PINs: the Counter sends a new PIN and the open window takes it', async () => {
    const { type } = await open(/Enter Customer PIN/i);
    for (let i = 4; i >= 1; i--) { await type('0000'); await screen.findByText(`${i} of 5 attempts left`); }
    await type('0000');
    await screen.findByText(/^OTP LOCKED — CALL COUNTER$/);

    server = { ...server, status: 'AWAITING_OTP', version: server.version + 1, otp_attempts_left: 5 };
    pin = '7315';
    act(() => orderEvent());
    await screen.findByText('5 of 5 attempts left');
    expect(screen.queryByRole('alert'), 'the old "locked" message is gone').toBeNull();
    await type('7315');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.status).toBe('COMPLETED');
  });

  it('the customer pays the doorstep UPI QR: the open window moves to the PIN step by itself', async () => {
    server = bagOf({ status: 'AWAITING_COD_SETTLEMENT', payment_mode: 'COD', cod_status: 'UNCOLLECTED', collect_paise: 54000 });
    const { user, type } = await open(/Collect Payment/i);
    await user.click(screen.getByRole('button', { name: /Show Doorstep UPI QR/i }));
    await screen.findByAltText(/Doorstep Cashfree UPI QR/i);

    server = { ...server, status: 'AWAITING_OTP', cod_status: 'UPI_CONFIRMED', collect_paise: 0, version: 3 };
    act(() => orderEvent());
    await screen.findByText(/Enter 4-Digit Customer PIN/i);
    await type('4821');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('the signal drops while the PIN is sent: it is kept on the phone and delivered once the signal is back, with the same key', async () => {
    const { type } = await open(/Enter Customer PIN/i);
    const keys: Array<string | undefined> = [];
    const real = vi.mocked(apiClient.post).getMockImplementation()!;
    vi.mocked(apiClient.post).mockImplementation(async (path, body, opts) => {
      keys.push(opts?.idempotencyKey);
      if (keys.length === 1) throw new TypeError('Failed to fetch');
      return real(path, body, opts);
    });
    await type('4821');
    await waitFor(() => expect(server.status).toBe('COMPLETED'));
    expect(keys, 'if the first try did reach the server, the second is a replay').toEqual([keys[0], keys[0]]);
    await waitFor(async () => expect(await listOfflineHandovers()).toEqual([]));
  });

  it('a handover saved offline with a wrong PIN: the corrected PIN is sent with the new version and delivered', async () => {
    server = bagOf({ status: 'ASSIGNED' });
    await upsertOfflineHandover({
      assignment_id: AID, display_code: 'NLG-261217-001', area_tag: 'Ramagiri', collect_paise: 0, expected_assignment_version: 2, cash_collected: false, otp: '0000',
      offline_recorded_at: '2026-12-17T12:10:00.000Z', idempotencyKey: 'eeee5555-5555-4555-8555-555555555555', status: 'PENDING', queued_at: '2026-12-17T12:10:00.000Z',
    });
    const user = userEvent.setup();
    render(<I18nProvider><DeliveryPortal view="active" /></I18nProvider>);
    await screen.findByText('PIN RETRY');
    for (const d of pin) await user.click(screen.getByRole('button', { name: d }));
    await user.click(screen.getByRole('button', { name: /Corrected PIN/i }));
    await waitFor(() => expect(server.status).toBe('COMPLETED'));
    await waitFor(async () => expect(await listOfflineHandovers()).toEqual([]));
  });
});
