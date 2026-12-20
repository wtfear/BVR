// Refund routes #33 execute and #34 manual confirm (Slice 2.10, BD-76): API:L182-L183; C1 SM6; BD-R11, BD-R24.
import { sql, type DB, type Kysely } from '@bvr/db';
import { GatewayError, GraphChanged, executeCommandInTx, lockRows, type Command, type TxCtx } from '@bvr/fsm';
import { RefundExecuteBodySchema, RefundIdParamsSchema, RefundManualBodySchema, type RefundExecuteResponse, type RefundSpeed } from '@bvr/contracts';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';
import { claimFor, classB, commandClassA, sendOut, type BridgeDeps } from '../bridge.js';
import type { Adapters } from '../adapters/index.js';
import type { CfRefund } from '../adapters/cashfree.js';
import { refundAlert, refundFailureText, refundRow } from '../refunds/refundMoves.js';
import type { StaffEventSink } from '../realtime/staffEvents.js';

const OPEN = ['REFUND_DUE', 'REFUND_FAILED'];
const recovery = (refundId: string) => ({ queue: 'cf-refund', data: { refundId }, opts: { singletonKey: `refund:${refundId}`, startAfter: 60 } });
interface Intent { refundId: string; gatewayOrderId: string; amountPaise: number; speed: RefundSpeed }
const answer = (refundId: string, cf: string | null): RefundExecuteResponse => ({ refund_id: refundId, cf_refund_id: cf, status: 'REFUND_INITIATED' });

export function registerRefundRoutes(routes: Registry, deps: { db: Kysely<DB>; bridge: BridgeDeps; adapters: Adapters; events: StaffEventSink; now: () => number }): void {
  const { db, bridge, adapters } = deps;

  routes.register(33, { handler: async (req, reply) => {
    const { rid } = RefundIdParamsSchema.parse(req.params);
    const { refund_speed: speed } = RefundExecuteBodySchema.parse(req.body);
    const staff = req.staff!;
    if (speed === 'INSTANT' && staff.role !== 'ADMIN') throw new ApiError('FORBIDDEN_ROLE', { details: { reason: 'INSTANT_REFUND_ADMIN_ONLY' } }); // BD-R24

    let sent: string | null = null, refused = false;
    const out = await classB<Intent, CfRefund>(bridge, claimFor(req), {
      txn1: async (tx) => {
        const row = (await lockRows(tx, 'refund_ledger', [rid])).get(rid.toLowerCase());
        if (!row) throw new GatewayError('NOT_FOUND');
        if (!OPEN.includes(row.status)) throw new GatewayError('VERSION_CONFLICT', { current: row });
        // who and how, kept with the obligation: after an unknown outcome the recovery job finishes it the same way
        const r = (await sql<{ refund_id: string; amount_paise: number; gid: string }>`
          UPDATE refund_ledger r SET refund_speed = ${speed}, initiated_by = ${staff.id}::uuid, updated_at = now()
            FROM payment_attempts p WHERE r.id = ${rid}::uuid AND p.id = r.payment_attempt_id
          RETURNING r.refund_id, r.amount_paise, p.gateway_order_id AS gid`.execute(tx.trx)).rows[0]!;
        return { refundId: r.refund_id, gatewayOrderId: r.gid, amountPaise: r.amount_paise, speed };
      },
      // refund_id is fixed per payment, so a repeated call is a 409 at Cashfree (= already accepted), never a second refund
      call: (i) => adapters.cashfree.createRefund({ gatewayOrderId: i.gatewayOrderId, refundId: i.refundId, amountPaise: i.amountPaise, speed: i.speed, note: 'Refund by Bangaru Vakili Family Restaurant' }),
      txn2: async (tx, i, o) => {
        if (o.kind === 'unknown') { // runClassB answers GATEWAY_TIMEOUT_RETRY; cf-refund asks again if nobody does
          tx.effects.bossJobs.push(recovery(i.refundId));
          return { code: 503, body: null };
        }
        sent = i.refundId;
        const cf = o.kind === 'ok' ? o.value.cfRefundId : null;
        refused = o.kind === 'failed';
        return settle(tx, rid, staff, o.kind === 'ok' ? { ok: true, cf, refundId: i.refundId } : { ok: false, why: refundFailureText(o.value) });
      },
    }).catch(async (e: unknown) => {
      if (!(e instanceof GraphChanged) || sent === null) throw e;
      // Cashfree has answered but the order's rows moved while we locked them: nothing is written, so it is as good as unknown
      const j = recovery(sent);
      await bridge.ports.jobs.send(j.queue, j.data, j.opts).catch(() => undefined);
      throw new GatewayError('GATEWAY_TIMEOUT_RETRY', { retryAfterS: 2, detail: 'ROWS_CHANGED_WHILE_LOCKING' });
    });
    if (refused && sent !== null) { // the other screens must know too (C1:L433)
      const r = await refundRow(db, sent).catch(() => null);
      if (r?.status === 'REFUND_FAILED') refundAlert(deps, 'REFUND_FAILED', r, deps.now());
    }
    // Cashfree refused: the row says REFUND_FAILED and why; the same or a new key may try again (the old one is released)
    return sendOut(reply, out.status === 503 ? { ...out, error: { code: 'GATEWAY_TIMEOUT_RETRY', details: { reason: 'REFUND_FAILED' } } } : out);
  } });

  /** Txn2 of #33: REFUND_INITIATED, and REFUND_FAILED after it when Cashfree refused (BD-R11). */
  async function settle(tx: TxCtx, rid: string, staff: { id: string; role: string }, o: { ok: true; cf: string | null; refundId: string } | { ok: false; why: string }) {
    // The command below locks the order's whole graph from rank 1, so this first look takes no lock; a row that moves
    // after it is refused by the machine itself (its version CAS under the lock).
    const now = (await sql<{ status: string; cf: string | null }>`SELECT status, cf_refund_id AS cf FROM refund_ledger WHERE id = ${rid}::uuid`.execute(tx.trx)).rows[0]!;
    if (!OPEN.includes(now.status)) { // another click, the job or Cashfree's webhook finished it while we were calling
      if (o.ok && (now.status === 'REFUND_INITIATED' || now.status === 'REFUND_CONFIRMED')) return { code: 200, body: answer(o.refundId, now.cf ?? o.cf) };
      throw new GatewayError('VERSION_CONFLICT', { detail: now.status });
    }
    const run = (event: string, actor: 'COUNTER' | 'ADMIN' | 'SYSTEM', facts: NonNullable<Command['facts']>) =>
      (bridge.execInTx ?? executeCommandInTx)(db, tx, bridge.exec, { machine: 'refund', id: rid, event, actor, actorId: actor === 'SYSTEM' ? null : staff.id, facts });
    await run('TRIGGER_CF_REFUND_API', staff.role as 'COUNTER' | 'ADMIN', { cfRefundSent: true, ...(o.ok && o.cf !== null ? { cfRefundId: o.cf } : {}) });
    if (o.ok) return { code: 200, body: answer(o.refundId, o.cf) };
    await run('API_ERROR', 'SYSTEM', { reason: o.why });
    return { code: 503, body: null };
  }

  // #34: the refund was made in the Cashfree dashboard; its reference closes the obligation (C1:L434).
  routes.register(34, { handler: async (req, reply) => {
    const { rid } = RefundIdParamsSchema.parse(req.params);
    const b = RefundManualBodySchema.parse(req.body);
    const staff = req.staff!;
    try {
      return sendOut(reply, await commandClassA(bridge, claimFor(req), {
        machine: 'refund', id: rid, event: 'MANUAL_DASHBOARD_FALLBACK', actor: staff.role, actorId: staff.id,
        facts: { refundArn: b.refund_arn, reason: b.reason, ...(b.cf_refund_id === undefined ? {} : { cfRefundId: b.cf_refund_id }) },
      }, async () => ({ status: 200, body: { status: 'MANUAL_DASHBOARD_CONFIRMED' } })));
    } catch (e) {
      const pg = e as { code?: unknown; constraint?: unknown };
      if (pg.code === '23505' && pg.constraint === 'refund_ledger_cf_refund_id_key') throw new ApiError('VALIDATION_ERROR', { details: { fields: ['cf_refund_id'], reason: 'CF_REFUND_ID_ALREADY_USED' } });
      throw e;
    }
  } });
}
