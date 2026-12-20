// The Admin bar must not say "not connected" for a printer the server already knows is ready. Before this fix every
// Admin page load showed both printers as not connected until the agent's next report (every 15 s, C2 §6.3), while
// System check (#77) said "Ready" (owner's Admin check, 2026-12-20). Seed from #77 once; a live report always wins.
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../api/client';
import * as sseModule from '../api/sse';
import { AdminProvider, useAdmin } from '../portals/admin/AdminContext';

const STAFF = { id: 'adm-1', name: 'Owner', role: 'ADMIN' as const, is_on_duty: true, phone_e164: '+919848000001', pin_change_required: false };
const health = (bill: string, kot: string) => ({ db_ok: true, boss_ok: true, st13_printers_health: { COUNTER_BILL: bill, KITCHEN_KOT: kot }, st13_last_seen_at: null, kitchen_mode: 'PRINTER_KOT', wa_billing_blocked: false });

function sse() {
  const handlers = new Map<string, (p: unknown) => void>();
  vi.spyOn(sseModule, 'createSseClient').mockReturnValue({
    getSnapshot: () => ({ state: 'connected', lastEventAt: 0, lastEventSeq: '1', reconnectAttempts: 0 }),
    onStateChange: () => () => {},
    subscribe: (t: string, cb: (p: unknown) => void) => { handlers.set(t, cb); return () => {}; },
    reconnect: vi.fn(), close: vi.fn(),
  } as unknown as sseModule.BvrSseClient);
  return handlers;
}
function Bar() {
  const { printersHealth: p } = useAdmin();
  return <p data-testid="bar">{`${p.COUNTER_BILL} ${p.KITCHEN_KOT}`}</p>;
}
afterEach(() => vi.restoreAllMocks());

describe('Admin printer bar', () => {
  it('shows what the server already knows on load, not "not connected" for 15 seconds', async () => {
    sse();
    const get = vi.spyOn(apiClient, 'get').mockImplementation((path) => Promise.resolve(path === '/admin/health' ? health('OFFLINE', 'ONLINE') : { state: 'CLOSED' }) as never);
    render(<AdminProvider staff={STAFF} logout={vi.fn()}><Bar /></AdminProvider>);
    expect(await screen.findByText('OFFLINE ONLINE')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/admin/health', { staffAuth: true });
  });

  it('a live report that arrives first is never overwritten by the slower health answer', async () => {
    const handlers = sse();
    let answer!: (v: unknown) => void;
    vi.spyOn(apiClient, 'get').mockImplementation((path) => (path === '/admin/health' ? new Promise((r) => { answer = r; }) : Promise.resolve({ state: 'CLOSED' })) as never);
    render(<AdminProvider staff={STAFF} logout={vi.fn()}><Bar /></AdminProvider>);
    act(() => handlers.get('PRINTER_HEALTH')!({ device_name: 'Counter PC', printers: { COUNTER_BILL: 'ONLINE', KITCHEN_KOT: 'PAPER_OUT' }, audio_muted: false, last_seen_at: '2026-12-20T06:00:00Z' }));
    await act(async () => { answer(health('OFFLINE', 'OFFLINE')); });
    expect(screen.getByTestId('bar')).toHaveTextContent('ONLINE PAPER_OUT');
  });

  it('a failed health answer leaves the bar as it was', async () => {
    sse();
    vi.spyOn(apiClient, 'get').mockImplementation((path) => (path === '/admin/health' ? Promise.reject(new Error('down')) : Promise.resolve({ state: 'CLOSED' })) as never);
    render(<AdminProvider staff={STAFF} logout={vi.fn()}><Bar /></AdminProvider>);
    await act(async () => {});
    expect(screen.getByTestId('bar')).toHaveTextContent('OFFLINE OFFLINE');
  });
});
