// order_state_events append (BD-07a): the first event of a transaction takes
// pg_advisory_xact_lock(hashtextextended('bvr:event_seq', 0)) as the LAST lock (rank 9), so event_seq is drawn
// in commit order and an SSE reader can never see a later sequence number commit before an earlier one (AT-01b).
// metadata_json is allow-listed (CLAUDE.md §5: no PII in events): known keys, short values, no phone/e-mail.
import { sql } from '@bvr/db';
import type { TxCtx } from './transaction.js';

export const EVENT_METADATA_KEYS = [
  'event', 'version', 'expected_version', 'kitchen_mode', 'payment_mode', 'failure_fault_class', 'refund_reason', 'refund_eligibility',
  'exception_reasons', 'job_type', 'printer_role', 'attempt_id', 'assignment_id', 'refund_id', 'gateway_order_id', 'outcome', 'detail',
  'voice_verified', 'cash_returned', 'override',
] as const;
export type EventMetadataKey = (typeof EVENT_METADATA_KEYS)[number];
type MetaValue = string | number | boolean | null | readonly string[];
export type EventMetadata = Partial<Record<EventMetadataKey, MetaValue>>;

export interface EventInput {
  aggregate: string;
  aggregateId: string;
  orderId: string | null;
  fromStatus: string | null;
  toStatus: string;
  actorRole: string;
  actorId: string | null;
  reason?: string | null;
  metadata?: EventMetadata;
}

const MAX_STR = 64;
const ALLOWED = new Set<string>(EVENT_METADATA_KEYS);
const PII = /\d{10}|@/; // a 10-digit run (Indian mobile, with or without +91) or an e-mail

function checkString(k: string, v: string): void {
  if (v.length > MAX_STR) throw new Error(`event metadata ${k}: longer than ${MAX_STR}`);
  if (PII.test(v.replace(/[\s-]/g, ''))) throw new Error(`event metadata ${k}: looks like PII`);
}

export function assertEventMetadata(m: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(m)) {
    if (!ALLOWED.has(k)) throw new Error(`event metadata key ${k} is not allow-listed`);
    if (typeof v === 'string') checkString(k, v);
    else if (Array.isArray(v)) {
      if (v.length > 16) throw new Error(`event metadata ${k}: too many entries`);
      for (const s of v) {
        if (typeof s !== 'string') throw new Error(`event metadata ${k}: arrays hold strings only`);
        checkString(k, s);
      }
    } else if (!(v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))) {
      throw new Error(`event metadata ${k}: unsupported value`);
    }
  }
}

const EVENT_SEQ_LOCK = sql`pg_advisory_xact_lock(hashtextextended('bvr:event_seq', 0))`;

/** Returns event_seq as a string (BIGINT; never a JS number, BD-07a). */
export async function appendEvent(tx: TxCtx, e: EventInput): Promise<string> {
  const metadata = e.metadata ?? {};
  assertEventMetadata(metadata);
  if (!tx.locks.holds('event_seq')) {
    tx.locks.claim('event_seq');
    await sql`SELECT ${EVENT_SEQ_LOCK}`.execute(tx.trx);
  }
  const r = await sql<{ event_seq: string }>`
    INSERT INTO order_state_events (aggregate, aggregate_id, order_id, from_status, to_status, actor_role, actor_id, reason, metadata_json)
    VALUES (${e.aggregate}, ${e.aggregateId}::uuid, ${e.orderId}::uuid, ${e.fromStatus}, ${e.toStatus}, ${e.actorRole}, ${e.actorId}::uuid,
            ${e.reason ?? null}, ${JSON.stringify(metadata)}::jsonb)
    RETURNING event_seq::text AS event_seq`.execute(tx.trx);
  const eventSeq = r.rows[0]?.event_seq;
  if (eventSeq === undefined) throw new Error('order_state_events insert returned no row');
  tx.effects.events.push({ eventSeq, aggregate: e.aggregate, aggregateId: e.aggregateId, orderId: e.orderId, toStatus: e.toStatus, payload: metadata });
  return eventSeq;
}
