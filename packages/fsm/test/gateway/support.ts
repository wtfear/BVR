// pg16 support for gateway suites: a throwaway DB migrated to head, a Kysely as app_runtime (the role the
// api runs as), fake post-commit ports, fixtures and a deferred for holding transactions open.
import { migrate, createKysely, sql, type DB, type Kysely } from '@bvr/db';
import { uuidv7 } from 'uuidv7';
import { createTestDb, type TestDb } from '../../../db/test/support/pg16.js';
import type { GatewayPorts } from '../../src/gateway/index.js';
import type { SlipRenderer } from '../../src/effects/index.js';

export interface GatewayEnv { tdb: TestDb; db: Kysely<DB>; close(): Promise<void> }

export async function gatewayEnv(): Promise<GatewayEnv> {
  const tdb = await createTestDb();
  await migrate({ connectionString: tdb.url('app_migrator') });
  const db = createKysely<DB>('api', tdb.url('app_runtime'));
  return { tdb, db, close: async () => { await db.destroy(); await tdb.drop(); } };
}

/** A plain-text stand-in for the api's ESC/POS layouts. */
export const fakeSlips: SlipRenderer = {
  bill: (v) => `BILL ${v.displayCode} ${v.customerName} ${v.customerPhone}`,
  kot: (t, v) => (t === 'KOT_CANCEL_SLIP' ? `*** CANCEL ${v.displayCode} ***` : `KOT ${v.displayCode}\nArea : ${v.areaTag}\n1 x CHICKEN BIRYANI`),
};

export interface FakePorts extends GatewayPorts { log: string[] }
export function fakePorts(opts: { failJobs?: boolean } = {}): FakePorts {
  const log: string[] = [];
  return {
    log,
    cache: { del: (k) => { log.push(`cache:${k}`); } },
    rt: {
      emitEvents: (ev) => { log.push(`events:${ev.map((e) => `${e.aggregate}:${e.toStatus}`).join(',')}`); },
      pushPrintJob: (id) => { log.push(`print:${id}`); },
    },
    jobs: {
      send: async (q) => {
        log.push(`job:${q}`);
        if (opts.failJobs) throw new Error('boss down');
      },
    },
  };
}

export function deferred<T = void>(): { promise: Promise<T>; resolve(v: T): void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** Resolves 'pending' if p has not settled within ms (proves a transaction is blocked on a lock). */
export async function stillPending(p: Promise<unknown>, ms = 400): Promise<'pending' | 'settled'> {
  return Promise.race([p.then(() => 'settled' as const, () => 'settled' as const), new Promise<'pending'>((r) => setTimeout(() => r('pending'), ms))]);
}

export async function insertSession(db: Kysely<DB>, o: { status?: string; expiresIn?: string } = {}): Promise<string> {
  const id = uuidv7();
  await sql`INSERT INTO checkout_sessions (id, status, menu_version, expires_at)
            VALUES (${id}, ${o.status ?? 'PAYMENT_METHOD'}, 1, now() + ${o.expiresIn ?? '30 minutes'}::interval)`.execute(db);
  return id;
}

export async function sessionRow(db: Kysely<DB>, id: string) {
  const r = await sql<{ status: string; version: number; secs_left: number }>`
    SELECT status, version, EXTRACT(EPOCH FROM expires_at - now())::int AS secs_left FROM checkout_sessions WHERE id = ${id}`.execute(db);
  return r.rows[0];
}

export async function idemRow(db: Kysely<DB>, key: string) {
  const r = await sql<{ status: string; response_code: number | null; response_json: unknown; lease_active: boolean | null; ttl_hours: number }>`
    SELECT status, response_code, response_json, locked_until > now() AS lease_active,
           round(EXTRACT(EPOCH FROM expires_at - created_at) / 3600)::int AS ttl_hours
      FROM idempotency_keys WHERE key = ${key}`.execute(db);
  return r.rows[0];
}

/** The BD-26(b) expiry sweep (Slice 2 owns the real one); `skew` simulates time having passed. */
export async function sweepSession(db: Kysely<DB>, id: string, skew = '0 seconds'): Promise<number> {
  const r = await sql`UPDATE checkout_sessions cs SET status = 'ABANDONED', version = version + 1, updated_at = now()
     WHERE cs.id = ${id} AND cs.status NOT IN ('LOCKED','ABANDONED') AND cs.expires_at < now() + ${skew}::interval
       AND NOT EXISTS (SELECT 1 FROM payment_attempts pa WHERE pa.checkout_session_id = cs.id AND pa.status IN ('INITIATED','PENDING'))`.execute(db);
  return Number(r.numAffectedRows ?? 0);
}

export async function insertInitiatedAttempt(trx: Kysely<DB>, sessionId: string): Promise<string> {
  const id = uuidv7();
  const n = id.slice(-6); // unique per attempt (gateway_order_id is UNIQUE)
  await sql`INSERT INTO payment_attempts (id, purpose, checkout_session_id, gateway_order_id, amount_paise, status, expires_at)
            VALUES (${id}, 'CHECKOUT_PREPAID', ${sessionId}, ${`CS-${sessionId.slice(-8)}-ATT${n}`}, 32000, 'INITIATED', now() + interval '22 minutes')`.execute(trx);
  return id;
}

export { uuidv7 };
