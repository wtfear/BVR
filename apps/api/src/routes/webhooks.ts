// POST /api/webhooks/cashfree (#80; C2 §7.2 L505-L510; API:L227; RT-11a, RT-18a; Invariants 2 and 4; BD-69).
// Order of work, each step before the next can cost anything:
//   1. preParsing: HMAC-SHA256(client secret, x-webhook-timestamp + exact raw bytes), Base64, constant time
//      → 401 INVALID_SIGNATURE before the JSON is even parsed (N-11: Cashfree has no separate webhook secret).
//   2. Read-only dedup pre-check on webhook_events → 200 with no Cashfree call (stale-replay amplification).
//   3. Unlocked attempt lookup by gateway order id (RT-11) → an order we never made is acknowledged and dropped.
//   4. |now − timestamp| > 5 min: one GET /pg/orders decides whether the event is still true (Invariant 2).
//   5. One gateway transaction: INSERT webhook_events … ON CONFLICT DO NOTHING first (a concurrent duplicate
//      waits on it, then finds the row and stops), then the payment command (amount checked, Invariant 4).
// The event id is derived from the signed payload (type:order_id:cf_payment_id, owner 2026-12-11), so a retry
// is recognised however Cashfree's headers behave. Refusals are acknowledged (200): a retry would be refused again.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { sql, type DB, type Kysely } from '@bvr/db';
import { findAttemptByGatewayOrderId, type Command, type ExecResult, type TxCtx } from '@bvr/fsm';
import type { FastifyRequest } from 'fastify';
import type { Registry } from '../registry.js';
import type { BridgeDeps } from '../bridge.js';
import type { StaffEventSink } from '../realtime/staffEvents.js';
import type { Adapters } from '../adapters/index.js';
import { railOf, rupeesToPaise } from '../adapters/cashfree.js';
import { ApiError } from '../plugins/errorHandler.js';
import { captureFacts, isDeterministicRefusal, isUniqueViolation, runCommand } from '../checkout/capture.js';

/** C2:L508: older (or newer) than this, the webhook is re-checked against Cashfree before it changes anything. */
export const WEBHOOK_STALE_MS = 300_000;
const TS_RE = /^\d{10,16}$/; // Cashfree sends epoch milliseconds (13 digits)
const HANDLED = {
  PAYMENT_SUCCESS_WEBHOOK: 'PAYMENT_SUCCESS',
  PAYMENT_FAILED_WEBHOOK: 'PAYMENT_FAILED_WEBHOOK',
  PAYMENT_USER_DROPPED_WEBHOOK: 'USER_DROPPED_WEBHOOK',
} as const;
type Handled = keyof typeof HANDLED;

const WebhookSchema = z.object({
  type: z.string().min(1).max(64),
  data: z.object({
    order: z.object({ order_id: z.string().min(1).max(64) }),
    payment: z.object({
      cf_payment_id: z.union([z.string().min(1).max(64), z.number().int()]),
      payment_amount: z.number(),
      payment_message: z.string().nullish(),
      bank_reference: z.string().nullish(),
      payment_group: z.string().nullish(),
    }),
  }),
});

const header = (req: FastifyRequest, name: string): string | null => {
  const v = req.headers[name];
  return typeof v === 'string' ? v : null;
};

export function cashfreeSignatureOk(secret: string, ts: string | null, sig: string | null, raw: Buffer): boolean {
  if (ts === null || sig === null || !TS_RE.test(ts) || sig.length > 128) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(ts).update(raw).digest('base64'));
  const got = Buffer.from(sig);
  return got.length === want.length && timingSafeEqual(got, want);
}

export function registerWebhookRoutes(routes: Registry, deps: { db: Kysely<DB>; bridge: BridgeDeps; adapters: Adapters; clientSecret: string; now: () => number; /** hosted doorstep checkout (BD-78) */ closeFailedDoorstep: boolean; events: StaffEventSink }): void {
  const { db, bridge, adapters } = deps;

  routes.register(80, {
    rawBody: {
      verify(raw, req) {
        if (!cashfreeSignatureOk(deps.clientSecret, header(req, 'x-webhook-timestamp'), header(req, 'x-webhook-signature'), raw)) throw new ApiError('INVALID_SIGNATURE');
      },
    },
    handler: async (req) => {
      // The type first: an event nothing in C1 consumes (e.g. PAYMENT_CHARGES_WEBHOOK, whose cf_payment_id may be
      // numeric) is acknowledged without being validated, so its shape can never make Cashfree retry it forever.
      const t = (req.body as { type?: unknown } | null)?.type;
      if (typeof t !== 'string') throw new ApiError('VALIDATION_ERROR');
      if (!Object.hasOwn(HANDLED, t)) return { ok: true };
      const p = WebhookSchema.safeParse(req.body);
      if (!p.success) throw new ApiError('VALIDATION_ERROR');
      const { type, data } = p.data;
      const gid = data.order.order_id;
      const cfPaymentId = String(data.payment.cf_payment_id);
      const eventId = `${type}:${gid}:${cfPaymentId}`;

      // 2. dedup pre-check: no lock, no Cashfree call
      if ((await sql`SELECT 1 FROM webhook_events WHERE provider = 'CASHFREE' AND event_id = ${eventId}`.execute(db)).rows.length > 0) return { ok: true };
      // 3. unlocked lookup (RT-11)
      const attemptId = await findAttemptByGatewayOrderId(db, gid);
      if (!attemptId) { req.log.warn({ gid }, 'cashfree webhook for an unknown order'); return { ok: true }; }
      // The customer can pay before the create's Txn 2 commits (attempt still INITIATED): not a refusal, just early.
      // Answer 503 with nothing recorded so Cashfree retries; recon also settles it (BD-44d).
      const st = (await sql<{ status: string; purpose: string; amount_paise: number }>`SELECT status, purpose, amount_paise FROM payment_attempts WHERE id = ${attemptId}::uuid`.execute(db)).rows[0];
      if (st?.status === 'INITIATED') throw new ApiError('SERVICE_UNAVAILABLE');

      // 4. stale or future-dated: Cashfree's live order state decides (Invariant 2)
      const ts = Number(header(req, 'x-webhook-timestamp'));
      if (Math.abs(deps.now() - ts) > WEBHOOK_STALE_MS) {
        const g = await adapters.cashfree.getOrder(gid);
        if (g.kind !== 'ok') throw new ApiError('SERVICE_UNAVAILABLE'); // Cashfree retries; nothing was written
        const paid = g.value.status === 'PAID';
        if ((type === 'PAYMENT_SUCCESS_WEBHOOK') !== paid) { req.log.warn({ gid, type, cf: g.value.status }, 'stale cashfree webhook contradicts the order'); return { ok: true }; }
      }

      const amountPaise = rupeesToPaise(data.payment.payment_amount) ?? Number.NaN; // NaN never matches (Invariant 4)
      const event = HANDLED[type as Handled];
      const rail = railOf(data.payment.payment_group);
      const bankRef = data.payment.bank_reference && data.payment.bank_reference !== 'NA' ? data.payment.bank_reference : null;
      const cmd: Command = event === 'PAYMENT_SUCCESS'
        ? { machine: 'payment', id: attemptId, event, actor: 'CASHFREE', facts: await captureFacts(db, attemptId, deps.now()),
            data: { webhook: { amountPaise, cfPaymentId, ...(bankRef ? { utr: bankRef } : {}), ...(rail ? { rail } : {}) } } }
        : { machine: 'payment', id: attemptId, event, actor: 'CASHFREE',
            data: { webhook: { amountPaise, failureReason: (data.payment.payment_message ?? type).slice(0, 200) } } };

      const record = (x: TxCtx) =>
        sql<{ x: number }>`INSERT INTO webhook_events (provider, event_id, event_type) VALUES ('CASHFREE', ${eventId}, ${type})
                           ON CONFLICT DO NOTHING RETURNING 1 AS x`.execute(x.trx);
      let r: ExecResult | 'DUPLICATE';
      try {
        r = await runCommand<'DUPLICATE'>(bridge, db, cmd, async (tx) => ((await record(tx)).rows.length === 0 ? 'DUPLICATE' : undefined));
      } catch (e) {
        // Lock timeouts, version conflicts and the like are thrown on: Cashfree retries and nothing was written.
        if (!isUniqueViolation(e) && !isDeterministicRefusal(e)) throw e;
        // a guard refusal (amount mismatch, wrong state) or a cf_payment_id already on another attempt (audit
        // L208): recorded so Cashfree's retries stop, and logged for the Admin.
        const refusal = isUniqueViolation(e) ? 'CF_PAYMENT_ID_REUSED' : (e as { detail?: unknown }).detail ?? 'INVALID_STATE_TRANSITION';
        req.log.error({ gid, attemptId, type, refusal }, 'cashfree webhook refused');
        const first = await sql`INSERT INTO webhook_events (provider, event_id, event_type) VALUES ('CASHFREE', ${eventId}, ${type}) ON CONFLICT DO NOTHING RETURNING 1`.execute(db);
        // BD-75(c): the customer may have paid and there is no order to show it on. Once per payment, not per retry.
        if (refusal === 'AMOUNT_MISMATCH' && st && first.rows.length === 1) {
          deps.events.publish('PAYMENT_ALERT', { reason: refusal, gateway_order_id: gid, expected_paise: st.amount_paise, received_paise: Number.isNaN(amountPaise) ? null : amountPaise, detected_at: new Date(deps.now()).toISOString() });
        }
        return { ok: true };
      }
      if (r === 'DUPLICATE') return { ok: true };
      if (r.refused) { req.log.warn({ gid, type, refused: r.refused }, 'cashfree webhook refused'); return { ok: true }; }

      // C1:L228-L229 close the attempt on its first failed or dropped try, but Cashfree's hosted page would let the
      // customer try again and we would only refund that money. So the Cashfree order is closed too (owner, BD-78).
      // Best effort after COMMIT: a payment that still arrives is refunded as a late capture (C1:L233).
      if (deps.closeFailedDoorstep && event !== 'PAYMENT_SUCCESS' && st?.purpose === 'DOORSTEP_COD_UPI') {
        const t = await adapters.cashfree.terminateOrder(gid).catch(() => null);
        if (t?.kind !== 'ok') req.log.warn({ gid }, 'failed doorstep payment: Cashfree order not closed');
      }

      // The customer's ngr_order_sess now also names the order (readers join on the checkout session anyway).
      const order = r.transitions.find((t) => t.machine === 'order' && t.from === null)?.id;
      if (order) {
        await sql`UPDATE order_view_sessions SET order_id = ${order}::uuid
                   WHERE order_id IS NULL AND checkout_session_id = (SELECT checkout_session_id FROM payment_attempts WHERE id = ${attemptId}::uuid)`.execute(db)
          .catch((e: unknown) => { req.log.warn({ err: e }, 'order_view_sessions bind failed'); });
      }
      return { ok: true };
    },
  });
}
