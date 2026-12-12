// sla-timers (C2 §7.1 L499; C1 E1, E3, E19, E22b, RT-16; BD-04, BD-26, BD-52(b), BD-81): every 15 s, look for rows
// whose time is up. Each step takes candidate ids FOR UPDATE SKIP LOCKED LIMIT 25 in a short transaction, then runs one
// command per row, so a busy row holds nothing up and the command's own guard (on the locked row) has the last word.
// Steps are independent: one that fails is logged and the others still run.
import { sql, type DB, type Kysely } from '@bvr/db';
import { alertKotSla, AUTO_REFUND_REASONS, enqueueCounterOffline, type Command } from '@bvr/fsm';
import type { StaffAlertKind } from '@bvr/contracts';
import type { BridgeDeps } from '../bridge.js';
import { isDeterministicRefusal, runCommand } from '../checkout/capture.js';
import { GST_MODE, storeClosedSince, storeNow } from '../checkout/catalog.js';
import { errorKind } from '../plugins/errorHandler.js';
import type { StaffEventSink } from '../realtime/staffEvents.js';
import { refundAlert } from '../refunds/refundMoves.js';
import { refundJob } from './cfRefund.js';
import { WORKER_OPTIONS, type BossWorker } from './boss.js';

const MIN = 60_000;
/** With the 15 s poll this makes a round every 15 s: a job sent for 15 s later would just miss the next poll. */
export const SLA_TICK_S = 10;
const BATCH = 25;
/** A row whose command failed is left alone this long, so 25 broken rows cannot keep the others waiting. */
const FAILED_PAUSE_MS = MIN;
const RECON_EVERY_MS = 2 * MIN;
const OFFLINE_AFTER_S = 45;
const OFFLINE_REPEAT_MS = 15 * MIN;
/** C1:L277-L290 alert times, and how often an alert that is still true is sent again. */
const WAITING = [
  { statuses: ['ORDER_PLACED'], kind: 'ORDER_WAITING', afterMin: 5, everyMs: 5 * MIN },
  { statuses: ['EXCEPTION_REVIEW', 'KOT_REJECT_REQUESTED'], kind: 'ORDER_WAITING', afterMin: 3, everyMs: 3 * MIN },
  { statuses: ['KOT_ACCEPTED', 'KOT_PREPARING'], kind: 'KITCHEN_SLOW', afterMin: 25, everyMs: 10 * MIN },
] as const satisfies ReadonlyArray<{ statuses: readonly string[]; kind: StaffAlertKind; afterMin: number; everyMs: number }>;
const REFUND_OVERDUE_MIN = 15, REFUND_OVERDUE_EVERY_MS = 15 * MIN; // C1:L429
const REFUND_FAILED_EVERY_MIN = 30; // C1:L433

export interface SlaDeps {
  db: Kysely<DB>; bridge: BridgeDeps; events: StaffEventSink; overlay: { sync(): void }; now: () => number;
  log: { warn(o: unknown, m?: string): void; error(o: unknown, m?: string): void };
}

export function createSlaTimers(d: SlaDeps): () => Promise<void> {
  /** When something was last done per key. One process runs the timers; after a restart an alert may repeat once. */
  const done = new Map<string, number>();
  const due = (key: string, everyMs: number): boolean => {
    const t = done.get(key);
    if (t !== undefined && d.now() - t < everyMs) return false;
    done.set(key, d.now());
    return true;
  };
  const paused = (): string[] => [...done].filter(([k, t]) => k.startsWith('failed:') && d.now() - t < FAILED_PAUSE_MS).map(([k]) => k.slice(7));

  /** RT-11: ids only, and the row locks are gone before any command runs. */
  const ids = (from: string, where: ReturnType<typeof sql<unknown>>): Promise<string[]> => {
    const skip = paused();
    return d.db.transaction().execute(async (trx) => (await sql<{ id: string }>`
      SELECT id::text AS id FROM ${sql.table(from)} t WHERE ${where} AND NOT (id = ANY(${skip}::uuid[])) LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`.execute(trx)).rows.map((r) => r.id));
  };
  async function each(list: readonly string[], what: string, fn: (id: string) => Promise<unknown>): Promise<void> {
    for (const id of list) {
      try { await fn(id); } catch (e) {
        if (isDeterministicRefusal(e)) continue; // somebody was faster; the guard saw it
        done.set(`failed:${id}`, d.now());
        d.log.error({ id, what, error: errorKind(e) }, 'timer command failed');
      }
    }
  }
  const command = (c: Omit<Command, 'actor'>) => runCommand(d.bridge, d.db, { ...c, actor: 'SCHEDULER' });

  const steps: Record<string, () => Promise<void>> = {
    async kotUnprinted() { // E22b
      await each(await ids('print_jobs', sql`job_type IN ('KOT_SLIP','KOT_CANCEL_SLIP') AND status IN ('PENDING','CLAIMED','FAILED') AND alerted_at IS NULL AND created_at < now() - interval '90 seconds'`), 'KOT_PRINT_SLA_ALERT', async (id) => {
        const j = await alertKotSla(d.db, d.bridge.ports, id);
        if (!j) return;
        d.log.error({ job_id: id, job_type: j.jobType }, 'kitchen slip not printed after 90 s');
        d.events.publish('KOT_PRINT_ALERT', { order_id: j.orderId, display_code: j.displayCode, job_id: id, job_type: j.jobType, printer_role: j.printerRole, elapsed_sec: Math.trunc(j.ageMs / 1000), severity: 'RED' });
      });
    },
    async sessions() { // C1:L185, BD-26(b)
      await each(await ids('checkout_sessions', sql`status NOT IN ('LOCKED','ABANDONED') AND expires_at < now() - interval '1 second'
        AND NOT EXISTS (SELECT 1 FROM payment_attempts p WHERE p.checkout_session_id = t.id AND p.status IN ('INITIATED','PENDING'))`), 'SESSION_EXPIRED', (id) => command({ machine: 'checkout', id, event: 'SESSION_EXPIRED' }));
    },
    async attempts() { // only Cashfree knows whether an expired attempt was paid (Invariant 2): cf-recon asks
      for (const id of await ids('payment_attempts', sql`status IN ('INITIATED','PENDING','TERMINATION_PENDING') AND expires_at < now()`)) {
        if (due(`recon:${id}`, RECON_EVERY_MS)) await d.bridge.ports.jobs.send('cf-recon', { attemptId: id }, { singletonKey: `recon:${id}:sweep` });
      }
    },
    async codQueue() { // D-10: only COD is ever rejected by the clock
      await each(await ids('orders', sql`status = 'ORDER_PLACED' AND payment_mode = 'COD' AND created_at < now() - interval '10 minutes 1 second'`), 'COD_QUEUE_TIMEOUT', (id) => command({ machine: 'order', id, event: 'COD_QUEUE_TIMEOUT', facts: { reason: 'Not accepted within 10 minutes' } }));
    },
    async kdsAccept() { // E3, KDS only
      await each(await ids('orders', sql`status = 'KOT_SENT' AND kitchen_mode_snapshot = 'KDS' AND ${enteredAt} < now() - interval '5 minutes 1 second'`), 'KOT_ACCEPT_TIMEOUT', (id) => command({ machine: 'order', id, event: 'KOT_ACCEPT_TIMEOUT', facts: { reason: 'Not accepted within 5 minutes' } }));
    },
    async postClose() { // RT-16, BD-04: 90 min after the store closed
      const list = await ids('orders', sql`status = 'EXCEPTION_REVIEW'`);
      if (list.length === 0) return;
      const closedSince = await storeClosedSince(d.db, d.now());
      if (closedSince === null || d.now() - closedSince < 90 * MIN) return;
      const facts = { store: (await storeNow(d.db, d.now())).state, storeClosedSinceMs: closedSince, gstMode: GST_MODE, reason: 'Not reviewed within 90 minutes of closing' };
      await each(list, 'POST_CLOSE_EXCEPTION_TIMEOUT', (id) => command({ machine: 'order', id, event: 'POST_CLOSE_EXCEPTION_TIMEOUT', facts }));
    },
    async refunds() {
      // A refund that should already be on its way: an automatic one, one somebody clicked, or one the clock made
      // (RT-16). Any other REFUND_DUE waits for the Counter's click (C1:L429).
      for (const r of (await sql<{ refund_id: string }>`
        SELECT refund_id FROM refund_ledger r WHERE status = 'REFUND_DUE' AND updated_at < now() - interval '15 seconds'
           AND (reason IN (${sql.join([...AUTO_REFUND_REASONS])}) OR initiated_by IS NOT NULL
                OR EXISTS (SELECT 1 FROM order_state_events e WHERE e.order_id = r.order_id AND e.aggregate = 'order' AND e.to_status = 'COUNTER_REJECTED' AND e.actor_role = 'SCHEDULER'))
         ORDER BY updated_at LIMIT ${BATCH}`.execute(d.db)).rows) {
        const j = refundJob(r.refund_id);
        await d.bridge.ports.jobs.send(j.queue, j.data, j.opts);
      }
      for (const r of (await sql<{ id: string; status: string; orderId: string | null; displayCode: string | null; since: number; age_min: number }>`
        SELECT r.id::text AS id, r.status, r.order_id::text AS "orderId", o.display_code AS "displayCode", (extract(epoch FROM x.since) * 1000)::float8 AS since, (extract(epoch FROM now() - x.since) / 60)::float8 AS age_min
          FROM refund_ledger r LEFT JOIN orders o ON o.id = r.order_id
         CROSS JOIN LATERAL (SELECT CASE r.status WHEN 'REFUND_DUE' THEN r.created_at ELSE COALESCE(
                 (SELECT max(e.created_at) FROM order_state_events e WHERE e.aggregate = 'refund' AND e.aggregate_id = r.id AND e.to_status = 'REFUND_FAILED'), r.updated_at) END AS since) x
         WHERE r.status IN ('REFUND_DUE','REFUND_FAILED')`.execute(d.db)).rows) {
        if (r.status === 'REFUND_DUE' && r.age_min >= REFUND_OVERDUE_MIN && due(`overdue:${r.id}`, REFUND_OVERDUE_EVERY_MS)) refundAlert(d, 'REFUND_OVERDUE', r, r.since);
        if (r.status === 'REFUND_FAILED' && r.age_min >= REFUND_FAILED_EVERY_MIN && due(`refundFailed:${r.id}`, REFUND_FAILED_EVERY_MIN * MIN)) refundAlert(d, 'REFUND_FAILED', r, r.since);
      }
    },
    async waiting() {
      for (const w of WAITING) {
        for (const o of (await sql<{ id: string; display_code: string; since: number }>`
          SELECT t.id::text AS id, t.display_code, (extract(epoch FROM ${enteredAt}) * 1000)::float8 AS since FROM orders t
           WHERE t.status IN (${sql.join([...w.statuses])}) AND ${enteredAt} < now() - ${w.afterMin} * interval '1 minute'`.execute(d.db)).rows) {
          if (due(`${w.kind}:${o.id}`, w.everyMs)) d.events.publish('STAFF_ALERT', { kind: w.kind, order_id: o.id, display_code: o.display_code, refund_id: null, since: new Date(o.since).toISOString() });
        }
      }
    },
    async outbox() { // C2:L291-L293, L499: a message whose job was lost. One being sent is 60 s in the future.
      for (const r of (await sql<{ id: string }>`
        SELECT id::text AS id FROM notification_outbox WHERE status IN ('PENDING','FAILED_RETRYABLE') AND next_retry_at < now() - interval '15 seconds' ORDER BY next_retry_at LIMIT 100`.execute(d.db)).rows) {
        await d.bridge.ports.jobs.send('wa-dispatch', { outboxId: r.id }, { singletonKey: `outbox:${r.id}` });
      }
    },
    async counterOffline() { // E19: the print agent is silent while the store is open
      const x = (await sql<{ id: string; silent_s: number }>`
        SELECT id::text AS id, extract(epoch FROM now() - last_seen_at)::int AS silent_s FROM device_api_tokens
         WHERE is_active AND (expires_at IS NULL OR expires_at > now()) AND last_seen_at IS NOT NULL ORDER BY last_seen_at DESC LIMIT 1`.execute(d.db)).rows[0];
      if (!x || x.silent_s <= OFFLINE_AFTER_S) return;
      const { state } = await storeNow(d.db, d.now());
      if (state !== 'OPEN' && state !== 'FORCE_OPEN' && state !== 'CLOSING_SOON') return;
      if (!due('counterOffline', OFFLINE_REPEAT_MS)) return;
      d.log.error({ device_id: x.id, silent_s: x.silent_s }, 'counter print agent offline');
      await enqueueCounterOffline(d.db, d.bridge.ports, { deviceId: x.id, silentSeconds: x.silent_s, bucket: Math.floor(d.now() / OFFLINE_REPEAT_MS) });
    },
    async overlay() { d.overlay.sync(); },
  };

  return async () => {
    for (const [name, step] of Object.entries(steps)) {
      try { await step(); } catch (e) { d.log.error({ step: name, error: errorKind(e) }, 'sla-timers step failed'); }
    }
    for (const [k, t] of done) if (d.now() - t > 60 * MIN) done.delete(k);
  };
}

/** When the order entered its present state, as the executor's guards read it (context.ts orderCtx). */
const enteredAt = sql`COALESCE((SELECT max(e.created_at) FROM order_state_events e WHERE e.aggregate = 'order' AND e.aggregate_id = t.id AND e.to_status = t.status), t.updated_at)`;

/**
 * Each tick queues the next one; pg-boss's cron starts the chain again every minute if that send was lost (the
 * `stately` queue keeps one waiting tick, so the two never add up).
 */
export async function startSlaTimers(boss: BossWorker & { send(name: string, data: object, o: object): Promise<unknown>; schedule(name: string, cron: string, data: object, o: object): Promise<void> }, tick: () => Promise<void>): Promise<void> {
  const key = { singletonKey: 'sla:sweep' };
  await boss.work('sla-timers', WORKER_OPTIONS['sla-timers'], async () => {
    await tick();
    await boss.send('sla-timers', {}, { ...key, startAfter: SLA_TICK_S });
  });
  await boss.schedule('sla-timers', '* * * * *', {}, key);
  await boss.send('sla-timers', {}, key);
}
