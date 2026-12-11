// Slice 1.11 — role-scoped SSE replay (C2 §6.1 L463–468 RT-01; API §6 L284–299; BD-07a; BD-50).
// One SQL statement = one snapshot: the rows, their "committed before every open transaction" flag
// (txid < pg_snapshot_xmin) and the safe head are read together, so the watermark can never pass a lower
// event_seq that is still uncommitted (AT-01). The SSE hub (subscribe-first buffering, sentSeqs dedupe,
// slow-consumer guard) is the api's job (Slice 2); this module only answers "what did this screen miss?".
//
// Edge (Rule 4, recorded in BD-50): C2's rule "watermark = max(event_seq WHERE txid < snap_xmin)" alone could
// pass an in-flight lower seq if an OLDER transaction committed a HIGHER seq after it. BD-07a makes that
// impossible (every event writer holds the bvr:event_seq advisory lock from seq allocation to commit), and
// AT-01b in the gateway suite proves it; this reader keeps C2's rule as the second line of defence.
import { sql, type Kysely, type RawBuilder } from 'kysely';
import { SSE_PAYLOAD_SCHEMAS, type SsePayload } from '@bvr/contracts';

/** More missed rows than this → FULL_RESYNC instead of a replay (C2:L466 `LIMIT 201`, `>200`). */
export const REPLAY_LIMIT = 200;
const BIGINT_MAX = 9223372036854775807n;
const SEQ_RE = /^\d{1,19}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Who is reconnecting (C2:L471, API:L290, BD-50):
 * counter / admin — every order-linked event; kot — order-aggregate events only (R2);
 * delivery — order / assignment / cod events of orders the rider holds a non-revoked assignment on, plus the
 * rider's own assignment events, so they learn of a reassignment and nothing after it (R1). Another rider's
 * assignment rows on the same order are never sent.
 */
export type ReplayScope = { channel: 'counter' | 'admin' | 'kot' } | { channel: 'delivery'; riderId: string };
export type OrderEventPayload = SsePayload<'ORDER_EVENT'>;
export type ReplayResult =
  | { kind: 'EVENTS'; events: OrderEventPayload[]; safeSeq: string }
  | { kind: 'FULL_RESYNC'; latestSeq: string };

/** A malformed Last-Event-ID, rider id or channel. The api answers 400 VALIDATION_ERROR. */
export class ReplayInputError extends Error {
  readonly code = 'VALIDATION_ERROR' as const;
  constructor(readonly field: 'last_event_id' | 'rider_id' | 'channel') {
    super(`invalid ${field}`);
    this.name = 'ReplayInputError';
  }
}

function checkSeq(v: string): string {
  if (!SEQ_RE.test(v) || BigInt(v) > BIGINT_MAX) throw new ReplayInputError('last_event_id');
  return v;
}
function scopeFilter(scope: ReplayScope): RawBuilder<unknown> {
  switch (scope.channel) {
    case 'counter':
    case 'admin':
      return sql``;
    case 'kot':
      return sql`AND e.aggregate = 'order'`;
    case 'delivery': {
      if (typeof scope.riderId !== 'string' || !UUID_RE.test(scope.riderId)) throw new ReplayInputError('rider_id');
      return sql`AND e.aggregate IN ('order', 'assignment', 'cod')
        AND EXISTS (SELECT 1 FROM delivery_assignments da
                     WHERE da.order_id = e.order_id AND da.rider_id = ${scope.riderId}::uuid
                       AND CASE WHEN e.aggregate = 'assignment' THEN e.aggregate_id = da.id -- own assignment rows only
                                ELSE da.status <> 'REVOKED' END)`;
    }
    default:
      throw new ReplayInputError('channel');
  }
}

/**
 * The replay statement (exported for the EXPLAIN test). Always returns at least one row: the safe head
 * with NULL event columns when nothing matched.
 */
export function buildReplayQuery(scope: ReplayScope, lastSeq: string): RawBuilder<ReplayRow> {
  const filter = scopeFilter(scope);
  return sql<ReplayRow>`
    WITH snap AS MATERIALIZED (SELECT pg_snapshot_xmin(pg_current_snapshot()) AS xmin),
    page AS (
      SELECT e.event_seq, e.txid, e.aggregate, e.order_id, e.from_status, e.to_status, e.metadata_json, e.created_at
        FROM order_state_events e
       WHERE e.event_seq > ${checkSeq(lastSeq)}::bigint AND e.order_id IS NOT NULL ${filter}
       ORDER BY e.event_seq
       LIMIT ${REPLAY_LIMIT + 1})
    SELECT h.head, r.*
      -- newest row committed before every open transaction: a backward index walk that stops at the first hit
      FROM (SELECT (SELECT x.event_seq FROM order_state_events x WHERE x.txid < (SELECT xmin FROM snap) ORDER BY x.event_seq DESC LIMIT 1)::text AS head) h
      LEFT JOIN LATERAL (
        SELECT p.event_seq::text AS event_seq, p.event_seq AS seq_num, (p.txid < snap.xmin) AS safe, p.aggregate, p.order_id::text AS order_id,
               p.from_status, p.to_status,
               CASE WHEN jsonb_typeof(p.metadata_json -> 'version') = 'number' THEN (p.metadata_json ->> 'version')::int END AS version,
               to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
               o.display_code, o.area_tag, o.kot_emergency_flagged, o.exception_reasons,
               (SELECT da.rider_id::text FROM delivery_assignments da
                 WHERE da.order_id = o.id AND da.status <> 'REVOKED' ORDER BY da.created_at DESC, da.id DESC LIMIT 1) AS assigned_rider_id
          FROM page p CROSS JOIN snap JOIN orders o ON o.id = p.order_id
      ) r ON true
     ORDER BY r.seq_num NULLS FIRST`;
}

interface ReplayRow {
  head: string | null;
  event_seq: string | null;
  safe: boolean | null;
  aggregate: string;
  order_id: string;
  from_status: string | null;
  to_status: string;
  version: number | null;
  updated_at: string;
  display_code: string;
  area_tag: string;
  kot_emergency_flagged: boolean;
  exception_reasons: string[];
  assigned_rider_id: string | null;
}

function payload(r: ReplayRow & { event_seq: string }): OrderEventPayload {
  const p: OrderEventPayload = {
    event_seq: r.event_seq, order_id: r.order_id, display_code: r.display_code, area_tag: r.area_tag, aggregate: r.aggregate,
    from_status: r.from_status, to_status: r.to_status, version: r.version ?? 0, updated_at: r.updated_at,
  };
  if (r.kot_emergency_flagged) p.kot_emergency_flagged = true;
  if (r.exception_reasons.length > 0) p.exception_reasons = r.exception_reasons;
  if (r.assigned_rider_id !== null) p.assigned_rider_id = r.assigned_rider_id;
  return SSE_PAYLOAD_SCHEMAS.ORDER_EVENT.parse(p); // strict: no field outside API §6 can leave (zero PII)
}

/**
 * What a reconnecting staff screen missed since `lastEventId` (its last safe `id:`), or FULL_RESYNC when that is
 * more than 200 events. `null` (first connect, R3) replays nothing and starts at the current safe head.
 * Every returned row is sent; `safeSeq` (the next `id:`) only advances to the highest row committed before every
 * open transaction, so an uncommitted lower seq is re-read on the next reconnect instead of lost (RT-01).
 */
export async function replayEvents<DB>(db: Kysely<DB>, scope: ReplayScope, lastEventId: string | null): Promise<ReplayResult> {
  const last = lastEventId === null ? null : checkSeq(lastEventId);
  const rows = (await buildReplayQuery(scope, last ?? String(BIGINT_MAX)).execute(db)).rows;
  const head = rows[0]?.head ?? '0';
  if (last === null) return { kind: 'EVENTS', events: [], safeSeq: head };
  const found = rows.filter((r): r is ReplayRow & { event_seq: string } => r.event_seq !== null);
  if (found.length > REPLAY_LIMIT) return { kind: 'FULL_RESYNC', latestSeq: head };
  let safe = BigInt(last);
  for (const r of found) if (r.safe === true && BigInt(r.event_seq) > safe) safe = BigInt(r.event_seq);
  return { kind: 'EVENTS', events: found.map(payload), safeSeq: safe.toString() };
}
