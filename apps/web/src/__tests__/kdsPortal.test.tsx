import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../api/client';
import * as sseModule from '../api/sse';
import * as staffSessionModule from '../api/staffSession';
import type { KitchenOrder } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import KitchenKdsPortal from '../portals/kds';
import { KdsTicketCard } from '../portals/kds/KdsTicketCard';

function makeKitchenOrder(overrides: Partial<KitchenOrder> = {}): KitchenOrder {
  return {
    id: 'kds-1',
    display_code: 'NLG-261212-201',
    area_tag: 'Ramagiri',
    status: 'KOT_PREPARING',
    version: 4,
    kitchen_mode_snapshot: 'KDS',
    kot_emergency_flagged: false,
    created_at: '2026-12-12T12:00:00Z',
    updated_at: '2026-12-12T12:02:00Z',
    kot_printed_at: null,
    kds_cancel_acked_at: null,
    special_instructions: null,
    note_withheld: true,
    items: [
      {
        name: 'Mutton Dum Biryani',
        name_te: 'మటన్ దమ్ బిర్యానీ',
        variant_label: 'Family Pack',
        variant_label_te: 'ఫ్యామిలీ ప్యాక్',
        diet_type: 'NON_VEG',
        qty: 2,
      },
    ],
    ...overrides,
  };
}

function mockKdsStaffAndSse(handlers: Record<string, () => void> = {}) {
  vi.spyOn(staffSessionModule, 'useStaffSession').mockReturnValue({
    status: 'authenticated',
    user: {
      id: 'kds-1',
      name: 'KDS Tablet',
      role: 'KOT',
      is_on_duty: true,
      phone_e164: '+910000000000',
      pin_change_required: false,
    },
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
    logout: vi.fn().mockResolvedValue(undefined),
  });

  vi.spyOn(sseModule, 'createSseClient').mockReturnValue({
    getSnapshot: () => ({
      state: 'connected',
      lastEventAt: Date.now(),
      lastEventSeq: '1',
      reconnectAttempts: 0,
    }),
    onStateChange: (cb: (s: sseModule.SseStateSnapshot) => void) => {
      cb({ state: 'connected', lastEventAt: Date.now(), lastEventSeq: '1', reconnectAttempts: 0 });
      return () => {};
    },
    subscribe: (type: string, cb: () => void) => {
      handlers[type] = cb;
      return () => {};
    },
    reconnect: vi.fn(),
    close: vi.fn(),
  } as unknown as sseModule.BvrSseClient);
}

describe('Sector 7 — Kitchen KDS Zero-PII, 5s Undo Buffer & Telugu Cancel Siren', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('enforces zero-PII & zero-price rendering, 5s UNDO / CONFIRM NOW buffer on MARK_PACKED (#28), bilingual #29 cancel ack (>=72px), and zero-price Kitchen OOS toggles (#37-#39)', async () => {
    vi.useFakeTimers();
    mockKdsStaffAndSse();

    const activePrep = makeKitchenOrder({ id: 'kds-prep', version: 4 });
    const unackedCancel = makeKitchenOrder({
      id: 'kds-cancel-9',
      display_code: 'NLG-261212-209',
      status: 'CANCELLED_BY_COUNTER',
      version: 6,
      kds_cancel_acked_at: null,
      note_withheld: false,
      special_instructions: 'No onions',
    });

    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (String(path).startsWith('/orders')) {
        return Promise.resolve({
          data: [activePrep, unackedCancel],
          pagination: { has_more: false, next_cursor: null },
        });
      }
      if (path === '/menu') {
        return Promise.resolve({
          menu_version: 14,
          eta_base_min: 30,
          categories: [
            {
              id: 'cat-1',
              name: 'Biryanis',
              name_te: 'బిర్యానీలు',
              items: [
                {
                  id: 'item-1',
                  name: 'Chicken Dum Biryani',
                  name_te: null,
                  description: null,
                  description_te: null,
                  diet_type: 'NON_VEG',
                  prep_time_min: 20,
                  image_url: null,
                  packaging_fee_paise: 0,
                  variants: [
                    { id: 'v-1', label: 'Half', label_te: null, price_paise: 18000, is_default: false },
                    { id: 'v-2', label: 'Full', label_te: null, price_paise: 29000, is_default: true },
                  ],
                },
              ],
            },
          ],
        });
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({ ok: true });
    const patchSpy = vi.spyOn(apiClient, 'patch').mockResolvedValue({
      id: 'any',
      is_available: false,
      menu_version: 15,
    });

    const { container } = render(
      <I18nProvider>
        <KitchenKdsPortal />
      </I18nProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Zero-PII & zero-price guard across rendered KDS DOM
    const bodyText = container.textContent ?? '';
    expect(bodyText).not.toMatch(/₹/);
    expect(bodyText).not.toMatch(/\+91\d{6,}/);
    expect(
      screen.getByText(/Cooking note withheld \(Zero-PII kitchen privacy guard\)/i),
    ).toBeInTheDocument();

    // Bilingual English + Telugu Cancel Overlay + >= 72px CTA + #29 idempotent ack-cancel
    expect(screen.getByText(/ORDER CANCELLED — STOP COOKING!/i)).toBeInTheDocument();
    expect(screen.getByText(/ఆర్డర్ రద్దు చేయబడింది — వంట ఆపండి!/i)).toBeInTheDocument();

    const ackBtn = screen.getByRole('button', {
      name: /ACKNOWLEDGE & STOP COOKING \/ వంట ఆపండి · సరే/i,
    });
    expect(ackBtn.className).toContain('min-h-[72px]');

    await act(async () => {
      fireEvent.click(ackBtn);
    });
    expect(postSpy).toHaveBeenCalledWith(
      '/orders/kds-cancel-9/ack-cancel',
      {},
      expect.objectContaining({ idempotent: true, staffAuth: true }),
    );

    // 5s safety buffer: tap MARK PACKED (5s) -> zero API calls yet -> UNDO aborts cleanly
    postSpy.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /MARK PACKED \(5s\)/i }));
    expect(screen.getAllByText(/PACKING IN 5s\.\.\./i).length).toBeGreaterThanOrEqual(1);
    expect(postSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('button', { name: 'UNDO' })[0]!);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(postSpy).not.toHaveBeenCalled();

    // Re-arm and wait 5s timeout -> fires #28 MARK_PACKED once with expected_version + idempotent: true
    fireEvent.click(screen.getByRole('button', { name: /MARK PACKED \(5s\)/i }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5100);
    });
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).toHaveBeenCalledWith(
      '/orders/kds-prep/transition',
      { event: 'MARK_PACKED', expected_version: 4 },
      expect.objectContaining({ idempotent: true, staffAuth: true }),
    );

    // Re-arm and tap CONFIRM NOW -> fires immediately without waiting 5s
    postSpy.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /MARK PACKED \(5s\)/i }));
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'CONFIRM NOW' })[0]!);
    });
    expect(postSpy).toHaveBeenCalledTimes(1);

    // Open Kitchen Quick OOS drawer -> zero ₹ prices rendered, toggles #37/#38/#39
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Quick OOS Menu' }));
      await Promise.resolve();
    });
    const drawer = screen.getByRole('dialog');
    expect(drawer.textContent).not.toMatch(/₹/);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'CATEGORY ON' }));
      fireEvent.click(screen.getByRole('button', { name: 'IN STOCK' }));
      fireEvent.click(screen.getByRole('button', { name: /Half · ON/i }));
    });
    expect(patchSpy).toHaveBeenCalledWith('/menu/categories/cat-1/availability', { is_available: false }, { staffAuth: true });
    expect(patchSpy).toHaveBeenCalledWith('/menu/items/item-1/availability', { is_available: false }, { staffAuth: true });
    expect(patchSpy).toHaveBeenCalledWith('/menu/variants/v-1/availability', { is_available: false }, { staffAuth: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(patchSpy).toHaveBeenCalledTimes(3);
  });

  // RT-13b (C2:L632, L831, L847): the Counter cancels while the 5 s MARK_PACKED bar runs. The SSE ORDER_EVENT refetch
  // shows CANCELLED_BY_COUNTER, the bar is gone at once, and MARK_PACKED is never sent.
  it('RT-13b: a Counter cancel arriving over SSE aborts the 5 s packing bar; MARK_PACKED is never sent', async () => {
    vi.useFakeTimers();
    const handlers: Record<string, () => void> = {};
    mockKdsStaffAndSse(handlers);
    let current = [makeKitchenOrder({ id: 'kds-prep', version: 4 })];
    vi.spyOn(apiClient, 'get').mockImplementation((path) => {
      if (String(path).startsWith('/orders')) return Promise.resolve({ data: current, pagination: { has_more: false, next_cursor: null } });
      if (path === '/menu') return Promise.resolve({ menu_version: 1, eta_base_min: 30, categories: [] });
      throw new Error(`Unexpected GET ${path}`);
    });
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({ ok: true });
    render(
      <I18nProvider>
        <KitchenKdsPortal />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: /MARK PACKED \(5s\)/i }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getAllByText(/PACKING IN \ds\.\.\./i).length).toBeGreaterThanOrEqual(1);

    current = [makeKitchenOrder({ id: 'kds-prep', status: 'CANCELLED_BY_COUNTER', version: 6, kds_cancel_acked_at: null })];
    await act(async () => {
      handlers['ORDER_EVENT']!();
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.queryAllByText(/PACKING IN \ds\.\.\./i)).toHaveLength(0);
    expect(screen.getByText(/ORDER CANCELLED — STOP COOKING!/i)).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(postSpy.mock.calls.filter(([p]) => String(p).endsWith('/transition'))).toEqual([]);
  });
});

// BD-143 (owner 2026-12-19): a note for one dish shows under that dish on the kitchen screen
describe('dish notes on the kitchen screen', () => {
  it('shows a dish note under its dish, in big letters', () => {
    const order = makeKitchenOrder({ note_withheld: false, items: [{ ...makeKitchenOrder().items[0]!, note: 'extra masala' }, { ...makeKitchenOrder().items[0]!, name: 'Butter Naan', name_te: null, note: null }] });
    const noop = vi.fn();
    render(<I18nProvider><KdsTicketCard order={order} nowMs={Date.parse('2026-12-12T12:05:00Z')} busy={false} packCountdownSec={null}
      onAccept={noop} onStartCooking={noop} onRequestReject={noop} onStartPackCountdown={noop} onUndoPack={noop} onConfirmPackNow={noop} onFlagEmergency={noop} /></I18nProvider>);
    const note = screen.getByText('extra masala');
    expect(note.closest('li')!.textContent).toContain('Mutton Dum Biryani');
    expect(screen.getAllByText(/extra masala/)).toHaveLength(1);
  });
});
