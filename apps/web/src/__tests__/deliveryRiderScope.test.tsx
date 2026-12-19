import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../api/client';
import * as sseModule from '../api/sse';
import * as staffSessionModule from '../api/staffSession';
import type { RiderBag } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import DeliveryPortal from '../portals/delivery';
import {
  getDeliveryDb,
  listOfflineHandovers,
  loadCachedBagsSnapshot,
  saveCachedBagsSnapshot,
  setActiveRider,
  upsertOfflineHandover,
  type OfflineHandoverRecord,
} from '../portals/delivery/db';

// Slice 3.6b audit fix (P2, BD-92): the Dexie bag cache holds customer names, phones and addresses (PII). It belongs to
// one rider: hidden from any other rider on the same phone, and cleared at logout. Queued offline handovers are cash
// evidence, so logout never deletes them; they stay with their rider and sync when that rider signs in again.

function makeBag(overrides: Partial<RiderBag> = {}): RiderBag {
  return {
    assignment_id: 'aaaa1111-1111-4111-8111-111111111111',
    order_id: 'ord-1',
    display_code: 'NLG-261214-101',
    area_tag: 'Ramagiri',
    status: 'AWAITING_COD_SETTLEMENT',
    version: 2,
    payment_mode: 'COD',
    cod_status: 'UNCOLLECTED',
    collect_paise: 54000,
    doorstep_attempt_id: null,
    otp_attempts_left: 5,
    assigned_at: '2026-12-14T12:00:00Z', started_at: null,
    customer: {
      name: 'Ramesh Customer',
      phone_e164: '+919848012345',
      address: { house_no: '4-2-118', colony_or_street: 'Ramagiri', landmark: 'Opp Park', area_tag: 'Ramagiri' },
    },
    ...overrides,
  };
}

function queued(assignmentId: string, extra: Partial<OfflineHandoverRecord> = {}): OfflineHandoverRecord {
  return {
    assignment_id: assignmentId,
    display_code: 'NLG-Q',
    area_tag: 'Ramagiri',
    collect_paise: 54000,
    expected_assignment_version: 2,
    cash_collected: true,
    otp: '1234',
    offline_recorded_at: '2026-12-14T12:10:00.000Z',
    idempotencyKey: crypto.randomUUID(),
    status: 'PENDING',
    queued_at: '2026-12-14T12:10:00.000Z',
    ...extra,
  };
}

function mockSession(riderId: string, logout = vi.fn().mockResolvedValue(undefined)) {
  vi.spyOn(staffSessionModule, 'useStaffSession').mockReturnValue({
    status: 'authenticated',
    user: {
      id: riderId,
      name: `Rider ${riderId}`,
      role: 'DELIVERY_BOY',
      is_on_duty: true,
      phone_e164: '+919848099999',
      pin_change_required: false,
    },
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
    logout,
  });
  vi.spyOn(sseModule, 'createSseClient').mockReturnValue({
    getSnapshot: () => ({ state: 'connected', lastEventAt: Date.now(), lastEventSeq: '1', reconnectAttempts: 0 }),
    onStateChange: () => () => {},
    subscribe: () => () => {},
    reconnect: vi.fn(),
    close: vi.fn(),
  } as unknown as sseModule.BvrSseClient);
  return logout;
}

const renderPortal = () =>
  render(
    <I18nProvider>
      <DeliveryPortal view="active" />
    </I18nProvider>,
  );

describe('delivery offline data belongs to one rider (BD-92, NFR privacy, RT-04)', () => {
  beforeEach(async () => {
    setActiveRider(null);
    const db = getDeliveryDb();
    await db.open();
    await Promise.all([db.cachedBags.clear(), db.cacheMeta.clear(), db.offlineHandovers.clear()]);
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setActiveRider(null);
  });

  it('a bag snapshot saved for one rider is never shown to another, and with no rider nothing is saved', async () => {
    setActiveRider('rider-1');
    await saveCachedBagsSnapshot('rider-1', [makeBag()], 54000);
    expect((await loadCachedBagsSnapshot()).assignments).toHaveLength(1);

    setActiveRider('rider-2');
    expect(await loadCachedBagsSnapshot()).toMatchObject({ assignments: [], cash_in_hand_paise: 0 });

    // A fetch that started for rider-1 and finishes after the switch must not write rider-1's bags.
    await saveCachedBagsSnapshot('rider-1', [makeBag()], 54000);
    expect(await getDeliveryDb().cachedBags.count()).toBe(0);

    setActiveRider(null);
    await saveCachedBagsSnapshot('rider-1', [makeBag()], 54000);
    expect(await getDeliveryDb().cachedBags.count()).toBe(0);
  });

  it('queued handovers carry their rider and are listed only to that rider; pre-upgrade untagged rows stay visible', async () => {
    await upsertOfflineHandover(queued('legacy-0')); // written before any rider is known (pre-upgrade row)
    setActiveRider('rider-1');
    await upsertOfflineHandover(queued('mine-1'));
    expect((await getDeliveryDb().offlineHandovers.get('mine-1'))?.rider_id).toBe('rider-1');

    setActiveRider('rider-2');
    expect((await listOfflineHandovers()).map((r) => r.assignment_id)).toEqual(['legacy-0']);
    setActiveRider('rider-1');
    expect((await listOfflineHandovers()).map((r) => r.assignment_id).sort()).toEqual(['legacy-0', 'mine-1']);
    setActiveRider(null);
    expect(await listOfflineHandovers()).toEqual([]);
  });

  it('Logout clears the PII bag cache before signing out, but keeps the queued cash evidence', async () => {
    const logout = mockSession('rider-1');
    vi.spyOn(apiClient, 'get').mockResolvedValue({ assignments: [makeBag()], cash_in_hand_paise: 54000 });
    renderPortal();
    await screen.findByText('NLG-261214-101');
    await waitFor(async () => expect(await getDeliveryDb().cachedBags.count()).toBe(1));
    await upsertOfflineHandover(queued('pending-cash', { status: 'NEEDS_PIN_FIX' }));

    await userEvent.setup().click(screen.getByRole('button', { name: 'Logout' }));

    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
    expect(await getDeliveryDb().cachedBags.count()).toBe(0);
    expect(await getDeliveryDb().cacheMeta.count()).toBe(0);
    expect(await getDeliveryDb().offlineHandovers.get('pending-cash')).toBeDefined();
  });

  it("another rider signing in offline on the same phone never sees the first rider's customers", async () => {
    setActiveRider('rider-1');
    await saveCachedBagsSnapshot('rider-1', [makeBag()], 54000);
    setActiveRider(null);

    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
    mockSession('rider-2');
    vi.spyOn(apiClient, 'get').mockRejectedValue(new TypeError('Failed to fetch'));
    renderPortal();

    await screen.findByText('Rider rider-2', { exact: false });
    await waitFor(() => expect(apiClient.get).toHaveBeenCalled());
    expect(screen.queryByText('Ramesh Customer', { exact: false })).toBeNull();
    expect(screen.queryByText('NLG-261214-101')).toBeNull();
  });
});
