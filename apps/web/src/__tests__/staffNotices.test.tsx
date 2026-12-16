// Pop-ups and the bell for Admin and Counter (owner 2026-12-16, BD-132).
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../api/client';
import * as sse from '../api/sse';
import * as staffSession from '../api/staffSession';
import { forgetNoticesInMemory } from '../components/ui/notify';
import { I18nProvider } from '../i18n/I18nProvider';
import AdminPortal from '../portals/admin';
import CounterPortal from '../portals/counter';

const OID = '33333333-3333-4333-8333-333333333333';
let emit: (type: string, payload: unknown) => void;
beforeEach(() => {
  window.localStorage.clear();
  forgetNoticesInMemory();
  const on = new Map<string, Set<(p: unknown, m: unknown) => void>>();
  emit = (type, p) => act(() => on.get(type)?.forEach((f) => f(p, {})));
  vi.spyOn(sse, 'createSseClient').mockReturnValue({
    getSnapshot: () => ({ state: 'connected' }), onStateChange: () => () => {}, reconnect() {}, close() {},
    subscribe: (t: string, f: (p: unknown, m: unknown) => void) => {
      on.set(t, (on.get(t) ?? new Set()).add(f));
      return () => on.get(t)?.delete(f);
    },
  } as unknown as ReturnType<typeof sse.createSseClient>);
  vi.spyOn(apiClient, 'get').mockRejectedValue(new TypeError('Failed to fetch'));
});
afterEach(() => vi.restoreAllMocks());

const signIn = (role: 'ADMIN' | 'COUNTER') =>
  vi.spyOn(staffSession, 'useStaffSession').mockReturnValue({
    status: 'ready', user: { id: 's1', name: 'Asha', phone_e164: '+919000000001', role }, error: null, refresh: vi.fn(), logout: vi.fn(),
  } as unknown as ReturnType<typeof staffSession.useStaffSession>);
const order = (to_status: string, code = 'NLG-7') => ({
  event_seq: '9', order_id: OID, display_code: code, area_tag: 'Ramagiri', aggregate: 'order', from_status: null, to_status, version: 1, updated_at: '2026-12-16T10:00:00Z',
});
const popups = () => screen.getByRole('region', { name: 'Messages' });
const CODES = /[A-Z]{2,}_[A-Z]|paise|131042|\b\d+p\b/;

describe.each([
  ['Admin', 'ADMIN', () => <AdminPortal view="health" />],
  ['Counter', 'COUNTER', () => <CounterPortal view="history" />],
] as const)('%s', (_name, role, page) => {
  it('pops up new orders and problems in plain words, once each, and keeps them in the bell after a reload', async () => {
    signIn(role);
    const first = render(<I18nProvider>{page()}</I18nProvider>);
    emit('ORDER_EVENT', order('ORDER_PLACED'));
    emit('ORDER_EVENT', order('ORDER_PLACED')); // a replay after a reconnect
    emit('ORDER_EVENT', order('KOT_PREPARING')); // ordinary progress is not news
    emit('PAYMENT_ALERT', { reason: 'AMOUNT_MISMATCH', gateway_order_id: 'cf_1', expected_paise: 30000, received_paise: 100, detected_at: '2026-12-16T10:00:00Z' });
    emit('STAFF_ALERT', { kind: 'REFUND_FAILED', order_id: OID, display_code: 'NLG-7', refund_id: OID, since: '2026-12-16T10:00:00Z' });
    expect(within(popups()).getAllByText(/New order NLG-7/)).toHaveLength(1);
    expect(popups().textContent).toMatch(/₹300.*₹1\b/);
    expect(popups().textContent).not.toMatch(CODES);

    first.unmount();
    forgetNoticesInMemory();
    render(<I18nProvider>{page()}</I18nProvider>);
    expect(popups().textContent).toBe(''); // a reload does not shout again
    fireEvent.click(screen.getByRole('button', { name: 'Notifications, 3 new' }));
    const inbox = await screen.findByRole('dialog', { name: 'Notifications' });
    expect(within(inbox).getAllByRole('listitem')).toHaveLength(3);
    expect(inbox.textContent).not.toMatch(CODES);
    fireEvent.click(within(inbox).getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy(); // read now
  });

  it('a problem stays on screen until somebody closes it; news goes away by itself', async () => {
    vi.useFakeTimers();
    signIn(role);
    render(<I18nProvider>{page()}</I18nProvider>);
    emit('ORDER_EVENT', order('ORDER_PLACED'));
    emit('STAFF_ALERT', { kind: 'REFUND_FAILED', order_id: OID, display_code: 'NLG-7', refund_id: OID, since: '2026-12-16T10:00:00Z' });
    for (let i = 0; i < 4; i++) emit('ORDER_EVENT', { ...order('ORDER_PLACED', `NLG-2${i}`), order_id: `${OID.slice(0, -1)}${i}` });
    expect(popups().textContent).toMatch(/refund/i); // a burst of news never pushes a problem off the screen
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(popups().textContent).toMatch(/refund/i);
    expect(popups().textContent).not.toMatch(/New order/);
    fireEvent.click(within(popups()).getByRole('button', { name: 'Close message' }));
    expect(popups().textContent).toBe('');
    vi.useRealTimers();
  });
});
