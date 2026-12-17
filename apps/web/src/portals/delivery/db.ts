import Dexie, { type Table } from 'dexie';
import type { CompleteOfflineHandoverInput, RiderBag } from '../../api/types';

export type OfflineHandoverStatus = 'PENDING' | 'NEEDS_PIN_FIX' | 'REVOKED' | 'FAILED';

export interface OfflineHandoverRecord extends CompleteOfflineHandoverInput {
  assignment_id: string;
  display_code: string;
  area_tag: string;
  collect_paise: number;
  idempotencyKey: string;
  status: OfflineHandoverStatus;
  /** The rider who queued it (BD-92). Rows queued before 3.6b have none and stay visible to whoever is signed in. */
  rider_id?: string;
  cashRecordedOnServer?: boolean;
  /** The server is already at the PIN step: send the PIN as #46, because #47 is refused there (C1:L354, BD-135). */
  pinOnly?: boolean;
  lastError?: string;
  queued_at: string;
}

export interface DeliveryCacheMeta {
  key: 'snapshot';
  /** The rider the snapshot belongs to (BD-92); a snapshot without one is never shown. */
  rider_id?: string;
  cash_in_hand_paise: number;
  cached_at: string;
}

class BvrDeliveryDatabase extends Dexie {
  cachedBags!: Table<RiderBag, string>;
  cacheMeta!: Table<DeliveryCacheMeta, string>;
  offlineHandovers!: Table<OfflineHandoverRecord, string>;

  constructor() {
    super('bvr_delivery_pwa');
    this.version(1).stores({
      offlineHandovers: 'assignment_id, sync_status, queued_at',
    });
    this.version(2)
      .stores({
        cachedBags: 'assignment_id, assigned_at',
        cacheMeta: 'key',
        offlineHandovers: 'assignment_id, status, queued_at',
      })
      .upgrade(async (tx) => {
        const legacyRows = await tx.table('offlineHandovers').toArray();
        for (const raw of legacyRows as Array<Record<string, unknown>>) {
          const aid = typeof raw.assignment_id === 'string' ? raw.assignment_id : '';
          if (!aid) continue;
          const legacySync = raw.sync_status;
          const mappedStatus: OfflineHandoverStatus =
            legacySync === 'FAILED_REVOKED'
              ? 'REVOKED'
              : legacySync === 'FAILED_OTP_LOCKED'
                ? 'FAILED'
                : 'PENDING';
          await tx.table('offlineHandovers').put({
            assignment_id: aid,
            expected_assignment_version: Number(raw.expected_assignment_version) || 1,
            cash_collected: Boolean(raw.cash_collected),
            otp: typeof raw.otp === 'string' ? raw.otp : '0000',
            offline_recorded_at:
              typeof raw.offline_recorded_at === 'string'
                ? raw.offline_recorded_at
                : new Date().toISOString(),
            queued_at:
              typeof raw.queued_at === 'string' ? raw.queued_at : new Date().toISOString(),
            display_code:
              typeof raw.display_code === 'string' ? raw.display_code : aid.slice(0, 8),
            area_tag: typeof raw.area_tag === 'string' ? raw.area_tag : '',
            collect_paise: Number(raw.collect_paise) || 0,
            idempotencyKey:
              typeof raw.idempotencyKey === 'string'
                ? raw.idempotencyKey
                : crypto.randomUUID(),
            status: mappedStatus,
            lastError: typeof raw.last_error === 'string' ? raw.last_error : undefined,
          });
        }
      });
  }
}

let dbInstance: BvrDeliveryDatabase | null = null;

/** Lazily opened inside the Delivery Boy portal chunk only (never in Customer bundle). */
export function getDeliveryDb(): BvrDeliveryDatabase {
  if (!dbInstance) {
    dbInstance = new BvrDeliveryDatabase();
  }
  return dbInstance;
}

// BD-92 (Slice 3.6b audit fix): the bag cache holds customer names, phones and addresses, so it belongs to one rider.
// The portal sets the signed-in rider; with none, nothing is read or written. A phone can be shared between riders.
let activeRiderId: string | null = null;

export function setActiveRider(riderId: string | null): void {
  activeRiderId = riderId;
}

/** Logout: drop the PII bag cache. Queued handovers stay: they are cash evidence and sync when their rider returns. */
export async function clearRiderBagCache(): Promise<void> {
  activeRiderId = null;
  try {
    const db = getDeliveryDb();
    await db.transaction('rw', db.cachedBags, db.cacheMeta, async () => {
      await db.cachedBags.clear();
      await db.cacheMeta.clear();
    });
  } catch {
    // Ignore IndexedDB unavailability in restricted private WebViews.
  }
}

/** `riderId` is the rider the fetch was made for: a response that lands after a logout or a rider switch is dropped. */
export async function saveCachedBagsSnapshot(
  riderId: string,
  assignments: RiderBag[],
  cashInHandPaise: number,
): Promise<void> {
  if (activeRiderId === null || riderId !== activeRiderId) return;
  try {
    const db = getDeliveryDb();
    await db.transaction('rw', db.cachedBags, db.cacheMeta, async () => {
      await db.cachedBags.clear();
      if (assignments.length > 0) {
        await db.cachedBags.bulkPut(assignments);
      }
      await db.cacheMeta.put({
        key: 'snapshot',
        rider_id: riderId,
        cash_in_hand_paise: cashInHandPaise,
        cached_at: new Date().toISOString(),
      });
    });
  } catch {
    // Ignore IndexedDB unavailability in restricted private WebViews.
  }
}

export async function loadCachedBagsSnapshot(): Promise<{
  assignments: RiderBag[];
  cash_in_hand_paise: number;
  cached_at: string | null;
}> {
  const empty = { assignments: [], cash_in_hand_paise: 0, cached_at: null };
  const riderId = activeRiderId;
  if (riderId === null) return empty;
  try {
    const db = getDeliveryDb();
    const [assignments, meta] = await Promise.all([
      db.cachedBags.orderBy('assigned_at').toArray(),
      db.cacheMeta.get('snapshot'),
    ]);
    if (meta?.rider_id !== riderId) {
      // Another rider's (or an untagged pre-3.6b) snapshot: never shown, and purged now (BD-92).
      if (meta || assignments.length > 0) {
        await db.transaction('rw', db.cachedBags, db.cacheMeta, async () => {
          await db.cachedBags.clear();
          await db.cacheMeta.clear();
        });
      }
      return empty;
    }
    return {
      assignments,
      cash_in_hand_paise: meta?.cash_in_hand_paise ?? 0,
      cached_at: meta?.cached_at ?? null,
    };
  } catch {
    return empty;
  }
}

export async function upsertOfflineHandover(record: OfflineHandoverRecord): Promise<void> {
  const db = getDeliveryDb();
  const riderId = record.rider_id ?? activeRiderId ?? undefined;
  await db.offlineHandovers.put(riderId ? { ...record, rider_id: riderId } : record);
}

export async function listOfflineHandovers(): Promise<OfflineHandoverRecord[]> {
  try {
    const db = getDeliveryDb();
    const riderId = activeRiderId;
    if (riderId === null) return [];
    const rows = await db.offlineHandovers.orderBy('queued_at').toArray();
    return rows.filter((r) => r.rider_id === undefined || r.rider_id === riderId);
  } catch {
    return [];
  }
}

export async function deleteOfflineHandover(assignmentId: string): Promise<void> {
  try {
    const db = getDeliveryDb();
    await db.offlineHandovers.delete(assignmentId);
  } catch {
    // Ignore IndexedDB delete errors.
  }
}
