// Delivery Boy routes #40-#49 (Slice 2.11, BD-77): API:L194-L203; C1 SM4/SM5; AT-03, AT-04; RT-03, RT-04.
// Every order command locks the order's checkout session first (rank 1, BD-07b). So does `door()`: what it reads after
// that (whose bag, revoked, version, COD and QR state) cannot change before the command of the same transaction runs.
import { sql, type DB, type Kysely } from '@bvr/db';
import { GatewayError, OTP_MAX_ATTEMPTS, executeCommandInTx, lockRows, openDoorstepAttempt, reportRevokedCash, runClassA, runClassB, type Command, type ExternalOutcome, type IdempotentResult, type TxCtx } from '@bvr/fsm';
import {
  AssignmentIdParamsSchema, ERROR_CATALOG, HandoverStepBodySchema, OfflineHandoverBodySchema, ReportRevokedCashBodySchema, RequestFailureBodySchema, RiderHistoryQuerySchema,
  SubmitOtpBodySchema, type DOORSTEP_QR_MODES, type ErrorCode,
} from '@bvr/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';
import { claimFor, sendOut, type BridgeDeps, type HttpAnswer } from '../bridge.js';
import type { Adapters } from '../adapters/index.js';
import { CF_ORDER_EXPIRY_MIN } from '../adapters/cashfree.js';
import type { ReconResult } from '../workers/cfRecon.js';
import { riderBags, riderHistory } from '../staff/riderView.js';

interface Door {
  aid: string; order_id: string; session_id: string; rider_id: string; status: string; version: number; otp_attempts: number; delivered_at: Date | null; started_at: Date | null;
  cod: string | null; expected_paise: number | null; attempt_id: string | null; attempt_status: string | null; gid: string | null;
}
const look = async (tx: TxCtx, aid: string): Promise<Door | undefined> => (await sql<Door>`
  SELECT da.id::text AS aid, o.id::text AS order_id, o.checkout_session_id::text AS session_id, da.rider_id::text AS rider_id, da.status, da.version, da.otp_attempts, o.delivered_at, da.started_at,
         cs.status AS cod, cs.expected_paise, pa.id::text AS attempt_id, pa.status AS attempt_status, pa.gateway_order_id AS gid
    FROM delivery_assignments da JOIN orders o ON o.id = da.order_id LEFT JOIN cod_settlements cs ON cs.order_id = o.id LEFT JOIN payment_attempts pa ON pa.id = cs.payment_attempt_id
   WHERE da.id = ${aid}::uuid`.execute(tx.trx)).rows[0];

const latest = (d: Door) => ({ status: d.status, version: d.version });
const invalid = (d: Door, detail: string) => new GatewayError('INVALID_STATE_TRANSITION', { current: latest(d), detail });
const settledByPg = (d: Door) => d.cod === 'UPI_CONFIRMED' || d.cod === 'SETTLED_VIA_PG';

/** This rider's own bag, with its session locked. */
async function mine(tx: TxCtx, aid: string, riderId: string): Promise<Door> {
  const seen = await look(tx, aid);
  if (!seen) throw new ApiError('NOT_FOUND');
  if (seen.rider_id !== riderId.toLowerCase()) throw new ApiError('FORBIDDEN_ROLE', { details: { reason: 'NOT_ASSIGNED_RIDER' } });
  await lockRows(tx, 'checkout_sessions', [seen.session_id]);
  return (await look(tx, aid))!;
}
/** …still theirs, and as they last saw it. Revoked comes before the version: the app locks the card on it (UX:L187). */
async function door(tx: TxCtx, aid: string, riderId: string, expected: number): Promise<Door> {
  const d = await mine(tx, aid, riderId);
  if (d.status === 'REVOKED') throw new GatewayError('ASSIGNMENT_REVOKED', { current: latest(d) });
  if (d.version !== expected) throw new GatewayError('VERSION_CONFLICT', { current: latest(d) });
  return d;
}

// An answer as it is kept for a replay: errors that were committed (a counted wrong PIN) replay as the same error.
const stored = (a: HttpAnswer) => ({ code: a.status, body: 'error' in a ? { error: a.error } : { body: a.body } });
const send = (reply: FastifyReply, r: IdempotentResult) => sendOut(reply, { status: r.code, ...(r.body as { body: unknown }), replayed: r.replayed, cookies: [] });
const refuse = (code: ErrorCode, details?: Record<string, unknown>): HttpAnswer => ({ status: ERROR_CATALOG[code].http, error: details === undefined ? { code } : { code, details } });
/** The bag moved on while Cashfree was answering. */
const moved = (d: Door) => refuse(d.status === 'REVOKED' ? 'ASSIGNMENT_REVOKED' : 'VERSION_CONFLICT', { latest: latest(d) });

export function registerAssignmentRoutes(routes: Registry, deps: {
  db: Kysely<DB>; bridge: BridgeDeps; adapters: Adapters; now: () => number; reconcile: (attemptId: string) => Promise<ReconResult>;
  /** CASHFREE_DOORSTEP_QR_MODE and the site the hosted page lives on (BD-78). */
  qrMode: 'hosted_url' | 's2s_qrcode'; appOrigin: string;
}): void {
  const { db, bridge } = deps;
  const cf = deps.adapters.cashfree;
  const exec = (tx: TxCtx, cmd: Command) => (bridge.execInTx ?? executeCommandInTx)(db, tx, bridge.exec, cmd);

  routes.register(40, { handler: async (req) => riderBags(db, req.staff!.id) });
  routes.register(41, { handler: async (req) => {
    const q = RiderHistoryQuerySchema.parse(req.query);
    return riderHistory(db, req.staff!.id, { dateIst: q.date_ist, before: q.cursor, limit: q.limit });
  } });

  /** One Class A step: key, checks, command and answer in one transaction. */
  async function act(req: FastifyRequest, reply: FastifyReply, expected: number, cmd: (d: Door) => Pick<Command, 'machine' | 'event' | 'data' | 'facts'>, ok: (d: Door) => unknown) {
    const { aid } = AssignmentIdParamsSchema.parse(req.params);
    const rider = req.staff!.id;
    return send(reply, await runClassA(db, bridge.ports, claimFor(req), async (tx) => {
      const before = await door(tx, aid, rider, expected);
      const c = cmd(before);
      const r = await exec(tx, { ...c, id: c.machine === 'cod' ? before.order_id : before.aid, actor: 'DELIVERY_BOY', actorId: rider });
      const d = (await look(tx, aid))!;
      return stored(r.respond ? refuse(r.respond, { attempts_left: Math.max(0, OTP_MAX_ATTEMPTS - d.otp_attempts), latest: latest(d) }) : { status: 200, body: ok(d) });
    }));
  }
  const atCodStep = (d: Door, cod: string): void => { if (d.status !== 'AWAITING_COD_SETTLEMENT' || d.cod !== cod) throw invalid(d, 'NOT_AT_THIS_STEP'); };
  const cod = (d: Door) => ({ cod_status: settledByPg(d) ? 'SETTLED_VIA_PG' : d.cod, assignment_status: d.status, version: d.version });
  const delivered = (d: Door) => ({ status: d.status, delivered_at: d.delivered_at!.toISOString() });

  routes.register(42, { handler: async (req, reply) => {
    const b = HandoverStepBodySchema.parse(req.body);
    return act(req, reply, b.expected_version, () => ({ machine: 'assignment', event: 'START_HANDOVER' }), latest);
  } });
  // A-28 (BD-139): "Start delivery". The answer carries the stamped time the rider app shows.
  routes.register('A-28', { handler: async (req, reply) => {
    const b = HandoverStepBodySchema.parse(req.body);
    return act(req, reply, b.expected_version, () => ({ machine: 'assignment', event: 'RIDER_START_TRIP' }), (d) => ({ ...latest(d), started_at: d.started_at?.toISOString() ?? null }));
  } });
  // #43: the amount is the settlement's; there is no field to say another (C1:L404)
  routes.register(43, { handler: async (req, reply) => {
    const b = HandoverStepBodySchema.parse(req.body);
    return act(req, reply, b.expected_version, (d) => { atCodStep(d, 'UNCOLLECTED'); return { machine: 'cod', event: 'CONFIRM_FIXED_CASH' }; }, cod);
  } });
  routes.register(46, { handler: async (req, reply) => {
    const b = SubmitOtpBodySchema.parse(req.body);
    return act(req, reply, b.expected_version, () => ({ machine: 'assignment', event: 'SUBMIT_OTP', data: { pin: b.otp } }), delivered);
  } });
  // #47 (RT-04): the phone was offline at the door. The cash is recorded even when the PIN was mistyped.
  routes.register(47, { handler: async (req, reply) => {
    const b = OfflineHandoverBodySchema.parse(req.body);
    return act(req, reply, b.expected_assignment_version, (d) => {
      if (d.cod === 'UPI_QR_PENDING') throw invalid(d, 'SWITCH_QR_TO_CASH_FIRST'); // the customer may have paid it
      return {
        machine: 'assignment', event: 'COMPLETE_OFFLINE_HANDOVER', facts: { reason: `OFFLINE ${new Date(b.offline_recorded_at).toISOString()}` },
        data: { pin: b.otp, ...(b.cash_collected && d.expected_paise !== null ? { cashPaise: d.expected_paise } : {}) },
      };
    }, delivered);
  } });
  routes.register(48, { handler: async (req, reply) => {
    const b = RequestFailureBodySchema.parse(req.body);
    return act(req, reply, b.expected_version, () => ({ machine: 'assignment', event: 'RIDER_REQUEST_FAILURE', facts: { reason: b.reason } }), latest);
  } });
  routes.register(49, { handler: async (req, reply) => {
    const { aid } = AssignmentIdParamsSchema.parse(req.params);
    const b = ReportRevokedCashBodySchema.parse(req.body ?? {});
    return send(reply, await runClassA(db, bridge.ports, claimFor(req), async (tx) => {
      await mine(tx, aid, req.staff!.id);
      await reportRevokedCash(tx, { assignmentId: aid, note: b.note });
      return stored({ status: 201, body: { ledger_status: 'DISPUTED' } });
    }));
  } });

  // ------------------------------------------------------------------------------------------------ #44 doorstep QR

  interface QrIntent { attemptId: string; gid: string; amountPaise: number; phone: string; customerId: string; sessionId: string; shown: boolean }
  interface Qr { mode: (typeof DOORSTEP_QR_MODES)[number]; payload: string; expiresAt: string }
  const hosted = deps.qrMode === 'hosted_url';
  /** The customer's page: it asks A-23 for the payment session and opens Cashfree's hosted UPI checkout. Only the attempt id, nothing personal. */
  const payPage = (attemptId: string) => `${deps.appOrigin}/pay/doorstep?aid=${attemptId}`;

  async function qrCall(i: QrIntent): Promise<ExternalOutcome<Qr>> {
    const o = i.shown ? await cf.getOrder(i.gid)
      : await cf.createOrder({ gatewayOrderId: i.gid, amountPaise: i.amountPaise, customerId: `c${i.customerId.replaceAll('-', '')}`, phoneE164: i.phone, checkoutSessionId: null, attemptId: i.attemptId, ...(hosted ? { returnUrl: payPage(i.attemptId) } : {}) });
    if (o.kind !== 'ok') return o;
    if (o.value.status === 'PAID') {
      await deps.reconcile(i.attemptId);
      return i.shown ? { kind: 'failed', value: 'PAID' } : { kind: 'unknown' };
    }
    if (o.value.status !== 'ACTIVE') return { kind: 'failed', value: 'CLOSED' };
    if (o.value.paymentSessionId === null) return { kind: 'unknown' };
    const expiresAt = o.value.expiresAt ?? new Date(deps.now() + CF_ORDER_EXPIRY_MIN.doorstep * 60_000).toISOString();
    if (hosted) return { kind: 'ok', value: { mode: 'HOSTED_URL', payload: payPage(i.attemptId), expiresAt } };
    const q = await cf.createUpiQr(o.value.paymentSessionId);
    if (q.kind !== 'ok') return q;
    return { kind: 'ok', value: { mode: 'UPI_QR', payload: q.value.qrPayload, expiresAt } };
  }

  // Txn 1 leaves the COD UNCOLLECTED; only a QR we can show turns it UPI_QR_PENDING (C1:L394). Until then every tap works
  // on the same attempt, and cash stays possible at any moment. A QR already on show is drawn again for a reloaded page.
  routes.register(44, { handler: async (req, reply) => {
    const { aid } = AssignmentIdParamsSchema.parse(req.params);
    const { expected_version: expected } = HandoverStepBodySchema.parse(req.body);
    const rider = req.staff!.id;
    let stop: string | null = null;
    const res = await runClassB<QrIntent, Qr>(db, bridge.ports, {
      claim: claimFor(req),
      txn1: async (tx) => {
        const d = await door(tx, aid, rider, expected);
        const shown = d.cod === 'UPI_QR_PENDING';
        atCodStep(d, shown ? 'UPI_QR_PENDING' : 'UNCOLLECTED');
        if (shown && d.attempt_status !== 'PENDING') throw invalid(d, 'QR_EXPIRED_SWITCH_TO_CASH');
        const attemptId = shown ? d.attempt_id! : await openDoorstepAttempt(db, tx, bridge.exec, { orderId: d.order_id, riderId: rider });
        const a = (await sql<{ gid: string; amount: number; phone: string; customer: string }>`
          SELECT pa.gateway_order_id AS gid, pa.amount_paise AS amount, o.customer_phone_e164 AS phone, o.customer_id::text AS customer
            FROM payment_attempts pa JOIN orders o ON o.id = pa.order_id WHERE pa.id = ${attemptId}::uuid`.execute(tx.trx)).rows[0]!;
        return { attemptId, gid: a.gid, amountPaise: a.amount, phone: a.phone, customerId: a.customer, sessionId: d.session_id, shown };
      },
      call: qrCall,
      txn2: async (tx, i, o) => {
        if (o.kind === 'unknown') { // runClassB answers GATEWAY_TIMEOUT_RETRY; the next tap or recon finds out
          if (!i.shown) tx.effects.bossJobs.push({ queue: 'cf-recon', data: { attemptId: i.attemptId, step: 0 }, opts: { singletonKey: `recon:${i.attemptId}:0`, startAfter: 15 } });
          return { code: 503, body: null };
        }
        await lockRows(tx, 'checkout_sessions', [i.sessionId]);
        const d = (await look(tx, aid))!;
        const now = (await sql<{ status: string }>`SELECT status FROM payment_attempts WHERE id = ${i.attemptId}::uuid`.execute(tx.trx)).rows[0]!.status;
        if (o.kind === 'failed') {
          if (i.shown && o.value === 'PAID') return stored(moved(d));
          if (i.shown && o.value === 'CLOSED') return stored(refuse('INVALID_STATE_TRANSITION', { reason: 'QR_EXPIRED_SWITCH_TO_CASH', latest: latest(d) }));
          if (now === 'INITIATED') await exec(tx, { machine: 'payment', id: i.attemptId, event: 'CF_CREATE_ERROR', actor: 'SYSTEM', facts: { createErrorConfirmed: true } });
          return stored(refuse('GATEWAY_TIMEOUT_RETRY'));
        }
        const same = d.status === 'AWAITING_COD_SETTLEMENT' && d.version === expected;
        if (same && d.cod === 'UNCOLLECTED' && now === 'INITIATED') {
          await exec(tx, { machine: 'cod', id: d.order_id, event: 'GENERATE_DOORSTEP_QR', actor: 'DELIVERY_BOY', actorId: rider });
          await exec(tx, { machine: 'payment', id: i.attemptId, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' });
        } else if (!(same && d.cod === 'UPI_QR_PENDING' && d.attempt_id === i.attemptId && now === 'PENDING')) { // else: the other tap linked it
          // The COD was settled meanwhile: this QR must never be shown. Still UNCOLLECTED, the attempt is kept for the next tap.
          if (d.cod !== 'UNCOLLECTED' && now === 'INITIATED') {
            await exec(tx, { machine: 'payment', id: i.attemptId, event: 'REQUEST_TERMINATE', actor: 'SYSTEM' });
            stop = i.gid;
          }
          return stored(moved(d));
        }
        return stored({ status: 201, body: { attempt_id: i.attemptId, gateway_order_id: i.gid, qr_mode: o.value.mode, payment_link_url: o.value.mode === 'HOSTED_URL' ? o.value.payload : null, qr_payload: o.value.payload, expires_at: o.value.expiresAt } });
      },
    });
    if (stop !== null) await cf.terminateOrder(stop).catch(() => undefined); // best effort: a payment that still arrives is refunded (C1:L233)
    return send(reply, res);
  } });

  // ------------------------------------------------------------------------------------------------ #45 switch to cash

  // C1:L397 / AT-03: a stop call that times out never blocks the cash. Only "already paid" does: then the payment is
  // captured instead, and if it cannot be read the rider is told to retry rather than to take cash as well.
  type Stopped = 'PAID' | 'TERMINATED' | 'TERMINATION_REQUESTED' | 'ERROR';
  routes.register(45, { handler: async (req, reply) => {
    const { aid } = AssignmentIdParamsSchema.parse(req.params);
    const { expected_version: expected } = HandoverStepBodySchema.parse(req.body);
    const rider = req.staff!.id;
    return send(reply, await runClassB<{ attemptId: string; gid: string; sessionId: string }, Stopped>(db, bridge.ports, {
      claim: claimFor(req),
      txn1: async (tx) => {
        const d = await door(tx, aid, rider, expected);
        atCodStep(d, 'UPI_QR_PENDING');
        return { attemptId: d.attempt_id!, gid: d.gid!, sessionId: d.session_id };
      },
      call: async (i) => {
        const o = await cf.terminateOrder(i.gid).catch((): ExternalOutcome<never> => ({ kind: 'unknown' }));
        if (o.kind !== 'ok') return { kind: 'ok', value: 'ERROR' };
        if (o.value.status === 'PAID') {
          const r = await deps.reconcile(i.attemptId);
          return r === 'CAPTURED' || r === 'TERMINAL' ? { kind: 'ok', value: 'PAID' } : { kind: 'unknown' };
        }
        return { kind: 'ok', value: o.value.status === 'TERMINATED' || o.value.status === 'EXPIRED' ? 'TERMINATED' : 'TERMINATION_REQUESTED' };
      },
      txn2: async (tx, i, o) => {
        if (o.kind !== 'ok') return { code: 503, body: null };
        await lockRows(tx, 'checkout_sessions', [i.sessionId]);
        let d = (await look(tx, aid))!;
        if (d.status === 'AWAITING_COD_SETTLEMENT' && d.version === expected && d.cod === 'UPI_QR_PENDING') {
          // PAID here = the money came on an attempt that had already failed: Cashfree's late webhook refunds it (C1:L233)
          await exec(tx, { machine: 'cod', id: d.order_id, event: 'SWITCH_QR_TO_CASH', actor: 'DELIVERY_BOY', actorId: rider, facts: { terminateResult: o.value === 'PAID' ? 'ERROR' : o.value } });
          d = (await look(tx, aid))!;
        } else if (!(d.status === 'AWAITING_OTP' && settledByPg(d))) return stored(moved(d));
        return stored({ status: 200, body: cod(d) });
      },
    }));
  } });
}
