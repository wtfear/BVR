// Cashfree PG adapter (C2 §7.2 L502-L505; C1:L431; RT-14; G1; BD-65). Shapes: Cashfree PG API reference,
// x-api-version 2026-01-01 (read 2026-12-11). Outcomes feed runClassB: ok / failed / unknown. A 200 whose body we
// cannot read is `unknown`, never `ok`: money decisions only follow a state we understood.
import { z } from 'zod';
import type { ExternalOutcome } from '@bvr/fsm';
import { callJson, isObj, str, transient, type HttpDeps } from './http.js';

export const CF_MIN_ORDER_PAISE = 100; //       Cashfree: order_amount minimum 1 (rupee)
export const CF_MAX_ORDER_PAISE = 500_000; //   RT-14: max_order_value_paise
export const CF_ORDER_STATUSES = ['ACTIVE', 'PAID', 'EXPIRED', 'TERMINATED', 'TERMINATION_REQUESTED'] as const;
export type CfOrderStatus = (typeof CF_ORDER_STATUSES)[number];

export interface CfOrder { cfOrderId: string | null; orderId: string; status: CfOrderStatus; paymentSessionId: string | null }
export interface CfRefund { cfRefundId: string | null; refundId: string; status: string | null; duplicate: boolean }
export interface CfFailure { status: number; code: string | null }

export interface CreateOrderInput {
  gatewayOrderId: string;
  amountPaise: number;
  /** Cashfree customer_id: alphanumeric, 3-50. */
  customerId: string;
  phoneE164: string;
  /** Checkout orders carry the G1 return URL; doorstep (rider QR) orders have none. */
  checkoutSessionId: string | null;
  attemptId: string;
  expiresAt: Date;
}
export interface RefundInput { gatewayOrderId: string; refundId: string; amountPaise: number; speed: 'STANDARD' | 'INSTANT'; note: string }

export interface CashfreePort {
  createOrder(i: CreateOrderInput): Promise<ExternalOutcome<CfOrder>>;
  terminateOrder(gatewayOrderId: string): Promise<ExternalOutcome<CfOrder>>;
  getOrder(gatewayOrderId: string): Promise<ExternalOutcome<CfOrder>>;
  createRefund(i: RefundInput): Promise<ExternalOutcome<CfRefund>>;
}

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
});
const toOrder = (json: unknown): CfOrder | null => {
  const r = OrderSchema.safeParse(json);
  if (!r.success) return null;
  return { cfOrderId: r.data.cf_order_id == null ? null : String(r.data.cf_order_id), orderId: r.data.order_id, status: r.data.order_status, paymentSessionId: r.data.payment_session_id ?? null };
};
const failure = (status: number, json: unknown): ExternalOutcome<never> => ({ kind: 'failed', value: { status, code: isObj(json) ? str(json.code) : null } satisfies CfFailure });

// ------------------------------------------------------------------------------------------------ real adapter

export function createCashfree(c: CashfreeConfig, deps: HttpDeps = {}): CashfreePort {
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
    async createOrder(i) {
      if (!Number.isSafeInteger(i.amountPaise) || i.amountPaise < CF_MIN_ORDER_PAISE || i.amountPaise > CF_MAX_ORDER_PAISE) throw new RangeError('order amount outside 1-5000 rupees (RT-14)');
      if (!ORDER_ID_RE.test(i.gatewayOrderId)) throw new Error('gateway order id has characters Cashfree does not accept');
      if (!CUSTOMER_ID_RE.test(i.customerId)) throw new Error('customer_id must be 3-50 alphanumerics');
      const phone = IN_MOBILE_RE.exec(i.phoneE164)?.[1];
      if (!phone) throw new Error('customer phone must be an Indian mobile in E.164');
      const meta: Record<string, string> = { payment_methods: 'upi' }; // RT-14: UPI only
      if (i.checkoutSessionId !== null) {
        // G1 (DX:L17): the WebView-safe return page; Cashfree allows 250 characters.
        meta.return_url = `${c.appOrigin}/order/return?sid=${encodeURIComponent(i.checkoutSessionId)}&aid=${encodeURIComponent(i.attemptId)}`;
        if (meta.return_url.length > 250) throw new Error('return_url longer than 250 characters');
      }
      const body = withAmount({
        order_id: i.gatewayOrderId, order_currency: 'INR',
        customer_details: { customer_id: i.customerId, customer_phone: phone },
        order_meta: meta.return_url === undefined ? meta : { return_url: meta.return_url, payment_methods: meta.payment_methods },
        order_expiry_time: istIso(i.expiresAt),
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
  };
}

// ------------------------------------------------------------------------------------------------ mock (dev)

type Op = keyof CashfreePort;

/** CASHFREE_ADAPTER=mock (DX:L104). In-memory, deterministic; `markPaid` and `next` drive tests and dev. */
export class MockCashfree implements CashfreePort {
  private readonly orders = new Map<string, CfOrder>();
  private readonly refunds = new Set<string>();
  private readonly scripted: Partial<Record<Op, Array<ExternalOutcome<unknown>>>> = {};

  next(op: Op, outcome: ExternalOutcome<unknown>): void { (this.scripted[op] ??= []).push(outcome); }
  markPaid(gatewayOrderId: string): void { const o = this.orders.get(gatewayOrderId); if (o) o.status = 'PAID'; }

  private take<R>(op: Op): ExternalOutcome<R> | undefined { return this.scripted[op]?.shift() as ExternalOutcome<R> | undefined; }

  async createOrder(i: CreateOrderInput): Promise<ExternalOutcome<CfOrder>> {
    const s = this.take<CfOrder>('createOrder'); if (s) return s;
    if (!Number.isSafeInteger(i.amountPaise) || i.amountPaise < CF_MIN_ORDER_PAISE || i.amountPaise > CF_MAX_ORDER_PAISE) throw new RangeError('order amount outside 1-5000 rupees (RT-14)');
    let o = this.orders.get(i.gatewayOrderId);
    if (!o) { o = { cfOrderId: `mock_${this.orders.size + 1}`, orderId: i.gatewayOrderId, status: 'ACTIVE', paymentSessionId: `session_mock_${i.gatewayOrderId}` }; this.orders.set(i.gatewayOrderId, o); }
    return { kind: 'ok', value: { ...o } };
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
  async createRefund(i: RefundInput): Promise<ExternalOutcome<CfRefund>> {
    const s = this.take<CfRefund>('createRefund'); if (s) return s;
    refundIdempotencyKey(i.refundId);
    if (this.refunds.has(i.refundId)) return { kind: 'ok', value: { cfRefundId: null, refundId: i.refundId, status: null, duplicate: true } };
    this.refunds.add(i.refundId);
    return { kind: 'ok', value: { cfRefundId: `mock_rf_${this.refunds.size}`, refundId: i.refundId, status: 'PENDING', duplicate: false } };
  }
}
