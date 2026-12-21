// Payment routes #7–#12 and A-23 (API §4.1 L141–L146; C1 SM1 L176–L183; Slice 2.6b, BD-68).
// #7/#8 prepaid are Class B: Txn 1 = the BD-26 extension FIRST, then the facts and the SM1 command (attempt
// INITIATED, ngr_order_sess minted); the Cashfree call runs with no transaction open; Txn 2 = CF_SESSION_CREATED
// (ok) or CF_CREATE_ERROR (definite failure); an ambiguous call leaves the attempt INITIATED for recon and the
// identical retry reuses it; #8 with a new key resumes it (BD-73). #9/#10 are Class A, #11 Class B (its external call is the sibling terminate). COD needs
// a live ngr_cust_sess bound to the session phone, else a Turnstile token (verified outside any transaction and not
// again for a replay). Caller facts are computed from rows; the executor re-checks everything under lock.
import { sql, type DB, type Kysely } from '@bvr/db';
import {
  AttemptIdParamsSchema, CodBodySchema, CodOtpBodySchema, EmptyBodySchema, MenuVersionBodySchema, CouponCheckBodySchema, normalizeCouponCode, PrepaidBodySchema, SessionIdParamsSchema,
  type CodInitResponse, type DoorstepCheckout, type ErrorCode,
} from '@bvr/contracts';
import {
  checkCoupon, executeCommandInTx, onlineCuts, extendCheckoutForClassB, GatewayError, regenerateStatusToken, runClassB, STORE_OPEN_FOR_CHECKOUT,
  type Command, type ExecResult, type Facts, type PricingBreakdown, type TxCtx,
} from '@bvr/fsm';
import type { Registry } from '../registry.js';
import { claimFor, commandClassA, COOKIE_MAX_AGE_S, resultToHttp, sendOut, type BridgeDeps, type HttpAnswer, type HttpOut } from '../bridge.js';
import { ApiError } from '../plugins/errorHandler.js';
import { clientIp } from '../plugins/clientIp.js';
import type { Adapters } from '../adapters/index.js';
import { CF_ORDER_EXPIRY_MIN } from '../adapters/cashfree.js';
import { codLimits, currentMenuVersion, GST_MODE, lookupCart, priceLines, storeNow, zoneById, zoneFees, type PricedLine } from '../checkout/catalog.js';
import { custSessPhone, mintOrderSess, orderSessCheckout, orderSessMinter } from '../plugins/customerSessions.js';

type Exec = Kysely<DB>;
interface Sess {
  status: string; expired: boolean; zone_id: string | null; menu_version: number; cart_snapshot_json: unknown;
  customer_phone_e164: string | null; total_paise: number | null; discount_paise: number; offer_discount_paise: number;
}
/** What a Class B answer stores: the HTTP answer and the ngr_order_sess row ref for a replay's fresh cookie. */
interface Stored { a: HttpAnswer; ref?: string }

const ERR = (code: ErrorCode, detail?: string): HttpAnswer => resultToHttp({ refused: detail === undefined ? { code } : { code, detail } } as ExecResult, { status: 0, body: null });

export function registerPaymentRoutes(routes: Registry, deps: { db: Kysely<DB>; bridge: BridgeDeps; adapters: Adapters; now: () => number; reconcile: (attemptId: string) => Promise<unknown> }): void {
  const { db, bridge, adapters } = deps;
  const execInTx = bridge.execInTx ?? executeCommandInTx;
  const orderMinter = orderSessMinter(db);

  async function load(x: Exec, sid: string): Promise<Sess | undefined> {
    return (await sql<Sess>`
      SELECT status, expires_at <= now() AS expired, zone_id::text AS zone_id, menu_version, cart_snapshot_json, customer_phone_e164, total_paise, discount_paise, offer_discount_paise
        FROM checkout_sessions WHERE id = ${sid}::uuid`.execute(x)).rows[0];
  }
  async function live(x: Exec, sid: string): Promise<Sess> {
    const s = await load(x, sid);
    if (!s) throw new ApiError('NOT_FOUND');
    if (s.expired || s.status === 'ABANDONED') throw new ApiError('SESSION_EXPIRED');
    return s;
  }
  const lines = (s: Sess): PricedLine[] => (Array.isArray(s.cart_snapshot_json) ? (s.cart_snapshot_json as PricedLine[]) : []);

  /** Stock pre-check that names the variants (PRD §3.3); the machine guard repeats the verdict under lock. */
  async function stock(x: Exec, s: Sess): Promise<void> {
    const look = await lookupCart(x, lines(s).map((l) => ({ variant_id: l.variant_id, qty: l.qty })));
    if (!look.ok) throw new ApiError('ITEM_OUT_OF_STOCK', { details: { unavailable_variant_ids: look.code === 'ITEM_OUT_OF_STOCK' ? look.unavailable : look.unknown } });
  }

  /**
   * Facts and the pricing to freeze for a payment selection (C1:L176, L179; BD-67 b, BD-68). menuAndZoneCurrent:
   * the body's version is the session's, the session's is the live one, and the session zone is still active and
   * was not edited after the boundary check passed (delivery_zones.updated_at vs the PAYMENT_METHOD event).
   */
  async function selection(x: Exec, sid: string, s: Sess, bodyMv: number, couponCode?: string, prepaid = false): Promise<{ facts: Facts; pricing: PricingBreakdown }> {
    await stock(x, s);
    const zone = s.zone_id ? await zoneById(x, s.zone_id) : undefined;
    if (!zone) throw new ApiError('PRICE_OR_ZONE_CHANGED', { details: { reason: 'ZONE_INACTIVE' } });
    // BD-160 g: only online payment carries the dish cuts; a cash price is the menu price
    const cuts = prepaid ? await onlineCuts(x, lines(s), deps.now()) : null;
    const discount = couponCode === undefined || cuts === null ? 0 : (await couponFor(x, sid, s, couponCode, true, cuts)).discountPaise;
    const p = await priceLines(x, lines(s), zoneFees(zone), discount, cuts?.totalPaise ?? 0);
    if (!p.ok) throw new ApiError(p.code, { details: p.details });
    const checked = (await sql<{ zone_ok: boolean }>`
      SELECT (SELECT updated_at FROM delivery_zones WHERE id = ${zone.id}::uuid) <= max(created_at) AS zone_ok
        FROM order_state_events WHERE aggregate = 'checkout' AND aggregate_id = ${sid}::uuid AND from_status = 'ADDRESS_CHECK' AND to_status = 'PAYMENT_METHOD'`.execute(x)).rows[0];
    const fresh = bodyMv === s.menu_version && s.menu_version === (await currentMenuVersion(x)) && checked?.zone_ok === true;
    return { facts: { ...(await baseFacts(x, p.breakdown.total_paise)), menuAndZoneCurrent: fresh }, pricing: p.breakdown };
  }
  /**
   * BD-159: the coupon for this session, or COUPON_NOT_VALID with the reason (and the shortfall for BELOW_MINIMUM).
   * Read without a lock: the SELECT_PREPAID effect checks again with the coupon row locked and reserves the use.
   */
  async function couponFor(x: Exec, sid: string, s: Sess, raw: string, prepaid: boolean, cuts: Awaited<ReturnType<typeof onlineCuts>>): Promise<{ code: string; discountPaise: number }> {
    const code = normalizeCouponCode(raw);
    if (code === null) throw new ApiError('COUPON_NOT_VALID', { details: { reason: 'NOT_FOUND' } });
    const customerId = s.customer_phone_e164 === null ? null
      : (await sql<{ id: string }>`SELECT id::text AS id FROM customers WHERE phone_e164 = ${s.customer_phone_e164}`.execute(x)).rows[0]?.id ?? null;
    const subtotal = lines(s).reduce((sum, l) => sum + l.unit_price_paise * l.qty, 0);
    const v = await checkCoupon(x, { code, sessionId: sid, customerId, subtotalPaise: subtotal, nowMs: deps.now(), prepaid,
      cart: { lines: cuts.plateLines, cuts: cuts.lines, offerPaise: cuts.totalPaise } }); // BD-160 b, c
    if (!v.ok) throw new ApiError('COUPON_NOT_VALID', { details: { reason: v.reason, ...(v.details ?? {}) } });
    return { code: v.code, discountPaise: v.discountPaise };
  }
  /** A-31 (BD-08.17): the price this session would pay online with the code; nothing is held. */
  async function couponPreview(sid: string, raw: string): Promise<{ code: string; discount_paise: number; pricing: PricingBreakdown }> {
    const s = await live(db, sid);
    if (s.status !== 'PAYMENT_METHOD' && s.status !== 'COD_OTP_PENDING') throw new ApiError('COUPON_NOT_VALID', { details: { reason: 'DETAILS_FIRST' } });
    const cuts = await onlineCuts(db, lines(s), deps.now());
    const c = await couponFor(db, sid, s, raw, true, cuts);
    const zone = s.zone_id ? await zoneById(db, s.zone_id) : undefined;
    if (!zone) throw new ApiError('PRICE_OR_ZONE_CHANGED', { details: { reason: 'ZONE_INACTIVE' } });
    const p = await priceLines(db, lines(s), zoneFees(zone), c.discountPaise, cuts.totalPaise);
    if (!p.ok) throw new ApiError(p.code, { details: p.details });
    return { code: c.code, discount_paise: c.discountPaise, pricing: p.breakdown };
  }
  async function baseFacts(x: Exec, totalPaise: number): Promise<Facts> {
    const lim = await codLimits(x);
    return {
      store: (await storeNow(x, deps.now())).state, stockValid: true, gstMode: GST_MODE,
      codAllowedByValue: totalPaise <= lim.maxCodOrderValuePaise, openCodCap: lim.maxOpenCodOrders,
    };
  }
  /** The session's frozen pricing (set by SELECT_PREPAID), for a switch to COD. */
  async function frozenTotal(s: Sess): Promise<number> {
    if (s.total_paise === null) throw new ApiError('INVALID_STATE_TRANSITION', { details: { reason: 'NOT_PRICED' } });
    return s.total_paise;
  }

  async function keyExists(key: string): Promise<boolean> {
    return (await sql`SELECT 1 FROM idempotency_keys WHERE key = ${key} AND expires_at > now()`.execute(db)).rows.length > 0;
  }
  /** RT-07: a COD request needs a live ngr_cust_sess for the session phone, else Turnstile (not re-verified on a replay). */
  async function codGate(req: Parameters<typeof claimFor>[0], s: Sess, token: string | undefined, key: string): Promise<boolean> {
    const phone = await custSessPhone(db, req.cookies['ngr_cust_sess']);
    if (phone !== null && phone === s.customer_phone_e164) return true;
    if (await keyExists(key)) return false; // the claim replays (or refuses) the stored answer
    // fail closed: an unreachable siteverify is a failed check, not a 500
    if (token === undefined || !(await adapters.turnstile.verify(token, clientIp(req)).catch(() => false))) throw new ApiError('TURNSTILE_FAILED');
    return false;
  }

  async function orderAnswer(x: Exec, r: ExecResult): Promise<HttpAnswer> {
    const orderId = r.transitions.find((t) => t.machine === 'order' && t.from === null)?.id;
    if (!orderId) throw new Error('COD selection locked the session without creating an order');
    const o = (await sql<{ display_code: string; status_token: string }>`SELECT display_code, status_token FROM orders WHERE id = ${orderId}::uuid`.execute(x)).rows[0]!;
    const token = regenerateStatusToken(bridge.exec.keys, orderId, o.status_token);
    if (token === null) throw new Error('status token does not match the order');
    return { status: 201, body: { order_id: orderId, display_code: o.display_code, status_token: token } satisfies CodInitResponse };
  }
  /** #9 / #11 answers (API:L143, L145). */
  async function codAnswer(x: Exec, r: ExecResult): Promise<HttpAnswer> {
    if (r.refused || r.respond) return resultToHttp(r, { status: 0, body: null });
    if (r.noop === 'UPI_REQUIRED_FIRST_ORDER') return { status: 200, body: { status: 'UPI_REQUIRED_FIRST_ORDER' } satisfies CodInitResponse };
    if (r.status === 'COD_OTP_PENDING') return { status: 202, body: { status: 'COD_OTP_PENDING' } satisfies CodInitResponse };
    if (r.status === 'LOCKED') return orderAnswer(x, r);
    throw new Error(`unexpected COD result ${r.status}`);
  }
  /** The catalog sentence says ₹1,500; the Admin may have chosen another cash limit, so the real one goes along (BD-133). */
  async function withCashLimit<T>(run: Promise<T>): Promise<T> {
    try {
      return await run;
    } catch (e) {
      if (!(e instanceof GatewayError) || e.code !== 'COD_VALUE_CAP_EXCEEDED') throw e;
      throw new ApiError(e.code, { details: { maximum_paise: (await codLimits(db)).maxCodOrderValuePaise } });
    }
  }
  const fromAnswer = (a: HttpAnswer, replayed: boolean, cookies: HttpOut['cookies'] = []): HttpOut => ({ ...a, replayed, cookies });

  // ---------------------------------------------------------------------------------------------- #7 / #8

  type Intent =
    | { kind: 'answer'; answer: HttpAnswer }
    | { kind: 'create'; attemptId: string; gatewayOrderId: string; amountPaise: number; phone: string; customerId: string; attemptNo: number; cookie: { value: string; ref: string } | null };

  async function attemptIntent(tx: TxCtx, sid: string, attemptId: string, cookie: { value: string; ref: string } | null): Promise<Intent> {
    const a = (await sql<{ gateway_order_id: string; amount_paise: number; phone: string; customer_id: string; n: number }>`
      SELECT pa.gateway_order_id, pa.amount_paise, s.customer_phone_e164 AS phone, c.id::text AS customer_id,
             (SELECT count(*)::int FROM payment_attempts x WHERE x.checkout_session_id = s.id) AS n
        FROM payment_attempts pa JOIN checkout_sessions s ON s.id = pa.checkout_session_id JOIN customers c ON c.phone_e164 = s.customer_phone_e164
       WHERE pa.id = ${attemptId}::uuid AND s.id = ${sid}::uuid`.execute(tx.trx)).rows[0];
    if (!a) throw new Error('attempt vanished inside its own transaction');
    return { kind: 'create', attemptId, gatewayOrderId: a.gateway_order_id, amountPaise: a.amount_paise, phone: a.phone, customerId: a.customer_id, attemptNo: a.n, cookie };
  }

  /** The session's attempt whose create was never confirmed (at most one: uq_one_inflight_checkout_attempt). */
  const unconfirmed = async (tx: TxCtx, sid: string): Promise<string | undefined> =>
    (await sql<{ id: string }>`SELECT id::text AS id FROM payment_attempts WHERE checkout_session_id = ${sid}::uuid AND status = 'INITIATED'
                               ORDER BY created_at DESC, id DESC LIMIT 1`.execute(tx.trx)).rows[0]?.id;
  /**
   * BD-73: the ngr_order_sess of SELECT_PREPAID travels on #7's 201, so a first create that timed out or was refused
   * never delivered it. #8 then carries it, but only while no payment session was ever handed out (no attempt reached
   * PENDING): after that the sid is in the G1 return URL and must not be enough to get an order session.
   */
  async function undeliveredOrderSess(tx: TxCtx, sid: string): Promise<{ value: string; ref: string } | null> {
    const delivered = (await sql`SELECT 1 FROM order_state_events ev JOIN payment_attempts pa ON pa.id = ev.aggregate_id
                                 WHERE ev.aggregate = 'payment' AND ev.to_status = 'PENDING' AND pa.checkout_session_id = ${sid}::uuid LIMIT 1`.execute(tx.trx)).rows.length > 0;
    return delivered ? null : mintOrderSess(tx.trx, sid);
  }

  function prepaidHandler(retry: boolean) {
    return async (req: Parameters<typeof claimFor>[0], reply: Parameters<typeof sendOut>[0]) => {
      const { sid } = SessionIdParamsSchema.parse(req.params);
      const body = retry ? { ...MenuVersionBodySchema.parse(req.body), coupon_code: undefined } : PrepaidBodySchema.parse(req.body);
      const couponCode: string | undefined = body.coupon_code;
      const claim = claimFor(req);
      await live(db, sid);
      let fresh: { value: string } | null = null;
      const res = await runClassB<Intent, unknown>(db, bridge.ports, {
        claim,
        txn1: async (tx, { reclaimed }) => {
          if (reclaimed) { // the identical request's lease went stale: reuse its INITIATED attempt (BD-44d)
            const a = await unconfirmed(tx, sid);
            if (!a) return { kind: 'answer', answer: ERR('VERSION_CONFLICT', 'NO_INITIATED_ATTEMPT') };
            return attemptIntent(tx, sid, a, await undeliveredOrderSess(tx, sid));
          }
          await extendCheckoutForClassB(tx, sid, retry ? 'AWAITING_PAYMENT' : 'PAYMENT_METHOD'); // BD-26: first, before any call
          const s = (await load(tx.trx, sid))!;
          let cmd: Command;
          if (retry) {
            await stock(tx.trx, s);
            const facts = await baseFacts(tx.trx, await frozenTotal(s));
            const open = await unconfirmed(tx, sid);
            if (open) { // BD-73: same order id at Cashfree, so asking again returns the order if it landed and creates it if not
              if (!(STORE_OPEN_FOR_CHECKOUT as readonly string[]).includes(facts.store ?? '')) throw new ApiError('STORE_CLOSED');
              return attemptIntent(tx, sid, open, await undeliveredOrderSess(tx, sid));
            }
            cmd = { machine: 'checkout', id: sid, event: 'RETRY_PREPAID', actor: 'CUSTOMER', facts };
          } else {
            const sel = await selection(tx.trx, sid, s, body.menu_version, couponCode, true);
            const coupon = couponCode === undefined ? {} : { coupon: { code: normalizeCouponCode(couponCode)! } };
            cmd = { machine: 'checkout', id: sid, event: 'SELECT_PREPAID', actor: 'CUSTOMER', facts: sel.facts, data: { pricing: sel.pricing, ...coupon } };
          }
          const r = await execInTx(db, tx, bridge.exec, cmd);
          if (r.refused || r.respond) return { kind: 'answer', answer: resultToHttp(r, { status: 0, body: null }) };
          const attemptId = r.externals.find((e) => e.call === 'CF_CREATE_ORDER')?.id;
          if (!attemptId) throw new Error('prepaid selection created no attempt');
          return attemptIntent(tx, sid, attemptId, r.cookies.includes('ngr_order_sess') ? await mintOrderSess(tx.trx, sid) : await undeliveredOrderSess(tx, sid));
        },
        call: async (i) => {
          if (i.kind === 'answer') return { kind: 'ok', value: null };
          const o = await adapters.cashfree.createOrder({
            gatewayOrderId: i.gatewayOrderId, amountPaise: i.amountPaise, customerId: `c${i.customerId.replaceAll('-', '')}`, phoneE164: i.phone,
            checkoutSessionId: sid, attemptId: i.attemptId,
          });
          // A resumed order Cashfree has already closed can never be paid: fail the attempt so #8 can open the next one.
          return o.kind === 'ok' && (o.value.status === 'EXPIRED' || o.value.status === 'TERMINATED') ? { kind: 'failed', value: o.value } : o;
        },
        txn2: async (tx, i, outcome) => {
          if (i.kind === 'answer') return { code: i.answer.status, body: { a: i.answer } satisfies Stored };
          if (outcome.kind === 'unknown') { // runClassB answers GATEWAY_TIMEOUT_RETRY; recon looks again in 15 s (C1:L226)
            tx.effects.bossJobs.push({ queue: 'cf-recon', data: { attemptId: i.attemptId, step: 0 }, opts: { singletonKey: `recon:${i.attemptId}:0`, startAfter: 15 } });
            return { code: 503, body: null };
          }
          // Another request for the same attempt (a resume, or the original) may have confirmed it during our call.
          tx.locks.claim('checkout_sessions', [sid]);
          await sql`SELECT id FROM checkout_sessions WHERE id = ${sid}::uuid FOR UPDATE`.execute(tx.trx);
          const now = (await sql<{ status: string }>`SELECT status FROM payment_attempts WHERE id = ${i.attemptId}::uuid`.execute(tx.trx)).rows[0]?.status;
          const confirmed = now === 'PENDING' && outcome.kind === 'ok';
          if (now !== 'INITIATED' && !confirmed) { const a = ERR('VERSION_CONFLICT', now); return { code: a.status, body: { a } satisfies Stored }; }
          const ev: Command = outcome.kind === 'ok'
            ? { machine: 'payment', id: i.attemptId, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' }
            : { machine: 'payment', id: i.attemptId, event: 'CF_CREATE_ERROR', actor: 'SYSTEM', facts: { createErrorConfirmed: true } };
          const r = confirmed ? null : await execInTx(db, tx, bridge.exec, ev);
          if (outcome.kind !== 'ok' || r?.refused || r?.respond) {
            const a = r?.refused || r?.respond ? resultToHttp(r, { status: 0, body: null }) : ERR('GATEWAY_TIMEOUT_RETRY');
            return { code: a.status, body: { a } satisfies Stored };
          }
          const cfo = outcome.value as { paymentSessionId: string | null };
          if (!cfo.paymentSessionId) throw new GatewayError('GATEWAY_TIMEOUT_RETRY', { retryAfterS: 2, detail: 'NO_PAYMENT_SESSION' });
          const b = retry
            ? { attempt_id: i.attemptId, gateway_order_id: i.gatewayOrderId, payment_session_id: cfo.paymentSessionId, attempt_no: i.attemptNo }
            : { attempt_id: i.attemptId, gateway_order_id: i.gatewayOrderId, payment_session_id: cfo.paymentSessionId, amount_paise: i.amountPaise };
          if (i.cookie) fresh = { value: i.cookie.value };
          return { code: 201, body: { a: { status: 201, body: b }, ...(i.cookie ? { ref: i.cookie.ref } : {}) } satisfies Stored };
        },
      });
      const st = res.body as Stored;
      let cookies: HttpOut['cookies'] = [];
      if (!res.replayed && fresh) cookies = [{ name: 'ngr_order_sess', value: (fresh as { value: string }).value }];
      if (res.replayed && st.ref) { const v = await orderMinter.remint(st.ref); if (v) cookies = [{ name: 'ngr_order_sess', value: v }]; }
      return sendOut(reply, fromAnswer(st.a, res.replayed, cookies));
    };
  }
  routes.register('A-31', { handler: async (req) => {
    const { sid } = SessionIdParamsSchema.parse(req.params);
    return couponPreview(sid, CouponCheckBodySchema.parse(req.body).code);
  } });
  routes.register(7, { handler: prepaidHandler(false) });
  routes.register(8, { handler: prepaidHandler(true) });

  // ---------------------------------------------------------------------------------------------- #9

  const sessionPhone = async (req: Parameters<typeof claimFor>[0]): Promise<string | null> => {
    const p = SessionIdParamsSchema.safeParse(req.params);
    if (!p.success) return null;
    return (await sql<{ phone: string | null }>`SELECT customer_phone_e164 AS phone FROM checkout_sessions WHERE id = ${p.data.sid}::uuid`.execute(db)).rows[0]?.phone ?? null;
  };

  routes.register(9, { phoneOf: sessionPhone, handler: async (req, reply) => {
    const { sid } = SessionIdParamsSchema.parse(req.params);
    const body = CodBodySchema.parse(req.body);
    const claim = claimFor(req);
    const s = await live(db, sid);
    const bound = await codGate(req, s, body.turnstile_token, claim.key);
    let cmd: Command;
    if (await keyExists(claim.key)) cmd = { machine: 'checkout', id: sid, event: bound ? 'SELECT_COD_VERIFIED' : 'SELECT_COD_UNVERIFIED', actor: 'CUSTOMER' }; // replays
    else if (bound) {
      const sel = await selection(db, sid, s, body.menu_version);
      cmd = { machine: 'checkout', id: sid, event: 'SELECT_COD_VERIFIED', actor: 'CUSTOMER', facts: { ...sel.facts, custSessionBound: true }, data: { pricing: sel.pricing } };
    } else {
      const sel = await selection(db, sid, s, body.menu_version);
      cmd = { machine: 'checkout', id: sid, event: 'SELECT_COD_UNVERIFIED', actor: 'CUSTOMER', facts: { ...sel.facts, custSessionBound: false } };
    }
    const out = await withCashLimit(commandClassA(bridge, claim, cmd, async (r, x) => {
      const a = await codAnswer(x as Exec, r);
      if ('error' in a) throw new Error('codAnswer: refusals are answered by the bridge');
      return a;
    }));
    return sendOut(reply, out);
  } });

  // ---------------------------------------------------------------------------------------------- #10

  routes.register(10, { handler: async (req, reply) => {
    const { sid } = SessionIdParamsSchema.parse(req.params);
    const { otp } = CodOtpBodySchema.parse(req.body);
    const claim = claimFor(req);
    const s = await live(db, sid);
    let cmd: Command = { machine: 'checkout', id: sid, event: 'VERIFY_COD_OTP', actor: 'CUSTOMER', data: { otp } };
    if (!(await keyExists(claim.key))) {
      // C1:L187: a menu or zone change since the OTP was sent is 409 before LOCKED, never an order at a price not shown.
      // selection() checks the session's menu version against the live one (#10 has no body version) and the zone.
      const sel = await selection(db, sid, s, s.menu_version);
      if (sel.facts.menuAndZoneCurrent !== true) throw new ApiError('PRICE_OR_ZONE_CHANGED');
      cmd = { ...cmd, facts: sel.facts, data: { otp, pricing: sel.pricing } };
    }
    const out = await withCashLimit(commandClassA(bridge, claim, cmd, async (r, x) => {
      const a = await orderAnswer(x as Exec, r);
      return a as { status: number; body: unknown };
    }));
    return sendOut(reply, out);
  } });

  // ---------------------------------------------------------------------------------------------- #11

  routes.register(11, { handler: async (req, reply) => {
    const { sid } = SessionIdParamsSchema.parse(req.params);
    const body = CodBodySchema.parse(req.body);
    const claim = claimFor(req);
    const s = await live(db, sid);
    const bound = await codGate(req, s, body.turnstile_token, claim.key);
    const res = await withCashLimit(runClassB<{ answer: HttpAnswer; terminate: string[] }, unknown>(db, bridge.ports, {
      claim,
      txn1: async (tx, { reclaimed }) => {
        const cur = (await load(tx.trx, sid))!;
        if (reclaimed) { // the switch committed in the first Txn 1; answer from the session as it stands
          if (cur.status === 'COD_OTP_PENDING') return { answer: { status: 202, body: { status: 'COD_OTP_PENDING' } }, terminate: [] };
          const o = (await sql<{ id: string }>`SELECT id::text AS id FROM orders WHERE checkout_session_id = ${sid}::uuid`.execute(tx.trx)).rows[0];
          if (cur.status === 'LOCKED' && o) return { answer: await orderAnswer(tx.trx, { transitions: [{ machine: 'order', id: o.id, from: null, to: 'ORDER_PLACED' }] } as unknown as ExecResult), terminate: [] };
          return { answer: ERR('VERSION_CONFLICT', cur.status), terminate: [] };
        }
        await stock(tx.trx, cur);
        // BD-159 c, BD-160 g: the frozen price holds a coupon or dish offers, and those are for online payment only
        if (cur.discount_paise > 0 || cur.offer_discount_paise > 0) throw new ApiError('COUPON_NOT_VALID', { details: { reason: 'ONLINE_ONLY' } });
        const facts: Facts = { ...(await baseFacts(tx.trx, await frozenTotal(cur))), custSessionBound: bound };
        const r = await execInTx(db, tx, bridge.exec, { machine: 'checkout', id: sid, event: bound ? 'SWITCH_TO_COD_VERIFIED' : 'SWITCH_TO_COD_UNVERIFIED', actor: 'CUSTOMER', facts });
        const ids = r.externals.filter((e) => e.call === 'CF_TERMINATE').map((e) => e.id);
        const gids = ids.length === 0 ? [] : (await sql<{ g: string }>`SELECT gateway_order_id AS g FROM payment_attempts WHERE id = ANY(${ids}::uuid[])`.execute(tx.trx)).rows.map((x) => x.g);
        return { answer: await codAnswer(tx.trx, r), terminate: gids };
      },
      // Best effort: a sibling left TERMINATION_PENDING is watched by recon and a late capture is refunded (C1:L231, L233).
      call: async (i) => {
        for (const g of i.terminate) await adapters.cashfree.terminateOrder(g).catch(() => undefined);
        return { kind: 'ok', value: null };
      },
      txn2: async (_tx, i) => ({ code: i.answer.status, body: { a: i.answer } satisfies Stored }),
    }));
    return sendOut(reply, fromAnswer((res.body as Stored).a, res.replayed));
  } });

  // ---------------------------------------------------------------------------------------------- #12

  const OPEN_ATTEMPT = new Set(['INITIATED', 'PENDING', 'TERMINATION_PENDING']);
  routes.register(12, { handler: async (req) => {
    const { attemptId } = AttemptIdParamsSchema.parse(req.params);
    EmptyBodySchema.parse(req.body ?? {});
    let mine: string | null = null;
    if (!req.staff) {
      mine = await orderSessCheckout(db, req.cookies['ngr_order_sess']);
      if (mine === null) throw new ApiError('UNAUTHENTICATED');
    }
    const a = (await sql<{ status: string; checkout_session_id: string | null; order_id: string | null }>`
      SELECT status, checkout_session_id::text AS checkout_session_id, order_id::text AS order_id FROM payment_attempts WHERE id = ${attemptId}::uuid`.execute(db)).rows[0];
    if (!a || (mine !== null && a.checkout_session_id !== mine)) throw new ApiError('NOT_FOUND'); // IDOR: another session's attempt does not exist for you
    // Live sync (BD-69): only after ownership, only for an open attempt; a Cashfree failure falls back to the DB answer.
    if (OPEN_ATTEMPT.has(a.status)) {
      await deps.reconcile(attemptId).catch((e: unknown) => { req.log.warn({ err: e, attemptId }, 'poll-cashfree sync failed'); });
      const now = (await sql<{ status: string; order_id: string | null }>`SELECT status, order_id::text AS order_id FROM payment_attempts WHERE id = ${attemptId}::uuid`.execute(db)).rows[0]!;
      a.status = now.status;
      a.order_id = now.order_id;
    }
    const o = (await sql<{ id: string; status_token: string }>`
      SELECT id::text AS id, status_token FROM orders
       WHERE id = ${a.order_id}::uuid OR (${a.checkout_session_id}::uuid IS NOT NULL AND checkout_session_id = ${a.checkout_session_id}::uuid)
       LIMIT 1`.execute(db)).rows[0];
    const token = o ? regenerateStatusToken(bridge.exec.keys, o.id, o.status_token) : null;
    return { attempt_status: a.status, ...(o && token ? { order_id: o.id, status_token: token } : {}) };
  } });

  // --------------------------------------------------------------------------------------------- A-23

  // The customer's page behind a hosted doorstep QR (BD-78), also Cashfree's return page. Public: whoever holds the QR
  // may pay that order, and learns only the amount. Anything that is not a doorstep QR somebody was shown is a 404.
  // Cashfree is asked each time because we never store a payment session; only an attempt still PENDING costs a call.
  routes.register('A-23', { handler: async (req, reply): Promise<DoorstepCheckout> => {
    void reply.header('cache-control', 'no-store');
    const { attemptId } = AttemptIdParamsSchema.parse(req.params);
    const read = async () => (await sql<{ status: string; gid: string; amount: number }>`
      SELECT status, gateway_order_id AS gid, amount_paise AS amount FROM payment_attempts
       WHERE id = ${attemptId}::uuid AND purpose = 'DOORSTEP_COD_UPI' AND status <> 'INITIATED'`.execute(db)).rows[0];
    let a = await read();
    if (!a) throw new ApiError('NOT_FOUND');
    if (a.status === 'PENDING') {
      const o = await adapters.cashfree.getOrder(a.gid);
      if (o.kind !== 'ok' || (o.value.status === 'ACTIVE' && o.value.paymentSessionId === null)) throw new ApiError('GATEWAY_TIMEOUT_RETRY', { retryAfterS: 2 });
      if (o.value.status === 'ACTIVE') {
        return { status: 'OPEN', payment_session_id: o.value.paymentSessionId!, amount_paise: a.amount, expires_at: o.value.expiresAt ?? new Date(deps.now() + CF_ORDER_EXPIRY_MIN.doorstep * 60_000).toISOString() };
      }
      if (o.value.status !== 'PAID') return { status: 'CLOSED' };
      await deps.reconcile(attemptId); // back from paying, before the webhook: settle it now
      a = (await read())!;
      if (a.status === 'PENDING') throw new ApiError('GATEWAY_TIMEOUT_RETRY', { retryAfterS: 2 }); // paid but not readable yet
    }
    return { status: a.status === 'CAPTURED' ? 'PAID' : 'CLOSED' };
  } });
}

export { COOKIE_MAX_AGE_S };
