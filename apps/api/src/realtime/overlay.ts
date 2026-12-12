// OVERLAY_SYNC: the counts behind ST-13's always-on-top alert pill and alarm (C2 §6.3 L485; C1:L456; E1, E22b; BD-81).
// Counted from the database after any order event, KOT alert, agent connect and every timer tick; sent only when
// something changed, so a lost frame is corrected by the next one.
import { sql, type DB, type Kysely } from '@bvr/db';
import type { ServerToAgentFrame } from '@bvr/contracts';
import { errorKind } from '../plugins/errorHandler.js';

export type OverlayFrame = Extract<ServerToAgentFrame, { type: 'OVERLAY_SYNC' }>;
export interface Overlay {
  /** Recount soon; calls that arrive during a count share the next one. */
  sync(): void;
  /** The agent just connected: send the current picture even if nothing changed. */
  connected(): void;
  idle(): Promise<void>;
}
const WARN_MIN = 3, RED_MIN = 5; // E1 (C1:L1000): amber after 3 min, red after 5
/** While RED, the alarm sounds again after this long (C1:L288 "2m repeat Counter chime"). */
const REPEAT_CHIME_MS = 120_000;

interface Counts { pending: number; oldest_min: number; kds_reject: number; review: number; emergency: number; kot: number }

async function read(db: Kysely<DB>): Promise<Counts> {
  // A KOT alert stays until the kitchen has a slip (the job or a later copy printed) or no longer needs one.
  return (await sql<Counts>`
    SELECT count(*) FILTER (WHERE status IN ('ORDER_PLACED','KOT_REJECT_REQUESTED'))::int AS pending,
           COALESCE(max(extract(epoch FROM now() - created_at) / 60) FILTER (WHERE status = 'ORDER_PLACED'), 0)::float8 AS oldest_min,
           count(*) FILTER (WHERE status = 'KOT_REJECT_REQUESTED')::int AS kds_reject,
           count(*) FILTER (WHERE status = 'EXCEPTION_REVIEW')::int AS review,
           count(*) FILTER (WHERE kot_emergency_flagged AND status IN ('KOT_ACCEPTED','KOT_PREPARING'))::int AS emergency,
           (SELECT count(*)::int FROM print_jobs j JOIN orders o ON o.id = j.order_id
             WHERE j.alerted_at IS NOT NULL AND j.status <> 'PRINTED' AND j.created_at > now() - interval '12 hours'
               AND CASE j.job_type WHEN 'KOT_SLIP' THEN o.status IN ('KOT_SENT','KOT_REJECT_REQUESTED','KOT_ACCEPTED','KOT_PREPARING')
                                   WHEN 'KOT_CANCEL_SLIP' THEN j.created_at > now() - interval '30 minutes' ELSE false END
               AND NOT EXISTS (SELECT 1 FROM print_jobs c WHERE c.order_id = j.order_id AND c.status = 'PRINTED' AND c.created_at > j.created_at
                                  AND c.job_type = CASE j.job_type WHEN 'KOT_SLIP' THEN 'KOT_REPRINT' ELSE 'KOT_CANCEL_SLIP' END)) AS kot
      FROM orders WHERE status IN ('ORDER_PLACED','EXCEPTION_REVIEW','KOT_SENT','KOT_REJECT_REQUESTED','KOT_ACCEPTED','KOT_PREPARING','KOT_PACKED')`.execute(db)).rows[0]!;
}

export function createOverlay(d: { db: Kysely<DB>; send: (f: OverlayFrame) => boolean; online: () => boolean; now: () => number; log: { warn(o: unknown, m?: string): void } }): Overlay {
  let last: OverlayFrame | null = null;
  let chimedAt = 0;
  let dirty = false;
  let running: Promise<void> | null = null;

  async function once(): Promise<void> {
    const c = await read(d.db);
    const severity = c.kot > 0 || c.review > 0 || c.emergency > 0 || c.kds_reject > 0 || c.oldest_min >= RED_MIN ? 'RED' : c.oldest_min >= WARN_MIN ? 'AMBER' : 'NORMAL';
    const f: OverlayFrame = { type: 'OVERLAY_SYNC', pendingCounterCount: c.pending, exceptionReviewCount: c.review, kotEmergencyCount: c.emergency, kotPrintAlertCount: c.kot, severity, chime: false };
    const rose = (k: 'pendingCounterCount' | 'exceptionReviewCount' | 'kotEmergencyCount' | 'kotPrintAlertCount') => f[k] > (last?.[k] ?? 0);
    const worse = severity !== 'NORMAL' && severity !== last?.severity && !(severity === 'AMBER' && last?.severity === 'RED');
    const chime = rose('pendingCounterCount') || rose('exceptionReviewCount') || rose('kotEmergencyCount') || rose('kotPrintAlertCount') || worse
      || (severity === 'RED' && d.now() - chimedAt >= REPEAT_CHIME_MS);
    const same = last !== null && JSON.stringify({ ...last, chime: false }) === JSON.stringify(f);
    if (same && !chime) return;
    if (!d.send({ ...f, chime })) return; // nobody connected: the next connect starts afresh
    last = f;
    if (chime) chimedAt = d.now();
  }
  const sync = () => {
    dirty = true;
    running ??= (async () => {
      while (dirty) {
        dirty = false;
        if (!d.online()) continue;
        try { await once(); } catch (e) { d.log.warn({ error: errorKind(e) }, 'overlay count failed'); }
      }
    })().finally(() => { running = null; if (dirty) sync(); });
  };
  return {
    sync,
    connected() { last = null; sync(); },
    async idle() { while (running) await running; },
  };
}
