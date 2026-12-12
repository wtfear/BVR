// Print job transitions driven by the print hub (Slice 2.9; C1 SM7 L453, L455, L457; E23b). One job = one short
// transaction that locks the ORDER first (rank 2), then the job (2b), like E25's cancel does: a KOT
// acknowledgement also writes the order and its event, so taking the job first would deadlock with a cancel. The C1 rows decide (printJobMachine).
import { sql, type DB, type Kysely } from '@bvr/db';
import type { PrintJobStatus, PrintJobType, PrinterRole } from '@bvr/contracts/types';
import { lockRows } from '../gateway/cas.js';
import { appendEvent } from '../gateway/events.js';
import { runTransition, type GatewayPorts, type TxCtx } from '../gateway/transaction.js';
import { printJobMachine, type PrintJobCtx } from '../machines/outbox.js';
import { resolveTransition, type Actor } from '../machines/types.js';

export interface PrintJobRef { jobId: string; orderId: string; displayCode: string; jobType: PrintJobType; printerRole: PrinterRole; ageMs: number }
export type PushDecision = { kind: 'SEND'; job: PrintJobRef; payloadB64: string } | { kind: 'STALE'; job: PrintJobRef } | { kind: 'NONE' };
export type SettleDecision = { kind: 'SETTLED'; status: PrintJobStatus; job: PrintJobRef } | { kind: 'IGNORED' };

/** A job sent but never answered is sent again while it is younger than this; staff reprints have no gate of their own. */
const RESEND_MIN = 15;
const RESEND_CANCEL_MIN = 30;

interface Locked { ref: PrintJobRef; status: PrintJobStatus; payload: string; orderVersion: number; alerted: boolean }

async function lockJob(tx: TxCtx, jobId: string): Promise<Locked | null> {
  const pre = (await sql<{ order_id: string }>`SELECT order_id::text AS order_id FROM print_jobs WHERE id = ${jobId}::uuid`.execute(tx.trx)).rows[0];
  if (!pre) return null;
  const order = (await lockRows(tx, 'orders', [pre.order_id])).get(pre.order_id);
  if (!order) return null;
  tx.locks.claim('print_jobs', [jobId]);
  const j = (await sql<{ job_type: PrintJobType; printer_role: PrinterRole; status: PrintJobStatus; payload: string; alerted: boolean; age_ms: number; display_code: string }>`
    SELECT p.job_type, p.printer_role, p.status, p.payload_escpos AS payload, p.alerted_at IS NOT NULL AS alerted,
           (extract(epoch FROM now() - p.created_at) * 1000)::float8 AS age_ms, o.display_code
      FROM print_jobs p JOIN orders o ON o.id = p.order_id WHERE p.id = ${jobId}::uuid FOR UPDATE OF p`.execute(tx.trx)).rows[0];
  if (!j) return null;
  return { status: j.status, payload: j.payload, alerted: j.alerted, orderVersion: order.version,
    ref: { jobId, orderId: pre.order_id, displayCode: j.display_code, jobType: j.job_type, printerRole: j.printer_role, ageMs: j.age_ms } };
}

/** The C1 row for this event, or null when the job is not in a state that allows it. */
function next(j: Locked, event: string, actor: Actor): PrintJobStatus | null {
  const ctx: PrintJobCtx = { jobType: j.ref.jobType, ageMs: j.ref.ageMs, agentConnected: true, alerted: j.alerted };
  const r = resolveTransition(printJobMachine, j.status, event, actor, ctx);
  return r.ok ? r.to : null;
}

async function move(tx: TxCtx, j: Locked, event: string, to: PrintJobStatus, actor: Actor, actorId: string | null): Promise<void> {
  await sql`UPDATE print_jobs SET status = ${to}, attempts = attempts + ${to === 'CLAIMED' ? 1 : 0}, printed_at = CASE WHEN ${to === 'PRINTED'} THEN now() ELSE printed_at END
             WHERE id = ${j.ref.jobId}::uuid AND status = ${j.status}`.execute(tx.trx);
  // BD-R14: print hops are not order events, except the KOT acknowledgement that stamps the order.
  // The order's version goes with it: screens compare it, and a print never changes it.
  if (to !== 'PRINTED' || j.ref.jobType !== 'KOT_SLIP') return;
  await appendEvent(tx, { aggregate: 'print_job', aggregateId: j.ref.jobId, orderId: j.ref.orderId, fromStatus: j.status, toStatus: to, actorRole: actor, actorId,
    metadata: { event, version: j.orderVersion, job_type: j.ref.jobType, printer_role: j.ref.printerRole } });
}

/** PENDING → CLAIMED (send it) or → STALE_SKIPPED; a job already CLAIMED is sent again while it is fresh. */
export function claimPrintJob(db: Kysely<DB>, ports: GatewayPorts, jobId: string): Promise<PushDecision> {
  return runTransition<PushDecision>(db, ports, async (tx) => {
    const j = await lockJob(tx, jobId);
    if (!j) return { kind: 'NONE' };
    if (j.status === 'CLAIMED') {
      // The agent drops ids it already printed (C2:L659), so a repeat is safe while it is fresh.
      if (j.ref.ageMs >= (j.ref.jobType === 'KOT_CANCEL_SLIP' ? RESEND_CANCEL_MIN : RESEND_MIN) * 60_000) return { kind: 'NONE' };
      await sql`UPDATE print_jobs SET attempts = attempts + 1 WHERE id = ${jobId}::uuid`.execute(tx.trx);
      return { kind: 'SEND', job: j.ref, payloadB64: j.payload };
    }
    if (next(j, 'WSS_PUSH_TO_ST13', 'PRINT_HUB') !== null) {
      await move(tx, j, 'WSS_PUSH_TO_ST13', 'CLAIMED', 'PRINT_HUB', null);
      return { kind: 'SEND', job: j.ref, payloadB64: j.payload };
    }
    if (next(j, 'STALE_PRINT_SKIP', 'PRINT_HUB') !== null) {
      await move(tx, j, 'STALE_PRINT_SKIP', 'STALE_SKIPPED', 'PRINT_HUB', null);
      return { kind: 'STALE', job: j.ref };
    }
    return { kind: 'NONE' };
  });
}

/** PRINT_ACK / PRINT_FAIL for a CLAIMED job on its own printer; anything else changes nothing (repeats are normal). */
export function settlePrintJob(db: Kysely<DB>, ports: GatewayPorts, deviceId: string, r: { event: 'PRINT_ACK' | 'PRINT_FAIL'; jobId: string; printerRole: PrinterRole }): Promise<SettleDecision> {
  return runTransition<SettleDecision>(db, ports, async (tx) => {
    const j = await lockJob(tx, r.jobId.toLowerCase());
    if (!j || j.ref.printerRole !== r.printerRole) return { kind: 'IGNORED' };
    const to = next(j, r.event, 'PRINT_AGENT');
    if (to === null) return { kind: 'IGNORED' };
    // C1:L457: the KOT's own timestamp on the order, in the same transaction (the order is already locked)
    if (to === 'PRINTED' && j.ref.jobType === 'KOT_SLIP') await sql`UPDATE orders SET kot_printed_at = now() WHERE id = ${j.ref.orderId}::uuid`.execute(tx.trx);
    await move(tx, j, r.event, to, 'PRINT_AGENT', deviceId);
    return { kind: 'SETTLED', status: to, job: j.ref };
  });
}

/**
 * E22b (C1:L456): a kitchen slip still unprinted after 90 s. Marks the job once and returns it for the alarm; null when
 * it is not due, or when a later copy already printed (the kitchen has the order, so nobody needs to run).
 */
export function alertKotSla(db: Kysely<DB>, ports: GatewayPorts, jobId: string): Promise<PrintJobRef | null> {
  return runTransition<PrintJobRef | null>(db, ports, async (tx) => {
    const j = await lockJob(tx, jobId);
    if (!j || next(j, 'KOT_PRINT_SLA_ALERT', 'SCHEDULER') === null) return null;
    await sql`UPDATE print_jobs SET alerted_at = now() WHERE id = ${jobId}::uuid`.execute(tx.trx);
    const copy = (await sql`SELECT 1 FROM print_jobs c JOIN print_jobs j ON j.id = ${jobId}::uuid
       WHERE c.order_id = j.order_id AND c.job_type = ${j.ref.jobType === 'KOT_SLIP' ? 'KOT_REPRINT' : 'KOT_CANCEL_SLIP'} AND c.id <> j.id AND c.status = 'PRINTED' AND c.printed_at > j.created_at`.execute(tx.trx)).rows.length > 0;
    return copy ? null : j.ref;
  });
}

/** Jobs a (re)connected agent may still owe the restaurant, oldest first (idx_print_jobs_pending). */
export async function openPrintJobs(db: Kysely<DB>): Promise<string[]> {
  return (await sql<{ id: string }>`
    SELECT id::text AS id FROM print_jobs
     WHERE status IN ('PENDING','CLAIMED') AND (status = 'PENDING' OR created_at > now() - ${RESEND_CANCEL_MIN} * interval '1 minute')
     ORDER BY created_at, id`.execute(db)).rows.map((r) => r.id);
}
