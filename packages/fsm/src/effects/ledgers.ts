// Row writers for order creation and money effects (Slice 1.10b): display code, COD settlement, cash handover
// ledger, refund obligation, rider eligibility. Each enforces its DB-22 cross-table rule (DB_ANALYSIS §7):
// settlement only for COD orders · assigned rider is an active DELIVERY_BOY · ledger amount = expected_paise ·
// refund <= captured amount of an attempt that belongs to the order.
import { sql } from '@bvr/db';
import { uuidv7 } from 'uuidv7';
import type { CashHandoverStatus } from '@bvr/contracts/types';
import type { TxCtx } from '../gateway/transaction.js';
import { GatewayError } from '../gateway/errors.js';
import { formatDisplayCode } from '../pure/displayCode.js';
import { InvariantViolation, UUID_RE, requireParentLock } from './common.js';

/**
 * NLG-YYMMDD-NNN (C1:L37, D-09): one counter row per IST date (rank 7, C2:L248). The date is computed in the DB
 * with an explicit Asia/Kolkata zone from the transaction time (CLAUDE.md §6). `at` exists for boundary tests.
 */
export async function allocateDisplayCode(tx: TxCtx, at?: Date): Promise<string> {
  requireParentLock(tx, 'allocateDisplayCode', 'checkout_sessions');
  tx.locks.claim('display_code_sequences');
  const r = await sql<{ date_ist: string; last_seq: number }>`
    INSERT INTO display_code_sequences (date_ist, last_seq)
    VALUES ((COALESCE(${at?.toISOString() ?? null}::timestamptz, now()) AT TIME ZONE 'Asia/Kolkata')::date, 1)
    ON CONFLICT (date_ist) DO UPDATE SET last_seq = display_code_sequences.last_seq + 1
    RETURNING date_ist, last_seq`.execute(tx.trx);
  const row = r.rows[0];
  if (!row) throw new InvariantViolation('DISPLAY_CODE', 'sequence upsert returned no row');
  return formatDisplayCode(row.date_ist, row.last_seq);
}

interface OrderFacts { payment_mode: string; total_paise: number }
async function orderFacts(tx: TxCtx, orderId: string): Promise<OrderFacts> {
  const o = (await sql<OrderFacts>`SELECT payment_mode, total_paise FROM orders WHERE id = ${orderId}::uuid`.execute(tx.trx)).rows[0];
  if (!o) throw new GatewayError('NOT_FOUND', { detail: 'orders' });
  return o;
}

/** DB-22: a settlement row exists only for a COD order, expecting exactly the order total (C1 SM5 [*] row). */
export async function createCodSettlement(tx: TxCtx, orderId: string): Promise<{ inserted: boolean }> {
  requireParentLock(tx, 'createCodSettlement', 'orders');
  const o = await orderFacts(tx, orderId);
  if (o.payment_mode !== 'COD') throw new InvariantViolation('SETTLEMENT_ONLY_FOR_COD', `order is ${o.payment_mode}`);
  const r = await sql`INSERT INTO cod_settlements (order_id, expected_paise, status) VALUES (${orderId}::uuid, ${o.total_paise}, 'UNCOLLECTED')
                      ON CONFLICT (order_id) DO NOTHING`.execute(tx.trx);
  return { inserted: Number(r.numAffectedRows ?? 0) === 1 };
}

/** DB-22: the rider must be an active DELIVERY_BOY. Off-duty is the machine guard's job (RIDER_OFF_DUTY). */
export async function assertAssignableRider(tx: TxCtx, riderId: string): Promise<void> {
  if (!UUID_RE.test(riderId)) throw new GatewayError('VALIDATION_ERROR', { detail: 'rider_id' });
  const s = (await sql<{ role: string; is_active: boolean }>`SELECT role, is_active FROM staff_users WHERE id = ${riderId}::uuid`.execute(tx.trx)).rows[0];
  if (!s) throw new GatewayError('NOT_FOUND', { detail: 'rider' });
  if (s.role !== 'DELIVERY_BOY' || !s.is_active) throw new GatewayError('VALIDATION_ERROR', { detail: 'RIDER_NOT_ELIGIBLE' });
}

/**
 * Cash taken at the door (C1 SM5 → cash_handover_ledger PENDING_HANDOVER). DB-22: the amount is the settlement's
 * expected_paise, never a caller value; the order must be COD; rider/order come from the assignment (0006 H2 FK).
 * Idempotent: uq_one_live_cash_per_order turns a repeat into a no-op that returns the live row.
 */
export async function recordCashPendingHandover(tx: TxCtx, assignmentId: string): Promise<{ id: string; amountPaise: number; inserted: boolean }> {
  requireParentLock(tx, 'recordCashPendingHandover', 'cod_settlements');
  const a = (await sql<{ order_id: string; rider_id: string; expected_paise: number | null; payment_mode: string }>`
    SELECT da.order_id, da.rider_id, cs.expected_paise, o.payment_mode
      FROM delivery_assignments da JOIN orders o ON o.id = da.order_id LEFT JOIN cod_settlements cs ON cs.order_id = da.order_id
     WHERE da.id = ${assignmentId}::uuid`.execute(tx.trx)).rows[0];
  if (!a) throw new GatewayError('NOT_FOUND', { detail: 'delivery_assignments' });
  if (a.payment_mode !== 'COD' || a.expected_paise === null) throw new InvariantViolation('CASH_ONLY_FOR_COD', 'no COD settlement for this order');
  const id = uuidv7();
  const r = await sql<{ id: string }>`
    INSERT INTO cash_handover_ledger (id, rider_id, order_id, assignment_id, amount_paise, status)
    VALUES (${id}::uuid, ${a.rider_id}::uuid, ${a.order_id}::uuid, ${assignmentId}::uuid, ${a.expected_paise}, 'PENDING_HANDOVER')
    ON CONFLICT DO NOTHING RETURNING id`.execute(tx.trx);
  if (r.rows[0]) return { id: r.rows[0].id, amountPaise: a.expected_paise, inserted: true };
  const live = (await sql<{ id: string; amount_paise: number }>`
    SELECT id, amount_paise FROM cash_handover_ledger WHERE order_id = ${a.order_id}::uuid AND status IN ('PENDING_HANDOVER','ACKNOWLEDGED')`.execute(tx.trx)).rows[0];
  if (!live) throw new InvariantViolation('CASH_LEDGER', 'insert conflicted but no live row');
  return { id: live.id, amountPaise: live.amount_paise, inserted: false };
}

const CASH_MOVES: Record<'ACKNOWLEDGED' | 'DISPUTED', readonly CashHandoverStatus[]> = {
  ACKNOWLEDGED: ['PENDING_HANDOVER'],
  DISPUTED: ['PENDING_HANDOVER', 'ACKNOWLEDGED'],
};

/** Closes or disputes the order's live cash row (BD-43c). ACKNOWLEDGED needs the acknowledging staff id (0006 H2). */
export async function setCashLedgerStatus(tx: TxCtx, orderId: string, to: 'ACKNOWLEDGED' | 'DISPUTED', ackBy?: string): Promise<{ id: string }> {
  if (to === 'ACKNOWLEDGED' && (ackBy === undefined || !UUID_RE.test(ackBy))) throw new InvariantViolation('CASH_ACK_EVIDENCE', 'acknowledging staff id required');
  const live = (await sql<{ id: string; status: CashHandoverStatus }>`
    SELECT id, status FROM cash_handover_ledger WHERE order_id = ${orderId}::uuid AND status IN ('PENDING_HANDOVER','ACKNOWLEDGED')`.execute(tx.trx)).rows[0];
  if (!live) throw new InvariantViolation('CASH_LEDGER', 'no live cash row for this order');
  tx.locks.claim('cash_handover_ledger', [live.id]);
  const r = await sql<{ id: string }>`
    UPDATE cash_handover_ledger
       SET status = ${to},
           acknowledged_by = CASE WHEN ${to} = 'ACKNOWLEDGED' THEN ${ackBy ?? null}::uuid ELSE acknowledged_by END,
           acknowledged_at = CASE WHEN ${to} = 'ACKNOWLEDGED' THEN now() ELSE acknowledged_at END
     WHERE id = ${live.id}::uuid AND status = ANY(${CASH_MOVES[to] as string[]}::text[]) RETURNING id`.execute(tx.trx);
  if (!r.rows[0]) throw new GatewayError('VERSION_CONFLICT', { detail: 'cash_handover_ledger changed concurrently' });
  return { id: live.id };
}

/** refund_id = 'rf_' + the attempt id without dashes: deterministic, so a retried command cannot mint a second id. */
export const refundIdFor = (paymentAttemptId: string): string => `rf_${paymentAttemptId.replaceAll('-', '').toLowerCase()}`;

/**
 * CREATE_REFUND_OBLIGATION / ADMIN_DISCRETIONARY_REFUND (C1:L429-430) → refund_ledger REFUND_DUE, STANDARD speed.
 * DB-22: the attempt was captured (CAPTURED or LATE_CAPTURED), belongs to the order (directly or through the
 * order's checkout session), and the amount is > 0 and <= the captured amount (default: all of it).
 * Idempotent through uq_one_refund_per_attempt: a repeat returns the existing row.
 */
export async function createRefundDue(tx: TxCtx, i: { paymentAttemptId: string; orderId: string | null; reason: string; amountPaise?: number }): Promise<{ id: string; refundId: string; amountPaise: number; inserted: boolean }> {
  requireParentLock(tx, 'createRefundDue', 'orders', 'payment_attempts');
  if (i.reason.trim() === '' || i.reason.length > 200) throw new InvariantViolation('REFUND_REASON', 'reason must be 1-200 chars');
  const pa = (await sql<{ status: string; amount_paise: number; order_id: string | null; checkout_session_id: string | null }>`
    SELECT status, amount_paise, order_id, checkout_session_id FROM payment_attempts WHERE id = ${i.paymentAttemptId}::uuid`.execute(tx.trx)).rows[0];
  if (!pa) throw new GatewayError('NOT_FOUND', { detail: 'payment_attempts' });
  if (pa.status !== 'CAPTURED' && pa.status !== 'LATE_CAPTURED') throw new InvariantViolation('REFUND_NOT_CAPTURED', `attempt is ${pa.status}`);
  if (i.orderId !== null && pa.order_id !== i.orderId) {
    const viaSession = (await sql<{ ok: boolean }>`
      SELECT EXISTS (SELECT 1 FROM orders WHERE id = ${i.orderId}::uuid AND checkout_session_id = ${pa.checkout_session_id}::uuid) AS ok`.execute(tx.trx)).rows[0]?.ok;
    if (!viaSession) throw new InvariantViolation('REFUND_ATTEMPT_NOT_OF_ORDER');
  }
  const amount = i.amountPaise ?? pa.amount_paise;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > pa.amount_paise) {
    throw new InvariantViolation('REFUND_EXCEEDS_CAPTURED', `${amount} of ${pa.amount_paise}`);
  }
  const id = uuidv7();
  const refundId = refundIdFor(i.paymentAttemptId);
  const r = await sql<{ id: string }>`
    INSERT INTO refund_ledger (id, payment_attempt_id, order_id, refund_id, amount_paise, refund_speed, reason, status)
    VALUES (${id}::uuid, ${i.paymentAttemptId}::uuid, ${i.orderId}::uuid, ${refundId}, ${amount}, 'STANDARD', ${i.reason}, 'REFUND_DUE')
    ON CONFLICT (payment_attempt_id) DO NOTHING RETURNING id`.execute(tx.trx);
  if (r.rows[0]) return { id: r.rows[0].id, refundId, amountPaise: amount, inserted: true };
  const ex = (await sql<{ id: string; refund_id: string; amount_paise: number }>`
    SELECT id, refund_id, amount_paise FROM refund_ledger WHERE payment_attempt_id = ${i.paymentAttemptId}::uuid`.execute(tx.trx)).rows[0];
  if (!ex) throw new InvariantViolation('REFUND_LEDGER', 'insert conflicted but no row');
  return { id: ex.id, refundId: ex.refund_id, amountPaise: ex.amount_paise, inserted: false };
}
