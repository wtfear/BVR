// Cashfree PG adapter (C2 §7.2 L502-L505; C1:L431; RT-14; G1; BD-65). Shapes: Cashfree PG API reference,
// x-api-version 2026-01-01 (read 2026-12-11). Outcomes feed runClassB: ok / failed / unknown. A 200 whose body we
// cannot read is `unknown`, never `ok`: money decisions only follow a state we understood.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PAYMENT_TIMERS, type ExternalOutcome } from '@bvr/fsm';
import type { PaymentRail } from '@bvr/contracts';
import { callJson, isObj, str, transient, type HttpDeps } from './http.js';

export const CF_MIN_ORDER_PAISE = 100; //       Cashfree: order_amount minimum 1 (rupee)
export const CF_MAX_ORDER_PAISE = 500_000; //   RT-14: max_order_value_paise
export const CF_ORDER_STATUSES = ['ACTIVE', 'PAID', 'EXPIRED', 'TERMINATED', 'TERMINATION_REQUESTED'] as const;
export type CfOrderStatus = (typeof CF_ORDER_STATUSES)[number];

export interface CfOrder { cfOrderId: string | null; orderId: string; status: CfOrderStatus; paymentSessionId: string | null; /** ISO 8601, when Cashfree named it. */ expiresAt?: string }
export interface CfUpiQr { /** PNG data URL. */ qrPayload: string }
export interface CfRefund { cfRefundId: string | null; refundId: string; status: string | null; duplicate: boolean }
export const CF_REFUND_STATUSES = ['SUCCESS', 'PENDING', 'PENDING_APPROVAL', 'CANCELLED', 'ONHOLD', 'REJECTED'] as const;
export type CfRefundStatus = (typeof CF_REFUND_STATUSES)[number];
/** GET /pg/orders/{id}/refunds/{refund_id}, reduced to what the refund worker needs. */
export interface CfRefundState { refundId: string; cfRefundId: string | null; status: CfRefundStatus; arn: string | null }
export interface CfFailure { status: number; code: string | null }
/** One entry of GET /pg/orders/{id}/payments (PaymentEntity), reduced to what recon needs. */
export interface CfPayment { cfPaymentId: string; status: string; amountPaise: number; bankReference: string | null; group: string | null }

export interface CreateOrderInput {
  gatewayOrderId: string;
  amountPaise: number;
  /** Cashfree customer_id: alphanumeric, 3-50. */
  customerId: string;
  phoneE164: string;
  /** Checkout orders carry the G1 return URL; a doorstep order has none unless `returnUrl` names its page (BD-78). */
  checkoutSessionId: string | null;
  attemptId: string;
  returnUrl?: string;
}
export interface RefundInput { gatewayOrderId: string; refundId: string; amountPaise: number; speed: 'STANDARD' | 'INSTANT'; note: string }

export interface CashfreePort {
  createOrder(i: CreateOrderInput): Promise<ExternalOutcome<CfOrder>>;
  terminateOrder(gatewayOrderId: string): Promise<ExternalOutcome<CfOrder>>;
  getOrder(gatewayOrderId: string): Promise<ExternalOutcome<CfOrder>>;
  getPayments(gatewayOrderId: string): Promise<ExternalOutcome<CfPayment[]>>;
  createRefund(i: RefundInput): Promise<ExternalOutcome<CfRefund>>;
  getRefund(gatewayOrderId: string, refundId: string): Promise<ExternalOutcome<CfRefundState>>;
  /** Order Pay, channel qrcode: one dynamic UPI QR for the order (BD-77). Needs server-to-server access on the account. */
  createUpiQr(paymentSessionId: string): Promise<ExternalOutcome<CfUpiQr>>;
}

/**
 * Minutes a customer may start paying, counted from the call (C1:L225, C2:L504 as amended by BD-109). The BD-75
 * sandbox check found Cashfree refuses 15 min or less, so both purposes get 16. Shorter than the attempt's own
 * expires_at (28 min) on purpose: that 12-minute buffer lets a payment begun in the last minute still arrive as CAPTURED.
 */
export const CF_ORDER_EXPIRY_MIN = { checkout: PAYMENT_TIMERS.cfOrderExpiryMin, doorstep: PAYMENT_TIMERS.cfOrderExpiryMin } as const;
/** Rounded up to the whole second the wire format carries, so the window is never shorter than promised. */
const orderExpiry = (i: CreateOrderInput, nowMs: number) =>
  istIso(new Date(Math.ceil((nowMs + (i.checkoutSessionId === null ? CF_ORDER_EXPIRY_MIN.doorstep : CF_ORDER_EXPIRY_MIN.checkout) * 60_000) / 1000) * 1000));

export interface CashfreeConfig {
  env: 'sandbox' | 'production';
  apiVersion: string;
  clientId: string;
  clientSecret: string;
  appOrigin: string;
}

// ------------------------------------------------------------------------------------------------ pure helpers

/** Integer paise → a JSON number literal with exactly two decimals, built from digits (no float division). */
export function paiseToRupeesLiteral(p: number): string {
  if (!Number.isSafeInteger(p) || p < 0) throw new RangeError('paise must be a non-negative integer');
  return `${Math.floor(p / 100)}.${String(p % 100).padStart(2, '0')}`;
}

/**
 * A Cashfree rupee amount (JSON number, at most two decimals) → integer paise, from its decimal text so no float
 * multiplication rounds it (Invariant 4). Anything else (more decimals, negative, exponent, non-number) → null.
 */
export function rupeesToPaise(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(v));
  if (!m) return null;
  const p = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(p) ? p : null;
}

/** Cashfree payment_group → PAYMENT_RAILS; an unlisted group leaves the rail unknown (null). */
export function railOf(group: string | null | undefined): PaymentRail | null {
  if (!group) return null;
  if (group === 'upi' || group.startsWith('upi_') || group.endsWith('_upi')) return group === 'upi_credit_card' ? 'CARD' : 'UPI';
  if (/(^|_)card($|_)|_emi$/.test(group) || group === 'credit_card' || group === 'debit_card' || group === 'prepaid_card') return 'CARD';
  if (group === 'net_banking') return 'NETBANKING';
  if (group === 'wallet' || group === 'paypal' || group === 'pay_later') return 'WALLET';
  return null;
}

const REFUND_ID_RE = /^rf_([0-9a-f]{32})$/;
/** Cashfree's x-idempotency-key is UUID-format; refund_id is 'rf_' + the attempt id hex (ledgers.ts:102). */
export function refundIdempotencyKey(refundId: string): string {
  const m = REFUND_ID_RE.exec(refundId);
  if (!m) throw new Error('refund_id must be rf_ + 32 hex digits');
  const h = m[1]!;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** ISO 8601 in IST with an explicit offset. India has had no DST since 1945, so +05:30 is exact. */
export function istIso(d: Date): string {
  return `${new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 19)}+05:30`;
}

const ORDER_ID_RE = /^[A-Za-z0-9_-]{3,45}$/;
const CUSTOMER_ID_RE = /^[A-Za-z0-9]{3,50}$/;
const IN_MOBILE_RE = /^\+91([6-9]\d{9})$/;
const AMOUNT = '"__bvr_amount__"';

/** JSON text with one numeric amount field written as an exact decimal literal. */
function withAmount(obj: Record<string, unknown>, field: string, paise: number): string {
  const s = JSON.stringify({ ...obj, [field]: '__bvr_amount__' });
  const parts = s.split(AMOUNT);
  if (parts.length !== 2) throw new Error('amount placeholder collision');
  return parts.join(paiseToRupeesLiteral(paise));
}

const OrderSchema = z.object({
  cf_order_id: z.union([z.string(), z.number()]).nullish(),
  order_id: z.string().min(1),
  order_status: z.enum(CF_ORDER_STATUSES),
  payment_session_id: z.string().nullish(),
  order_expiry_time: z.string().nullish(),
});
const toOrder = (json: unknown): CfOrder | null => {
  const r = OrderSchema.safeParse(json);
  if (!r.success) return null;
  const expiry = Date.parse(r.data.order_expiry_time ?? '');
  return { cfOrderId: r.data.cf_order_id == null ? null : String(r.data.cf_order_id), orderId: r.data.order_id, status: r.data.order_status, paymentSessionId: r.data.payment_session_id ?? null,
    ...(Number.isNaN(expiry) ? {} : { expiresAt: new Date(expiry).toISOString() }) };
};
const PaymentSchema = z.object({
  cf_payment_id: z.union([z.string().min(1), z.number().int()]),
  payment_status: z.string().min(1),
  payment_amount: z.number(),
  bank_reference: z.string().nullish(),
  payment_group: z.string().nullish(),
});
/** Every entry must parse: a partly understood payment list is not a basis for a money decision. */
const toPayments = (json: unknown): CfPayment[] | null => {
  const r = z.array(PaymentSchema).safeParse(json);
  if (!r.success) return null;
  const out: CfPayment[] = [];
  for (const p of r.data) {
    const amountPaise = rupeesToPaise(p.payment_amount);
    if (amountPaise === null) return null;
    out.push({ cfPaymentId: String(p.cf_payment_id), status: p.payment_status, amountPaise, bankReference: p.bank_reference && p.bank_reference !== 'NA' ? p.bank_reference : null, group: p.payment_group ?? null });
  }
  return out;
};
const RefundSchema = z.object({
  refund_id: z.string().min(1), refund_status: z.enum(CF_REFUND_STATUSES), cf_refund_id: z.union([z.string(), z.number().int()]).nullish(), refund_arn: z.string().nullish(),
});
const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const QrSchema = z.object({ data: z.object({ payload: z.object({ qrcode: z.string().max(200_000).regex(PNG_DATA_URL) }) }) });
const failure = (status: number, json: unknown): ExternalOutcome<never> => ({ kind: 'failed', value: { status, code: isObj(json) ? str(json.code) : null } satisfies CfFailure });

// ------------------------------------------------------------------------------------------------ real adapter

export function createCashfree(c: CashfreeConfig, deps: HttpDeps & { now?: () => number } = {}): CashfreePort {
  const base = c.env === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg';
  const headers = (): Record<string, string> => ({ 'x-api-version': c.apiVersion, 'x-client-id': c.clientId, 'x-client-secret': c.clientSecret, accept: 'application/json' });
  const orderUrl = (id: string) => {
    if (!ORDER_ID_RE.test(id)) throw new Error('gateway order id has characters Cashfree does not accept');
    return `${base}/orders/${id}`;
  };

  async function getOrder(id: string): Promise<ExternalOutcome<CfOrder>> {
    const r = await callJson(orderUrl(id), { method: 'GET', headers: headers() }, deps);
    if (!r || transient(r.status)) return { kind: 'unknown' };
    if (r.status >= 200 && r.status < 300) { const o = toOrder(r.json); return o ? { kind: 'ok', value: o } : { kind: 'unknown' }; }
    return failure(r.status, r.json);
  }

  /** After a 409 / 4xx the order's live state decides; if GET is not conclusive, the outcome is unknown. */
  async function resolveByGet(id: string, onMiss: ExternalOutcome<CfOrder>): Promise<ExternalOutcome<CfOrder>> {
    const g = await getOrder(id);
    return g.kind === 'ok' ? g : g.kind === 'unknown' ? g : onMiss;
  }

  return {
    async getPayments(id) {
      const r = await callJson(`${orderUrl(id)}/payments`, { method: 'GET', headers: headers() }, deps);
      if (!r || transient(r.status)) return { kind: 'unknown' };
      if (r.status >= 200 && r.status < 300) { const p = toPayments(r.json); return p ? { kind: 'ok', value: p } : { kind: 'unknown' }; }
      return failure(r.status, r.json);
    },
    async createOrder(i) {
      if (!Number.isSafeInteger(i.amountPaise) || i.amountPaise < CF_MIN_ORDER_PAISE || i.amountPaise > CF_MAX_ORDER_PAISE) throw new RangeError('order amount outside 1-5000 rupees (RT-14)');
      if (!ORDER_ID_RE.test(i.gatewayOrderId)) throw new Error('gateway order id has characters Cashfree does not accept');
      if (!CUSTOMER_ID_RE.test(i.customerId)) throw new Error('customer_id must be 3-50 alphanumerics');
      const phone = IN_MOBILE_RE.exec(i.phoneE164)?.[1];
      if (!phone) throw new Error('customer phone must be an Indian mobile in E.164');
      const meta: Record<string, string> = { payment_methods: 'upi' }; // RT-14: UPI only
      // G1 (DX:L17): the WebView-safe return page; Cashfree allows 250 characters.
      const back = i.checkoutSessionId !== null ? `${c.appOrigin}/order/return?sid=${encodeURIComponent(i.checkoutSessionId)}&aid=${encodeURIComponent(i.attemptId)}` : i.returnUrl;
      if (back !== undefined) {
        if (back.length > 250) throw new Error('return_url longer than 250 characters');
        meta.return_url = back;
      }
      const body = withAmount({
        order_id: i.gatewayOrderId, order_currency: 'INR',
        customer_details: { customer_id: i.customerId, customer_phone: phone },
        order_meta: meta.return_url === undefined ? meta : { return_url: meta.return_url, payment_methods: meta.payment_methods },
        order_expiry_time: orderExpiry(i, (deps.now ?? Date.now)()),
      }, 'order_amount', i.amountPaise);
      const r = await callJson(`${base}/orders`, { method: 'POST', headers: headers(), body }, deps);
      if (!r || transient(r.status)) return { kind: 'unknown' };
      if (r.status >= 200 && r.status < 300) { const o = toOrder(r.json); return o ? { kind: 'ok', value: o } : { kind: 'unknown' }; }
      if (r.status === 409) return resolveByGet(i.gatewayOrderId, failure(r.status, r.json)); // order_already_exists: a retry
      return failure(r.status, r.json);
    },

    async terminateOrder(id) {
      const r = await callJson(orderUrl(id), { method: 'PATCH', headers: headers(), body: JSON.stringify({ order_status: 'TERMINATED' }) }, deps);
      if (!r || transient(r.status)) return { kind: 'unknown' };
      if (r.status >= 200 && r.status < 300) { const o = toOrder(r.json); return o ? { kind: 'ok', value: o } : { kind: 'unknown' }; }
      // Cashfree does not document the answer for a PAID (or already terminated) order: ask for the live state.
      return resolveByGet(id, failure(r.status, r.json));
    },

    getOrder,

    async createUpiQr(paymentSessionId) {
      // the payment session is the credential of this call: the client id and secret are not sent
      const r = await callJson(`${base}/orders/sessions`, { method: 'POST', headers: { 'x-api-version': c.apiVersion, accept: 'application/json' },
        body: JSON.stringify({ payment_session_id: paymentSessionId, payment_method: { upi: { channel: 'qrcode' } } }) }, deps);
      if (!r || transient(r.status)) return { kind: 'unknown' };
      if (r.status < 200 || r.status >= 300) return failure(r.status, r.json);
      const q = QrSchema.safeParse(r.json);
      return q.success ? { kind: 'ok', value: { qrPayload: q.data.data.payload.qrcode } } : { kind: 'unknown' };
    },

    async createRefund(i) {
      if (!Number.isSafeInteger(i.amountPaise) || i.amountPaise < 1) throw new RangeError('refund amount must be positive paise');
      const key = refundIdempotencyKey(i.refundId);
      const note = i.note.length < 3 ? 'Refund' : i.note.slice(0, 100); // Cashfree: refund_note 3-100
      const body = withAmount({ refund_id: i.refundId, refund_speed: i.speed, refund_note: note }, 'refund_amount', i.amountPaise);
      const r = await callJson(`${orderUrl(i.gatewayOrderId)}/refunds`, { method: 'POST', headers: { ...headers(), 'x-idempotency-key': key }, body }, deps);
      if (!r || transient(r.status)) return { kind: 'unknown' };
      if (r.status === 409) return { kind: 'ok', value: { cfRefundId: null, refundId: i.refundId, status: null, duplicate: true } }; // C2:L497
      if (r.status >= 200 && r.status < 300 && isObj(r.json) && r.json.refund_id === i.refundId) {
        const cfId = r.json.cf_refund_id;
        return { kind: 'ok', value: { cfRefundId: cfId == null ? null : String(cfId as string | number), refundId: i.refundId, status: str(r.json.refund_status), duplicate: false } };
      }
      if (r.status >= 200 && r.status < 300) return { kind: 'unknown' };
      return failure(r.status, r.json);
    },

    async getRefund(gatewayOrderId, refundId) {
      refundIdempotencyKey(refundId); // our own id format only: it becomes part of the path
      const r = await callJson(`${orderUrl(gatewayOrderId)}/refunds/${refundId}`, { method: 'GET', headers: headers() }, deps);
      if (!r || transient(r.status)) return { kind: 'unknown' };
      if (r.status < 200 || r.status >= 300) return failure(r.status, r.json);
      const p = RefundSchema.safeParse(r.json);
      if (!p.success || p.data.refund_id !== refundId) return { kind: 'unknown' };
      return { kind: 'ok', value: { refundId, cfRefundId: p.data.cf_refund_id == null ? null : String(p.data.cf_refund_id), status: p.data.refund_status, arn: p.data.refund_arn || null } };
    },
  };
}

// ------------------------------------------------------------------------------------------------ mock (dev)

type Op = keyof CashfreePort;

/** CASHFREE_ADAPTER=mock (DX:L104). In-memory, deterministic; `markPaid` and `next` drive tests and dev. */
export class MockCashfree implements CashfreePort {
  private readonly orders = new Map<string, CfOrder>();
  private readonly amounts = new Map<string, number>();
  private readonly paid = new Map<string, CfPayment>();
  private readonly refunds = new Map<string, CfRefundState>();
  private readonly scripted: Partial<Record<Op, Array<ExternalOutcome<unknown>>>> = {};

  next(op: Op, outcome: ExternalOutcome<unknown>): void { (this.scripted[op] ??= []).push(outcome); }
  /** The order turns PAID with one SUCCESS UPI payment (of the order amount unless given). */
  markPaid(gatewayOrderId: string, amountPaise?: number): void {
    const o = this.orders.get(gatewayOrderId);
    if (!o) return;
    o.status = 'PAID';
    this.paid.set(gatewayOrderId, { cfPaymentId: `mockpay${this.paid.size + 1}${gatewayOrderId.slice(3, 9)}`, status: 'SUCCESS',
      amountPaise: amountPaise ?? this.amounts.get(gatewayOrderId) ?? 0, bankReference: `41${String(this.paid.size + 1).padStart(10, '0')}`, group: 'upi' });
  }
  setStatus(gatewayOrderId: string, status: CfOrderStatus): void { const o = this.orders.get(gatewayOrderId); if (o) o.status = status; }
  setRefundStatus(refundId: string, status: CfRefundStatus): void {
    const r = this.refunds.get(refundId);
    if (r) Object.assign(r, { status, arn: status === 'SUCCESS' ? `mockarn${refundId.slice(-8)}` : null });
  }
  /** Cashfree never received the create (an ambiguous create that did not land). */
  forget(gatewayOrderId: string): void { this.orders.delete(gatewayOrderId); this.paid.delete(gatewayOrderId); }

  private take<R>(op: Op): ExternalOutcome<R> | undefined { return this.scripted[op]?.shift() as ExternalOutcome<R> | undefined; }

  async createOrder(i: CreateOrderInput): Promise<ExternalOutcome<CfOrder>> {
    const s = this.take<CfOrder>('createOrder'); if (s) return s;
    if (!Number.isSafeInteger(i.amountPaise) || i.amountPaise < CF_MIN_ORDER_PAISE || i.amountPaise > CF_MAX_ORDER_PAISE) throw new RangeError('order amount outside 1-5000 rupees (RT-14)');
    let o = this.orders.get(i.gatewayOrderId);
    if (!o) { o = { cfOrderId: `mock_${this.orders.size + 1}`, orderId: i.gatewayOrderId, status: 'ACTIVE', paymentSessionId: `session_mock_${i.gatewayOrderId}`,
      expiresAt: new Date(Date.now() + (i.checkoutSessionId === null ? CF_ORDER_EXPIRY_MIN.doorstep : CF_ORDER_EXPIRY_MIN.checkout) * 60_000).toISOString() }; this.orders.set(i.gatewayOrderId, o); this.amounts.set(i.gatewayOrderId, i.amountPaise); }
    return { kind: 'ok', value: { ...o } };
  }
  async createUpiQr(paymentSessionId: string): Promise<ExternalOutcome<CfUpiQr>> {
    const s = this.take<CfUpiQr>('createUpiQr'); if (s) return s;
    const o = [...this.orders.values()].find((x) => x.paymentSessionId === paymentSessionId);
    if (o?.status !== 'ACTIVE') return { kind: 'failed', value: { status: 400, code: 'order_inactive' } };
    return { kind: 'ok', value: { qrPayload: `data:image/png;base64,${Buffer.from(`mock ${o.orderId}`).toString('base64')}` } };
  }
  async terminateOrder(id: string): Promise<ExternalOutcome<CfOrder>> {
    const s = this.take<CfOrder>('terminateOrder'); if (s) return s;
    const o = this.orders.get(id);
    if (!o) return { kind: 'failed', value: { status: 404, code: 'order_not_found' } };
    if (o.status === 'ACTIVE') o.status = 'TERMINATED';
    return { kind: 'ok', value: { ...o } };
  }
  async getOrder(id: string): Promise<ExternalOutcome<CfOrder>> {
    const s = this.take<CfOrder>('getOrder'); if (s) return s;
    const o = this.orders.get(id);
    return o ? { kind: 'ok', value: { ...o } } : { kind: 'failed', value: { status: 404, code: 'order_not_found' } };
  }
  async getPayments(id: string): Promise<ExternalOutcome<CfPayment[]>> {
    const s = this.take<CfPayment[]>('getPayments'); if (s) return s;
    if (!this.orders.has(id)) return { kind: 'failed', value: { status: 404, code: 'order_not_found' } };
    const p = this.paid.get(id);
    return { kind: 'ok', value: p ? [{ ...p }] : [] };
  }
  async createRefund(i: RefundInput): Promise<ExternalOutcome<CfRefund>> {
    const s = this.take<CfRefund>('createRefund'); if (s) return s;
    refundIdempotencyKey(i.refundId);
    if (this.refunds.has(i.refundId)) return { kind: 'ok', value: { cfRefundId: null, refundId: i.refundId, status: null, duplicate: true } };
    const cfRefundId = `mock_rf_${randomUUID()}`; // UNIQUE in refund_ledger: a counter would repeat after a restart
    this.refunds.set(i.refundId, { refundId: i.refundId, cfRefundId, status: 'PENDING', arn: null });
    return { kind: 'ok', value: { cfRefundId, refundId: i.refundId, status: 'PENDING', duplicate: false } };
  }
  async getRefund(_gatewayOrderId: string, refundId: string): Promise<ExternalOutcome<CfRefundState>> {
    const s = this.take<CfRefundState>('getRefund'); if (s) return s;
    const r = this.refunds.get(refundId);
    return r ? { kind: 'ok', value: { ...r } } : { kind: 'failed', value: { status: 404, code: 'refund_not_found' } };
  }
}
