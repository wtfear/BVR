// cf-refund (C2 §7.1 L498; C1:L431-L433; BD-R11, BD-81). One job = one look at one refund:
//   REFUND_DUE / REFUND_FAILED → ask Cashfree. Accepted (409 = it already has this refund_id) → REFUND_INITIATED;
//     refused → REFUND_FAILED; no answer → again after 30 s, 2 min and 10 min, then REFUND_FAILED.
//   REFUND_INITIATED → the +1 h and +24 h look at Cashfree's own status, for a webhook that never came.
// refund_id is fixed per payment, so asking again can never pay a customer twice.
import { sql } from '@bvr/db';
import type { CashfreePort } from '../adapters/cashfree.js';
import { moveRefund, refundFailureText, refundNews, refundRow, type RefundMoveDeps } from '../refunds/refundMoves.js';
import { WORKER_OPTIONS, type BossWorker } from './boss.js';

export interface CfRefundDeps extends RefundMoveDeps { cashfree: CashfreePort; log: { warn(o: unknown, m?: string): void; error(o: unknown, m?: string): void } }

const RETRY_S = [30, 120, 600] as const;
export const refundJob = (refundId: string, attempt = 0) =>
  ({ queue: 'cf-refund', data: attempt === 0 ? { refundId } : { refundId, attempt }, opts: { singletonKey: `refund:${refundId}`, ...(attempt === 0 ? {} : { startAfter: RETRY_S[attempt - 1]! }) } });

export interface RefundJob { refundId: string; attempt?: number; look?: boolean }

export function createRefundWorker(d: CfRefundDeps): (job: RefundJob) => Promise<string> {
  /** Cashfree's own record. null = it did not answer, or has none. */
  const record = async (gatewayOrderId: string, refundId: string) => {
    const g = await d.cashfree.getRefund(gatewayOrderId, refundId);
    return g.kind === 'ok' ? g.value : null;
  };
  return async ({ refundId, attempt = 0, look: lookOnly = false }) => {
    const r = await refundRow(d.db, refundId);
    if (!r) return 'NONE';
    if (r.status === 'REFUND_INITIATED') {
      const g = await record(r.gatewayOrderId, refundId);
      const n = g && refundNews(g.status, g.cfRefundId, g.arn);
      return n ? (await moveRefund(d, refundId, n)) ?? 'NONE' : r.status;
    }
    if (lookOnly || (r.status !== 'REFUND_DUE' && r.status !== 'REFUND_FAILED')) return r.status;

    // the sweep leaves a row alone for 15 s after a try, so it never adds a second job beside this one
    await sql`UPDATE refund_ledger SET updated_at = now() WHERE id = ${r.id}::uuid AND status = ${r.status}`.execute(d.db);
    const o = await d.cashfree.createRefund({ gatewayOrderId: r.gatewayOrderId, refundId, amountPaise: r.amountPaise, speed: r.speed, note: 'Refund by Bangaru Vakili Family Restaurant' });
    if (o.kind === 'failed') {
      const reason = refundFailureText(o.value);
      d.log.error({ refund_id: refundId, reason }, 'Cashfree refused a refund');
      return (await moveRefund(d, refundId, { kind: 'REFUSED', reason })) ?? 'NONE';
    }
    if (o.kind === 'unknown') {
      if (attempt < RETRY_S.length) {
        const j = refundJob(refundId, attempt + 1);
        await d.bridge.ports.jobs.send(j.queue, j.data, j.opts);
        return r.status;
      }
      d.log.error({ refund_id: refundId }, 'no answer from Cashfree for a refund');
      return (await moveRefund(d, refundId, { kind: 'REFUSED', reason: 'CASHFREE_NO_ANSWER' })) ?? 'NONE';
    }
    // C1:L431: a 409 means "already asked", which can also be a refund Cashfree has since paid or cancelled
    const g = o.value.duplicate ? await record(r.gatewayOrderId, refundId) : null;
    const cfRefundId = g?.cfRefundId ?? o.value.cfRefundId;
    return (await moveRefund(d, refundId, refundNews(g?.status ?? null, cfRefundId, g?.arn ?? null) ?? { kind: 'ACCEPTED', cfRefundId })) ?? 'NONE';
  };
}

/** A job whose data is malformed is dropped. */
export function startCfRefund(boss: BossWorker, run: (job: Required<RefundJob>) => Promise<unknown>): Promise<string> {
  return boss.work('cf-refund', WORKER_OPTIONS['cf-refund'], async (jobs) => {
    for (const j of jobs) {
      const x = j.data as { refundId?: unknown; attempt?: unknown; look?: unknown } | null;
      if (typeof x?.refundId !== 'string') continue;
      await run({ refundId: x.refundId, attempt: Number.isSafeInteger(x.attempt) && (x.attempt as number) > 0 ? (x.attempt as number) : 0, look: x.look === true });
    }
  });
}
