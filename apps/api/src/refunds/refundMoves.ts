// What Cashfree says about a refund, applied to refund_ledger (C1 SM6 L431-L433; BD-R11, BD-81). Shared by the
// cf-refund worker and webhook #80, because either can hear first: a webhook can arrive while the row is still
// REFUND_DUE (our own transaction failed after Cashfree accepted). The skipped C1 step is then recorded first.
import { sql, type DB, type Kysely } from '@bvr/db';
import { executeCommandInTx, GatewayError, runTransition, type Command, type Facts, type TxCtx } from '@bvr/fsm';
import type { BridgeDeps } from '../bridge.js';
import { isDeterministicRefusal, retryGraph } from '../checkout/capture.js';
import type { StaffEventSink } from '../realtime/staffEvents.js';

export interface RefundRow {
  id: string; refundId: string; status: string; speed: 'STANDARD' | 'INSTANT'; amountPaise: number; gatewayOrderId: string;
  orderId: string | null; displayCode: string | null; staffId: string | null; staffRole: string | null;
}
export type RefundNews =
  | { kind: 'ACCEPTED'; cfRefundId: string | null }
  | { kind: 'REFUSED'; reason: string }
  | { kind: 'PAID_BACK'; cfRefundId: string | null; arn: string | null }
  | { kind: 'CANCELLED'; cfRefundId: string | null; reason: string };
export interface RefundMoveDeps { db: Kysely<DB>; bridge: BridgeDeps; events: StaffEventSink; now: () => number }

export async function refundRow(db: Kysely<DB>, refundId: string): Promise<RefundRow | null> {
  return (await sql<RefundRow>`
    SELECT r.id::text AS id, r.refund_id AS "refundId", r.status, r.refund_speed AS speed, r.amount_paise AS "amountPaise", p.gateway_order_id AS "gatewayOrderId",
           r.order_id::text AS "orderId", o.display_code AS "displayCode", r.initiated_by::text AS "staffId", s.role AS "staffRole"
      FROM refund_ledger r JOIN payment_attempts p ON p.id = r.payment_attempt_id LEFT JOIN orders o ON o.id = r.order_id LEFT JOIN staff_users s ON s.id = r.initiated_by
     WHERE r.refund_id = ${refundId}`.execute(db)).rows[0] ?? null;
}

export function refundAlert(d: Pick<RefundMoveDeps, 'events'>, kind: 'REFUND_FAILED' | 'REFUND_OVERDUE', r: { id: string; orderId: string | null; displayCode: string | null }, sinceMs: number): void {
  d.events.publish('STAFF_ALERT', { kind, order_id: r.orderId, display_code: r.displayCode, refund_id: r.id, since: new Date(sinceMs).toISOString() });
}

/** Cashfree's error, short and safe for a column the Counter reads: CASHFREE_400_REFUND_AMOUNT_INVALID. */
export function refundFailureText(v: unknown): string {
  const o = (v !== null && typeof v === 'object' ? v : {}) as { status?: unknown; code?: unknown };
  const code = typeof o.code === 'string' ? o.code.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 80) : '';
  return ['CASHFREE', typeof o.status === 'number' ? String(o.status) : '', code].filter(Boolean).join('_');
}

/** Cashfree's refund_status → news. PENDING, ONHOLD and PENDING_APPROVAL say nothing new. */
export function refundNews(status: string | null, cfRefundId: string | null, arn: string | null): RefundNews | null {
  if (status === 'SUCCESS') return { kind: 'PAID_BACK', cfRefundId, arn };
  if (status === 'CANCELLED' || status === 'REJECTED') return { kind: 'CANCELLED', cfRefundId, reason: `CASHFREE_${status}` };
  return null;
}

/** The C1 events that lead from this row to the news; [] = the row already says so, or is closed. */
function steps(r: RefundRow, n: RefundNews): Command[] {
  const open = r.status === 'REFUND_DUE' || r.status === 'REFUND_FAILED';
  if (!open && r.status !== 'REFUND_INITIATED') return [];
  if (!open && (n.kind === 'ACCEPTED' || n.kind === 'REFUSED')) return [];
  const cmd = (event: string, actor: Command['actor'], actorId: string | null, facts: Facts): Command => ({ machine: 'refund', id: r.id, event, actor, actorId, facts });
  const cf = n.kind !== 'REFUSED' && n.cfRefundId !== null ? { cfRefundId: n.cfRefundId } : {};
  // A refund somebody clicked stays theirs. INSTANT was chosen by an Admin (#33 checked it, BD-R24), whatever their role is now.
  const actor = r.staffId === null ? 'SYSTEM' : r.speed === 'INSTANT' ? 'ADMIN' : r.staffRole === 'ADMIN' ? 'ADMIN' : 'COUNTER';
  const out = open ? [cmd('TRIGGER_CF_REFUND_API', actor, r.staffId, { cfRefundSent: true, ...cf })] : [];
  if (n.kind === 'REFUSED') out.push(cmd('API_ERROR', 'SYSTEM', null, { reason: n.reason }));
  if (n.kind === 'PAID_BACK') out.push(cmd('REFUND_STATUS_WEBHOOK', 'CASHFREE', null, { webhookStatus: 'SUCCESS', ...(n.arn === null ? {} : { refundArn: n.arn }) }));
  if (n.kind === 'CANCELLED') out.push(cmd('REFUND_STATUS_WEBHOOK', 'CASHFREE', null, { webhookStatus: 'CANCELLED', reason: n.reason }));
  return out;
}

/**
 * Applies the news in one transaction and returns the refund's status, or null when `before` said to stop (a webhook
 * already handled). A row that moves between the read and the locks is read again.
 */
export async function moveRefund(d: RefundMoveDeps, refundId: string, news: RefundNews, before?: (tx: TxCtx) => Promise<boolean>): Promise<string | null> {
  const exec = d.bridge.execInTx ?? executeCommandInTx;
  for (let attempt = 1; ; attempt++) {
    const r = await refundRow(d.db, refundId);
    if (!r) return null;
    const todo = steps(r, news);
    if (todo.length === 0) return r.status;
    try {
      const end = await retryGraph(() => runTransition(d.db, d.bridge.ports, async (tx) => {
        if (before && !(await before(tx))) return null;
        let status = r.status;
        for (const c of todo) status = (await exec(d.db, tx, d.bridge.exec, c)).status;
        return status;
      }));
      if (end === 'REFUND_FAILED') refundAlert(d, 'REFUND_FAILED', r, d.now());
      return end;
    } catch (e) {
      const moved = isDeterministicRefusal(e) || (e instanceof GatewayError && e.code === 'VERSION_CONFLICT');
      if (!moved || attempt >= 3) throw e;
    }
  }
}
