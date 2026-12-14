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
  cashRecordedOnServer?: boolean;
  lastError?: string;
  queued_at: string;
}

export interface DeliveryCacheMeta {
  key: 'snapshot';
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

export async function saveCachedBagsSnapshot(
  assignments: RiderBag[],
  cashInHandPaise: number,
): Promise<void> {
  try {
    const db = getDeliveryDb();
    await db.transaction('rw', db.cachedBags, db.cacheMeta, async () => {
      await db.cachedBags.clear();
      if (assignments.length > 0) {
        await db.cachedBags.bulkPut(assignments);
      }
      await db.cacheMeta.put({
        key: 'snapshot',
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
  try {
    const db = getDeliveryDb();
    const [assignments, meta] = await Promise.all([
      db.cachedBags.orderBy('assigned_at').toArray(),
      db.cacheMeta.get('snapshot'),
    ]);
    return {
      assignments,
      cash_in_hand_paise: meta?.cash_in_hand_paise ?? 0,
      cached_at: meta?.cached_at ?? null,
    };
  } catch {
    return { assignments: [], cash_in_hand_paise: 0, cached_at: null };
  }
}

export async function upsertOfflineHandover(record: OfflineHandoverRecord): Promise<void> {
  const db = getDeliveryDb();
  await db.offlineHandovers.put(record);
}

export async function listOfflineHandovers(): Promise<OfflineHandoverRecord[]> {
  try {
    const db = getDeliveryDb();
    return await db.offlineHandovers.orderBy('queued_at').toArray();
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
